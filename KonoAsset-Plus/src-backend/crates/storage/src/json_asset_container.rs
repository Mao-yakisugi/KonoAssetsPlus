use std::{
    collections::{HashMap, HashSet},
    hash::Hash,
    io,
    path::{Path, PathBuf},
};

use loader::HashSetVersionedLoader;
use model::AssetTrait;
use serde::{Serialize, de::DeserializeOwned};
use tokio::sync::Mutex;
use uuid::Uuid;

use crate::utils::execute_image_fixation;

use super::delete::delete_asset_image;

// The UUID can be copied with a directory. Pin the filesystem object as well.
#[cfg(windows)]
fn directory_key(path: &Path) -> io::Result<(u64, u64)> {
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    #[repr(C)]
    #[derive(Default)]
    struct FileInfo {
        attributes: u32,
        times: [u32; 6],
        volume: u32,
        size: [u32; 2],
        links: u32,
        index_high: u32,
        index_low: u32,
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetFileInformationByHandle(file: *mut std::ffi::c_void, info: *mut FileInfo) -> i32;
    }
    let dir = std::fs::OpenOptions::new()
        .access_mode(0)
        .custom_flags(0x02000000) // FILE_FLAG_BACKUP_SEMANTICS
        .open(path)?;
    let mut info = FileInfo::default();
    // SAFETY: dir stays open and info has BY_HANDLE_FILE_INFORMATION layout.
    if unsafe { GetFileInformationByHandle(dir.as_raw_handle(), &mut info) } == 0 {
        return Err(io::Error::last_os_error());
    }
    let id = ((info.index_high as u64) << 32) | info.index_low as u64;
    if id == 0 {
        return Err(io::Error::other("Directory ID unavailable"));
    }
    Ok((info.volume as u64, id))
}

#[cfg(unix)]
fn directory_key(path: &Path) -> io::Result<(u64, u64)> {
    use std::os::unix::fs::MetadataExt;
    let meta = path.metadata()?;
    Ok((meta.dev(), meta.ino()))
}

fn marker(path: &Path) -> Result<Option<Uuid>, String> {
    match std::fs::read_to_string(path.join(".konoasset-plus.uuid")) {
        Ok(value) => Uuid::parse_str(value.trim())
            .map(Some)
            .map_err(|e| e.to_string()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

pub struct JsonAssetContainer<
    T: AssetTrait + HashSetVersionedLoader<T> + Clone + Serialize + DeserializeOwned + Eq + Hash,
> {
    data_dir: PathBuf,
    directory: (u64, u64),
    uuid: Option<Uuid>,
    assets: Mutex<HashSet<T>>,
    snapshot: Mutex<Option<Vec<u8>>>,
    pub(crate) shared: bool,
    pub(crate) warnings: Mutex<Vec<String>>,
}

impl<T: AssetTrait + HashSetVersionedLoader<T> + Clone + Serialize + DeserializeOwned + Eq + Hash>
    JsonAssetContainer<T>
{
    pub fn create<P: AsRef<Path>>(data_dir: P) -> Result<Self, String> {
        let data_dir = data_dir.as_ref();

        let path = data_dir.join("metadata");

        if !path.exists() {
            std::fs::create_dir_all(&path)
                .map_err(|e| format!("Failed to create directory at {}: {}", path.display(), e))?;
        }

        Ok(Self {
            data_dir: data_dir.to_path_buf(),
            directory: directory_key(data_dir).map_err(|e| e.to_string())?,
            uuid: marker(data_dir)?,
            assets: Mutex::new(HashSet::new()),
            snapshot: Mutex::new(None),
            shared: false,
            warnings: Mutex::new(Vec::new()),
        })
    }

    pub async fn get_all(&self) -> HashSet<T> {
        self.assets.lock().await.clone()
    }

    pub async fn get_asset(&self, id: Uuid) -> Option<T> {
        self.assets
            .lock()
            .await
            .iter()
            .find(|asset| asset.get_id() == id)
            .cloned()
    }

    pub async fn load(&self) -> Result<(), String> {
        let filename = T::filename();

        let mut path = self.data_dir.clone();
        path.push("metadata");
        path.push(&filename);

        let mut assets = self.assets.lock().await;
        let mut snapshot = self.snapshot.lock().await;
        if !path.try_exists().map_err(|e| e.to_string())? {
            *snapshot = None;
            assets.clear();
            return Ok(());
        }

        let bytes = std::fs::read(&path)
            .map_err(|e| format!("Failed to read file at {}: {}", path.display(), e))?;

        {
            let result: T::VersionedType = serde_json::from_slice(&bytes)
                .map_err(|e| format!("Failed to deserialize: {:?} ( file: {} )", e, filename))?;

            let data: HashSet<T> = result.try_into()?;

            *assets = data;
            *snapshot = Some(bytes);
        }

        Ok(())
    }

    pub async fn add_asset_and_save(&self, asset: T) -> Result<(), String> {
        let mut live = self.assets.lock().await;
        let mut assets = live.clone();
        {
            assets.insert(asset.clone());
        }

        self.persist(&assets).await?;
        *live = assets;
        Ok(())
    }

    pub async fn update_asset_and_save(
        &self,
        mut asset: T,
        use_trash_bin: bool,
    ) -> Result<(), String> {
        let mut live = self.assets.lock().await;
        let mut assets = live.clone();
        let mut obsolete = None;
        {
            let old_asset = assets
                .iter()
                .find(|a| a.get_id() == asset.get_id())
                .cloned();

            if old_asset.is_none() {
                return Err("Asset not found".into());
            }
            let old_asset = old_asset.unwrap();

            // update の時は created_at を更新しない
            asset.get_description_as_mut().created_at = old_asset.get_description().created_at;

            if old_asset.get_description().image_filename != asset.get_description().image_filename
            {
                let images_dir = self.data_dir.clone().join("images");

                let old_image = &old_asset.get_description().image_filename;
                let new_image = &asset.get_description().image_filename;

                if let Some(old_image_filename) = old_image {
                    self.check_current().await?;
                    obsolete = self.image_snapshot(old_image_filename);
                }

                if let Some(new_image_filename) = new_image {
                    let temp_new_image = images_dir.join(new_image_filename);
                    self.check_current().await?;
                    let new_image_path = execute_image_fixation(&temp_new_image).await?;

                    if let Some(new_image_filename) = new_image_path {
                        asset.get_description_as_mut().image_filename = Some(new_image_filename);
                    }
                }
            }

            assets.remove(&old_asset);
            assets.insert(asset.clone());
        }

        self.persist(&assets).await?;
        *live = assets;
        drop(live);
        self.cleanup_image(obsolete, use_trash_bin).await;
        Ok(())
    }

    pub async fn delete_asset_and_save(&self, id: Uuid) -> Result<bool, String> {
        let mut live = self.assets.lock().await;
        let mut assets = live.clone();
        {
            let asset = assets.iter().find(|asset| asset.get_id() == id).cloned();

            if asset.is_none() {
                return Ok(false);
            }
            let asset = asset.unwrap();

            assets.remove(&asset);
        }

        self.persist(&assets).await?;
        *live = assets;

        Ok(true)
    }

    pub async fn delete_dependency(&self, id: Uuid) -> Result<bool, String> {
        let mut live = self.assets.lock().await;
        let mut assets = live.clone();
        let changed = {
            let cloned_assets = assets.clone();
            let mut changed = false;

            for asset in cloned_assets {
                let dependencies = &asset.get_description().dependencies;

                if dependencies.contains(&id) {
                    let mut new_dependencies = dependencies.clone();
                    new_dependencies.retain(|&x| x != id);

                    let mut new_asset = asset.clone();
                    new_asset.get_description_as_mut().dependencies = new_dependencies;

                    assets.remove(&asset);
                    assets.insert(new_asset);
                    changed = true;
                }
            }

            changed
        };

        // 依存していたアセットがなければ書き込まない(NASなどでは全ファイルの書き直しが重い)
        if changed {
            self.persist(&assets).await?;
            *live = assets;
        }

        Ok(true)
    }

    pub async fn replace_thumbnails(&self, map: &HashMap<String, String>) -> Result<(), String> {
        let mut live = self.assets.lock().await;
        let mut assets = live.clone();
        {
            for asset in live.iter() {
                let description = asset.get_description();

                let Some(image_filename) = &description.image_filename else {
                    continue;
                };

                let Some(new_filename) = map.get(image_filename) else {
                    continue;
                };

                let mut new_asset = asset.clone();
                new_asset.get_description_as_mut().image_filename = Some(new_filename.clone());

                if assets.remove(asset) {
                    assets.insert(new_asset);
                }
            }
        }

        self.persist(&assets).await?;
        *live = assets;
        Ok(())
    }

    pub async fn merge_from(
        &self,
        other: &JsonAssetContainer<T>,
        reassign_map: &HashMap<Uuid, Uuid>,
    ) -> Result<(), String> {
        let other_assets = other.get_all().await;
        let mut live = self.assets.lock().await;
        let mut assets = live.clone();
        {
            for mut asset in other_assets {
                if let Some(new_id) = reassign_map.get(&asset.get_id()) {
                    asset.set_id(*new_id);
                }

                assets.insert(asset);
            }
        }

        self.persist(&assets).await?;
        *live = assets;
        Ok(())
    }

    pub(crate) fn check_identity(&self) -> Result<(), String> {
        if directory_key(&self.data_dir).map_err(|e| e.to_string())? != self.directory
            || marker(&self.data_dir)? != self.uuid
        {
            return Err("Library changed. Reconnect before editing.".into());
        }
        Ok(())
    }

    pub(crate) fn bind_private_marker(&mut self) -> Result<(), String> {
        if self.uuid.is_none() {
            self.uuid = Some(marker(&self.data_dir)?.ok_or("Missing library UUID")?);
        }
        self.check_identity()
    }

    pub(crate) fn check_access(&self) -> Result<(), String> {
        self.check_identity()?;
        if self.shared {
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                let status = std::process::Command::new("tasklist.exe")
                    .args(["/FO", "CSV", "/NH"])
                    .creation_flags(0x08000000)
                    .output()
                    .map_err(|e| e.to_string())?;
                if status.status.success() {
                    return check_process_list(
                        &String::from_utf8_lossy(&status.stdout),
                        std::process::id(),
                    );
                }
            }
            return Err("本家の停止を確認できないため共有先への保存を保留しました".into());
        }
        Ok(())
    }

    pub(crate) async fn check_current(&self) -> Result<(), String> {
        self.check_access()?;
        let path = self.data_dir.join("metadata").join(T::filename());
        let snapshot = self.snapshot.lock().await;
        let current = match std::fs::read(path) {
            Ok(bytes) => Some(bytes),
            Err(e) if e.kind() == io::ErrorKind::NotFound => None,
            Err(e) => return Err(e.to_string()),
        };
        if current != *snapshot {
            return Err("外部で変更されました。再読み込みしてください".into());
        }
        Ok(())
    }

    pub(crate) fn image_snapshot(&self, name: &str) -> Option<(String, Vec<u8>)> {
        if Path::new(name).file_name()? != name {
            return None;
        }
        let bytes = std::fs::read(self.data_dir.join("images").join(name)).ok()?;
        Some((name.to_string(), bytes))
    }

    pub(crate) async fn cleanup_image(&self, image: Option<(String, Vec<u8>)>, trash: bool) {
        if let Err(error) = self.try_cleanup_image(image, trash).await {
            self.warnings
                .lock()
                .await
                .push(format!("古い画像の整理を保留しました。{error}"));
        }
    }

    async fn try_cleanup_image(
        &self,
        image: Option<(String, Vec<u8>)>,
        trash: bool,
    ) -> Result<(), String> {
        if let Some((name, bytes)) = image {
            let assets = self.assets.lock().await;
            if assets
                .iter()
                .any(|a| a.get_description().image_filename.as_ref() == Some(&name))
            {
                return Ok(());
            }
            self.check_current().await?;
            if self
                .image_snapshot(&name)
                .is_some_and(|(_, data)| data == bytes)
            {
                self.check_identity()?;
                delete_asset_image(&self.data_dir, &name, trash).await?;
            } else if self.data_dir.join("images").join(&name).exists() {
                return Err(format!("変更または使用中の画像 {name}"));
            }
        }
        Ok(())
    }

    #[cfg(test)]
    async fn save(&self) -> Result<(), String> {
        self.persist(&self.get_all().await).await
    }

    async fn persist(&self, assets: &HashSet<T>) -> Result<(), String> {
        self.check_access()?;
        let path = self.data_dir.join("metadata").join(T::filename());

        let mut snapshot = self.snapshot.lock().await;
        let data = T::VersionedType::try_from(assets.clone())?;

        let encoded = serde_json::to_vec(&data).map_err(|e| e.to_string())?;
        file::write_atomic(&path, |w| {
            use io::Write;
            w.write_all(&encoded)?;
            self.check_identity().map_err(io::Error::other)?;
            let current = match std::fs::read(&path) {
                Ok(bytes) => Some(bytes),
                Err(e) if e.kind() == io::ErrorKind::NotFound => None,
                Err(e) => return Err(e),
            };
            if current != *snapshot {
                return Err(io::Error::other(
                    "外部で変更されました。再読み込みしてください",
                ));
            }
            Ok(())
        })
        .map_err(|e| format!("Failed to write file at {}: {}", path.display(), e))?;
        *snapshot = Some(encoded);
        Ok(())
    }
}

#[cfg(any(windows, test))]
fn check_process_list(csv: &str, current: u32) -> Result<(), String> {
    let mut found_self = false;
    for line in csv.lines().filter(|l| !l.trim().is_empty()) {
        let mut parts = line.split(',');
        let name = parts.next().unwrap_or_default().trim_matches('"');
        let pid = parts
            .next()
            .and_then(|p| p.trim_matches('"').parse::<u32>().ok());
        if pid == Some(current) {
            found_self = true;
        } else if name.eq_ignore_ascii_case("KonoAsset.exe") {
            return Err("本家の起動中は共有先への書き込みを保留します".into());
        }
    }
    if !found_self {
        return Err("本家の起動状態を確認できません".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use file::modify_guard::{self, FileTransferGuard};
    use model::{AssetDescription, Avatar};
    use std::str::FromStr;

    use super::*;

    #[test]
    fn concurrent_original_blocks_shared_writes() {
        assert!(check_process_list("KonoAsset+Plus.exe,11", 11).is_ok());
        assert!(check_process_list("KonoAsset+Plus.exe,11\nKonoAsset.exe,12", 11).is_err());
        assert!(check_process_list("unknown", 11).is_err());
    }

    #[tokio::test]
    async fn bulk_thumbnail_update_10000() {
        let dir = std::env::temp_dir().join(Uuid::new_v4().to_string());
        let store = JsonAssetContainer::<Avatar>::create(&dir).unwrap();
        {
            let mut assets = store.assets.lock().await;
            for n in 0..10_000 {
                assets.insert(Avatar {
                    id: Uuid::new_v4(),
                    description: AssetDescription {
                        name: format!("Avatar {n}"),
                        creator: "Test".into(),
                        image_filename: Some("before.jpg".into()),
                        tags: vec!["dummy".into()],
                        memo: None,
                        booth_item_id: None,
                        dependencies: vec![],
                        created_at: 1700000000000,
                        published_at: None,
                    },
                });
            }
        }
        store.save().await.unwrap();
        println!("bulk-start {}", std::process::id());
        store
            .replace_thumbnails(&HashMap::from([("before.jpg".into(), "after.jpg".into())]))
            .await
            .unwrap();
        println!("bulk-finish {}", std::process::id());
        store.load().await.unwrap();
        let assets = store.assets.lock().await;
        assert_eq!(assets.len(), 10_000);
        assert!(
            assets
                .iter()
                .all(|a| a.description.image_filename.as_deref() == Some("after.jpg"))
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn failed_writes_preserve_assets_and_images() {
        let dir = std::env::temp_dir().join(Uuid::new_v4().to_string());
        let store = JsonAssetContainer::<Avatar>::create(&dir).unwrap();
        let original = Avatar {
            id: Uuid::from_str("72e89e43-2d29-4910-b24e-9550a6ea7152").unwrap(),
            description: AssetDescription {
                name: "Test Avatar".into(),
                creator: "Test Avatar Creator".into(),
                image_filename: Some("843e178b-6865-4834-a51c-ac5f9eccbdbf.jpg".into()),
                tags: vec!["TestAvatarTag".into()],
                memo: Some("Test Avatar Memo".into()),
                booth_item_id: Some(6641548),
                dependencies: vec![],
                created_at: 1743606000000,
                published_at: Some(1735657200000),
            },
        };

        let image = dir
            .join("images")
            .join(original.description.image_filename.as_ref().unwrap());
        std::fs::create_dir_all(dir.join("images")).unwrap();
        std::fs::write(&image, b"original").unwrap();
        store.add_asset_and_save(original.clone()).await.unwrap();
        let path = dir.join("metadata").join(Avatar::filename());
        std::fs::write(&path, b"external").unwrap();
        let mut added = original.clone();
        added.id = Uuid::new_v4();
        assert!(store.add_asset_and_save(added).await.is_err());
        assert_eq!(store.get_all().await.len(), 1);
        let mut edited = original.clone();
        edited.description.name = "changed".into();
        edited.description.image_filename = None;
        assert!(store.update_asset_and_save(edited, false).await.is_err());
        assert_eq!(store.get_asset(original.id).await.as_ref(), Some(&original));
        assert!(store.delete_asset_and_save(original.id).await.is_err());
        assert_eq!(store.get_asset(original.id).await, Some(original));
        assert_eq!(std::fs::read(image).unwrap(), b"original");
        assert_eq!(std::fs::read(path).unwrap(), b"external");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn external_change_blocks_save() {
        let dir = std::env::temp_dir().join(Uuid::new_v4().to_string());
        let store = JsonAssetContainer::<Avatar>::create(&dir).unwrap();
        store.save().await.unwrap();
        store.load().await.unwrap();
        let path = dir.join("metadata").join(Avatar::filename());
        std::fs::write(&path, b"external").unwrap();
        assert!(store.save().await.is_err());
        assert_eq!(std::fs::read(path).unwrap(), b"external");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn test_json_store_as_avatar() {
        let data_dir = "test/temp/json_store/avatar";

        if std::fs::exists(data_dir).unwrap() {
            std::fs::remove_dir_all(data_dir).unwrap();
        }

        std::fs::create_dir_all(data_dir).unwrap();

        modify_guard::copy_dir(
            "../../test/example_root_dir/sample1",
            data_dir,
            false,
            FileTransferGuard::none(),
            |_, _| {},
        )
        .await
        .unwrap();

        let store: JsonAssetContainer<Avatar> = JsonAssetContainer::create(data_dir).unwrap();
        store.load().await.unwrap();

        let existing_avatar_id = Uuid::from_str("72e89e43-2d29-4910-b24e-9550a6ea7152").unwrap();

        let all_assets = store.get_all().await;
        assert_eq!(all_assets.len(), 1);
        assert!(all_assets.iter().any(|a| a.get_id() == existing_avatar_id));

        let avatar = store.get_asset(existing_avatar_id).await.unwrap();

        let expected_avatar = Avatar {
            id: Uuid::from_str("72e89e43-2d29-4910-b24e-9550a6ea7152").unwrap(),
            description: AssetDescription {
                name: "Test Avatar".into(),
                creator: "Test Avatar Creator".into(),
                image_filename: Some("843e178b-6865-4834-a51c-ac5f9eccbdbf.jpg".into()),
                tags: vec!["TestAvatarTag".into()],
                memo: Some("Test Avatar Memo".into()),
                booth_item_id: Some(6641548),
                dependencies: vec![],
                created_at: 1743606000000,
                published_at: Some(1735657200000),
            },
        };

        assert_eq!(avatar, expected_avatar);

        let new_avatar_uuid = Uuid::new_v4();
        let new_avatar_dependency_id = Uuid::new_v4();
        let mut new_avatar = Avatar {
            id: new_avatar_uuid,
            description: AssetDescription {
                name: "New Test Avatar".into(),
                creator: "New Test Avatar Creator".into(),
                image_filename: Some("new_avatar_image.jpg".into()),
                tags: vec!["NewTestAvatarTag".into()],
                memo: Some("New Test Avatar Memo".into()),
                booth_item_id: Some(6641548),
                dependencies: vec![new_avatar_dependency_id],
                created_at: 1234560000000,
                published_at: Some(1234560000000),
            },
        };

        store.add_asset_and_save(new_avatar.clone()).await.unwrap();

        let all_assets = store.get_all().await;
        assert_eq!(all_assets.len(), 2);
        assert!(all_assets.iter().any(|a| a.get_id() == new_avatar_uuid));
        assert_eq!(store.get_asset(new_avatar_uuid).await.unwrap(), new_avatar);

        new_avatar.description.name = "Updated Test Avatar".into();

        store
            .update_asset_and_save(new_avatar.clone(), false)
            .await
            .unwrap();

        let all_assets = store.get_all().await;
        assert_eq!(all_assets.len(), 2);
        assert!(all_assets.iter().any(|a| a.get_id() == new_avatar_uuid));
        assert_eq!(store.get_asset(new_avatar_uuid).await.unwrap(), new_avatar);

        let mut non_existing_avatar = new_avatar.clone();
        non_existing_avatar.id = Uuid::new_v4();

        assert_eq!(
            store
                .update_asset_and_save(non_existing_avatar.clone(), false)
                .await
                .unwrap_err(),
            "Asset not found".to_string()
        );

        assert_eq!(store.get_all().await.len(), 2);

        store
            .delete_asset_and_save(existing_avatar_id)
            .await
            .unwrap();

        let all_assets = store.get_all().await;
        assert_eq!(all_assets.len(), 1);
        assert!(all_assets.iter().any(|a| a.get_id() == new_avatar_uuid));
        assert!(!all_assets.iter().any(|a| a.get_id() == existing_avatar_id));

        store
            .delete_dependency(new_avatar_dependency_id)
            .await
            .unwrap();

        let fetched_new_avatar = store.get_asset(new_avatar_uuid).await.unwrap();
        assert_eq!(fetched_new_avatar.description.dependencies.len(), 0);

        std::fs::remove_dir_all(data_dir).unwrap();
    }

    #[tokio::test]
    async fn test_delete_dependency_saves_only_when_something_changed() {
        let data_dir = "test/temp/json_store/delete_dependency";

        if std::fs::exists(data_dir).unwrap() {
            std::fs::remove_dir_all(data_dir).unwrap();
        }

        let store: JsonAssetContainer<Avatar> = JsonAssetContainer::create(data_dir).unwrap();
        let metadata_file = Path::new(data_dir)
            .join("metadata")
            .join(Avatar::filename());

        let dependency_id = Uuid::new_v4();
        let avatar = Avatar::create(AssetDescription {
            name: "Avatar".into(),
            creator: "Creator".into(),
            image_filename: None,
            tags: vec![],
            memo: None,
            booth_item_id: None,
            dependencies: vec![dependency_id],
            created_at: 0,
            published_at: None,
        });
        store.add_asset_and_save(avatar.clone()).await.unwrap();

        // 誰も依存していないIDなら、ファイルを書き直さない
        let saved_bytes = std::fs::read(&metadata_file).unwrap();
        std::fs::remove_file(&metadata_file).unwrap();
        store.delete_dependency(Uuid::new_v4()).await.unwrap();
        assert!(!metadata_file.exists());

        // 外部削除された状態で依存変更を伴う保存は拒否される
        assert!(store.delete_dependency(dependency_id).await.is_err());
        assert!(!metadata_file.exists());

        // 直前の内容に戻せばsnapshotと整合し、依存を外して保存する
        std::fs::write(&metadata_file, saved_bytes).unwrap();
        store.delete_dependency(dependency_id).await.unwrap();
        assert!(metadata_file.exists());
        let saved = store.get_asset(avatar.id).await.unwrap();
        assert!(saved.description.dependencies.is_empty());

        std::fs::remove_dir_all(data_dir).unwrap();
    }
}
