//! 同じ保存先を再度開いた場合にも、ライブラリ単位で処理を直列化する。
use anyhow::{Result, ensure};
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    sync::{Arc, LazyLock, Mutex, Weak},
};
use uuid::Uuid;

#[derive(Debug)]
pub(crate) struct Running;

impl std::fmt::Display for Running {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("本体の停止を確認できないため書き込みを保留しました")
    }
}
impl std::error::Error for Running {}

pub(crate) fn permit_write(running: Option<bool>, allow: bool) -> Result<()> {
    ensure!(
        running == Some(false) || (running == Some(true) && allow),
        Running
    );
    Ok(())
}

#[cfg(windows)]
fn multiple_links(path: &Path, _: &std::fs::Metadata) -> std::io::Result<bool> {
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    use windows_sys::Win32::Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, FILE_FLAG_OPEN_REPARSE_POINT, GetFileInformationByHandle,
    };
    let file = std::fs::File::options()
        .access_mode(0)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: file は呼び出しの間有効であり、info は対応する出力構造体。
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(info.nNumberOfLinks > 1)
}

#[cfg(unix)]
fn multiple_links(_: &Path, meta: &std::fs::Metadata) -> std::io::Result<bool> {
    use std::os::unix::fs::MetadataExt;
    Ok(meta.nlink() > 1)
}

#[cfg(windows)]
fn has_windows_short_name_marker(path: &Path) -> bool {
    path.to_string_lossy().contains('~')
}

#[cfg(windows)]
fn win32_get_long_path_name(path: &Path) -> Option<PathBuf> {
    use std::ffi::OsString;
    use std::os::windows::ffi::{OsStrExt, OsStringExt};

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetLongPathNameW(
            lpsz_short_path: *const u16,
            lpsz_long_path: *mut u16,
            cch_buffer: u32,
        ) -> u32;
    }

    let mut wide: Vec<u16> = path.as_os_str().encode_wide().collect();
    if wide.is_empty() || wide.contains(&0) {
        return None;
    }
    wide.push(0);

    // SAFETY: `wide` は NUL 終端 UTF-16 パス。サイズ照会呼び出しでは出力ポインタ null・長 0 が仕様。
    let needed = unsafe { GetLongPathNameW(wide.as_ptr(), std::ptr::null_mut(), 0) };
    if needed == 0 {
        return None;
    }
    let mut buf = vec![0u16; needed as usize];
    // SAFETY: `buf` は `needed` 要素を確保済みであり、戻り値は NUL を除く書き出し要素数。
    let written = unsafe { GetLongPathNameW(wide.as_ptr(), buf.as_mut_ptr(), needed) };
    if written == 0 || written >= needed {
        return None;
    }
    Some(PathBuf::from(OsString::from_wide(&buf[..written as usize])))
}

/// Windows の 8.3 短縮名（例: `RUNNER~1`）をリパースポイント非解決のまま長いパス名へ展開する。
/// `..` や `.` を含むパスは一切展開せず `None` を返し、未作成の末尾コンポーネントはそのまま保持する。
#[cfg(windows)]
fn expand_short_path_preserving_tail(path: &Path) -> Option<PathBuf> {
    use std::path::Component;

    let norm = crate::safe_path::normalize_os_local_path(path.to_path_buf());
    if norm
        .components()
        .any(|c| matches!(c, Component::ParentDir | Component::CurDir))
    {
        return None;
    }

    let mut existing = norm.as_path();
    let mut tail: Vec<std::ffi::OsString> = Vec::new();
    while existing.symlink_metadata().is_err() {
        let name = existing.file_name()?.to_os_string();
        tail.push(name);
        existing = existing.parent()?;
    }

    let mut expanded = win32_get_long_path_name(existing)?;
    for part in tail.into_iter().rev() {
        expanded.push(part);
    }
    Some(expanded)
}

/// 基点は設定・承認済みのディレクトリ。未作成の末尾も親参照なしで検証する。
pub(crate) fn check_path(base: &Path, path: &Path) -> Result<()> {
    use std::{io::ErrorKind, path::Component};
    const INVALID: &str = "許可された保存先の範囲外です";
    #[cfg(windows)]
    let (mut current, suffix) =
        if let Some(suffix) = crate::safe_path::strip_prefix_case_insensitive(path, base) {
            (base.to_path_buf(), suffix)
        } else if has_windows_short_name_marker(base) || has_windows_short_name_marker(path) {
            let long_base = expand_short_path_preserving_tail(base)
                .ok_or_else(|| anyhow::anyhow!(INVALID))?;
            let long_path = expand_short_path_preserving_tail(path)
                .ok_or_else(|| anyhow::anyhow!(INVALID))?;
            let suffix = crate::safe_path::strip_prefix_case_insensitive(&long_path, &long_base)
                .ok_or_else(|| anyhow::anyhow!(INVALID))?;
            (long_base, suffix)
        } else {
            anyhow::bail!(INVALID);
        };
    #[cfg(not(windows))]
    let (mut current, suffix) = (
        base.to_path_buf(),
        path.strip_prefix(base)
            .map_err(|_| anyhow::anyhow!(INVALID))?
            .to_path_buf(),
    );
    for part in std::iter::once(None).chain(suffix.components().map(Some)) {
        if let Some(component) = part {
            let Component::Normal(name) = component else {
                anyhow::bail!(INVALID)
            };
            ensure!(!name.to_string_lossy().contains(':'), INVALID);
            current.push(name);
        }
        let meta = match current.symlink_metadata() {
            Err(err) if err.kind() == ErrorKind::NotFound => continue,
            other => other?,
        };
        #[cfg(windows)]
        ensure!(
            !crate::safe_path::is_disallowed_reparse_point(&current, &meta),
            INVALID
        );
        #[cfg(not(windows))]
        ensure!(!meta.is_symlink(), INVALID);
        ensure!(
            meta.is_dir() || (meta.is_file() && !multiple_links(&current, &meta)?),
            INVALID
        );
    }
    Ok(())
}

type LibraryLocks = HashMap<PathBuf, Weak<Mutex<()>>>;
static LOCKS: LazyLock<Mutex<LibraryLocks>> = LazyLock::new(Mutex::default);

pub fn library_lock(path: &Path) -> Result<Arc<Mutex<()>>> {
    let key = crate::resolve(path)?;
    let mut locks = LOCKS.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(lock) = locks.get(&key).and_then(Weak::upgrade) {
        return Ok(lock);
    }
    locks.retain(|_, lock| lock.strong_count() > 0);
    let lock = Arc::new(Mutex::new(()));
    locks.insert(key, Arc::downgrade(&lock));
    Ok(lock)
}

pub fn validate_header(raw: &Value, filename: &str) -> Result<()> {
    ensure!(
        raw["version"].as_u64() == Some(3) && raw["data"].is_array(),
        "Unsupported metadata: {filename}"
    );
    Ok(())
}

fn strings(items: &Value) -> bool {
    items
        .as_array()
        .is_some_and(|items| items.iter().all(Value::is_string))
}

fn uuid(value: &Value) -> Option<Uuid> {
    Uuid::parse_str(value.as_str()?).ok()
}

// 書き込みや復元前の厳密な検証用。閲覧時は旧レコードの項目不足を許容する。
pub fn validate(raw: &Value, filename: &str) -> Result<()> {
    validate_header(raw, filename)?;
    let mut seen = HashSet::new();
    let items = raw["data"]
        .as_array()
        .ok_or_else(|| anyhow::anyhow!("Invalid metadata array: {filename}"))?;
    for item in items {
        let desc = &item["description"];
        ensure!(
            uuid(&item["id"]).is_some_and(|id| seen.insert(id))
                && desc["name"].is_string()
                && desc["creator"].is_string()
                && strings(&desc["tags"])
                && desc["dependencies"]
                    .as_array()
                    .is_some_and(|deps| deps.iter().all(|id| uuid(id).is_some()))
                && desc["createdAt"].is_i64()
                && ["memo", "imageFilename"]
                    .iter()
                    .all(|&key| desc[key].is_null() || desc[key].is_string())
                && (desc["boothItemId"].is_null() || desc["boothItemId"].is_u64())
                && (desc["publishedAt"].is_null() || desc["publishedAt"].is_i64())
                && (filename == "avatars.json" || item["category"].is_string())
                && (filename != "avatarWearables.json" || strings(&item["supportedAvatars"])),
            "Invalid v3 record: {filename}"
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn unknown_or_disallowed_running_state_cannot_write() {
        for (running, allow, ok) in [
            (None, false, false),
            (None, true, false),
            (Some(true), false, false),
            (Some(true), true, true),
            (Some(false), false, true),
            (Some(false), true, true),
        ] {
            assert_eq!(super::permit_write(running, allow).is_ok(), ok);
        }
    }

    #[test]
    fn no_parent_or_hard_link() -> anyhow::Result<()> {
        let tmp = tempfile::tempdir()?;
        let base = tmp.path();
        let file = base.join("origin");
        std::fs::write(&file, "test")?;
        super::check_path(base, &file)?;
        std::fs::hard_link(&file, base.join("link"))?;
        assert!(super::check_path(base, &file).is_err());
        assert!(super::check_path(base, &base.join("none/../outside")).is_err());
        Ok(())
    }

    #[cfg(windows)]
    #[test]
    fn windows_short_and_long_paths_match_without_allowing_traversal() -> anyhow::Result<()> {
        use std::ffi::OsString;
        use std::os::windows::ffi::{OsStrExt, OsStringExt};

        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn GetShortPathNameW(
                lpsz_long_path: *const u16,
                lpsz_short_path: *mut u16,
                cch_buffer: u32,
            ) -> u32;
        }

        fn to_short(path: &Path) -> Option<PathBuf> {
            let mut wide: Vec<u16> = path.as_os_str().encode_wide().collect();
            wide.push(0);
            let needed = unsafe { GetShortPathNameW(wide.as_ptr(), std::ptr::null_mut(), 0) };
            if needed == 0 {
                return None;
            }
            let mut buf = vec![0u16; needed as usize];
            let written = unsafe { GetShortPathNameW(wide.as_ptr(), buf.as_mut_ptr(), needed) };
            if written == 0 || written >= needed {
                return None;
            }
            Some(PathBuf::from(OsString::from_wide(&buf[..written as usize])))
        }

        let tmp = tempfile::tempdir()?;
        let base = tmp.path().join("Long Library Directory Name");
        let outside = tmp.path().join("Outside Directory Name");
        std::fs::create_dir_all(&base)?;
        std::fs::create_dir_all(&outside)?;
        let long_base = dunce::canonicalize(&base)?;
        let file = long_base.join("avatar.fbx");
        std::fs::write(&file, b"fbx")?;
        let outside_file = dunce::canonicalize(&outside)?.join("secret.txt");
        std::fs::write(&outside_file, b"secret")?;

        let short_base = to_short(&long_base).unwrap_or_else(|| long_base.clone());
        let short_file = to_short(&file).unwrap_or_else(|| file.clone());
        let short_outside = to_short(&outside_file).unwrap_or_else(|| outside_file.clone());

        super::check_path(&long_base, &short_file)?;
        super::check_path(&short_base, &file)?;
        super::check_path(&long_base, &short_base.join("future").join("item.txt"))?;
        assert!(super::check_path(&long_base, &short_base.join("none/../outside")).is_err());
        assert!(super::check_path(&long_base, &short_outside).is_err());
        Ok(())
    }

    use super::*;
    use serde_json::json;

    #[test]
    fn concurrent_handles_share_one_lock() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let a = library_lock(tmp.path())?;
        let b = library_lock(&tmp.path().join("."))?;
        let _guard = a.lock().unwrap();
        assert!(b.try_lock().is_err());
        Ok(())
    }

    #[test]
    fn validate_rejects_non_array_data_without_panicking() {
        let bad = json!({"version": 3, "data": {"unexpected": true}});
        assert!(validate(&bad, "avatars.json").is_err());
    }

    #[test]
    fn strict_record_checks() -> Result<()> {
        let item = json!({
            "id":"12345678-90ab-cdef-1234-567890abcdef",
            "description":{"name":"A","creator":"B","tags":[],"dependencies":[],
                "createdAt": i64::MIN, "boothItemId": u64::MAX}
        });
        let mut raw = json!({"version":3,"data":[item]});
        validate(&raw, "avatars.json")?;
        assert!(validate(&raw, "avatarWearables.json").is_err());
        raw["data"][0]["category"] = json!("服");
        raw["data"][0]["supportedAvatars"] = json!(["A"]);
        validate(&raw, "avatarWearables.json")?;
        raw["data"][0]["description"]["createdAt"] = json!(true);
        assert!(validate(&raw, "avatars.json").is_err());
        let duplicates = json!({"version":3,"data":[item, item]});
        assert!(validate(&duplicates, "avatars.json").is_err());
        Ok(())
    }
}
