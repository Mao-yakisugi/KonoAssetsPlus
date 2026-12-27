use std::ffi::c_void;
use std::fs::File;
use std::os::windows::io::AsRawHandle;
use std::ptr;

const TOKEN_QUERY: u32 = 0x0008;
const TOKEN_USER_CLASS: u32 = 1;
pub(super) const SDDL_REVISION_1: u32 = 1;
pub(super) const SE_FILE_OBJECT: u32 = 1;
pub(super) const DACL_SECURITY_INFORMATION: u32 = 0x0000_0004;
const PROTECTED_DACL_SECURITY_INFORMATION: u32 = 0x8000_0000;
const ERROR_INSUFFICIENT_BUFFER: i32 = 122;

#[repr(C)]
struct SidAndAttributes {
    sid: *mut c_void,
    _attributes: u32,
}

#[repr(C)]
struct TokenUser {
    user: SidAndAttributes,
}

#[link(name = "kernel32")]
unsafe extern "system" {
    fn GetCurrentProcess() -> *mut c_void;
    fn CloseHandle(handle: *mut c_void) -> i32;
    fn LocalFree(hmem: *mut c_void) -> *mut c_void;
}

#[link(name = "advapi32")]
unsafe extern "system" {
    fn OpenProcessToken(
        process_handle: *mut c_void,
        desired_access: u32,
        token_handle: *mut *mut c_void,
    ) -> i32;
    fn GetTokenInformation(
        token_handle: *mut c_void,
        token_information_class: u32,
        token_information: *mut c_void,
        token_information_length: u32,
        return_length: *mut u32,
    ) -> i32;
    fn ConvertSidToStringSidW(sid: *mut c_void, string_sid: *mut *mut u16) -> i32;
    fn ConvertStringSecurityDescriptorToSecurityDescriptorW(
        string_security_descriptor: *const u16,
        string_sd_revision: u32,
        security_descriptor: *mut *mut c_void,
        security_descriptor_size: *mut u32,
    ) -> i32;
    fn GetSecurityDescriptorDacl(
        p_security_descriptor: *mut c_void,
        lpb_dacl_present: *mut i32,
        p_dacl: *mut *mut c_void,
        lpb_dacl_defaulted: *mut i32,
    ) -> i32;
    fn SetSecurityInfo(
        handle: *mut c_void,
        object_type: u32,
        security_info: u32,
        psid_owner: *mut c_void,
        psid_group: *mut c_void,
        p_dacl: *mut c_void,
        p_sacl: *mut c_void,
    ) -> u32;
}

struct HandleGuard(*mut c_void);
impl Drop for HandleGuard {
    fn drop(&mut self) {
        if !self.0.is_null() {
            // SAFETY: `self.0` is an owned Win32 HANDLE returned by `OpenProcessToken`.
            unsafe { CloseHandle(self.0) };
        }
    }
}

pub(super) struct LocalMemGuard(pub(super) *mut c_void);
impl Drop for LocalMemGuard {
    fn drop(&mut self) {
        if !self.0.is_null() {
            // SAFETY: `self.0` is an owned buffer allocated by Win32 (`LocalAlloc`).
            unsafe { LocalFree(self.0) };
        }
    }
}

pub(crate) fn current_user_sid_string() -> std::io::Result<String> {
    let mut token: *mut c_void = ptr::null_mut();
    // SAFETY: Valid pseudo-handle from `GetCurrentProcess`, valid out-pointer.
    let opened = unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) };
    if opened == 0 {
        return Err(std::io::Error::last_os_error());
    }
    let _token_guard = HandleGuard(token);

    let mut needed: u32 = 0;
    // SAFETY: Probing required buffer size with null buffer and length 0.
    let probe =
        unsafe { GetTokenInformation(token, TOKEN_USER_CLASS, ptr::null_mut(), 0, &mut needed) };
    if probe == 0 {
        let err = std::io::Error::last_os_error();
        if err.raw_os_error() != Some(ERROR_INSUFFICIENT_BUFFER) || needed == 0 {
            return Err(err);
        }
    } else if needed == 0 {
        return Err(std::io::Error::other(
            "GetTokenInformation returned 0 bytes",
        ));
    }

    let mut buf = vec![0usize; (needed as usize).div_ceil(std::mem::size_of::<usize>())];
    let buf_len = (buf.len() * std::mem::size_of::<usize>()) as u32;
    // SAFETY: `buf` is aligned to `usize`, writable, and at least `needed` bytes long.
    let ok = unsafe {
        GetTokenInformation(
            token,
            TOKEN_USER_CLASS,
            buf.as_mut_ptr().cast::<c_void>(),
            buf_len,
            &mut needed,
        )
    };
    if ok == 0 {
        return Err(std::io::Error::last_os_error());
    }

    // SAFETY: `GetTokenInformation(TokenUser)` initialized a `TokenUser` at the start of `buf`.
    let user_sid = unsafe { (&*buf.as_ptr().cast::<TokenUser>()).user.sid };
    let mut sid_str_ptr: *mut u16 = ptr::null_mut();
    // SAFETY: `user_sid` points into `buf` which stays alive for this call.
    if unsafe { ConvertSidToStringSidW(user_sid, &mut sid_str_ptr) } == 0 {
        return Err(std::io::Error::last_os_error());
    }
    let _sid_guard = LocalMemGuard(sid_str_ptr.cast::<c_void>());

    // SAFETY: `ConvertSidToStringSidW` returns a NUL-terminated UTF-16 string.
    let sid_str = unsafe {
        let mut len = 0usize;
        while *sid_str_ptr.add(len) != 0 {
            len += 1;
        }
        String::from_utf16_lossy(std::slice::from_raw_parts(sid_str_ptr, len))
    };
    Ok(sid_str)
}

/// L-01: 承認チケットの DACL を現ユーザーと SYSTEM のみ（継承遮断）へ限定する。
pub(super) fn restrict_file_to_current_user(file: &File) -> std::io::Result<()> {
    let user_sid = current_user_sid_string()?;
    let sddl_utf16: Vec<u16> = format!("D:P(A;;FA;;;{user_sid})(A;;FA;;;SY)\0")
        .encode_utf16()
        .collect();

    let mut sd: *mut c_void = ptr::null_mut();
    // SAFETY: `sddl_utf16` is NUL-terminated UTF-16 and `sd` is a valid out-pointer.
    let ok = unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            sddl_utf16.as_ptr(),
            SDDL_REVISION_1,
            &mut sd,
            ptr::null_mut(),
        )
    };
    if ok == 0 {
        return Err(std::io::Error::last_os_error());
    }
    let _sd_guard = LocalMemGuard(sd);

    let mut dacl_present: i32 = 0;
    let mut dacl_defaulted: i32 = 0;
    let mut dacl: *mut c_void = ptr::null_mut();
    // SAFETY: `sd` is a valid security descriptor owned by `_sd_guard`.
    let got_dacl =
        unsafe { GetSecurityDescriptorDacl(sd, &mut dacl_present, &mut dacl, &mut dacl_defaulted) };
    if got_dacl == 0 || dacl_present == 0 {
        return Err(std::io::Error::last_os_error());
    }

    // SAFETY: `file` is open with `WRITE_DAC` and `dacl` remains valid via `_sd_guard`.
    let status = unsafe {
        SetSecurityInfo(
            file.as_raw_handle(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
            ptr::null_mut(),
            ptr::null_mut(),
            dacl,
            ptr::null_mut(),
        )
    };
    if status != 0 {
        return Err(std::io::Error::from_raw_os_error(status as i32));
    }
    Ok(())
}
