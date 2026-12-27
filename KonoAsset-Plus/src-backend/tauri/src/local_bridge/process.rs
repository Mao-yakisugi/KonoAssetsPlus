use super::{
    EXIT_ADDR_IN_USE, POLL_INTERVAL, is_terminal_start_exit_code,
    approval::{
        APPROVAL_SECRET, clear_approval_secret, generate_approval_secret,
        write_parent_stdin_handshake,
    },
    files::{
        Bridge, build_roots, config_path, configured_port, find_bridge, write_extension_port_file,
    },
    job::JobObject,
    logs::{BRIDGE_LOG_FILE, spawn_bridge_log_forwarder},
    ports::{is_tcp_open, pick_safe_launch_port, probe_konoasset_health},
};
#[cfg(any(test, not(debug_assertions)))]
use sha2::{Digest, Sha256};
#[cfg(any(test, not(debug_assertions)))]
use std::{
    fs::{File, OpenOptions},
    io::Read,
    os::windows::fs::{MetadataExt, OpenOptionsExt},
    path::Path,
};
use std::{
    os::windows::process::CommandExt,
    path::PathBuf,
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        Mutex,
        atomic::{AtomicBool, AtomicI32, Ordering},
    },
    time::{Duration, Instant},
};

const APPROVAL_SECRET_ENV_LEGACY: &str = "KAP_APPROVAL_SECRET";
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
#[cfg(any(test, not(debug_assertions)))]
const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
#[cfg(any(test, not(debug_assertions)))]
const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
#[cfg(any(test, not(debug_assertions)))]
const FILE_SHARE_READ: u32 = 0x0000_0001;
#[cfg(any(test, not(debug_assertions)))]
pub(super) const BUNDLED_BRIDGE_SHA256: &str = env!("KAP_BUNDLED_BRIDGE_SHA256");
const STOP_TIMEOUT: Duration = Duration::from_secs(3);

/// M-01: 実行対象の `KonoAsset-Bridge.exe` がリパースポイントでない通常ファイルであることを検証しつつ
/// SHA-256 ダイジェストを算出し、書き込み共有を禁止したハンドルを返して起動直前の TOCTOU を抑止する。
#[cfg(any(test, not(debug_assertions)))]
pub(super) fn sha256_regular_file_locked(path: &Path) -> Result<(String, File), String> {
    let mut file = OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
        .map_err(|e| format!("Failed to open bridge binary for SHA-256 verification: {e}"))?;
    let meta = file
        .metadata()
        .map_err(|e| format!("Failed to read bridge binary metadata: {e}"))?;
    if !meta.is_file() || (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
        return Err(
            "Refusing to launch bridge binary: target is not a regular file or is a reparse point"
                .into(),
        );
    }
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = file
            .read(&mut buf)
            .map_err(|e| format!("Failed to read bridge binary for SHA-256 verification: {e}"))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{b:02x}");
    }
    Ok((hex, file))
}

/// M-01: 実ファイルの SHA-256 ダイジェストが期待値と完全一致するかフェイルクローズで検証する。
#[cfg(any(test, not(debug_assertions)))]
pub(super) fn verify_bridge_binary_integrity(
    exe_path: &Path,
    expected_hex: &str,
) -> Result<File, String> {
    let expected = expected_hex.trim().to_ascii_lowercase();
    if expected.len() != 64 || !expected.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(
            "Bundled bridge SHA-256 digest is missing or malformed; refusing to launch".into(),
        );
    }
    let (actual, locked_file) = sha256_regular_file_locked(exe_path)?;
    let mut diff = 0u8;
    for (a, b) in actual.as_bytes().iter().zip(expected.as_bytes().iter()) {
        diff |= a ^ b;
    }
    if diff != 0 {
        return Err(format!(
            "Bridge binary SHA-256 mismatch (expected {expected}, actual {actual}); refusing to launch"
        ));
    }
    Ok(locked_file)
}
pub(super) static STARTING: AtomicBool = AtomicBool::new(false);
pub(super) static LAST_EXIT_CODE: AtomicI32 = AtomicI32::new(0);
static MANAGED_BRIDGE: Mutex<Option<ManagedBridge>> = Mutex::new(None);
struct ManagedBridge {
    stdin: Option<ChildStdin>,
    child: Child,
    port: u16,
    _job: Option<JobObject>,
}

struct StartingGuard;
impl Drop for StartingGuard {
    fn drop(&mut self) {
        STARTING.store(false, Ordering::Release);
    }
}

pub(super) fn wait_until_running(port: u16, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if verified_managed_port() == Some(port) && probe_konoasset_health(port).is_some() {
            return true;
        }
        if is_terminal_start_exit_code(LAST_EXIT_CODE.load(Ordering::Acquire)) {
            return false;
        }
        std::thread::sleep(POLL_INTERVAL);
    }
    verified_managed_port() == Some(port) && probe_konoasset_health(port).is_some()
}

/// F-01: 自アプリ管理下で生存中の子プロセスに紐づく検証済みポートのみを返す（フェイルクローズ）。
pub fn verified_managed_port() -> Option<u16> {
    let mut slot = MANAGED_BRIDGE.lock().unwrap_or_else(|e| e.into_inner());
    let managed = slot.as_mut()?;
    match managed.child.try_wait() {
        Ok(None) => Some(managed.port),
        Ok(Some(status)) => {
            let code = status.code().unwrap_or(-1);
            LAST_EXIT_CODE.store(code, Ordering::Release);
            if !status.success() {
                log::warn!("Bridge exited with {status}");
            }
            *slot = None;
            clear_approval_secret();
            None
        }
        Err(err) => {
            LAST_EXIT_CODE.store(-1, Ordering::Release);
            log::warn!("Could not wait for bridge: {err}");
            *slot = None;
            clear_approval_secret();
            None
        }
    }
}

pub(super) fn wait_until_managed_running(timeout: Duration) -> Option<u16> {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if let Some(active_port) = verified_managed_port()
            && probe_konoasset_health(active_port).is_some()
        {
            return Some(active_port);
        }
        if is_terminal_start_exit_code(LAST_EXIT_CODE.load(Ordering::Acquire)) {
            return None;
        }
        std::thread::sleep(POLL_INTERVAL);
    }
    verified_managed_port().filter(|&p| probe_konoasset_health(p).is_some())
}

pub fn shutdown_managed_bridge() {
    let port = {
        let slot = MANAGED_BRIDGE.lock().unwrap_or_else(|e| e.into_inner());
        slot.as_ref().map(|m| m.port)
    };
    if let Some(port) = port {
        let _ = stop_managed_bridge(port);
    }
}

pub(super) fn stop_managed_bridge(old_port: u16) -> bool {
    let managed = {
        let mut slot = MANAGED_BRIDGE.lock().unwrap_or_else(|e| e.into_inner());
        clear_approval_secret();
        slot.take()
    };
    let Some(mut managed) = managed else {
        return false;
    };
    // stdin EOF を送ってグレースフル終了を促す。
    drop(managed.stdin.take());
    let deadline = Instant::now() + STOP_TIMEOUT;
    let mut exited = false;
    while Instant::now() < deadline {
        match managed.child.try_wait() {
            Ok(Some(status)) => {
                LAST_EXIT_CODE.store(status.code().unwrap_or(0), Ordering::Release);
                exited = true;
                break;
            }
            Ok(None) => {}
            Err(_) => {
                exited = true;
                break;
            }
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    if !exited {
        log::warn!("Bridge did not exit gracefully within {STOP_TIMEOUT:?}; terminating");
        let _ = managed.child.kill();
        let _ = managed.child.wait();
    }
    drop(managed._job);
    let port_deadline = Instant::now() + Duration::from_millis(500);
    while Instant::now() < port_deadline && is_tcp_open(old_port) {
        std::thread::sleep(Duration::from_millis(50));
    }
    true
}

/// 純Rust製 `KonoAsset-Bridge.exe` を起動してライフサイクルを監視する。
pub fn run(resources: Option<PathBuf>, local_data: Option<PathBuf>) {
    if STARTING
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return;
    }
    let _guard = StartingGuard;

    let log_path = local_data
        .as_ref()
        .map(|d| d.join("logs").join(BRIDGE_LOG_FILE));
    let Some(Bridge { dir, exe_path }) = find_bridge(build_roots(resources, local_data.clone()))
    else {
        log::info!("KonoAsset-Bridge.exe not found; skipping bridge start");
        return;
    };
    if verified_managed_port().is_some() {
        return;
    }
    let Some(config) = config_path(&dir, local_data.clone()) else {
        log::warn!("Refusing to start bridge with unsafe configuration path");
        return;
    };
    let preferred_port = configured_port(&config);
    // F-01: ポート占有時に /health 応答文字列だけで早期終了せず、未検証リスナーを避けて空きポートへ安全に退避起動する。
    let active_port = match pick_safe_launch_port(preferred_port) {
        Ok(p) => p,
        Err(err) => {
            LAST_EXIT_CODE.store(EXIT_ADDR_IN_USE, Ordering::Release);
            log::warn!("{err}");
            return;
        }
    };
    if active_port != preferred_port {
        log::warn!(
            "Preferred bridge port {preferred_port} is occupied by an unverified listener; falling back to port {active_port}"
        );
    }
    // M-01: リリースビルドでは子プロセス起動・KAP_APPROVAL_SECRET 送信直前に実バイナリの SHA-256 を検証する。
    #[cfg(not(debug_assertions))]
    let verified_binary_lock =
        match verify_bridge_binary_integrity(&exe_path, BUNDLED_BRIDGE_SHA256) {
            Ok(file) => file,
            Err(err) => {
                log::error!(
                    "Bridge integrity check failed for {:?}: {err}",
                    exe_path
                );
                return;
            }
        };
    let approval_secret = generate_approval_secret();
    let mut command = Command::new(&exe_path);
    command.env_remove("KAP_DEV_SERVER");
    command.env_remove(APPROVAL_SECRET_ENV_LEGACY);
    #[cfg(debug_assertions)]
    command.env("KAP_DEV_SERVER", "1");
    let child = command
        .arg("--config")
        .arg(&config)
        .arg("--port")
        .arg(active_port.to_string())
        .arg("--parent-stdin")
        .current_dir(&dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn();
    #[cfg(not(debug_assertions))]
    drop(verified_binary_lock);
    let mut child = match child {
        Ok(child) => child,
        Err(err) => {
            log::warn!("Failed to start {:?}: {err}", exe_path);
            return;
        }
    };
    if let Some(stdout) = child.stdout.take() {
        spawn_bridge_log_forwarder(stdout, "stdout", log_path.clone());
    }
    if let Some(stderr) = child.stderr.take() {
        spawn_bridge_log_forwarder(stderr, "stderr", log_path);
    }
    let mut stdin = child.stdin.take();
    // 秘密の受け渡しが完了する前に、管理下ポートや承認用の状態を公開しない。
    let sent = stdin
        .as_mut()
        .is_some_and(|pipe| write_parent_stdin_handshake(pipe, &approval_secret).is_ok());
    if !sent {
        drop(stdin.take());
        // 子プロセスが重複起動等で即終了してパイプが閉じた場合、終了コードを確実に回収する。
        let exited = match child.try_wait() {
            Ok(Some(status)) => Some(status),
            Ok(None) => {
                std::thread::sleep(Duration::from_millis(50));
                child.try_wait().ok().flatten()
            }
            Err(_) => None,
        };
        if let Some(status) = exited {
            let code = status.code().unwrap_or(-1);
            LAST_EXIT_CODE.store(code, Ordering::Release);
            log::warn!("Bridge exited before approval handshake completed ({status})");
        } else {
            log::warn!("Failed to send approval secret handshake to bridge stdin");
            let _ = child.kill();
            if let Ok(status) = child.wait() {
                LAST_EXIT_CODE.store(status.code().unwrap_or(-1), Ordering::Release);
            }
        }
        return;
    }
    let job = JobObject::assign_child(&child);
    let child_id = child.id();
    let previous = {
        let mut slot = MANAGED_BRIDGE.lock().unwrap_or_else(|e| e.into_inner());
        {
            let mut secret_slot = APPROVAL_SECRET.lock().unwrap_or_else(|e| e.into_inner());
            *secret_slot = Some(approval_secret);
        }
        slot.replace(ManagedBridge {
            stdin,
            child,
            port: active_port,
            _job: job,
        })
    };
    if let Some(mut prev) = previous {
        drop(prev.stdin.take());
        let _ = prev.child.kill();
        let _ = prev.child.wait();
    }
    // 起動完了と管理下ポート確定を待ってから bridge_port.json を同期し、STARTING ガードを解放する。
    if wait_until_running(active_port, Duration::from_secs(3))
        && verified_managed_port() == Some(active_port)
    {
        write_extension_port_file(&dir, local_data.as_deref(), active_port);
    }
    drop(_guard);
    loop {
        std::thread::sleep(Duration::from_millis(200));
        let mut slot = MANAGED_BRIDGE.lock().unwrap_or_else(|e| e.into_inner());
        let Some(managed) = slot.as_mut() else {
            break;
        };
        if managed.child.id() != child_id {
            break;
        }
        match managed.child.try_wait() {
            Ok(Some(status)) => {
                if status.success() {
                    LAST_EXIT_CODE.store(0, Ordering::Release);
                } else {
                    let code = status.code().unwrap_or(-1);
                    LAST_EXIT_CODE.store(code, Ordering::Release);
                    log::warn!("Bridge exited with {status}");
                }
                *slot = None;
                clear_approval_secret();
                break;
            }
            Ok(None) => {}
            Err(err) => {
                LAST_EXIT_CODE.store(-1, Ordering::Release);
                log::warn!("Could not wait for bridge: {err}");
                *slot = None;
                clear_approval_secret();
                break;
            }
        }
    }
}
