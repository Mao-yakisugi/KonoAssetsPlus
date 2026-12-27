//! システムトレイ常駐・最小モード起動・Windows 自動起動（最小起動）を管理する。
mod autostart;
#[cfg(test)]
mod tests;

use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
    },
};

use model::preference::LanguageCode;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Window, WindowEvent};
use tauri_plugin_window_state::{StateFlags, WindowExt};
use uuid::Uuid;

#[cfg(all(windows, not(feature = "e2e")))]
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};

pub use autostart::MINIMIZED_ARG;

const TRAY_SETTINGS_FILENAME: &str = "plus_tray_settings.json";
#[cfg(all(windows, not(feature = "e2e")))]
const TRAY_ICON_ID: &str = "konoasset-plus-tray";
#[cfg(all(windows, not(feature = "e2e")))]
const TRAY_MENU_OPEN: &str = "tray_open";
#[cfg(all(windows, not(feature = "e2e")))]
const TRAY_MENU_HIDE: &str = "tray_hide";
#[cfg(all(windows, not(feature = "e2e")))]
const TRAY_MENU_QUIT: &str = "tray_quit";

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TraySettings {
    #[serde(default)]
    pub minimize_to_tray: bool,
    #[serde(default)]
    pub start_minimized: bool,
    #[serde(default)]
    pub launch_on_windows_startup: bool,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TraySettingsStatus {
    pub supported: bool,
    pub minimize_to_tray: bool,
    pub start_minimized: bool,
    pub launch_on_windows_startup: bool,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersistedTraySettings {
    #[serde(default)]
    minimize_to_tray: bool,
    #[serde(default)]
    start_minimized: bool,
}

pub struct TrayRuntimeState {
    settings_path: PathBuf,
    settings: Mutex<TraySettings>,
    window_state_flags: StateFlags,
    window_shown_once: AtomicBool,
    quitting: AtomicBool,
}

impl TrayRuntimeState {
    pub fn new(
        app_local_data_dir: &Path,
        settings: TraySettings,
        window_state_flags: StateFlags,
    ) -> Self {
        Self {
            settings_path: app_local_data_dir.join(TRAY_SETTINGS_FILENAME),
            settings: Mutex::new(settings),
            window_state_flags,
            window_shown_once: AtomicBool::new(false),
            quitting: AtomicBool::new(false),
        }
    }

    pub fn snapshot(&self) -> TraySettings {
        *self.settings.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn is_quitting(&self) -> bool {
        self.quitting.load(Ordering::Acquire)
    }
}

pub fn is_tray_supported() -> bool {
    cfg!(all(windows, not(feature = "e2e")))
}

pub fn has_minimized_arg<S: AsRef<str>>(args: &[S]) -> bool {
    args.iter().skip(1).any(|arg| arg.as_ref() == MINIMIZED_ARG)
}

/// 起動時にメインウィンドウを隠したまま（システムトレイ常駐のみ）開始すべきか判定する。
pub fn should_start_minimized<S: AsRef<str>>(
    settings: &TraySettings,
    args: &[S],
    initial_setup_required: bool,
    has_startup_deep_links: bool,
    no_ext_mode: bool,
) -> bool {
    if !is_tray_supported() || no_ext_mode || initial_setup_required || has_startup_deep_links {
        return false;
    }
    has_minimized_arg(args) || settings.start_minimized
}

#[cfg(any(test, all(windows, not(feature = "e2e"))))]
pub fn should_show_tray_icon(
    settings: &TraySettings,
    window_hidden: bool,
) -> bool {
    window_hidden
        || settings.minimize_to_tray
        || settings.start_minimized
        || settings.launch_on_windows_startup
}

pub fn load_tray_settings(app_local_data_dir: &Path) -> TraySettings {
    let persisted = read_persisted_settings(&app_local_data_dir.join(TRAY_SETTINGS_FILENAME));
    TraySettings {
        minimize_to_tray: persisted.minimize_to_tray,
        start_minimized: persisted.start_minimized,
        launch_on_windows_startup: autostart::is_windows_startup_enabled(),
    }
}

fn read_persisted_settings(path: &Path) -> PersistedTraySettings {
    let Ok(raw) = read_regular_text_file(path) else {
        return PersistedTraySettings::default();
    };
    serde_json::from_str::<PersistedTraySettings>(&raw).unwrap_or_default()
}

#[cfg(windows)]
fn is_reparse_point(path: &Path) -> bool {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            meta.file_type().is_symlink()
                || (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0
        }
        Err(_) => false,
    }
}

#[cfg(not(windows))]
fn is_reparse_point(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|meta| meta.file_type().is_symlink())
}

fn read_regular_text_file(path: &Path) -> Result<String, String> {
    if is_reparse_point(path) {
        return Err("Refusing to read symlink/reparse point tray settings".to_string());
    }
    fs::read_to_string(path).map_err(|e| e.to_string())
}

fn write_persisted_settings(path: &Path, settings: PersistedTraySettings) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "Missing tray settings directory".to_string())?;
    fs::create_dir_all(parent).map_err(|e| format!("Failed to create settings directory: {e}"))?;
    if is_reparse_point(parent) || is_reparse_point(path) {
        return Err("Refusing to write tray settings to symlink/reparse point".to_string());
    }
    let bytes = serde_json::to_vec_pretty(&settings)
        .map_err(|e| format!("Failed to serialize tray settings: {e}"))?;
    let tmp = path.with_extension(format!("json.tmp.{}", Uuid::new_v4().simple()));
    {
        let mut f = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp)
            .map_err(|e| format!("Failed to create temporary tray settings file: {e}"))?;
        f.write_all(&bytes)
            .and_then(|()| f.sync_all())
            .map_err(|e| format!("Failed to write temporary tray settings file: {e}"))?;
    }
    replace_file_atomic(&tmp, path).inspect_err(|_| {
        let _ = fs::remove_file(&tmp);
    })
}

#[cfg(windows)]
fn replace_file_atomic(src: &Path, dst: &Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    const MOVEFILE_REPLACE_EXISTING: u32 = 0x0000_0001;
    const MOVEFILE_WRITE_THROUGH: u32 = 0x0000_0008;
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn MoveFileExW(existing: *const u16, new: *const u16, flags: u32) -> i32;
    }
    let src_w: Vec<u16> = src
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let dst_w: Vec<u16> = dst
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    // SAFETY: src_w / dst_w は NUL 終端された有効な UTF-16 文字列。
    let ok = unsafe {
        MoveFileExW(
            src_w.as_ptr(),
            dst_w.as_ptr(),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
    };
    if ok != 0 {
        Ok(())
    } else {
        Err(format!(
            "Failed to replace tray settings file: {}",
            std::io::Error::last_os_error()
        ))
    }
}

#[cfg(not(windows))]
fn replace_file_atomic(src: &Path, dst: &Path) -> Result<(), String> {
    fs::rename(src, dst).map_err(|e| format!("Failed to replace tray settings file: {e}"))
}

#[cfg(all(windows, not(feature = "e2e")))]
struct TrayMenuLabels {
    open: &'static str,
    hide: &'static str,
    quit: &'static str,
}

#[cfg(all(windows, not(feature = "e2e")))]
fn tray_menu_labels(lang: &LanguageCode) -> TrayMenuLabels {
    match lang {
        LanguageCode::JaJp => TrayMenuLabels {
            open: "KonoAsset+Plus を開く",
            hide: "最小モードで隠す",
            quit: "完全終了",
        },
        LanguageCode::ZhCn => TrayMenuLabels {
            open: "打开 KonoAsset+Plus",
            hide: "隐藏到系统托盘",
            quit: "完全退出",
        },
        _ => TrayMenuLabels {
            open: "Open KonoAsset+Plus",
            hide: "Hide to Tray",
            quit: "Quit KonoAsset+Plus",
        },
    }
}

#[cfg(all(windows, not(feature = "e2e")))]
fn build_tray_menu(app: &AppHandle, lang: &LanguageCode) -> tauri::Result<Menu<tauri::Wry>> {
    let labels = tray_menu_labels(lang);
    let open_item = MenuItem::with_id(app, TRAY_MENU_OPEN, labels.open, true, None::<&str>)?;
    let hide_item = MenuItem::with_id(app, TRAY_MENU_HIDE, labels.hide, true, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, TRAY_MENU_QUIT, labels.quit, true, None::<&str>)?;
    Menu::with_items(app, &[&open_item, &hide_item, &sep, &quit_item])
}

#[cfg(all(windows, not(feature = "e2e")))]
pub fn setup_tray(
    app: &AppHandle,
    settings: &TraySettings,
    started_minimized: bool,
    lang: &LanguageCode,
) -> tauri::Result<()> {
    let menu = build_tray_menu(app, lang)?;

    let mut builder = TrayIconBuilder::with_id(TRAY_ICON_ID)
        .tooltip("KonoAsset+Plus")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            TRAY_MENU_OPEN => {
                if let Err(err) = show_and_focus_main_window(app) {
                    log::warn!("Failed to show main window from tray menu: {err}");
                }
            }
            TRAY_MENU_HIDE => {
                hide_main_window_to_tray(app);
            }
            TRAY_MENU_QUIT => {
                quit_application_gracefully(app);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                if let Err(err) = show_and_focus_main_window(tray.app_handle()) {
                    log::warn!("Failed to show main window from tray click: {err}");
                }
            }
        });

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }

    let tray = builder.build(app)?;
    let visible = should_show_tray_icon(settings, started_minimized);
    if let Err(err) = tray.set_visible(visible) {
        log::warn!("Failed to update initial tray icon visibility: {err}");
    }
    Ok(())
}

#[cfg(all(windows, not(feature = "e2e")))]
pub fn refresh_tray_menu_language(app: &AppHandle, lang: &LanguageCode) {
    let Some(tray) = app.tray_by_id(TRAY_ICON_ID) else {
        return;
    };
    match build_tray_menu(app, lang) {
        Ok(menu) => {
            if let Err(err) = tray.set_menu(Some(menu)) {
                log::warn!("Failed to refresh tray menu language: {err}");
            }
        }
        Err(err) => {
            log::warn!("Failed to build localized tray menu: {err}");
        }
    }
}

#[cfg(not(all(windows, not(feature = "e2e"))))]
pub fn setup_tray(
    _app: &AppHandle,
    _settings: &TraySettings,
    _started_minimized: bool,
    _lang: &LanguageCode,
) -> tauri::Result<()> {
    Ok(())
}

#[cfg(not(all(windows, not(feature = "e2e"))))]
pub fn refresh_tray_menu_language(_app: &AppHandle, _lang: &LanguageCode) {}

pub fn show_and_focus_main_window(app: &AppHandle) -> tauri::Result<()> {
    let window = app
        .get_webview_window("main")
        .ok_or(tauri::Error::WindowNotFound)?;

    if let Some(state) = app.try_state::<TrayRuntimeState>() {
        if !state.window_shown_once.swap(true, Ordering::AcqRel) {
            if let Err(err) = window.restore_state(state.window_state_flags) {
                log::warn!("Failed to restore window state: {err}");
            }
        }
    }

    window.show()?;
    let _ = window.unminimize();
    if let Err(err) = window.set_focus() {
        log::warn!("Failed to focus window: {err}");
    }
    sync_tray_visibility(app, false);
    Ok(())
}

pub fn hide_main_window_to_tray(app: &AppHandle) {
    sync_tray_visibility(app, true);
    if let Some(window) = app.get_webview_window("main") {
        if let Err(err) = window.hide() {
            log::warn!("Failed to hide main window to tray: {err}");
        }
    }
}

pub fn handle_window_event(window: &Window, event: &WindowEvent) {
    if window.label() != "main" {
        return;
    }
    let WindowEvent::CloseRequested { api, .. } = event else {
        return;
    };
    let app = window.app_handle();
    let Some(state) = app.try_state::<TrayRuntimeState>() else {
        return;
    };
    if state.is_quitting() {
        return;
    }
    let settings = state.snapshot();
    if settings.minimize_to_tray && is_tray_supported() {
        api.prevent_close();
        hide_main_window_to_tray(app);
    }
}

#[cfg(all(windows, not(feature = "e2e")))]
fn quit_application_gracefully(app: &AppHandle) {
    if let Some(state) = app.try_state::<TrayRuntimeState>() {
        if state.quitting.swap(true, Ordering::AcqRel) {
            return;
        }
    }
    if let Some(tray) = app.tray_by_id(TRAY_ICON_ID) {
        let _ = tray.set_visible(false);
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.hide();
    }
    let app_handle = app.clone();
    std::thread::spawn(move || {
        crate::local_bridge::shutdown_managed_bridge();
        app_handle.exit(0);
    });
}

#[cfg(all(windows, not(feature = "e2e")))]
fn sync_tray_visibility(app: &AppHandle, window_hidden: bool) {
    let Some(state) = app.try_state::<TrayRuntimeState>() else {
        return;
    };
    let settings = state.snapshot();
    if let Some(tray) = app.tray_by_id(TRAY_ICON_ID) {
        let visible = should_show_tray_icon(&settings, window_hidden);
        if let Err(err) = tray.set_visible(visible) {
            log::warn!("Failed to set tray icon visibility: {err}");
        }
    }
}

#[cfg(not(all(windows, not(feature = "e2e"))))]
fn sync_tray_visibility(_app: &AppHandle, _window_hidden: bool) {}

pub fn current_tray_settings_status(app: &AppHandle) -> TraySettingsStatus {
    if !is_tray_supported() {
        return TraySettingsStatus::default();
    }
    let mut settings = app
        .try_state::<TrayRuntimeState>()
        .map(|s| s.snapshot())
        .unwrap_or_default();
    settings.launch_on_windows_startup = autostart::is_windows_startup_enabled();
    if let Some(state) = app.try_state::<TrayRuntimeState>() {
        *state.settings.lock().unwrap_or_else(|e| e.into_inner()) = settings;
    }
    TraySettingsStatus {
        supported: true,
        minimize_to_tray: settings.minimize_to_tray,
        start_minimized: settings.start_minimized,
        launch_on_windows_startup: settings.launch_on_windows_startup,
    }
}

pub fn update_tray_settings(
    app: &AppHandle,
    next: TraySettings,
) -> Result<TraySettingsStatus, String> {
    if !is_tray_supported() {
        return Err("System tray mode is only supported on Windows".to_string());
    }
    let state = app
        .try_state::<TrayRuntimeState>()
        .ok_or_else(|| "Tray state is not initialized".to_string())?;

    // Windows 起動時自動起動レジストリを先に反映し、失敗時は設定ファイルと乖離させない。
    autostart::set_windows_startup_enabled(next.launch_on_windows_startup)?;

    let persisted = PersistedTraySettings {
        minimize_to_tray: next.minimize_to_tray,
        start_minimized: next.start_minimized,
    };
    write_persisted_settings(&state.settings_path, persisted)?;

    let applied = TraySettings {
        minimize_to_tray: next.minimize_to_tray,
        start_minimized: next.start_minimized,
        launch_on_windows_startup: autostart::is_windows_startup_enabled(),
    };
    *state.settings.lock().unwrap_or_else(|e| e.into_inner()) = applied;

    let window_hidden = app
        .get_webview_window("main")
        .and_then(|w| w.is_visible().ok())
        .is_some_and(|visible| !visible);
    sync_tray_visibility(app, window_hidden);

    Ok(TraySettingsStatus {
        supported: true,
        minimize_to_tray: applied.minimize_to_tray,
        start_minimized: applied.start_minimized,
        launch_on_windows_startup: applied.launch_on_windows_startup,
    })
}
