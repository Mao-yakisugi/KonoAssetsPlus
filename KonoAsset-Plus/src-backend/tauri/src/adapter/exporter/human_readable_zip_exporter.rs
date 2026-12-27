use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use async_zip::base::write::ZipFileWriter;
use async_zip::{Compression, ZipEntryBuilder};
use file::DeleteOnDrop;
use model::AssetTrait;
use storage::asset_storage::AssetStorage;
use tauri::AppHandle;
use tauri_specta::Event;
use tokio::fs::File;
use tokio::sync::Mutex;

use crate::definitions::entities::ProgressEvent;

use super::definitions::AssetExportOverview;
use super::util::{
    get_category_based_assets, is_symlink_or_reparse_point, new_zip_dir, resolve_safe_export_entry,
    write_file_to_zip_streaming,
};

pub async fn export_as_human_readable_structured_zip<P>(
    store_provider: Arc<Mutex<AssetStorage>>,
    path: P,
    app: Option<&AppHandle>,
) -> Result<(), String>
where
    P: AsRef<Path>,
{
    let mut cleanup = DeleteOnDrop::new(path.as_ref().to_path_buf());

    let mut file = File::create(path.as_ref())
        .await
        .map_err(|e| e.to_string())?;
    let mut writer = ZipFileWriter::with_tokio(&mut file);

    let root_dir = store_provider.lock().await.data_dir();
    let canonical_library_root = tokio::fs::canonicalize(&root_dir)
        .await
        .map_err(|e| format!("Failed to canonicalize library root ({}): {e}", root_dir.display()))?;
    let category_based_assets = get_category_based_assets(store_provider.clone()).await;

    let avatars = category_based_assets.avatars;
    let avatar_wearables = category_based_assets.avatar_wearables;
    let world_objects = category_based_assets.world_objects;
    let other_assets = category_based_assets.other_assets;

    let total_assets = avatars.len()
        + avatar_wearables.values().flatten().count()
        + world_objects.values().flatten().count()
        + other_assets.values().flatten().count();

    let mut processed_assets: usize = 0;

    new_zip_dir(&mut writer, "Avatars/").await?;
    let mut used_avatar_names = HashSet::new();

    for avatar in avatars {
        let name = avatar.asset.description.name;
        let booth_id = avatar.asset.description.booth_item_id;

        if let Some(app) = app {
            let percentage = ((processed_assets as f32) / (total_assets as f32)) * 100f32;
            if let Err(e) = ProgressEvent::new(percentage, name.clone()).emit(app) {
                log::error!("Failed to emit progress event: {:?}", e);
            }
        }

        let unique_dir = unique_sanitized_dir_name(&name, &mut used_avatar_names);
        let item_path = format!("Avatars/{unique_dir}/");

        new_zip_dir(&mut writer, &item_path).await?;

        if let Some(booth_id) = booth_id {
            writer
                .write_entry_whole(
                    ZipEntryBuilder::new(
                        format!("{}BOOTH.url", item_path).into(),
                        Compression::Stored,
                    ),
                    &create_link_file_data(booth_id),
                )
                .await
                .map_err(|e| e.to_string())?;
        }

        write_asset_data_root(&mut writer, item_path, &avatar.data_dir, &canonical_library_root).await?;

        processed_assets += 1;
    }

    new_zip_dir(&mut writer, "AvatarWearables/").await?;
    for key in avatar_wearables.keys() {
        let category = if !key.is_empty() {
            key
        } else {
            "Uncategorized"
        };

        let Some(items) = avatar_wearables.get(key) else {
            continue;
        };
        write_categorized_assets(
            &mut writer,
            category,
            items,
            "AvatarWearables/",
            &canonical_library_root,
            |name| {
                let Some(app) = app else {
                    return;
                };

                let percentage = ((processed_assets as f32) / (total_assets as f32)) * 100f32;
                if let Err(e) = ProgressEvent::new(percentage, name).emit(app) {
                    log::error!("Failed to emit progress event: {:?}", e);
                }

                processed_assets += 1;
            },
        )
        .await?;
    }

    new_zip_dir(&mut writer, "WorldObjects/").await?;
    for key in world_objects.keys() {
        let category = if !key.is_empty() {
            key
        } else {
            "Uncategorized"
        };

        let Some(items) = world_objects.get(key) else {
            continue;
        };
        write_categorized_assets(
            &mut writer,
            category,
            items,
            "WorldObjects/",
            &canonical_library_root,
            |name| {
                let Some(app) = app else {
                    return;
                };

                let percentage = ((processed_assets as f32) / (total_assets as f32)) * 100f32;
                if let Err(e) = ProgressEvent::new(percentage, name).emit(app) {
                    log::error!("Failed to emit progress event: {:?}", e);
                }

                processed_assets += 1;
            },
        )
        .await?;
    }

    new_zip_dir(&mut writer, "OtherAssets/").await?;
    for key in other_assets.keys() {
        let category = if !key.is_empty() {
            key
        } else {
            "Uncategorized"
        };

        let Some(items) = other_assets.get(key) else {
            continue;
        };
        write_categorized_assets(
            &mut writer,
            category,
            items,
            "OtherAssets/",
            &canonical_library_root,
            |name| {
                let Some(app) = app else {
                    return;
                };

                let percentage = ((processed_assets as f32) / (total_assets as f32)) * 100f32;
                if let Err(e) = ProgressEvent::new(percentage, name).emit(app) {
                    log::error!("Failed to emit progress event: {:?}", e);
                }

                processed_assets += 1;
            },
        )
        .await?;
    }

    writer.close().await.map_err(|e| e.to_string())?;

    cleanup.mark_as_completed();

    Ok(())
}

async fn write_categorized_assets<A>(
    writer: &mut async_zip::tokio::write::ZipFileWriter<&mut File>,
    category: &str,
    assets: &Vec<AssetExportOverview<A>>,
    zip_prefix: &str,
    canonical_library_root: &Path,
    mut callback: impl FnMut(String),
) -> Result<(), String>
where
    A: AssetTrait,
{
    let item_path = format!("{}{}/", zip_prefix, category);

    new_zip_dir(writer, &item_path).await?;
    let mut used_names = HashSet::new();

    for item in assets {
        let name = item.asset.get_description().name.clone();
        let booth_id = item.asset.get_description().booth_item_id;

        callback(name.clone());

        let unique_dir = unique_sanitized_dir_name(&name, &mut used_names);
        let item_path = format!("{item_path}{unique_dir}/");

        new_zip_dir(writer, &item_path).await?;

        if let Some(booth_id) = booth_id {
            writer
                .write_entry_whole(
                    ZipEntryBuilder::new(
                        format!("{}BOOTH.url", item_path).into(),
                        Compression::Stored,
                    ),
                    &create_link_file_data(booth_id),
                )
                .await
                .map_err(|e| e.to_string())?;
        }

        write_asset_data_root(writer, item_path, &item.data_dir, canonical_library_root).await?;
    }

    Ok(())
}

fn unique_sanitized_dir_name(raw_name: &str, used: &mut HashSet<String>) -> String {
    let base = sanitize_filename::sanitize(raw_name);
    let base = if base.is_empty() {
        "Unnamed".to_string()
    } else {
        base
    };
    if used.insert(base.to_lowercase()) {
        return base;
    }
    let mut i = 1usize;
    loop {
        let candidate = format!("{base} ({i})");
        if used.insert(candidate.to_lowercase()) {
            return candidate;
        }
        i += 1;
    }
}

async fn write_asset_data_root(
    writer: &mut async_zip::tokio::write::ZipFileWriter<&mut File>,
    zip_relative_path: String,
    asset_root: &Path,
    canonical_library_root: &Path,
) -> Result<(), String> {
    let root_meta = match tokio::fs::symlink_metadata(asset_root).await {
        Ok(meta) => meta,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            log::warn!(
                "Skipping missing asset data directory during export: {}",
                asset_root.display()
            );
            return Ok(());
        }
        Err(e) => return Err(e.to_string()),
    };
    if is_symlink_or_reparse_point(asset_root, &root_meta) {
        log::warn!(
            "Skipping symlink or reparse point asset directory during export: {}",
            asset_root.display()
        );
        return Ok(());
    }
    let canonical_asset_root = tokio::fs::canonicalize(asset_root)
        .await
        .map_err(|e| e.to_string())?;
    if !canonical_asset_root.starts_with(canonical_library_root) {
        log::warn!(
            "Skipping asset directory outside library root ({}): {} -> {}",
            canonical_library_root.display(),
            asset_root.display(),
            canonical_asset_root.display()
        );
        return Ok(());
    }

    let mut visited_dirs = HashSet::new();
    visited_dirs.insert(canonical_asset_root.clone());
    write_asset_data(
        writer,
        zip_relative_path,
        asset_root,
        &canonical_asset_root,
        &mut visited_dirs,
    )
    .await
}

async fn write_asset_data(
    writer: &mut async_zip::tokio::write::ZipFileWriter<&mut File>,
    zip_relative_path: String,
    path: &Path,
    canonical_root: &Path,
    visited_dirs: &mut HashSet<PathBuf>,
) -> Result<(), String> {
    let mut read_dir = tokio::fs::read_dir(path).await.map_err(|e| e.to_string())?;

    while let Some(entry) = read_dir.next_entry().await.map_err(|e| e.to_string())? {
        let entry_path = entry.path();
        let Some(metadata) = resolve_safe_export_entry(&entry_path, canonical_root, visited_dirs).await?
        else {
            continue;
        };

        if metadata.is_dir() {
            let file_name = entry_path
                .file_name()
                .and_then(|n| n.to_str())
                .ok_or_else(|| format!("Invalid directory name: {}", entry_path.display()))?;
            let new_relative_path = format!("{}{}/", zip_relative_path, file_name);

            new_zip_dir(writer, &new_relative_path).await?;

            // Box::pin is required to make the recursive call work
            Box::pin(write_asset_data(
                writer,
                new_relative_path,
                &entry_path,
                canonical_root,
                visited_dirs,
            ))
            .await?;
        } else if metadata.is_file() {
            let relative_path = entry_path.strip_prefix(path).map_err(|e| e.to_string())?;
            let zip_path = format!("{}{}", zip_relative_path, relative_path.to_string_lossy());

            write_file_to_zip_streaming(writer, &entry_path, zip_path, Compression::Stored).await?;
        }
    }

    Ok(())
}

fn create_link_file_data(booth_id: u64) -> Vec<u8> {
    let base = "[{000214A0-0000-0000-C000-000000000046}]
Prop3=19,11
[InternetShortcut]
IDList=
URL=";

    let mut data = base.as_bytes().to_vec();
    data.extend_from_slice(format!("https://booth.pm/ja/items/{}/\n", booth_id).as_bytes());

    data
}

#[cfg(test)]
mod tests {
    use file::modify_guard::{self, FileTransferGuard};

    use super::*;

    const BOOTH_SHORTCUT_FILENAME: &str = "BOOTH.url";

    #[tokio::test]
    async fn test_human_readable_export_fn() {
        let dest = "test/temp/export/human_readable";
        let zip = format!("{dest}/exported.zip");
        let extracted = format!("{dest}/extracted");
        let provider = format!("{dest}/provider");

        if std::fs::exists(dest).unwrap() {
            std::fs::remove_dir_all(dest).unwrap();
        }
        std::fs::create_dir_all(&extracted).unwrap();

        modify_guard::copy_dir(
            "../test/example_root_dir/sample1",
            provider.clone(),
            false,
            FileTransferGuard::none(),
            |_, _| {},
        )
        .await
        .unwrap();

        let mut provider = AssetStorage::create(&provider).unwrap();
        provider.load_all_assets_from_files().await.unwrap();

        let provider = Arc::new(Mutex::new(provider));

        export_as_human_readable_structured_zip(provider, &zip, None)
            .await
            .unwrap();

        assert!(std::fs::exists(&zip).unwrap());

        zip::extract_zip(&zip, &extracted, |_, _| {}).await.unwrap();

        assert_eq!(std::fs::read_dir(&extracted).unwrap().count(), 4);

        let avatar = format!("{extracted}/Avatars/Test Avatar");
        let avatar_wearable =
            format!("{extracted}/AvatarWearables/TestAvatarWearableCategory/Test Avatar Wearable");
        let world_object =
            format!("{extracted}/WorldObjects/TestWorldObjectCategory/Test World Object");
        let other_asset =
            format!("{extracted}/OtherAssets/TestOtherAssetCategory/Test Other Asset");

        assert!(std::fs::exists(format!("{avatar}/{BOOTH_SHORTCUT_FILENAME}")).unwrap());
        assert!(std::fs::exists(format!("{avatar_wearable}/{BOOTH_SHORTCUT_FILENAME}")).unwrap());
        assert!(std::fs::exists(format!("{world_object}/{BOOTH_SHORTCUT_FILENAME}")).unwrap());
        assert!(std::fs::exists(format!("{other_asset}/{BOOTH_SHORTCUT_FILENAME}")).unwrap());

        assert!(std::fs::exists(format!("{avatar}/dummy.txt")).unwrap());
        assert!(std::fs::exists(format!("{avatar_wearable}/dummy.txt")).unwrap());
        assert!(std::fs::exists(format!("{world_object}/dummy.txt")).unwrap());
        assert!(std::fs::exists(format!("{other_asset}/dummy.txt")).unwrap());

        assert_eq!(
            std::fs::read_to_string(format!("{avatar}/{BOOTH_SHORTCUT_FILENAME}"))
                .unwrap()
                .trim(),
            r#"
[{000214A0-0000-0000-C000-000000000046}]
Prop3=19,11
[InternetShortcut]
IDList=
URL=https://booth.pm/ja/items/6641548/
"#
            .trim()
        );
    }

    #[tokio::test]
    async fn test_human_readable_export_skips_symlink_and_junction_escape() {
        use crate::adapter::exporter::util::create_dir_link_or_junction;

        let root = tempfile::tempdir().unwrap();
        let provider_dir = root.path().join("provider");
        let outside = root.path().join("outside_secret");
        let zip_path = root.path().join("exported.zip");
        let extracted = root.path().join("extracted");

        std::fs::create_dir_all(&outside).unwrap();
        std::fs::create_dir_all(&extracted).unwrap();
        std::fs::write(outside.join("secret.txt"), b"TOP_SECRET_EXTERNAL_DATA").unwrap();

        modify_guard::copy_dir(
            "../test/example_root_dir/sample1",
            provider_dir.clone(),
            false,
            FileTransferGuard::none(),
            |_, _| {},
        )
        .await
        .unwrap();

        let mut storage = AssetStorage::create(&provider_dir).unwrap();
        storage.load_all_assets_from_files().await.unwrap();
        let avatars = storage.get_avatar_store().get_all().await;
        let first_avatar_id = avatars
            .iter()
            .next()
            .expect("expected at least one avatar")
            .id;
        let avatar_data_dir = provider_dir.join("data").join(first_avatar_id.to_string());

        let escape_link = avatar_data_dir.join("escape_link");
        create_dir_link_or_junction(&escape_link, &outside).unwrap();

        let cycle_link = avatar_data_dir.join("cycle_self");
        create_dir_link_or_junction(&cycle_link, &avatar_data_dir).unwrap();

        let storage = Arc::new(Mutex::new(storage));
        export_as_human_readable_structured_zip(storage, &zip_path, None)
            .await
            .unwrap();

        zip::extract_zip(&zip_path, &extracted, |_, _| {})
            .await
            .unwrap();

        let avatar_out = extracted.join("Avatars").join("Test Avatar");
        assert!(
            avatar_out.join("dummy.txt").exists(),
            "legitimate asset file must still be exported"
        );
        assert!(
            !avatar_out.join("escape_link").exists(),
            "external junction/symlink must not be exported into ZIP"
        );
        assert!(
            !avatar_out.join("escape_link").join("secret.txt").exists(),
            "external secret file must not leak into ZIP"
        );
        assert!(
            !avatar_out.join("cycle_self").exists(),
            "cyclic link must not be exported into ZIP"
        );
    }
}
