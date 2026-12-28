#[cfg(any(test, all(windows, not(feature = "e2e"))))]
use std::path::Path;

pub const MINIMIZED_ARG: &str = "--minimized";
#[cfg(any(test, all(windows, not(feature = "e2e"))))]
const RUN_SUBKEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
#[cfg(any(test, all(windows, not(feature = "e2e"))))]
const RUN_VALUE_NAME: &str = "KonoAssetPlus";

/// 正規化済み実行ファイルパスを検証し、Windows Run レジストリ用のコマンドラインを構築する。
/// UNC パス・相対パス・制御文字・ダブルクォート・`.exe` 以外を拒否する。
#[cfg(any(test, all(windows, not(feature = "e2e"))))]
pub fn build_autostart_command(exe_path: &Path) -> Result<String, String> {
    let raw = exe_path.to_string_lossy();
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Executable path is empty".to_string());
    }
    if trimmed.chars().any(|c| c.is_control() || c == '"') {
        return Err("Executable path contains forbidden characters".to_string());
    }
    let normalized = if let Some(rest) = trimmed.strip_prefix(r"\\?\UNC\") {
        return Err(format!("UNC executable path rejected: \\\\{rest}"));
    } else if let Some(rest) = trimmed.strip_prefix(r"\\?\") {
        rest
    } else {
        trimmed
    };
    if normalized.starts_with(r"\\") || normalized.starts_with("//") {
        return Err(format!("UNC or device path rejected: {normalized}"));
    }
    let bytes = normalized.as_bytes();
    if bytes.len() < 4 || !bytes[0].is_ascii_alphabetic() || bytes[1] != b':' || bytes[2] != b'\\' {
        return Err(format!("Non-local drive path rejected: {normalized}"));
    }
    let path_obj = Path::new(normalized);
    if path_obj
        .components()
        .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err(format!("Parent traversal rejected: {normalized}"));
    }
    let is_exe = path_obj
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("exe"));
    if !is_exe {
        return Err(format!("Autostart target must be an .exe file: {normalized}"));
    }
    Ok(format!("\"{normalized}\" {MINIMIZED_ARG}"))
}

#[cfg(any(test, all(windows, not(feature = "e2e"))))]
pub fn decode_reg_sz_utf16(bytes: &[u8]) -> Option<String> {
    if bytes.is_empty() || !bytes.len().is_multiple_of(2) {
        return None;
    }
    let units: Vec<u16> = bytes
        .as_chunks::<2>()
        .0
        .iter()
        .map(|&chunk| u16::from_le_bytes(chunk))
        .take_while(|&u| u != 0)
        .collect();
    if units.is_empty() {
        return None;
    }
    String::from_utf16(&units).ok()
}

/// レジストリ登録済みコマンドラインが現在の実行ファイル向けコマンドと一致するか検証する。
/// フォルダ移動や別ビルド更新で古い・存在しないパスが残った状態を ON と誤認させない。
#[cfg(any(test, all(windows, not(feature = "e2e"))))]
pub fn matches_autostart_command(registered: &str, expected: &str) -> bool {
    let reg = registered.trim();
    let exp = expected.trim();
    !reg.is_empty() && reg.eq_ignore_ascii_case(exp)
}

#[cfg(all(windows, not(feature = "e2e")))]
mod win_registry {
    use super::{
        RUN_SUBKEY, RUN_VALUE_NAME, build_autostart_command, decode_reg_sz_utf16,
        matches_autostart_command,
    };
    use std::{ffi::c_void, fs, os::windows::fs::MetadataExt};

    type Hkey = *mut c_void;
    const HKEY_CURRENT_USER: Hkey = 0x8000_0001usize as Hkey;
    const KEY_READ: u32 = 0x0002_0019;
    const KEY_SET_VALUE: u32 = 0x0002;
    const REG_SZ: u32 = 1;
    const ERROR_SUCCESS: i32 = 0;
    const ERROR_FILE_NOT_FOUND: i32 = 2;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;

    #[link(name = "advapi32")]
    unsafe extern "system" {
        fn RegOpenKeyExW(
            h_key: Hkey,
            lp_sub_key: *const u16,
            ul_options: u32,
            sam_desired: u32,
            phk_result: *mut Hkey,
        ) -> i32;
        fn RegCreateKeyExW(
            h_key: Hkey,
            lp_sub_key: *const u16,
            reserved: u32,
            lp_class: *const u16,
            dw_options: u32,
            sam_desired: u32,
            lp_security_attributes: *const c_void,
            phk_result: *mut Hkey,
            lpdw_disposition: *mut u32,
        ) -> i32;
        fn RegQueryValueExW(
            h_key: Hkey,
            lp_value_name: *const u16,
            lp_reserved: *const u32,
            lp_type: *mut u32,
            lp_data: *mut u8,
            lpcb_data: *mut u32,
        ) -> i32;
        fn RegSetValueExW(
            h_key: Hkey,
            lp_value_name: *const u16,
            reserved: u32,
            dw_type: u32,
            lp_data: *const u8,
            cb_data: u32,
        ) -> i32;
        fn RegDeleteValueW(h_key: Hkey, lp_value_name: *const u16) -> i32;
        fn RegCloseKey(h_key: Hkey) -> i32;
    }

    struct RegKeyGuard(Hkey);
    impl Drop for RegKeyGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                // SAFETY: self.0 は RegOpenKeyExW / RegCreateKeyExW で取得した有効なキーハンドル。
                unsafe {
                    RegCloseKey(self.0);
                }
            }
        }
    }

    fn to_wide_nul(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn current_exe_autostart_command() -> Result<String, String> {
        let exe = std::env::current_exe()
            .map_err(|e| format!("Failed to resolve current executable: {e}"))?;
        let meta = fs::symlink_metadata(&exe)
            .map_err(|e| format!("Failed to inspect current executable: {e}"))?;
        if !meta.is_file() || (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
            return Err("Refusing to register symlink or reparse point executable".to_string());
        }
        let canonical = fs::canonicalize(&exe)
            .map_err(|e| format!("Failed to canonicalize current executable: {e}"))?;
        build_autostart_command(&canonical)
    }

    pub fn is_windows_startup_enabled() -> bool {
        let Ok(expected_cmd) = current_exe_autostart_command() else {
            return false;
        };
        let subkey = to_wide_nul(RUN_SUBKEY);
        let value_name = to_wide_nul(RUN_VALUE_NAME);
        let mut handle: Hkey = std::ptr::null_mut();
        // SAFETY: subkey は NUL 終端された有効な UTF-16 文字列。
        let status = unsafe {
            RegOpenKeyExW(
                HKEY_CURRENT_USER,
                subkey.as_ptr(),
                0,
                KEY_READ,
                &raw mut handle,
            )
        };
        if status != ERROR_SUCCESS || handle.is_null() {
            return false;
        }
        let _guard = RegKeyGuard(handle);
        let mut reg_type: u32 = 0;
        let mut byte_len: u32 = 0;
        // SAFETY: サイズ照会のため lp_data に null を渡す正規の Win32 API 呼び出し。
        let query_status = unsafe {
            RegQueryValueExW(
                handle,
                value_name.as_ptr(),
                std::ptr::null(),
                &raw mut reg_type,
                std::ptr::null_mut(),
                &raw mut byte_len,
            )
        };
        if query_status != ERROR_SUCCESS || reg_type != REG_SZ || byte_len <= 2 || byte_len > 65_536
        {
            return false;
        }
        let mut buf = vec![0u8; byte_len as usize];
        let mut read_len = byte_len;
        // SAFETY: buf は byte_len バイト確保済みで、RegQueryValueExW に実サイズを渡す。
        let read_status = unsafe {
            RegQueryValueExW(
                handle,
                value_name.as_ptr(),
                std::ptr::null(),
                &raw mut reg_type,
                buf.as_mut_ptr(),
                &raw mut read_len,
            )
        };
        if read_status != ERROR_SUCCESS || reg_type != REG_SZ {
            return false;
        }
        let actual_len = (read_len as usize).min(buf.len());
        decode_reg_sz_utf16(&buf[..actual_len])
            .is_some_and(|registered| matches_autostart_command(&registered, &expected_cmd))
    }

    pub fn set_windows_startup_enabled(enabled: bool) -> Result<(), String> {
        let subkey = to_wide_nul(RUN_SUBKEY);
        let value_name = to_wide_nul(RUN_VALUE_NAME);
        if enabled {
            let cmd = current_exe_autostart_command()?;
            let mut handle: Hkey = std::ptr::null_mut();
            let mut disposition: u32 = 0;
            // SAFETY: subkey は NUL 終端 UTF-16。HKCU 配下の標準 Run キーを開く／作成する。
            let status = unsafe {
                RegCreateKeyExW(
                    HKEY_CURRENT_USER,
                    subkey.as_ptr(),
                    0,
                    std::ptr::null(),
                    0,
                    KEY_SET_VALUE,
                    std::ptr::null(),
                    &raw mut handle,
                    &raw mut disposition,
                )
            };
            if status != ERROR_SUCCESS || handle.is_null() {
                return Err(format!(
                    "Failed to open Windows startup registry key (error {status})"
                ));
            }
            let _guard = RegKeyGuard(handle);
            let data = to_wide_nul(&cmd);
            let byte_len = u32::try_from(data.len().saturating_mul(2))
                .map_err(|_| "Startup command is too long".to_string())?;
            // SAFETY: data は NUL 終端 UTF-16 バッファで byte_len はその実バイト長。
            let write_status = unsafe {
                RegSetValueExW(
                    handle,
                    value_name.as_ptr(),
                    0,
                    REG_SZ,
                    data.as_ptr().cast::<u8>(),
                    byte_len,
                )
            };
            if write_status != ERROR_SUCCESS {
                return Err(format!(
                    "Failed to write Windows startup entry (error {write_status})"
                ));
            }
            Ok(())
        } else {
            let mut handle: Hkey = std::ptr::null_mut();
            // SAFETY: subkey は NUL 終端 UTF-16。
            let status = unsafe {
                RegOpenKeyExW(
                    HKEY_CURRENT_USER,
                    subkey.as_ptr(),
                    0,
                    KEY_SET_VALUE,
                    &raw mut handle,
                )
            };
            if status == ERROR_FILE_NOT_FOUND {
                return Ok(());
            }
            if status != ERROR_SUCCESS || handle.is_null() {
                return Err(format!(
                    "Failed to open Windows startup registry key for removal (error {status})"
                ));
            }
            let _guard = RegKeyGuard(handle);
            // SAFETY: value_name は NUL 終端 UTF-16。
            let del_status = unsafe { RegDeleteValueW(handle, value_name.as_ptr()) };
            if del_status == ERROR_SUCCESS || del_status == ERROR_FILE_NOT_FOUND {
                Ok(())
            } else {
                Err(format!(
                    "Failed to remove Windows startup entry (error {del_status})"
                ))
            }
        }
    }
}

#[cfg(all(windows, not(feature = "e2e")))]
pub use win_registry::{is_windows_startup_enabled, set_windows_startup_enabled};

#[cfg(not(all(windows, not(feature = "e2e"))))]
pub fn is_windows_startup_enabled() -> bool {
    false
}

#[cfg(not(all(windows, not(feature = "e2e"))))]
pub fn set_windows_startup_enabled(_enabled: bool) -> Result<(), String> {
    Err("Windows startup autostart is only supported on Windows".to_string())
}
