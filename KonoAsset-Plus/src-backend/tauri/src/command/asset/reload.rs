use std::sync::Arc;

use serde::Serialize;
use specta::Type;
use storage::asset_storage::AssetStorage;
use tauri::{State, async_runtime::Mutex};

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExternalMetadataChanges {
    pub has_changes: bool,
    pub added_count: u32,
    pub updated_count: u32,
    pub removed_count: u32,
    pub total_changed_count: u32,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ReloadMetadataResult {
    pub total_assets: u32,
    pub added_count: u32,
    pub updated_count: u32,
    pub removed_count: u32,
}

#[tauri::command]
#[specta::specta]
pub async fn check_external_metadata_changes(
    basic_store: State<'_, Arc<Mutex<AssetStorage>>>,
) -> Result<ExternalMetadataChanges, String> {
    let store = basic_store.lock().await;
    let diff = store.check_external_metadata_changes().await?;
    Ok(ExternalMetadataChanges {
        has_changes: diff.has_changes,
        added_count: diff.added,
        updated_count: diff.updated,
        removed_count: diff.removed,
        total_changed_count: diff.total_changed(),
    })
}

#[tauri::command]
#[specta::specta]
pub async fn reload_metadata_from_disk(
    basic_store: State<'_, Arc<Mutex<AssetStorage>>>,
) -> Result<ReloadMetadataResult, String> {
    let store = basic_store.lock().await;
    let summary = store.reload_all_assets_from_files().await?;
    Ok(ReloadMetadataResult {
        total_assets: summary.total_assets,
        added_count: summary.added_count,
        updated_count: summary.updated_count,
        removed_count: summary.removed_count,
    })
}
