pub mod modify_guard;

#[cfg(windows)]
#[path = "../../../../../shared/bridge_security/safe_path.rs"]
mod shared_safe_path;

mod atomic_write;
mod cleanup;
mod error;
mod image_util;
mod list;
mod open;

pub use atomic_write::write_atomic;
pub use cleanup::DeleteOnDrop;
pub use error::*;
pub use image_util::{optimize_thumbnails, resize_and_encode_with_jpeg};
pub use list::*;
pub use open::{open_external_url, open_in_file_manager};

/// シンボリックリンクおよび禁止リパースポイントかを判定する（OneDrive の Cloud Files 属性のみ許可）。
pub fn is_disallowed_reparse_point(path: &std::path::Path, meta: &std::fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        shared_safe_path::is_disallowed_reparse_point(path, meta)
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        meta.file_type().is_symlink()
    }
}

/// Windows の `\\?\` プレフィックスおよび大文字小文字差異を吸収して `path` が `base` 配下か判定する。
pub fn path_starts_with_normalized(path: &std::path::Path, base: &std::path::Path) -> bool {
    #[cfg(windows)]
    {
        shared_safe_path::strip_prefix_case_insensitive(path, base).is_some()
    }
    #[cfg(not(windows))]
    {
        path.starts_with(base)
    }
}

#[cfg(all(test, windows))]
mod safe_path_tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn cloud_reparse_tags_are_allowlisted_and_symlink_junction_rejected() {
        assert!(shared_safe_path::is_cloud_reparse_tag(0x9000_001A));
        assert!(shared_safe_path::is_cloud_reparse_tag(0x9000_101A));
        assert!(shared_safe_path::is_cloud_reparse_tag(0x9000_F01A));
        assert!(!shared_safe_path::is_cloud_reparse_tag(0xA000_000C)); // symlink
        assert!(!shared_safe_path::is_cloud_reparse_tag(0xA000_0003)); // mount point / junction
        assert!(!shared_safe_path::is_cloud_reparse_tag(0x8000_001B)); // AppExecLink
        assert!(!shared_safe_path::is_cloud_reparse_tag(0));
    }

    #[test]
    fn normalized_prefix_handles_verbatim_and_case() {
        assert!(path_starts_with_normalized(
            Path::new(r"\\?\C:\Users\Test\Downloads\file.zip"),
            Path::new(r"c:\users\test\downloads")
        ));
        assert!(!path_starts_with_normalized(
            Path::new(r"C:\Users\Other\file.zip"),
            Path::new(r"C:\Users\Test")
        ));
    }
}
