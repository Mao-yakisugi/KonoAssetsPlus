use super::{
    files::{WRITE_DAC, validate_not_reparse_file},
    safe_path::validate_local_safe_dir,
    secrets::{contains_credential, is_secret_field},
    win_acl::restrict_file_to_current_user,
};
use std::{
    fs::{self, OpenOptions},
    io::{BufRead, BufReader, Read, Write},
    os::windows::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};

pub(super) const BRIDGE_LOG_FILE: &str = "konoasset-bridge.log";
const BRIDGE_LOG_MAX_BYTES: u64 = 1024 * 1024;
static BRIDGE_LOG_LOCK: Mutex<()> = Mutex::new(());
pub(super) fn append_bridge_log_line_with_cap(
    log_path: &Path,
    stream_name: &str,
    line: &str,
    max_bytes: u64,
) {
    let _guard = BRIDGE_LOG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let Some(parent) = log_path.parent() else {
        return;
    };
    if validate_local_safe_dir(parent).is_err()
        || fs::create_dir_all(parent).is_err()
        || validate_local_safe_dir(parent).is_err()
    {
        return;
    }
    if validate_not_reparse_file(log_path).is_err() {
        return;
    }
    if let Ok(meta) = fs::symlink_metadata(log_path)
        && meta.len() >= max_bytes
    {
        let mut backup = log_path.as_os_str().to_os_string();
        backup.push(".1");
        let backup_path = PathBuf::from(backup);
        if validate_not_reparse_file(&backup_path).is_ok() {
            let _ = fs::remove_file(&backup_path);
            let _ = fs::rename(log_path, &backup_path);
        }
    }
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    // 新規・既存どちらも書き込み前に D:P を適用し、制限できなければ記録しない。
    // Windows の追記専用アクセスでは同期 I/O と属性書き込み権も必要になる。
    const FILE_GENERIC_WRITE: u32 = 0x0012_0116;
    const FILE_WRITE_DATA: u32 = 0x0000_0002;
    let Ok(mut file) = OpenOptions::new()
        .access_mode((FILE_GENERIC_WRITE & !FILE_WRITE_DATA) | WRITE_DAC)
        .append(true)
        .create(true)
        .open(log_path)
    else {
        return;
    };
    if let Err(err) = restrict_file_to_current_user(&file) {
        log::warn!(
            "Failed to restrict bridge log DACL {}: {err}",
            log_path.display()
        );
        return;
    }
    let _ = writeln!(file, "[{ts}][{stream_name}] {line}");
}

pub(super) fn contains_secret_marker(line: &str) -> bool {
    contains_credential(line)
        || line
            .split(|c: char| !c.is_ascii_alphanumeric() && c != '_' && c != '-')
            .any(|field| !field.is_empty() && is_secret_field(field))
}

pub(super) fn spawn_bridge_log_forwarder<R: Read + Send + 'static>(
    reader: R,
    stream_name: &'static str,
    log_path: Option<PathBuf>,
) {
    let _ = std::thread::Builder::new()
        .name(format!("bridge-{stream_name}"))
        .spawn(move || {
            let buf = BufReader::new(reader);
            for line in buf.lines().map_while(Result::ok) {
                // 親のログとローテーションファイルのどちらにも秘密を残さない。
                if contains_secret_marker(&line) {
                    continue;
                }
                if stream_name == "stderr" {
                    log::warn!("[bridge:stderr] {line}");
                } else {
                    log::info!("[bridge:stdout] {line}");
                }
                if let Some(ref path) = log_path {
                    append_bridge_log_line_with_cap(path, stream_name, &line, BRIDGE_LOG_MAX_BYTES);
                }
            }
        });
}
