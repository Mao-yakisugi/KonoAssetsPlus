use std::{
    ffi::OsString,
    fs,
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        fs::MetadataExt,
    },
    path::{Component, Path, PathBuf, Prefix},
};

const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;

/// Microsoft Cloud Files (OneDrive Files On-Demand 等) の非リダイレクト系リパースタグのみを許可する。
/// シンボリックリンク (`0xA000_000C`)・マウントポイント/ジャンクション (`0xA000_0003`)・
/// AppExecLink (`0x8000_001B`)・未知タグはすべて拒否（fail-closed）する。
#[allow(dead_code)]
pub(crate) fn is_cloud_reparse_tag(tag: u32) -> bool {
    matches!(
        tag,
        0x9000_001A
            | 0x9000_101A
            | 0x9000_201A
            | 0x9000_301A
            | 0x9000_401A
            | 0x9000_501A
            | 0x9000_601A
            | 0x9000_701A
            | 0x9000_801A
            | 0x9000_901A
            | 0x9000_A01A
            | 0x9000_B01A
            | 0x9000_C01A
            | 0x9000_D01A
            | 0x9000_E01A
            | 0x9000_F01A
    )
}

#[allow(dead_code)]
fn query_reparse_tag(path: &Path) -> Option<u32> {
    use std::ffi::c_void;

    #[repr(C)]
    struct FileTime {
        dw_low_date_time: u32,
        dw_high_date_time: u32,
    }

    #[repr(C)]
    struct Win32FindDataW {
        dw_file_attributes: u32,
        ft_creation_time: FileTime,
        ft_last_access_time: FileTime,
        ft_last_write_time: FileTime,
        n_file_size_high: u32,
        n_file_size_low: u32,
        dw_reserved0: u32,
        dw_reserved1: u32,
        c_file_name: [u16; 260],
        c_alternate_file_name: [u16; 14],
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn FindFirstFileW(lp_file_name: *const u16, lp_find_file_data: *mut Win32FindDataW)
            -> *mut c_void;
        fn FindClose(h_find_file: *mut c_void) -> i32;
    }

    let mut wide: Vec<u16> = path.as_os_str().encode_wide().collect();
    while wide.len() > 3 && matches!(wide.last(), Some(&c) if c == b'\\' as u16 || c == b'/' as u16)
    {
        wide.pop();
    }
    if wide.is_empty() || wide.contains(&0) {
        return None;
    }
    wide.push(0);

    let mut data = std::mem::MaybeUninit::<Win32FindDataW>::zeroed();
    let handle = unsafe { FindFirstFileW(wide.as_ptr(), data.as_mut_ptr()) };
    if handle.is_null() || handle as isize == -1 {
        return None;
    }
    unsafe {
        FindClose(handle);
        let data = data.assume_init();
        if (data.dw_file_attributes & FILE_ATTRIBUTE_REPARSE_POINT) == 0 {
            return None;
        }
        Some(data.dw_reserved0)
    }
}

/// シンボリックリンク・ジャンクション等の禁止リパースポイントか判定する。
/// OneDrive (Cloud Files) の非リダイレクト属性のみを許可し、それ以外およびタグ取得不能時は拒否する。
#[allow(dead_code)]
pub(crate) fn is_disallowed_reparse_point(path: &Path, meta: &fs::Metadata) -> bool {
    if meta.file_type().is_symlink() {
        return true;
    }
    if (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) == 0 {
        return false;
    }
    !query_reparse_tag(path).is_some_and(is_cloud_reparse_tag)
}

/// Windows の大文字・小文字および `\\?\` VerbatimDisk 差異を吸収して `base` プレフィックスを剥がす。
#[allow(dead_code)]
pub(crate) fn strip_prefix_case_insensitive(path: &Path, base: &Path) -> Option<PathBuf> {
    let norm_path = normalize_os_local_path(path.to_path_buf());
    let norm_base = normalize_os_local_path(base.to_path_buf());
    let mut path_comps = norm_path.components();
    for base_comp in norm_base.components() {
        let path_comp = path_comps.next()?;
        let matched = match (base_comp, path_comp) {
            (Component::RootDir, Component::RootDir)
            | (Component::CurDir, Component::CurDir)
            | (Component::ParentDir, Component::ParentDir) => true,
            (Component::Prefix(a), Component::Prefix(b)) => a
                .as_os_str()
                .to_string_lossy()
                .eq_ignore_ascii_case(&b.as_os_str().to_string_lossy()),
            (Component::Normal(a), Component::Normal(b)) => a
                .to_string_lossy()
                .to_lowercase()
                == b.to_string_lossy().to_lowercase(),
            _ => false,
        };
        if !matched {
            return None;
        }
    }
    Some(path_comps.as_path().to_path_buf())
}

fn is_windows_reserved_device_name(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or(name);
    let upper = stem.to_ascii_uppercase();
    matches!(
        upper.as_str(),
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

/// OS / Tauri API（`resource_dir()`・`app_local_data_dir()`・`current_exe()` 等）が
/// Windows で返す VerbatimDisk 形式 (`\\?\C:\...`) を通常のドライブパス (`C:\...`) へ正規化する。
///
/// セキュリティ境界として、以下は一切変換せず元のパスを返す（下流の `validate_local_safe_dir` で拒否させる）：
/// - UNC (`\\?\UNC\...` / `\\server\share`) やデバイスパス (`\\.\...`) などの非 VerbatimDisk
/// - `..` / `.`、スラッシュ混在 (`/`)、NUL 文字
/// - Win32 正規化で意味が変わる末尾ドット／スペース、ADS (`:`)、Windows 予約デバイス名
#[allow(dead_code)]
pub(crate) fn normalize_os_local_path(path: PathBuf) -> PathBuf {
    let is_verbatim_disk = matches!(
        path.components().next(),
        Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::VerbatimDisk(_))
    );
    if !is_verbatim_disk {
        return path;
    }
    let wide: Vec<u16> = path.as_os_str().encode_wide().collect();
    const VERBATIM_PREFIX: [u16; 4] = [b'\\' as u16, b'\\' as u16, b'?' as u16, b'\\' as u16];
    if wide.len() < 7
        || !wide.starts_with(&VERBATIM_PREFIX)
        || !u8::try_from(wide[4]).is_ok_and(|b| b.is_ascii_alphabetic())
        || wide[5] != b':' as u16
        || wide[6] != b'\\' as u16
    {
        return path;
    }
    if wide[4..].iter().any(|&u| u == b'/' as u16 || u == 0) {
        return path;
    }
    for comp in path.components() {
        match comp {
            Component::Prefix(_) | Component::RootDir => {}
            Component::CurDir | Component::ParentDir => return path,
            Component::Normal(seg) => {
                let s = seg.to_string_lossy();
                if s.is_empty()
                    || s.ends_with('.')
                    || s.ends_with(' ')
                    || s.contains(':')
                    || is_windows_reserved_device_name(&s)
                {
                    return path;
                }
            }
        }
    }
    PathBuf::from(OsString::from_wide(&wide[4..]))
}

/// 外部入力（`config.json` や API 引数等）も対象とする厳格なローカルディレクトリ検証。
///
/// ローカルドライブの通常絶対パス (`C:\...`) かつ、既存コンポーネントおよび親ディレクトリ鎖に
/// シンボリックリンク／リパースポイント（ジャンクション含む）が含まれないことを検証する。
/// Win32 正規化をバイパスする `\\?\` 記法は外部入力では許可しないため、OS / Tauri API 由来パスは
/// 取得境界（`app_paths` 等）で `normalize_os_local_path` または `validate_os_local_safe_dir` を通すこと。
pub(crate) fn validate_local_safe_dir(path: &Path) -> Result<(), String> {
    let raw = path.to_string_lossy();
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("path is empty".to_string());
    }
    if trimmed.starts_with("\\\\") || trimmed.starts_with("//") {
        return Err(format!("UNC or device path rejected: {trimmed}"));
    }
    if !path.is_absolute() {
        return Err(format!("relative path rejected: {trimmed}"));
    }
    if path.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err(format!("parent directory traversal rejected: {trimmed}"));
    }
    if !matches!(
        path.components().next(),
        Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_))
    ) {
        return Err(format!("non-disk drive prefix rejected: {trimmed}"));
    }

    let mut cur = PathBuf::new();
    for comp in path.components() {
        cur.push(comp);
        if let Component::Normal(name) = comp {
            if name.to_string_lossy().contains(':') {
                return Err(format!("alternate data stream rejected: {}", cur.display()));
            }
            validate_not_reparse_file(&cur)?;
        }
    }
    if path.try_exists().map_err(|e| e.to_string())? {
        let canonical = fs::canonicalize(path)
            .map_err(|e| format!("failed to canonicalize {}: {e}", path.display()))?;
        if !matches!(
            canonical.components().next(),
            Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_))
        ) {
            return Err(format!(
                "canonical path is not on a local disk: {}",
                canonical.display()
            ));
        }
    }
    Ok(())
}

/// OS / Tauri API 由来パス向けのローカルディレクトリ検証。
/// 安全な `VerbatimDisk` のみ通常ドライブパスへ正規化した上で `validate_local_safe_dir` を適用する。
#[allow(dead_code)]
pub(crate) fn validate_os_local_safe_dir(path: &Path) -> Result<PathBuf, String> {
    let normalized = normalize_os_local_path(path.to_path_buf());
    validate_local_safe_dir(&normalized)?;
    Ok(normalized)
}

#[allow(dead_code)]
pub(crate) fn validate_not_reparse_file(path: &Path) -> Result<(), String> {
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            if is_disallowed_reparse_point(path, &meta) {
                return Err(format!(
                    "symlink or reparse point rejected: {}",
                    path.display()
                ));
            }
            Ok(())
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!(
            "failed to inspect file metadata {}: {e}",
            path.display()
        )),
    }
}
