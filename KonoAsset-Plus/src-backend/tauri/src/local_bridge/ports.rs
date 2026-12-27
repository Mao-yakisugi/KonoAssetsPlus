use std::{
    io::{Read, Write},
    net::{SocketAddr, TcpListener, TcpStream},
    time::Duration,
};

use super::{BridgePortCheckResult, BridgePortState, DEFAULT_BRIDGE_PORT, RESERVED_TEST_PORT};

pub const MIN_BRIDGE_PORT: u16 = 1024;
const PROBE_TIMEOUT: Duration = Duration::from_millis(200);
pub fn validate_bridge_port(port: u16) -> Result<(), BridgePortState> {
    if port < MIN_BRIDGE_PORT {
        return Err(BridgePortState::InvalidRange);
    }
    if port == RESERVED_TEST_PORT {
        return Err(BridgePortState::ReservedTestPort);
    }
    Ok(())
}

pub(super) fn is_tcp_open(port: u16) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    TcpStream::connect_timeout(&addr, PROBE_TIMEOUT).is_ok()
}

fn constant_time_eq_hex(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    if ab.len() != bb.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in ab.iter().zip(bb.iter()) {
        diff |= x.to_ascii_lowercase() ^ y.to_ascii_lowercase();
    }
    diff == 0
}

fn send_health_probe(port: u16, path: &str) -> Option<serde_json::Value> {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let mut stream = TcpStream::connect_timeout(&addr, PROBE_TIMEOUT).ok()?;
    let _ = stream.set_read_timeout(Some(Duration::from_millis(400)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(400)));
    let req = format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n");
    stream.write_all(req.as_bytes()).ok()?;
    let mut buf = Vec::with_capacity(1024);
    let mut chunk = [0u8; 512];
    loop {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                buf.extend_from_slice(&chunk[..n]);
                if buf.len() >= 8192 {
                    break;
                }
            }
            Err(_) => break,
        }
    }
    let text = String::from_utf8_lossy(&buf);
    let body = text
        .split_once("\r\n\r\n")
        .or_else(|| text.split_once("\n\n"))
        .map(|(_, b)| b.trim())?;
    let parsed = serde_json::from_str::<serde_json::Value>(body)
        .ok()
        .or_else(|| {
            let start = body.find('{')?;
            let end = body.rfind('}')?;
            if end > start {
                serde_json::from_str::<serde_json::Value>(&body[start..=end]).ok()
            } else {
                None
            }
        })?;
    if parsed.get("ok").and_then(serde_json::Value::as_bool) != Some(true)
        || parsed.get("service").and_then(serde_json::Value::as_str) != Some("konoasset-bridge")
    {
        return None;
    }
    Some(parsed)
}

pub fn probe_konoasset_health(port: u16) -> Option<String> {
    let parsed = send_health_probe(port, "/api/health")?;
    let version = parsed
        .get("version")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
        .to_string();
    Some(version)
}

/// F-02: `/api/health?challenge=<nonce>` の HMAC-SHA256 証明を定数時間照合し、
/// 正規の KonoAsset-Bridge であることを暗号学的に検証する。
pub fn probe_konoasset_health_with_challenge(port: u16, api_token: &str) -> Option<String> {
    if api_token.is_empty()
        || api_token
            .chars()
            .any(|c| c.is_control() || matches!(c, '\r' | '\n' | '\0'))
    {
        return None;
    }
    let challenge = uuid::Uuid::new_v4().simple().to_string();
    let parsed = send_health_probe(port, &format!("/api/health?challenge={challenge}"))?;
    let proof = parsed
        .get("challengeProof")
        .and_then(serde_json::Value::as_str)
        .filter(|s| !s.is_empty())?;
    let expected = super::approval::hmac_sha256_hex(
        api_token.as_bytes(),
        format!("konoasset-bridge-health-v1:{challenge}:{port}").as_bytes(),
    );
    if !constant_time_eq_hex(proof, &expected) {
        return None;
    }
    let version = parsed
        .get("version")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
        .to_string();
    Some(version)
}

fn is_port_free(port: u16) -> bool {
    if validate_bridge_port(port).is_err() {
        return false;
    }
    if is_tcp_open(port) {
        return false;
    }
    TcpListener::bind(("127.0.0.1", port)).is_ok()
}

pub fn suggest_free_port(preferred: u16) -> Option<u16> {
    let start = if preferred < MIN_BRIDGE_PORT {
        DEFAULT_BRIDGE_PORT
    } else {
        preferred
    };
    for offset in 1u16..=64 {
        let candidate = start.saturating_add(offset);
        if candidate > start && is_port_free(candidate) {
            return Some(candidate);
        }
    }
    for candidate in 18323u16..=18400 {
        if is_port_free(candidate) {
            return Some(candidate);
        }
    }
    TcpListener::bind(("127.0.0.1", 0))
        .ok()
        .and_then(|l| l.local_addr().ok())
        .map(|a| a.port())
        .filter(|&p| validate_bridge_port(p).is_ok())
}

/// F-02: 設定済み `api_token` による HMAC チャレンジ認証、または管理下プロセスとの一致を必須とする。
/// 正規性を証明できないリスナーはすべて `OccupiedByOther` (`is_available: false`) として扱う。
pub fn probe_verified_bridge_port(
    port: u16,
    api_token: Option<&str>,
    managed_port: Option<u16>,
) -> BridgePortCheckResult {
    if let Err(state) = validate_bridge_port(port) {
        let warning = match state {
            BridgePortState::InvalidRange => {
                format!("Port must be between {MIN_BRIDGE_PORT} and 65535.")
            }
            BridgePortState::ReservedTestPort => {
                format!("Port {RESERVED_TEST_PORT} is reserved for automated tests.")
            }
            _ => "Invalid port.".to_string(),
        };
        return BridgePortCheckResult {
            port,
            state,
            is_available: false,
            conflict_warning: Some(warning),
            suggested_port: suggest_free_port(DEFAULT_BRIDGE_PORT),
            bridge_version: None,
        };
    }

    if is_tcp_open(port) {
        let verified_version = match api_token.filter(|t| !t.is_empty()) {
            Some(token) => probe_konoasset_health_with_challenge(port, token),
            None if managed_port == Some(port) => probe_konoasset_health(port),
            None => None,
        };
        if let Some(version) = verified_version {
            return BridgePortCheckResult {
                port,
                state: BridgePortState::OccupiedByBridge,
                is_available: true,
                conflict_warning: None,
                suggested_port: None,
                bridge_version: (!version.is_empty()).then_some(version),
            };
        }
        return BridgePortCheckResult {
            port,
            state: BridgePortState::OccupiedByOther,
            is_available: false,
            conflict_warning: Some(format!(
                "Port {port} is already in use by another application."
            )),
            suggested_port: suggest_free_port(port),
            bridge_version: None,
        };
    }

    if TcpListener::bind(("127.0.0.1", port)).is_err() {
        return BridgePortCheckResult {
            port,
            state: BridgePortState::OccupiedByOther,
            is_available: false,
            conflict_warning: Some(format!(
                "Port {port} cannot be bound because another application is using it."
            )),
            suggested_port: suggest_free_port(port),
            bridge_version: None,
        };
    }

    BridgePortCheckResult {
        port,
        state: BridgePortState::Free,
        is_available: true,
        conflict_warning: None,
        suggested_port: None,
        bridge_version: None,
    }
}

pub fn probe_bridge_port(port: u16) -> BridgePortCheckResult {
    probe_verified_bridge_port(port, None, super::verified_managed_port())
}

/// F-01: ポート占有時に未検証リスナーを再利用せず、安全な起動ポートを決定する。
pub(super) fn resolve_launch_port(
    preferred: u16,
    preferred_is_free: bool,
    suggested_free: Option<u16>,
) -> Result<u16, String> {
    if validate_bridge_port(preferred).is_ok() && preferred_is_free {
        return Ok(preferred);
    }
    match suggested_free {
        Some(p) if validate_bridge_port(p).is_ok() && p != preferred => Ok(p),
        _ => Err(format!(
            "Preferred bridge port {preferred} is occupied by an unverified listener and no safe fallback port is available"
        )),
    }
}

pub(super) fn pick_safe_launch_port(preferred: u16) -> Result<u16, String> {
    let preferred_free = is_port_free(preferred);
    let fallback = if validate_bridge_port(preferred).is_ok() && preferred_free {
        None
    } else {
        suggest_free_port(preferred)
            .filter(|&p| validate_bridge_port(p).is_ok() && p != preferred && is_port_free(p))
    };
    resolve_launch_port(preferred, preferred_free, fallback)
}
