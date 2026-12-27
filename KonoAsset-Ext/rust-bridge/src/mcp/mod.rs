//! 本体の認証とは独立したローカル連携。監査には固定の経路名だけを残す。
mod admin;
pub(crate) use admin::{set_parent_approval_secret, snapshot_readonly};
pub(crate) mod stdio;
mod tools;
pub(crate) use tools::unknown_rest_endpoint;

use crate::{
    Context, VERSION,
    http::{error, respond, single},
    plugins::native::Manager,
};
use axum::{
    http::{Method, StatusCode, request::Parts},
    response::Response,
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::VecDeque,
    fs::{self, File, OpenOptions},
    io::{BufRead, BufReader, ErrorKind, Write},
    path::{Path, PathBuf},
    sync::{
        LazyLock, Mutex,
        atomic::{AtomicBool, Ordering},
    },
};
use subtle::ConstantTimeEq;

static ENDPOINTS: LazyLock<Vec<Value>> =
    LazyLock::new(|| serde_json::from_str(include_str!("endpoints.json")).unwrap_or_default());

pub(crate) fn external(path: &str) -> bool {
    path == "/mcp" || path.starts_with("/api/v1/")
}

pub(crate) struct Denied(StatusCode, &'static str, &'static str);

pub(crate) fn authorize(cfg: &Value, rpc: bool, header: &str) -> Result<&'static str, Denied> {
    if rpc && cfg["mcp_enabled"] != true {
        return Err(Denied(
            StatusCode::SERVICE_UNAVAILABLE,
            "mcp_disabled",
            "MCP server hub is disabled",
        ));
    }
    if !rpc && cfg["rest_api_enabled"] != true {
        return Err(Denied(
            StatusCode::SERVICE_UNAVAILABLE,
            "rest_api_disabled",
            "External REST API (/api/v1) is disabled",
        ));
    }
    let token = header
        .split_once(' ')
        .filter(|(scheme, _)| scheme.eq_ignore_ascii_case("bearer"))
        .map_or("", |(_, s)| s.trim())
        .as_bytes();
    let supplied = Sha256::digest(token);
    let matches = |key: &str| {
        let expected = cfg[key].as_str().unwrap_or_default().as_bytes();
        bool::from(supplied.ct_eq(&Sha256::digest(expected))) & !expected.is_empty()
    };
    let standard = matches("mcp_token");
    let local = matches("mcp_local_full_token") & (cfg["mcp_local_full_token_enabled"] == true);
    if standard {
        Ok("standard")
    } else if local {
        Ok("local_full")
    } else {
        Err(Denied(
            StatusCode::UNAUTHORIZED,
            if token.is_empty() {
                "missing_bearer"
            } else {
                "invalid_bearer"
            },
            "Invalid or missing Bearer token",
        ))
    }
}

const AUDIT_MAX_MEMORY: usize = 100;
const AUDIT_DEFAULT_ROTATE_BYTES: u64 = 1024 * 1024; // 1 MiB

pub(crate) struct Audit {
    logs: Mutex<VecDeque<Value>>,
    io_lock: Mutex<()>,
    dacl_applied: AtomicBool,
    path: Option<PathBuf>,
    max_file_bytes: u64,
}

impl Default for Audit {
    fn default() -> Self {
        Self {
            logs: Mutex::new(VecDeque::new()),
            io_lock: Mutex::new(()),
            dacl_applied: AtomicBool::new(false),
            path: None,
            max_file_bytes: AUDIT_DEFAULT_ROTATE_BYTES,
        }
    }
}

#[cfg(windows)]
fn open_audit_file(path: &Path) -> std::io::Result<File> {
    use std::os::windows::fs::OpenOptionsExt;

    const FILE_APPEND_DATA: u32 = 0x0000_0004;
    const SYNCHRONIZE: u32 = 0x0010_0000;
    const READ_CONTROL: u32 = 0x0002_0000;
    const WRITE_DAC: u32 = 0x0004_0000;

    OpenOptions::new()
        .create(true)
        .access_mode(FILE_APPEND_DATA | SYNCHRONIZE | READ_CONTROL | WRITE_DAC)
        .open(path)
}

#[cfg(unix)]
fn open_audit_file(path: &Path) -> std::io::Result<File> {
    use std::os::unix::fs::OpenOptionsExt;

    OpenOptions::new()
        .create(true)
        .append(true)
        .mode(0o600)
        .open(path)
}

#[cfg(not(any(windows, unix)))]
fn open_audit_file(path: &Path) -> std::io::Result<File> {
    OpenOptions::new().create(true).append(true).open(path)
}

fn route(parts: &Parts) -> (&'static str, String) {
    let path = parts.uri.path();
    if path == "/mcp" {
        return ("mcp", "POST /mcp".into());
    }
    let name = match path
        .trim_start_matches("/api/v1/")
        .split('/')
        .collect::<Vec<_>>()
        .as_slice()
    {
        ["assets", _, "compatible"] => "assets/{id}/compatible",
        ["assets", _] => "assets/{id}",
        ["outfits", _, "credits"] => "outfits/{id}/credits",
        ["downloads", "import"] => "downloads/import",
        [key @ ("status" | "assets" | "boxes" | "outfits" | "stats")] => key,
        _ => "unknown",
    };
    ("rest", format!("{} /api/v1/{name}", parts.method))
}

impl Audit {
    pub(crate) fn open(plugin_data_dir: &Path) -> Self {
        if plugin_data_dir.as_os_str().is_empty() {
            return Self::default();
        }
        Self::with_file(
            plugin_data_dir.join("mcp_audit.jsonl"),
            AUDIT_DEFAULT_ROTATE_BYTES,
        )
    }

    fn with_file(path: PathBuf, max_file_bytes: u64) -> Self {
        let mut logs = VecDeque::with_capacity(AUDIT_MAX_MEMORY);
        if let Ok(file) = fs::File::open(&path) {
            let reader = BufReader::new(file);
            for line in reader.lines().map_while(Result::ok) {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                if let Ok(entry) = serde_json::from_str::<Value>(trimmed) {
                    logs.push_front(entry);
                    if logs.len() > AUDIT_MAX_MEMORY {
                        logs.pop_back();
                    }
                }
            }
        }
        Self {
            logs: Mutex::new(logs),
            io_lock: Mutex::new(()),
            dacl_applied: AtomicBool::new(false),
            path: Some(path),
            max_file_bytes: max_file_bytes.max(1024),
        }
    }

    fn persist_entry(&self, entry: &Value) {
        let Some(path) = &self.path else {
            return;
        };
        let _io_guard = self.io_lock.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(parent) = path.parent()
            && let Err(e) = fs::create_dir_all(parent)
        {
            eprintln!(
                "[konoasset-bridge] mcp_audit create_dir_all failed ({}): {e}",
                parent.display()
            );
            return;
        }
        match fs::metadata(path) {
            Ok(meta) if meta.len() >= self.max_file_bytes => {
                let rotated = PathBuf::from(format!("{}.1", path.display()));
                if let Err(e) = fs::remove_file(&rotated)
                    && e.kind() != ErrorKind::NotFound
                {
                    eprintln!(
                        "[konoasset-bridge] mcp_audit remove rotated file failed ({}): {e}",
                        rotated.display()
                    );
                }
                if let Err(e) = fs::rename(path, &rotated) {
                    eprintln!(
                        "[konoasset-bridge] mcp_audit rotate rename failed ({} -> {}): {e}",
                        path.display(),
                        rotated.display()
                    );
                } else {
                    self.dacl_applied.store(false, Ordering::Relaxed);
                }
            }
            Ok(_) => {}
            Err(e) if e.kind() == ErrorKind::NotFound => {}
            Err(e) => {
                eprintln!(
                    "[konoasset-bridge] mcp_audit metadata check failed ({}): {e}",
                    path.display()
                );
            }
        }
        let existed_before = path.exists();
        let mut file = match open_audit_file(path) {
            Ok(file) => file,
            Err(e) => {
                eprintln!(
                    "[konoasset-bridge] mcp_audit open failed ({}): {e}",
                    path.display()
                );
                return;
            }
        };
        if !existed_before || !self.dacl_applied.load(Ordering::Relaxed) {
            match crate::config::restrict_file_to_current_user(&file) {
                Ok(()) => self.dacl_applied.store(true, Ordering::Relaxed),
                Err(e) => {
                    eprintln!(
                        "[konoasset-bridge] mcp_audit DACL restriction failed ({}): {e}",
                        path.display()
                    );
                }
            }
        }
        match serde_json::to_string(entry) {
            Ok(line) => {
                if let Err(e) = writeln!(file, "{line}") {
                    eprintln!(
                        "[konoasset-bridge] mcp_audit write failed ({}): {e}",
                        path.display()
                    );
                }
            }
            Err(e) => {
                eprintln!(
                    "[konoasset-bridge] mcp_audit serialize failed ({}): {e}",
                    path.display()
                );
            }
        }
    }

    fn record(
        &self,
        channel: &str,
        action: &str,
        status: StatusCode,
        scope: &str,
        detail: &str,
        r18_blocked: bool,
    ) {
        let entry = json!({
            "at": crate::now(),
            "channel": channel,
            "action": action.chars().take(120).collect::<String>(),
            "status": status.as_u16(),
            "tokenScope": scope,
            "r18Blocked": r18_blocked,
            "detail": detail
        });
        {
            let mut logs = self.logs.lock().unwrap_or_else(|e| e.into_inner());
            logs.truncate(AUDIT_MAX_MEMORY - 1);
            logs.push_front(entry.clone());
        }
        self.persist_entry(&entry);
    }

    pub(super) fn clear_with_trail(&self) -> usize {
        let (count, trail) = {
            let mut logs = self.logs.lock().unwrap_or_else(|e| e.into_inner());
            let count = logs.len();
            logs.clear();
            let at = crate::now();
            let trail = json!({
                "at": at,
                "channel": "system",
                "action": "audit_cleared",
                "status": StatusCode::OK.as_u16(),
                "tokenScope": "internal",
                "r18Blocked": false,
                "detail": format!("cleared={count} at={at}")
            });
            logs.push_front(trail.clone());
            (count, trail)
        };
        self.persist_entry(&trail);
        count
    }

    pub(crate) fn denied(&self, parts: &Parts, status: StatusCode, detail: &str) {
        let (channel, action) = route(parts);
        self.record(channel, &action, status, "none", detail, false);
    }
    pub(crate) fn reject(&self, parts: &Parts, reason: Denied) -> Response {
        self.denied(parts, reason.0, reason.1);
        error(reason.0, reason.2)
    }
    pub(crate) fn execute(
        &self,
        app: &crate::App,
        native: &Manager,
        parts: &Parts,
        payload: Option<&[u8]>,
    ) -> Response {
        let path = parts.uri.path();
        let rpc = path == "/mcp";
        let auth = {
            let Ok(ctx) = app.lock() else {
                return error(StatusCode::SERVICE_UNAVAILABLE, "Service unavailable");
            };
            authorize(
                &ctx.config,
                rpc,
                single(&parts.headers, "authorization").unwrap_or_default(),
            )
        };
        let scope = match auth {
            Ok(scope) => scope,
            Err(denied) => return self.reject(parts, denied),
        };
        let (channel, mut action) = route(parts);
        let response = (|| {
            let body = match payload {
                None | Some([]) => json!({}),
                Some(bytes) => match serde_json::from_slice::<Value>(bytes) {
                    Ok(v) if rpc || v.is_object() => v,
                    _ if rpc => {
                        return respond(
                            StatusCode::BAD_REQUEST,
                            json!({"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"Parse error"}}),
                        );
                    }
                    _ => return error(StatusCode::BAD_REQUEST, "Expected a JSON object"),
                },
            };
            if rpc {
                if parts.method != Method::POST {
                    return error(StatusCode::METHOD_NOT_ALLOWED, "POST required");
                }
                action = match body["method"].as_str() {
                    Some("tools/call") => {
                        let name = body["params"]["name"].as_str().unwrap_or("");
                        if matches!(
                            name.trim_start_matches("konoasset."),
                            "list_assets"
                                | "get_asset"
                                | "list_boxes"
                                | "list_outfits"
                                | "get_outfit_credits"
                                | "find_compatible_assets"
                                | "get_statistics"
                                | "import_downloads"
                        ) {
                            format!("tools/call:{name}")
                        } else if name.starts_with("plugin.") {
                            "tools/call:plugin".into()
                        } else {
                            "tools/call".into()
                        }
                    }
                    Some(
                        m @ ("ping" | "initialize" | "notifications/initialized" | "tools/list"),
                    ) => m.into(),
                    _ => "mcp".into(),
                };
            }
            let native_call = {
                let Ok(mut ctx) = app.lock() else {
                    return error(StatusCode::SERVICE_UNAVAILABLE, "Service unavailable");
                };
                if ctx.snapshot().is_err() {
                    return error(StatusCode::CONFLICT, "Library unavailable");
                }
                if path == "/api/v1/status" && parts.method == Method::GET {
                    let endpoints = ENDPOINTS
                        .iter()
                        .map(|ep| {
                            format!(
                                "{} /api/v1{}",
                                ep["method"].as_str().unwrap_or_default(),
                                ep["path"].as_str().unwrap_or_default()
                            )
                        })
                        .collect::<Vec<_>>();
                    return respond(
                        StatusCode::OK,
                        json!({"ok":true,"version":VERSION,"mcpEnabled":ctx.config["mcp_enabled"]==true,
                        "restApiEnabled":true,"tokenScope":scope,"allowSensitive":false,"allowWrite":ctx.config["mcp_allow_write"]==true,"endpoints":endpoints}),
                    );
                }
                if rpc {
                    tools::prepare_native(&ctx, native, &body, scope)
                } else {
                    None
                }
            };
            if let Some(call) = native_call {
                // 停止・ポリシー変更がプラグインの応答待ちに巻き込まれないようにする。
                return call();
            }
            tools::handle(app, native, parts, &body, scope).unwrap_or_else(|_| {
                error(StatusCode::INTERNAL_SERVER_ERROR, "External request failed")
            })
        })();
        let status = response
            .extensions()
            .get::<StatusCode>()
            .copied()
            .unwrap_or(response.status());
        let r18_blocked = response
            .extensions()
            .get::<tools::R18Blocked>()
            .is_some_and(|flag| flag.0);
        self.record(channel, &action, status, scope, "", r18_blocked);
        response
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn external_tokens_require_channel_and_scope() {
        let mut cfg = crate::config::defaults();
        for key in [
            "mcp_enabled",
            "rest_api_enabled",
            "mcp_allow_write",
            "mcp_local_full_token_enabled",
            "allow_native_plugins",
            "mcp_r18_allow_persistent",
        ] {
            assert_eq!(cfg[key], false);
        }
        cfg["mcp_enabled"] = json!(true);
        cfg["mcp_token"] = json!("abc");
        cfg["mcp_local_full_token"] = json!("xyz");
        for header in ["Bearer ab", "Bearer xyz", "abc", "Bearer ", "Basic abc"] {
            assert!(authorize(&cfg, true, header).is_err());
        }
        assert!(authorize(&cfg, false, "Bearer abc").is_err());
        assert_eq!(authorize(&cfg, true, "bearer abc").ok(), Some("standard"));
        cfg["mcp_local_full_token_enabled"] = json!(true);
        assert_eq!(authorize(&cfg, true, "Bearer xyz").ok(), Some("local_full"));
    }

    #[test]
    fn audit_bounded_and_redacted() {
        let log = Audit::default();
        let parts = axum::http::Request::builder()
            .uri("/api/v1/assets/private.psd?key=secret")
            .body(())
            .unwrap()
            .into_parts()
            .0;
        for _ in 0..105 {
            log.denied(&parts, StatusCode::UNAUTHORIZED, "missing_bearer");
        }
        let entries = log.logs.lock().unwrap();
        assert_eq!(entries.len(), 100);
        assert_eq!(entries[0]["action"], "GET /api/v1/assets/{id}");
    }

    #[test]
    fn audit_records_r18_blocked_and_increments_counts() {
        let log = Audit::default();
        log.record(
            "mcp",
            "tools/call:konoasset.list_assets",
            StatusCode::OK,
            "standard",
            "",
            true,
        );
        log.record(
            "rest",
            "GET /api/v1/assets/{id}",
            StatusCode::NOT_FOUND,
            "standard",
            "",
            true,
        );
        log.record(
            "mcp",
            "tools/call:konoasset.get_statistics",
            StatusCode::OK,
            "standard",
            "",
            false,
        );
        let recent = log.recent(50);
        let r18_count = recent.iter().filter(|l| l["r18Blocked"] == true).count();
        assert_eq!(r18_count, 2);
        assert_eq!(recent[0]["r18Blocked"], false);
        assert_eq!(recent[1]["r18Blocked"], true);
        assert_eq!(recent[2]["r18Blocked"], true);
    }

    #[test]
    fn audit_persists_rotates_and_records_clear_trail() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("mcp_audit.jsonl");
        let log = Audit::with_file(path.clone(), 1024);
        for i in 0..12 {
            log.record(
                "mcp",
                &format!("tools/call:konoasset.list_assets#{i}"),
                StatusCode::OK,
                "standard",
                "persistence-check",
                false,
            );
        }
        assert!(path.is_file());
        let rotated = PathBuf::from(format!("{}.1", path.display()));
        assert!(rotated.is_file(), "expected rotated jsonl file");

        // clear_with_trail は件数を返し、audit_cleared エントリをメモリとファイル双方に残す
        let cleared = log.clear_with_trail();
        assert_eq!(cleared, 12);
        let after_clear = log.recent(10);
        assert_eq!(after_clear.len(), 1);
        assert_eq!(after_clear[0]["action"], "audit_cleared");
        assert!(
            after_clear[0]["detail"]
                .as_str()
                .unwrap()
                .contains("cleared=12")
        );

        // 再起動相当のロードで audit_cleared 証跡が復元される
        let reloaded = Audit::open(dir.path());
        let entries = reloaded.recent(10);
        assert!(!entries.is_empty());
        assert_eq!(entries[0]["action"], "audit_cleared");
    }

    #[test]
    fn audit_io_lock_is_independent_from_memory_logs_lock() {
        let dir = tempfile::tempdir().unwrap();
        let log = Audit::with_file(dir.path().join("mcp_audit.jsonl"), 1024);
        log.record("mcp", "tools/list", StatusCode::OK, "standard", "ok", false);
        // io_lock を保持していても、メモリ参照 (recent) はブロックされないこと
        let _io_guard = log.io_lock.lock().unwrap();
        let recent = log.recent(5);
        assert_eq!(recent.len(), 1);
        assert_eq!(recent[0]["action"], "tools/list");
    }

    #[cfg(windows)]
    #[test]
    fn audit_jsonl_applies_protected_dacl_on_create_and_rotate() {
        use crate::config::dacl_tests::{current_user_sid_string, read_dacl_sddl};

        let assert_restricted = |target: &Path, label: &str| {
            let sddl = read_dacl_sddl(target);
            let sid = current_user_sid_string().expect("current user SID");
            assert!(
                sddl.starts_with("D:P"),
                "{label}: expected protected DACL (D:P), got: {sddl}"
            );
            assert!(
                sddl.contains(&format!("(A;;FA;;;{sid})")),
                "{label}: missing current user ACE: {sddl}"
            );
            assert!(
                sddl.contains("(A;;FA;;;SY)"),
                "{label}: missing SYSTEM ACE: {sddl}"
            );
            assert_eq!(
                sddl.matches('(').count(),
                2,
                "{label}: unexpected extra ACEs in DACL: {sddl}"
            );
        };

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("mcp_audit.jsonl");
        let log = Audit::with_file(path.clone(), 1024);

        // 1. 初回生成時の DACL 検証
        log.record(
            "mcp",
            "tools/list",
            StatusCode::OK,
            "standard",
            "first",
            false,
        );
        assert!(path.is_file());
        assert_restricted(&path, "initial mcp_audit.jsonl");

        // 2. ローテーション発生後の新規ファイルおよびローテート済みファイルの DACL 検証
        for i in 0..12 {
            log.record(
                "mcp",
                &format!("tools/call:konoasset.list_assets#{i}"),
                StatusCode::OK,
                "standard",
                "rotate-dacl-check",
                false,
            );
        }
        let rotated = PathBuf::from(format!("{}.1", path.display()));
        assert!(rotated.is_file(), "expected rotated jsonl file");
        assert_restricted(&path, "post-rotation mcp_audit.jsonl");
        assert_restricted(&rotated, "rotated mcp_audit.jsonl.1");

        // 3. clear_with_trail 後も DACL が維持されていること
        log.clear_with_trail();
        assert_restricted(&path, "post-clear mcp_audit.jsonl");
    }
}
