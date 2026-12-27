//! Python 版 PluginConfig と同じ JSON を読み書きする。
use std::{
    env, fs,
    io::ErrorKind,
    path::{Path, PathBuf},
};

use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde_json::{Value, json};
use tempfile::Builder;

use crate::resolve;

#[path = "../../../shared/bridge_security/ports.rs"]
mod ports;
pub(crate) use ports::DEFAULT_BRIDGE_PORT;
pub use ports::RESERVED_TEST_PORT as TEST_PORT;
mod acl;
#[path = "../../../shared/bridge_security/secrets.rs"]
pub(crate) mod secrets;
pub(crate) mod shortcuts;
#[cfg(test)]
mod tests_security;
mod validation;

use acl::create_restricted_temp_file;
#[cfg(all(test, windows))]
pub(crate) use acl::dacl_tests;
pub(crate) use acl::restrict_file_to_current_user;
pub use validation::verify_target;
#[cfg(test)]
use validation::verify_test;
pub(crate) use validation::{check_project_path, validate_allowed_origin};
use validation::{
    is_valid_extension_id_entry, is_valid_mcp_tool_name, validate_dir_path,
    validate_string_allowlist,
};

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
            "allowed_extension_ids" => {
                let Some(items) = value.as_array() else {
                    anyhow::bail!("設定項目 allowed_extension_ids の形式が不正です");
                };
                ensure!(
                    items.len() <= 16,
                    "allowed_extension_ids は最大 16 件までです"
                );
                let mut normalized = Vec::new();
                for item in items {
                    let raw = item
                        .as_str()
                        .map(str::trim)
                        .context("allowed_extension_ids は文字列配列である必要があります")?;
                    ensure!(
                        validation::is_valid_extension_id_entry(raw),
                        "拡張機能 ID の形式が不正です: {raw}"
                    );
                    if !normalized.iter().any(|existing: &String| existing == raw) {
                        normalized.push(raw.to_owned());
                    }
                }
                next[key] = json!(normalized);
                continue;
            }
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

#[cfg(test)]
pub(crate) static TEST_ROOT_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
