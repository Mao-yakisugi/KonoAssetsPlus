use super::{
    Context, Path, PathBuf, Result, Value, check_path, config, ensure, json, open, simulated, text,
};
use crate::{
    assets::{self, values},
    boxes, storage,
};
use anyhow::{Context as _, bail};
use std::{fs, io, path::Component};

pub(super) fn route(
    ctx: &mut Context,
    path: &str,
    body: Option<&Value>,
) -> Result<Option<(u16, Value)>> {
    let data = match (path, body) {
        ("/api/unity/projects", body) => projects(ctx, body)?,
        ("/api/unity/history", None) => history(ctx)?,
        ("/api/unity/send", Some(b)) => send(ctx, b)?,
        (_, None)
            if let Some(id) = path
                .strip_prefix("/api/unity/assets/")
                .and_then(|p| p.strip_suffix("/files")) =>
        {
            files(ctx, id.trim_matches('/'))?
        }
        (_, Some(b))
            if let Some(id) = path
                .strip_prefix("/api/outfits/")
                .and_then(|p| p.strip_suffix("/send-unity")) =>
        {
            let Some(outfit) = storage::list_outfits(ctx.conn()?)?
                .into_iter()
                .find(|x| x["id"] == id.trim_matches('/'))
            else {
                return Ok(Some((404, json!({"error":"Outfit not found"}))));
            };
            send_outfit(ctx, &outfit, b)?
        }
        _ => return Ok(None),
    };
    Ok(Some((200, data)))
}

fn missing(message: String) -> io::Error {
    io::Error::new(io::ErrorKind::NotFound, message)
}

fn name(p: &Path) -> &str {
    p.file_name().and_then(|s| s.to_str()).unwrap_or_default()
}

fn extension(p: &Path) -> String {
    p.extension()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .map(|s| format!(".{s}"))
        .unwrap_or_default()
}

fn windows_path(path: &Path) -> String {
    let s = path.to_string_lossy();
    if let [b'/', b'm', b'n', b't', b'/', drive, b'/', ..] = s.as_bytes()
        && drive.is_ascii_alphabetic()
    {
        return format!(
            "{}:\\{}",
            drive.to_ascii_uppercase() as char,
            s[7..].replace('/', "\\")
        );
    }
    s.into_owned()
}

// 外部プロジェクトはドライブ直下から確認し、途中のリンクも許可しない。
fn check_project(ctx: &Context, path: &Path) -> Result<()> {
    ensure!(
        path.is_absolute(),
        "Unityプロジェクトは絶対パスで指定してください"
    );
    #[cfg(windows)]
    ensure!(
        matches!(path.components().next(),Some(Component::Prefix(p)) if matches!(p.kind(),std::path::Prefix::Disk(_))),
        "Unityプロジェクトはローカルドライブを指定してください"
    );
    if ctx.config["port"] == 18322 {
        let plugin = config::plugin(&ctx.config);
        let base = if path.starts_with(&plugin) {
            &plugin
        } else {
            &ctx.library_root
        };
        check_path(base, path)?;
    } else {
        check_path(
            path.ancestors()
                .last()
                .context("プロジェクトパスが不正です")?,
            path,
        )?;
    }
    Ok(())
}

fn projects(ctx: &mut Context, body: Option<&Value>) -> Result<Value> {
    if let Some(b) = body {
        let mut projects = Vec::new();
        if let Some(raw) = b.get("projects") {
            for project in raw.as_array().context("projects must be a list")? {
                let path = text(&project["path"]).trim();
                if !path.is_empty() {
                    check_project(ctx, &assets::local(path))?;
                    projects.push(json!({"name":text(&project["name"]).trim(),"path":path}));
                }
            }
        }
        ctx.update_config(json!({"unity_projects":projects}))?;
    }
    let mut items = Vec::new();
    for p in values(&ctx.config["unity_projects"]) {
        let raw = text(&p["path"]).trim();
        let path = assets::local(raw);
        let exists = check_project(ctx, &path).is_ok() && path.is_dir();
        let valid = exists
            && ["Assets", "ProjectSettings"].iter().all(|part| {
                let dir = path.join(part);
                check_path(&path, &dir).is_ok() && dir.is_dir()
            });
        let label = [text(&p["name"]).trim(), name(&path), "(名称未設定)"]
            .into_iter()
            .find(|s| !s.is_empty())
            .unwrap_or("(名称未設定)");
        items.push(json!({"name":label,"path":raw,"exists":exists,"isValidUnityProject":valid}));
    }
    Ok(json!({"items":items}))
}

fn asset(ctx: &Context, id: &str) -> Result<Value> {
    boxes::visible_assets(ctx)?
        .into_iter()
        .find(|a| a["id"] == id)
        .with_context(|| missing(format!("Asset not found: {id}")))
}

fn asset_dir(ctx: &Context, id: &str) -> Result<PathBuf> {
    let mut parts = Path::new(id).components();
    ensure!(
        matches!(parts.next(),Some(Component::Normal(s)) if s==id) && parts.next().is_none(),
        "アセットIDが不正です"
    );
    let path = ctx.library_root.join("data").join(id);
    check_path(&ctx.library_root, &path)?;
    Ok(path)
}

fn all_files(ctx: &Context, dir: &Path, outfit: bool) -> Result<Vec<PathBuf>> {
    let mut files = Vec::new();
    if dir.is_dir() {
        let mut dirs = vec![dir.to_path_buf()];
        while let Some(folder) = dirs.pop() {
            check_path(&ctx.library_root, &folder)?;
            for entry in fs::read_dir(folder)? {
                let path = entry?.path();
                if name(&path).ends_with(":Zone.Identifier")
                    || (outfit && name(&path) == "_originals")
                {
                    continue;
                }
                check_path(&ctx.library_root, &path)?;
                if path.is_dir() {
                    dirs.push(path);
                } else if path.is_file() {
                    files.push(path);
                }
            }
        }
    }
    Ok(files)
}

fn files(ctx: &Context, id: &str) -> Result<Value> {
    let asset = asset(ctx, id)?;
    let dir = asset_dir(ctx, id)?;
    let mut list = Vec::new();
    for path in all_files(ctx, &dir, false)? {
        let ext = extension(&path).to_lowercase();
        let recommended = matches!(
            ext.as_str(),
            ".unitypackage" | ".fbx" | ".prefab" | ".vrm" | ".zip"
        );
        list.push(json!({"relPath":path.strip_prefix(&dir)?,"fileName":name(&path),"ext":ext,
            "isUnityPackage":ext==".unitypackage","isRecommended":recommended,"sizeBytes":path.metadata()?.len()}));
    }
    list.sort_by(|a, b| {
        let key = |v: &Value| (v["isUnityPackage"] != true, v["isRecommended"] != true);
        key(a)
            .cmp(&key(b))
            .then_with(|| text(&a["relPath"]).cmp(text(&b["relPath"])))
    });
    let desc = &asset["description"];
    Ok(
        json!({"assetId":id,"assetType":asset["assetType"],"name":text(&desc["name"]),
        "creator":text(&desc["creator"]),"license":asset["license"],"files":list}),
    )
}

fn folder(raw: &str, fallback: &str) -> String {
    let cleaned = raw.replace(|c: char| c < ' ' || "<>:\"/\\|?*".contains(c), "_");
    let trimmed: String = cleaned.trim_matches([' ', '.']).chars().take(60).collect();
    let base = trimmed.trim_end_matches([' ', '.']);
    let base = if base.is_empty() { fallback } else { base };
    let stem = base
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    if matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || matches!(
            stem.as_bytes(),
            [b'C', b'O', b'M', b'1'..=b'9'] | [b'L', b'P', b'T', b'1'..=b'9']
        )
    {
        format!("_{base}")
    } else {
        base.to_owned()
    }
}

fn license_memo(asset: &Value) -> String {
    let desc = &asset["description"];
    let license = &asset["license"];
    let mut memo = format!(
        "Asset   : {}\nCreator : {}\n",
        text(&desc["name"]),
        text(&desc["creator"])
    );
    for (label, key) in [
        ("Modify", "allow_modify"),
        ("Redistribute", "allow_redistribute"),
        ("Commercial", "allow_commercial"),
        ("Credit", "require_credit"),
        ("License URL", "license_url"),
        ("Notes", "notes"),
    ] {
        let value = license[key].as_str().unwrap_or("unknown");
        if matches!(key, "license_url" | "notes") && text(&license[key]).is_empty() {
            continue;
        }
        memo.push_str(&format!("{label:12} : {value}\n"));
    }
    memo
}

fn log_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    let mut row = json!({"id":r.get::<_,i64>("id")?});
    for key in [
        "asset_id",
        "asset_name",
        "project_name",
        "project_path",
        "file_name",
        "mode",
        "dest_path",
        "sent_at",
    ] {
        row[key] = json!(r.get::<_, String>(key)?);
    }
    Ok(row)
}

fn history(ctx: &Context) -> Result<Value> {
    let hidden = boxes::sensitive_ids(ctx)?;
    let mut query = ctx
        .conn()?
        .prepare("SELECT * FROM unity_handoff_logs ORDER BY sent_at DESC LIMIT 100")?;
    let mut items = query
        .query_map([], log_row)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    items.retain(|v| !hidden.contains(text(&v["asset_id"])));
    Ok(json!({"items":items}))
}

struct Handoff<'a> {
    ctx: &'a Context,
    project_name: &'a str,
    project: &'a Path,
    mode: &'a str,
}

impl Handoff<'_> {
    fn check_destination(&self, path: &Path) -> Result<()> {
        check_project(self.ctx, path)?;
        // 送信先自体が本体の保存先に含まれる場合も通常の書き込み保護を適用する。
        if crate::resolve(path)?.starts_with(&self.ctx.library_root) {
            self.ctx.check_import()
        } else {
            self.ctx.check_identity()
        }
    }

    fn log(&self, id: &str, asset_name: &str, src: &Path, dest: &Path) -> Result<Value> {
        self.ctx.check_identity()?;
        Ok(self.ctx.conn()?.query_row(
            "INSERT INTO unity_handoff_logs (asset_id,asset_name,project_name,project_path,file_name,mode,dest_path,sent_at)
            VALUES (?,?,?,?,?,?,?,?) RETURNING *",
            rusqlite::params![id,asset_name,self.project_name,self.project.to_string_lossy(),name(src),self.mode,dest.to_string_lossy(),crate::now()],
            log_row)?)
    }

    // 書き込み途中のファイルを公開せず、同名ファイルはメモも含めて上書きしない。
    fn save(&self, dir: &Path, filename: &str, mut input: impl io::Read) -> Result<PathBuf> {
        let ctx = self.ctx;
        self.check_destination(dir)?;
        fs::create_dir_all(dir)?;
        check_project(ctx, dir)?;
        let mut temp = tempfile::NamedTempFile::new_in(dir)?;
        io::copy(&mut input, &mut temp)?;
        temp.as_file().sync_all()?;
        let stem = Path::new(filename)
            .file_stem()
            .context("ファイル名が不正です")?
            .to_string_lossy();
        let suffix = extension(Path::new(filename));
        self.check_destination(temp.path())?;
        for i in 0..100_000 {
            let dest = if i == 0 {
                dir.join(filename)
            } else {
                dir.join(format!("{stem} ({i}){suffix}"))
            };
            check_path(dir, &dest)?;
            match temp.persist_noclobber(&dest) {
                Ok(_) => return Ok(dest),
                Err(e) if e.error.kind() == io::ErrorKind::AlreadyExists => {
                    temp = e.file;
                }
                Err(e) => return Err(e.into()),
            }
        }
        bail!("保存先の同名ファイルが多すぎます")
    }

    fn copy(&self, src: &Path, dir: &Path, id: &str, label: &str) -> Result<(PathBuf, Value)> {
        check_path(&self.ctx.library_root, src)?;
        let dest = self.save(dir, name(src), fs::File::open(src)?)?;
        let log = self.log(id, label, src, &dest)?;
        Ok((dest, log))
    }
}

fn send(ctx: &Context, b: &Value) -> Result<Value> {
    let mode = match text(&b["mode"]) {
        "" | "copy_to_inbox" => "copy_to_inbox",
        "open_in_unity" => {
            ensure!(
                ctx.config["port"] != 18322,
                "テスト環境ではUnityを起動できません"
            );
            "open_in_unity"
        }
        other => bail!("Unknown mode: {other}"),
    };
    let id = text(&b["assetId"]);
    let asset = asset(ctx, id)?;
    let dir = asset_dir(ctx, id)?;
    let rel = text(&b["relPath"]);
    let src = dir.join(rel);
    ensure!(
        Path::new(rel)
            .components()
            .all(|p| matches!(p, Component::Normal(_) | Component::CurDir))
            && check_path(&dir, &src).is_ok()
            && src.is_file(),
        missing(format!("Asset file not found: {rel}"))
    );
    let label = asset["description"]["name"].as_str().unwrap_or(id);
    let raw = text(&b["projectPath"]);
    let project_name = text(&b["projectName"]);
    if mode == "open_in_unity" {
        let ext = extension(&src);
        ensure!(
            matches!(
                ext.to_lowercase().as_str(),
                ".unitypackage" | ".prefab" | ".unity"
            ),
            "Unsupported file extension for open_in_unity: {} (allowed: .unitypackage, .prefab, .unity)",
            if ext.is_empty() { "(none)" } else { &ext }
        );
        let launch = Handoff {
            ctx,
            mode,
            project: Path::new(raw),
            project_name: if project_name.is_empty() {
                "(起動中のUnity Editor)"
            } else {
                project_name
            },
        };
        ctx.check_identity()?;
        check_path(&ctx.library_root, &src)?;
        if !simulated(&ctx.config) {
            open(src.as_os_str())?;
        }
        let win = windows_path(&src);
        let log = launch.log(id, label, &src, Path::new(&win))?;
        return Ok(json!({"ok":true,"mode":mode,"launchedWindowsPath":win,"log":log}));
    }
    ensure!(
        !raw.trim().is_empty(),
        "projectPath is required for copy_to_inbox mode"
    );
    let project = assets::local(raw);
    check_project(ctx, &project)?;
    ensure!(
        project.is_dir(),
        missing(format!("Unity project directory not found: {raw}"))
    );
    let export = Handoff {
        ctx,
        mode,
        project: &project,
        project_name: if project_name.is_empty() {
            name(&project)
        } else {
            project_name
        },
    };
    let dest_dir = project
        .join("KonoAsset_Inbox")
        .join(folder(label, &id.chars().take(8).collect::<String>()));
    let (dest, log) = export.copy(&src, &dest_dir, id, label)?;
    let memo =
        if assets::flag(b, "writeLicenseMemo", true) && assets::flag(&asset, "license", false) {
            Some(export.save(
                &dest_dir,
                "LICENSE_MEMO.txt",
                license_memo(&asset).as_bytes(),
            )?)
        } else {
            None
        };
    Ok(
        json!({"ok":true,"mode":mode,"destPath":dest,"destWindowsPath":windows_path(&dest),"licenseMemoPath":memo,"log":log}),
    )
}

fn send_outfit(ctx: &Context, outfit: &Value, b: &Value) -> Result<Value> {
    let raw = text(&b["projectPath"]).trim();
    ensure!(!raw.is_empty(), "projectPath が指定されていません");
    let project = assets::local(raw);
    check_project(ctx, &project)?;
    ensure!(
        project.is_dir(),
        missing(format!("Unity project path not found: {raw}"))
    );
    let project_name = text(&b["projectName"]);
    let export = Handoff {
        ctx,
        mode: "outfit_batch_copy",
        project: &project,
        project_name: if project_name.is_empty() {
            name(&project)
        } else {
            project_name
        },
    };
    let credits = storage::outfits::credits(outfit, boxes::visible_assets(ctx)?);
    let dir = project.join("KonoAsset_Inbox").join(format!(
        "Outfit_{}",
        folder(text(&outfit["name"]), "Outfit")
    ));
    let mut copied = Vec::new();
    let mut skipped = Vec::new();
    for item in values(&credits["items"]) {
        let label = text(&item["name"]);
        let id = text(&item["id"]);
        let mut targets = all_files(ctx, &asset_dir(ctx, id)?, true)?;
        let package = |p: &PathBuf| extension(p).eq_ignore_ascii_case(".unitypackage");
        if targets.iter().any(package) {
            targets.retain(package);
        }
        if targets.is_empty() {
            skipped.push(label);
            continue;
        }
        let subdir = dir.join(folder(label, "Outfit"));
        for src in targets {
            let (dest, _) = export.copy(&src, &subdir, id, label)?;
            copied.push(json!({"assetName":label,"fileName":name(&dest),"destPath":dest}));
        }
    }
    let memo = export.save(
        &dir,
        "OUTFIT_CREDITS_AND_LICENSES.txt",
        text(&credits["markdown"]).as_bytes(),
    )?;
    Ok(
        json!({"outfitName":outfit["name"],"destDir":dir,"destWindowsDir":windows_path(&dir),"copiedFilesCount":copied.len(),
        "skippedAssets":skipped,"memoPath":memo,"copiedFiles":copied}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sanitized_folders() {
        assert_eq!(folder(" ..", "Asset"), "Asset");
        assert_eq!(folder("NUL.zip", ""), "_NUL.zip");
        assert_eq!(folder(" coM9 ", ""), "_coM9");
        assert_eq!(folder("A<B/C", ""), "A_B_C");
        assert_eq!(folder(&"水".repeat(61), "").chars().count(), 60);
    }
}
