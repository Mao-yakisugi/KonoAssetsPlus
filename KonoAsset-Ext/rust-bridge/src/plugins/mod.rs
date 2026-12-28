//! プラグインの管理と HTTP 公開範囲。ネイティブ実行は起動直前にも再検証する。
mod catalog;
mod install;
mod manifest;
mod media;
pub(crate) mod native;

use crate::{
    http::{error, respond},
    protection::check_path,
};
use anyhow::{Context as _, Result, bail, ensure};
use axum::{
    http::{HeaderMap, StatusCode, request::Parts},
    response::Response,
};
use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64};
use catalog::*;
pub(crate) use catalog::{list, verified};
use manifest::*;
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashSet},
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
};

const MIB: usize = 1024 * 1024;

fn text(v: &Value) -> &str {
    v.as_str().unwrap_or_default().trim()
}
fn default<'a>(v: &'a Value, fallback: &'a str) -> &'a str {
    let s = text(v);
    if s.is_empty() { fallback } else { s }
}
fn filename(path: &Path) -> &str {
    path.file_name()
        .and_then(|v| v.to_str())
        .unwrap_or_default()
}
fn missing(message: String) -> anyhow::Error {
    std::io::Error::new(ErrorKind::NotFound, message).into()
}
fn is_missing(e: &anyhow::Error) -> bool {
    e.downcast_ref::<std::io::Error>()
        .is_some_and(|e| e.kind() == ErrorKind::NotFound)
}
fn is_conflict(e: &anyhow::Error) -> bool {
    e.downcast_ref::<std::io::Error>()
        .is_some_and(|e| e.kind() == ErrorKind::AlreadyExists)
}
fn header<'a>(h: &'a HeaderMap, name: &str) -> &'a str {
    h.get(name)
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default()
        .trim()
}

fn media_upload(path: &str) -> bool {
    let Some(tail) = path.strip_prefix("/api/plugins/") else {
        return false;
    };
    let mut parts = tail.split('/');
    matches!((parts.next(), parts.next(), parts.next(), parts.next()),
        (Some(id), Some("media"), Some(slot), None) if !id.is_empty() && !slot.is_empty())
}

fn binary(path: &str, headers: &HeaderMap) -> bool {
    media_upload(path)
        && !header(headers, "content-type")
            .split(';')
            .next()
            .unwrap_or_default()
            .trim()
            .eq_ignore_ascii_case("application/json")
}

pub(crate) fn body_limit(path: &str, headers: &HeaderMap) -> usize {
    match path {
        "/api/plugins/install/zip" | "/api/plugins/install/files" => 16 * MIB,
        _ if binary(path, headers) => 60 * MIB,
        // メディア専用。最大 60 MiB の Base64 とファイル名等の JSON 分のみを許容する。
        _ if media_upload(path) => 80 * MIB + 4096,
        _ => 10 * MIB,
    }
}

fn root(ctx: &crate::Context) -> Result<PathBuf> {
    let base = crate::config::plugin(&ctx.config);
    let dir = base.join("plugins");
    check_path(&base, &dir)?;
    fs::create_dir_all(&dir)?;
    crate::resolve(&dir)
}

pub(crate) fn initialize(ctx: &mut crate::Context, bundled: &Path) -> Result<()> {
    if !bundled.is_dir() {
        return Ok(());
    }
    let already_initialized = ctx.config["bundled_plugins_initialized"] == true;
    let seeded_ids: Vec<String> = ctx.config["bundled_plugins_seeded_ids"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default();
    let (next_seeded, changed) =
        install::bundled_sync(&root(ctx)?, bundled, already_initialized, &seeded_ids)?;
    if changed || !already_initialized || next_seeded != seeded_ids {
        let mut config = ctx.config.clone();
        config["bundled_plugins_initialized"] = json!(true);
        config["bundled_plugins_seeded_ids"] = json!(next_seeded);
        ctx.save_settings(config)?;
    }
    Ok(())
}

#[derive(Debug)]
pub(super) struct CorruptedState(pub(super) String);

impl std::fmt::Display for CorruptedState {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for CorruptedState {}

fn is_corrupted_state(e: &anyhow::Error) -> bool {
    e.downcast_ref::<CorruptedState>().is_some()
}

#[derive(Debug)]
struct LibraryChanged;

impl std::fmt::Display for LibraryChanged {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ライブラリが変更されました。画面を再読み込みしてください")
    }
}

impl std::error::Error for LibraryChanged {}

fn is_library_changed(e: &anyhow::Error) -> bool {
    e.downcast_ref::<LibraryChanged>().is_some()
}

pub(crate) struct ContextSnapshot {
    pub(crate) plugins_dir: PathBuf,
    pub(crate) allow_native_plugins: bool,
    pub(crate) stop_generation: u64,
    pub(crate) library_id: Option<String>,
    pub(crate) config: Value,
}

pub(crate) fn snapshot_context(
    ctx: &crate::Context,
    native: &native::Manager,
) -> Result<ContextSnapshot> {
    Ok(ContextSnapshot {
        plugins_dir: root(ctx)?,
        allow_native_plugins: ctx.config["allow_native_plugins"] == true,
        stop_generation: native.stop_generation(),
        library_id: ctx.library_id.clone(),
        config: ctx.config.clone(),
    })
}

/// 状態変更・起動コミット直前に `app.lock()` を再取得し、最新のポリシー・世代・ライブラリ ID を検証する。
/// ロック順序規約: `catalog::state_lock` -> `app.lock()` -> `native.state`。
fn verify_live_policy(
    app: &crate::App,
    snap: &ContextSnapshot,
    native: &native::Manager,
    require_native: bool,
) -> Result<(bool, u64)> {
    let ctx = app
        .lock()
        .map_err(|_| anyhow::anyhow!("設定を取得できません"))?;
    if ctx.library_id != snap.library_id {
        return Err(LibraryChanged.into());
    }
    let allow = ctx.config["allow_native_plugins"] == true;
    let generation = native.stop_generation();
    if require_native {
        ensure!(allow, "Native plugins are disabled by policy");
        ensure!(
            generation == snap.stop_generation,
            "停止要求またはポリシー変更によりネイティブプラグイン操作を中止しました"
        );
    }
    Ok((allow, generation))
}

fn open(config: &Value, path: &Path) -> Result<Response> {
    ensure!(
        !path.to_string_lossy().contains(['\0', '\r', '\n']),
        "Unsafe characters in plugins folder path"
    );
    if !crate::desktop::simulated(config)
        && let Err(e) = crate::desktop::open_directory(path)
    {
        return Ok(respond(
            StatusCode::BAD_REQUEST,
            json!({"ok":false,"pluginsDir":path,"error":e.to_string()}),
        ));
    }
    let method = if cfg!(windows) {
        "startfile"
    } else if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    };
    Ok(respond(
        StatusCode::OK,
        json!({"ok":true,"pluginsDir":path,"method":method}),
    ))
}

fn scan(dir: &Path, native: &native::Manager, bundled: &Path, allow: bool) -> Result<Value> {
    let mut result = list(dir, allow, Some(bundled)).inspect_err(|_| native.stop_all())?;
    let status = native.reconcile(&result, allow);
    let plugins = result["plugins"]
        .as_array_mut()
        .ok_or_else(|| anyhow::anyhow!("Invalid plugins array"))?;
    for item in plugins {
        if item["error"].is_null() {
            item["process"] = status[text(&item["id"])].clone();
        }
    }
    Ok(result)
}

fn toggle(
    app: &crate::App,
    snap: &ContextSnapshot,
    dir: &Path,
    pid: &str,
    native: &native::Manager,
    on: bool,
    expected: Option<(&str, Option<&str>)>,
) -> Result<Value> {
    let mut live_generation = snap.stop_generation;
    let mut result = match catalog::enable_checked_with_policy(
        dir,
        pid,
        on,
        snap.allow_native_plugins,
        expected,
        |is_native| {
            let (_, generation) = verify_live_policy(app, snap, native, is_native)?;
            live_generation = generation;
            Ok(())
        },
    ) {
        Ok(v) => v,
        Err(e) if is_conflict(&e) || is_library_changed(&e) => return Err(e),
        Err(e) => {
            native.stop(pid);
            return Err(e);
        }
    };
    if result["runtime"] == "native" {
        result["process"] = if on {
            match native.start_with_generation(dir, pid, true, live_generation) {
                Ok(v) => v,
                Err(e) => {
                    let _ = enable(dir, pid, false, false);
                    return Err(e);
                }
            }
        } else {
            native.stop(pid)
        };
    }
    Ok(result)
}

pub(crate) fn handle(
    app: &crate::App,
    snap: ContextSnapshot,
    native: &native::Manager,
    bundled: &Path,
    parts: &Parts,
    payload: Option<&[u8]>,
) -> Result<Response> {
    match route(app, &snap, native, bundled, parts, payload) {
        Err(e) if is_missing(&e) => Ok(error(StatusCode::NOT_FOUND, e)),
        Err(e) if is_corrupted_state(&e) => Ok(respond(
            StatusCode::INTERNAL_SERVER_ERROR,
            json!({
                "ok": false,
                "code": "plugins_state_corrupted",
                "error": e.to_string(),
                "recovery": "plugins_state.json をバックアップしたうえで JSON 構文を修復するか、別名に退避してから再読み込みしてください。"
            }),
        )),
        Err(e) if is_library_changed(&e) => Ok(respond(
            StatusCode::CONFLICT,
            json!({"code":"library_changed","error":e.to_string()}),
        )),
        Err(e) if is_conflict(&e) => Ok(respond(
            StatusCode::CONFLICT,
            json!({"error":e.to_string(),"conflict":true}),
        )),
        Err(e) => Ok(error(StatusCode::BAD_REQUEST, e)),
        res => res,
    }
}

fn test_folder_allowed(config: &Value, source: &str) -> bool {
    use crate::config;
    if !config::is_test_port(config) {
        return false;
    }
    let data = config::root(config);
    let path = Path::new(source);
    path.is_absolute()
        && (path.starts_with(&data) || path.starts_with(config::plugin(config)))
        && config::verify_target(config, &data).is_ok()
        && config::check_project_path(config, &json!({"projectPath": source})).is_ok()
}

fn route(
    app: &crate::App,
    snap: &ContextSnapshot,
    native: &native::Manager,
    bundled: &Path,
    parts: &Parts,
    payload: Option<&[u8]>,
) -> Result<Response> {
    let path = parts.uri.path();
    let post = payload.is_some();
    let bytes = payload.unwrap_or_default();
    let raw = post && binary(path, &parts.headers);
    let body: Value = if raw || bytes.is_empty() {
        json!({})
    } else {
        serde_json::from_slice(bytes)?
    };
    ensure!(body.is_object(), "Expected a JSON object");
    if !body["libraryId"].is_null()
        && (body["libraryId"].as_str().is_none()
            || body["libraryId"].as_str() != snap.library_id.as_deref())
    {
        return Ok(respond(
            StatusCode::CONFLICT,
            json!({"code":"library_changed","error":"ライブラリが変更されました。画面を再読み込みしてください"}),
        ));
    }
    let dir = snap.plugins_dir.as_path();
    let allow = snap.allow_native_plugins;
    let segments = path
        .strip_prefix("/api/plugins/")
        .unwrap_or_default()
        .split('/')
        .collect::<Vec<_>>();
    let unknown = || error(StatusCode::NOT_FOUND, format!("Unknown endpoint: {path}"));
    let value = match (post, segments.as_slice()) {
        (false, [""]) | (true, ["rescan"]) => {
            let live_allow = app
                .lock()
                .ok()
                .map_or(allow, |ctx| ctx.config["allow_native_plugins"] == true);
            scan(dir, native, bundled, live_allow)?
        }
        (false, ["orphaned-storage"]) => orphaned(dir)?,
        (false, ["bundled"]) => install::bundled_list(dir, bundled)?,
        (true, ["bundled", "install"]) => {
            let result = install::bundled_install(dir, bundled, &body)?;
            for item in result["installed"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|v| v["overwritten"] == true)
            {
                native.stop(text(&item["id"]));
            }
            result
        }
        (true, ["native-policy"]) => {
            let on = body["allowNativePlugins"]
                .as_bool()
                .context("allowNativePlugins must be a boolean")?;
            let stopping = {
                let mut ctx = app
                    .lock()
                    .map_err(|_| anyhow::anyhow!("設定を取得できません"))?;
                if ctx.library_id != snap.library_id {
                    return Ok(respond(
                        StatusCode::CONFLICT,
                        json!({"code":"library_changed","error":"ライブラリが変更されました。画面を再読み込みしてください"}),
                    ));
                }
                let mut candidate = ctx.config.clone();
                candidate["allow_native_plugins"] = json!(on);
                ctx.save_settings(candidate)?;
                ctx.sync_read_snapshot();
                (!on).then(|| native.detach_all())
            };
            if let Some(stopping) = stopping {
                stopping.finish();
            }
            json!({"ok":true,"allowNativePlugins":on})
        }
        (true, ["open-folder"]) => return open(&snap.config, dir),
        (true, ["install", method @ ("files" | "folder" | "zip")]) => {
            if *method == "folder" && !test_folder_allowed(&snap.config, text(&body["folderPath"]))
            {
                return Ok(error(
                    StatusCode::FORBIDDEN,
                    "Folder installation is restricted to the test environment",
                ));
            }
            let item = install::upload_with_policy(dir, method, &body, allow, |is_native| {
                verify_live_policy(app, snap, native, is_native)?;
                Ok(())
            })?;
            if item["overwritten"] == true {
                native.stop(text(&item["id"]));
            }
            return Ok(respond(StatusCode::CREATED, item));
        }
        (false, [pid, "files", name @ ..]) if !name.is_empty() => {
            return media::serve(dir, id(pid)?, &name.join("/"), None);
        }
        (false, [pid, "media", slot]) => {
            return media::serve(dir, id(pid)?, slot, Some(&parts.headers));
        }
        (_, [pid, "media", rest @ ..]) => {
            let pid = id(pid)?;
            require(dir, pid, "theme")?;
            match (post, rest) {
                (false, []) => media::list_slots(dir, pid)?,
                (true, [slot, "delete"]) => media::delete(dir, pid, Some(slot))?,
                (true, [slot]) if raw => {
                    let name = crate::percent_decode(header(&parts.headers, "x-filename"));
                    media::upload(dir, pid, slot, &name, bytes)?
                }
                (true, [slot]) => {
                    let data = BASE64.decode(text(&body["dataBase64"]))?;
                    media::upload(dir, pid, slot, text(&body["filename"]), &data)?
                }
                _ => return Ok(unknown()),
            }
        }
        (_, [pid, action]) => {
            let pid = id(pid)?;
            match (post, *action) {
                (false, "logs") => native.logs(pid),
                (_, "storage") => storage(dir, pid, post.then_some(&body))?,
                (true, "open-folder") => return open(&snap.config, &find(dir, pid)?),
                (true, "approve") => {
                    let mut result = approve_with_policy(dir, pid, &body, allow, || {
                        verify_live_policy(app, snap, native, true)?;
                        Ok(())
                    })?;
                    if body["enable"] == true {
                        let enabled = toggle(app, snap, dir, pid, native, true, None)?;
                        result["enabled"] = json!(true);
                        result["process"] = enabled["process"].clone();
                    }
                    result
                }
                (true, "revoke") => {
                    native.stop(pid);
                    revoke(dir, pid)?
                }
                (true, "stop") => {
                    let status = native.stop(pid);
                    if let Err(e) = enable(dir, pid, false, allow)
                        && !is_missing(&e)
                    {
                        return Err(e);
                    }
                    status
                }
                (true, "uninstall") => {
                    native.stop(pid);
                    uninstall(dir, pid, body["deleteStorage"] == true)?
                }
                (true, "purge-storage") => purge(dir, pid)?,
                (true, "toggle") => toggle(
                    app,
                    snap,
                    dir,
                    pid,
                    native,
                    body["enabled"]
                        .as_bool()
                        .context("enabled must be a boolean")?,
                    match (body.get("expectedRuntime"), body.get("expectedHash")) {
                        (None, None) => None,
                        (Some(Value::String(runtime)), digest)
                            if matches!(runtime.as_str(), "sandbox" | "native") =>
                        {
                            Some((
                                runtime,
                                digest
                                    .map(|v| v.as_str().context("expectedHash must be a string"))
                                    .transpose()?,
                            ))
                        }
                        _ => bail!("Invalid expected plugin runtime"),
                    },
                )?,
                _ => return Ok(unknown()),
            }
        }
        _ => return Ok(unknown()),
    };
    Ok(respond(StatusCode::OK, value))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_overhead_is_only_allowed_for_media_uploads() {
        let mut headers = HeaderMap::new();
        let media = "/api/plugins/demo/media/banner";
        assert_eq!(body_limit(media, &headers), 60 * MIB);
        headers.insert(
            "content-type",
            "application/json; charset=utf-8".parse().unwrap(),
        );
        assert_eq!(body_limit(media, &headers), 80 * MIB + 4096);
        for path in [
            "/api/plugins/demo/storage",
            "/api/plugins/demo/media/banner/delete",
            "/api/plugins/demo/media/",
            "/api/plugins/demo/media",
        ] {
            assert_eq!(body_limit(path, &headers), 10 * MIB);
        }
    }

    fn fixture(dir: &Path, manifest: Value) -> Result<PathBuf> {
        let p = dir.join(text(&manifest["id"]));
        fs::create_dir_all(&p)?;
        fs::write(p.join("manifest.json"), serde_json::to_vec(&manifest)?)?;
        Ok(p)
    }

    #[test]
    fn approval_is_bound_to_contents_permissions_and_command() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let dir = tmp.path();
        let pid = "native-test";
        let p = fixture(
            dir,
            json!({"id":pid,"name":"試験","version":"1","runtime":"native",
            "permissions":["backend:process","storage"],"backend":{"runner":"python","entry":"local.py","transport":"none"}}),
        )?;
        fs::write(p.join("local.py"), b"# fixture")?;
        let mut approval = json!({"expectedHash":hash(&p)?,"expectedPermissions":"storage"});
        assert!(approve(dir, pid, &approval, true).is_err());
        approval["expectedPermissions"] = json!(["storage"]);
        assert!(approve(dir, pid, &approval, true).is_err());
        approval["expectedPermissions"] = json!(["storage", "backend:process"]);
        assert!(approve(dir, pid, &approval, false).is_err());
        approve(dir, pid, &approval, true)?;
        enable(dir, pid, true, true)?;
        assert_eq!(
            verified(dir, pid, true)?["backend"]["commandPreview"],
            "python local.py"
        );
        assert!(verified(dir, pid, false).is_err());
        fs::write(p.join("local.py"), b"# changed")?;
        assert!(verified(dir, pid, true).is_err());
        assert_eq!(state(dir)?[pid]["trust"]["approved"], false);
        assert_eq!(state(dir)?[pid]["enabled"], false);
        fs::write(p.join("local.py"), b"# fixture")?;
        assert!(verified(dir, pid, true).is_err());
        approve(dir, pid, &approval, true)?;
        let mut changed = state(dir)?;
        changed[pid]["trust"]["approvedCommand"] = json!("node local.js");
        save(dir, &changed)?;
        assert_eq!(
            list(dir, true, None)?["plugins"][0]["trustStatus"],
            "tampered"
        );
        assert_eq!(
            list(dir, true, None)?["plugins"][0]["trustStatus"],
            "unapproved"
        );
        approve(dir, pid, &approval, true)?;
        fs::remove_file(p.join("local.py"))?;
        assert_eq!(list(dir, true, None)?["errorCount"], 1);
        assert_eq!(state(dir)?[pid]["trust"]["approved"], false);
        Ok(())
    }

    #[test]
    fn invalid_manifest_is_isolated_and_outside_files_are_rejected() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let dir = tmp.path();
        let good = fixture(
            dir,
            json!({"id":"valid","version":"1","name":"試験","permissions":["theme","theme"]}),
        )?;
        fixture(
            dir,
            json!({"id":"bad","name":"不正","version":"1","permissions":["network:local"]}),
        )?;
        let result = list(dir, false, None)?;
        assert_eq!(result["errorCount"], 1);
        assert_eq!(result["plugins"][1]["permissions"], json!(["theme"]));
        assert!(storage(dir, "valid", None).is_err());
        for name in [
            "../a.js",
            "%2E%2E%2Fa.js",
            "C:/a.js",
            "nested\\a.js",
            "program.exe",
            "x:stream.js",
            "nul.js",
        ] {
            assert!(resolve_file(&good, name, None).is_err(), "{name}");
        }
        fs::write(dir.join("outside.js"), "outside")?;
        fs::hard_link(dir.join("outside.js"), good.join("inside.js"))?;
        assert!(resolve_file(&good, "inside.js", None).is_err());
        assert!(hash(&good).is_err());
        Ok(())
    }

    #[test]
    fn nested_pack_installs_only_declared_plugins_and_detects_changes() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let dir = tmp.path().join("plugins");
        let pack = tmp.path().join("bundle");
        let nested = pack.join("bundled_plugins");
        let pid = "example";
        fixture(&nested, json!({"id":pid,"name":"同梱","version":"1"}))?;
        fs::write(
            nested.join("pack.json"),
            r#"{"plugins":{"example":{"defaultEnabled":false}}}"#,
        )?;
        fs::create_dir(&dir)?;
        assert_eq!(install::bundled_list(&dir, &pack)?["totalCount"], 1);
        let data = install::bundled_install(&dir, &pack, &json!({"pluginIds":[pid]}))?;
        assert_eq!(data["installed"][0]["enabled"], false);
        assert_eq!(
            list(&dir, false, Some(&pack))?["plugins"][0]["provenance"]["official"],
            true
        );
        fs::write(dir.join(pid).join("new.js"), b"changed")?;
        assert_eq!(
            list(&dir, false, Some(&pack))?["plugins"][0]["provenance"]["official"],
            false
        );
        Ok(())
    }

    #[test]
    fn bundled_sync_adds_new_plugins_without_restoring_removed_and_updates_version() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let dir = tmp.path().join("plugins");
        let pack = tmp.path().join("bundled_plugins");
        fs::create_dir(&dir)?;

        // 既存環境（v0.1 相当）: legacy-kept(v1.0.0) のみ導入済み＆ON＆データあり、legacy-removed は手動削除済み
        fixture(
            &dir,
            json!({"id":"legacy-kept","name":"既存","version":"1.0.0","permissions":["storage"]}),
        )?;
        enable(&dir, "legacy-kept", true, false)?;
        let mut st = state(&dir)?;
        st["legacy-kept"]["storage"] = json!({"note":"keep-me"});
        save(&dir, &st)?;

        // 新パック（v0.2 相当）: legacy-kept が v1.1.0 に更新、new-plugin 追加、retired-plugin 引退
        fixture(
            &pack,
            json!({"id":"legacy-kept","name":"既存","version":"1.1.0","permissions":["storage"]}),
        )?;
        fixture(
            &pack,
            json!({"id":"legacy-removed","name":"削除済み","version":"1.0.0"}),
        )?;
        fixture(
            &pack,
            json!({"id":"retired-plugin","name":"引退","version":"1.0.0"}),
        )?;
        fixture(
            &pack,
            json!({"id":"new-plugin","name":"新規","version":"1.0.0"}),
        )?;
        fs::write(
            pack.join("pack.json"),
            r#"{
              "version": "1.3.0",
              "plugins": {
                "legacy-kept": { "defaultEnabled": true, "legacyInitial": true },
                "legacy-removed": { "defaultEnabled": true, "legacyInitial": true },
                "retired-plugin": { "defaultEnabled": false, "legacyInitial": true, "retired": true },
                "new-plugin": { "defaultEnabled": false }
              }
            }"#,
        )?;

        let (seeded, changed) = install::bundled_sync(&dir, &pack, true, &[])?;
        assert!(changed);
        assert!(dir.join("new-plugin").is_dir());
        assert!(!dir.join("legacy-removed").exists());
        assert!(!dir.join("retired-plugin").exists());
        assert_eq!(parse(&dir.join("legacy-kept"))?.0["version"], "1.1.0");
        let st_after = state(&dir)?;
        assert_eq!(st_after["legacy-kept"]["enabled"], true);
        assert_eq!(st_after["legacy-kept"]["storage"]["note"], "keep-me");
        assert_eq!(st_after["new-plugin"]["enabled"], false);
        assert_eq!(install::bundled_list(&dir, &pack)?["totalCount"], 3);

        // 2回目は差分なし、かつユーザーが new-plugin を削除しても復活しない
        let (seeded2, changed2) = install::bundled_sync(&dir, &pack, true, &seeded)?;
        assert!(!changed2);
        assert_eq!(seeded, seeded2);
        fs::remove_dir_all(dir.join("new-plugin"))?;
        let (_, changed3) = install::bundled_sync(&dir, &pack, true, &seeded2)?;
        assert!(!changed3);
        assert!(!dir.join("new-plugin").exists());
        Ok(())
    }

    #[test]
    fn bundled_sync_updates_same_version_official_plugin_when_content_hash_differs() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let dir = tmp.path().join("plugins");
        let pack = tmp.path().join("bundled_plugins");
        fs::create_dir(&dir)?;

        // インストール済み: 前回公式配布時のハッシュが記録された未改変の 2.0.0
        let inst_dir = fixture(
            &dir,
            json!({
                "id": "official-theme-pack",
                "name": "テーマパック",
                "version": "2.0.0",
                "author": "KonoAsset+Plus Official",
                "permissions": ["storage", "theme"]
            }),
        )?;
        fs::write(inst_dir.join("renderer.js"), b"/* old 2.0.0 build */")?;
        let orig_hash = hash(&inst_dir)?;
        enable(&dir, "official-theme-pack", true, false)?;
        let mut st = state(&dir)?;
        st["official-theme-pack"]["storage"] = json!({"theme": "sakura"});
        st["official-theme-pack"]["installOrigin"] = json!("bundled");
        st["official-theme-pack"]["bundledHash"] = json!(orig_hash);
        save(&dir, &st)?;

        // 同梱側: 同じ version 2.0.0 のまま renderer.js が更新された状態を再現
        let bundled_dir = fixture(
            &pack,
            json!({
                "id": "official-theme-pack",
                "name": "テーマパック",
                "version": "2.0.0",
                "author": "KonoAsset+Plus Official",
                "permissions": ["storage", "theme"]
            }),
        )?;
        fs::write(bundled_dir.join("renderer.js"), b"/* new i18n build */")?;
        fs::write(
            pack.join("pack.json"),
            r#"{"version":"1.3.0","plugins":{"official-theme-pack":{"defaultEnabled":false,"legacyInitial":true}}}"#,
        )?;

        // 同期前はハッシュ不一致により official=false かつ updateAvailable=true
        assert_eq!(
            list(&dir, false, Some(&pack))?["plugins"][0]["provenance"]["official"],
            false
        );
        assert_eq!(
            install::bundled_list(&dir, &pack)?["items"][0]["updateAvailable"],
            true
        );

        // bundled_sync で最新公式版へ自動同期され、official=true へ回復＆設定保持される
        let (seeded, changed) =
            install::bundled_sync(&dir, &pack, true, &["official-theme-pack".into()])?;
        assert!(changed);
        assert_eq!(seeded, vec!["official-theme-pack".to_string()]);
        assert_eq!(
            fs::read_to_string(dir.join("official-theme-pack").join("renderer.js"))?,
            "/* new i18n build */"
        );
        assert_eq!(
            list(&dir, false, Some(&pack))?["plugins"][0]["provenance"]["official"],
            true
        );
        assert_eq!(
            install::bundled_list(&dir, &pack)?["items"][0]["updateAvailable"],
            false
        );
        let st_after = state(&dir)?;
        assert_eq!(st_after["official-theme-pack"]["enabled"], true);
        assert_eq!(st_after["official-theme-pack"]["storage"]["theme"], "sakura");
        Ok(())
    }

    #[test]
    fn bundled_sync_preserves_legacy_same_version_local_edits_and_backs_up_legacy_upgrades()
    -> Result<()> {
        // 条件1: 旧形式（installOrigin/bundledHash 未記録）・同版で renderer.js 追記＋custom.txt 追加 → 消失せず保持
        {
            let tmp = tempfile::tempdir()?;
            let dir = tmp.path().join("plugins");
            let pack = tmp.path().join("bundled_plugins");
            fs::create_dir(&dir)?;

            let inst_dir = fixture(
                &dir,
                json!({
                    "id": "official-theme-pack",
                    "name": "テーマパック",
                    "version": "2.1.0",
                    "author": "KonoAsset+Plus Official",
                    "permissions": ["storage", "theme"]
                }),
            )?;
            fs::write(inst_dir.join("renderer.js"), b"/* official */\n// user edit")?;
            fs::write(inst_dir.join("custom.txt"), b"user extra file")?;
            let mut st = state(&dir)?;
            st["official-theme-pack"] = json!({"enabled": true, "storage": {"custom": "A"}});
            save(&dir, &st)?;

            let bundled_dir = fixture(
                &pack,
                json!({
                    "id": "official-theme-pack",
                    "name": "テーマパック",
                    "version": "2.1.0",
                    "author": "KonoAsset+Plus Official",
                    "permissions": ["storage", "theme"]
                }),
            )?;
            fs::write(bundled_dir.join("renderer.js"), b"/* official */")?;
            fs::write(
                pack.join("pack.json"),
                r#"{"version":"2.1.0","plugins":{"official-theme-pack":{"defaultEnabled":true}}}"#,
            )?;

            assert_eq!(
                install::bundled_list(&dir, &pack)?["items"][0]["updateAvailable"],
                false
            );
            let (_, changed) =
                install::bundled_sync(&dir, &pack, true, &["official-theme-pack".into()])?;
            assert!(!changed);
            assert_eq!(
                fs::read_to_string(inst_dir.join("renderer.js"))?,
                "/* official */\n// user edit"
            );
            assert_eq!(
                fs::read_to_string(inst_dir.join("custom.txt"))?,
                "user extra file"
            );
            assert_eq!(state(&dir)?["official-theme-pack"]["storage"]["custom"], "A");
        }

        // 条件2: 旧形式・同版で custom.txt だけ追加 → 消失せず保持
        {
            let tmp = tempfile::tempdir()?;
            let dir = tmp.path().join("plugins");
            let pack = tmp.path().join("bundled_plugins");
            fs::create_dir(&dir)?;

            let inst_dir = fixture(
                &dir,
                json!({
                    "id": "official-theme-pack",
                    "name": "テーマパック",
                    "version": "2.1.0",
                    "author": "KonoAsset+Plus Official",
                    "permissions": ["storage", "theme"]
                }),
            )?;
            fs::write(inst_dir.join("renderer.js"), b"/* official */")?;
            fs::write(inst_dir.join("custom.txt"), b"only added file")?;
            let mut st = state(&dir)?;
            st["official-theme-pack"] = json!({"enabled": true, "storage": {"custom": "A"}});
            save(&dir, &st)?;

            let bundled_dir = fixture(
                &pack,
                json!({
                    "id": "official-theme-pack",
                    "name": "テーマパック",
                    "version": "2.1.0",
                    "author": "KonoAsset+Plus Official",
                    "permissions": ["storage", "theme"]
                }),
            )?;
            fs::write(bundled_dir.join("renderer.js"), b"/* official */")?;
            fs::write(
                pack.join("pack.json"),
                r#"{"version":"2.1.0","plugins":{"official-theme-pack":{"defaultEnabled":true}}}"#,
            )?;

            let (_, changed) =
                install::bundled_sync(&dir, &pack, true, &["official-theme-pack".into()])?;
            assert!(!changed);
            assert_eq!(
                fs::read_to_string(inst_dir.join("custom.txt"))?,
                "only added file"
            );
            assert_eq!(state(&dir)?["official-theme-pack"]["storage"]["custom"], "A");
        }

        // 条件3: 旧形式・旧版（2.0.0 -> 2.1.0）のアップグレード時は更新しつつ編集前フォルダを復元可能バックアップへ退避
        {
            let tmp = tempfile::tempdir()?;
            let dir = tmp.path().join("plugins");
            let pack = tmp.path().join("bundled_plugins");
            fs::create_dir(&dir)?;

            let inst_dir = fixture(
                &dir,
                json!({
                    "id": "official-theme-pack",
                    "name": "テーマパック",
                    "version": "2.0.0",
                    "author": "KonoAsset+Plus Official",
                    "permissions": ["storage", "theme"]
                }),
            )?;
            fs::write(inst_dir.join("renderer.js"), b"/* old 2.0.0 + local tweak */")?;
            fs::write(inst_dir.join("custom.txt"), b"legacy local file")?;
            let mut st = state(&dir)?;
            st["official-theme-pack"] = json!({"enabled": true, "storage": {"custom": "A"}});
            save(&dir, &st)?;

            let bundled_dir = fixture(
                &pack,
                json!({
                    "id": "official-theme-pack",
                    "name": "テーマパック",
                    "version": "2.1.0",
                    "author": "KonoAsset+Plus Official",
                    "permissions": ["storage", "theme"]
                }),
            )?;
            fs::write(bundled_dir.join("renderer.js"), b"/* official 2.1.0 */")?;
            fs::write(
                pack.join("pack.json"),
                r#"{"version":"2.1.0","plugins":{"official-theme-pack":{"defaultEnabled":true}}}"#,
            )?;

            let (_, changed) =
                install::bundled_sync(&dir, &pack, true, &["official-theme-pack".into()])?;
            assert!(changed);
            assert_eq!(
                fs::read_to_string(dir.join("official-theme-pack").join("renderer.js"))?,
                "/* official 2.1.0 */"
            );
            assert_eq!(state(&dir)?["official-theme-pack"]["storage"]["custom"], "A");

            // 退避バックアップに編集内容・追加ファイルが残っていることを検証
            let backup_root = dir.join(".bundled_backups");
            let backups: Vec<PathBuf> = fs::read_dir(&backup_root)?
                .filter_map(Result::ok)
                .map(|e| e.path())
                .collect();
            assert_eq!(backups.len(), 1);
            assert_eq!(
                fs::read_to_string(backups[0].join("renderer.js"))?,
                "/* old 2.0.0 + local tweak */"
            );
            assert_eq!(
                fs::read_to_string(backups[0].join("custom.txt"))?,
                "legacy local file"
            );
        }
        Ok(())
    }

    #[test]
    fn bundled_sync_protects_newer_version_foreign_author_and_user_modified_plugins() -> Result<()>
    {
        let tmp = tempfile::tempdir()?;
        let dir = tmp.path().join("plugins");
        let pack = tmp.path().join("bundled_plugins");
        fs::create_dir(&dir)?;

        // 1. 導入済みが新しいバージョン（2.2.0 > 同梱 2.1.0）→ ダウングレードせず保護
        let newer_inst = fixture(
            &dir,
            json!({
                "id": "official-theme-pack",
                "name": "テーマパック",
                "version": "2.2.0",
                "author": "KonoAsset+Plus Official",
                "permissions": ["storage"]
            }),
        )?;
        fs::write(newer_inst.join("renderer.js"), b"/* v2.2.0 newer */")?;

        let bundled_theme = fixture(
            &pack,
            json!({
                "id": "official-theme-pack",
                "name": "テーマパック",
                "version": "2.1.0",
                "author": "KonoAsset+Plus Official",
                "permissions": ["storage"]
            }),
        )?;
        fs::write(bundled_theme.join("renderer.js"), b"/* v2.1.0 bundled */")?;

        // 2. 同一 ID でも作者が異なる（LocalTest 1.8.0 vs 公式 2.1.0）→ 別作者実装を保護
        let foreign_inst = fixture(
            &dir,
            json!({
                "id": "official-asset-notes",
                "name": "独自メモ",
                "version": "1.8.0",
                "author": "LocalTest",
                "permissions": ["storage"]
            }),
        )?;
        fs::write(foreign_inst.join("renderer.js"), b"/* foreign impl */")?;

        let bundled_notes = fixture(
            &pack,
            json!({
                "id": "official-asset-notes",
                "name": "公式メモ",
                "version": "2.1.0",
                "author": "KonoAsset+Plus Official",
                "permissions": ["storage"]
            }),
        )?;
        fs::write(bundled_notes.join("renderer.js"), b"/* official notes */")?;

        // 3. 公式配布後にユーザーが中身を改変したプラグイン → bundledHash 不一致で保護
        let modified_inst = fixture(
            &dir,
            json!({
                "id": "official-library-insights",
                "name": "インサイト",
                "version": "2.0.0",
                "author": "KonoAsset+Plus Official",
                "permissions": ["storage"]
            }),
        )?;
        fs::write(modified_inst.join("renderer.js"), b"/* official 2.0.0 */")?;
        let orig_hash = hash(&modified_inst)?;
        let mut st = state(&dir)?;
        st["official-library-insights"] = json!({
            "enabled": true,
            "storage": {"theme": "custom"},
            "installOrigin": "bundled",
            "bundledHash": orig_hash
        });
        save(&dir, &st)?;
        // ユーザーがローカルで編集
        fs::write(modified_inst.join("renderer.js"), b"/* user edited */")?;

        let bundled_insights = fixture(
            &pack,
            json!({
                "id": "official-library-insights",
                "name": "インサイト",
                "version": "2.1.0",
                "author": "KonoAsset+Plus Official",
                "permissions": ["storage"]
            }),
        )?;
        fs::write(bundled_insights.join("renderer.js"), b"/* official 2.1.0 */")?;

        fs::write(
            pack.join("pack.json"),
            r#"{"version":"2.1.0","plugins":{"official-theme-pack":{},"official-asset-notes":{},"official-library-insights":{}}}"#,
        )?;

        // bundled_list の updateAvailable もすべて false（自動置換・誤更新表示なし）
        let listed = install::bundled_list(&dir, &pack)?;
        for item in listed["items"].as_array().unwrap() {
            assert_eq!(
                item["updateAvailable"], false,
                "unexpected updateAvailable for {}",
                item["id"]
            );
        }

        // bundled_sync を実行しても 3 件とも上書きされない
        let (_, changed) = install::bundled_sync(
            &dir,
            &pack,
            true,
            &[
                "official-theme-pack".into(),
                "official-asset-notes".into(),
                "official-library-insights".into(),
            ],
        )?;
        assert!(!changed);
        assert_eq!(parse(&newer_inst)?.0["version"], "2.2.0");
        assert_eq!(
            fs::read_to_string(newer_inst.join("renderer.js"))?,
            "/* v2.2.0 newer */"
        );
        assert_eq!(parse(&foreign_inst)?.0["author"], "LocalTest");
        assert_eq!(parse(&foreign_inst)?.0["version"], "1.8.0");
        assert_eq!(
            fs::read_to_string(foreign_inst.join("renderer.js"))?,
            "/* foreign impl */"
        );
        assert_eq!(parse(&modified_inst)?.0["version"], "2.0.0");
        assert_eq!(
            fs::read_to_string(modified_inst.join("renderer.js"))?,
            "/* user edited */"
        );
        Ok(())
    }

    fn test_app(tmp: &Path, allow_native: bool) -> Result<(crate::App, PathBuf)> {
        let lib = tmp.join("library");
        let plugin_data = tmp.join("plugin_data");
        fs::create_dir_all(lib.join("metadata"))?;
        fs::create_dir_all(&plugin_data)?;
        let cfg_path = plugin_data.join("config.json");
        let cfg = json!({
            "konoasset_data_dir": lib,
            "plugin_data_dir": plugin_data,
            "port": 18322,
            "allow_native_plugins": allow_native,
            "watch_dirs": [],
            "unity_projects": []
        });
        fs::write(&cfg_path, serde_json::to_vec_pretty(&cfg)?)?;
        let ctx = crate::Context {
            config: cfg,
            library_root: lib,
            library_id: Some("lib-1".into()),
            path: cfg_path,
            managed: false,
            db: None,
            desktop: Default::default(),
            watch_cache: Default::default(),
            settings_changed: tokio::sync::watch::channel(()).0,
            read_snapshot: Default::default(),
        };
        ctx.sync_read_snapshot();
        let plugins_dir = root(&ctx)?;
        Ok((std::sync::Arc::new(std::sync::Mutex::new(ctx)), plugins_dir))
    }

    fn post_parts(uri: &str) -> Parts {
        axum::http::Request::builder()
            .method("POST")
            .uri(uri)
            .body(())
            .unwrap()
            .into_parts()
            .0
    }

    #[test]
    fn high01_kill_switch_blocks_stale_native_approve_and_toggle() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let (app, dir) = test_app(tmp.path(), true)?;
        let native = native::Manager::new(18322);
        let pid = "native-race";
        let p = fixture(
            &dir,
            json!({"id":pid,"name":"競合試験","version":"1","runtime":"native",
            "permissions":["backend:process"],"backend":{"runner":"python","entry":"local.py","transport":"none"}}),
        )?;
        fs::write(p.join("local.py"), b"# fixture")?;
        let digest = hash(&p)?;

        // リクエスト A が snapshot_context を取得した直後に Kill Switch が割り込むシナリオ
        let snap_for_approve = {
            let ctx = app.lock().unwrap();
            snapshot_context(&ctx, &native)?
        };
        {
            let mut ctx = app.lock().unwrap();
            ctx.config["allow_native_plugins"] = json!(false);
            let pending = native.detach_all();
            drop(ctx);
            pending.finish();
        }
        let approve_body = serde_json::to_vec(&json!({
            "expectedHash": digest,
            "expectedPermissions": ["backend:process"],
            "enable": true
        }))?;
        let res = handle(
            &app,
            snap_for_approve,
            &native,
            tmp.path(),
            &post_parts(&format!("/api/plugins/{pid}/approve")),
            Some(&approve_body),
        )?;
        assert_eq!(res.status(), StatusCode::BAD_REQUEST);
        assert_ne!(state(&dir)?[pid]["trust"]["approved"], true);
        assert_ne!(state(&dir)?[pid]["enabled"], true);

        // 承認済み状態でも、snapshot 取得後に Kill Switch で世代が進んだ場合は toggle / 起動を拒否
        {
            let mut ctx = app.lock().unwrap();
            ctx.config["allow_native_plugins"] = json!(true);
        }
        approve(&dir, pid, &json!({"expectedHash": digest}), true)?;
        let snap_for_toggle = {
            let ctx = app.lock().unwrap();
            snapshot_context(&ctx, &native)?
        };
        let stale_gen = snap_for_toggle.stop_generation;
        {
            let mut ctx = app.lock().unwrap();
            ctx.config["allow_native_plugins"] = json!(false);
            let pending = native.detach_all();
            drop(ctx);
            pending.finish();
        }
        let toggle_body = serde_json::to_vec(&json!({"enabled": true}))?;
        let res = handle(
            &app,
            snap_for_toggle,
            &native,
            tmp.path(),
            &post_parts(&format!("/api/plugins/{pid}/toggle")),
            Some(&toggle_body),
        )?;
        assert_eq!(res.status(), StatusCode::BAD_REQUEST);
        assert_eq!(state(&dir)?[pid]["enabled"], false);
        assert!(
            native
                .start_with_generation(&dir, pid, true, stale_gen)
                .is_err()
        );
        Ok(())
    }

    #[test]
    fn high02_concurrent_storage_and_revoke_preserve_both_updates() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let dir = tmp.path().join("plugins");
        let pid = "race-plugin";
        let p = fixture(
            &dir,
            json!({"id":pid,"name":"競合保存","version":"1","runtime":"native",
            "permissions":["backend:process","storage"],"backend":{"runner":"python","entry":"local.py","transport":"none"}}),
        )?;
        fs::write(p.join("local.py"), b"# fixture")?;
        approve(&dir, pid, &json!({"expectedHash": hash(&p)?}), true)?;
        enable(&dir, pid, true, true)?;

        let (entered_tx, entered_rx) = std::sync::mpsc::channel();
        let (release_tx, release_rx) = std::sync::mpsc::channel();
        let dir_storage = dir.clone();
        let t_storage = std::thread::spawn(move || {
            crate::library_io::IO_PAUSE.set(Some((
                "plugins_storage_before_save",
                Box::new(move || {
                    let _ = entered_tx.send(());
                    let _ = release_rx.recv();
                }),
            )));
            storage(&dir_storage, pid, Some(&json!({"key":"k","value":"v"})))
        });

        entered_rx.recv().unwrap();
        let (revoke_done_tx, revoke_done_rx) = std::sync::mpsc::channel();
        let dir_revoke = dir.clone();
        let t_revoke = std::thread::spawn(move || {
            let res = revoke(&dir_revoke, pid);
            let _ = revoke_done_tx.send(());
            res
        });

        // storage が排他ロックを保持している間、revoke は先に完了できない。
        assert!(
            revoke_done_rx
                .recv_timeout(std::time::Duration::from_millis(80))
                .is_err()
        );
        release_tx.send(()).unwrap();
        t_storage.join().unwrap()?;
        t_revoke.join().unwrap()?;

        // 両方の更新が欠落せずに残り、承認取り消しが上書き復活しないことを検証。
        let final_state = state(&dir)?;
        assert_eq!(final_state[pid]["storage"]["k"], "v");
        assert_eq!(final_state[pid]["enabled"], false);
        assert_eq!(final_state[pid]["trust"]["approved"], false);
        Ok(())
    }

    #[test]
    fn medium02_native_policy_checks_library_id_syncs_snapshot_and_detaches() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let (app, _dir) = test_app(tmp.path(), true)?;
        let native = native::Manager::new(18322);
        let snap = {
            let ctx = app.lock().unwrap();
            snapshot_context(&ctx, &native)?
        };
        let gen_before = native.stop_generation();

        // 正常に無効化すると read_snapshot と stop_generation が原子的に更新される
        let off_body = serde_json::to_vec(&json!({"allowNativePlugins": false}))?;
        let res = handle(
            &app,
            snap,
            &native,
            tmp.path(),
            &post_parts("/api/plugins/native-policy"),
            Some(&off_body),
        )?;
        assert_eq!(res.status(), StatusCode::OK);
        assert_ne!(native.stop_generation(), gen_before);
        {
            let ctx = app.lock().unwrap();
            assert_eq!(ctx.config["allow_native_plugins"], false);
            let rs = ctx.read_snapshot.read().unwrap();
            assert_eq!(rs.config["allow_native_plugins"], false);
        }

        // ライブラリ切替後の古いスナップショットでは 409 Conflict で拒否される
        let stale_snap = {
            let ctx = app.lock().unwrap();
            snapshot_context(&ctx, &native)?
        };
        {
            let mut ctx = app.lock().unwrap();
            ctx.library_id = Some("lib-2".into());
        }
        let on_body = serde_json::to_vec(&json!({"allowNativePlugins": true}))?;
        let res = handle(
            &app,
            stale_snap,
            &native,
            tmp.path(),
            &post_parts("/api/plugins/native-policy"),
            Some(&on_body),
        )?;
        assert_eq!(res.status(), StatusCode::CONFLICT);
        assert_eq!(app.lock().unwrap().config["allow_native_plugins"], false);
        Ok(())
    }

    #[test]
    fn corrupted_plugins_state_blocks_read_and_write_without_overwriting() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let (app, dir) = test_app(tmp.path(), false)?;
        let native = native::Manager::new(18322);

        // 公式プラグイン相当の sandbox プラグインを 2 件配置
        for pid in ["p-one", "p-two"] {
            let pdir = dir.join(pid);
            fs::create_dir_all(&pdir)?;
            fs::write(
                pdir.join("manifest.json"),
                serde_json::to_vec(&json!({
                    "id": pid,
                    "name": pid,
                    "version": "1.0.0",
                    "runtime": "sandbox",
                    "permissions": ["storage"]
                }))?,
            )?;
        }

        // 正常状態で有効化＋ストレージ保存
        enable(&dir, "p-one", true, false)?;
        enable(&dir, "p-two", true, false)?;
        storage(
            &dir,
            "p-one",
            Some(&json!({"key": "saved", "value": {"ignored": ["x", "y"]}})),
        )?;

        // plugins_state.json の末尾 `}` を欠損させて破損状態を作る
        let state_path = dir.join("plugins_state.json");
        let valid_bytes = fs::read(&state_path)?;
        assert!(valid_bytes.len() > 2);
        let mut corrupted = valid_bytes.clone();
        while corrupted.last().is_some_and(|b| b.is_ascii_whitespace()) {
            corrupted.pop();
        }
        assert_eq!(corrupted.pop(), Some(b'}'));
        fs::write(&state_path, &corrupted)?;

        // 1) GET /api/plugins は HTTP 200 ではなく 500 + code=plugins_state_corrupted を返し元ファイルを保持
        let get_parts = axum::http::Request::builder()
            .method("GET")
            .uri("/api/plugins/")
            .body(())?
            .into_parts()
            .0;
        let snap1 = {
            let ctx = app.lock().unwrap();
            snapshot_context(&ctx, &native)?
        };
        let res_list = handle(&app, snap1, &native, tmp.path(), &get_parts, None)?;
        assert_eq!(res_list.status(), StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(fs::read(&state_path)?, corrupted);

        // 2) POST /api/plugins/p-one/toggle も 500 で拒否し、元ファイルの内容が 1 バイトも変わらない
        let snap2 = {
            let ctx = app.lock().unwrap();
            snapshot_context(&ctx, &native)?
        };
        let toggle_body = serde_json::to_vec(&json!({"enabled": true}))?;
        let res_toggle = handle(
            &app,
            snap2,
            &native,
            tmp.path(),
            &post_parts("/api/plugins/p-one/toggle"),
            Some(&toggle_body),
        )?;
        assert_eq!(res_toggle.status(), StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(fs::read(&state_path)?, corrupted);

        // 3) 直接 catalog API を呼んでも破損エラーとなり上書きしない
        assert!(list(&dir, false, None).is_err());
        assert!(enable(&dir, "p-one", true, false).is_err());
        assert!(storage(&dir, "p-one", Some(&json!({"key": "k", "value": 1}))).is_err());
        assert_eq!(fs::read(&state_path)?, corrupted);
        Ok(())
    }
}
