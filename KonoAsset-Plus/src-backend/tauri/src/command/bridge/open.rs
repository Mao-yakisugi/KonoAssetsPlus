use super::plugins::validate_plugin_id;
use super::{LocalBridgeFetchResponse, http::execute_verified_bridge_fetch};
use tauri::AppHandle;

pub(super) const OS_OPEN_MIN_INTERVAL: std::time::Duration = std::time::Duration::from_secs(1);
static LAST_OS_OPEN_AT: std::sync::Mutex<Option<std::time::Instant>> = std::sync::Mutex::new(None);

pub(super) fn check_os_open_rate_limit_at(
    last_at: &mut Option<std::time::Instant>,
    now: std::time::Instant,
    min_interval: std::time::Duration,
) -> Result<(), String> {
    if let Some(prev) = *last_at
        && now.saturating_duration_since(prev) < min_interval
    {
        return Err(
            "OS folder/guide open requests are rate-limited; please wait before retrying"
                .to_string(),
        );
    }
    *last_at = Some(now);
    Ok(())
}

pub(super) fn enforce_os_open_rate_limit() -> Result<(), String> {
    let mut guard = LAST_OS_OPEN_AT.lock().unwrap_or_else(|e| e.into_inner());
    check_os_open_rate_limit_at(&mut guard, std::time::Instant::now(), OS_OPEN_MIN_INTERVAL)
}

pub(super) fn sanitize_guide_lang(lang: Option<&str>) -> &'static str {
    match lang.map(str::trim).unwrap_or("ja") {
        "en" => "en",
        "ko" => "ko",
        "zh-CN" => "zh-CN",
        "zh-TW" => "zh-TW",
        _ => "ja",
    }
}

#[tauri::command]
#[specta::specta]
pub async fn open_plugins_folder(app: AppHandle) -> Result<LocalBridgeFetchResponse, String> {
    enforce_os_open_rate_limit()?;
    execute_verified_bridge_fetch(
        app,
        "/api/plugins/open-folder".to_string(),
        "POST",
        vec![("content-type".to_string(), "application/json".to_string())],
        Some("{}".to_string()),
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn open_plugin_folder(
    app: AppHandle,
    plugin_id: String,
) -> Result<LocalBridgeFetchResponse, String> {
    let id = validate_plugin_id(&plugin_id)?.to_string();
    enforce_os_open_rate_limit()?;
    execute_verified_bridge_fetch(
        app,
        format!("/api/plugins/{id}/open-folder"),
        "POST",
        vec![("content-type".to_string(), "application/json".to_string())],
        Some("{}".to_string()),
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn open_extension_folder(app: AppHandle) -> Result<LocalBridgeFetchResponse, String> {
    enforce_os_open_rate_limit()?;
    execute_verified_bridge_fetch(
        app,
        "/api/extension/open-folder".to_string(),
        "POST",
        vec![("content-type".to_string(), "application/json".to_string())],
        Some("{}".to_string()),
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn open_extension_guide(
    app: AppHandle,
    lang: Option<String>,
) -> Result<LocalBridgeFetchResponse, String> {
    let safe_lang = sanitize_guide_lang(lang.as_deref());
    enforce_os_open_rate_limit()?;
    let body = serde_json::json!({ "lang": safe_lang }).to_string();
    execute_verified_bridge_fetch(
        app,
        "/api/extension/open-guide".to_string(),
        "POST",
        vec![("content-type".to_string(), "application/json".to_string())],
        Some(body),
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn open_extension_pairing_window(
    app: AppHandle,
) -> Result<LocalBridgeFetchResponse, String> {
    execute_verified_bridge_fetch(
        app,
        "/api/extension/pairing/open".to_string(),
        "POST",
        vec![("content-type".to_string(), "application/json".to_string())],
        Some("{}".to_string()),
    )
    .await
}
