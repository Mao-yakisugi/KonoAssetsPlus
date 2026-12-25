use super::{Context, Result, Value, flag, json, string, values};
use crate::{config, protection::check_path, store};
use anyhow::{bail, ensure};
use sha2::{Digest, Sha256};
use std::{
    fs, io,
    path::{Path, PathBuf},
};

pub(crate) fn local(value: &str) -> PathBuf {
    let s = value.trim();
    #[cfg(not(windows))]
    if let [drive, b':', b'/' | b'\\', ..] = s.as_bytes()
        && drive.is_ascii_alphabetic()
    {
        return PathBuf::from(format!(
            "/mnt/{}/{}",
            drive.to_ascii_lowercase() as char,
            s[3..].replace('\\', "/")
        ));
    }
    PathBuf::from(if s.is_empty() { "." } else { s })
}

pub(crate) fn allowed(ctx: &Context, path: &Path) -> bool {
    let plugin = config::plugin(&ctx.config);
    let mut dirs = vec![plugin];
    if ctx.config["port"] == 18322 {
        dirs.push(ctx.library_root.clone());
    } else {
        if let Some(home) = std::env::home_dir() {
            dirs.push(home.join("Downloads"))
        }
        dirs.extend(
            values(&ctx.config["watch_dirs"])
                .iter()
                .map(string)
                .filter(|s| !s.trim().is_empty())
                .map(local),
        );
    }
    dirs.iter().any(|dir| check_path(dir, path).is_ok())
}

pub(crate) fn hash(path: &Path) -> Result<String> {
    let mut digest = Sha256::new();
    io::copy(&mut fs::File::open(path)?, &mut digest)?;
    Ok(format!("{:x}", digest.finalize()))
}

pub(crate) fn copy_unique(src: &Path, dir: &Path) -> Result<PathBuf> {
    let name = src
        .file_name()
        .ok_or_else(|| anyhow::anyhow!("Invalid source file name"))?;
    let stem = src
        .file_stem()
        .ok_or_else(|| anyhow::anyhow!("Invalid source file stem"))?
        .to_string_lossy();
    let suffix = src
        .extension()
        .map(|s| format!(".{}", s.to_string_lossy()))
        .unwrap_or_default();
    let mut input = fs::File::open(src)?;
    for i in 0..100000 {
        let path = if i == 0 {
            dir.join(name)
        } else {
            dir.join(format!("{stem} ({i}){suffix}"))
        };
        let mut output = match fs::File::create_new(&path) {
            Ok(file) => file,
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.into()),
        };
        let result = io::copy(&mut input, &mut output).and_then(|_| output.sync_all());
        drop(output);
        if let Err(e) = result {
            let _ = fs::remove_file(&path);
            return Err(e.into());
        }
        return Ok(path);
    }
    bail!("保存先の同名ファイルが多すぎます")
}

// コピー先を第三者が変更した場合は、巻き戻しでもそのファイルを削除しない。
fn finish_move(
    root: &Path,
    src: &Path,
    dest: &Path,
    sha: &str,
    recheck: impl FnOnce() -> Result<()>,
) -> Result<()> {
    let remove = || -> Result<()> {
        recheck()?;
        check_path(root, dest)?;
        ensure!(
            hash(dest)? == sha && hash(src)? == sha,
            "Source changed during copy"
        );
        fs::remove_file(src)?;
        Ok(())
    };
    if let Err(err) = remove() {
        if src.is_file() && check_path(root, dest).is_ok() && hash(dest).is_ok_and(|h| h == sha) {
            let _ = fs::remove_file(dest);
        }
        return Err(err);
    }
    Ok(())
}

pub(super) fn write(ctx: &Context, id: &str, body: &Value) -> Result<(u16, Value)> {
    let src = local(string(&body["srcPath"]));
    if !allowed(ctx, &src) {
        return Ok((
            403,
            json!({"error":"srcPath is outside allowed directories"}),
        ));
    }
    if !src.is_file() {
        return Ok((
            404,
            json!({"error":format!("Source file not found: {}",src.display())}),
        ));
    }
    if id.is_empty()
        || id.contains(['/', '\\', ':'])
        || matches!(id, "." | "..")
        || !store::list_all_assets(&ctx.library_root)?
            .iter()
            .any(|a| a["id"] == id)
    {
        return Ok((
            404,
            json!({"error":format!("Asset not found in KonoAsset: {id}")}),
        ));
    }
    ctx.check_write(false)?;
    let dir = ctx.library_root.join("data").join(id).join("_originals");
    check_path(&ctx.library_root, &dir)?;
    fs::create_dir_all(&dir)?;
    check_path(&ctx.library_root, &dir)?;
    let sha = hash(&src)?;
    let size = src.metadata()?.len();
    let dest = copy_unique(&src, &dir)?;
    let moved = flag(body, "move", false);
    if moved {
        finish_move(&ctx.library_root, &src, &dest, &sha, || {
            ctx.check_write(false)?;
            ensure!(allowed(ctx, &src), "Source changed during copy");
            Ok(())
        })?;
    }
    let file_name = dest
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    Ok((
        200,
        json!({"assetId":id,"srcPath":src,"destPath":dest,"fileName":file_name,
        "moved":moved,"sizeBytes":size,"sha256":sha}),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn copy_keeps_both_versions() -> Result<()> {
        let d = tempfile::tempdir()?;
        let a = d.path().join("a.b.zip");
        fs::write(&a, "abc")?;
        let b = copy_unique(&a, d.path())?;
        assert_eq!(b.file_name().unwrap(), "a.b (1).zip");
        assert_eq!(hash(&a)?, hash(&b)?);
        Ok(())
    }

    #[test]
    fn move_rechecks_both_files_before_removing_the_original() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let root = tmp.path();
        let src = root.join("source.zip");
        fs::write(&src, b"first")?;
        let digest = hash(&src)?;
        let dest = copy_unique(&src, root)?;
        fs::write(&src, b"changed")?;
        assert!(finish_move(root, &src, &dest, &digest, || Ok(())).is_err());
        assert_eq!(fs::read(&src)?, b"changed");
        assert!(!dest.exists());

        fs::write(&src, b"first")?;
        let dest = copy_unique(&src, root)?;
        fs::write(&dest, b"third party")?;
        assert!(finish_move(root, &src, &dest, &digest, || Ok(())).is_err());
        assert_eq!(fs::read(&dest)?, b"third party");
        assert_eq!(fs::read(&src)?, b"first");

        let dest = copy_unique(&src, root)?;
        finish_move(root, &src, &dest, &digest, || Ok(()))?;
        assert!(!src.exists());
        assert_eq!(fs::read(dest)?, b"first");
        Ok(())
    }
}
