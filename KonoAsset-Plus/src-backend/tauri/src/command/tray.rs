use tauri::AppHandle;

use crate::tray::{TraySettings, TraySettingsStatus};

#[tauri::command]
#[specta::specta]
pub async fn get_tray_settings(app: AppHandle) -> Result<TraySettingsStatus, String> {
    tokio::task::spawn_blocking(move || crate::tray::current_tray_settings_status(&app))
        .await
        .map_err(|e| format!("Failed to inspect tray settings: {e}"))
}

#[tauri::command]
#[specta::specta]
pub async fn set_tray_settings(
    app: AppHandle,
    settings: TraySettings,
) -> Result<TraySettingsStatus, String> {
    tokio::task::spawn_blocking(move || crate::tray::update_tray_settings(&app, settings))
        .await
        .map_err(|e| format!("Failed to update tray settings: {e}"))?
}
