use std::sync::Arc;

use file::modify_guard::{self, DeletionGuard};
use model::preference::PreferenceStore;
use serde::Deserialize;
use tauri::{AppHandle, Manager, State, async_runtime::Mutex};

#[tauri::command]
#[specta::specta]
pub async fn reset_application(
    handle: State<'_, AppHandle>,
    request: ResetApplicationRequest,
) -> Result<(), String> {
    log::info!("Resetting application...");

    let storage = handle
        .try_state::<Arc<Mutex<storage::asset_storage::AssetStorage>>>()
        .ok_or("保存先を確認できません")?;
    let store = storage.lock().await;
    let preferences = handle
        .try_state::<Arc<Mutex<PreferenceStore>>>()
        .ok_or("設定を確認できません")?;
    let user_data_dir = preferences.lock().await.get_data_dir().clone();
    if store.data_dir() != user_data_dir {
        return Err("保存先が変更されました".into());
    }
    store.check_write_access()?;
    if request.reset_preferences {
        let app_local_data_dir = crate::app_paths::local_data_dir(&handle).map_err(|e| {
            let err = format!("Unable to get app dir: {}", e);
            log::error!("{}", err);
            err
        })?;
        for filename in ["preference.json", "library-selection.json", "private-library.txt"] {
            let file_path = app_local_data_dir.join(filename);
            if file_path.exists() {
                let result = modify_guard::delete_recursive_completely(
                    &file_path,
                    &DeletionGuard::new(&app_local_data_dir),
                )
                .await;

                if let Err(e) = result {
                    log::error!("Failed to delete {}: {}", filename, e);
                    return Err(e.to_string());
                }
            }
        }

        log::info!("Successfully reset preferences");
    }

    // PreferenceStore がロードできていない場合があるため、try_state で取得する
    {
        if request.delete_metadata {
            let metadata_dir = user_data_dir.join("metadata");

            if metadata_dir.exists() {
                store.check_write_access()?;
                let result = modify_guard::delete_recursive_completely(
                    &metadata_dir,
                    &DeletionGuard::new(&user_data_dir),
                )
                .await;

                if let Err(e) = result {
                    log::error!("Failed to delete metadata directory: {}", e);
                    return Err(e.to_string());
                }
            }

            log::info!("Successfully deleted metadata directory");
        }

        if request.delete_asset_data {
            let asset_data_dir = user_data_dir.join("data");

            if asset_data_dir.exists() {
                store.check_write_access()?;
                let result = modify_guard::delete_recursive_completely(
                    &asset_data_dir,
                    &DeletionGuard::new(&user_data_dir),
                )
                .await;

                if let Err(e) = result {
                    log::error!("Failed to delete asset data directory: {}", e);
                    return Err(e.to_string());
                }
            }

            log::info!("Successfully deleted asset data directory");
        }
    }

    log::info!("Successfully reset application. Restarting...");
    handle.restart();

    // `AppHandle::restart` returns `!`. rust-analyzer can miss that and type this body as `()`.
    #[allow(unreachable_code)]
    Ok(())
}

#[derive(Deserialize, Clone, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ResetApplicationRequest {
    reset_preferences: bool,
    delete_metadata: bool,
    delete_asset_data: bool,
}
