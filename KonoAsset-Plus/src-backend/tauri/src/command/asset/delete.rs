use std::sync::Arc;

use model::preference::PreferenceStore;
use storage::{asset_storage::AssetStorage, delete::delete_asset};
use tauri::{State, async_runtime::Mutex};
use uuid::Uuid;

#[tauri::command]
#[specta::specta]
pub async fn request_asset_deletion(
    app: tauri::AppHandle,
    basic_store: State<'_, Arc<Mutex<AssetStorage>>>,
    preference: State<'_, Arc<Mutex<PreferenceStore>>>,
    id: Uuid,
) -> Result<(), String> {
    log::info!("Deleting asset with id: {:?}", id);

    let use_trash_bin = {
        let preference = preference.lock().await;
        preference.use_trash_bin
    };

    let (result, warnings) = {
        let basic_store = basic_store.lock().await;
        let result = delete_asset(&basic_store, id, use_trash_bin).await;
        (result, basic_store.take_cleanup_warnings().await)
    };
    super::show_cleanup_warnings(&app, warnings);

    if result.is_ok() {
        log::info!("Successfully deleted asset: {:?}", id);
    } else {
        log::error!("Failed to delete asset: {:?}", result);
    }

    result.map_err(|error| super::warning_text(&super::warning_locale(&app), &error))
}
