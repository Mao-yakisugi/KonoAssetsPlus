use super::{SAFE, array, object, s};
use crate::{Context, config, protection::check_path};
use anyhow::{Context as _, Result, ensure};
use serde_json::{Value, json};
use std::{
    collections::HashSet,
    fs,
    io::{ErrorKind, Write},
    path::PathBuf,
};

pub(super) fn confidential(name: &str) -> bool {
    let key = name.to_ascii_lowercase();
    [
        "token",
        "secret",
        "password",
        "path",
        "privatekey",
        "api_key",
        "apikey",
        "authorization",
    ]
    .iter()
    .any(|word| key.contains(word))
}

fn contains_windows_env_var_path(trimmed: &str) -> bool {
    let upper = trimmed.to_ascii_uppercase();
    const KNOWN_ENV_VARS: &[&str] = &[
        "%USERPROFILE%",
        "%APPDATA%",
        "%LOCALAPPDATA%",
        "%TEMP%",
        "%TMP%",
        "%HOMEDRIVE%",
        "%HOMEPATH%",
        "%PROGRAMDATA%",
        "%SYSTEMDRIVE%",
        "%WINDIR%",
    ];
    if KNOWN_ENV_VARS.iter().any(|v| upper.contains(v)) {
        return true;
    }
    let bytes = trimmed.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let start = i + 1;
            if let Some(rel_end) = trimmed[start..].find('%') {
                let end = start + rel_end;
                let var_name = &trimmed[start..end];
                let valid_var = !var_name.is_empty()
                    && var_name
                        .bytes()
                        .next()
                        .is_some_and(|b| b.is_ascii_alphabetic() || b == b'_')
                    && var_name
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'_');
                if valid_var && matches!(bytes.get(end + 1), Some(b'\\' | b'/')) {
                    return true;
                }
                i = end + 1;
                continue;
            }
        }
        i += 1;
    }
    false
}

fn contains_windows_drive_path(trimmed: &str) -> bool {
    let bytes = trimmed.as_bytes();
    for i in 0..bytes.len().saturating_sub(2) {
        let prev_ok = i == 0 || !bytes[i - 1].is_ascii_alphanumeric();
        if !prev_ok || !bytes[i].is_ascii_alphabetic() || bytes[i + 1] != b':' {
            continue;
        }
        // 絶対ドライブパス: C:\... または C:/...
        if matches!(bytes[i + 2], b'\\' | b'/') {
            return true;
        }
        // ドライブ相対パス: C:dir\..., C:sub/file, または単独の D:folder
        if bytes[i + 2].is_ascii_alphanumeric() || matches!(bytes[i + 2], b'.' | b'_' | b'-') {
            let rest = &trimmed[i + 2..];
            if rest.starts_with("//") {
                continue;
            }
            let token = rest
                .split(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | ',' | ';'))
                .next()
                .unwrap_or_default();
            if token.contains('\\') || token.contains('/') {
                return true;
            }
            if i == 0
                && token.len() == rest.len()
                && token.len() >= 2
                && token
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
            {
                return true;
            }
        }
    }
    false
}

fn looks_like_local_path(text: &str) -> bool {
    let trimmed = text.trim();
    if trimmed.is_empty()
        || trimmed.starts_with("http://")
        || trimmed.starts_with("https://")
    {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    lower.contains("file://")
        || lower.contains("/mnt/")
        || lower.contains("/users/")
        || lower.contains("/home/")
        || trimmed.contains(r"\\")
        || contains_windows_env_var_path(trimmed)
        || contains_windows_drive_path(trimmed)
}

pub(super) fn redact(value: &mut Value, cfg: &Value) {
    match value {
        Value::Object(m) => {
            m.retain(|name, _| !confidential(name));
            for item in m.values_mut() {
                redact(item, cfg);
            }
        }
        Value::Array(a) => {
            for item in a {
                redact(item, cfg);
            }
        }
        Value::String(text) => {
            for key in ["api_token", "mcp_token", "mcp_local_full_token"] {
                let secret = s(&cfg[key]);
                if !secret.is_empty()
                    && (text == secret || (secret.len() >= 12 && text.contains(secret)))
                {
                    *text = text.replace(secret, "[redacted]");
                }
            }
            if looks_like_local_path(text) {
                *text = "[local-path-redacted]".to_owned();
            }
        }
        _ => {}
    }
}

pub(super) fn config_patch(ctx: &Context, patch: &Value) -> (Value, Vec<&'static str>) {
    let mut cfg = ctx.config.clone();
    let mut keys = vec![];
    for &key in SAFE {
        let Some(val) = patch.get(key) else { continue };
        let value = match key {
            "sensitive_keywords" if val.is_array() => {
                let mut seen = HashSet::new();
                let words: Vec<_> = array(val)
                    .iter()
                    .map(|v| s(v).trim().to_lowercase())
                    .filter(|v| !v.is_empty() && seen.insert(v.clone()))
                    .collect();
                if words.is_empty() {
                    config::defaults()[key].take()
                } else {
                    words.into()
                }
            }
            "watch_extensions" if val.is_array() => Value::Array(
                array(val)
                    .iter()
                    .filter_map(|v| v.as_str())
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .map(Value::from)
                    .collect(),
            ),
            "ui_lang"
                if matches!(
                    s(val).trim(),
                    "ja" | "en" | "ko" | "zh-CN" | "zh-TW"
                ) =>
            {
                s(val).trim().into()
            }
            "ui_theme"
                if !s(val).trim().is_empty()
                    && s(val).trim().len() <= 64
                    && s(val)
                        .trim()
                        .chars()
                        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_')) =>
            {
                s(val).trim().into()
            }
            "unity_toggle_hotkey"
                if !s(val).trim().is_empty()
                    && s(val).trim().len() <= 64
                    && s(val).trim().bytes().all(|b| b.is_ascii_graphic() || b == b' ') =>
            {
                s(val).trim().into()
            }
            "r18_import_enabled" if val == true && cfg[key] != true => continue,
            _ if cfg[key].is_boolean() && val.is_boolean() => val.clone(),
            _ => continue,
        };
        cfg[key] = value;
        keys.push(key);
    }
    (cfg, keys)
}

pub(super) fn state_path(ctx: &Context) -> Result<PathBuf> {
    let base = config::plugin(&ctx.config);
    let path = base.join("plugins/plugins_state.json");
    check_path(&base, &path)?;
    Ok(path)
}

fn load(ctx: &Context, export: bool) -> Result<Value> {
    let mut data = json!({});
    let path = state_path(ctx)?;
    if !path.try_exists()? {
        return Ok(data);
    }
    let source: Value = serde_json::from_slice(&fs::read(path)?)?;
    if let Some(entries) = source.as_object() {
        for (id, v) in entries.iter().filter(|(_, v)| v.is_object()) {
            let mut item = json!({"enabled":v["enabled"]==true,"storage":object(&v["storage"])});
            if !export && v["trust"].is_object() {
                item["trust"] = v["trust"].clone();
            }
            data[id] = item;
        }
    }
    Ok(data)
}

pub(super) fn export_plugins(ctx: &Context) -> Result<Value> {
    load(ctx, true)
}

const MAX_IMPORT_PLUGINS: usize = 200;

pub(super) fn plugin_patch(
    ctx: &Context,
    incoming: &Value,
    replace: bool,
) -> Result<(Value, usize)> {
    if let Some(obj) = incoming.as_object() {
        ensure!(
            obj.len() <= MAX_IMPORT_PLUGINS,
            "インポートできるプラグイン設定は最大 {MAX_IMPORT_PLUGINS} 件までです"
        );
    }
    let mut data = if replace {
        json!({})
    } else {
        load(ctx, false)?
    };
    let mut count = 0;
    for (key, item) in incoming.as_object().into_iter().flatten() {
        let id = key.trim();
        if id.is_empty() || !item.is_object() {
            continue;
        }
        let mut storage = object(&item["storage"]);
        redact(&mut storage, &ctx.config);
        if serde_json::to_vec(&storage)?.len() > 256 * 1024 {
            continue;
        }
        let mut entry = if data[id].is_object() {
            data[id].take()
        } else {
            // 未知プラグインの新規取り込み時は既定で無効化（enabled: false）にする。
            json!({"enabled": false, "storage": {}})
        };
        for (k, v) in storage.as_object().into_iter().flatten() {
            entry["storage"][k] = v.clone();
        }
        // 移行元の承認情報は取り込まない。
        data[id] = entry;
        count += 1;
    }
    Ok((data, count))
}

/// SQLite の確定が失敗したときに、自分が置き換えたファイルだけを元に戻す。
pub(super) struct FileChange {
    path: PathBuf,
    old: Option<Vec<u8>>,
    written: Vec<u8>,
}
impl FileChange {
    pub(super) fn apply(path: PathBuf, value: &Value) -> Result<Self> {
        let old = match fs::read(&path) {
            Ok(bytes) => Some(bytes),
            Err(e) if e.kind() == ErrorKind::NotFound => None,
            Err(e) => return Err(e.into()),
        };
        let written = serde_json::to_vec_pretty(value)?;
        config::save(&path, value)?;
        Ok(Self { path, old, written })
    }
    pub(super) fn undo(self) -> Result<()> {
        ensure!(
            fs::read(&self.path)? == self.written,
            "外部で変更されたため設定の復元を保留しました"
        );
        if let Some(bytes) = self.old {
            let dir = self.path.parent().context("保存先が不正です")?;
            let mut f = tempfile::NamedTempFile::new_in(dir)?;
            f.write_all(&bytes)?;
            f.as_file().sync_all()?;
            f.persist(self.path)?;
        } else {
            fs::remove_file(&self.path)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rollback_retains_external_changes() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let path = tmp.path().join("settings.json");
        let new = FileChange::apply(path.clone(), &json!({"language": "ja"}))?;
        new.undo()?;
        assert!(!path.exists());
        fs::write(&path, b"{}")?;
        let change = FileChange::apply(path.clone(), &json!({"language": "en"}))?;
        change.undo()?;
        assert_eq!(fs::read(&path)?, b"{}");
        let change = FileChange::apply(path.clone(), &json!({"language":"ko"}))?;
        fs::write(&path, b"external")?;
        assert!(change.undo().is_err());
        assert_eq!(fs::read(path)?, b"external");
        Ok(())
    }
    #[test]
    fn excludes_nested_credentials() {
        let mut data = json!({
            "a": [{
                "apiToken": "hidden",
                "keep": 1,
                "note": r"C:\Users\alice\secret",
                "embedded": r"saved at C:\Users\alice\docs\item.zip",
                "uri": "file:///C:/Users/alice/avatar.unitypackage",
                "wsl": "/mnt/c/Users/alice/avatar.zip",
                "url": "https://booth.pm/ja/items/12345"
            }],
            "b": "hidden"
        });
        redact(&mut data, &json!({"api_token":"hidden"}));
        assert_eq!(
            data,
            json!({
                "a": [{
                    "keep": 1,
                    "note": "[local-path-redacted]",
                    "embedded": "[local-path-redacted]",
                    "uri": "[local-path-redacted]",
                    "wsl": "[local-path-redacted]",
                    "url": "https://booth.pm/ja/items/12345"
                }],
                "b": "[redacted]"
            })
        );
    }

    #[test]
    fn looks_like_local_path_detects_windows_env_and_drive_relative_paths() {
        for secret_path in [
            r"%USERPROFILE%\Documents\avatar.unitypackage",
            r"%APPDATA%\KonoAsset\config.json",
            r"%LOCALAPPDATA%\Temp\cache.bin",
            r"%TEMP%\foo",
            r"%TMP%/bar",
            r"%CUSTOM_ROOT%\assets\item.zip",
            r"saved in %USERPROFILE%\Downloads",
            r"C:dir\sub\file.txt",
            r"D:sub/file",
            r"d:folder",
            r"path=C:rel\item.zip",
            r"C:\Users\alice\secret.psd",
            "file:///C:/Users/alice/secret.psd",
        ] {
            assert!(
                looks_like_local_path(secret_path),
                "expected local path to be detected: {secret_path}"
            );
        }

        for safe_text in [
            "12:30",
            "http://example.com/a/b",
            "https://booth.pm/ja/items/12345",
            "C:",
            "100% done",
            "%NOT_A_PATH% hello",
            "plain text note",
        ] {
            assert!(
                !looks_like_local_path(safe_text),
                "expected non-path text not to be redacted: {safe_text}"
            );
        }
    }

    #[test]
    fn config_patch_ignores_allowed_origins_from_migration() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let data_dir = tmp.path().join("data");
        let plugin_dir = tmp.path().join("plugin");
        fs::create_dir_all(&data_dir)?;
        fs::create_dir_all(&plugin_dir)?;
        let cfg_path = plugin_dir.join("config.json");
        let mut initial = config::defaults();
        initial["konoasset_data_dir"] = json!(data_dir);
        initial["plugin_data_dir"] = json!(plugin_dir);
        initial["allowed_origins"] = json!(["http://localhost:3000"]);
        config::save(&cfg_path, &initial)?;
        let ctx = Context::open(cfg_path)?;
        let incoming = json!({
            "ui_theme": "dark",
            "allowed_origins": ["https://evil.example"]
        });
        let (patched, keys) = config_patch(&ctx, &incoming);
        assert!(keys.contains(&"ui_theme"));
        assert!(!keys.contains(&"allowed_origins"));
        assert_eq!(patched["allowed_origins"], json!(["http://localhost:3000"]));
        Ok(())
    }

    #[test]
    fn plugin_patch_enforces_limit_and_disables_unknown_plugins_by_default() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let data_dir = tmp.path().join("data");
        let plugin_dir = tmp.path().join("plugin");
        fs::create_dir_all(&data_dir)?;
        fs::create_dir_all(&plugin_dir)?;
        let cfg_path = plugin_dir.join("config.json");
        let mut initial = config::defaults();
        initial["konoasset_data_dir"] = json!(data_dir);
        initial["plugin_data_dir"] = json!(plugin_dir);
        config::save(&cfg_path, &initial)?;
        // 既存プラグインを enabled: true で保存しておく
        fs::create_dir_all(plugin_dir.join("plugins"))?;
        config::save(
            &plugin_dir.join("plugins/plugins_state.json"),
            &json!({"existing-plugin": {"enabled": true, "storage": {"prev": 1}}}),
        )?;
        let ctx = Context::open(cfg_path)?;

        // 上限ちょうど (200 件) は成功し、未知プラグインは enabled: false、既存プラグインは enabled: true を維持
        let mut at_limit = serde_json::Map::new();
        at_limit.insert(
            "existing-plugin".to_string(),
            json!({"enabled": false, "storage": {"next": 2}}),
        );
        for i in 1..MAX_IMPORT_PLUGINS {
            at_limit.insert(
                format!("unknown-plugin-{i}"),
                json!({"enabled": true, "storage": {"k": i}}),
            );
        }
        let (merged, count) = plugin_patch(&ctx, &Value::Object(at_limit), false)?;
        assert_eq!(count, MAX_IMPORT_PLUGINS);
        assert_eq!(merged["existing-plugin"]["enabled"], true);
        assert_eq!(merged["existing-plugin"]["storage"]["prev"], 1);
        assert_eq!(merged["existing-plugin"]["storage"]["next"], 2);
        assert_eq!(merged["unknown-plugin-1"]["enabled"], false);
        assert_eq!(merged["unknown-plugin-199"]["enabled"], false);

        // 上限超過 (201 件) はエラーで拒否される
        let mut over_limit = serde_json::Map::new();
        for i in 0..=MAX_IMPORT_PLUGINS {
            over_limit.insert(
                format!("plugin-{i}"),
                json!({"enabled": true, "storage": {}}),
            );
        }
        assert!(plugin_patch(&ctx, &Value::Object(over_limit), false).is_err());
        Ok(())
    }
}
