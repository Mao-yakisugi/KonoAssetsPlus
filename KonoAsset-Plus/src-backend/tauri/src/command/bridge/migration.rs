use super::{LocalBridgeFetchResponse, http::execute_verified_bridge_fetch};
use tauri::AppHandle;

pub(super) fn validate_migration_mode(mode: &str) -> Result<&'static str, String> {
    match mode.trim() {
        "merge" => Ok("merge"),
        "replace" => Ok("replace"),
        other => Err(format!("unsupported migration mode: {other}")),
    }
}

#[tauri::command]
#[specta::specta]
pub async fn import_migration_bundle(
    app: AppHandle,
    bundle_json: String,
    mode: String,
) -> Result<LocalBridgeFetchResponse, String> {
    let validated_mode = validate_migration_mode(&mode)?;
    let bundle: serde_json::Value = serde_json::from_str(&bundle_json)
        .map_err(|_| "import_migration_bundle requires valid JSON".to_string())?;
    #[cfg(all(windows, not(feature = "e2e")))]
    let confirm = move || crate::local_bridge::confirm_migration_import(validated_mode);
    let body = serde_json::json!({ "bundle": bundle, "mode": validated_mode }).to_string();
    super::confirmed_bridge_post(
        app,
        "/api/migration/import".to_string(),
        body,
        "Migration import",
        #[cfg(all(windows, not(feature = "e2e")))]
        confirm,
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn export_migration_bundle(
    app: AppHandle,
    client_prefs_json: String,
) -> Result<LocalBridgeFetchResponse, String> {
    let client_prefs: serde_json::Value = serde_json::from_str(&client_prefs_json)
        .map_err(|_| "export_migration_bundle requires valid JSON".to_string())?;
    if !client_prefs.is_object() && !client_prefs.is_null() {
        return Err("export_migration_bundle requires JSON object or null".to_string());
    }
    #[cfg(all(windows, not(feature = "e2e")))]
    let confirm = crate::local_bridge::confirm_migration_export;
    let body = serde_json::json!({ "clientPrefs": client_prefs }).to_string();
    super::confirmed_bridge_post(
        app,
        "/api/migration/export".to_string(),
        body,
        "Migration export",
        #[cfg(all(windows, not(feature = "e2e")))]
        confirm,
    )
    .await
}

// rust-bridge の migration/preview と同じ受信上限を JSON 解析前に適用する。
const MAX_PREVIEW_BYTES: usize = 16 * 1024 * 1024;

pub(super) fn validate_preview_body(body: &str) -> Result<(), String> {
    if body.len() > MAX_PREVIEW_BYTES {
        return Err("migration preview exceeds size limit".to_string());
    }
    let input: serde_json::Value = serde_json::from_str(body)
        .map_err(|_| "migration preview requires valid JSON".to_string())?;
    if input["bundle"].is_object()
        || (input["bundle"].is_null()
            && input["bundleJson"].as_str().is_some_and(|raw| {
                serde_json::from_str::<serde_json::Value>(raw).is_ok_and(|v| v.is_object())
            }))
    {
        return Ok(());
    }
    Err("migration preview requires a JSON bundle object".to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn preview_migration_bundle(
    app: AppHandle,
    body: String,
) -> Result<LocalBridgeFetchResponse, String> {
    validate_preview_body(&body)?;
    execute_verified_bridge_fetch(
        app,
        "/api/migration/preview".to_string(),
        "POST",
        vec![],
        Some(body),
    )
    .await
}
