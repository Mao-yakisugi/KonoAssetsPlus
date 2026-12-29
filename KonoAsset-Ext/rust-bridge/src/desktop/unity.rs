use super::{
    Context, Path, PathBuf, Result, Value, check_path, config, ensure, json, open_unity_asset,
    simulated, text,
};
use crate::{
    App,
    assets::{self, values},
    boxes,
    library_io::LibraryIo,
    storage,
};
use anyhow::{Context as _, bail};
use std::{fs, io, path::Component};

pub(super) fn route(
    app: &App,
    job: &LibraryIo,
    path: &str,
    body: Option<&Value>,
) -> Result<Option<(u16, Value)>> {
    let ctx = job.view();
    let data = match (path, body) {
        ("/api/unity/projects", body) => projects(app, job, body)?,
        ("/api/unity/history", None) => history(ctx)?,
        ("/api/unity/send", Some(b)) => send(app, job, b)?,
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
            send_outfit(app, job, &outfit, b)?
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
    if config::is_test_port(&ctx.config) {
        let plugin = config::plugin(&ctx.config);
        // Canonicalized paths expand Windows 8.3 short names (e.g. `RUNNER~1` -> `runneradmin`),
        // so match against both raw and resolved allowed test roots before running `check_path`.
        let bases = [
            Some(plugin.clone()),
            crate::resolve(&plugin).ok(),
            Some(ctx.library_root.clone()),
            crate::resolve(&ctx.library_root).ok(),
        ];
        let matched = bases.into_iter().flatten().find(|base| {
            #[cfg(windows)]
            {
                crate::safe_path::strip_prefix_case_insensitive(path, base).is_some()
            }
            #[cfg(not(windows))]
            {
                path.starts_with(base)
            }
        });
        match matched {
            Some(base) => check_path(&base, path)?,
            None => check_path(&ctx.library_root, path)?,
        }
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

fn normalize_project_compare_key(path: &Path) -> Option<String> {
    let s = path.to_string_lossy();
    if cfg!(windows) && s.starts_with(r"\\?\UNC\") {
        return None;
    }
    let clean = if cfg!(windows) {
        s.strip_prefix(r"\\?\").unwrap_or(&s).replace('/', "\\")
    } else {
        s.into_owned()
    };
    let trimmed = if clean.len() > 3 || (!cfg!(windows) && clean.len() > 1) {
        clean.trim_end_matches(['\\', '/']).to_owned()
    } else {
        clean
    };
    Some(if cfg!(windows) {
        trimmed.to_lowercase()
    } else {
        trimmed
    })
}

fn is_valid_unity_project_dir(path: &Path) -> bool {
    let Ok(canonical_root) = crate::resolve(path) else {
        return false;
    };
    ["Assets", "ProjectSettings"].iter().all(|part| {
        let dir = canonical_root.join(part);
        check_path(&canonical_root, &dir).is_ok()
            && dir.is_dir()
            && crate::resolve(&dir).is_ok_and(|resolved| resolved.starts_with(&canonical_root))
    })
}

fn has_disallowed_control_or_bidi(s: &str) -> bool {
    s.chars().any(|c| {
        c.is_control()
            || matches!(
                c,
                '\u{061c}'
                    | '\u{200e}'
                    | '\u{200f}'
                    | '\u{2028}'..='\u{202e}'
                    | '\u{2066}'..='\u{2069}'
            )
    })
}

fn validate_project_name(body: &Value) -> Result<&str> {
    let raw = match body.get("projectName") {
        None | Some(Value::Null) => "",
        Some(Value::String(s)) => s.as_str(),
        Some(_) => bail!("projectName must be a string"),
    };
    ensure!(
        raw.chars().count() <= 128 && !has_disallowed_control_or_bidi(raw),
        "projectName が長すぎるか不正な制御文字を含んでいます"
    );
    Ok(raw.trim())
}

/// FIND-02: 送信先プロジェクトは `unity_projects` に登録済みかつ有効な Unity プロジェクトに限定する。
fn validate_registered_unity_project(ctx: &Context, raw: &str) -> Result<PathBuf> {
    let trimmed = raw.trim();
    ensure!(!trimmed.is_empty(), "projectPath が指定されていません");
    ensure!(
        !has_disallowed_control_or_bidi(trimmed),
        "projectPath に不正な文字が含まれています"
    );
    ensure!(
        !trimmed.starts_with(r"\\") && !trimmed.starts_with("//"),
        "Unityプロジェクトはローカルドライブを指定してください"
    );
    let candidate = assets::local(trimmed);
    check_project(ctx, &candidate)?;
    ensure!(
        candidate.is_dir(),
        missing(format!("Unity project directory not found: {raw}"))
    );
    let canonical = crate::resolve(&candidate)?;
    check_project(ctx, &canonical)?;
    let target_key = normalize_project_compare_key(&canonical)
        .context("Unityプロジェクトパスを正規化できません")?;
    let registered = values(&ctx.config["unity_projects"]).iter().any(|p| {
        let entry_raw = text(&p["path"]).trim();
        if entry_raw.is_empty() || entry_raw.starts_with(r"\\") || entry_raw.starts_with("//") {
            return false;
        }
        let entry_path = assets::local(entry_raw);
        if check_project(ctx, &entry_path).is_err() || !entry_path.is_dir() {
            return false;
        }
        let Ok(entry_canonical) = crate::resolve(&entry_path) else {
            return false;
        };
        normalize_project_compare_key(&entry_canonical).as_deref() == Some(target_key.as_str())
    });
    ensure!(
        registered,
        "未登録のUnityプロジェクトには送信できません。先にプロジェクトを登録してください"
    );
    ensure!(
        is_valid_unity_project_dir(&canonical),
        "有効なUnityプロジェクトではありません（Assets と ProjectSettings フォルダが必要です）"
    );
    Ok(canonical)
}

fn validate_projects(ctx: &Context, body: &Value) -> Result<Vec<Value>> {
    let entries = body["projects"]
        .as_array()
        .context("projects must be a list")?;
    ensure!(entries.len() <= 64, "Unityプロジェクトは最大64件です");
    let mut projects = Vec::new();
    for item in entries {
        ensure!(item.is_object(), "Invalid Unity project");
        // 設定画面の未入力行は保存しない。
        if item.as_object().is_some_and(|o| o.is_empty()) {
            continue;
        }
        let path = item["path"]
            .as_str()
            .context("Invalid Unity project path")?;
        let label = item
            .get("name")
            .map_or(Some(""), Value::as_str)
            .context("Invalid Unity project name")?;
        for (value, limit) in [(path, 1024), (label, 128)] {
            ensure!(
                value.chars().count() <= limit && !has_disallowed_control_or_bidi(value),
                "Unityプロジェクトの入力が長すぎるか制御文字を含んでいます"
            );
        }
        let path = path.trim();
        ensure!(!path.is_empty(), "Unityプロジェクトのパスが必要です");
        let dir = assets::local(path);
        check_project(ctx, &dir)?;
        ensure!(
            is_valid_unity_project_dir(&dir),
            "Assets と ProjectSettings フォルダが必要です"
        );
        projects.push(json!({"name":label.trim(),"path":path}));
    }
    Ok(projects)
}

fn projects(app: &App, job: &LibraryIo, body: Option<&Value>) -> Result<Value> {
    let ctx = job.view();
    let saved;
    let entries = if let Some(b) = body {
        saved = validate_projects(ctx, b)?;
        job.current(app)?
            .update_config(json!({"unity_projects":saved}))?;
        &saved[..]
    } else {
        values(&ctx.config["unity_projects"])
    };
    let mut items = Vec::new();
    for p in entries {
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
    app: &'a App,
    job: &'a LibraryIo,
    project_name: &'a str,
    project: &'a Path,
    mode: &'a str,
}

impl Handoff<'_> {
    fn check_destination(&self, path: &Path) -> Result<()> {
        check_project(self.job.view(), path)?;
        // 送信先自体が本体の保存先に含まれる場合も通常の書き込み保護を適用する。
        if crate::resolve(path)?.starts_with(&self.job.view().library_root) {
            self.job.view().check_import()
        } else {
            self.job.view().check_identity()
        }
    }

    fn log(&self, id: &str, asset_name: &str, src: &Path, dest: &Path) -> Result<Value> {
        let live = self.job.current(self.app)?;
        live.check_identity()?;
        Ok(live.conn()?.query_row(
            "INSERT INTO unity_handoff_logs (asset_id,asset_name,project_name,project_path,file_name,mode,dest_path,sent_at)
            VALUES (?,?,?,?,?,?,?,?) RETURNING *",
            rusqlite::params![id,asset_name,self.project_name,self.project.to_string_lossy(),name(src),self.mode,dest.to_string_lossy(),crate::now()],
            log_row)?)
    }

    // 書き込み途中のファイルを公開せず、同名ファイルはメモも含めて上書きしない。
    fn save(&self, dir: &Path, filename: &str, mut input: impl io::Read) -> Result<PathBuf> {
        let ctx = self.job.view();
        self.check_destination(dir)?;
        fs::create_dir_all(dir)?;
        check_project(ctx, dir)?;
        let mut temp = tempfile::NamedTempFile::new_in(dir)?;
        #[cfg(test)]
        crate::library_io::pause_for_test("copy");
        io::copy(&mut input, &mut temp)?;
        temp.as_file().sync_all()?;
        let stem = Path::new(filename)
            .file_stem()
            .context("ファイル名が不正です")?
            .to_string_lossy();
        let suffix = extension(Path::new(filename));
        self.check_destination(temp.path())?;
        self.job.current(self.app)?.check_identity()?;
        validate_registered_unity_project(ctx, &self.project.to_string_lossy())?;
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
        check_path(&self.job.view().library_root, src)?;
        let dest = self.save(dir, name(src), fs::File::open(src)?)?;
        let log = self.log(id, label, src, &dest)?;
        Ok((dest, log))
    }
}

fn send(app: &App, job: &LibraryIo, b: &Value) -> Result<Value> {
    let ctx = job.view();
    let mode = match text(&b["mode"]) {
        "" | "copy_to_inbox" => "copy_to_inbox",
        "open_in_unity" => {
            ensure!(
                !config::is_test_port(&ctx.config),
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
    let project_name = validate_project_name(b)?;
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
            app,
            job,
            mode,
            project: Path::new(raw),
            project_name: if project_name.is_empty() {
                "(起動中のUnity Editor)"
            } else {
                project_name
            },
        };
        job.current(app)?.check_identity()?;
        check_path(&ctx.library_root, &src)?;
        if !simulated(&ctx.config) {
            open_unity_asset(&src)?;
        }
        let win = windows_path(&src);
        let log = launch.log(id, label, &src, Path::new(&win))?;
        return Ok(json!({"ok":true,"mode":mode,"launchedWindowsPath":win,"log":log}));
    }
    ensure!(
        !raw.trim().is_empty(),
        "projectPath is required for copy_to_inbox mode"
    );
    let project = validate_registered_unity_project(ctx, raw)?;
    let export = Handoff {
        app,
        job,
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

fn send_outfit(app: &App, job: &LibraryIo, outfit: &Value, b: &Value) -> Result<Value> {
    let ctx = job.view();
    let raw = text(&b["projectPath"]).trim();
    let project = validate_registered_unity_project(ctx, raw)?;
    let project_name = validate_project_name(b)?;
    let export = Handoff {
        app,
        job,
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

    #[test]
    fn find02_rejects_unregistered_or_invalid_unity_projects() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path();
        let reg_valid = root.join("RegisteredValid");
        fs::create_dir_all(reg_valid.join("Assets"))?;
        fs::create_dir_all(reg_valid.join("ProjectSettings"))?;
        let reg_incomplete = root.join("RegisteredIncomplete");
        fs::create_dir_all(reg_incomplete.join("Assets"))?;
        let unregistered = root.join("UnregisteredValid");
        fs::create_dir_all(unregistered.join("Assets"))?;
        fs::create_dir_all(unregistered.join("ProjectSettings"))?;

        let ctx = Context {
            config: json!({
                "port": 18322,
                "plugin_data_dir": root,
                "unity_projects": [
                    { "name": "Valid", "path": reg_valid },
                    { "name": "Incomplete", "path": reg_incomplete }
                ]
            }),
            library_id: None,
            managed: false,
            path: root.join("config.json"),
            db: None,
            library_root: root.to_path_buf(),
            desktop: crate::desktop::Desktop::default(),
            watch_cache: Default::default(),
            settings_changed: tokio::sync::watch::channel(()).0,
            read_snapshot: Default::default(),
        };

        let valid = json!({"path":reg_valid, "name":"Unity"});
        assert_eq!(
            validate_projects(&ctx, &json!({"projects":[valid]}))?.len(),
            1
        );
        for entry in [
            json!({"path":reg_incomplete}),
            json!({"path":reg_valid,"name":"a\nb"}),
            json!({"path":reg_valid,"name":"a".repeat(129)}),
            json!({"path":format!("{}\r",reg_valid.display())}),
            json!({"path":"a".repeat(1025)}),
        ] {
            assert!(validate_projects(&ctx, &json!({"projects":[entry]})).is_err());
        }
        assert!(validate_projects(&ctx, &json!({"projects":vec![valid;65]})).is_err());
        // Registered & valid Unity project is allowed.
        assert!(validate_registered_unity_project(&ctx, &reg_valid.to_string_lossy()).is_ok());
        // Unregistered directory is rejected even if Assets/ProjectSettings exist.
        assert!(validate_registered_unity_project(&ctx, &unregistered.to_string_lossy()).is_err());
        // Registered directory missing ProjectSettings is rejected.
        assert!(
            validate_registered_unity_project(&ctx, &reg_incomplete.to_string_lossy()).is_err()
        );
        // UNC / relative / control-char paths are rejected.
        for bad in [
            r"\\server\share\proj",
            "relative/path",
            "C:\\proj\u{0000}",
            "C:\\proj\u{202e}",
        ] {
            assert!(validate_registered_unity_project(&ctx, bad).is_err());
        }
        Ok(())
    }

    #[test]
    fn f01_validate_project_name_rejects_oversized_control_bidi_and_non_string() {
        assert_eq!(validate_project_name(&json!({})).unwrap(), "");
        assert_eq!(
            validate_project_name(&json!({"projectName": null})).unwrap(),
            ""
        );
        assert_eq!(
            validate_project_name(&json!({"projectName": "MainAvatar"})).unwrap(),
            "MainAvatar"
        );
        for bad in [
            json!({"projectName": "a".repeat(129)}),
            json!({"projectName": "bad\nname"}),
            json!({"projectName": "bad\rname"}),
            json!({"projectName": "bad\u{202e}name"}),
            json!({"projectName": "bad\u{2066}name"}),
            json!({"projectName": 12345}),
            json!({"projectName": ["nested"]}),
        ] {
            assert!(validate_project_name(&bad).is_err(), "{bad}");
        }
    }
}
