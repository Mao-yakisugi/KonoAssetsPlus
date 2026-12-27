//! ローカルブリッジの起動・状態確認・ポート変更を調整する。
mod approval;
mod dialogs;
mod files;
mod job;
mod logs;
mod ports;
mod process;

use crate::safe_path;
#[path = "../../../../shared/bridge_security/secrets.rs"]
mod secrets;
#[path = "../../../../shared/bridge_security/win_acl.rs"]
mod win_acl;

#[cfg(test)]
mod tests;

use std::{
    path::{Path, PathBuf},
    sync::{Mutex, atomic::Ordering},
    time::{Duration, Instant},
};

pub use approval::approve_local_full_token;
pub use dialogs::*;
pub use files::{read_configured_mcp_token, read_configured_token};
pub use ports::probe_bridge_port;
pub use process::{run, shutdown_managed_bridge, verified_managed_port};

use crate::bridge_types::{
    BridgePortCheckResult, BridgePortState, LocalBridgeStatus, SetBridgePortResult,
    ports::{DEFAULT_BRIDGE_PORT, RESERVED_TEST_PORT},
};
use files::{
    build_roots, configured_port, find_bridge, resolve_config_path, write_configured_port,
    write_extension_port_file,
};
use ports::{
    is_tcp_open, probe_konoasset_health, probe_konoasset_health_with_challenge,
    probe_verified_bridge_port, suggest_free_port,
};
use process::{
    LAST_EXIT_CODE, STARTING, stop_managed_bridge, wait_until_managed_running, wait_until_running,
};

const START_TIMEOUT: Duration = Duration::from_secs(6);
const POLL_INTERVAL: Duration = Duration::from_millis(120);
pub(super) const EXIT_ADDR_IN_USE: i32 = 98;
pub(super) const EXIT_ALREADY_RUNNING: i32 = 99;
static PORT_CHANGE_LOCK: Mutex<Option<Instant>> = Mutex::new(None);

pub(super) fn is_terminal_start_exit_code(code: i32) -> bool {
    matches!(code, EXIT_ADDR_IN_USE | EXIT_ALREADY_RUNNING)
}

pub(super) fn start_failure_message(exit_code: i32, configured: u16, active_port: u16) -> String {
    match exit_code {
        EXIT_ADDR_IN_USE => {
            format!("Port {configured} is already in use by another application")
        }
        EXIT_ALREADY_RUNNING => {
            "Another KonoAsset-Bridge instance is already running for this configuration. Close the external bridge (e.g. Start_Bridge.bat) and retry.".to_string()
        }
        _ => format!("KonoAsset-Bridge.exe did not respond on port {active_port} in time"),
    }
}

pub fn status(resources: Option<PathBuf>, local_data: Option<PathBuf>) -> LocalBridgeStatus {
    let found = find_bridge(build_roots(resources, local_data.clone()));
    let configured = resolve_config_path(found.as_ref(), local_data)
        .map(|p| configured_port(&p))
        .unwrap_or(DEFAULT_BRIDGE_PORT);
    let verified_port = verified_managed_port();
    let port = verified_port.unwrap_or(configured);
    let running = verified_port.is_some_and(|p| probe_konoasset_health(p).is_some());
    let warning = if !running && is_tcp_open(configured) {
        Some(format!(
            "Port {configured} is occupied by an unverified external process; refusing to trust it."
        ))
    } else {
        None
    };
    let (exe_found, binary_path, error) = match found {
        Some(b) => (true, Some(b.exe_path.to_string_lossy().into_owned()), None),
        None => (
            false,
            None,
            if running {
                None
            } else {
                Some("KonoAsset-Bridge.exe not found".to_string())
            },
        ),
    };
    LocalBridgeStatus {
        running,
        exe_found,
        port,
        binary_path,
        error,
        warning,
    }
}

pub fn start_and_wait(
    resources: Option<PathBuf>,
    local_data: Option<PathBuf>,
) -> LocalBridgeStatus {
    let found = find_bridge(build_roots(resources.clone(), local_data.clone()));
    let configured = resolve_config_path(found.as_ref(), local_data.clone())
        .map(|p| configured_port(&p))
        .unwrap_or(DEFAULT_BRIDGE_PORT);
    let binary_path = found
        .as_ref()
        .map(|b| b.exe_path.to_string_lossy().into_owned());

    // F-01: 管理下子プロセスの生存とヘルス応答の両方が確認できた場合のみ再利用する。
    if let Some(active_port) = verified_managed_port()
        && probe_konoasset_health(active_port).is_some()
    {
        let warning = found
            .as_ref()
            .and_then(|b| write_extension_port_file(&b.dir, local_data.as_deref(), active_port));
        return LocalBridgeStatus {
            running: true,
            exe_found: found.is_some(),
            port: active_port,
            binary_path,
            error: None,
            warning,
        };
    }

    if found.is_none() {
        return LocalBridgeStatus {
            running: false,
            exe_found: false,
            port: configured,
            binary_path: None,
            error: Some("KonoAsset-Bridge.exe not found".to_string()),
            warning: None,
        };
    }

    let local_data_for_sync = local_data.clone();
    LAST_EXIT_CODE.store(0, Ordering::Release);
    std::thread::spawn(move || run(resources, local_data));
    let started_port = wait_until_managed_running(START_TIMEOUT);
    let running = started_port.is_some();
    let active_port = started_port.unwrap_or(configured);
    let warning = if running {
        found.as_ref().and_then(|b| {
            write_extension_port_file(&b.dir, local_data_for_sync.as_deref(), active_port)
        })
    } else {
        None
    };
    let error = if running {
        None
    } else {
        Some(start_failure_message(
            LAST_EXIT_CODE.load(Ordering::Acquire),
            configured,
            active_port,
        ))
    };
    LocalBridgeStatus {
        running,
        exe_found: true,
        port: active_port,
        binary_path,
        error,
        warning,
    }
}

fn port_change_failure(
    port: u16,
    previous_port: u16,
    code: &str,
    conflict_warning: Option<String>,
    suggested_port: Option<u16>,
) -> SetBridgePortResult {
    SetBridgePortResult {
        ok: false,
        port,
        previous_port,
        error_code: Some(code.to_owned()),
        conflict_warning,
        suggested_port,
        restarted: false,
    }
}

fn port_change_rejection(
    check: BridgePortCheckResult,
    previous_port: u16,
) -> Option<SetBridgePortResult> {
    let code = match check.state {
        BridgePortState::InvalidRange => "INVALID_RANGE",
        BridgePortState::ReservedTestPort => "RESERVED_TEST_PORT",
        BridgePortState::OccupiedByOther => "PORT_IN_USE",
        BridgePortState::OccupiedByBridge | BridgePortState::Free => return None,
    };
    Some(port_change_failure(
        check.port,
        previous_port,
        code,
        check.conflict_warning,
        check.suggested_port,
    ))
}

pub fn probe_bridge_port_for_app(
    resources: Option<PathBuf>,
    local_data: Option<PathBuf>,
    port: u16,
) -> BridgePortCheckResult {
    let token = read_configured_token(resources, local_data);
    probe_verified_bridge_port(port, token.as_deref(), verified_managed_port())
}

fn preflight_port_change(
    port: u16,
    previous_port: u16,
    found: Option<&files::Bridge>,
    local_data: Option<&Path>,
    api_token: Option<&str>,
) -> Option<SetBridgePortResult> {
    let check = probe_verified_bridge_port(port, api_token, verified_managed_port());
    if check.state == BridgePortState::OccupiedByBridge
        && port == previous_port
        && verified_managed_port() == Some(port)
    {
        let warning = found.and_then(|b| write_extension_port_file(&b.dir, local_data, port));
        return Some(SetBridgePortResult {
            ok: true,
            port,
            previous_port,
            error_code: warning
                .as_ref()
                .map(|_| "BRIDGE_PORT_SYNC_SKIPPED".to_string()),
            conflict_warning: warning,
            suggested_port: None,
            restarted: false,
        });
    }

    port_change_rejection(check, previous_port)
}

fn start_on_requested_port(
    port: u16,
    resources: Option<&Path>,
    local_data: Option<&Path>,
) -> Result<(), i32> {
    let wait_start = Instant::now() + Duration::from_secs(5);
    while STARTING.load(Ordering::Acquire) && Instant::now() < wait_start {
        std::thread::sleep(Duration::from_millis(25));
    }
    LAST_EXIT_CODE.store(0, Ordering::Release);
    let resources = resources.map(Path::to_path_buf);
    let local_data = local_data.map(Path::to_path_buf);
    std::thread::spawn(move || run(resources, local_data));
    if wait_until_running(port, START_TIMEOUT) && verified_managed_port() == Some(port) {
        Ok(())
    } else {
        Err(LAST_EXIT_CODE.load(Ordering::Acquire))
    }
}

fn authorize_port_change(
    last_prompt: &mut Option<Instant>,
    previous_port: u16,
    port: u16,
    confirm: impl FnOnce(u16, u16) -> bool,
) -> Result<(), &'static str> {
    if last_prompt.is_some_and(|at| at.elapsed() < Duration::from_secs(1)) {
        return Err("RATE_LIMITED");
    }
    let accepted = confirm(previous_port, port);
    *last_prompt = Some(Instant::now());
    accepted.then_some(()).ok_or("CANCELLED")
}

pub fn set_port_and_restart(
    resources: Option<PathBuf>,
    local_data: Option<PathBuf>,
    port: u16,
    confirm: impl FnOnce(u16, u16) -> bool,
) -> SetBridgePortResult {
    let found = find_bridge(build_roots(resources.clone(), local_data.clone()));
    let Some(cfg_path) = resolve_config_path(found.as_ref(), local_data.clone()) else {
        return port_change_failure(
            port,
            DEFAULT_BRIDGE_PORT,
            "CONFIG_PATH_UNAVAILABLE",
            Some("Could not resolve bridge config path.".to_string()),
            None,
        );
    };
    // 同時に複数の確認を開かず、承認から再起動完了まで直列化する。
    let Ok(mut last_prompt) = PORT_CHANGE_LOCK.try_lock() else {
        return port_change_failure(port, configured_port(&cfg_path), "RATE_LIMITED", None, None);
    };
    let previous_port = configured_port(&cfg_path);
    if ports::validate_bridge_port(port).is_err() {
        return port_change_rejection(probe_bridge_port(port), previous_port).unwrap_or_else(
            || port_change_failure(port, previous_port, "INVALID_RANGE", None, None),
        );
    }
    if let Err(code) = authorize_port_change(&mut last_prompt, previous_port, port, confirm) {
        return port_change_failure(port, previous_port, code, None, None);
    }
    if configured_port(&cfg_path) != previous_port {
        return port_change_failure(port, previous_port, "CONFIG_CHANGED", None, None);
    }
    let api_token = read_configured_token(resources.clone(), local_data.clone());
    if let Some(result) = preflight_port_change(
        port,
        previous_port,
        found.as_ref(),
        local_data.as_deref(),
        api_token.as_deref(),
    ) {
        return result;
    }

    // C-02: 旧ブリッジプロセスが config.json を書き換える競合を防ぐため、停止完了後に config.json を更新する。
    let had_pipe = stop_managed_bridge(previous_port);

    // M-5: 外部起動ブリッジが旧ポートで稼働中の場合は config.json / bridge_port.json を書き換えず不整合を防ぐ。
    let external_running = match api_token.as_deref() {
        Some(tok) => probe_konoasset_health_with_challenge(previous_port, tok).is_some(),
        None => probe_konoasset_health(previous_port).is_some(),
    };
    if !had_pipe && previous_port != port && external_running {
        return port_change_failure(
            previous_port,
            previous_port,
            "EXTERNAL_BRIDGE_RUNNING",
            Some(format!(
                "An externally launched bridge is still running on port {previous_port}. Stop or restart it before changing the port to {port}."
            )),
            None,
        );
    }

    if let Err(err) = write_configured_port(&cfg_path, port) {
        // H-4: 停止後に設定書き込みが失敗した場合、旧ポートでブリッジを復旧起動する。
        if had_pipe {
            std::thread::spawn(move || run(resources, local_data));
        }
        return port_change_failure(port, previous_port, "CONFIG_WRITE_FAILED", Some(err), None);
    }

    let Some(bridge) = found else {
        return SetBridgePortResult {
            ok: true,
            port,
            previous_port,
            error_code: Some("EXE_NOT_FOUND".to_string()),
            conflict_warning: None,
            suggested_port: None,
            restarted: false,
        };
    };

    if let Err(exit_code) =
        start_on_requested_port(port, resources.as_deref(), local_data.as_deref())
    {
        let _ = write_configured_port(&cfg_path, previous_port);
        if had_pipe {
            std::thread::spawn(move || run(resources, local_data));
        }
        let error_code = match exit_code {
            EXIT_ADDR_IN_USE => "ADDR_IN_USE",
            EXIT_ALREADY_RUNNING => "EXTERNAL_BRIDGE_RUNNING",
            _ => "START_TIMEOUT",
        };
        return port_change_failure(
            port,
            previous_port,
            error_code,
            Some(format!(
                "Failed to start bridge on port {port}; reverted to {previous_port}."
            )),
            suggest_free_port(port),
        );
    }

    write_extension_port_file(&bridge.dir, local_data.as_deref(), port);
    SetBridgePortResult {
        ok: true,
        port,
        previous_port,
        error_code: None,
        conflict_warning: None,
        suggested_port: None,
        restarted: true,
    }
}
