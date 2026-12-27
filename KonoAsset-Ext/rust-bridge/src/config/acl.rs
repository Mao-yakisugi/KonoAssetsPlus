use std::{
    fs::{File, OpenOptions},
    path::Path,
};

#[cfg(windows)]
pub(super) fn create_restricted_temp_file(path: &Path) -> std::io::Result<File> {
    use std::os::windows::fs::OpenOptionsExt;

    const GENERIC_READ: u32 = 0x8000_0000;
    const GENERIC_WRITE: u32 = 0x4000_0000;
    const WRITE_DAC: u32 = 0x0004_0000;

    OpenOptions::new()
        .create_new(true)
        .access_mode(GENERIC_READ | GENERIC_WRITE | WRITE_DAC)
        .open(path)
}

#[cfg(unix)]
pub(super) fn create_restricted_temp_file(path: &Path) -> std::io::Result<File> {
    use std::os::unix::fs::OpenOptionsExt;

    OpenOptions::new()
        .create_new(true)
        .read(true)
        .write(true)
        .mode(0o600)
        .open(path)
}

#[cfg(not(any(windows, unix)))]
pub(super) fn create_restricted_temp_file(path: &Path) -> std::io::Result<File> {
    OpenOptions::new()
        .create_new(true)
        .read(true)
        .write(true)
        .open(path)
}

#[cfg(unix)]
pub(crate) fn restrict_file_to_current_user(file: &File) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;

    file.set_permissions(std::fs::Permissions::from_mode(0o600))
}

#[cfg(not(any(windows, unix)))]
pub(crate) fn restrict_file_to_current_user(_file: &File) -> std::io::Result<()> {
    Ok(())
}

#[cfg(windows)]
#[path = "../../../../shared/bridge_security/win_acl.rs"]
mod win_acl;

#[cfg(windows)]
pub(crate) fn restrict_file_to_current_user(file: &File) -> std::io::Result<()> {
    win_acl::restrict_file_to_current_user(file)
}

#[cfg(all(test, windows))]
pub(crate) mod dacl_tests {
    use super::super::*;
    pub(crate) use super::win_acl::current_user_sid_string;
    use super::win_acl::{
        DACL_SECURITY_INFORMATION, LocalMemGuard, SDDL_REVISION_1, SE_FILE_OBJECT,
    };
    use std::ffi::c_void;
    use std::fs::OpenOptions;
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::AsRawHandle;
    use std::ptr;

    #[link(name = "advapi32")]
    unsafe extern "system" {
        fn GetSecurityInfo(
            handle: *mut c_void,
            object_type: u32,
            security_info: u32,
            psid_owner: *mut *mut c_void,
            psid_group: *mut *mut c_void,
            p_dacl: *mut *mut c_void,
            p_sacl: *mut *mut c_void,
            pp_sd: *mut *mut c_void,
        ) -> u32;
        fn ConvertSecurityDescriptorToStringSecurityDescriptorW(
            sd: *mut c_void,
            revision: u32,
            security_info: u32,
            out_str: *mut *mut u16,
            out_len: *mut u32,
        ) -> i32;
    }

    pub(crate) fn read_dacl_sddl(path: &Path) -> String {
        const READ_CONTROL: u32 = 0x0002_0000;
        let file = OpenOptions::new()
            .access_mode(READ_CONTROL)
            .open(path)
            .expect("open file with READ_CONTROL");

        let mut sd: *mut c_void = ptr::null_mut();
        // SAFETY: `file` is open with `READ_CONTROL` and `sd` is a valid out-pointer.
        let status = unsafe {
            GetSecurityInfo(
                file.as_raw_handle(),
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION,
                ptr::null_mut(),
                ptr::null_mut(),
                ptr::null_mut(),
                ptr::null_mut(),
                &mut sd,
            )
        };
        assert_eq!(status, 0, "GetSecurityInfo failed: {status}");
        let _sd_guard = LocalMemGuard(sd);

        let mut str_ptr: *mut u16 = ptr::null_mut();
        let mut str_len = 0u32;
        // SAFETY: `sd` is a valid security descriptor owned by `_sd_guard`.
        let ok = unsafe {
            ConvertSecurityDescriptorToStringSecurityDescriptorW(
                sd,
                SDDL_REVISION_1,
                DACL_SECURITY_INFORMATION,
                &mut str_ptr,
                &mut str_len,
            )
        };
        assert_ne!(
            ok, 0,
            "ConvertSecurityDescriptorToStringSecurityDescriptorW failed"
        );
        let _str_guard = LocalMemGuard(str_ptr.cast::<c_void>());

        // SAFETY: `str_ptr` points to `str_len` initialized UTF-16 code units.
        unsafe { String::from_utf16_lossy(std::slice::from_raw_parts(str_ptr, str_len as usize)) }
    }

    #[test]
    fn save_applies_protected_dacl_for_current_user_and_system_only() {
        let dir = tempfile::tempdir().expect("create tempdir");
        let path = dir.path().join("config.json");
        save(
            &path,
            &json!({
                "api_token": "secret-api-token",
                "mcp_token": "secret-mcp-token",
                "mcp_local_full_token": "secret-local-full-token"
            }),
        )
        .expect("save config");

        let sddl = read_dacl_sddl(&path);
        let sid = current_user_sid_string().expect("current user SID");
        assert!(
            sddl.starts_with("D:P"),
            "expected protected DACL (D:P), got: {sddl}"
        );
        assert!(
            sddl.contains(&format!("(A;;FA;;;{sid})")),
            "missing current user ACE: {sddl}"
        );
        assert!(sddl.contains("(A;;FA;;;SY)"), "missing SYSTEM ACE: {sddl}");
        assert_eq!(
            sddl.matches('(').count(),
            2,
            "unexpected extra ACEs in DACL: {sddl}"
        );
    }
}
