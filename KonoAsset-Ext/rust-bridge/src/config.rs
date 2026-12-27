//! Python 版 PluginConfig と同じ JSON を読み書きする。
use std::{
    env,
    fs::{self, File, OpenOptions},
    io::ErrorKind,
    path::{Path, PathBuf},
};

use anyhow::{Context, Result, ensure};
use axum::http::Uri;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde_json::{Value, json};
use tempfile::Builder;

use crate::resolve;

#[path = "../../../shared/bridge_security/ports.rs"]
mod ports;
pub(crate) use ports::DEFAULT_BRIDGE_PORT;
pub use ports::RESERVED_TEST_PORT as TEST_PORT;
#[cfg(windows)]
#[path = "../../../shared/bridge_security/safe_path.rs"]
mod safe_path;
#[path = "../../../shared/bridge_security/secrets.rs"]
pub(crate) mod secrets;
pub(crate) mod shortcuts;
#[cfg(test)]
mod tests;

pub(crate) const MIN_MAX_BACKUPS: i64 = 1;
pub(crate) const MAX_MAX_BACKUPS: i64 = 200;
pub(crate) const DEFAULT_MAX_BACKUPS: i64 = 30;

pub(crate) fn defaults() -> Value {
    json!({
        "konoasset_data_dir": "",
        "plugin_data_dir": "",
        "watch_dirs": [],
        "watch_extensions": [".zip", ".unitypackage", ".7z", ".rar", ".fbx", ".vrm"],
        "unity_projects": [],
        "booth_auto_mode": false,
        "booth_auto_register_purchased": false,
        "booth_capture_unpurchased": false,
        "auto_flush_on_exit": true,
        "allow_write_while_running": false,
        "ui_theme": "light",
        "ui_lang": "ja",
        "ui_lang_auto": true,
        "host": "127.0.0.1",
        "port": DEFAULT_BRIDGE_PORT,
        "share_original": false,
        "max_backups": 30,
        "watch_interval_sec": 5.0,
        "allowed_origins": [],
        "allowed_extension_ids": [],
        "api_token": "",
        "require_auth_token": true,
        "mcp_enabled": false,
        "rest_api_enabled": false,
        "mcp_token": "",
        "mcp_allow_write": false,
        "r18_import_enabled": true,
        "mcp_r18_allow_persistent": false,
        "mcp_local_full_token_enabled": false,
        "mcp_local_full_token": "",
        "mcp_trusted_native_readonly_tools": [],
        "sensitive_keywords": [
            "r-18", "r18", "r-18g", "r18g", "18禁", "nsfw", "成人向け",
            "成年向け", "erotic", "hentai", "センシティブ"
        ],
        "allow_native_plugins": false,
        "max_native_plugin_processes": 5,
        "unity_toggle_hotkey_enabled": true,
        "unity_toggle_hotkey": "F9",
        "app_shortcuts_enabled": true,
        "app_shortcut_bindings": {},
        "bundled_plugins_initialized": false,
        "bundled_plugins_seeded_ids": []
    })
}

fn language(value: &Value) -> Option<&'static str> {
    let code = value
        .as_str()?
        .trim()
        .to_ascii_lowercase()
        .replace('_', "-");
    match code.as_str() {
        "zh" | "zh-cn" | "zh-sg" | "zh-hans" => Some("zh-CN"),
        "zh-tw" | "zh-hk" | "zh-mo" | "zh-hant" => Some("zh-TW"),
        _ => match code.split('-').next()? {
            "ja" => Some("ja"),
            "en" => Some("en"),
            "ko" => Some("ko"),
            _ => None,
        },
    }
}

// normalize_ui_lang(strict=True) は空入力と未対応の言語で文言が異なる。
fn language_error(value: &Value) -> String {
    let raw = match value {
        Value::Null => return "Unsupported ui_lang: None".into(),
        Value::Bool(false) => return "Unsupported ui_lang: False".into(),
        Value::Bool(true) => "True".to_string(),
        Value::String(s) => s.trim().to_owned(),
        Value::Number(n) if n.as_f64() == Some(0.0) => return format!("Unsupported ui_lang: {n}"),
        Value::Array(a) if a.is_empty() => return "Unsupported ui_lang: []".into(),
        Value::Object(o) if o.is_empty() => return "Unsupported ui_lang: {}".into(),
        _ => value.to_string(),
    };
    let text = if raw.is_empty() {
        value.as_str().unwrap_or_default()
    } else {
        &raw
    };
    let quote = if text.contains('\'') && !text.contains('"') {
        '"'
    } else {
        '\''
    };
    let mut message = format!("Unsupported ui_lang: {quote}");
    for c in text.chars() {
        match c {
            '\n' => message.push_str("\\n"),
            '\r' => message.push_str("\\r"),
            '\t' => message.push_str("\\t"),
            c if c.is_control() => message.push_str(&format!("\\x{:02x}", c as u32)),
            _ => {
                if c == quote || c == '\\' {
                    message.push('\\');
                }
                message.push(c);
            }
        }
    }
    message.push(quote);
    if !raw.is_empty() {
        message.push_str(" (allowed: ja, en, ko, zh-CN, zh-TW)");
    }
    message
}

fn initial_paths(path: &Path) -> Result<Value> {
    let data = match env::var_os("KONOASSET_DATA_DIR") {
        Some(dir) => PathBuf::from(dir),
        None => dirs::document_dir()
            .or_else(|| dirs::home_dir().map(|home| home.join("Documents")))
            .context("ドキュメントフォルダーを取得できません")?
            .join("KonoAssetPlus"),
    };
    let plugin = match env::var_os("KONOASSET_EXT_DATA_DIR") {
        Some(dir) => PathBuf::from(dir),
        None => resolve(parent(path))?,
    };
    Ok(json!({"konoasset_data_dir": data, "plugin_data_dir": plugin}))
}

fn parent(path: &Path) -> &Path {
    path.parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."))
}

pub(crate) fn validate_allowed_origin(origin: &str) -> Result<String> {
    ensure!(
        !origin.is_empty()
            && !origin.ends_with('/')
            && !origin.chars().any(|c| c.is_whitespace() || c.is_control())
            && !origin.contains(['*', '@', '?', '#']),
        concat!(
            "不正なオリジン形式です: {}（例: http",
            "://localhost:3000）"
        ),
        origin
    );
    let uri: Uri = origin.parse().with_context(|| {
        format!(
            concat!(
                "不正なオリジン形式です: {}（例: http",
                "://localhost:3000）"
            ),
            origin
        )
    })?;
    let scheme = uri
        .scheme_str()
        .map(str::to_ascii_lowercase)
        .with_context(|| format!("不正なオリジン形式です: {origin}"))?;
    ensure!(
        matches!(
            scheme.as_str(),
            "http" | "https" | "chrome-extension" | "moz-extension" | "tauri"
        ),
        "許可されていないスキームです: {origin}"
    );
    ensure!(
        uri.query().is_none() && (uri.path().is_empty() || uri.path() == "/"),
        "オリジンにパスやクエリは含められません: {origin}"
    );
    let authority = uri
        .authority()
        .with_context(|| format!("ホストが指定されていません: {origin}"))?;
    let host = authority.host().to_ascii_lowercase();
    ensure!(
        !host.is_empty() && !host.contains('*') && !authority.as_str().contains('@'),
        "不正なホスト名です: {origin}"
    );
    let port = authority.port_u16();
    // port_u16() は未指定と解析不能を区別しない。不正なポートを省略形に変換しない。
    ensure!(
        port != Some(0) && (port.is_some() || authority.as_str().eq_ignore_ascii_case(&host)),
        "不正なポート番号です: {origin}"
    );
    match scheme.as_str() {
        "http" | "https" => {
            ensure!(
                matches!(host.as_str(), "127.0.0.1" | "localhost" | "[::1]"),
                "{scheme}:// オリジンはループバック (127.0.0.1, localhost, [::1]) のみ許可されます: {origin}"
            );
        }
        "tauri" => {
            ensure!(
                host == "localhost" && authority.port_u16().is_none(),
                concat!(
                    "tauri:// オリジンは tauri",
                    "://localhost のみ許可されます: {}"
                ),
                origin
            );
        }
        "chrome-extension" | "moz-extension" => {
            ensure!(
                authority.port_u16().is_none()
                    && host != "."
                    && host != ".."
                    && !host.split('.').any(str::is_empty)
                    && host
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.')),
                "不正な拡張機能オリジンです: {origin}"
            );
        }
        _ => {}
    }
    match (scheme.as_str(), port) {
        ("http", Some(80)) | ("https", Some(443)) | (_, None) => Ok(format!("{scheme}://{host}")),
        (_, Some(port)) => Ok(format!("{scheme}://{host}:{port}")),
    }
}

fn is_valid_extension_id_entry(raw: &str) -> bool {
    if raw.is_empty() || raw.len() > 256 || raw.trim() != raw {
        return false;
    }
    let body = raw
        .strip_prefix("chrome-extension://")
        .or_else(|| raw.strip_prefix("moz-extension://"))
        .unwrap_or(raw);
    if body.is_empty() || body == "." || body == ".." || body.contains("://") {
        return false;
    }
    if body.split('.').any(str::is_empty) {
        return false;
    }
    body.chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
}

fn is_valid_mcp_tool_name(raw: &str) -> bool {
    if raw.is_empty() || raw.len() > 128 || raw.trim() != raw {
        return false;
    }
    let Some(rest) = raw.strip_prefix("plugin.") else {
        return false;
    };
    let segments: Vec<&str> = rest.split('.').collect();
    segments.len() >= 2
        && segments.iter().all(|seg| {
            !seg.is_empty()
                && seg
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
        })
}

fn validate_string_allowlist(cfg: &Value, key: &str, validator: fn(&str) -> bool) -> Result<()> {
    let arr = cfg[key]
        .as_array()
        .ok_or_else(|| anyhow::anyhow!("設定項目 {key} は文字列配列である必要があります"))?;
    for item in arr {
        let s = item
            .as_str()
            .ok_or_else(|| anyhow::anyhow!("設定項目 {key} の要素は文字列である必要があります"))?;
        ensure!(
            validator(s),
            "設定項目 {key} に不正な値が含まれています: {s}"
        );
    }
    Ok(())
}

pub fn load(path: &Path) -> Result<Value> {
    let raw = match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).context("設定ファイルの JSON が不正です")?,
        Err(e) if e.kind() == ErrorKind::NotFound => initial_paths(path)?,
        Err(e) => return Err(e.into()),
    };
    ensure!(raw.is_object(), "設定にはオブジェクトが必要です");
    for key in ["konoasset_data_dir", "plugin_data_dir"] {
        ensure!(raw[key].is_string(), "設定項目 {key} がありません");
    }
    let mut cfg = defaults();
    if let Some(obj) = cfg.as_object_mut() {
        for (key, default) in obj {
            if let Some(value) = raw.get(key) {
                *default = value.clone();
            }
        }
    }
    let resolved_lang = match language(&cfg["ui_lang"]) {
        Some(lang) => lang,
        None => {
            eprintln!(
                "[konoasset-ext] WARN: {} -> falling back to 'ja'",
                language_error(&cfg["ui_lang"])
            );
            "ja"
        }
    };
    cfg["ui_lang"] = json!(resolved_lang);
    cfg["app_shortcut_bindings"] = shortcuts::clean(&cfg["app_shortcut_bindings"]);
    if !cfg["bundled_plugins_seeded_ids"].is_array() {
        cfg["bundled_plugins_seeded_ids"] = json!([]);
    }
    for item in cfg["allowed_origins"]
        .as_array_mut()
        .context("allowed_origins は文字列配列である必要があります")?
    {
        let raw = item
            .as_str()
            .context("allowed_origins の要素は文字列である必要があります")?;
        *item = Value::String(validate_allowed_origin(raw)?);
    }
    validate_string_allowlist(&cfg, "allowed_extension_ids", is_valid_extension_id_entry)?;
    validate_string_allowlist(
        &cfg,
        "mcp_trusted_native_readonly_tools",
        is_valid_mcp_tool_name,
    )?;
    #[cfg(any(test, debug_assertions, feature = "test-mode"))]
    if parent(path)
        .file_name()
        .is_some_and(|s| s == "plugin_data_test")
    {
        cfg["port"] = json!(TEST_PORT);
    }
    ensure!(
        cfg["port"].as_u64().is_some_and(|n| n <= u16::MAX as u64),
        "不正なポートです"
    );
    ensure!(cfg["share_original"].is_boolean(), "Invalid sharing mode");
    if is_test_port(&cfg) {
        verify_target(&cfg, &root(&cfg))?;
    }

    // api_token が未設定・空の場合のみ生成し、require_auth_token の明示値 (true / false) は維持する。
    if cfg["api_token"].as_str().is_none_or(str::is_empty) {
        let mut bytes = [0_u8; 24];
        getrandom::fill(&mut bytes)
            .map_err(|e| anyhow::anyhow!("認証情報を生成できません: {e}"))?;
        cfg["api_token"] = json!(URL_SAFE_NO_PAD.encode(bytes));
        save(path, &cfg)?;
    }
    Ok(cfg)
}

pub fn save(path: &Path, cfg: &Value) -> Result<()> {
    let directory = parent(path);
    fs::create_dir_all(directory)?;
    let mut file = Builder::new()
        .prefix(".config.")
        .suffix(".tmp")
        .make_in(directory, create_restricted_temp_file)?;
    restrict_file_to_current_user(file.as_file())?;
    serde_json::to_writer_pretty(&mut file, cfg)?;
    file.as_file().sync_all()?;
    file.persist(path).map_err(|e| e.error)?;
    Ok(())
}

#[cfg(windows)]
fn create_restricted_temp_file(path: &Path) -> std::io::Result<File> {
    use std::os::windows::fs::OpenOptionsExt;

    const GENERIC_READ: u32 = 0x8000_0000;
    const GENERIC_WRITE: u32 = 0x4000_0000;
    const WRITE_DAC: u32 = 0x0004_0000;

    OpenOptions::new()
        .create_new(true)
        .access_mode(GENERIC_READ | GENERIC_WRITE | WRITE_DAC)
        .open(path)
}

#[cfg(unix)]
fn create_restricted_temp_file(path: &Path) -> std::io::Result<File> {
    use std::os::unix::fs::OpenOptionsExt;

    OpenOptions::new()
        .create_new(true)
        .read(true)
        .write(true)
        .mode(0o600)
        .open(path)
}

#[cfg(not(any(windows, unix)))]
fn create_restricted_temp_file(path: &Path) -> std::io::Result<File> {
    OpenOptions::new()
        .create_new(true)
        .read(true)
        .write(true)
        .open(path)
}

#[cfg(unix)]
pub(crate) fn restrict_file_to_current_user(file: &File) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;

    file.set_permissions(fs::Permissions::from_mode(0o600))
}

#[cfg(not(any(windows, unix)))]
pub(crate) fn restrict_file_to_current_user(_file: &File) -> std::io::Result<()> {
    Ok(())
}

#[cfg(windows)]
#[path = "../../../shared/bridge_security/win_acl.rs"]
mod win_acl;

#[cfg(windows)]
pub(crate) fn restrict_file_to_current_user(file: &File) -> std::io::Result<()> {
    win_acl::restrict_file_to_current_user(file)
}

/// テスト専用マジックポート（18322）判定。
/// リリースビルド（`not(any(test, debug_assertions, feature = "test-mode"))`）では常に `false` を返す。
#[inline]
pub fn is_test_port_num(port: u16) -> bool {
    #[cfg(any(test, debug_assertions, feature = "test-mode"))]
    {
        port == TEST_PORT
    }
    #[cfg(not(any(test, debug_assertions, feature = "test-mode")))]
    {
        let _ = port;
        false
    }
}

#[inline]
pub fn is_test_port(cfg: &Value) -> bool {
    #[cfg(any(test, debug_assertions, feature = "test-mode"))]
    {
        cfg["port"].as_u64() == Some(u64::from(TEST_PORT))
    }
    #[cfg(not(any(test, debug_assertions, feature = "test-mode")))]
    {
        let _ = cfg;
        false
    }
}

pub(crate) fn check_project_path(cfg: &Value, patch: &Value) -> Result<()> {
    if is_test_port(cfg)
        && let Some(path) = patch["projectPath"].as_str().filter(|s| !s.is_empty())
    {
        let project = resolve(Path::new(path))?;
        ensure!(
            project.starts_with(resolve(&root(cfg))?)
                || project.starts_with(resolve(&plugin(cfg))?),
            "テスト環境外のパスは使用できません"
        );
    }
    Ok(())
}

// API では接続先やトークンなどを直接書き換えられないようにする。
pub fn patch(cfg: &Value, patch: &Value) -> Result<(Value, bool)> {
    let mut next = cfg.clone();
    let mut rebuild = false;
    if let Some(mode) = patch.get("share_original") {
        ensure!(mode.is_boolean(), "Invalid sharing mode");
    }
    if patch.get("ui_lang").is_some() {
        next["ui_lang_auto"] = json!(patch["ui_lang_auto"] == true);
    }
    for (key, value) in patch
        .as_object()
        .context("設定にはオブジェクトが必要です")?
    {
        let valid = match key.as_str() {
            "ui_lang" => {
                next[key] = json!(language(value).with_context(|| language_error(value))?);
                continue;
            }
            "konoasset_data_dir" | "plugin_data_dir" | "ui_theme" => value.is_string(),
            "watch_dirs" | "watch_extensions" => value
                .as_array()
                .is_some_and(|items| items.iter().all(Value::is_string)),
            "unity_projects" => value
                .as_array()
                .is_some_and(|items| items.iter().all(|item| item["path"].is_string())),
            "max_backups" => value
                .as_i64()
                .is_some_and(|n| (MIN_MAX_BACKUPS..=MAX_MAX_BACKUPS).contains(&n)),
            "share_original"
            | "booth_auto_mode"
            | "booth_auto_register_purchased"
            | "booth_capture_unpurchased"
            | "auto_flush_on_exit"
            | "allow_write_while_running"
            | "ui_lang_auto" => value.is_boolean(),
            _ => continue,
        };
        ensure!(valid, "設定項目 {key} の形式が不正です");
        if matches!(key.as_str(), "plugin_data_dir" | "konoasset_data_dir") && cfg[key] != *value {
            validate_dir_path(
                key,
                value.as_str().unwrap_or_default(),
                key == "plugin_data_dir",
            )?;
        }
        if key == "watch_dirs"
            && cfg[key] != *value
            && let Some(items) = value.as_array()
        {
            for item in items {
                validate_dir_path("watch_dirs", item.as_str().unwrap_or_default(), false)?;
            }
        }
        if key == "unity_projects"
            && cfg[key] != *value
            && let Some(items) = value.as_array()
        {
            for item in items {
                validate_dir_path(
                    "unity_projects[].path",
                    item["path"].as_str().unwrap_or_default(),
                    false,
                )?;
            }
        }
        if matches!(
            key.as_str(),
            "konoasset_data_dir"
                | "plugin_data_dir"
                | "watch_dirs"
                | "watch_extensions"
                | "share_original"
                | "max_backups"
        ) && cfg[key] != *value
        {
            rebuild = true;
        }
        next[key] = value.clone();
    }
    if rebuild {
        ensure!(
            root(&next).is_absolute(),
            "保存先には絶対パスを指定してください"
        );
    }
    if is_test_port(&next) {
        verify_target(&next, &root(&next))?;
    }
    Ok((next, rebuild))
}

// 追加設定や入れ子のオブジェクトにも認証情報が残らないようにする。
fn strip_secrets(value: &mut Value) {
    match value {
        Value::Object(fields) => {
            fields.retain(|key, _| {
                !secrets::is_secret_field(key) && !secrets::contains_credential(key)
            });
            fields.values_mut().for_each(strip_secrets);
        }
        Value::Array(items) => items.iter_mut().for_each(strip_secrets),
        Value::String(s) if secrets::contains_credential(s) => *value = Value::Null,
        _ => {}
    }
}

pub fn public(cfg: &Value) -> Value {
    let mut data = cfg.clone();
    if let Some(fields) = data.as_object_mut() {
        for key in ["mcp_token", "mcp_local_full_token"] {
            let configured = fields
                .remove(key)
                .is_some_and(|v| v.as_str().is_some_and(|s| !s.is_empty()));
            fields.insert(format!("{key}_configured"), json!(configured));
        }
    }
    strip_secrets(&mut data);
    data
}

pub fn environment(cfg: &Value) -> &'static str {
    if is_test_port(cfg) {
        "TEST"
    } else if cfg["share_original"] == true {
        "SHARED"
    } else {
        "PLUS"
    }
}

pub fn root(cfg: &Value) -> PathBuf {
    PathBuf::from(cfg["konoasset_data_dir"].as_str().unwrap_or_default())
}

pub fn plugin(cfg: &Value) -> PathBuf {
    PathBuf::from(cfg["plugin_data_dir"].as_str().unwrap_or_default())
}

fn preference_path(file: &Path) -> Result<PathBuf> {
    let raw: Value = serde_json::from_slice(&fs::read(file)?)?;
    let data = raw.get("data").unwrap_or(&raw);
    Ok(PathBuf::from(
        data["dataDirPath"]
            .as_str()
            .context("保存先を取得できません")?,
    ))
}

#[cfg(any(test, debug_assertions, feature = "test-mode"))]
fn verify_test(cfg: &Value, target: &Path, base: &Path) -> Result<()> {
    let base = resolve(base)?;
    let data = base.join("test_konoasset_data");
    let plugin_dir = base.join("plugin_data_test");
    ensure!(
        resolve(target)? == data
            && resolve(&root(cfg))? == data
            && resolve(&plugin(cfg))? == plugin_dir,
        "テスト保存先が一致しません"
    );
    let watch = cfg["watch_dirs"]
        .as_array()
        .context("watch_dirs が不正です")?;
    let projects = cfg["unity_projects"]
        .as_array()
        .context("unity_projects が不正です")?;
    for entry in watch.iter().chain(projects.iter().map(|p| &p["path"])) {
        let path = resolve(Path::new(entry.as_str().context("パスが不正です")?))?;
        ensure!(
            path.starts_with(&data) || path.starts_with(&plugin_dir),
            "テスト環境外のパスは使用できません"
        );
    }
    Ok(())
}

pub fn verify_target(cfg: &Value, target: &Path) -> Result<()> {
    #[cfg(any(test, debug_assertions, feature = "test-mode"))]
    if is_test_port(cfg) {
        let base =
            env::var_os("KONOASSET_TEST_ROOT").context("KONOASSET_TEST_ROOT が未設定です")?;
        return verify_test(cfg, target, Path::new(&base));
    }
    let local = PathBuf::from(env::var_os("LOCALAPPDATA").context("LOCALAPPDATA が未設定です")?);
    let plus = local.join("dev.konoassets.plus.app");
    let prefs = plus.join("preference.json");
    ensure!(
        prefs.is_file(),
        "Plus本体で保存先を設定してから再試行してください"
    );
    let path = preference_path(&prefs)?;
    let target = resolve(target)?;
    ensure!(
        path.is_absolute() && resolve(&path)? == target,
        "本体とブリッジの保存先が一致しません"
    );

    let selected = plus.join("library-selection.json").try_exists()?;
    if selected {
        let approved = crate::identity::selection()?;
        ensure!(
            approved.is_some_and(|s| s["share_original"] == cfg["share_original"]),
            "本体の共有承認・保存先を確認してください"
        );
    }
    let original = local.join("dev.konoasset.app").join("preference.json");
    if cfg["share_original"] == true {
        ensure!(
            selected || !original.try_exists()?,
            "Plus本体で共有を承認してください"
        );
        return Ok(());
    }
    if original.try_exists()? {
        let source = preference_path(&original)?;
        ensure!(
            source.is_absolute() && !target.starts_with(resolve(&source)?),
            "本家との共有設定を確認してください"
        );
    }
    let marker = plus.join("private-library.txt");
    ensure!(
        marker.is_file() && resolve(Path::new(&fs::read_to_string(marker)?))? == target,
        "専用フォルダー以外への書き込みには共有の明示設定が必要です"
    );
    Ok(())
}

#[cfg(test)]
pub(crate) static TEST_ROOT_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn validate_dir_path(key: &str, raw: &str, check_writable: bool) -> Result<()> {
    let raw = raw.trim();
    ensure!(!raw.is_empty(), "{key} を空にはできません");

    let p = Path::new(raw);
    #[cfg(windows)]
    safe_path::validate_local_safe_dir(p).map_err(|e| {
        anyhow::anyhow!("{key} に安全なローカルドライブの絶対パスを指定してください ({e})")
    })?;
    #[cfg(not(windows))]
    {
        ensure!(p.is_absolute(), "{key} には絶対パスを指定してください");
        ensure!(
            !p.components()
                .any(|c| matches!(c, std::path::Component::ParentDir)),
            "{key} に '..' は指定できません"
        );
    }

    // is_dir() でリンクを辿る前に、親鎖を含めたシンボリックリンク／リパースポイントを拒否する
    let root = p
        .ancestors()
        .last()
        .with_context(|| format!("{key} のルートディレクトリを取得できません"))?;
    crate::protection::check_path(root, p).with_context(|| {
        format!("{key} に危険なパス（シンボリックリンク／リパースポイント等）は指定できません")
    })?;

    ensure!(p.is_dir(), "{key} には既存のディレクトリを指定してください");

    #[cfg(windows)]
    {
        let canonical =
            dunce::canonicalize(p).with_context(|| format!("{key} の正規化に失敗しました"))?;
        ensure!(
            matches!(
                canonical.components().next(),
                Some(std::path::Component::Prefix(prefix))
                    if matches!(prefix.kind(), std::path::Prefix::Disk(_))
            ),
            "{key} の実体パスがローカルドライブではありません"
        );
    }

    if check_writable {
        // SEC-03: PID 固定名を廃止し、ランダム名＋自動削除 RAII の NamedTempFile を使用する
        tempfile::NamedTempFile::new_in(p)
            .with_context(|| format!("{key} に書き込み権限がありません"))?;
    }

    Ok(())
}

#[cfg(test)]
mod plugin_data_dir_tests {
    use super::*;

    #[test]
    fn patch_rejects_invalid_plugin_and_konoasset_data_dir() {
        let tmp = tempfile::tempdir().unwrap();
        let base_dir = tmp.path().to_string_lossy().to_string();
        let cfg = json!({
            "konoasset_data_dir": base_dir,
            "plugin_data_dir": base_dir,
        });
        let parent_dir = tmp.path().join("..").join("escape");
        let missing_dir = tmp.path().join("does_not_exist");
        let valid_dir = tmp.path().join("sub");
        fs::create_dir_all(&valid_dir).unwrap();

        for key in ["plugin_data_dir", "konoasset_data_dir"] {
            assert!(patch(&cfg, &json!({ key: "" })).is_err());
            assert!(patch(&cfg, &json!({ key: "relative/path" })).is_err());
            assert!(patch(&cfg, &json!({ key: parent_dir.to_string_lossy() })).is_err());
            assert!(patch(&cfg, &json!({ key: missing_dir.to_string_lossy() })).is_err());
            assert!(patch(&cfg, &json!({ key: valid_dir.to_string_lossy() })).is_ok());
        }
    }

    #[test]
    fn validate_dir_path_accepts_tempdir_and_leaves_no_probe() {
        let dir = tempfile::tempdir().unwrap();
        validate_dir_path("plugin_data_dir", dir.path().to_str().unwrap(), true).unwrap();
        let entries: Vec<_> = fs::read_dir(dir.path()).unwrap().collect();
        assert!(
            entries.is_empty(),
            "write probe left stray files: {entries:?}"
        );
    }

    #[cfg(windows)]
    #[test]
    fn validate_dir_path_rejects_unc_and_device_paths() {
        for bad in [
            r"\\server\share\dir",
            "//server/share/dir",
            r"\\?\UNC\server\share\dir",
            r"\\.\C:\Windows",
            r"\\?\C:\Windows",
        ] {
            assert!(
                validate_dir_path("plugin_data_dir", bad, false).is_err(),
                "should reject {bad}"
            );
        }
    }

    #[cfg(windows)]
    #[test]
    fn validate_dir_path_rejects_junction() {
        let base = tempfile::tempdir().unwrap();
        let target = base.path().join("target");
        let link = base.path().join("junction");
        fs::create_dir(&target).unwrap();
        let status = std::process::Command::new("cmd")
            .args([
                "/d",
                "/c",
                "mklink",
                "/j",
                link.to_str().unwrap(),
                target.to_str().unwrap(),
            ])
            .status()
            .unwrap();
        assert!(status.success(), "mklink /j failed");
        let res = validate_dir_path("plugin_data_dir", link.to_str().unwrap(), false);
        let child_res = validate_dir_path(
            "plugin_data_dir",
            link.join("nested").to_str().unwrap(),
            false,
        );
        let _ = fs::remove_dir(&link);
        assert!(res.is_err(), "junction must be rejected");
        assert!(child_res.is_err(), "child under junction must be rejected");
    }

    #[cfg(unix)]
    #[test]
    fn validate_dir_path_rejects_symlink() {
        let base = tempfile::tempdir().unwrap();
        let target = base.path().join("target");
        let link = base.path().join("symlink");
        fs::create_dir(&target).unwrap();
        std::os::unix::fs::symlink(&target, &link).unwrap();
        let res = validate_dir_path("plugin_data_dir", link.to_str().unwrap(), false);
        assert!(res.is_err(), "symlink must be rejected");
    }

    #[test]
    fn patch_validates_watch_dirs_and_unity_projects_on_production_port() {
        let tmp = tempfile::tempdir().unwrap();
        let base_dir = tmp.path().to_string_lossy().to_string();
        let valid_watch = tmp.path().join("watch");
        let valid_unity = tmp.path().join("unity");
        fs::create_dir_all(&valid_watch).unwrap();
        fs::create_dir_all(&valid_unity).unwrap();

        let cfg = json!({
            "port": 18321,
            "konoasset_data_dir": base_dir,
            "plugin_data_dir": base_dir,
            "watch_dirs": [],
            "unity_projects": [],
        });

        let parent_dir = tmp.path().join("..").join("escape");
        let missing_dir = tmp.path().join("does_not_exist");

        for bad in [
            "",
            "relative/dir",
            parent_dir.to_string_lossy().as_ref(),
            missing_dir.to_string_lossy().as_ref(),
        ] {
            assert!(
                patch(&cfg, &json!({ "watch_dirs": [bad] })).is_err(),
                "watch_dirs should reject {bad}"
            );
            assert!(
                patch(
                    &cfg,
                    &json!({ "unity_projects": [{ "name": "P", "path": bad }] })
                )
                .is_err(),
                "unity_projects should reject {bad}"
            );
        }

        #[cfg(windows)]
        for bad in [
            r"\\server\share\dir",
            "//server/share/dir",
            r"\\?\UNC\server\share\dir",
            r"\\.\C:\Windows",
            r"\\?\C:\Windows",
        ] {
            assert!(
                patch(&cfg, &json!({ "watch_dirs": [bad] })).is_err(),
                "watch_dirs should reject UNC/device path {bad}"
            );
            assert!(
                patch(
                    &cfg,
                    &json!({ "unity_projects": [{ "name": "P", "path": bad }] })
                )
                .is_err(),
                "unity_projects should reject UNC/device path {bad}"
            );
        }

        #[cfg(windows)]
        {
            let target = tmp.path().join("jtarget");
            let link = tmp.path().join("jlink");
            fs::create_dir_all(&target).unwrap();
            let status = std::process::Command::new("cmd")
                .args([
                    "/d",
                    "/c",
                    "mklink",
                    "/j",
                    link.to_str().unwrap(),
                    target.to_str().unwrap(),
                ])
                .status()
                .unwrap();
            assert!(status.success(), "mklink /j failed");
            let watch_res = patch(&cfg, &json!({ "watch_dirs": [link.to_string_lossy()] }));
            let unity_res = patch(
                &cfg,
                &json!({ "unity_projects": [{ "name": "J", "path": link.to_string_lossy() }] }),
            );
            let _ = fs::remove_dir(&link);
            assert!(watch_res.is_err(), "watch_dirs must reject junction");
            assert!(unity_res.is_err(), "unity_projects must reject junction");
        }

        assert!(
            patch(
                &cfg,
                &json!({ "watch_dirs": [valid_watch.to_string_lossy()] })
            )
            .is_ok()
        );
        assert!(
            patch(
                &cfg,
                &json!({ "unity_projects": [{ "name": "Main", "path": valid_unity.to_string_lossy() }] })
            )
            .is_ok()
        );
        assert!(patch(&cfg, &json!({ "watch_dirs": [], "unity_projects": [] })).is_ok());
    }

    #[test]
    fn load_preserves_valid_allowlists_and_rejects_invalid_entries() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let cfg_path = dir.path().join("config.json");
        let mut raw = defaults();
        raw["konoasset_data_dir"] = json!(dir.path());
        raw["plugin_data_dir"] = json!(dir.path());
        raw["allowed_extension_ids"] = json!(["abcdef", "chrome-extension://abcdefghijklmnop"]);
        raw["mcp_trusted_native_readonly_tools"] = json!(["plugin.demo.inspect", "plugin.foo.foo"]);
        save(&cfg_path, &raw)?;

        let loaded = load(&cfg_path)?;
        assert_eq!(
            loaded["allowed_extension_ids"],
            json!(["abcdef", "chrome-extension://abcdefghijklmnop"])
        );
        assert_eq!(
            loaded["mcp_trusted_native_readonly_tools"],
            json!(["plugin.demo.inspect", "plugin.foo.foo"])
        );

        for bad_ext in [
            json!("not-an-array"),
            json!([123]),
            json!([""]),
            json!(["bad@ext"]),
            json!(["{uuid}"]),
            json!(["https://evil.example"]),
            json!(["chrome-extension://foo/bar"]),
            json!([".."]),
            json!(["a..b"]),
        ] {
            let mut bad = raw.clone();
            bad["allowed_extension_ids"] = bad_ext;
            save(&cfg_path, &bad)?;
            assert!(load(&cfg_path).is_err());
        }

        for bad_tool in [
            json!("not-an-array"),
            json!([42]),
            json!([""]),
            json!(["demo.inspect"]),
            json!(["plugin.onlyone"]),
            json!(["plugin..empty"]),
            json!(["plugin.demo.*"]),
            json!(["plugin.demo.bad name"]),
        ] {
            let mut bad = raw.clone();
            bad["mcp_trusted_native_readonly_tools"] = bad_tool;
            save(&cfg_path, &bad)?;
            assert!(load(&cfg_path).is_err());
        }
        Ok(())
    }
}

#[cfg(all(test, windows))]
pub(crate) mod dacl_tests {
    pub(crate) use super::win_acl::current_user_sid_string;
    use super::win_acl::{
        DACL_SECURITY_INFORMATION, LocalMemGuard, SDDL_REVISION_1, SE_FILE_OBJECT,
    };
    use super::*;
    use std::ffi::c_void;
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::AsRawHandle;
    use std::ptr;

    #[link(name = "advapi32")]
    unsafe extern "system" {
        fn GetSecurityInfo(
            handle: *mut c_void,
            object_type: u32,
            security_info: u32,
            psid_owner: *mut *mut c_void,
            psid_group: *mut *mut c_void,
            p_dacl: *mut *mut c_void,
            p_sacl: *mut *mut c_void,
            pp_sd: *mut *mut c_void,
        ) -> u32;
        fn ConvertSecurityDescriptorToStringSecurityDescriptorW(
            sd: *mut c_void,
            revision: u32,
            security_info: u32,
            out_str: *mut *mut u16,
            out_len: *mut u32,
        ) -> i32;
    }

    pub(crate) fn read_dacl_sddl(path: &Path) -> String {
        const READ_CONTROL: u32 = 0x0002_0000;
        let file = OpenOptions::new()
            .access_mode(READ_CONTROL)
            .open(path)
            .expect("open file with READ_CONTROL");

        let mut sd: *mut c_void = ptr::null_mut();
        // SAFETY: `file` is open with `READ_CONTROL` and `sd` is a valid out-pointer.
        let status = unsafe {
            GetSecurityInfo(
                file.as_raw_handle(),
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION,
                ptr::null_mut(),
                ptr::null_mut(),
                ptr::null_mut(),
                ptr::null_mut(),
                &mut sd,
            )
        };
        assert_eq!(status, 0, "GetSecurityInfo failed: {status}");
        let _sd_guard = LocalMemGuard(sd);

        let mut str_ptr: *mut u16 = ptr::null_mut();
        let mut str_len = 0u32;
        // SAFETY: `sd` is a valid security descriptor owned by `_sd_guard`.
        let ok = unsafe {
            ConvertSecurityDescriptorToStringSecurityDescriptorW(
                sd,
                SDDL_REVISION_1,
                DACL_SECURITY_INFORMATION,
                &mut str_ptr,
                &mut str_len,
            )
        };
        assert_ne!(
            ok, 0,
            "ConvertSecurityDescriptorToStringSecurityDescriptorW failed"
        );
        let _str_guard = LocalMemGuard(str_ptr.cast::<c_void>());

        // SAFETY: `str_ptr` points to `str_len` initialized UTF-16 code units.
        unsafe { String::from_utf16_lossy(std::slice::from_raw_parts(str_ptr, str_len as usize)) }
    }

    #[test]
    fn save_applies_protected_dacl_for_current_user_and_system_only() {
        let dir = tempfile::tempdir().expect("create tempdir");
        let path = dir.path().join("config.json");
        save(
            &path,
            &json!({
                "api_token": "secret-api-token",
                "mcp_token": "secret-mcp-token",
                "mcp_local_full_token": "secret-local-full-token"
            }),
        )
        .expect("save config");

        let sddl = read_dacl_sddl(&path);
        let sid = current_user_sid_string().expect("current user SID");
        assert!(
            sddl.starts_with("D:P"),
            "expected protected DACL (D:P), got: {sddl}"
        );
        assert!(
            sddl.contains(&format!("(A;;FA;;;{sid})")),
            "missing current user ACE: {sddl}"
        );
        assert!(sddl.contains("(A;;FA;;;SY)"), "missing SYSTEM ACE: {sddl}");
        assert_eq!(
            sddl.matches('(').count(),
            2,
            "unexpected extra ACEs in DACL: {sddl}"
        );
    }
}
