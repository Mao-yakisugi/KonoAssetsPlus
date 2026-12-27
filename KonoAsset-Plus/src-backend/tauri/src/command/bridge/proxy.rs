#[path = "../../../../../../shared/bridge_security/config_keys.rs"]
mod config_keys;
use config_keys::USER_CONFIG_KEYS;

use super::{LocalBridgeFetchResponse, http::execute_verified_bridge_fetch};
use tauri::AppHandle;

// メソッド、許可パスと本文検証を同じ行に固定する。
// 特権 API はここに登録せず、ネイティブ確認を行う専用コマンドからだけ呼ぶ。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum BodyPolicy {
    PassThrough,
    Config,
    BulkUpdate,
}

impl BodyPolicy {
    pub(super) fn validate(self, body: Option<&str>) -> Result<(), String> {
        match self {
            Self::PassThrough => Ok(()),
            Self::Config => validate_generic_proxy_config_post_body(body),
            Self::BulkUpdate => validate_generic_proxy_bulk_update_body(body),
        }
    }
}

use BodyPolicy::{BulkUpdate, Config, PassThrough};

const PROXY_ROUTES: &[(&str, &str, BodyPolicy)] = &[
    ("GET", "/health", PassThrough),
    ("GET", "/api/health", PassThrough),
    ("GET", "/api/config", PassThrough),
    ("GET", "/api/assets", PassThrough),
    ("GET", "/api/assets/{id}/thumbnail", PassThrough),
    ("GET", "/api/boxes", PassThrough),
    ("GET", "/api/plugins", PassThrough),
    ("GET", "/api/plugins/bundled", PassThrough),
    ("GET", "/api/plugins/{plugin}/media", PassThrough),
    ("GET", "/api/plugins/{plugin}/media/{slot}", PassThrough),
    ("GET", "/api/plugins/{plugin}/storage", PassThrough),
    ("GET", "/api/plugins/{plugin}/logs", PassThrough),
    ("GET", "/api/plugins/{plugin}/files/{*path}", PassThrough),
    ("GET", "/api/shortcuts/status", PassThrough),
    ("GET", "/api/extension/setup-info", PassThrough),
    ("GET", "/locales/{locale}.json", PassThrough),
    ("POST", "/api/config", Config),
    ("POST", "/api/assets/bulk-update", BulkUpdate),
    ("POST", "/api/assets/{id}/boxes", PassThrough),
    ("POST", "/api/boxes/create", PassThrough),
    ("POST", "/api/boxes/move", PassThrough),
    ("POST", "/api/boxes/import-share", PassThrough),
    ("POST", "/api/boxes/import-share/preview", PassThrough),
    ("POST", "/api/boxes/{id}", PassThrough),
    ("POST", "/api/boxes/{id}/delete", PassThrough),
    ("POST", "/api/boxes/{id}/clear", PassThrough),
    ("POST", "/api/boxes/{id}/assets/add", PassThrough),
    ("POST", "/api/boxes/{id}/assets/remove", PassThrough),
    ("POST", "/api/boxes/{id}/share", PassThrough),
    ("POST", "/api/boxes/{id}/shared-items/rematch", PassThrough),
    (
        "POST",
        "/api/boxes/{id}/shared-items/{item}/delete",
        PassThrough,
    ),
    ("POST", "/api/booth/tags/fetch", PassThrough),
    ("POST", "/api/plugins/rescan", PassThrough),
    ("POST", "/api/plugins/{plugin}/storage", PassThrough),
    ("POST", "/api/plugins/{plugin}/media/{slot}", PassThrough),
    (
        "POST",
        "/api/plugins/{plugin}/media/{slot}/delete",
        PassThrough,
    ),
    ("POST", "/api/shortcuts/config", PassThrough),
    ("POST", "/api/shortcuts/toggle-unity", PassThrough),
];

fn matches_route(pattern: &str, path: &str) -> bool {
    let mut parts = path.split('/');
    let mut expected = pattern.split('/').peekable();
    while let Some(segment) = expected.next() {
        let Some(value) = parts.next() else {
            return false;
        };
        let matches = match segment {
            // 動的 ID が特権ルートの先頭と衝突する場合は子パスも含め拒否する。
            "{plugin}" => !matches!(value, "" | "install" | "native-policy" | "open-folder"),
            "{id}" | "{slot}" | "{item}" => !value.is_empty(),
            "{locale}.json" => value.ends_with(".json"),
            "{*path}" => {
                return expected.peek().is_none()
                    && !value.is_empty()
                    && parts.all(|s| !s.is_empty());
            }
            literal => value == literal,
        };
        if !matches {
            return false;
        }
    }
    parts.next().is_none()
}

fn percent_decode_strict_path(raw: &str) -> Result<String, String> {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return Err("invalid percent-encoding in bridge request path".to_string());
            }
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3])
                .map_err(|_| "invalid UTF-8 percent-encoding".to_string())?;
            let decoded = u8::from_str_radix(hex, 16)
                .map_err(|_| "invalid hex digit in percent-encoding".to_string())?;
            if matches!(decoded, 0 | b'/' | b'\\' | b'.' | b'%') {
                return Err("forbidden encoded character in bridge request path".to_string());
            }
            out.push(decoded);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| "non-UTF-8 bridge request path".to_string())
}

pub(super) fn validate_bridge_request(
    path: &str,
    method: &str,
) -> Result<(String, BodyPolicy), String> {
    let p = path.trim();
    if p.is_empty()
        || !p.starts_with('/')
        || p.starts_with("//")
        || p.contains('\\')
        || p.contains('#')
        || p.contains("://")
        || p.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return Err("invalid bridge request path".to_string());
    }
    let path_part = p.split('?').next().unwrap_or(p);
    if path_part.contains("//") || path_part.contains("..") {
        return Err("invalid bridge request path".to_string());
    }
    let decoded_path = percent_decode_strict_path(path_part)?;
    if decoded_path.contains('\\')
        || decoded_path.contains("//")
        || decoded_path
            .chars()
            .any(|c| c.is_control() || c.is_whitespace())
        || decoded_path.split('/').any(|seg| seg == "." || seg == "..")
    {
        return Err("invalid bridge request path".to_string());
    }
    let lower = decoded_path.to_ascii_lowercase();
    let normalized = lower.trim_end_matches('/');
    let Some((_, _, policy)) = PROXY_ROUTES
        .iter()
        .find(|(verb, pattern, _)| *verb == method && matches_route(pattern, normalized))
    else {
        return Err("bridge request is not allowlisted for generic proxy".to_string());
    };
    Ok((p.to_string(), *policy))
}

#[cfg(test)]
pub(super) fn validate_bridge_request_path(path: &str) -> Result<&str, String> {
    validate_bridge_request(path, "GET")
        .or_else(|_| validate_bridge_request(path, "POST"))
        .map(|_| path.trim())
}

pub(super) fn validate_generic_proxy_config_post_body(body: Option<&str>) -> Result<(), String> {
    let raw = body.ok_or_else(|| "POST /api/config requires JSON object body".to_string())?;
    let parsed: serde_json::Value = serde_json::from_str(raw)
        .map_err(|_| "POST /api/config requires valid JSON body".to_string())?;
    let obj = parsed
        .as_object()
        .ok_or_else(|| "POST /api/config requires JSON object body".to_string())?;
    for key in obj.keys() {
        if !USER_CONFIG_KEYS.contains(&key.as_str()) {
            return Err("config key cannot be modified via generic bridge proxy".to_string());
        }
    }
    Ok(())
}

pub(super) const MAX_PROXY_BULK_UPDATE_ASSETS: usize = 100;
pub(super) const MAX_PROXY_BULK_UPDATE_LIST_ITEMS: usize = 50;
pub(super) const MAX_PROXY_BULK_UPDATE_VALUE_CHARS: usize = 128;
const ALLOWED_PROXY_BULK_UPDATE_KEYS: &[&str] = &[
    "assetIds",
    "dryRun",
    "allowIfRunning",
    "category",
    "clearCategory",
    "addTags",
    "removeTags",
    "addSupportedAvatars",
    "removeSupportedAvatars",
];

pub(super) fn validate_generic_proxy_bulk_update_body(body: Option<&str>) -> Result<(), String> {
    let raw =
        body.ok_or_else(|| "POST /api/assets/bulk-update requires JSON object body".to_string())?;
    let parsed: serde_json::Value = serde_json::from_str(raw)
        .map_err(|_| "POST /api/assets/bulk-update requires valid JSON body".to_string())?;
    let obj = parsed
        .as_object()
        .ok_or_else(|| "POST /api/assets/bulk-update requires JSON object body".to_string())?;
    for key in obj.keys() {
        if !ALLOWED_PROXY_BULK_UPDATE_KEYS.contains(&key.as_str()) {
            return Err("field is not allowlisted for bulk update".to_string());
        }
    }
    let asset_ids = obj
        .get("assetIds")
        .and_then(serde_json::Value::as_array)
        .ok_or_else(|| {
            "POST /api/assets/bulk-update requires non-empty assetIds array".to_string()
        })?;
    if asset_ids.is_empty() {
        return Err("POST /api/assets/bulk-update requires non-empty assetIds array".to_string());
    }
    if asset_ids.len() > MAX_PROXY_BULK_UPDATE_ASSETS {
        return Err(format!(
            "POST /api/assets/bulk-update exceeds max batch size of {MAX_PROXY_BULK_UPDATE_ASSETS} assets"
        ));
    }
    for id in asset_ids {
        let Some(s) = id.as_str().map(str::trim) else {
            return Err(
                "POST /api/assets/bulk-update assetIds must contain non-empty strings".to_string(),
            );
        };
        if s.is_empty() || s.chars().count() > MAX_PROXY_BULK_UPDATE_VALUE_CHARS {
            return Err(
                "POST /api/assets/bulk-update assetIds contains invalid asset id".to_string(),
            );
        }
    }
    if let Some(allow_val) = obj.get("allowIfRunning") {
        match allow_val.as_bool() {
            Some(false) => {}
            Some(true) => {
                return Err(
                    "allowIfRunning=true is not permitted via generic bridge proxy".to_string(),
                );
            }
            None => return Err("allowIfRunning must be a boolean".to_string()),
        }
    }
    for bool_key in ["dryRun", "clearCategory"] {
        if let Some(val) = obj.get(bool_key)
            && !val.is_boolean()
        {
            return Err(format!("{bool_key} must be a boolean"));
        }
    }
    if let Some(cat) = obj.get("category") {
        let Some(s) = cat.as_str() else {
            return Err("category must be a string".to_string());
        };
        if s.chars().count() > MAX_PROXY_BULK_UPDATE_VALUE_CHARS {
            return Err("category exceeds maximum length".to_string());
        }
    }
    for list_key in [
        "addTags",
        "removeTags",
        "addSupportedAvatars",
        "removeSupportedAvatars",
    ] {
        if let Some(val) = obj.get(list_key) {
            let Some(arr) = val.as_array() else {
                return Err(format!("{list_key} must be an array of strings"));
            };
            if arr.len() > MAX_PROXY_BULK_UPDATE_LIST_ITEMS {
                return Err(format!(
                    "{list_key} exceeds max length of {MAX_PROXY_BULK_UPDATE_LIST_ITEMS}"
                ));
            }
            for item in arr {
                let Some(s) = item.as_str() else {
                    return Err(format!("{list_key} must contain strings"));
                };
                if s.chars().count() > MAX_PROXY_BULK_UPDATE_VALUE_CHARS {
                    return Err(format!("{list_key} contains overly long value"));
                }
            }
        }
    }
    Ok(())
}

pub(super) fn validate_bridge_method(method: Option<&str>) -> Result<&'static str, String> {
    match method.unwrap_or("GET").trim().to_ascii_uppercase().as_str() {
        "GET" => Ok("GET"),
        "POST" => Ok("POST"),
        _ => Err("unsupported HTTP method for generic bridge proxy".to_string()),
    }
}

pub(super) fn sanitize_request_headers(
    headers: Option<std::collections::HashMap<String, String>>,
) -> Result<Vec<(String, String)>, String> {
    const ALLOWED: &[&str] = &["content-type", "accept", "x-konoasset-library-id"];
    let mut out = Vec::new();
    let Some(map) = headers else {
        return Ok(out);
    };
    for (k, v) in map {
        let key = k.trim().to_ascii_lowercase();
        let val = v.trim();
        if key.contains('\r') || key.contains('\n') || val.contains('\r') || val.contains('\n') {
            return Err("invalid header CRLF".to_string());
        }
        if ALLOWED.contains(&key.as_str()) {
            out.push((key, val.to_string()));
        }
    }
    Ok(out)
}

#[tauri::command]
#[specta::specta]
pub async fn local_bridge_fetch(
    app: AppHandle,
    path: String,
    method: Option<String>,
    headers: Option<std::collections::HashMap<String, String>>,
    body: Option<String>,
) -> Result<LocalBridgeFetchResponse, String> {
    let method = validate_bridge_method(method.as_deref())?;
    let (path, policy) = validate_bridge_request(&path, method)?;
    policy.validate(body.as_deref())?;
    let extra_headers = sanitize_request_headers(headers)?;
    execute_verified_bridge_fetch(app, path, method, extra_headers, body).await
}
