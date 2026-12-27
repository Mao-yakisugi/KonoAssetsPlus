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
            if meta.file_type().is_symlink()
                || (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0
            {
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
