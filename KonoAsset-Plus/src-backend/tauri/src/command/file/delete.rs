use std::{
    path::{Component, Path, PathBuf},
    sync::Arc,
};

use file::modify_guard::{self, DeletionGuard};
use model::preference::PreferenceStore;
use storage::asset_storage::AssetStorage;
use tauri::State;
use tokio::sync::Mutex;
use uuid::Uuid;

fn resolve_asset_entry_path(asset_data_dir: &Path, entry_name: &str) -> Result<PathBuf, String> {
    if entry_name.is_empty() || entry_name.contains(['/', '\\', ':', '\0']) {
        return Err(format!("Invalid entry name: {entry_name}"));
    }
    let mut comps = Path::new(entry_name).components();
    match (comps.next(), comps.next()) {
        (Some(Component::Normal(_)), None) => Ok(asset_data_dir.join(entry_name)),
        _ => Err(format!("Invalid entry name: {entry_name}")),
    }
}

#[tauri::command]
#[specta::specta]
pub async fn delete_entry_from_asset_data_dir(
    basic_store: State<'_, Arc<Mutex<AssetStorage>>>,
    preference: State<'_, Arc<Mutex<PreferenceStore>>>,
    asset_id: Uuid,
    entry_name: String,
) -> Result<(), String> {
    let store = basic_store.lock().await;
    let (asset_data_dir, path) = {
        store.check_write_access()?;
        let asset_data_dir = store.data_dir().join("data").join(asset_id.to_string());
        let path = resolve_asset_entry_path(&asset_data_dir, &entry_name)?;
        (asset_data_dir, path)
    };

    if !path.exists() {
        let err = format!("File or directory does not exist: {:?}", path);
        log::error!("{}", err);
        return Err(err);
    }

    let use_trash_bin = {
        let preference = preference.lock().await;
        preference.use_trash_bin
    };

    let meta = std::fs::symlink_metadata(&path).map_err(|e| {
        let err = format!("Failed to inspect entry metadata: {:?}", e);
        log::error!("{}", err);
        err
    })?;
    if file::is_disallowed_reparse_point(&path, &meta) {
        let err = format!("Refusing to delete symlink or reparse point: {:?}", path);
        log::error!("{}", err);
        return Err(err);
    }

    if !meta.is_file() && !meta.is_dir() {
        let err = format!("Path is not a file or directory: {:?}", path);
        log::error!("{}", err);
        return Err(err);
    }

    store.check_identity()?;
    let guard = DeletionGuard::new(&asset_data_dir);
    if use_trash_bin {
        modify_guard::trash_recursive(&path, &guard).map_err(|e| {
            let err = format!("Failed to delete entry: {:?}", e);
            log::error!("{}", err);
            err
        })?;
    } else {
        modify_guard::delete_recursive_completely(&path, &guard)
            .await
            .map_err(|e| {
                let err = format!("Failed to delete entry: {:?}", e);
                log::error!("{}", err);
                err
            })?;
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolve_asset_entry_path_rejects_traversal_and_absolute_paths() {
        let base = PathBuf::from(r"C:\KonoAsset\data\00000000-0000-0000-0000-000000000001");
        assert!(resolve_asset_entry_path(&base, "valid.unitypackage").is_ok());
        assert!(resolve_asset_entry_path(&base, "subfolder").is_ok());
        assert!(resolve_asset_entry_path(&base, "").is_err());
        assert!(resolve_asset_entry_path(&base, ".").is_err());
        assert!(resolve_asset_entry_path(&base, "..").is_err());
        assert!(resolve_asset_entry_path(&base, "../../metadata").is_err());
        assert!(resolve_asset_entry_path(&base, r"..\other").is_err());
        assert!(resolve_asset_entry_path(&base, r"C:\Windows").is_err());
        assert!(resolve_asset_entry_path(&base, "sub/file.txt").is_err());
        assert!(resolve_asset_entry_path(&base, "file.txt:ads").is_err());
    }
}
