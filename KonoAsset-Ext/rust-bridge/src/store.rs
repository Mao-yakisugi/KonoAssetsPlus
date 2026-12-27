//! 本体のメタデータを検証し、保存直前に読み込み元と照合する。
use crate::protection::{check_path, library_lock, validate, validate_header};
use anyhow::{Context, Result, ensure};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
    sync::{Arc, LazyLock, Mutex},
    time::SystemTime,
};

const MAX_CACHE_BYTES: usize = 16 * 1024 * 1024;
const MAX_CACHE_FILES: usize = 64;

struct CachedFile {
    len: u64,
    modified: Option<SystemTime>,
    sha256: [u8; 32],
    assets: Arc<Vec<Value>>,
}

#[derive(Default)]
struct ReadCache {
    total_bytes: usize,
    entries: HashMap<PathBuf, CachedFile>,
}

impl ReadCache {
    fn remove(&mut self, path: &Path) {
        if let Some(old) = self.entries.remove(path) {
            self.total_bytes = self.total_bytes.saturating_sub(old.len as usize);
        }
    }

    fn insert(&mut self, path: PathBuf, entry: CachedFile) {
        self.remove(&path);
        let size = entry.len as usize;
        if size > MAX_CACHE_BYTES {
            return;
        }
        if self.entries.len() >= MAX_CACHE_FILES || self.total_bytes + size > MAX_CACHE_BYTES {
            self.entries.clear();
            self.total_bytes = 0;
        }
        self.total_bytes += size;
        self.entries.insert(path, entry);
    }
}

static READ_CACHE: LazyLock<Mutex<ReadCache>> = LazyLock::new(|| Mutex::new(ReadCache::default()));

fn invalidate_cache(path: &Path) {
    READ_CACHE
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(path);
}

pub(crate) struct Snapshot {
    pub data: Value,
    source: Option<Vec<u8>>,
}

fn metadata_file(root: &Path, kind: &str) -> Result<(&'static str, std::path::PathBuf)> {
    let filename = ASSET_TYPE_FILES
        .iter()
        .find(|(name, _)| *name == kind)
        .context("未対応のアセット種別です")?
        .1;
    let path = root.join("metadata").join(filename);
    check_path(root, &path)?;
    Ok((filename, path))
}

fn read_source(path: &Path) -> Result<Option<Vec<u8>>> {
    match fs::read(path) {
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        result => Ok(Some(result?)),
    }
}

pub(crate) fn load_raw(root: &Path, kind: &str) -> Result<Snapshot> {
    let (name, path) = metadata_file(root, kind)?;
    let source = read_source(&path)?;
    let data = match &source {
        Some(bytes) => serde_json::from_slice(bytes)?,
        None => serde_json::json!({"version":3,"data":[]}),
    };
    validate_header(&data, name)?;
    Ok(Snapshot { data, source })
}

impl crate::Context {
    // SQLite の確定が失敗したときだけ、今回保存したバイト列と一致する場合に復旧する。
    pub(crate) fn rollback_raw(
        &self,
        kind: &str,
        snapshot: &Snapshot,
        allow_if_running: bool,
    ) -> Result<()> {
        use std::io::Write;
        let root = &self.library_root;
        let lock = library_lock(root)?;
        let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
        self.check_write(allow_if_running)?;
        let (_, path) = metadata_file(root, kind)?;
        let mut expected = serde_json::to_vec_pretty(&snapshot.data)?;
        expected.push(b'\n');
        let restore = if let Some(source) = &snapshot.source {
            let mut file =
                tempfile::NamedTempFile::new_in(path.parent().context("保存先が不正です")?)?;
            file.write_all(source)?;
            file.as_file().sync_all()?;
            Some(file)
        } else {
            None
        };
        self.check_write(allow_if_running)?;
        check_path(root, &path)?;
        ensure!(
            fs::read(&path)? == expected,
            "外部で変更されたため復旧を中止しました"
        );
        if let Some(file) = restore {
            file.persist(&path)?;
        } else {
            fs::remove_file(&path)?;
        }
        invalidate_cache(&path);
        Ok(())
    }

    pub(crate) fn save_raw(
        &self,
        kind: &str,
        snapshot: &Snapshot,
        reason: &str,
        allow: bool,
        create_backup: bool,
    ) -> Result<Value> {
        use std::io::Write;
        let root = &self.library_root;
        let lock = library_lock(root)?;
        let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
        self.check_write(allow)?;
        let (name, path) = metadata_file(root, kind)?;
        let current = load_raw(root, kind)?;
        validate(&current.data, name)?;
        ensure!(
            current.source == snapshot.source,
            "外部で変更されました。再読み込みしてください"
        );
        drop(current);
        validate(&snapshot.data, name)?;
        let info = if create_backup {
            crate::storage::create_backup(self, reason, true)?
        } else {
            Value::Null
        };
        let parent = path.parent().context("保存先が不正です")?;
        fs::create_dir_all(parent)?;
        check_path(root, &path)?;
        let mut tmp = tempfile::NamedTempFile::new_in(parent)?;
        serde_json::to_writer_pretty(&mut tmp, &snapshot.data)?;
        tmp.write_all(b"\n")?;
        tmp.as_file().sync_all()?;
        self.check_write(allow)?;
        check_path(root, &path)?;
        ensure!(
            read_source(&path)? == snapshot.source,
            "保存中に外部で変更されました"
        );
        if snapshot.source.is_some() {
            tmp.persist(&path)?;
        } else {
            tmp.persist_noclobber(&path)?;
        }
        invalidate_cache(&path);
        Ok(info)
    }
}

pub const ASSET_TYPE_FILES: [(&str, &str); 4] = [
    ("Avatar", "avatars.json"),
    ("AvatarWearable", "avatarWearables.json"),
    ("WorldObject", "worldObjects.json"),
    ("OtherAsset", "otherAssets.json"),
];

pub fn list_all_assets(root: &Path) -> Result<Vec<Value>> {
    let mut assets = Vec::new();
    visit_assets_ref(root, |kind, asset| {
        let mut copy = asset.clone();
        copy["assetType"] = Value::from(kind);
        assets.push(copy);
    })?;
    Ok(assets)
}

fn load_cached_assets(path: &Path, filename: &str) -> Result<Option<Arc<Vec<Value>>>> {
    let bytes = match fs::read(path) {
        Err(e) if e.kind() == ErrorKind::NotFound => {
            invalidate_cache(path);
            return Ok(None);
        }
        result => result.with_context(|| format!("読み込めません {filename}"))?,
    };
    let len = bytes.len() as u64;
    let modified = fs::metadata(path).ok().and_then(|m| m.modified().ok());
    let sha256: [u8; 32] = Sha256::digest(&bytes).into();
    if let Some(cached) = READ_CACHE
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .entries
        .get(path)
        .filter(|entry| entry.len == len && entry.modified == modified && entry.sha256 == sha256)
        .map(|entry| Arc::clone(&entry.assets))
    {
        return Ok(Some(cached));
    }
    let mut raw: Value =
        serde_json::from_slice(&bytes).with_context(|| format!("JSON が不正です {filename}"))?;
    validate_header(&raw, filename)?;
    let assets: Vec<Value> = raw["data"]
        .as_array_mut()
        .ok_or_else(|| anyhow::anyhow!("データ配列が不正です {filename}"))?
        .drain(..)
        .map(|asset| {
            ensure!(asset.is_object(), "レコードが不正です {filename}");
            Ok(asset)
        })
        .collect::<Result<_>>()?;
    let assets = Arc::new(assets);
    if bytes.len() <= MAX_CACHE_BYTES {
        READ_CACHE.lock().unwrap_or_else(|e| e.into_inner()).insert(
            path.to_path_buf(),
            CachedFile {
                len,
                modified,
                sha256,
                assets: Arc::clone(&assets),
            },
        );
    } else {
        invalidate_cache(path);
    }
    Ok(Some(assets))
}

/// 参照のみで走査する（外部変更は SHA-256 で即時検知）。
/// 書き込みパスはキャッシュを一切使用しない。
pub(crate) fn visit_assets_ref(root: &Path, mut visit: impl FnMut(&str, &Value)) -> Result<()> {
    let lock = library_lock(root)?;
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    for (kind, filename) in ASSET_TYPE_FILES {
        let path = root.join("metadata").join(filename);
        check_path(root, &path)?;
        if let Some(assets) = load_cached_assets(&path, filename)? {
            for asset in assets.iter() {
                visit(kind, asset);
            }
        }
    }
    Ok(())
}

pub fn is_konoasset_running() -> Option<bool> {
    #[cfg(test)]
    {
        if std::env::var_os("KAP_MOCK_RUNNING").is_some() {
            return Some(true);
        }
        if std::env::var_os("KAP_MOCK_STOPPED").is_some() {
            return Some(false);
        }
    }
    detect_konoasset_running()
}

#[cfg(windows)]
fn detect_konoasset_running() -> Option<bool> {
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use windows_sys::Win32::{
        Foundation::{ERROR_NO_MORE_FILES, GetLastError, INVALID_HANDLE_VALUE},
        System::Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
            TH32CS_SNAPPROCESS,
        },
    };
    const NAMES: [&str; 5] = [
        "konoasset.exe",
        "konoasset+plus.exe",
        "konoassets+plus.exe",
        "konoassets-plus.exe",
        "konoasset-plus.exe",
    ];
    // SAFETY: 有効なスナップショットのみを OwnedHandle に渡し、列挙中は保持する。
    // Win32 の仕様に従い構造体サイズを設定し、名前の読み取りは配列内に限る。
    unsafe {
        let handle = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if handle == INVALID_HANDLE_VALUE {
            return None;
        }
        let snapshot = OwnedHandle::from_raw_handle(handle);
        let mut entry = PROCESSENTRY32W {
            dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        if Process32FirstW(snapshot.as_raw_handle(), &mut entry) == 0 {
            return None;
        }
        let mut system = false;
        loop {
            system |= entry.th32ProcessID == 4;
            let end = entry.szExeFile.iter().position(|&c| c == 0)?;
            let name = String::from_utf16_lossy(&entry.szExeFile[..end]);
            if NAMES.iter().any(|s| name.eq_ignore_ascii_case(s)) {
                return Some(true);
            }
            if Process32NextW(snapshot.as_raw_handle(), &mut entry) == 0 {
                return (GetLastError() == ERROR_NO_MORE_FILES && system).then_some(false);
            }
        }
    }
}

#[cfg(not(windows))]
fn detect_konoasset_running() -> Option<bool> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn read_only_with_unknown_fields_and_missing_files() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let metadata = dir.path().join("metadata");
        assert!(list_all_assets(dir.path())?.is_empty());
        assert!(!metadata.exists());
        fs::create_dir(&metadata)?;
        let bytes = br#"{"version":3,"data":[{"assetType":"ignored","extra":{"x":1}}]}"#;
        for (_, name) in ASSET_TYPE_FILES {
            fs::write(metadata.join(name), bytes)?;
        }
        let assets = list_all_assets(dir.path())?;
        assert_eq!(assets.len(), 4);
        for (asset, (kind, name)) in assets.iter().zip(ASSET_TYPE_FILES) {
            assert_eq!(*asset, json!({"assetType":kind,"extra":{"x":1}}));
            assert_eq!(fs::read(metadata.join(name))?, bytes);
        }
        for bad in [
            json!({"version":4,"data":[]}),
            json!({"version":3,"data":[null]}),
        ] {
            fs::write(metadata.join("avatars.json"), bad.to_string())?;
            assert!(list_all_assets(dir.path()).is_err());
        }
        Ok(())
    }

    #[test]
    fn cache_detects_single_byte_change_with_same_size_and_mtime() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let metadata = dir.path().join("metadata");
        fs::create_dir(&metadata)?;
        let file_path = metadata.join("avatars.json");
        let original = br#"{"version":3,"data":[{"id":"a1","description":{"name":"Alpha"}}]}"#;
        fs::write(&file_path, original)?;
        let fixed_mtime = fs::metadata(&file_path)?.modified()?;

        // Warm cache
        let first = list_all_assets(dir.path())?;
        assert_eq!(first.len(), 1);
        assert_eq!(first[0]["description"]["name"], "Alpha");

        // Overwrite with exact same byte length and restore exact same mtime
        let modified = br#"{"version":3,"data":[{"id":"a1","description":{"name":"Bravo"}}]}"#;
        assert_eq!(original.len(), modified.len());
        let file = fs::OpenOptions::new().write(true).open(&file_path)?;
        use std::io::Write;
        (&file).write_all(modified)?;
        file.set_modified(fixed_mtime)?;
        drop(file);

        let second = list_all_assets(dir.path())?;
        assert_eq!(second.len(), 1);
        assert_eq!(second[0]["description"]["name"], "Bravo");

        // Also confirm visit_assets_ref observes the same updated data
        let mut seen = Vec::new();
        visit_assets_ref(dir.path(), |_, asset| {
            seen.push(
                asset["description"]["name"]
                    .as_str()
                    .unwrap_or_default()
                    .to_owned(),
            );
        })?;
        assert_eq!(seen, vec!["Bravo"]);
        Ok(())
    }
}
