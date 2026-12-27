use std::{collections::HashMap, path::PathBuf, sync::Arc};

use booth::PximgResolver;
use model::preference::PreferenceStore;
use storage::{
    asset_storage::{AssetStorage, MigrateResult},
    find::{FileInfo, find_unitypackage},
};
use task::TaskContainer;
use tauri::{AppHandle, State, async_runtime::Mutex};
use tauri_specta::Event;
use uuid::Uuid;

use crate::definitions::entities::ProgressEvent;

#[tauri::command]
#[specta::specta]
pub async fn get_directory_path(
    basic_store: State<'_, Arc<Mutex<AssetStorage>>>,
    id: Uuid,
) -> Result<String, String> {
    let mut app_dir = basic_store.lock().await.data_dir();
    app_dir.push("data");
    app_dir.push(id.to_string());

    match app_dir.to_str() {
        Some(ans) => Ok(ans.to_string()),
        None => {
            let err = format!("Failed to convert path to string (id = {:?})", id);
            log::error!("{}", err);
            Err(err)
        }
    }
}

#[tauri::command]
#[specta::specta]
pub async fn list_unitypackage_files(
    basic_store: State<'_, Arc<Mutex<AssetStorage>>>,
    id: Uuid,
) -> Result<HashMap<String, Vec<FileInfo>>, String> {
    let mut dir = basic_store.lock().await.data_dir();
    dir.push("data");
    dir.push(id.to_string());

    if !dir.exists() {
        let err = format!("Directory does not exist: {}", dir.display());
        log::error!("{}", err);
        return Err(err);
    }

    find_unitypackage(&dir)
}

#[tauri::command]
#[specta::specta]
pub async fn migrate_data_dir(
    preference: State<'_, Arc<Mutex<PreferenceStore>>>,
    basic_store: State<'_, Arc<Mutex<AssetStorage>>>,
    task_container: State<'_, Arc<Mutex<TaskContainer>>>,
    pximg_resolver: State<'_, Arc<Mutex<PximgResolver>>>,
    handle: State<'_, AppHandle>,
    new_path: PathBuf,
    migrate_data: bool,
) -> Result<Uuid, String> {
    log::info!(
        "Data directory migration triggered (dest: {})",
        new_path.display()
    );

    if !new_path.is_dir() {
        let err = format!("New path is not a directory: {}", new_path.display());
        log::error!("{}", err);
        return Err(err);
    }

    if migrate_data && new_path.exists() {
        let read_dir = new_path
            .read_dir()
            .map_err(|e| format!("Failed to read directory: {}", e))?;
        let entry_count = read_dir.count();

        if entry_count > 0 {
            let err = format!(
                "Directory is not empty (entry count: {}): {}",
                entry_count,
                new_path.display()
            );
            log::error!("{}", err);
            return Err(err);
        }
    }

    let cloned_basic_store = (*basic_store).clone();
    let cloned_preference = (*preference).clone();
    let cloned_pximg_resolver = (*pximg_resolver).clone();
    let cloned_app_handle = (*handle).clone();

    task_container.lock().await.run(async move {
        #[cfg(not(feature = "e2e"))]
        let (new_path, shared) =
            crate::library::prepare_target(&cloned_app_handle, new_path, migrate_data)?;

        // H-06: data_dir 読み取り時のみ短時間ロックして解放し、重い I/O はロック外で実行する。
        let current_data_dir = {
            let basic_store = cloned_basic_store.lock().await;
            if migrate_data {
                basic_store.check_identity()?;
            }
            basic_store.data_dir().to_path_buf()
        };

        if migrate_data {
            let abs_new = std::fs::canonicalize(&new_path)
                .or_else(|_| std::path::absolute(&new_path))
                .unwrap_or_else(|_| new_path.clone());
            let abs_cur = std::fs::canonicalize(&current_data_dir)
                .or_else(|_| std::path::absolute(&current_data_dir))
                .unwrap_or_else(|_| current_data_dir.clone());
            if file::path_starts_with_normalized(&abs_new, &abs_cur) {
                let err = format!(
                    "Cannot migrate data directory into itself or a subdirectory: {}",
                    new_path.display()
                );
                log::error!("{}", err);
                return Err(err);
            }
        }

        let mut staged = if migrate_data {
            AssetStorage::create(&current_data_dir)?
        } else {
            let mut candidate = AssetStorage::create(&new_path)?;
            candidate.load_all_assets_from_files().await?;
            candidate
        };
        if migrate_data {
            log::info!("Migrating data to new path: {}", new_path.display());

            let progress_callback = |percentage: f32, filename: String| {
                if let Err(e) = ProgressEvent::new(percentage, filename).emit(&cloned_app_handle) {
                    log::error!("Failed to emit progress event: {:?}", e);
                }
            };

            let result = staged
                .copy_library(&new_path, progress_callback)
                .await
                .map_err(|e| {
                    let msg = format!("Failed to migrate data: {:?}", e);
                    log::error!("{}", msg);
                    msg
                })?;

            if result == MigrateResult::Migrated {
                log::info!("Data migration completed");
            } else if result == MigrateResult::MigratedButFailedToDeleteOldDir {
                log::warn!("Data migration completed, but failed to delete old directory");
            }
        }

        // コミット時の差し替えのみ統一されたロック順序 (basic_store -> preference) で短時間ロックする。
        {
            let mut basic_store = cloned_basic_store.lock().await;
            let mut preference = cloned_preference.lock().await;
            let mut new_preference = preference.clone();
            new_preference.set_data_dir(new_path.clone());

            #[cfg(not(feature = "e2e"))]
            {
                staged.check_identity()?;
                crate::library::commit_target(
                    &new_preference,
                    shared,
                    migrate_data,
                    Some(&mut staged),
                )?;
            }
            #[cfg(feature = "e2e")]
            loader::wrapper::save_preference_store(&new_preference).map_err(|e| e.to_string())?;
            preference.overwrite(&new_preference);
            #[cfg(not(feature = "e2e"))]
            staged.set_shared(shared);
            *basic_store = staged;
        }

        cloned_pximg_resolver
            .lock()
            .await
            .change_images_dir(new_path.join("images"));

        log::info!(
            "Successfully changed data directory to: {}",
            new_path.display()
        );

        Ok(())
    })
}

#[tauri::command]
#[specta::specta]
pub async fn extract_non_existent_paths(paths: Vec<PathBuf>) -> Result<Vec<PathBuf>, String> {
    let mut non_existent_paths = Vec::new();

    for path in paths {
        if !path.exists() {
            non_existent_paths.push(path);
        }
    }

    Ok(non_existent_paths)
}
