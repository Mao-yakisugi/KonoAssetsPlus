#[cfg(all(windows, not(feature = "e2e")))]
use super::ensure_native_confirmation;
use super::{LocalBridgeFetchResponse, http::execute_verified_bridge_fetch};
use tauri::AppHandle;

#[cfg(all(windows, not(feature = "e2e")))]
use tauri::Manager;

pub(super) fn validate_mcp_r18_mode(mode: &str) -> Result<&'static str, String> {
    match mode.trim() {
        "off" => Ok("off"),
        _ => Err("mcp_r18_locked_safe_mode".to_owned()),
    }
}

pub(super) fn resolve_mcp_reveal_path(kind: &str) -> Result<&'static str, String> {
    match kind.trim() {
        "local_full" => Ok("/api/mcp/local-token/reveal"),
        "read_only" => Ok("/api/mcp/token/reveal"),
        other => Err(format!("unsupported MCP token reveal kind: {other}")),
    }
}

#[tauri::command]
#[specta::specta]
pub async fn reveal_mcp_token(
    app: AppHandle,
    kind: String,
) -> Result<LocalBridgeFetchResponse, String> {
    let path = resolve_mcp_reveal_path(&kind)?.to_string();
    #[cfg(all(windows, not(feature = "e2e")))]
    let confirm = {
        let kind_owned = kind.clone();
        move || crate::local_bridge::confirm_reveal_mcp_token(&kind_owned)
    };
    super::confirmed_bridge_post(
        app,
        path,
        "{}".to_string(),
        "MCP token reveal",
        #[cfg(all(windows, not(feature = "e2e")))]
        confirm,
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn trigger_mcp_kill_switch(
    app: AppHandle,
    rotate_tokens: Option<bool>,
) -> Result<LocalBridgeFetchResponse, String> {
    // 旧 IPC 引数は互換性のため受け取る。緊急停止は常に全トークンを再生成する。
    let _ = rotate_tokens;
    #[cfg(all(windows, not(feature = "e2e")))]
    let confirm = crate::local_bridge::confirm_mcp_kill_switch;
    let body = serde_json::json!({ "rotateTokens": true }).to_string();
    super::confirmed_bridge_post(
        app,
        "/api/mcp/kill-switch".to_string(),
        body,
        "MCP kill switch",
        #[cfg(all(windows, not(feature = "e2e")))]
        confirm,
    )
    .await
}

fn valid_mcp_origin(raw: &str) -> bool {
    let Ok(uri) = raw.parse::<tauri::http::Uri>() else {
        return false;
    };
    let Some(authority) = uri.authority() else {
        return false;
    };
    let host = authority.host().to_ascii_lowercase();
    if raw.contains(['*', '@', '?', '#'])
        || !matches!(uri.path(), "" | "/")
        || (authority.as_str().len() != host.len() && !matches!(uri.port_u16(), Some(1..)))
    {
        return false;
    }
    match uri.scheme_str() {
        Some("http" | "https") => matches!(host.as_str(), "127.0.0.1" | "localhost" | "[::1]"),
        Some("tauri") => host == "localhost" && uri.port().is_none(),
        Some("chrome-extension" | "moz-extension") => {
            uri.port().is_none()
                && !host.split('.').any(str::is_empty)
                && host
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
        }
        _ => false,
    }
}

pub(super) fn mcp_config_summary(patch: &serde_json::Value) -> Result<String, String> {
    let obj = patch
        .as_object()
        .filter(|o| !o.is_empty())
        .ok_or("update_mcp_config requires a non-empty object")?;
    let mut changes = Vec::new();
    let mut lists = Vec::new();
    for (key, value) in obj {
        let field = match key.as_str() {
            "enabled" => "mcp_enabled",
            "restApiEnabled" => "rest_api_enabled",
            "allowWrite" => "mcp_allow_write",
            "r18ImportEnabled" => "r18_import_enabled",
            "allowedOrigins" | "sensitiveKeywords" => {
                for item in value.as_array().ok_or("Expected a list")? {
                    let text = item.as_str().ok_or("Expected a string")?;
                    if text.is_empty() || text != text.trim()
                        || text.chars().any(|c| c.is_control() || matches!(c,
                            '\u{061c}' | '\u{200e}' | '\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}'))
                        || (key == "allowedOrigins" && !valid_mcp_origin(text))
                    {
                        return Err("Invalid MCP list entry".into());
                    }
                }
                lists.push(format!("{key}={value}"));
                continue;
            }
            _ => return Err("Unknown MCP configuration key".into()),
        };
        let flag = value.as_bool().ok_or("Expected a boolean")?;
        changes.push(format!("{field}={flag}"));
    }
    changes.extend(lists);
    let summary = changes.join(", ");
    if summary.chars().count() > 512 {
        return Err("MCP configuration is too long to confirm".into());
    }
    Ok(summary)
}

#[tauri::command]
#[specta::specta]
pub async fn update_mcp_config(
    app: AppHandle,
    patch_json: String,
) -> Result<LocalBridgeFetchResponse, String> {
    let parsed: serde_json::Value = serde_json::from_str(&patch_json)
        .map_err(|_| "update_mcp_config requires valid JSON object".to_string())?;
    let summary = mcp_config_summary(&parsed)?;
    #[cfg(not(all(windows, not(feature = "e2e"))))]
    let _ = summary;
    #[cfg(all(windows, not(feature = "e2e")))]
    let confirm = move || crate::local_bridge::confirm_mcp_config_update(&summary);
    super::confirmed_bridge_post(
        app,
        "/api/mcp/config".to_string(),
        parsed.to_string(),
        "MCP configuration update",
        #[cfg(all(windows, not(feature = "e2e")))]
        confirm,
    )
    .await
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum McpLocalTokenConfirmation {
    EnableWithApproval,
    ConfirmAction(&'static str),
}

pub(super) fn classify_mcp_local_token_action(
    enabling: bool,
    rotating: bool,
) -> Result<McpLocalTokenConfirmation, String> {
    if enabling && rotating {
        return Err(
            "manage_mcp_local_token does not allow enabled=true and rotate=true simultaneously; perform each action separately"
                .to_string(),
        );
    }
    if enabling {
        Ok(McpLocalTokenConfirmation::EnableWithApproval)
    } else if rotating {
        Ok(McpLocalTokenConfirmation::ConfirmAction("再生成"))
    } else {
        Ok(McpLocalTokenConfirmation::ConfirmAction("無効化"))
    }
}

#[tauri::command]
#[specta::specta]
pub async fn manage_mcp_local_token(
    app: AppHandle,
    payload_json: String,
) -> Result<LocalBridgeFetchResponse, String> {
    let mut parsed: serde_json::Value = serde_json::from_str(&payload_json)
        .map_err(|_| "manage_mcp_local_token requires valid JSON object".to_string())?;
    let obj = parsed
        .as_object_mut()
        .ok_or_else(|| "manage_mcp_local_token requires JSON object".to_string())?;
    let enabling = obj.get("enabled").and_then(serde_json::Value::as_bool) == Some(true);
    let rotating = obj.get("rotate").and_then(serde_json::Value::as_bool) == Some(true);
    let confirmation = classify_mcp_local_token_action(enabling, rotating)?;
    #[cfg(all(windows, not(feature = "e2e")))]
    {
        match confirmation {
            McpLocalTokenConfirmation::EnableWithApproval => {
                let resources = app.path().resource_dir().ok();
                let local_data = crate::app_paths::local_data_dir(&app).ok();
                let ticket = tokio::task::spawn_blocking(move || {
                    crate::local_bridge::approve_local_full_token(resources, local_data)
                })
                .await
                .map_err(|e| format!("Failed to run native confirmation: {e}"))??;
                let Some(approval_token) = ticket else {
                    return Err("local_full token activation was cancelled by the user".to_string());
                };
                obj.insert(
                    "approvalToken".to_string(),
                    serde_json::Value::String(approval_token),
                );
                obj.insert(
                    "acknowledgedWarning".to_string(),
                    serde_json::Value::Bool(true),
                );
            }
            McpLocalTokenConfirmation::ConfirmAction(action) => {
                let confirmed = tokio::task::spawn_blocking(move || {
                    crate::local_bridge::confirm_mcp_local_token_action(action)
                })
                .await
                .map_err(|e| format!("Failed to run native confirmation: {e}"))?;
                ensure_native_confirmation(confirmed, "MCP local_full token update")?;
            }
        }
    }
    #[cfg(not(all(windows, not(feature = "e2e"))))]
    {
        let _ = (confirmation, obj);
    }
    let body = serde_json::to_string(&parsed).map_err(|e| format!("serialize error: {e}"))?;
    execute_verified_bridge_fetch(
        app,
        "/api/mcp/local-token".to_string(),
        "POST",
        vec![("content-type".to_string(), "application/json".to_string())],
        Some(body),
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn rotate_mcp_token(app: AppHandle) -> Result<LocalBridgeFetchResponse, String> {
    #[cfg(all(windows, not(feature = "e2e")))]
    let confirm = crate::local_bridge::confirm_mcp_token_rotate;
    super::confirmed_bridge_post(
        app,
        "/api/mcp/token/rotate".to_string(),
        "{}".to_string(),
        "MCP token rotation",
        #[cfg(all(windows, not(feature = "e2e")))]
        confirm,
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn set_mcp_r18_mode(
    app: AppHandle,
    mode: String,
    acknowledged_warning: bool,
) -> Result<LocalBridgeFetchResponse, String> {
    let validated = validate_mcp_r18_mode(&mode)?;
    // 旧クライアントとの IPC 互換性のみ維持し、解除の同意は受け付けない。
    let _ = acknowledged_warning;
    let body = serde_json::json!({
        "mode": validated,
        "acknowledgedWarning": false,
    })
    .to_string();
    execute_verified_bridge_fetch(
        app,
        "/api/mcp/r18".to_string(),
        "POST",
        vec![("content-type".to_string(), "application/json".to_string())],
        Some(body),
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn clear_mcp_audit_log(app: AppHandle) -> Result<LocalBridgeFetchResponse, String> {
    #[cfg(all(windows, not(feature = "e2e")))]
    let confirm = crate::local_bridge::confirm_mcp_audit_clear;
    super::confirmed_bridge_post(
        app,
        "/api/mcp/audit/clear".to_string(),
        "{}".to_string(),
        "MCP audit log clear",
        #[cfg(all(windows, not(feature = "e2e")))]
        confirm,
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn test_mcp_rest_status(app: AppHandle) -> Result<LocalBridgeFetchResponse, String> {
    #[cfg(all(windows, not(feature = "e2e")))]
    {
        let resources = app.path().resource_dir().ok();
        let local_data = crate::app_paths::local_data_dir(&app).ok();
        let mcp_token = tokio::task::spawn_blocking(move || {
            crate::local_bridge::read_configured_mcp_token(resources, local_data)
        })
        .await
        .map_err(|e| format!("Failed to read MCP token: {e}"))?
        .ok_or_else(|| "MCP read-only token is not configured".to_string())?;
        execute_verified_bridge_fetch(
            app,
            "/api/v1/status".to_string(),
            "GET",
            vec![("authorization".to_string(), format!("Bearer {mcp_token}"))],
            None,
        )
        .await
    }
    #[cfg(not(all(windows, not(feature = "e2e"))))]
    {
        let _ = app;
        Err("Local bridge is only supported on Windows".to_string())
    }
}

#[tauri::command]
#[specta::specta]
pub async fn get_mcp_status(app: AppHandle) -> Result<LocalBridgeFetchResponse, String> {
    execute_verified_bridge_fetch(app, "/api/mcp/status".to_string(), "GET", vec![], None).await
}
