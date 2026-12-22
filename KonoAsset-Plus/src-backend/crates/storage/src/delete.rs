use std::{
    hash::Hash,
    path::{Path, PathBuf},
};

use file::modify_guard::{self, DeletionGuard};
use loader::HashSetVersionedLoader;
use model::AssetTrait;
use serde::{Serialize, de::DeserializeOwned};
use uuid::Uuid;

use super::{asset_storage::AssetStorage, json_asset_container::JsonAssetContainer};

pub async fn delete_asset(
    storage: &AssetStorage,
    id: Uuid,
    use_trash_bin: bool,
) -> Result<(), String> {
    let app_dir = storage.data_dir();

    let deleted = delete_asset_from_store(&app_dir, storage.get_avatar_store(), id, use_trash_bin)
        .await?
        || delete_asset_from_store(
            &app_dir,
            storage.get_avatar_wearable_store(),
            id,
            use_trash_bin,
        )
        .await?
        || delete_asset_from_store(
            &app_dir,
            storage.get_world_object_store(),
            id,
            use_trash_bin,
        )
        .await?
        || delete_asset_from_store(&app_dir, storage.get_other_asset_store(), id, use_trash_bin)
            .await?;

    if !deleted {
        return Err("Asset not found".into());
    }

    // すべてのアセットの依存アセットからアイテムを削除
    if let Err(error) = storage.remove_all_dependencies(id).await {
        storage
            .get_avatar_store()
            .warnings
            .lock()
            .await
            .push(format!("依存関係を整理できませんでした。{id} {error}"));
    }

    Ok(())
}

fn ensure_removable(path: &Path, files: &mut Vec<(PathBuf, u64)>) -> Result<(), String> {
    let meta = std::fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if meta.is_symlink() {
        return Err(format!("リンクを含むため中止しました {}", path.display()));
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
        if meta.file_attributes() & 0x400 != 0 {
            return Err("リンクを含むため中止しました".into());
        }
        if meta.is_file() {
            // DELETE access tests sharing violations without marking the file for deletion.
            std::fs::OpenOptions::new()
                .access_mode(0x10000)
                .open(path)
                .map_err(|e| format!("{} を削除できません。{e}", path.display()))?;
        }
    }
    if meta.is_file() {
        files.push((path.to_owned(), meta.len()));
    }
    if meta.is_dir() {
        for item in std::fs::read_dir(path).map_err(|e| e.to_string())? {
            ensure_removable(&item.map_err(|e| e.to_string())?.path(), files)?;
        }
    }
    Ok(())
}

async fn delete_asset_from_store<
    T: AssetTrait + HashSetVersionedLoader<T> + Clone + Serialize + DeserializeOwned + Eq + Hash,
>(
    app_dir: &Path,
    store: &JsonAssetContainer<T>,
    id: Uuid,
    use_trash_bin: bool,
) -> Result<bool, String> {
    delete_with(app_dir, store, id, use_trash_bin, async |stage, trash| {
        if trash {
            modify_guard::trash_recursive(&stage, &DeletionGuard::new(app_dir))
        } else {
            modify_guard::delete_recursive_completely(&stage, &DeletionGuard::new(app_dir))
                .await
                .map_err(|e| e.to_string())
        }
    })
    .await
}

async fn delete_with<
    T: AssetTrait + HashSetVersionedLoader<T> + Clone + Serialize + DeserializeOwned + Eq + Hash,
>(
    app_dir: &Path,
    store: &JsonAssetContainer<T>,
    id: Uuid,
    use_trash_bin: bool,
    remove: impl AsyncFnOnce(PathBuf, bool) -> Result<(), String>,
) -> Result<bool, String> {
    let asset = store.get_asset(id).await;
    if asset.is_none() {
        return Ok(false);
    }
    let asset = asset.unwrap();

    let image = asset
        .get_description()
        .image_filename
        .as_deref()
        .and_then(|n| store.image_snapshot(n));
    store.check_current().await?;
    let path = app_dir.join("data").join(id.to_string());
    let stage = path.with_file_name(format!(".removing-{}", Uuid::new_v4()));
    let mut files = Vec::new();
    let has_files = path.try_exists().map_err(|e| e.to_string())?;
    if has_files {
        ensure_removable(&path, &mut files)?;
        store.check_access()?;
        std::fs::rename(&path, &stage).map_err(|e| format!("ファイルを移動できません。{e}"))?;
    }
    let result = store.delete_asset_and_save(id).await;
    if !matches!(result, Ok(true)) {
        if has_files {
            store.check_access()?;
            std::fs::rename(&stage, &path)
                .map_err(|e| format!("{} の復元に失敗しました。{e}", stage.display()))?;
        }
        return result;
    }

    if has_files {
        let removal = match store.check_current().await {
            Err(e) => Err(e),
            Ok(()) => remove(stage.clone(), use_trash_bin).await,
        };
        if let Err(error) = removal {
            store
                .check_access()
                .map_err(|e| format!("{error} / {e} / {}", stage.display()))?;
            if !stage.is_dir() {
                return Err(format!(
                    "{error} / 残存を確認できません。退避先 {}、削除前 {} 件",
                    stage.display(),
                    files.len()
                ));
            }
            std::fs::rename(&stage, &path)
                .map_err(|e| format!("{error} / {} を復元できません。{e}", stage.display()))?;
            let mut missing = Vec::new();
            let mut remaining = Vec::new();
            for (file, size) in files {
                let name = file
                    .strip_prefix(&path)
                    .unwrap_or(&file)
                    .display()
                    .to_string();
                if file
                    .symlink_metadata()
                    .is_ok_and(|m| m.is_file() && m.len() == size)
                {
                    remaining.push(name);
                } else {
                    missing.push(name);
                }
            }
            let status = format!(
                "欠損・確認不能 {} 件 {:?}\n残存 {} 件 {:?}\n{}",
                missing.len(),
                &missing[..missing.len().min(8)],
                remaining.len(),
                &remaining[..remaining.len().min(8)],
                path.display()
            );
            store
                .add_asset_and_save(asset)
                .await
                .map_err(|e| format!("{error}\n{status}\nメタデータの復旧を保留しました。{e}"))?;
            if !missing.is_empty() {
                return Err(format!("削除途中で失敗しました。\n{status} / {error}"));
            }
            return Err(format!(
                "削除できませんでした。使用中のファイルを閉じて再試行してください。{error}"
            ));
        }
    }
    store.cleanup_image(image, use_trash_bin).await;
    Ok(true)
}

pub async fn delete_asset_image(
    app_dir: &Path,
    filename: &str,
    use_trash_bin: bool,
) -> Result<bool, String> {
    let images_dir_path = app_dir.join("images");
    let image_path = images_dir_path.join(filename);

    log::info!("Image file path: {}", image_path.display());

    if !image_path.exists() {
        return Ok(true);
    }

    let image_delete_result = if use_trash_bin {
        modify_guard::trash_recursive(&image_path, &DeletionGuard::new(&images_dir_path))
    } else {
        modify_guard::delete_recursive_completely(
            &image_path,
            &DeletionGuard::new(&images_dir_path),
        )
        .await
        .map_err(|e| e.to_string())
    };

    if let Err(e) = image_delete_result {
        return Err(format!("Failed to delete image file: {:?}", e));
    }

    Ok(true)
}

#[cfg(test)]
async fn delete_temporary_images(app_dir: &Path) -> Result<(), String> {
    clean_temporary_images(app_dir, || Ok(())).await
}

pub async fn clean_temporary_images(
    app_dir: &Path,
    check: impl Fn() -> Result<(), String>,
) -> Result<(), String> {
    let images_dir_path = app_dir.join("images");

    if !images_dir_path.exists() {
        return Ok(());
    }

    let entries = std::fs::read_dir(&images_dir_path)
        .map_err(|e| format!("Failed to read images directory: {:?}", e))?;

    for entry in entries {
        let entry = entry.map_err(|e| format!("Failed to read entry: {:?}", e))?;
        let path = entry.path();

        let file_name = path.file_name();

        if file_name.is_none() {
            continue;
        }
        let file_name = file_name.unwrap().to_str();

        if file_name.is_none() {
            continue;
        }
        let file_name = file_name.unwrap();

        if !file_name.starts_with("temp_") || !path.is_file() {
            continue;
        }

        check()?;
        modify_guard::delete_recursive_completely(&path, &DeletionGuard::new(&images_dir_path))
            .await
            .map_err(|e| format!("Failed to delete temp image: {:?}", e))?;
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use model::{AssetDescription, Avatar};

    use super::*;
    use std::{fs::File, io::Write};

    // Helper function to set up test directory
    async fn setup_test_dir(dir_path: &str) -> PathBuf {
        let path = PathBuf::from(dir_path);

        if std::fs::exists(&path).unwrap() {
            std::fs::remove_dir_all(&path).unwrap();
        }

        std::fs::create_dir_all(&path).unwrap();
        std::fs::create_dir_all(path.join("data")).unwrap();
        std::fs::create_dir_all(path.join("metadata")).unwrap();
        std::fs::create_dir_all(path.join("images")).unwrap();

        path
    }

    // Helper function to create a test image
    fn create_test_image(app_dir: &Path, filename: &str) -> String {
        let images_dir = app_dir.join("images");
        let image_path = images_dir.join(filename);

        let mut file = File::create(&image_path).unwrap();
        file.write_all(b"test image content").unwrap();

        filename.to_string()
    }

    // Helper function to create a test asset directory
    fn create_test_asset_dir(app_dir: &Path, id: &Uuid) {
        let asset_dir = app_dir.join("data").join(id.to_string());
        std::fs::create_dir_all(&asset_dir).unwrap();

        let test_file_path = asset_dir.join("test_file.txt");
        let mut file = File::create(test_file_path).unwrap();
        file.write_all(b"test asset content").unwrap();
    }

    #[tokio::test]
    async fn test_delete_asset_image() {
        let app_dir = setup_test_dir("test/temp/delete_asset_image").await;

        // Create a test image
        let filename = "test_image.jpg";
        create_test_image(&app_dir, filename);

        // Verify the image exists
        let image_path = app_dir.join("images").join(filename);
        assert!(image_path.exists());

        // Delete the image
        let result = delete_asset_image(&app_dir, filename, false).await;

        // Verify the result and that the image was deleted
        assert!(result.is_ok());
        assert!(result.unwrap());
        assert!(!image_path.exists());

        // Test deleting a non-existent image
        let result = delete_asset_image(&app_dir, "non_existent.jpg", false).await;
        assert!(result.is_ok());
        assert!(result.unwrap());

        std::fs::remove_dir_all(app_dir).unwrap();
    }

    #[tokio::test]
    async fn test_delete_temporary_images() {
        let app_dir = setup_test_dir("test/temp/delete_temporary_images").await;

        // Create some temporary images
        create_test_image(&app_dir, "temp_1.jpg");
        create_test_image(&app_dir, "temp_2.jpg");

        // Create some non-temporary images
        create_test_image(&app_dir, "normal_1.jpg");
        create_test_image(&app_dir, "normal_2.jpg");

        // Verify all images exist
        assert!(app_dir.join("images").join("temp_1.jpg").exists());
        assert!(app_dir.join("images").join("temp_2.jpg").exists());
        assert!(app_dir.join("images").join("normal_1.jpg").exists());
        assert!(app_dir.join("images").join("normal_2.jpg").exists());

        // Delete temporary images
        let result = delete_temporary_images(&app_dir).await;

        // Verify the result and that only temporary images were deleted
        assert!(result.is_ok());
        assert!(!app_dir.join("images").join("temp_1.jpg").exists());
        assert!(!app_dir.join("images").join("temp_2.jpg").exists());
        assert!(app_dir.join("images").join("normal_1.jpg").exists());
        assert!(app_dir.join("images").join("normal_2.jpg").exists());

        std::fs::remove_dir_all(app_dir).unwrap();
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn cleanup_warnings_preserve_successful_changes() {
        use std::os::windows::fs::OpenOptionsExt;
        let app_dir = std::env::temp_dir().join(Uuid::new_v4().to_string());
        let storage = AssetStorage::create(&app_dir).unwrap();
        let store = storage.get_avatar_store();
        let asset_id = Uuid::new_v4();
        let image_filename = String::from("image.jpg");
        create_test_asset_dir(&app_dir, &asset_id);
        let avatar = Avatar {
            id: asset_id,
            description: AssetDescription {
                name: "Test Avatar".into(),
                creator: "Test Creator".into(),
                image_filename: Some(image_filename),
                tags: vec!["test".into()],
                memo: Some("Test memo".into()),
                booth_item_id: None,
                dependencies: vec![],
                created_at: 1234567890000,
                published_at: None,
            },
        };

        let image = app_dir.join("images/image.jpg");
        std::fs::create_dir_all(app_dir.join("images")).unwrap();
        std::fs::write(&image, b"busy").unwrap();
        let busy = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(&image)
            .unwrap();
        store.add_asset_and_save(avatar.clone()).await.unwrap();
        let mut updated = avatar;
        updated.description.image_filename = None;
        store
            .update_asset_and_save(updated.clone(), false)
            .await
            .unwrap();
        store.load().await.unwrap();
        assert_eq!(store.get_asset(asset_id).await, Some(updated.clone()));
        assert!(image.exists());
        assert!(
            storage
                .take_cleanup_warnings()
                .await
                .join("")
                .contains("画像")
        );
        drop(busy);
        let mut dependent = model::OtherAsset {
            id: Uuid::new_v4(),
            description: updated.description,
            category: "test".into(),
        };
        dependent.description.dependencies.push(asset_id);
        storage
            .get_other_asset_store()
            .add_asset_and_save(dependent)
            .await
            .unwrap();
        let external = app_dir.join("metadata/otherAssets.json");
        std::fs::write(&external, b"external").unwrap();
        delete_asset(&storage, asset_id, false).await.unwrap();
        assert!(store.get_asset(asset_id).await.is_none());
        assert!(
            storage
                .take_cleanup_warnings()
                .await
                .join("")
                .contains("依存関係")
        );
        assert_eq!(std::fs::read(external).unwrap(), b"external");
        std::fs::remove_dir_all(app_dir).unwrap();
    }

    #[tokio::test]
    async fn partial_permanent_deletion() {
        simulate_failure(false).await;
    }

    #[tokio::test]
    async fn trash_failure_preserves_original() {
        simulate_failure(true).await;
    }

    async fn simulate_failure(trash: bool) {
        let app_dir = std::env::temp_dir().join(Uuid::new_v4().to_string());
        let storage = AssetStorage::create(&app_dir).unwrap();
        let store = storage.get_avatar_store();
        let asset_id = Uuid::new_v4();
        let image_filename = String::from("image.jpg");
        create_test_asset_dir(&app_dir, &asset_id);
        let avatar = Avatar {
            id: asset_id,
            description: AssetDescription {
                name: "Test Avatar".into(),
                creator: "Test Creator".into(),
                image_filename: Some(image_filename),
                tags: vec!["test".into()],
                memo: Some("Test memo".into()),
                booth_item_id: None,
                dependencies: vec![],
                created_at: 1234567890000,
                published_at: None,
            },
        };

        store.add_asset_and_save(avatar.clone()).await.unwrap();
        let path = app_dir
            .join("data")
            .join(asset_id.to_string())
            .join("test_file.txt");
        let other = path.with_file_name("remaining.txt");
        std::fs::write(&other, "safe").unwrap();
        let error = delete_with(&app_dir, store, asset_id, trash, async |stage, mode| {
            assert_eq!(mode, trash);
            if !mode {
                std::fs::remove_file(stage.join("test_file.txt")).unwrap();
            }
            Err("simulated failure".into())
        })
        .await
        .unwrap_err();
        assert!(error.contains("simulated failure"));
        assert_eq!(path.exists(), trash);
        assert_eq!(std::fs::read_to_string(other).unwrap(), "safe");
        if !trash {
            assert!(
                error.contains("欠損")
                    && error.contains("test_file.txt")
                    && error.contains("remaining.txt")
            );
        }
        store.load().await.unwrap();
        assert_eq!(store.get_asset(asset_id).await, Some(avatar));
        std::fs::remove_dir_all(app_dir).unwrap();
    }

    #[tokio::test]
    async fn live_library_swap() {
        for private in [false, true] {
            let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
            let path = root.join("library");
            std::fs::create_dir_all(&path).unwrap();
            let marker = path.join(".konoasset-plus.uuid");
            let id = Uuid::new_v4().to_string();
            if private {
                std::fs::write(&marker, &id).unwrap();
            }
            let storage = AssetStorage::create(&path).unwrap();
            storage.check_identity().unwrap();
            if private {
                std::fs::write(&marker, Uuid::new_v4().to_string()).unwrap();
                assert!(storage.check_write_access().is_err());
                std::fs::write(&marker, &id).unwrap();
            }
            std::fs::rename(&path, root.join("old")).unwrap();
            std::fs::create_dir_all(path.join("metadata")).unwrap();
            if private {
                std::fs::write(&marker, &id).unwrap();
            }
            assert!(storage.check_write_access().is_err());
            assert!(storage.get_avatar_store().check_current().await.is_err());
            assert_eq!(marker.exists(), private);
            std::fs::remove_dir_all(root).unwrap();
        }
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn locked_file_keeps_record_and_allows_retry() {
        use std::os::windows::fs::OpenOptionsExt;
        let app_dir = std::env::temp_dir().join(Uuid::new_v4().to_string());
        let storage = AssetStorage::create(&app_dir).unwrap();
        let store = storage.get_avatar_store();
        let asset_id = Uuid::new_v4();
        let image_filename = String::from("image.jpg");
        create_test_asset_dir(&app_dir, &asset_id);
        let avatar = Avatar {
            id: asset_id,
            description: AssetDescription {
                name: "Test Avatar".into(),
                creator: "Test Creator".into(),
                image_filename: Some(image_filename),
                tags: vec!["test".into()],
                memo: Some("Test memo".into()),
                booth_item_id: None,
                dependencies: vec![],
                created_at: 1234567890000,
                published_at: None,
            },
        };

        store.add_asset_and_save(avatar.clone()).await.unwrap();
        let path = app_dir
            .join("data")
            .join(asset_id.to_string())
            .join("test_file.txt");
        let busy = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(&path)
            .unwrap();
        assert!(delete_asset(&storage, asset_id, false).await.is_err());
        assert!(path.exists());
        store.load().await.unwrap();
        assert_eq!(store.get_asset(asset_id).await, Some(avatar));
        drop(busy);
        delete_asset(&storage, asset_id, false).await.unwrap();
        assert!(!path.exists());
        assert!(store.get_asset(asset_id).await.is_none());
        std::fs::remove_dir_all(app_dir).unwrap();
    }

    #[tokio::test]
    async fn test_delete_asset_from_store() {
        let app_dir = setup_test_dir("test/temp/delete_asset_from_store").await;

        // Create a test storage
        let storage = AssetStorage::create(&app_dir).unwrap();
        let store = storage.get_avatar_store();

        // Create a test asset with an image
        let asset_id = Uuid::new_v4();
        let image_filename = create_test_image(&app_dir, "test_avatar_image.jpg");
        create_test_asset_dir(&app_dir, &asset_id);

        let avatar = Avatar {
            id: asset_id,
            description: AssetDescription {
                name: "Test Avatar".into(),
                creator: "Test Creator".into(),
                image_filename: Some(image_filename),
                tags: vec!["test".into()],
                memo: Some("Test memo".into()),
                booth_item_id: None,
                dependencies: vec![],
                created_at: 1234567890000,
                published_at: None,
            },
        };

        // Add the asset to the store
        store.add_asset_and_save(avatar).await.unwrap();

        // Verify the asset exists
        assert!(store.get_asset(asset_id).await.is_some());
        assert!(app_dir.join("data").join(asset_id.to_string()).exists());
        assert!(
            app_dir
                .join("images")
                .join("test_avatar_image.jpg")
                .exists()
        );

        // Delete the asset
        let result = delete_asset_from_store(&app_dir, store, asset_id, false).await;

        // Verify the result and that the asset was deleted
        assert!(result.is_ok());
        assert!(result.unwrap());
        assert!(store.get_asset(asset_id).await.is_none());
        assert!(!app_dir.join("data").join(asset_id.to_string()).exists());
        assert!(
            !app_dir
                .join("images")
                .join("test_avatar_image.jpg")
                .exists()
        );

        // Test deleting a non-existent asset
        let non_existent_id = Uuid::new_v4();
        let result = delete_asset_from_store(&app_dir, store, non_existent_id, false).await;
        assert_eq!(result, Ok(false));

        std::fs::remove_dir_all(app_dir).unwrap();
    }
}
