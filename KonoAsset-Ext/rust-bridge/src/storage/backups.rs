use super::{item_id, safe_name, text};
use crate::{
    Context,
    protection::{check_path, validate},
    store::ASSET_TYPE_FILES,
};
use anyhow::{Context as _, Result, bail, ensure};
use chrono::{DateTime, Duration, SecondsFormat, Utc};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    fs,
    io::{ErrorKind, Write},
    path::Path,
    sync::Mutex,
};
use tempfile::NamedTempFile;

const CHANGED: &str = "除去対象が変わりました。バックアップ一覧を再読み込みしてください";
const INCOMPLETE: &str = "Empty or incomplete backup";
type Files = Vec<&'static str>;
type Snapshots = HashMap<&'static str, Vec<u8>>;

fn files_in(base: &Path, dir: &Path) -> Result<Files> {
    let mut files = Vec::new();
    for (_, name) in ASSET_TYPE_FILES {
        let path = dir.join(name);
        check_path(base, &path)?;
        if path.try_exists()? {
            ensure!(path.is_file(), "Invalid metadata file: {name}");
            files.push(name);
        }
    }
    Ok(files)
}

fn metadata_files(ctx: &Context) -> Result<Files> {
    files_in(&ctx.library_root, &ctx.library_root.join("metadata"))
}

fn belongs(ctx: &Context, item: &Value) -> bool {
    match item.get("libraryId") {
        Some(id) => id
            .as_str()
            .is_some_and(|s| Some(s) == ctx.library_id.as_deref()),
        // 旧形式の保存先は解決済み絶対パス。外部から与えられたパスにはアクセスしない。
        None => item["sourceMetadataDir"]
            .as_str()
            .is_some_and(|s| Path::new(s) == ctx.library_root.join("metadata")),
    }
}

fn read_manifest(base: &Path, id: &str) -> Result<Option<Value>> {
    ensure!(safe_name(id), "Invalid backup_id: {id}");
    let path = base.join(id).join("manifest.json");
    check_path(base, &path)?;
    if !path.is_file() {
        return Ok(None);
    }
    Ok(Some(serde_json::from_slice(&fs::read(path)?)?))
}

fn list(ctx: &Context, preview: bool) -> Result<Vec<Value>> {
    let base = ctx.backups_dir()?;
    if !base.try_exists()? {
        return Ok(Vec::new());
    }
    let existing = if preview {
        metadata_files(ctx)?
    } else {
        vec![]
    };
    let mut result = Vec::new();
    for entry in fs::read_dir(&base)? {
        let entry = entry?;
        if !entry.file_type()?.is_dir() {
            continue;
        }
        let Ok(id) = entry.file_name().into_string() else {
            continue;
        };
        let Ok(Some(mut item)) = read_manifest(&base, &id) else {
            continue;
        };
        if item["id"] != id || !belongs(ctx, &item) {
            continue;
        }
        let Some(files) = item["files"].as_array() else {
            continue;
        };
        if preview {
            let removed: Vec<_> = existing
                .iter()
                .filter(|&&n| !files.iter().any(|f| f == n))
                .collect();
            item["removedFiles"] = json!(removed);
        }
        result.push(item);
    }
    result.sort_by(|a, b| b["id"].as_str().cmp(&a["id"].as_str()));
    Ok(result)
}

fn remove(ctx: &Context, item: &Value) -> Result<()> {
    ctx.check_identity()?;
    let base = ctx.backups_dir()?;
    let id = item["id"].as_str().context(INCOMPLETE)?;
    ensure!(
        read_manifest(&base, id)?.as_ref() == Some(item) && belongs(ctx, item),
        INCOMPLETE
    );
    let dir = base.join(id);
    // 想定外の追加ファイルやリンクを含むディレクトリを再帰削除しない。
    let mut paths = Vec::new();
    for entry in fs::read_dir(&dir)? {
        let entry = entry?;
        let name = entry.file_name();
        ensure!(
            name == "manifest.json" || ASSET_TYPE_FILES.iter().any(|&(_, n)| name == n),
            INCOMPLETE
        );
        check_path(&base, &entry.path())?;
        ensure!(entry.file_type()?.is_file(), INCOMPLETE);
        paths.push(entry.path());
    }
    paths.sort_by_key(|p| p.ends_with("manifest.json"));
    for path in paths {
        check_path(&base, &path)?;
        fs::remove_file(path)?;
    }
    fs::remove_dir(dir)?;
    Ok(())
}

fn prune(ctx: &Context, keep: i64) -> Result<Value> {
    ctx.check_identity()?;
    let entries = list(ctx, false)?;
    let mut deleted = Vec::new();
    for item in entries.iter().skip(keep.max(1) as usize) {
        remove(ctx, item)?;
        deleted.push(&item["id"]);
    }
    Ok(json!({"ok":true,"deleted":deleted,"kept":entries.len()-deleted.len()}))
}

fn reserve(base: &Path, reason: &str) -> Result<(DateTime<Utc>, String)> {
    static LAST: Mutex<Option<DateTime<Utc>>> = Mutex::new(None);
    let suffix: String = reason
        .chars()
        .take(40)
        .map(|c| {
            if c.is_alphanumeric() || matches!(c, '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let mut last = LAST.lock().unwrap_or_else(|e| e.into_inner());
    let mut now = Utc::now();
    if let Some(previous) = *last {
        now = now.max(previous + Duration::microseconds(1));
    }
    loop {
        let id = format!("{}_{suffix}", now.format("%Y%m%dT%H%M%S_%6fZ"));
        match fs::create_dir(base.join(&id)) {
            Err(e) if e.kind() == ErrorKind::AlreadyExists => now += Duration::microseconds(1),
            Err(e) => return Err(e.into()),
            Ok(()) => {
                *last = Some(now);
                return Ok((now, id));
            }
        }
    }
}

/// 呼び出し側がライブラリのロックを保持する。manifest は全ファイルの保存後に公開する。
pub(crate) fn create_backup(ctx: &Context, reason: &str, auto_prune: bool) -> Result<Value> {
    ctx.check_identity()?;
    let base = ctx.backups_dir()?;
    let metadata = ctx.library_root.join("metadata");
    let files = metadata_files(ctx)?;
    fs::create_dir_all(&base)?;
    let (now, id) = reserve(&base, reason)?;
    let dir = base.join(&id);
    let manifest = json!({"id":id,"createdAt":now.to_rfc3339_opts(SecondsFormat::Micros,false),
        "reason":reason,"files":files,"sourceMetadataDir":metadata,"libraryId":ctx.library_id});
    for name in &files {
        let src = metadata.join(name);
        check_path(&ctx.library_root, &src)?;
        let mut input = fs::File::open(src)?;
        let dest = dir.join(name);
        check_path(&base, &dest)?;
        let mut output = fs::File::create_new(dest)?;
        std::io::copy(&mut input, &mut output)?;
        output.sync_all()?;
    }
    check_path(&base, &dir)?;
    let mut tmp = NamedTempFile::new_in(&dir)?;
    serde_json::to_writer_pretty(&mut tmp, &manifest)?;
    tmp.as_file().sync_all()?;
    tmp.persist_noclobber(dir.join("manifest.json"))?;
    let limit = ctx.config["max_backups"].as_i64().unwrap_or(30);
    if auto_prune && limit > 0 {
        prune(ctx, limit)?;
    }
    Ok(manifest)
}

fn snapshots(base: &Path, item: &Value, validate_data: bool) -> Result<(Files, Snapshots)> {
    let id = item["id"].as_str().context(INCOMPLETE)?;
    ensure!(safe_name(id), INCOMPLETE);
    let dir = base.join(id);
    let files = files_in(base, &dir)?;
    let listed = item["files"].as_array().context(INCOMPLETE)?;
    ensure!(
        (!validate_data || !files.is_empty())
            && files.len() == listed.len()
            && files.iter().all(|&name| listed.iter().any(|f| f == name)),
        INCOMPLETE
    );
    let mut data = HashMap::new();
    for &name in &files {
        let path = dir.join(name);
        check_path(base, &path)?;
        let bytes = fs::read(path)?;
        if validate_data {
            validate(&serde_json::from_slice(&bytes)?, name)?;
        }
        data.insert(name, bytes);
    }
    Ok((files, data))
}

fn stage(dir: &Path, bytes: &[u8]) -> Result<NamedTempFile> {
    let mut file = NamedTempFile::new_in(dir)?;
    file.write_all(bytes)?;
    file.as_file().sync_all()?;
    Ok(file)
}

/// 直前の内容が想定と一致した場合だけ置換する。新規作成は上書き禁止。
fn replace(
    root: &Path,
    name: &str,
    expected: Option<&Vec<u8>>,
    next: Option<NamedTempFile>,
) -> Result<()> {
    let target = root.join("metadata").join(name);
    check_path(root, &target)?;
    let current = match fs::read(&target) {
        Err(e) if e.kind() == ErrorKind::NotFound => None,
        other => Some(other?),
    };
    ensure!(
        current.as_ref() == expected,
        "復元中に外部で変更されました {name}"
    );
    if let Some(file) = next {
        check_path(root, file.path())?;
        if expected.is_some() {
            file.persist(target)?;
        } else {
            file.persist_noclobber(target)?;
        }
    } else if expected.is_some() {
        fs::remove_file(target)?;
    }
    Ok(())
}

fn apply(
    root: &Path,
    changes: Vec<(&'static str, Option<NamedTempFile>)>,
    before: &Snapshots,
    after: &Snapshots,
    safety: &str,
) -> Result<()> {
    let mut restored: Files = Vec::new();
    for (name, next) in changes {
        if let Err(cause) = replace(root, name, before.get(name), next) {
            let mut conflicts = Vec::new();
            for previous in restored.into_iter().rev() {
                let rollback = || -> Result<()> {
                    let dir = root.join("metadata");
                    check_path(root, &dir)?;
                    let old = before
                        .get(previous)
                        .map(|bytes| stage(&dir, bytes))
                        .transpose()?;
                    replace(root, previous, after.get(previous), old)
                };
                if rollback().is_err() {
                    conflicts.push(previous);
                }
            }
            if !conflicts.is_empty() {
                bail!(
                    "復元の巻き戻しを保留しました {} 安全用バックアップ {safety}",
                    conflicts.join(", ")
                );
            }
            return Err(cause);
        }
        restored.push(name);
    }
    Ok(())
}

fn restore(ctx: &Context, id: &str, body: &Value) -> Result<(u16, Value)> {
    restore_with_running(ctx, id, body, crate::store::is_konoasset_running())
}

fn restore_with_running(
    ctx: &Context,
    id: &str,
    body: &Value,
    running: Option<bool>,
) -> Result<(u16, Value)> {
    let mode = body.get("mode").map_or(Some("partial"), Value::as_str);
    let full = mode == Some("full");
    let expected = &body["expectedRemoved"];
    ensure!(
        !full || expected.is_array(),
        "メタデータ完全復元には除去予定ファイルの確認が必要です"
    );
    let allow_if_running = crate::resolve_allow_if_running(&ctx.config, body);
    ctx.check_write_with_running(running, allow_if_running)?;
    ensure!(
        matches!(mode, Some("partial" | "full")),
        "Invalid restore mode"
    );
    let base = ctx.backups_dir()?;
    let Some(item) = read_manifest(&base, id)? else {
        return Ok((404, json!({"error":format!("Backup not found: {id}")})));
    };
    ensure!(item["id"] == id, INCOMPLETE);
    ensure!(
        belongs(ctx, &item),
        "Backup belongs to another data directory"
    );
    let (files, after) = snapshots(&base, &item, true)?;
    let removed = |mut current: Files| -> Result<Files> {
        current.retain(|n| full && !files.contains(n));
        ensure!(!full || expected == &json!(current), CHANGED);
        Ok(current)
    };
    removed(metadata_files(ctx)?)?;
    let root = &ctx.library_root;
    let dir = root.join("metadata");
    fs::create_dir_all(&dir)?;
    let mut changes = Vec::new();
    for &name in &files {
        changes.push((name, Some(stage(&dir, &after[name])?)));
    }
    let reason = format!("pre_restore_{}", id.chars().take(15).collect::<String>());
    let safety = create_backup(ctx, &reason, false)?;
    let (existing, before) = snapshots(&base, &safety, false)?;
    let removed = removed(existing)?;
    changes.extend(removed.iter().map(|&name| (name, None)));
    ctx.check_write_with_running(running, allow_if_running)?;
    apply(
        root,
        changes,
        &before,
        &after,
        safety["id"].as_str().context(INCOMPLETE)?,
    )?;
    Ok((
        200,
        json!({"restoredBackupId":id,"mode":mode,"removedFiles":removed,"restoredFiles":files,"safetyBackup":safety}),
    ))
}

pub(super) fn route(
    ctx: &Context,
    path: &str,
    body: Option<&Value>,
) -> Result<Option<(u16, Value)>> {
    let result = match (path, body) {
        ("/api/backups", None) => (
            200,
            json!({"libraryId":ctx.library_id,"items":list(ctx,true)?}),
        ),
        ("/api/backups", Some(data)) => {
            let reason = text(&data["reason"]);
            (
                201,
                create_backup(
                    ctx,
                    if reason.is_empty() { "manual" } else { &reason },
                    true,
                )?,
            )
        }
        ("/api/backups/prune", Some(data)) => {
            let keep = match data.get("keep") {
                None => 10,
                Some(Value::String(s)) => s
                    .trim()
                    .parse()
                    .with_context(|| format!("invalid literal for int() with base 10: '{s}'"))?,
                Some(value) => value.as_i64().context("Invalid keep")?,
            };
            (200, prune(ctx, keep)?)
        }
        ("/api/backups/delete", Some(data)) => {
            let id = text(&data["backup_id"]);
            if let Some(item) = list(ctx, false)?.iter().find(|i| i["id"] == id) {
                remove(ctx, item)?;
                (200, json!({"ok":true,"deleted":id}))
            } else {
                (404, json!({"error":"backup not found"}))
            }
        }
        (p, Some(data)) if let Some(id) = item_id(p, "/api/backups/", "/restore") => {
            restore(ctx, id, data)?
        }
        _ => return Ok(None),
    };
    Ok(Some(result))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restore_rolls_back_only_its_changes() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path();
        let dir = root.join("metadata");
        fs::create_dir(&dir)?;
        let (a, b, c) = ("avatars.json", "worldObjects.json", "otherAssets.json");
        fs::write(dir.join(a), b"before")?;
        fs::write(dir.join(c), b"external")?;
        let before = HashMap::from([(a, b"before".to_vec()), (c, b"old".to_vec())]);
        let after = HashMap::from([(a, b"new".to_vec()), (b, b"added".to_vec())]);
        let changes = vec![
            (a, Some(stage(&dir, &after[a])?)),
            (b, Some(stage(&dir, &after[b])?)),
            (c, None),
        ];
        let error = apply(root, changes, &before, &after, "safety").unwrap_err();
        assert_eq!(
            error.to_string(),
            format!("復元中に外部で変更されました {c}")
        );
        assert_eq!(fs::read(dir.join(a))?, b"before");
        assert!(!dir.join(b).exists());
        assert_eq!(fs::read(dir.join(c))?, b"external");
        assert_eq!(fs::read_dir(&dir)?.count(), 2);
        Ok(())
    }

    #[test]
    fn refuse_invalid_or_linked_snapshots() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let base = temp.path();
        let (_, id) = reserve(base, "手動../:\\")?;
        assert!(id.ends_with("_手動_____"));
        let item = json!({"id":id,"files":["avatars.json"]});
        let path = base.join(&id).join("avatars.json");
        assert!(snapshots(base, &item, true).is_err());
        fs::write(&path, r#"{"version":3,"data":[{}]}"#)?;
        assert!(snapshots(base, &item, true).is_err());
        fs::write(&path, r#"{"version":3,"data":[]}"#)?;
        assert!(snapshots(base, &item, true).is_ok());
        fs::hard_link(&path, base.join("external"))?;
        assert!(snapshots(base, &item, true).is_err());
        for bad in [
            "",
            "../outside",
            "dir/file",
            r"..\outside",
            "x:stream",
            ".",
            "dir. ",
            "C:",
        ] {
            assert!(read_manifest(base, bad).is_err());
        }
        Ok(())
    }

    #[test]
    fn restore_denies_allow_if_running_body_when_config_disables_it() -> Result<()> {
        let _lock = crate::config::TEST_ROOT_LOCK
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let temp = tempfile::tempdir()?;
        let prev = std::env::var_os("KONOASSET_TEST_ROOT");
        unsafe {
            std::env::set_var("KONOASSET_TEST_ROOT", temp.path());
        }
        struct Guard(Option<std::ffi::OsString>);
        impl Drop for Guard {
            fn drop(&mut self) {
                unsafe {
                    match &self.0 {
                        Some(v) => std::env::set_var("KONOASSET_TEST_ROOT", v),
                        None => std::env::remove_var("KONOASSET_TEST_ROOT"),
                    }
                }
            }
        }
        let _guard = Guard(prev);

        let lib = temp.path().join("test_konoasset_data");
        let plugin = temp.path().join("plugin_data_test");
        fs::create_dir_all(lib.join("metadata"))?;
        fs::create_dir_all(&plugin)?;
        fs::write(
            lib.join("metadata").join("avatars.json"),
            r#"{"version":3,"data":[]}"#,
        )?;
        let cfg_path = temp.path().join("config.json");
        fs::write(
            &cfg_path,
            serde_json::to_vec_pretty(&json!({
                "konoasset_data_dir": lib,
                "plugin_data_dir": plugin,
                "port": 18322,
                "allow_write_while_running": false,
                "watch_dirs": [],
                "unity_projects": []
            }))?,
        )?;
        let ctx = Context::open(cfg_path)?;
        let backup = create_backup(&ctx, "test", true)?;
        let id = backup["id"].as_str().context("missing backup id")?;

        let err = restore_with_running(
            &ctx,
            id,
            &json!({"mode": "partial", "allowIfRunning": true}),
            Some(true),
        )
        .unwrap_err();
        assert!(
            err.downcast_ref::<crate::protection::Running>().is_some(),
            "expected Running error, got: {err}"
        );
        Ok(())
    }
}
