use std::path::PathBuf;

use tauri::AppHandle;
#[cfg(not(feature = "e2e"))]
use tauri::Manager;

fn normalize_os_path(path: PathBuf) -> PathBuf {
    #[cfg(windows)]
    {
        crate::safe_path::normalize_os_local_path(path)
    }
    #[cfg(not(windows))]
    {
        path
    }
}

pub fn local_data_dir(app: &AppHandle) -> tauri::Result<PathBuf> {
    #[cfg(feature = "e2e")]
    {
        let _ = app;
        Ok(normalize_os_path(crate::e2e::root().join("app")))
    }
    #[cfg(not(feature = "e2e"))]
    app.path().app_local_data_dir().map(normalize_os_path)
}

pub fn log_dir(app: &AppHandle) -> tauri::Result<PathBuf> {
    #[cfg(feature = "e2e")]
    {
        let _ = app;
        Ok(normalize_os_path(crate::e2e::root().join("logs")))
    }
    #[cfg(not(feature = "e2e"))]
    app.path().app_log_dir().map(normalize_os_path)
}

#[cfg_attr(any(not(windows), feature = "e2e"), allow(dead_code))]
pub fn resource_dir(app: &AppHandle) -> tauri::Result<PathBuf> {
    #[cfg(feature = "e2e")]
    {
        let _ = app;
        Ok(normalize_os_path(crate::e2e::root().join("resources")))
    }
    #[cfg(not(feature = "e2e"))]
    app.path().resource_dir().map(normalize_os_path)
}
