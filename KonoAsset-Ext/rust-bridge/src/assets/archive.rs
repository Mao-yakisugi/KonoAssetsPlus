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

#[cfg(windows)]
fn windows_known_downloads_dir() -> Option<PathBuf> {
    use std::ffi::OsString;
    use std::os::windows::ffi::OsStringExt;

    #[repr(C)]
    struct Guid {
        data1: u32,
        data2: u16,
        data3: u16,
        data4: [u8; 8],
    }

    // FOLDERID_Downloads: {374DE290-123F-4565-9164-39C4925E467B}
    const FOLDERID_DOWNLOADS: Guid = Guid {
        data1: 0x374D_E290,
        data2: 0x123F,
        data3: 0x4565,
        data4: [0x91, 0x64, 0x39, 0xC4, 0x92, 0x5E, 0x46, 0x7B],
    };

    #[link(name = "shell32")]
    unsafe extern "system" {
        fn SHGetKnownFolderPath(
            rfid: *const Guid,
            dw_flags: u32,
            h_token: *mut std::ffi::c_void,
            ppsz_path: *mut *mut u16,
        ) -> i32;
    }

    #[link(name = "ole32")]
    unsafe extern "system" {
        fn CoTaskMemFree(pv: *mut std::ffi::c_void);
    }

    let mut ptr: *mut u16 = std::ptr::null_mut();
    let hr = unsafe { SHGetKnownFolderPath(&FOLDERID_DOWNLOADS, 0, std::ptr::null_mut(), &mut ptr) };
    if hr != 0 || ptr.is_null() {
        return None;
    }
    let mut len = 0usize;
    unsafe {
        while *ptr.add(len) != 0 {
            len += 1;
        }
        let slice = std::slice::from_raw_parts(ptr, len);
        let os = OsString::from_wide(slice);
        CoTaskMemFree(ptr.cast());
        if os.is_empty() {
            None
        } else {
            Some(PathBuf::from(os))
        }
    }
}

pub(crate) fn allowed_dirs(ctx: &Context) -> Vec<PathBuf> {
    let plugin = config::plugin(&ctx.config);
    let mut dirs = vec![plugin];
    if config::is_test_port(&ctx.config) {
        dirs.push(ctx.library_root.clone());
    } else {
        #[cfg(windows)]
        if let Some(known_dl) = windows_known_downloads_dir() {
            dirs.push(known_dl);
        }
        if let Some(home) = std::env::home_dir() {
            let fallback = home.join("Downloads");
            if !dirs.iter().any(|d| d == &fallback) {
                dirs.push(fallback);
            }
        }
        dirs.extend(
            values(&ctx.config["watch_dirs"])
                .iter()
                .map(string)
                .filter(|s| !s.trim().is_empty())
                .map(local),
        );
    }
    dirs
}

pub(crate) fn allowed_in(dirs: &[PathBuf], path: &Path) -> bool {
    dirs.iter().any(|dir| check_path(dir, path).is_ok())
}

fn allowed(ctx: &Context, path: &Path) -> bool {
    allowed_in(&allowed_dirs(ctx), path)
}

pub(crate) fn hash(path: &Path) -> Result<String> {
    let mut digest = Sha256::new();
    io::copy(&mut fs::File::open(path)?, &mut digest)?;
    Ok(format!("{:x}", digest.finalize()))
}

fn destinations<'a>(src: &'a Path, dir: &'a Path) -> Result<impl Iterator<Item = PathBuf> + 'a> {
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
    Ok((0..100000).map(move |i| {
        if i == 0 {
            dir.join(name)
        } else {
            dir.join(format!("{stem} ({i}){suffix}"))
        }
    }))
}

pub(crate) fn copy_unique(src: &Path, dir: &Path) -> Result<PathBuf> {
    let mut input = fs::File::open(src)?;
    for path in destinations(src, dir)? {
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

fn file_stamp(path: &Path) -> Result<(u64, std::time::SystemTime)> {
    let metadata = path.metadata()?;
    Ok((metadata.len(), metadata.modified()?))
}

// コピー先を第三者が変更した場合は、巻き戻しでもそのファイルを削除しない。
fn finish_move<G>(
    root: &Path,
    src: &Path,
    dest: &Path,
    sha: &str,
    recheck: impl FnOnce() -> Result<G>,
) -> Result<()> {
    let remove = || -> Result<()> {
        check_path(root, dest)?;
        let before = (file_stamp(src)?, file_stamp(dest)?);
        ensure!(
            hash(dest)? == sha && hash(src)? == sha,
            "Source changed during copy"
        );
        let _guard = recheck()?;
        check_path(root, dest)?;
        // ロック再取得を待っている間に差し替わった原本を削除しない。
        ensure!(
            before == (file_stamp(src)?, file_stamp(dest)?),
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

fn publish(mut file: tempfile::NamedTempFile, src: &Path, dir: &Path) -> Result<PathBuf> {
    for path in destinations(src, dir)? {
        match file.persist_noclobber(&path) {
            Ok(_) => return Ok(path),
            Err(e) if e.error.kind() == io::ErrorKind::AlreadyExists => file = e.file,
            Err(e) => return Err(e.error.into()),
        }
    }
    bail!("保存先の同名ファイルが多すぎます")
}

fn stage_copy(
    root: &Path,
    src: &Path,
    mut file: tempfile::NamedTempFile,
) -> Result<(tempfile::NamedTempFile, u64, String)> {
    let before = file_stamp(src)?;
    let size = io::copy(&mut fs::File::open(src)?, &mut file)?;
    file.as_file().sync_all()?;
    ensure!(
        size == before.0 && before == file_stamp(src)?,
        "Source changed during copy"
    );
    check_path(root, file.path())?;
    let sha = hash(file.path())?;
    Ok((file, size, sha))
}

pub(super) fn write(
    app: &crate::App,
    ctx: std::sync::MutexGuard<'_, Context>,
    id: &str,
    body: &Value,
) -> Result<(u16, Value)> {
    let src = local(string(&body["srcPath"]));
    let root = ctx.library_root.clone();
    let library_id = ctx.library_id.clone();
    let dirs = allowed_dirs(&ctx);
    drop(ctx);
    if !allowed_in(&dirs, &src) {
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
        || !store::list_all_assets(&root)?.iter().any(|a| a["id"] == id)
    {
        return Ok((
            404,
            json!({"error":format!("Asset not found in KonoAsset: {id}")}),
        ));
    }
    let dir = root.join("data").join(id).join("_originals");
    let recheck = || {
        let ctx = app
            .lock()
            .map_err(|_| anyhow::anyhow!("設定を取得できません"))?;
        ensure!(
            ctx.library_root == root && ctx.library_id == library_id,
            "ライブラリが変更されました"
        );
        ctx.check_write(false)?;
        ensure!(allowed(&ctx, &src), "Source changed during copy");
        check_path(&root, &dir)?;
        Ok(ctx)
    };
    // 未完成の原本が一覧に現れないよう、同じボリューム上で一時保存する。
    let file = {
        let _guard = recheck()?;
        fs::create_dir_all(&dir)?;
        check_path(&root, &dir)?;
        tempfile::NamedTempFile::new_in(&root)?
    };
    let (file, size, sha) = stage_copy(&root, &src, file)?;
    let dest = {
        let _guard = recheck()?;
        check_path(&root, file.path())?;
        publish(file, &src, &dir)?
    };
    let moved = flag(body, "move", false);
    if moved {
        ensure!(allowed_in(&dirs, &src), "Source changed during copy");
        finish_move(&root, &src, &dest, &sha, recheck)?;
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
    fn move_keeps_source_changed_while_waiting_for_context() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let root = tmp.path();
        let src = root.join("source.zip");
        fs::write(&src, b"first")?;
        let dest = copy_unique(&src, root)?;
        let result = finish_move(root, &src, &dest, &hash(&src)?, || {
            fs::write(&src, b"new contents")?;
            Ok(())
        });
        assert!(result.is_err());
        assert_eq!(fs::read(&src)?, b"new contents");
        assert!(!dest.exists());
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
