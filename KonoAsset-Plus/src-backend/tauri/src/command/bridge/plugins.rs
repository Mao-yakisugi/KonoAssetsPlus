#[cfg(all(windows, not(feature = "e2e")))]
use super::ensure_native_confirmation;
use super::{LocalBridgeFetchResponse, http::execute_verified_bridge_fetch};
use tauri::AppHandle;

#[cfg(any(test, all(windows, not(feature = "e2e"))))]
use super::http::decode_base64_bytes;

#[path = "../../../../../../shared/bridge_security/plugin_id.rs"]
mod plugin_id;

pub(super) fn validate_plugin_id(plugin_id: &str) -> Result<&str, String> {
    plugin_id::validate(plugin_id).ok_or_else(|| "invalid plugin_id".to_string())
}

pub(super) fn resolve_plugin_install_path(mode: &str) -> Result<&'static str, String> {
    match mode.trim() {
        "zip" => Ok("/api/plugins/install/zip"),
        "files" => Ok("/api/plugins/install/files"),
        "bundled" => Ok("/api/plugins/bundled/install"),
        other => Err(format!("unsupported plugin install mode: {other}")),
    }
}

#[cfg(any(test, all(windows, not(feature = "e2e"))))]
pub(super) fn is_native_plugin_in_list(resp: &LocalBridgeFetchResponse, plugin_id: &str) -> bool {
    if resp.status != 200 {
        return true;
    }
    let Ok(bytes) = decode_base64_bytes(&resp.body_base64) else {
        return true;
    };
    let Ok(val) = serde_json::from_slice::<serde_json::Value>(&bytes) else {
        return true;
    };
    let Some(items) = val.get("plugins").and_then(serde_json::Value::as_array) else {
        return true;
    };
    match items
        .iter()
        .find(|p| p.get("id").and_then(serde_json::Value::as_str) == Some(plugin_id))
    {
        Some(item) => item.get("runtime").and_then(serde_json::Value::as_str) != Some("sandbox"),
        None => true,
    }
}

#[tauri::command]
#[specta::specta]
pub async fn set_native_plugin_policy(
    app: AppHandle,
    allow_native_plugins: bool,
) -> Result<LocalBridgeFetchResponse, String> {
    #[cfg(all(windows, not(feature = "e2e")))]
    let confirm = move || crate::local_bridge::confirm_native_plugin_policy(allow_native_plugins);
    let body = serde_json::json!({ "allowNativePlugins": allow_native_plugins }).to_string();
    super::confirmed_bridge_post(
        app,
        "/api/plugins/native-policy".to_string(),
        body,
        "Native plugin policy update",
        #[cfg(all(windows, not(feature = "e2e")))]
        confirm,
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn approve_plugin(
    app: AppHandle,
    plugin_id: String,
    expected_hash: String,
    expected_permissions: Vec<String>,
    enable: bool,
) -> Result<LocalBridgeFetchResponse, String> {
    let id = validate_plugin_id(&plugin_id)?.to_string();
    #[cfg(all(windows, not(feature = "e2e")))]
    let confirm = {
        let id_for_dialog = id.clone();
        move || crate::local_bridge::confirm_plugin_approve(&id_for_dialog, enable)
    };
    let body = serde_json::json!({
        "expectedHash": expected_hash,
        "expectedPermissions": expected_permissions,
        "enable": enable,
    })
    .to_string();
    super::confirmed_bridge_post(
        app,
        format!("/api/plugins/{id}/approve"),
        body,
        "Plugin approval",
        #[cfg(all(windows, not(feature = "e2e")))]
        confirm,
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn toggle_plugin(
    app: AppHandle,
    plugin_id: String,
    enabled: bool,
) -> Result<LocalBridgeFetchResponse, String> {
    let id = validate_plugin_id(&plugin_id)?.to_string();
    #[cfg(all(windows, not(feature = "e2e")))]
    {
        let list_resp = execute_verified_bridge_fetch(
            app.clone(),
            "/api/plugins".to_string(),
            "GET",
            Vec::new(),
            None,
        )
        .await;
        let needs_confirm = match list_resp {
            Ok(resp) => is_native_plugin_in_list(&resp, &id),
            Err(_) => true,
        };
        if needs_confirm {
            let id_for_dialog = id.clone();
            let confirmed = tokio::task::spawn_blocking(move || {
                crate::local_bridge::confirm_native_plugin_toggle(&id_for_dialog, enabled)
            })
            .await
            .map_err(|e| format!("Failed to run native confirmation: {e}"))?;
            ensure_native_confirmation(confirmed, "Native plugin toggle")?;
        }
    }
    let body = serde_json::json!({ "enabled": enabled }).to_string();
    execute_verified_bridge_fetch(
        app,
        format!("/api/plugins/{id}/toggle"),
        "POST",
        vec![("content-type".to_string(), "application/json".to_string())],
        Some(body),
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn install_plugin_package(
    app: AppHandle,
    mode: String,
    payload_json: String,
) -> Result<LocalBridgeFetchResponse, String> {
    let path = resolve_plugin_install_path(&mode)?.to_string();
    let parsed: serde_json::Value = serde_json::from_str(&payload_json)
        .map_err(|_| "install_plugin_package requires valid JSON object".to_string())?;
    if !parsed.is_object() {
        return Err("install_plugin_package requires JSON object".to_string());
    }
    #[cfg(all(windows, not(feature = "e2e")))]
    let confirm = {
        let mode_owned = mode.trim().to_string();
        move || crate::local_bridge::confirm_plugin_install(&mode_owned)
    };
    super::confirmed_bridge_post(
        app,
        path,
        payload_json,
        "Plugin installation",
        #[cfg(all(windows, not(feature = "e2e")))]
        confirm,
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn uninstall_plugin(
    app: AppHandle,
    plugin_id: String,
    delete_storage: bool,
) -> Result<LocalBridgeFetchResponse, String> {
    let id = validate_plugin_id(&plugin_id)?.to_string();
    #[cfg(all(windows, not(feature = "e2e")))]
    let confirm = {
        let id_for_dialog = id.clone();
        move || crate::local_bridge::confirm_plugin_uninstall(&id_for_dialog, delete_storage)
    };
    let body = serde_json::json!({ "deleteStorage": delete_storage }).to_string();
    super::confirmed_bridge_post(
        app,
        format!("/api/plugins/{id}/uninstall"),
        body,
        "Plugin uninstall",
        #[cfg(all(windows, not(feature = "e2e")))]
        confirm,
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn purge_plugin_storage(
    app: AppHandle,
    plugin_id: String,
) -> Result<LocalBridgeFetchResponse, String> {
    let id = validate_plugin_id(&plugin_id)?.to_string();
    #[cfg(all(windows, not(feature = "e2e")))]
    let confirm = {
        let id_for_dialog = id.clone();
        move || crate::local_bridge::confirm_plugin_purge_storage(&id_for_dialog)
    };
    super::confirmed_bridge_post(
        app,
        format!("/api/plugins/{id}/purge-storage"),
        "{}".to_string(),
        "Plugin storage purge",
        #[cfg(all(windows, not(feature = "e2e")))]
        confirm,
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn stop_plugin(
    app: AppHandle,
    plugin_id: String,
) -> Result<LocalBridgeFetchResponse, String> {
    let id = validate_plugin_id(&plugin_id)?;
    execute_verified_bridge_fetch(
        app,
        format!("/api/plugins/{id}/stop"),
        "POST",
        vec![],
        Some("{}".to_string()),
    )
    .await
}
