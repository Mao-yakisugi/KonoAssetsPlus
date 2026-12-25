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
        concat!("不正なオリジン形式です: {}（例: http", "://localhost:3000）"),
        origin
    );
    let uri: Uri = origin.parse().with_context(|| {
        format!(
            concat!("不正なオリジン形式です: {}（例: http", "://localhost:3000）"),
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
    if let Some(port) = authority.port_u16() {
        ensure!(port > 0, "不正なポート番号です: {origin}");
    }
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
                concat!("tauri:// オリジンは tauri", "://localhost のみ許可されます: {}"),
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
    Ok(origin.to_owned())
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
    validate_string_allowlist(&cfg, "allowed_origins", |s| {
        validate_allowed_origin(s).is_ok()
    })?;
    validate_string_allowlist(&cfg, "allowed_extension_ids", is_valid_extension_id_entry)?;
    validate_string_allowlist(
        &cfg,
        "mcp_trusted_native_readonly_tools",
        is_valid_mcp_tool_name,
    )?;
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
fn restrict_file_to_current_user(file: &File) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;

    file.set_permissions(fs::Permissions::from_mode(0o600))
}

#[cfg(not(any(windows, unix)))]
fn restrict_file_to_current_user(_file: &File) -> std::io::Result<()> {
    Ok(())
}

#[cfg(windows)]
mod win_acl {
    use std::ffi::c_void;
    use std::fs::File;
    use std::os::windows::io::AsRawHandle;
    use std::ptr;

    const TOKEN_QUERY: u32 = 0x0008;
    const TOKEN_USER_CLASS: u32 = 1;
    pub(super) const SDDL_REVISION_1: u32 = 1;
    pub(super) const SE_FILE_OBJECT: u32 = 1;
    pub(super) const DACL_SECURITY_INFORMATION: u32 = 0x0000_0004;
    const PROTECTED_DACL_SECURITY_INFORMATION: u32 = 0x8000_0000;
    const ERROR_INSUFFICIENT_BUFFER: i32 = 122;

    #[repr(C)]
    struct SidAndAttributes {
        sid: *mut c_void,
        _attributes: u32,
    }

    #[repr(C)]
    struct TokenUser {
        user: SidAndAttributes,
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetCurrentProcess() -> *mut c_void;
        fn CloseHandle(handle: *mut c_void) -> i32;
        fn LocalFree(hmem: *mut c_void) -> *mut c_void;
    }

    #[link(name = "advapi32")]
    unsafe extern "system" {
        fn OpenProcessToken(
            process_handle: *mut c_void,
            desired_access: u32,
            token_handle: *mut *mut c_void,
        ) -> i32;
        fn GetTokenInformation(
            token_handle: *mut c_void,
            token_information_class: u32,
            token_information: *mut c_void,
            token_information_length: u32,
            return_length: *mut u32,
        ) -> i32;
        fn ConvertSidToStringSidW(sid: *mut c_void, string_sid: *mut *mut u16) -> i32;
        fn ConvertStringSecurityDescriptorToSecurityDescriptorW(
            string_security_descriptor: *const u16,
            string_sd_revision: u32,
            security_descriptor: *mut *mut c_void,
            security_descriptor_size: *mut u32,
        ) -> i32;
        fn GetSecurityDescriptorDacl(
            p_security_descriptor: *mut c_void,
            lpb_dacl_present: *mut i32,
            p_dacl: *mut *mut c_void,
            lpb_dacl_defaulted: *mut i32,
        ) -> i32;
        fn SetSecurityInfo(
            handle: *mut c_void,
            object_type: u32,
            security_info: u32,
            psid_owner: *mut c_void,
            psid_group: *mut c_void,
            p_dacl: *mut c_void,
            p_sacl: *mut c_void,
        ) -> u32;
    }

    struct HandleGuard(*mut c_void);
    impl Drop for HandleGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                // SAFETY: `self.0` is an owned Win32 HANDLE returned by `OpenProcessToken`.
                unsafe { CloseHandle(self.0) };
            }
        }
    }

    pub(super) struct LocalMemGuard(pub(super) *mut c_void);
    impl Drop for LocalMemGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                // SAFETY: `self.0` is an owned buffer allocated by Win32 (`LocalAlloc`).
                unsafe { LocalFree(self.0) };
            }
        }
    }

    pub(super) fn current_user_sid_string() -> std::io::Result<String> {
        let mut token: *mut c_void = ptr::null_mut();
        // SAFETY: Valid pseudo-handle from `GetCurrentProcess`, valid out-pointer.
        let opened = unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) };
        if opened == 0 {
            return Err(std::io::Error::last_os_error());
        }
        let _token_guard = HandleGuard(token);

        let mut needed: u32 = 0;
        // SAFETY: Probing required buffer size with null buffer and length 0.
        let probe = unsafe {
            GetTokenInformation(token, TOKEN_USER_CLASS, ptr::null_mut(), 0, &mut needed)
        };
        if probe == 0 {
            let err = std::io::Error::last_os_error();
            if err.raw_os_error() != Some(ERROR_INSUFFICIENT_BUFFER) || needed == 0 {
                return Err(err);
            }
        } else if needed == 0 {
            return Err(std::io::Error::other("GetTokenInformation returned 0 bytes"));
        }

        let mut buf = vec![0usize; (needed as usize).div_ceil(std::mem::size_of::<usize>())];
        let buf_len = (buf.len() * std::mem::size_of::<usize>()) as u32;
        // SAFETY: `buf` is aligned to `usize`, writable, and at least `needed` bytes long.
        let ok = unsafe {
            GetTokenInformation(
                token,
                TOKEN_USER_CLASS,
                buf.as_mut_ptr().cast::<c_void>(),
                buf_len,
                &mut needed,
            )
        };
        if ok == 0 {
            return Err(std::io::Error::last_os_error());
        }

        // SAFETY: `GetTokenInformation(TokenUser)` initialized a `TokenUser` at the start of `buf`.
        let user_sid = unsafe { (&*buf.as_ptr().cast::<TokenUser>()).user.sid };
        let mut sid_str_ptr: *mut u16 = ptr::null_mut();
        // SAFETY: `user_sid` points into `buf` which stays alive for this call.
        if unsafe { ConvertSidToStringSidW(user_sid, &mut sid_str_ptr) } == 0 {
            return Err(std::io::Error::last_os_error());
        }
        let _sid_guard = LocalMemGuard(sid_str_ptr.cast::<c_void>());

        // SAFETY: `ConvertSidToStringSidW` returns a NUL-terminated UTF-16 string.
        let sid_str = unsafe {
            let mut len = 0usize;
            while *sid_str_ptr.add(len) != 0 {
                len += 1;
            }
            String::from_utf16_lossy(std::slice::from_raw_parts(sid_str_ptr, len))
        };
        Ok(sid_str)
    }

    pub(super) fn restrict_file_to_current_user(file: &File) -> std::io::Result<()> {
        let user_sid = current_user_sid_string()?;
        let sddl_utf16: Vec<u16> = format!("D:P(A;;FA;;;{user_sid})(A;;FA;;;SY)\0")
            .encode_utf16()
            .collect();

        let mut sd: *mut c_void = ptr::null_mut();
        // SAFETY: `sddl_utf16` is NUL-terminated UTF-16 and `sd` is a valid out-pointer.
        let ok = unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                sddl_utf16.as_ptr(),
                SDDL_REVISION_1,
                &mut sd,
                ptr::null_mut(),
            )
        };
        if ok == 0 {
            return Err(std::io::Error::last_os_error());
        }
        let _sd_guard = LocalMemGuard(sd);

        let mut dacl_present: i32 = 0;
        let mut dacl_defaulted: i32 = 0;
        let mut dacl: *mut c_void = ptr::null_mut();
        // SAFETY: `sd` is a valid security descriptor owned by `_sd_guard`.
        let got_dacl = unsafe {
            GetSecurityDescriptorDacl(sd, &mut dacl_present, &mut dacl, &mut dacl_defaulted)
        };
        if got_dacl == 0 || dacl_present == 0 {
            return Err(std::io::Error::last_os_error());
        }

        // SAFETY: `file` is open with `WRITE_DAC` and `dacl` remains valid via `_sd_guard`.
        let status = unsafe {
            SetSecurityInfo(
                file.as_raw_handle(),
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
                ptr::null_mut(),
                ptr::null_mut(),
                dacl,
                ptr::null_mut(),
            )
        };
        if status != 0 {
            return Err(std::io::Error::from_raw_os_error(status as i32));
        }
        Ok(())
    }
}

#[cfg(windows)]
fn restrict_file_to_current_user(file: &File) -> std::io::Result<()> {
    win_acl::restrict_file_to_current_user(file)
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
        if matches!(key.as_str(), "plugin_data_dir" | "konoasset_data_dir") && cfg[key] != *value {
            validate_dir_path(key, value.as_str().unwrap_or_default(), key == "plugin_data_dir")?;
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

#[cfg(test)]
pub(crate) static TEST_ROOT_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn validate_dir_path(key: &str, raw: &str, check_writable: bool) -> Result<()> {
    let raw = raw.trim();
    ensure!(!raw.is_empty(), "{key} を空にはできません");
    let p = Path::new(raw);
    ensure!(p.is_absolute(), "{key} には絶対パスを指定してください");
    ensure!(
        !p.components()
            .any(|c| matches!(c, std::path::Component::ParentDir)),
        "{key} に '..' は指定できません"
    );
    ensure!(p.is_dir(), "{key} には既存のディレクトリを指定してください");
    if check_writable {
        let probe = p.join(format!(".kap-write-probe-{}", std::process::id()));
        fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&probe)
            .with_context(|| format!("{key} に書き込み権限がありません"))?;
        let _ = fs::remove_file(&probe);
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
mod dacl_tests {
    use super::win_acl::{
        DACL_SECURITY_INFORMATION, LocalMemGuard, SDDL_REVISION_1, SE_FILE_OBJECT,
        current_user_sid_string,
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

    fn read_dacl_sddl(path: &Path) -> String {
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
