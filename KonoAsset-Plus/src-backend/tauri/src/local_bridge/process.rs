use super::{
    EXIT_ADDR_IN_USE, POLL_INTERVAL,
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
const STOP_TIMEOUT: Duration = Duration::from_secs(3);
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
        if probe_konoasset_health(port).is_some() {
            return true;
        }
        if LAST_EXIT_CODE.load(Ordering::Acquire) == EXIT_ADDR_IN_USE {
            return false;
        }
        std::thread::sleep(POLL_INTERVAL);
    }
    probe_konoasset_health(port).is_some()
}

/// F-01: 自アプリ管理下で生存中の子プロセスに紐づく検証済みポートのみを返す（フェイルクローズ）。
pub fn verified_managed_port() -> Option<u16> {
    let mut slot = MANAGED_BRIDGE.lock().unwrap_or_else(|e| e.into_inner());
    let managed = slot.as_mut()?;
    match managed.child.try_wait() {
        Ok(None) => Some(managed.port),
        Ok(Some(_)) | Err(_) => {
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
        if LAST_EXIT_CODE.load(Ordering::Acquire) == EXIT_ADDR_IN_USE {
            return None;
        }
        std::thread::sleep(POLL_INTERVAL);
    }
    verified_managed_port().filter(|&p| probe_konoasset_health(p).is_some())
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
    let Some(config) = config_path(&dir, local_data) else {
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
        log::warn!("Failed to send approval secret handshake to bridge stdin");
        let _ = child.kill();
        let _ = child.wait();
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
        write_extension_port_file(&dir, active_port);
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
