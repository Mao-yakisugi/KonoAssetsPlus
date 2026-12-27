use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    sync::Arc,
};

use async_zip::{Compression, ZipEntryBuilder, tokio::write::ZipFileWriter};
use futures_lite::io::AsyncWriteExt;
use model::{Avatar, AvatarWearable, OtherAsset, WorldObject};
use storage::asset_storage::AssetStorage;
use tokio::{
    fs::File,
    io::AsyncReadExt,
    sync::Mutex,
};

use super::definitions::{AssetExportOverview, CategoryBasedAssets};

#[cfg(windows)]
const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;

#[cfg(windows)]
const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;

const ZIP_STREAM_BUF_SIZE: usize = 64 * 1024;

pub async fn get_category_based_assets(
    store_provider: Arc<Mutex<AssetStorage>>,
) -> CategoryBasedAssets {
    let (data_dir, avatars, avatar_wearables, world_objects, other_assets) = {
        let store_provider = store_provider.lock().await;

        let data_dir = store_provider.data_dir();

        let avatars = store_provider.get_avatar_store().get_all().await;
        let avatar_wearables = store_provider.get_avatar_wearable_store().get_all().await;
        let world_objects = store_provider.get_world_object_store().get_all().await;
        let other_assets = store_provider.get_other_asset_store().get_all().await;

        (
            data_dir,
            avatars,
            avatar_wearables,
            world_objects,
            other_assets,
        )
    };

    let avatars = avatars
        .into_iter()
        .map(|avatar| AssetExportOverview::<Avatar>::new(avatar, &data_dir))
        .collect();

    let avatar_wearables_by_category =
        avatar_wearables
            .into_iter()
            .fold(HashMap::new(), |mut map, item| {
                map.entry(sanitize_filename::sanitize(&item.category))
                    .or_insert_with(Vec::new)
                    .push(AssetExportOverview::<AvatarWearable>::new(item, &data_dir));
                map
            });

    let world_objects_by_category =
        world_objects
            .into_iter()
            .fold(HashMap::new(), |mut map, item| {
                map.entry(sanitize_filename::sanitize(&item.category))
                    .or_insert_with(Vec::new)
                    .push(AssetExportOverview::<WorldObject>::new(item, &data_dir));
                map
            });

    let other_assets_by_category =
        other_assets
            .into_iter()
            .fold(HashMap::new(), |mut map, item| {
                map.entry(sanitize_filename::sanitize(&item.category))
                    .or_insert_with(Vec::new)
                    .push(AssetExportOverview::<OtherAsset>::new(item, &data_dir));
                map
            });

    CategoryBasedAssets::new(
        avatars,
        avatar_wearables_by_category,
        world_objects_by_category,
        other_assets_by_category,
    )
}

pub async fn new_zip_dir<S>(
    writer: &mut ZipFileWriter<&mut File>,
    dir_name: S,
) -> Result<(), String>
where
    S: AsRef<str>,
{
    writer
        .write_entry_whole(
            ZipEntryBuilder::new(dir_name.as_ref().into(), Compression::Stored),
            b"",
        )
        .await
        .map_err(|e| e.to_string())
}

pub fn is_symlink_or_reparse_point(path: &Path, metadata: &std::fs::Metadata) -> bool {
    file::is_disallowed_reparse_point(path, metadata)
}

/// エントリがシンボリックリンク・リパースポイントでなく、かつ実体パスが `canonical_root` 配下にあることを検証する。
/// 循環リンクやルート外への逸脱がある場合は `Ok(None)` を返してスキップする。
pub async fn resolve_safe_export_entry(
    entry_path: &Path,
    canonical_root: &Path,
    visited_dirs: &mut HashSet<PathBuf>,
) -> Result<Option<std::fs::Metadata>, String> {
    let metadata = tokio::fs::symlink_metadata(entry_path)
        .await
        .map_err(|e| format!("Failed to stat export entry ({}): {e}", entry_path.display()))?;
    if is_symlink_or_reparse_point(entry_path, &metadata) {
        log::warn!(
            "Skipping symlink or reparse point during export: {}",
            entry_path.display()
        );
        return Ok(None);
    }

    let canonical_entry = tokio::fs::canonicalize(entry_path)
        .await
        .map_err(|e| {
            format!(
                "Failed to canonicalize export entry ({}): {e}",
                entry_path.display()
            )
        })?;
    if !file::path_starts_with_normalized(&canonical_entry, canonical_root) {
        log::warn!(
            "Skipping export entry outside library root ({}): {} -> {}",
            canonical_root.display(),
            entry_path.display(),
            canonical_entry.display()
        );
        return Ok(None);
    }

    if metadata.is_dir() && !visited_dirs.insert(canonical_entry) {
        log::warn!(
            "Skipping already visited directory during export: {}",
            entry_path.display()
        );
        return Ok(None);
    }

    Ok(Some(metadata))
}

/// リパースポイント／シンボリックリンクを追跡せずに通常ファイルを開き、
/// 開いたハンドル自身のメタデータで通常ファイルかつ非リパースポイントであることを検証する（TOCTOU 対策）。
fn open_regular_file_no_follow(file_path: &Path) -> Result<Option<std::fs::File>, String> {
    let pre_meta = std::fs::symlink_metadata(file_path).map_err(|e| {
        format!(
            "Failed to inspect export file ({}): {e}",
            file_path.display()
        )
    })?;
    if is_symlink_or_reparse_point(file_path, &pre_meta) {
        log::warn!(
            "Skipping symlink or reparse point at open time: {}",
            file_path.display()
        );
        return Ok(None);
    }

    #[cfg(windows)]
    let is_cloud_file = {
        use std::os::windows::fs::MetadataExt;
        (pre_meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0
    };
    #[cfg(not(windows))]
    let is_cloud_file = false;

    let mut opts = std::fs::OpenOptions::new();
    opts.read(true);
    #[cfg(windows)]
    if !is_cloud_file {
        use std::os::windows::fs::OpenOptionsExt;
        opts.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }

    let std_file = match opts.open(file_path) {
        Ok(f) => f,
        Err(e) => {
            if let Ok(meta) = std::fs::symlink_metadata(file_path)
                && is_symlink_or_reparse_point(file_path, &meta)
            {
                log::warn!(
                    "Skipping symlink or reparse point at open time: {}",
                    file_path.display()
                );
                return Ok(None);
            }
            return Err(format!(
                "Failed to open export file ({}): {e}",
                file_path.display()
            ));
        }
    };

    let handle_meta = std_file.metadata().map_err(|e| {
        format!(
            "Failed to inspect opened export file handle ({}): {e}",
            file_path.display()
        )
    })?;
    if !handle_meta.is_file() || is_symlink_or_reparse_point(file_path, &handle_meta) {
        log::warn!(
            "Skipping non-regular file or reparse point at open time: {}",
            file_path.display()
        );
        return Ok(None);
    }
    if is_cloud_file
        && let Ok(post_meta) = std::fs::symlink_metadata(file_path)
        && is_symlink_or_reparse_point(file_path, &post_meta)
    {
        log::warn!(
            "Skipping replaced symlink or reparse point at open time: {}",
            file_path.display()
        );
        return Ok(None);
    }

    Ok(Some(std_file))
}

/// ファイルを全量メモリへ読み込まず、固定長 64 KiB バッファでストリーミング書き込みする。
pub async fn write_file_to_zip_streaming(
    writer: &mut ZipFileWriter<&mut File>,
    file_path: &Path,
    zip_entry_name: String,
    compression: Compression,
) -> Result<(), String> {
    let path_owned = file_path.to_path_buf();
    let Some(std_file) = tokio::task::spawn_blocking(move || open_regular_file_no_follow(&path_owned))
        .await
        .map_err(|e| format!("Failed to join file open task: {e}"))??
    else {
        return Ok(());
    };
    let mut input = File::from_std(std_file);

    let builder = ZipEntryBuilder::new(zip_entry_name.into(), compression);
    let mut entry_writer = writer
        .write_entry_stream(builder)
        .await
        .map_err(|e| e.to_string())?;

    let mut buf = vec![0u8; ZIP_STREAM_BUF_SIZE];
    loop {
        let n = input.read(&mut buf).await.map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        entry_writer
            .write_all(&buf[..n])
            .await
            .map_err(|e| e.to_string())?;
    }

    entry_writer.close().await.map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
pub fn create_dir_link_or_junction(link: &Path, target: &Path) -> std::io::Result<()> {
    #[cfg(windows)]
    {
        let status = std::process::Command::new("cmd")
            .args([
                "/C",
                "mklink",
                "/J",
                &link.to_string_lossy(),
                &target.to_string_lossy(),
            ])
            .status()?;
        if !status.success() {
            return Err(std::io::Error::other(format!(
                "mklink /J failed with status: {status}"
            )));
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        std::os::unix::fs::symlink(target, link)
    }
}

#[cfg(test)]
mod tests {
    use file::modify_guard::{self, FileTransferGuard};
    use storage::asset_storage::AssetStorage;

    use super::*;

    #[tokio::test]
    async fn test_get_category_based_assets() {
        let provider = "test/temp/adapter/util";

        if std::fs::exists(provider).unwrap() {
            std::fs::remove_dir_all(provider).unwrap();
        }
        std::fs::create_dir_all(provider).unwrap();

        modify_guard::copy_dir(
            "../test/example_root_dir/sample1",
            provider,
            false,
            FileTransferGuard::none(),
            |_, _| {},
        )
        .await
        .unwrap();

        let mut provider = AssetStorage::create(provider).unwrap();
        provider.load_all_assets_from_files().await.unwrap();

        let provider = Arc::new(Mutex::new(provider));

        let category_based_assets = get_category_based_assets(provider).await;

        let avatars = category_based_assets.avatars;
        let avatar_wearables = category_based_assets.avatar_wearables;
        let world_objects = category_based_assets.world_objects;
        let other_assets = category_based_assets.other_assets;

        assert_eq!(avatars.len(), 1);
        assert_eq!(avatar_wearables.len(), 1);
        assert_eq!(world_objects.len(), 1);
        assert_eq!(other_assets.len(), 1);

        assert_eq!(
            avatar_wearables
                .get("TestAvatarWearableCategory")
                .unwrap()
                .len(),
            1
        );
        assert_eq!(
            world_objects.get("TestWorldObjectCategory").unwrap().len(),
            1
        );
        assert_eq!(other_assets.get("TestOtherAssetCategory").unwrap().len(), 1);
    }

    #[test]
    fn open_regular_file_no_follow_rejects_reparse_point_and_accepts_regular_file() {
        let root = tempfile::tempdir().unwrap();
        let regular = root.path().join("regular.txt");
        std::fs::write(&regular, b"safe").unwrap();

        let opened = open_regular_file_no_follow(&regular).unwrap();
        assert!(opened.is_some(), "regular file must be opened");

        let outside = root.path().join("outside");
        std::fs::create_dir_all(&outside).unwrap();
        let junction = root.path().join("junction_link");
        create_dir_link_or_junction(&junction, &outside).unwrap();

        let rejected = open_regular_file_no_follow(&junction).unwrap();
        assert!(
            rejected.is_none(),
            "reparse point / junction must be rejected without following"
        );
    }
}
