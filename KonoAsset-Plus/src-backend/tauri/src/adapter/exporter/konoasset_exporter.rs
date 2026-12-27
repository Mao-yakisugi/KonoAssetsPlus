use std::collections::HashSet;
use std::path::{MAIN_SEPARATOR, Path, PathBuf};
use std::sync::Arc;

use async_zip::base::write::ZipFileWriter;
use async_zip::Compression;
use file::DeleteOnDrop;
use storage::asset_storage::AssetStorage;
use tauri::AppHandle;
use tauri_specta::Event;
use tokio::fs::File;
use tokio::sync::Mutex;

use crate::definitions::entities::ProgressEvent;

use super::util::{
    new_zip_dir, resolve_safe_export_entry, write_file_to_zip_streaming,
};

pub async fn export_as_konoasset_structured_zip<P>(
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
    let canonical_root = tokio::fs::canonicalize(&root_dir)
        .await
        .map_err(|e| format!("Failed to canonicalize export root ({}): {e}", root_dir.display()))?;
    let mut visited_dirs = HashSet::new();
    visited_dirs.insert(canonical_root.clone());

    let dir_entries =
        get_flattened_dir_entries(root_dir.clone(), &canonical_root, &mut visited_dirs).await?;

    let total_count = dir_entries.len();

    for (processed_count, (entry, is_dir)) in dir_entries.into_iter().enumerate() {
        let relative_path = entry.strip_prefix(&root_dir).map_err(|e| e.to_string())?;
        let relative_path_str = relative_path.to_string_lossy().to_string();

        let relative_path_str = if MAIN_SEPARATOR == '\\' {
            relative_path_str.replace(MAIN_SEPARATOR, "/")
        } else {
            relative_path_str
        };

        if is_dir {
            new_zip_dir(&mut writer, format!("{}/", relative_path_str)).await?;
        } else {
            let file_name = entry
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .to_string();

            if !(file_name.starts_with("temp_") && relative_path_str.starts_with("images")) {
                write_file_to_zip_streaming(
                    &mut writer,
                    &entry,
                    relative_path_str.clone(),
                    Compression::Stored,
                )
                .await?;
            }
        }

        if let Some(app) = app {
            let emit_result = ProgressEvent::new(
                ((processed_count as f32) / (total_count as f32)) * 100f32,
                relative_path_str.clone(),
            )
            .emit(app);

            if let Err(e) = emit_result {
                log::error!("Failed to emit progress event: {:?}", e);
            }
        }
    }

    writer.close().await.map_err(|e| e.to_string())?;

    cleanup.mark_as_completed();

    Ok(())
}

async fn get_flattened_dir_entries(
    path: PathBuf,
    canonical_root: &Path,
    visited_dirs: &mut HashSet<PathBuf>,
) -> Result<Vec<(PathBuf, bool)>, String> {
    let mut entries = Vec::new();

    let mut read_dir = tokio::fs::read_dir(&path)
        .await
        .map_err(|e| e.to_string())?;
    while let Some(entry) = read_dir.next_entry().await.map_err(|e| e.to_string())? {
        let entry_path = entry.path();
        let Some(metadata) =
            resolve_safe_export_entry(&entry_path, canonical_root, visited_dirs).await?
        else {
            continue;
        };

        if metadata.is_dir() {
            entries.push((entry_path.clone(), true));
            entries.extend(
                Box::pin(get_flattened_dir_entries(
                    entry_path,
                    canonical_root,
                    visited_dirs,
                ))
                .await?,
            );
        } else if metadata.is_file() {
            entries.push((entry_path, false));
        }
    }

    Ok(entries)
}

#[cfg(test)]
mod tests {
    use file::modify_guard::{self, FileTransferGuard};

    use super::*;
    use crate::adapter::exporter::util::create_dir_link_or_junction;

    fn trim_base<B: AsRef<Path>>(path_vec: Vec<(PathBuf, bool)>, base: B) -> Vec<String> {
        let base = base.as_ref();

        path_vec
            .iter()
            .map(|(p, _)| {
                let relative_path = p.strip_prefix(base).unwrap_or(p.as_path());
                let relative_path_str = relative_path.to_string_lossy().to_string();

                if MAIN_SEPARATOR == '\\' {
                    relative_path_str.replace(MAIN_SEPARATOR, "/")
                } else {
                    relative_path_str
                }
            })
            .collect::<Vec<_>>()
    }

    async fn collect_entries_for_test(root: &Path) -> Vec<(PathBuf, bool)> {
        let canonical = tokio::fs::canonicalize(root).await.unwrap();
        let mut visited = HashSet::new();
        visited.insert(canonical.clone());
        get_flattened_dir_entries(root.to_path_buf(), &canonical, &mut visited)
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn test_konoasset_export_fn() {
        let dest = "test/temp/export/konoasset";
        let zip = format!("{dest}/exported.zip");
        let provider = format!("{dest}/provider");
        let extracted = format!("{dest}/extracted");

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

        let mut store_provider = AssetStorage::create(&provider).unwrap();
        store_provider.load_all_assets_from_files().await.unwrap();

        let store_provider = Arc::new(Mutex::new(store_provider));

        export_as_konoasset_structured_zip(store_provider, &zip, None)
            .await
            .unwrap();

        zip::extract_zip(&zip, &extracted, |_, _| {}).await.unwrap();

        let src_entries = trim_base(collect_entries_for_test(Path::new(&provider)).await, &provider);
        let extracted_entries =
            trim_base(collect_entries_for_test(Path::new(&extracted)).await, &extracted);

        assert_eq!(src_entries, extracted_entries);
    }

    #[tokio::test]
    async fn test_konoasset_export_skips_symlink_and_junction_escape() {
        let root = tempfile::tempdir().unwrap();
        let provider = root.path().join("provider");
        let outside = root.path().join("outside_secret");
        let zip_path = root.path().join("exported.zip");
        let extracted = root.path().join("extracted");

        std::fs::create_dir_all(&outside).unwrap();
        std::fs::create_dir_all(&extracted).unwrap();
        std::fs::write(outside.join("secret.txt"), b"TOP_SECRET_EXTERNAL_DATA").unwrap();

        modify_guard::copy_dir(
            "../test/example_root_dir/sample1",
            provider.clone(),
            false,
            FileTransferGuard::none(),
            |_, _| {},
        )
        .await
        .unwrap();

        // 外部ディレクトリへのジャンクション（または symlink）をライブラリ内に配置
        let escape_link = provider.join("data").join("escape_link");
        create_dir_link_or_junction(&escape_link, &outside).unwrap();

        // ライブラリ自身への循環リンクも配置（無限再帰防止の検証）
        let cycle_link = provider.join("data").join("cycle_self");
        create_dir_link_or_junction(&cycle_link, &provider).unwrap();

        let mut store_provider = AssetStorage::create(&provider).unwrap();
        store_provider.load_all_assets_from_files().await.unwrap();
        let store_provider = Arc::new(Mutex::new(store_provider));

        export_as_konoasset_structured_zip(store_provider, &zip_path, None)
            .await
            .unwrap();

        zip::extract_zip(&zip_path, &extracted, |_, _| {})
            .await
            .unwrap();

        assert!(
            !extracted.join("data").join("escape_link").exists(),
            "external junction/symlink must not be exported into ZIP"
        );
        assert!(
            !extracted
                .join("data")
                .join("escape_link")
                .join("secret.txt")
                .exists(),
            "external secret file must not leak into ZIP"
        );
        assert!(
            !extracted.join("data").join("cycle_self").exists(),
            "cyclic link must not be exported into ZIP"
        );
        assert!(
            extracted.join("metadata").exists(),
            "legitimate library files must still be exported"
        );
    }
}
