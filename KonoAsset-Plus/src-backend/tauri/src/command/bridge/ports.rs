use tauri::AppHandle;
#[cfg(all(windows, not(feature = "e2e")))]
use tauri::Manager;

#[cfg(not(all(windows, not(feature = "e2e"))))]
use crate::bridge_types::BridgePortState;
use crate::bridge_types::{
    BridgePortCheckResult, LocalBridgeStatus, SetBridgePortResult, ports::DEFAULT_BRIDGE_PORT,
};

#[tauri::command]
#[specta::specta]
pub async fn get_local_bridge_status(app: AppHandle) -> LocalBridgeStatus {
    #[cfg(all(windows, not(feature = "e2e")))]
    {
        let resources = app.path().resource_dir().ok();
        let local_data = crate::app_paths::local_data_dir(&app).ok();
        tokio::task::spawn_blocking(move || crate::local_bridge::status(resources, local_data))
            .await
            .unwrap_or(LocalBridgeStatus {
                running: false,
                exe_found: false,
                port: DEFAULT_BRIDGE_PORT,
                binary_path: None,
                error: Some("Failed to inspect bridge status".to_string()),
                warning: None,
            })
    }
    #[cfg(not(all(windows, not(feature = "e2e"))))]
    {
        let _ = app;
        LocalBridgeStatus {
            running: false,
            exe_found: false,
            port: DEFAULT_BRIDGE_PORT,
            binary_path: None,
            error: Some("Local bridge is only supported on Windows".to_string()),
            warning: None,
        }
    }
}

#[tauri::command]
#[specta::specta]
pub async fn start_local_bridge(app: AppHandle) -> LocalBridgeStatus {
    #[cfg(all(windows, not(feature = "e2e")))]
    {
        let resources = app.path().resource_dir().ok();
        let local_data = crate::app_paths::local_data_dir(&app).ok();
        tokio::task::spawn_blocking(move || {
            crate::local_bridge::start_and_wait(resources, local_data)
        })
        .await
        .unwrap_or(LocalBridgeStatus {
            running: false,
            exe_found: false,
            port: DEFAULT_BRIDGE_PORT,
            binary_path: None,
            error: Some("Failed to start bridge task".to_string()),
            warning: None,
        })
    }
    #[cfg(not(all(windows, not(feature = "e2e"))))]
    {
        let _ = app;
        LocalBridgeStatus {
            running: false,
            exe_found: false,
            port: DEFAULT_BRIDGE_PORT,
            binary_path: None,
            error: Some("Local bridge is only supported on Windows".to_string()),
            warning: None,
        }
    }
}

#[tauri::command]
#[specta::specta]
pub async fn check_local_bridge_port(
    app: AppHandle,
    port: u16,
) -> Result<BridgePortCheckResult, String> {
    #[cfg(all(windows, not(feature = "e2e")))]
    {
        let resources = app.path().resource_dir().ok();
        let local_data = crate::app_paths::local_data_dir(&app).ok();
        tokio::task::spawn_blocking(move || {
            crate::local_bridge::probe_bridge_port_for_app(resources, local_data, port)
        })
        .await
        .map_err(|e| format!("Failed to check bridge port: {e}"))
    }
    #[cfg(not(all(windows, not(feature = "e2e"))))]
    {
        let _ = app;
        Ok(BridgePortCheckResult {
            port,
            state: BridgePortState::Free,
            is_available: false,
            conflict_warning: Some("Local bridge is only supported on Windows".to_string()),
            suggested_port: None,
            bridge_version: None,
        })
    }
}

#[tauri::command]
#[specta::specta]
pub async fn set_local_bridge_port(
    app: AppHandle,
    port: u16,
) -> Result<SetBridgePortResult, String> {
    #[cfg(all(windows, not(feature = "e2e")))]
    {
        let resources = app.path().resource_dir().ok();
        let local_data = crate::app_paths::local_data_dir(&app).ok();
        tokio::task::spawn_blocking(move || {
            crate::local_bridge::set_port_and_restart(
                resources,
                local_data,
                port,
                crate::local_bridge::confirm_bridge_port_change,
            )
        })
        .await
        .map_err(|e| format!("Failed to update bridge port: {e}"))
    }
    #[cfg(not(all(windows, not(feature = "e2e"))))]
    {
        let _ = app;
        Ok(SetBridgePortResult {
            ok: false,
            port,
            previous_port: DEFAULT_BRIDGE_PORT,
            error_code: Some("UNSUPPORTED_PLATFORM".to_string()),
            conflict_warning: Some("Local bridge is only supported on Windows".to_string()),
            suggested_port: None,
            restarted: false,
        })
    }
}
