//! Windows・E2E・他 OS 共通の Tauri / specta 応答型。
use serde::Serialize;

#[path = "../../../../shared/bridge_security/ports.rs"]
pub(crate) mod ports;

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

#[cfg_attr(not(all(windows, not(feature = "e2e"))), allow(dead_code))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum BridgePortState {
    Free,
    OccupiedByBridge,
    OccupiedByOther,
    InvalidRange,
    ReservedTestPort,
}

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
