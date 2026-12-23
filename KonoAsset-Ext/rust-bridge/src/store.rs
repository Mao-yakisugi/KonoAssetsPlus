//! 本体のメタデータを検証し、保存直前に読み込み元と照合する。
use crate::protection::{check_path, validate};
use crate::protection::{library_lock, validate_header};
use anyhow::{Context, Result, ensure};
use serde_json::Value;
use std::{fs, io::ErrorKind, path::Path};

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
    pub(crate) fn rollback_raw(&self, kind: &str, snapshot: &Snapshot) -> Result<()> {
        use std::io::Write;
        let root = &self.library_root;
        let lock = library_lock(root)?;
        let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
        self.check_write(false)?;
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
        self.check_write(false)?;
        check_path(root, &path)?;
        ensure!(
            fs::read(&path)? == expected,
            "外部で変更されたため復旧を中止しました"
        );
        if let Some(file) = restore {
            file.persist(path)?;
        } else {
            fs::remove_file(path)?;
        }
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
            tmp.persist(path)?;
        } else {
            tmp.persist_noclobber(path)?;
        }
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
    visit_assets(root, |kind, mut asset| {
        asset["assetType"] = Value::from(kind);
        assets.push(asset);
    })?;
    Ok(assets)
}

/// 集計だけを行う場合は、ファイルをまたいでメタデータを保持しない。
pub(crate) fn visit_assets(root: &Path, mut visit: impl FnMut(&str, Value)) -> Result<()> {
    let lock = library_lock(root)?;
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    for (kind, filename) in ASSET_TYPE_FILES {
        let path = root.join("metadata").join(filename);
        check_path(root, &path)?;
        let bytes = match fs::read(path) {
            Err(e) if e.kind() == ErrorKind::NotFound => continue,
            result => result.with_context(|| format!("読み込めません {filename}"))?,
        };
        let mut raw: Value = serde_json::from_slice(&bytes)
            .with_context(|| format!("JSON が不正です {filename}"))?;
        validate_header(&raw, filename)?;
        for asset in raw["data"].as_array_mut().unwrap().drain(..) {
            ensure!(asset.is_object(), "レコードが不正です {filename}");
            visit(kind, asset);
        }
    }
    Ok(())
}

#[cfg(windows)]
pub fn is_konoasset_running() -> Option<bool> {
    #[cfg(test)]
    if std::env::var_os("KAP_MOCK_STOPPED").is_some() {
        return Some(false);
    }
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
pub fn is_konoasset_running() -> Option<bool> {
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
}
