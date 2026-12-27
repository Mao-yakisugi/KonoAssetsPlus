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
    // プラグインの保存形式には snake_case と camelCase の両方がある。
    if config::secrets::is_secret_field(&key) || config::secrets::contains_credential(&key) {
        return true;
    }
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

fn percent_decode_once(input: &str, plus_as_space: bool) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3])
                && let Ok(val) = u8::from_str_radix(hex, 16)
            {
                out.push(val);
                i += 3;
                continue;
            }
        } else if plus_as_space && bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn decode_percent_iteratively(input: &str, plus_as_space: bool) -> String {
    let mut cur = input.to_string();
    for _ in 0..3 {
        let next = percent_decode_once(&cur, plus_as_space);
        if next == cur {
            break;
        }
        cur = next;
    }
    cur
}

fn contains_tilde_home_path(text: &str) -> bool {
    let bytes = text.as_bytes();
    for i in 0..bytes.len().saturating_sub(1) {
        if bytes[i] == b'~' && matches!(bytes[i + 1], b'/' | b'\\') {
            let prev_ok = i == 0
                || bytes[i - 1].is_ascii_whitespace()
                || matches!(
                    bytes[i - 1],
                    b'=' | b'&' | b'?' | b'#' | b'"' | b'\'' | b'('
                );
            if prev_ok {
                return true;
            }
        }
    }
    false
}

fn contains_local_path_indicator(text: &str, include_unix_users: bool) -> bool {
    let lower = text.to_ascii_lowercase();
    lower.contains("file://")
        || lower.contains("/mnt/")
        || (include_unix_users && lower.contains("/users/"))
        || (include_unix_users && contains_tilde_home_path(text))
        || lower.contains("/home/")
        || text.contains(r"\\")
        || contains_windows_env_var_path(text)
        || contains_windows_drive_path(text)
}

fn looks_like_local_path(text: &str) -> bool {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") {
        let (url_part, tail_part) = match trimmed.find(char::is_whitespace) {
            Some(idx) => (&trimmed[..idx], Some(&trimmed[idx..])),
            None => (trimmed, None),
        };
        if let Some(tail) = tail_part {
            let decoded_tail = decode_percent_iteratively(tail, false);
            if contains_local_path_indicator(tail, true)
                || contains_local_path_indicator(&decoded_tail, true)
            {
                return true;
            }
        }
        let (path_part, qf_part) = match url_part.find(['?', '#']) {
            Some(idx) => (&url_part[..idx], Some(&url_part[idx..])),
            None => (url_part, None),
        };
        // URL パス部は /users/<name> 等の正常URL誤検知を防ぐため /users/ のみ除外し、
        // Windows ドライブパス・UNC パス・環境変数パス等は検査する。
        let decoded_path = decode_percent_iteratively(path_part, false);
        if contains_local_path_indicator(path_part, false)
            || contains_local_path_indicator(&decoded_path, false)
        {
            return true;
        }
        // クエリ/フラグメント部は生文字列および多重パーセントデコード後を全指標で検査する。
        if let Some(qf) = qf_part {
            let decoded_qf = decode_percent_iteratively(qf, true);
            if contains_local_path_indicator(qf, true)
                || contains_local_path_indicator(&decoded_qf, true)
            {
                return true;
            }
        }
        return false;
    }
    contains_local_path_indicator(trimmed, true)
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
            // セッションは設定ファイルに存在しないため、自由記述欄への混入も別途除外する。
            if config::secrets::contains_credential(text) {
                *text = "[redacted]".into();
                return;
            }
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

const MAX_CONFIG_LIST_ITEMS: usize = 200;
const MAX_CONFIG_ITEM_CHARS: usize = 64;
const MAX_WATCH_EXTENSION_BODY_LEN: usize = 16;

fn is_valid_watch_extension(ext: &str) -> bool {
    let Some(body) = ext.strip_prefix('.') else {
        return false;
    };
    (1..=MAX_WATCH_EXTENSION_BODY_LEN).contains(&body.len())
        && body
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
}

pub(super) fn config_patch(ctx: &Context, patch: &Value) -> Result<(Value, Vec<&'static str>)> {
    let mut cfg = ctx.config.clone();
    let mut keys = vec![];
    for &key in SAFE {
        let Some(val) = patch.get(key) else { continue };
        let value = match key {
            "sensitive_keywords" if val.is_array() => {
                let items = array(val);
                ensure!(
                    items.len() <= MAX_CONFIG_LIST_ITEMS,
                    "sensitive_keywords の件数が上限 ({MAX_CONFIG_LIST_ITEMS}) を超えています"
                );
                let mut seen = HashSet::new();
                let mut words = Vec::new();
                for item in items {
                    let raw = item
                        .as_str()
                        .context("sensitive_keywords の要素は文字列である必要があります")?;
                    let trimmed = raw.trim().to_lowercase();
                    if trimmed.is_empty() {
                        continue;
                    }
                    ensure!(
                        trimmed.chars().count() <= MAX_CONFIG_ITEM_CHARS,
                        "sensitive_keywords の要素長が上限 ({MAX_CONFIG_ITEM_CHARS} 文字) を超えています"
                    );
                    if seen.insert(trimmed.clone()) {
                        words.push(trimmed);
                    }
                }
                if words.is_empty() {
                    config::defaults()[key].take()
                } else {
                    words.into()
                }
            }
            "watch_extensions" if val.is_array() => {
                let items = array(val);
                ensure!(
                    items.len() <= MAX_CONFIG_LIST_ITEMS,
                    "watch_extensions の件数が上限 ({MAX_CONFIG_LIST_ITEMS}) を超えています"
                );
                let mut seen = HashSet::new();
                let mut exts = Vec::new();
                for item in items {
                    let raw = item
                        .as_str()
                        .context("watch_extensions の要素は文字列である必要があります")?;
                    let normalized = raw.trim().to_ascii_lowercase();
                    ensure!(
                        !normalized.is_empty()
                            && normalized.chars().count() <= MAX_CONFIG_ITEM_CHARS
                            && is_valid_watch_extension(&normalized),
                        "watch_extensions に不正な拡張子が含まれています: {raw}"
                    );
                    if seen.insert(normalized.clone()) {
                        exts.push(Value::from(normalized));
                    }
                }
                Value::Array(exts)
            }
            "ui_lang" if matches!(s(val).trim(), "ja" | "en" | "ko" | "zh-CN" | "zh-TW") => {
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
                    && s(val)
                        .trim()
                        .bytes()
                        .all(|b| b.is_ascii_graphic() || b == b' ') =>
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
    Ok((cfg, keys))
}

pub(super) fn state_path(ctx: &Context) -> Result<PathBuf> {
    let base = config::plugin(&ctx.config);
    let path = base.join("plugins/plugins_state.json");
    check_path(&base, &path)?;
    Ok(path)
}

fn read_optional(path: &std::path::Path) -> Result<Option<Vec<u8>>> {
    match fs::read(path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

fn load(bytes: Option<&[u8]>, export: bool) -> Result<Value> {
    let mut data = json!({});
    let Some(bytes) = bytes else { return Ok(data) };
    let source: Value = serde_json::from_slice(bytes)?;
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
    load(read_optional(&state_path(ctx)?)?.as_deref(), true)
}

const MAX_IMPORT_PLUGINS: usize = 200;

pub(super) fn plugin_patch(
    ctx: &Context,
    incoming: &Value,
    replace: bool,
) -> Result<(Value, usize, Option<Vec<u8>>)> {
    if let Some(obj) = incoming.as_object() {
        ensure!(
            obj.len() <= MAX_IMPORT_PLUGINS,
            "インポートできるプラグイン設定は最大 {MAX_IMPORT_PLUGINS} 件までです"
        );
    }
    let original = read_optional(&state_path(ctx)?)?;
    let mut data = if replace {
        json!({})
    } else {
        load(original.as_deref(), false)?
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
    Ok((data, count, original))
}

/// SQLite の確定が失敗したときに、自分が置き換えたファイルだけを元に戻す。
pub(super) struct FileChange {
    path: PathBuf,
    old: Option<Vec<u8>>,
    written: Vec<u8>,
}
impl FileChange {
    pub(super) fn apply(path: PathBuf, value: &Value) -> Result<Self> {
        let old = read_optional(&path)?;
        Self::write(path, value, old)
    }
    pub(super) fn apply_checked(
        path: PathBuf,
        value: &Value,
        old: Option<Vec<u8>>,
    ) -> Result<Self> {
        ensure!(
            read_optional(&path)? == old,
            "プラグイン設定が変更されました。再読み込みしてください"
        );
        Self::write(path, value, old)
    }
    fn write(path: PathBuf, value: &Value, old: Option<Vec<u8>>) -> Result<Self> {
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
    fn stale_plugin_state_cannot_overwrite_new_approval() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let path = temp.path().join("plugins_state.json");
        fs::write(&path, "changed")?;
        assert!(FileChange::apply_checked(path.clone(), &json!({}), None).is_err());
        assert_eq!(fs::read_to_string(path)?, "changed");
        Ok(())
    }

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
    fn migration_removes_dashboard_sessions_and_approval_credentials() {
        let mut data = json!({
            "nested": [{
                "dashboard_session": "dummy",
                "dashboardSession": "dummy",
                "approvalToken": "dummy",
                "sessionToken": "dummy",
                "note": "prefix kap_dash_example suffix",
                "header": "Authorization: Bearer dummy",
                "theme": "dark"
            }],
            "kap_dash_example": "sensitive key"
        });
        redact(&mut data, &json!({}));
        assert_eq!(
            data,
            json!({"nested":[{"note":"[redacted]","header":"[redacted]","theme":"dark"}]})
        );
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
    fn looks_like_local_path_detects_url_with_embedded_or_encoded_local_paths() {
        let sep = "://";
        let booth_host = ["booth", "pm"].join(".");
        let vtyle_host = ["vtyle", "app"].join(".");
        let sample_host = ["example", "com"].join(".");
        let leaked_cases = [
            format!("https{sep}{booth_host}/ja/items/12345\nC:\\Users\\Alice\\avatar.unitypackage"),
            format!("https{sep}{vtyle_host}/items/abc \\\\fileserver\\share\\asset.fbx"),
            format!("HTTP{sep}{sample_host}/ok\n%USERPROFILE%\\Desktop\\secret.txt"),
            format!("https{sep}{sample_host}/?path=C%3A%5CUsers%5CAlice%5Cfile.txt"),
            format!("https{sep}{sample_host}/?path=C%253A%255CUsers%255CAlice"),
            format!("https{sep}{sample_host}/?dir=%25USERPROFILE%25%5CDocuments"),
            format!("https{sep}{sample_host}/?p=%2FUsers%2Falice%2FDesktop"),
            format!("https{sep}{sample_host}/?h=%2Fhome%2Falice%2Fsecret"),
            format!("https{sep}{sample_host}/?t=~%2FDocuments%2Fsecret.txt"),
            format!("https{sep}{booth_host}/ja/items/12345\n~/Documents/secret.txt"),
            format!("https{sep}{sample_host}/#\\\\server\\share\\asset"),
            format!("https{sep}{sample_host}/?next=file{sep}/C:/Windows/System32"),
        ];
        for leaked in &leaked_cases {
            assert!(
                looks_like_local_path(leaked),
                "expected local path inside URL text to be detected: {leaked}"
            );
        }

        let safe_cases = [
            format!("https{sep}{booth_host}/ja/items/12345"),
            format!("https{sep}{vtyle_host}/items/abc-123"),
            format!("https{sep}{sample_host}/shop?ref=booth&page=2"),
            format!("https{sep}{sample_host}/users/alice"),
            format!("https{sep}{sample_host}/search?q=avatar+hair"),
        ];
        for safe_url in &safe_cases {
            assert!(
                !looks_like_local_path(safe_url),
                "expected safe URL not to be redacted: {safe_url}"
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
        let (patched, keys) = config_patch(&ctx, &incoming)?;
        assert!(keys.contains(&"ui_theme"));
        assert!(!keys.contains(&"allowed_origins"));
        assert_eq!(patched["allowed_origins"], json!(["http://localhost:3000"]));
        Ok(())
    }

    #[test]
    fn config_patch_enforces_limits_and_watch_extension_syntax() -> Result<()> {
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
        let ctx = Context::open(cfg_path)?;

        // 正常系: 大文字正規化・重複排除・上限ちょうど (200 件 / 64 文字)
        let ok_words: Vec<Value> = (0..MAX_CONFIG_LIST_ITEMS)
            .map(|i| json!(format!("kw-{i:03}")))
            .collect();
        let ok_exts: Vec<Value> = vec![
            json!(".ZIP"),
            json!(" .UnityPackage "),
            json!(".zip"),
            json!(".7z"),
        ];
        let (patched, keys) = config_patch(
            &ctx,
            &json!({
                "sensitive_keywords": ok_words,
                "watch_extensions": ok_exts,
            }),
        )?;
        assert!(keys.contains(&"sensitive_keywords"));
        assert!(keys.contains(&"watch_extensions"));
        assert_eq!(
            patched["sensitive_keywords"].as_array().unwrap().len(),
            MAX_CONFIG_LIST_ITEMS
        );
        assert_eq!(
            patched["watch_extensions"],
            json!([".zip", ".unitypackage", ".7z"])
        );

        // sensitive_keywords: 件数超過 (201 件) はエラー
        let too_many_words: Vec<Value> = (0..=MAX_CONFIG_LIST_ITEMS)
            .map(|i| json!(format!("kw-{i}")))
            .collect();
        assert!(config_patch(&ctx, &json!({"sensitive_keywords": too_many_words})).is_err());

        // sensitive_keywords: 1 要素あたり文字数超過 (65 文字) はエラー
        let long_word = "a".repeat(MAX_CONFIG_ITEM_CHARS + 1);
        assert!(config_patch(&ctx, &json!({"sensitive_keywords": [long_word]})).is_err());
        let exact_word = "a".repeat(MAX_CONFIG_ITEM_CHARS);
        assert!(config_patch(&ctx, &json!({"sensitive_keywords": [exact_word]})).is_ok());

        // sensitive_keywords: 非文字列要素はエラー
        assert!(config_patch(&ctx, &json!({"sensitive_keywords": [123]})).is_err());

        // watch_extensions: 件数超過 (201 件) はエラー
        let too_many_exts: Vec<Value> = (0..=MAX_CONFIG_LIST_ITEMS)
            .map(|i| json!(format!(".ext{i}")))
            .collect();
        assert!(config_patch(&ctx, &json!({"watch_extensions": too_many_exts})).is_err());

        // watch_extensions: 不正文字種・パス区切り・先頭ドットなし・長さ超過・非文字列はすべてエラー
        for bad in [
            json!("zip"),
            json!("."),
            json!(".."),
            json!(".a/b"),
            json!(".a\\b"),
            json!("../exe"),
            json!(".zip;calc"),
            json!(".zip txt"),
            json!(".aaaaaaaaaaaaaaaaa"),
            json!(".日本語"),
            json!(""),
            json!(42),
        ] {
            assert!(
                config_patch(&ctx, &json!({"watch_extensions": [bad.clone()]})).is_err(),
                "expected invalid watch_extension to be rejected: {bad}"
            );
        }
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
        let (merged, count, _) = plugin_patch(&ctx, &Value::Object(at_limit), false)?;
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
