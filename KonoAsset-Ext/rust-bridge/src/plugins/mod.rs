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

pub(crate) struct ContextSnapshot {
    pub(crate) plugins_dir: PathBuf,
    pub(crate) allow_native_plugins: bool,
    pub(crate) library_id: Option<String>,
    pub(crate) config: Value,
}

pub(crate) fn snapshot_context(ctx: &crate::Context) -> Result<ContextSnapshot> {
    Ok(ContextSnapshot {
        plugins_dir: root(ctx)?,
        allow_native_plugins: ctx.config["allow_native_plugins"] == true,
        library_id: ctx.library_id.clone(),
        config: ctx.config.clone(),
    })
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
    dir: &Path,
    pid: &str,
    native: &native::Manager,
    on: bool,
    allow: bool,
    expected: Option<(&str, Option<&str>)>,
) -> Result<Value> {
    let mut result = match catalog::enable_checked(dir, pid, on, allow, expected) {
        Ok(v) => v,
        Err(e) if is_conflict(&e) => return Err(e),
        Err(e) => {
            native.stop(pid);
            return Err(e);
        }
    };
    if result["runtime"] == "native" {
        result["process"] = if on {
            match native.start(dir, pid, allow) {
                Ok(v) => v,
                Err(e) => {
                    enable(dir, pid, false, allow)?;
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
        (false, [""]) | (true, ["rescan"]) => scan(dir, native, bundled, allow)?,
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
            {
                let mut ctx = app
                    .lock()
                    .map_err(|_| anyhow::anyhow!("設定を取得できません"))?;
                let mut candidate = ctx.config.clone();
                candidate["allow_native_plugins"] = json!(on);
                ctx.save_settings(candidate)?;
            }
            if !on {
                native.stop_all();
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
            let item = install::upload(dir, method, &body, allow)?;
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
                    let mut result = approve(dir, pid, &body, allow)?;
                    if body["enable"] == true {
                        let enabled = toggle(dir, pid, native, true, allow, None)?;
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
                    dir,
                    pid,
                    native,
                    body["enabled"]
                        .as_bool()
                        .context("enabled must be a boolean")?,
                    allow,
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
}
