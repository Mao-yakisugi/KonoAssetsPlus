#[cfg(not(all(windows, not(feature = "e2e"))))]
use serde::Serialize;
use tauri::AppHandle;
#[cfg(all(windows, not(feature = "e2e")))]
use tauri::Manager;

#[cfg(all(windows, not(feature = "e2e")))]
pub use crate::local_bridge::{BridgePortCheckResult, LocalBridgeStatus, SetBridgePortResult};

#[cfg(not(all(windows, not(feature = "e2e"))))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LocalBridgeStatus {
    pub running: bool,
    pub exe_found: bool,
    pub port: u16,
    pub binary_path: Option<String>,
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub warning: Option<String>,
}

#[cfg(not(all(windows, not(feature = "e2e"))))]
#[allow(dead_code)]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum BridgePortState {
    Free,
    OccupiedByBridge,
    OccupiedByOther,
    InvalidRange,
    ReservedTestPort,
}

#[cfg(not(all(windows, not(feature = "e2e"))))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct BridgePortCheckResult {
    pub port: u16,
    pub state: BridgePortState,
    pub is_available: bool,
    pub conflict_warning: Option<String>,
    pub suggested_port: Option<u16>,
    pub bridge_version: Option<String>,
}

#[cfg(not(all(windows, not(feature = "e2e"))))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SetBridgePortResult {
    pub ok: bool,
    pub port: u16,
    pub previous_port: u16,
    pub error_code: Option<String>,
    pub conflict_warning: Option<String>,
    pub suggested_port: Option<u16>,
    pub restarted: bool,
}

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
                port: crate::local_bridge::DEFAULT_BRIDGE_PORT,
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
            port: 18321,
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
            port: crate::local_bridge::DEFAULT_BRIDGE_PORT,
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
            port: 18321,
            binary_path: None,
            error: Some("Local bridge is only supported on Windows".to_string()),
            warning: None,
        }
    }
}

#[tauri::command]
#[specta::specta]
pub async fn check_local_bridge_port(port: u16) -> Result<BridgePortCheckResult, String> {
    #[cfg(all(windows, not(feature = "e2e")))]
    {
        tokio::task::spawn_blocking(move || crate::local_bridge::probe_bridge_port(port))
            .await
            .map_err(|e| format!("Failed to check bridge port: {e}"))
    }
    #[cfg(not(all(windows, not(feature = "e2e"))))]
    {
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
            crate::local_bridge::set_port_and_restart(resources, local_data, port)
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
            previous_port: 18321,
            error_code: Some("UNSUPPORTED_PLATFORM".to_string()),
            conflict_warning: Some("Local bridge is only supported on Windows".to_string()),
            suggested_port: None,
            restarted: false,
        })
    }
}

#[tauri::command]
#[specta::specta]
pub async fn get_local_bridge_token(app: AppHandle) -> Option<String> {
    #[cfg(all(windows, not(feature = "e2e")))]
    {
        let resources = app.path().resource_dir().ok();
        let local_data = crate::app_paths::local_data_dir(&app).ok();
        tokio::task::spawn_blocking(move || {
            crate::local_bridge::read_configured_token(resources, local_data)
        })
        .await
        .ok()
        .flatten()
    }
    #[cfg(not(all(windows, not(feature = "e2e"))))]
    {
        let _ = app;
        None
    }
}

#[tauri::command]
#[specta::specta]
pub async fn approve_local_full_token(app: AppHandle) -> Result<Option<String>, String> {
    #[cfg(all(windows, not(feature = "e2e")))]
    {
        let resources = app.path().resource_dir().ok();
        let local_data = crate::app_paths::local_data_dir(&app).ok();
        tokio::task::spawn_blocking(move || {
            crate::local_bridge::approve_local_full_token(resources, local_data)
        })
        .await
        .map_err(|e| format!("Failed to run native confirmation: {e}"))?
    }
    #[cfg(not(all(windows, not(feature = "e2e"))))]
    {
        let _ = app;
        Err("Native approval for local_full token is only supported on Windows".to_string())
    }
}
