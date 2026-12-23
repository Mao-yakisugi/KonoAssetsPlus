//! Python 版 PluginConfig と同じ JSON を読み書きする。
use std::{
    env, fs,
    io::ErrorKind,
    path::{Path, PathBuf},
};

use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde_json::{Value, json};
use tempfile::NamedTempFile;

use crate::resolve;

pub(crate) mod shortcuts;
#[cfg(test)]
mod tests;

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
        "port": 18321,
        "share_original": false,
        "max_backups": 30,
        "watch_interval_sec": 5.0,
        "allowed_origins": [],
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
    for (key, default) in cfg.as_object_mut().unwrap() {
        if let Some(value) = raw.get(key) {
            *default = value.clone();
        }
    }
    cfg["ui_lang"] = json!(language(&cfg["ui_lang"]).unwrap_or("ja"));
    cfg["app_shortcut_bindings"] = shortcuts::clean(&cfg["app_shortcut_bindings"]);
    if !cfg["bundled_plugins_seeded_ids"].is_array() {
        cfg["bundled_plugins_seeded_ids"] = json!([]);
    }
    if parent(path)
        .file_name()
        .is_some_and(|s| s == "plugin_data_test")
    {
        cfg["port"] = json!(18322);
    }
    ensure!(
        cfg["port"].as_u64().is_some_and(|n| n <= u16::MAX as u64),
        "不正なポートです"
    );
    ensure!(cfg["share_original"].is_boolean(), "Invalid sharing mode");
    if cfg["port"] == 18322 {
        verify_target(&cfg, &root(&cfg))?;
    }

    // 旧設定で認証が無効だった場合は、既存のトークンも失効させる。
    if cfg["require_auth_token"] != true || cfg["api_token"].as_str().is_none_or(str::is_empty) {
        let mut bytes = [0_u8; 24];
        getrandom::fill(&mut bytes)
            .map_err(|e| anyhow::anyhow!("認証情報を生成できません: {e}"))?;
        cfg["require_auth_token"] = json!(true);
        cfg["api_token"] = json!(URL_SAFE_NO_PAD.encode(bytes));
        save(path, &cfg)?;
    }
    Ok(cfg)
}

pub fn save(path: &Path, cfg: &Value) -> Result<()> {
    let directory = parent(path);
    fs::create_dir_all(directory)?;
    let mut file = NamedTempFile::new_in(directory)?;
    serde_json::to_writer_pretty(&mut file, cfg)?;
    file.as_file().sync_all()?;
    file.persist(path)?;
    Ok(())
}

pub(crate) fn check_project_path(cfg: &Value, patch: &Value) -> Result<()> {
    if cfg["port"] == 18322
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
            "max_backups" => value.is_i64(),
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
    if next["port"] == 18322 {
        verify_target(&next, &root(&next))?;
    }
    Ok((next, rebuild))
}

pub fn public(cfg: &Value) -> Value {
    let mut data = cfg.clone();
    if let Some(fields) = data.as_object_mut() {
        fields.remove("api_token");
        for key in ["mcp_token", "mcp_local_full_token"] {
            let configured = fields
                .remove(key)
                .is_some_and(|v| v.as_str().is_some_and(|s| !s.is_empty()));
            fields.insert(format!("{key}_configured"), json!(configured));
        }
    }
    data
}

pub fn environment(cfg: &Value) -> &'static str {
    if cfg["port"] == 18322 {
        "TEST"
    } else if cfg["share_original"] == true {
        "SHARED"
    } else {
        "PLUS"
    }
}

pub fn root(cfg: &Value) -> PathBuf {
    PathBuf::from(
        cfg["konoasset_data_dir"]
            .as_str()
            .expect("konoasset_data_dir"),
    )
}

pub fn plugin(cfg: &Value) -> PathBuf {
    PathBuf::from(cfg["plugin_data_dir"].as_str().expect("plugin_data_dir"))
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
    if cfg["port"] == 18322 {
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
