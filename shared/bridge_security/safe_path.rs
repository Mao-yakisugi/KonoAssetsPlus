use std::{
    fs,
    os::windows::fs::MetadataExt,
    path::{Component, Path, PathBuf, Prefix},
};

const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;

/// ローカルドライブの絶対パスかつ、既存コンポーネントおよび親ディレクトリ鎖に
/// シンボリックリンク／リパースポイント（ジャンクション含む）が含まれないことを検証する。
pub(super) fn validate_local_safe_dir(path: &Path) -> Result<(), String> {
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

pub(super) fn validate_not_reparse_file(path: &Path) -> Result<(), String> {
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
