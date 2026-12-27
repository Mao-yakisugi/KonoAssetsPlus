use std::{
    path::{Component, Path, PathBuf, Prefix},
    sync::Arc,
};

use model::preference::PreferenceStore;
use storage::asset_storage::AssetStorage;
use tauri::{AppHandle, State, async_runtime::Mutex};

fn is_windows_reserved_name(name: &str) -> bool {
    let stem = name
        .split('.')
        .next()
        .unwrap_or(name)
        .trim_end_matches([' ', '.']);
    matches!(
        stem.to_ascii_uppercase().as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

fn normalize_for_file_manager(path: PathBuf) -> PathBuf {
    #[cfg(windows)]
    {
        crate::safe_path::normalize_os_local_path(path)
    }
    #[cfg(not(windows))]
    {
        path
    }
}

fn resolve_managed_dir(data_dir: &Path, id: &str) -> Result<PathBuf, String> {
    if id.is_empty()
        || id.contains('\0')
        || id.contains('/')
        || id.contains('\\')
        || id.contains(':')
        || id.ends_with('.')
        || id.ends_with(' ')
    {
        return Err("Invalid asset id".to_string());
    }
    let mut components = Path::new(id).components();
    match (components.next(), components.next()) {
        (Some(Component::Normal(seg)), None) if seg == id => {}
        _ => return Err("Invalid asset id".to_string()),
    }
    if is_windows_reserved_name(id) {
        return Err("Invalid asset id".to_string());
    }

    let base_dir = data_dir.join("data");
    let canonical_base = base_dir
        .canonicalize()
        .map_err(|e| format!("Failed to resolve managed data directory: {e}"))?;
    let canonical_target = base_dir
        .join(id)
        .canonicalize()
        .map_err(|e| format!("Failed to resolve managed asset directory: {e}"))?;

    if !canonical_target.starts_with(&canonical_base) || canonical_target == canonical_base {
        return Err("Resolved path escapes managed data directory".to_string());
    }
    Ok(normalize_for_file_manager(canonical_target))
}

#[tauri::command]
#[specta::specta]
pub async fn open_managed_dir(
    basic_store: State<'_, Arc<Mutex<AssetStorage>>>,
    id: String,
) -> Result<(), String> {
    let data_dir = basic_store.lock().await.data_dir();
    let path = resolve_managed_dir(&data_dir, &id)?;

    file::open_in_file_manager(&path)
}

#[tauri::command]
#[specta::specta]
pub async fn open_data_dir(
    pref_store: State<'_, Arc<Mutex<PreferenceStore>>>,
) -> Result<(), String> {
    let path = normalize_for_file_manager(pref_store.lock().await.data_dir_path.clone());
    file::open_in_file_manager(&path)
}

#[tauri::command]
#[specta::specta]
pub async fn open_metadata_dir(
    pref_store: State<'_, Arc<Mutex<PreferenceStore>>>,
) -> Result<(), String> {
    let path = normalize_for_file_manager(pref_store.lock().await.data_dir_path.join("metadata"));
    file::open_in_file_manager(&path)
}

#[tauri::command]
#[specta::specta]
pub async fn open_asset_data_dir(
    pref_store: State<'_, Arc<Mutex<PreferenceStore>>>,
) -> Result<(), String> {
    let path = normalize_for_file_manager(pref_store.lock().await.data_dir_path.join("data"));
    file::open_in_file_manager(&path)
}

#[tauri::command]
#[specta::specta]
pub fn open_app_dir(handle: State<'_, AppHandle>) -> Result<(), String> {
    let path = crate::app_paths::local_data_dir(&handle)
        .map_err(|e| format!("Unable to get app dir: {}", e))?;
    file::open_in_file_manager(&path)
}

fn is_disallowed_prefix(path: &Path) -> bool {
    path.components().any(|c| {
        matches!(
            c,
            Component::Prefix(p) if matches!(
                p.kind(),
                Prefix::UNC(_, _) | Prefix::VerbatimUNC(_, _) | Prefix::DeviceNS(_)
            )
        )
    })
}

fn validate_open_file_path(path: &Path, allowed_roots: &[PathBuf]) -> Result<PathBuf, String> {
    let raw = path
        .to_str()
        .ok_or_else(|| "Path must be valid UTF-8".to_string())?;
    if raw.is_empty() || raw.contains('\0') {
        return Err("Invalid file path".to_string());
    }
    if raw.starts_with(r"\\")
        || raw.starts_with("//")
        || raw.starts_with(r"\/")
        || raw.starts_with(r"/\")
        || is_disallowed_prefix(path)
    {
        return Err("UNC and device paths are not allowed".to_string());
    }
    if path.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err("Parent directory traversal is not allowed".to_string());
    }

    let canonical_target = path
        .canonicalize()
        .map_err(|e| format!("Failed to resolve target path: {e}"))?;
    if is_disallowed_prefix(&canonical_target) {
        return Err("Resolved UNC or device path is not allowed".to_string());
    }

    let canonical_roots: Vec<PathBuf> = allowed_roots
        .iter()
        .filter_map(|root| root.canonicalize().ok())
        .filter(|root| !is_disallowed_prefix(root))
        .collect();
    if !canonical_roots
        .iter()
        .any(|root| canonical_target.starts_with(root))
    {
        return Err("Target path is outside allowed data directories".to_string());
    }
    Ok(normalize_for_file_manager(canonical_target))
}

#[tauri::command]
#[specta::specta]
pub async fn open_file_in_file_manager(
    pref_store: State<'_, Arc<Mutex<PreferenceStore>>>,
    basic_store: State<'_, Arc<Mutex<AssetStorage>>>,
    path: PathBuf,
) -> Result<(), String> {
    let pref_dir = pref_store.lock().await.data_dir_path.clone();
    let storage_dir = basic_store.lock().await.data_dir();
    let canonical = validate_open_file_path(&path, &[pref_dir, storage_dir])?;
    file::open_in_file_manager(&canonical)
}

#[tauri::command]
#[specta::specta]
pub async fn open_logs_dir(handle: State<'_, AppHandle>) -> Result<(), String> {
    let path =
        crate::app_paths::log_dir(&handle).map_err(|e| format!("Unable to get log dir: {}", e))?;
    file::open_in_file_manager(&path)
}

#[cfg(test)]
mod tests {
    use super::{normalize_for_file_manager, resolve_managed_dir, validate_open_file_path};
    use std::{fs, path::Path};

    #[test]
    fn resolves_valid_managed_dir() {
        let tmp = std::env::temp_dir().join(format!("konoasset_open_ok_{}", std::process::id()));
        let asset_dir = tmp.join("data").join("asset-123_abc");
        fs::create_dir_all(&asset_dir).expect("create asset dir");
        let resolved = resolve_managed_dir(&tmp, "asset-123_abc").expect("valid dir");
        assert_eq!(
            resolved,
            normalize_for_file_manager(asset_dir.canonicalize().expect("canonicalize"))
        );
        #[cfg(windows)]
        assert!(
            !resolved.to_string_lossy().starts_with(r"\\?\"),
            "Windows Explorer path must not retain verbatim prefix: {}",
            resolved.display()
        );
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn rejects_invalid_or_traversal_ids() {
        let tmp = std::env::temp_dir().join(format!("konoasset_open_bad_{}", std::process::id()));
        fs::create_dir_all(tmp.join("data")).expect("create data dir");
        for bad in [
            "",
            ".",
            "..",
            "../secret",
            "a/b",
            "a\\b",
            "/etc/passwd",
            "C:\\Windows",
            "C:foo",
            "foo\0bar",
            "CON",
            "con.txt",
            "NUL",
            "COM1",
            "lpt9.dir",
            "foo ",
            "foo.",
            "nonexistent-id",
        ] {
            assert!(resolve_managed_dir(&tmp, bad).is_err(), "id={bad:?}");
        }
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn open_file_allows_paths_inside_allowed_root_and_rejects_unsafe_or_outside_paths() {
        let tmp = std::env::temp_dir().join(format!("konoasset_open_file_{}", std::process::id()));
        let allowed = tmp.join("library");
        let nested_file = allowed.join("data").join("asset-1").join("item.unitypackage");
        let outside_file = tmp.join("outside.txt");
        fs::create_dir_all(nested_file.parent().expect("parent")).expect("create nested dir");
        fs::write(&nested_file, b"ok").expect("write nested");
        fs::write(&outside_file, b"no").expect("write outside");

        let roots = vec![allowed.clone()];
        let resolved_allowed = validate_open_file_path(&allowed, &roots).expect("allowed root");
        assert_eq!(
            resolved_allowed,
            normalize_for_file_manager(allowed.canonicalize().expect("canonical root"))
        );
        let resolved_nested = validate_open_file_path(&nested_file, &roots).expect("nested file");
        assert_eq!(
            resolved_nested,
            normalize_for_file_manager(nested_file.canonicalize().expect("canonical nested"))
        );
        #[cfg(windows)]
        {
            assert!(
                !resolved_allowed.to_string_lossy().starts_with(r"\\?\"),
                "resolved allowed dir must strip verbatim prefix: {}",
                resolved_allowed.display()
            );
            assert!(
                !resolved_nested.to_string_lossy().starts_with(r"\\?\"),
                "resolved nested file must strip verbatim prefix: {}",
                resolved_nested.display()
            );
            let verbatim_input = nested_file.canonicalize().expect("canonical nested");
            assert!(
                validate_open_file_path(&verbatim_input, &roots).is_err(),
                "raw verbatim input from external caller must remain rejected"
            );
        }

        // 親ディレクトリ参照・UNC/デバイスパス・ヌル文字・許可外パス・存在しないパスをすべて拒否
        let traversal = allowed.join("..").join("outside.txt");
        assert!(validate_open_file_path(&traversal, &roots).is_err());
        assert!(validate_open_file_path(&outside_file, &roots).is_err());
        assert!(validate_open_file_path(&allowed.join("missing.file"), &roots).is_err());
        for bad in [
            "",
            "foo\0bar",
            r"\\evil-server\share\file.txt",
            "//evil-server/share/file.txt",
            r"\/evil-server\share\file.txt",
            r"/\evil-server\share\file.txt",
            r"\\?\UNC\evil-server\share\file.txt",
            r"\\.\PhysicalDrive0",
        ] {
            assert!(
                validate_open_file_path(Path::new(bad), &roots).is_err(),
                "expected rejection for {bad:?}"
            );
        }

        let _ = fs::remove_dir_all(&tmp);
    }
}
