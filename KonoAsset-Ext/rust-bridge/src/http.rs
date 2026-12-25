mod assets;

use std::{path::PathBuf, sync::Arc, time::Duration};

use axum::{
    Json, Router,
    body::{Body, to_bytes},
    extract::{Request, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode, header, request::Parts, uri::Authority},
    response::{IntoResponse, Response},
};
use serde_json::{Value, json};
use subtle::ConstantTimeEq;

use crate::{App, VERSION, mcp, plugins};

const JSON: &str = "application/json; charset=utf-8";
const MAX_BODY: usize = 10 * 1024 * 1024;
const TOKEN: &str = "x-konoasset-token";
const LIBRARY: &str = "x-konoasset-library-id";

struct Server {
    app: App,
    extension: PathBuf,
    policy: Policy,
    port: u16,
    bundled: PathBuf,
    native: plugins::native::Manager,
    audit: mcp::Audit,
    body_slots: Arc<tokio::sync::Semaphore>,
    workers: Arc<tokio::sync::Semaphore>,
    external_workers: Arc<tokio::sync::Semaphore>,
}

struct Policy {
    port: u16,
    clients: Vec<&'static str>,
    origins: Vec<String>,
    extra: std::sync::RwLock<Vec<String>>,
    allowed_extensions: std::sync::RwLock<Vec<String>>,
    test_mode: bool,
    frame_policy: String,
    token: std::sync::RwLock<String>,
    require_token: std::sync::atomic::AtomicBool,
}

pub fn open_dashboard(port: u16) -> anyhow::Result<()> {
    if std::env::var("KONOASSET_DISABLE_OS_OPEN").as_deref() != Ok("1") {
        crate::desktop::open(std::ffi::OsStr::new(&format!("http://127.0.0.1:{port}/")))?;
    }
    Ok(())
}

pub fn router(app: App, extension: PathBuf, port: u16) -> Router {
    let dev = std::env::var("KAP_DEV_SERVER").as_deref() == Ok("1");
    // 認証と接続元の設定は /api/config の更新対象外。
    let mut bundled = extension.with_file_name("bundled_plugins");
    let native = plugins::native::Manager::new(port);
    let (policy, audit) = {
        let mut ctx = app.lock().unwrap_or_else(|e| e.into_inner());
        let fixture = cfg!(debug_assertions) && std::env::var_os("KAP_TEST_WEB_FIXTURES").is_some();
        if fixture && !bundled.exists() {
            bundled = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../bundled_plugins");
        }
        if !fixture
            && port != 18322
            && ctx.config["port"] != 18322
            && let Err(e) = plugins::initialize(&mut ctx, &bundled)
        {
            eprintln!("同梱プラグインを初期化できませんでした。{e}");
        }
        native.set_max_processes(
            ctx.config["max_native_plugin_processes"]
                .as_u64()
                .unwrap_or(5) as usize,
        );
        let plugin_dir = crate::config::plugin(&ctx.config);
        if ctx.config["allow_native_plugins"] == true {
            native.sync(&plugin_dir.join("plugins"), true);
        }
        (Policy::new(&ctx.config, port, dev), mcp::Audit::open(&plugin_dir))
    };
    Router::new().fallback(serve).with_state(Arc::new(Server {
        app,
        extension,
        policy,
        bundled,
        native,
        audit,
        port,
        body_slots: Arc::new(tokio::sync::Semaphore::new(8)),
        workers: Arc::new(tokio::sync::Semaphore::new(4)),
        external_workers: Arc::new(tokio::sync::Semaphore::new(2)),
    }))
}

impl Policy {
    fn new(config: &Value, port: u16, dev: bool) -> Self {
        let test_mode = config["port"] == 18322;
        let mut clients = Vec::new();
        let origins = vec![
            format!("http://127.0.0.1:{port}"),
            format!("http://localhost:{port}"),
        ];
        if !test_mode {
            clients.extend([
                "tauri://localhost",
                "http://tauri.localhost",
                "https://tauri.localhost",
            ]);
            if dev {
                clients.push("http://localhost:1420");
            }
        }
        let frame_policy = std::iter::once("frame-ancestors 'self'")
            .chain(clients.iter().copied())
            .collect::<Vec<_>>()
            .join(" ");
        Self {
            port,
            clients,
            origins,
            extra: std::sync::RwLock::new(Self::extra_origins(config)),
            allowed_extensions: std::sync::RwLock::new(Self::extension_origins(config)),
            test_mode,
            frame_policy,
            token: std::sync::RwLock::new(config["api_token"].as_str().unwrap_or_default().to_owned()),
            require_token: std::sync::atomic::AtomicBool::new(
                config["require_auth_token"].as_bool().unwrap_or(true),
            ),
        }
    }

    fn current_token(&self) -> String {
        self.token
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    fn requires_token(&self) -> bool {
        self.require_token.load(std::sync::atomic::Ordering::Acquire)
    }

    fn sync_from_config(&self, config: &Value) {
        *self.extra.write().unwrap_or_else(|e| e.into_inner()) = Self::extra_origins(config);
        *self
            .allowed_extensions
            .write()
            .unwrap_or_else(|e| e.into_inner()) = Self::extension_origins(config);
        if let Some(next_token) = config["api_token"].as_str() {
            *self.token.write().unwrap_or_else(|e| e.into_inner()) = next_token.to_owned();
        }
        if let Some(req) = config["require_auth_token"].as_bool() {
            self.require_token
                .store(req, std::sync::atomic::Ordering::Release);
        }
    }

    fn extra_origins(config: &Value) -> Vec<String> {
        config["allowed_origins"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .filter(|s| !s.starts_with("chrome-extension://") && !s.starts_with("moz-extension://"))
            .filter(|s| crate::config::validate_allowed_origin(s).is_ok())
            .map(str::to_owned)
            .collect()
    }

    fn extension_origins(config: &Value) -> Vec<String> {
        let mut out = Vec::new();
        for id in config["allowed_extension_ids"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            if id.starts_with("chrome-extension://") || id.starts_with("moz-extension://") {
                if crate::config::validate_allowed_origin(id).is_ok() {
                    out.push(id.to_owned());
                }
            } else {
                let chrome = format!("chrome-extension://{id}");
                if crate::config::validate_allowed_origin(&chrome).is_ok() {
                    out.push(chrome);
                }
                let moz = format!("moz-extension://{id}");
                if crate::config::validate_allowed_origin(&moz).is_ok() {
                    out.push(moz);
                }
            }
        }
        for o in config["allowed_origins"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .filter(|s| s.starts_with("chrome-extension://") || s.starts_with("moz-extension://"))
            .filter(|s| crate::config::validate_allowed_origin(s).is_ok())
        {
            out.push(o.to_owned());
        }
        out
    }

    fn is_allowed_extension_origin(&self, origin: &str) -> bool {
        (origin.starts_with("chrome-extension://") || origin.starts_with("moz-extension://"))
            && self
                .allowed_extensions
                .read()
                .is_ok_and(|list| list.iter().any(|o| o == origin))
    }

    fn has_valid_token(&self, headers: &HeaderMap) -> bool {
        let token = self.current_token();
        if token.is_empty() {
            return false;
        }
        let supplied = single(headers, TOKEN).unwrap_or_default();
        bool::from(supplied.as_bytes().ct_eq(token.as_bytes()))
    }

    fn hex_val(b: u8) -> Option<u8> {
        match b {
            b'0'..=b'9' => Some(b - b'0'),
            b'a'..=b'f' => Some(b - b'a' + 10),
            b'A'..=b'F' => Some(b - b'A' + 10),
            _ => None,
        }
    }

    fn percent_decode_segment(segment: &str) -> Result<String, &'static str> {
        let bytes = segment.as_bytes();
        let mut out = Vec::with_capacity(bytes.len());
        let mut i = 0;
        while i < bytes.len() {
            if bytes[i] == b'%' {
                if i + 2 >= bytes.len() {
                    return Err("invalid_percent_encoding");
                }
                let hi = Self::hex_val(bytes[i + 1]).ok_or("invalid_percent_encoding")?;
                let lo = Self::hex_val(bytes[i + 2]).ok_or("invalid_percent_encoding")?;
                out.push((hi << 4) | lo);
                i += 3;
            } else {
                out.push(bytes[i]);
                i += 1;
            }
        }
        String::from_utf8(out).map_err(|_| "invalid_utf8_segment")
    }

    /// リクエストパスを検証し単一の正規化済みパス（連続 '/' 圧縮・末尾 '/' 除去、ルート "/" は維持）へ統一する。
    /// '\\', '\0', '%2f', '%5c', '%00' およびデコード後に '.' / '..' となるセグメントは拒否する。
    fn validate_and_normalize_path(raw_path: &str) -> Result<String, &'static str> {
        if raw_path.is_empty() || !raw_path.starts_with('/') {
            return Err("invalid_path");
        }
        if raw_path.contains('\\') || raw_path.contains('\0') {
            return Err("invalid_path");
        }
        let lower = raw_path.to_ascii_lowercase();
        if lower.contains("%2f") || lower.contains("%5c") || lower.contains("%00") {
            return Err("invalid_path");
        }
        for segment in raw_path.split('/') {
            if segment.is_empty() {
                continue;
            }
            let decoded = Self::percent_decode_segment(segment)?;
            if decoded == "." || decoded == ".." {
                return Err("traversal_segment");
            }
        }
        Ok(Self::normalize_api_path(raw_path))
    }

    fn always_requires_token(method: &Method, normalized_path: &str) -> bool {
        matches!(
            *method,
            Method::POST | Method::PUT | Method::DELETE | Method::PATCH
        ) || (normalized_path.starts_with("/api/mcp/") && normalized_path != "/api/mcp/openapi")
            || normalized_path == "/api/mcp"
            || normalized_path.starts_with("/api/migration/")
            || normalized_path == "/api/migration"
    }

    fn normalize_api_path(path: &str) -> String {
        let mut out = String::with_capacity(path.len());
        let mut prev_slash = false;
        for ch in path.chars() {
            if ch == '/' {
                if !prev_slash {
                    out.push('/');
                    prev_slash = true;
                }
            } else {
                out.push(ch);
                prev_slash = false;
            }
        }
        if out.len() > 1 && out.ends_with('/') {
            out.pop();
        }
        out
    }

    fn is_local_admin_origin(&self, origin: &str) -> bool {
        self.clients.contains(&origin) || self.origins.iter().any(|o| o == origin)
    }

    fn is_local_admin_path(method: &Method, path: &str) -> bool {
        let norm = Self::normalize_api_path(path);
        if matches!(
            norm.as_str(),
            "/api/extension/open-folder"
                | "/api/extension/open-guide"
                | "/api/plugins/native-policy"
                | "/api/plugins/open-folder"
                | "/api/plugins/bundled/install"
                | "/api/plugins/install"
                | "/api/unity/send"
                | "/api/mcp"
                | "/api/migration"
        ) {
            return true;
        }
        if norm.starts_with("/api/plugins/install/") || norm.starts_with("/api/migration/") {
            return true;
        }
        if norm.starts_with("/api/mcp/") {
            if norm == "/api/mcp/openapi" && matches!(*method, Method::GET | Method::OPTIONS) {
                return false;
            }
            return true;
        }
        if let Some(rest) = norm.strip_prefix("/api/plugins/") {
            let segments: Vec<&str> = rest.split('/').collect();
            if matches!(
                segments.as_slice(),
                [
                    _,
                    "approve"
                        | "revoke"
                        | "toggle"
                        | "stop"
                        | "uninstall"
                        | "purge-storage"
                        | "open-folder"
                ]
            ) {
                return true;
            }
        }
        if let Some(rest) = norm.strip_prefix("/api/outfits/")
            && rest.ends_with("/send-unity")
            && rest.len() > "/send-unity".len()
        {
            return true;
        }
        false
    }

    fn is_security_config_key(key: &str) -> bool {
        matches!(
            key,
            "allowed_origins"
                | "allowed_extension_ids"
                | "allow_native_plugins"
                | "require_auth_token"
                | "allow_write_while_running"
                | "api_token"
                | "mcp_enabled"
                | "rest_api_enabled"
                | "mcp_token"
                | "mcp_allow_write"
                | "mcp_local_full_token_enabled"
                | "mcp_local_full_token"
                | "mcp_r18_allow_persistent"
                | "mcp_trusted_native_readonly_tools"
                | "konoasset_data_dir"
                | "plugin_data_dir"
                | "share_original"
                | "watch_dirs"
                | "unity_projects"
                | "port"
                | "host"
        )
    }

    fn allows(&self, origin: &str) -> bool {
        !matches!(origin, "" | "null")
            && (self.is_local_admin_origin(origin)
                || (!self.test_mode
                    && self
                        .extra
                        .read()
                        .is_ok_and(|list| list.iter().any(|o| o == origin))))
    }

    fn allows_with_headers(
        &self,
        origin: &str,
        method: &Method,
        path: &str,
        headers: &HeaderMap,
    ) -> bool {
        if Self::is_local_admin_path(method, path) {
            return !matches!(origin, "" | "null") && self.is_local_admin_origin(origin);
        }
        let preflight_or_health =
            method == Method::OPTIONS || (method == Method::GET && path == "/api/health");
        self.allows(origin)
            || (!self.test_mode
                && self.is_allowed_extension_origin(origin)
                && (preflight_or_health || self.has_valid_token(headers)))
    }

    fn authorize(&self, parts: &Parts, origin: &str) -> Result<(), (StatusCode, String)> {
        let headers = &parts.headers;
        if !valid_host(headers, self.port) {
            return Err((StatusCode::FORBIDDEN, "Invalid Host header".into()));
        }
        let normalized = Self::validate_and_normalize_path(parts.uri.path())
            .map_err(|_| (StatusCode::BAD_REQUEST, "Invalid request path".into()))?;
        let path = normalized.as_str();
        let method = &parts.method;
        // C-1: 無認証の /api/session トークン払い出しを廃止（Tauri 側は IPC 経由で取得する）。
        if path == "/api/session" {
            return Err((
                StatusCode::FORBIDDEN,
                "Session endpoint disabled; use Tauri IPC".into(),
            ));
        }
        if method == Method::GET && matches!(path, "/" | "/dashboard.html") {
            if !origin.is_empty() && !self.allows(origin) {
                return Err((StatusCode::FORBIDDEN, format!("Origin not allowed: {origin}")));
            }
            if let Some(site) = single(headers, "sec-fetch-site")
                && site.eq_ignore_ascii_case("cross-site")
            {
                return Err((StatusCode::FORBIDDEN, "Cross-site dashboard fetch denied".into()));
            }
            if let Some(dest) = single(headers, "sec-fetch-dest")
                && !dest.eq_ignore_ascii_case("document")
                && !dest.eq_ignore_ascii_case("iframe")
            {
                return Err((
                    StatusCode::FORBIDDEN,
                    "Dashboard requires document or iframe navigation".into(),
                ));
            }
        }
        // H-01: 管理・実行・トークン開示系エンドポイントは Tauri 本体 / ローカル管理オリジン専用とする。
        if Self::is_local_admin_path(method, path)
            && !origin.is_empty()
            && !self.is_local_admin_origin(origin)
        {
            return Err((
                StatusCode::FORBIDDEN,
                format!("Origin not allowed for local action: {origin}"),
            ));
        }
        if method == Method::OPTIONS || method == Method::POST || path.starts_with("/api/") {
            let ext_origin = !self.test_mode && self.is_allowed_extension_origin(origin);
            let exempt =
                method == Method::OPTIONS || (method == Method::GET && path == "/api/health");
            if !origin.is_empty() && !self.allows(origin) && !ext_origin {
                return Err((StatusCode::FORBIDDEN, format!("Origin not allowed: {origin}")));
            }
            let must_auth = Self::always_requires_token(method, path) || ext_origin;
            if !exempt
                && !mcp::external(path)
                && (must_auth || self.requires_token())
                && !self.has_valid_token(headers)
            {
                return Err((
                    StatusCode::UNAUTHORIZED,
                    "Invalid or missing X-KonoAsset-Token".into(),
                ));
            }
        }
        Ok(())
    }
}

pub(crate) fn single<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    let mut values = headers.get_all(name).iter();
    let first = values.next()?.to_str().ok()?.trim();
    values.next().is_none().then_some(first)
}

fn valid_host(headers: &HeaderMap, expected_port: u16) -> bool {
    if !headers.contains_key(header::HOST) {
        return false;
    }
    let Some(host) = single(headers, "host") else {
        return false;
    };
    let Ok(authority) = host.parse::<Authority>() else {
        return false;
    };
    if host.contains('@') {
        return false;
    }
    if !matches!(
        authority.host().to_ascii_lowercase().as_str(),
        "127.0.0.1" | "localhost" | "[::1]"
    ) {
        return false;
    }
    match authority.port_u16() {
        Some(port) => port == expected_port,
        None => expected_port == 80,
    }
}

fn cors(headers: &mut HeaderMap, allowed: Option<HeaderValue>) {
    if let Some(origin) = allowed {
        headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin);
        headers.insert(header::VARY, HeaderValue::from_static("Origin"));
    }
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_METHODS,
        HeaderValue::from_static("GET, POST, OPTIONS"),
    );
    headers.insert(header::ACCESS_CONTROL_ALLOW_HEADERS, HeaderValue::from_static(
        "Content-Type, Authorization, X-KonoAsset-Token, X-KonoAsset-Library-Id, X-Filename, Range"
    ));
    headers.insert(
        header::ACCESS_CONTROL_EXPOSE_HEADERS,
        HeaderValue::from_static("Accept-Ranges, Content-Range, Content-Length"),
    );
}

// 動画全体をメモリに展開せず、送信側が次のデータを要求したときだけ読み進める。
pub(crate) fn file_body(file: std::fs::File, len: u64) -> Body {
    use std::{
        pin::Pin,
        task::{Context, Poll},
    };
    use tokio::io::{AsyncRead, ReadBuf};
    struct Chunks {
        file: tokio::fs::File,
        remaining: u64,
        buffer: Box<[u8]>,
    }
    impl futures_core::Stream for Chunks {
        type Item = std::io::Result<axum::body::Bytes>;
        fn poll_next(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
            let s = self.get_mut();
            if s.remaining == 0 {
                return Poll::Ready(None);
            }
            let size = s.remaining.min(s.buffer.len() as u64) as usize;
            let mut buf = ReadBuf::new(&mut s.buffer[..size]);
            match std::task::ready!(Pin::new(&mut s.file).poll_read(cx, &mut buf)) {
                Ok(()) if !buf.filled().is_empty() => {
                    s.remaining -= buf.filled().len() as u64;
                    Poll::Ready(Some(Ok(axum::body::Bytes::copy_from_slice(buf.filled()))))
                }
                other => {
                    s.remaining = 0;
                    Poll::Ready(Some(Err(other
                        .err()
                        .unwrap_or_else(|| std::io::ErrorKind::UnexpectedEof.into()))))
                }
            }
        }
    }
    Body::from_stream(Chunks {
        file: tokio::fs::File::from_std(file),
        remaining: len,
        buffer: vec![0; len.min(64 * 1024) as usize].into_boxed_slice(),
    })
}

pub(crate) fn respond(status: StatusCode, value: Value) -> Response {
    (status, [(header::CONTENT_TYPE, JSON)], Json(value)).into_response()
}

pub(crate) fn error(status: StatusCode, message: impl ToString) -> Response {
    respond(status, json!({"error": message.to_string()}))
}

fn unknown_endpoint(path: &str) -> Response {
    error(StatusCode::NOT_FOUND, format!("Unknown endpoint: {path}"))
}

async fn drain_small_body(headers: &HeaderMap, body: Body) {
    if let Some(len) = single(headers, "content-length")
        .and_then(|v| v.parse::<usize>().ok())
        .filter(|&n| n > 0 && n <= 64 * 1024)
    {
        let _ = tokio::time::timeout(Duration::from_millis(50), to_bytes(body, len)).await;
    }
}

async fn serve(State(server): State<Arc<Server>>, request: Request) -> Response {
    let (parts, body) = request.into_parts();
    let cacheable = parts.uri.path().starts_with("/locales/")
        || parts.uri.path().starts_with("/icons/")
        || (parts.uri.path().starts_with("/api/assets/")
            && parts.uri.path().ends_with("/thumbnail"));
    let origin = if parts.headers.contains_key(header::ORIGIN) {
        single(&parts.headers, "origin").unwrap_or("null")
    } else {
        ""
    };
    let allowed = if server.policy.allows_with_headers(
        origin,
        &parts.method,
        parts.uri.path(),
        &parts.headers,
    ) {
        parts.headers.get(header::ORIGIN).cloned()
    } else {
        None
    };
    let mut response = match server.policy.authorize(&parts, origin) {
        Err((status, message)) => {
            drain_small_body(&parts.headers, body).await;
            if mcp::external(parts.uri.path()) {
                let detail = if status == StatusCode::UNAUTHORIZED {
                    "token_denied"
                } else {
                    "origin_denied"
                };
                server.audit.denied(&parts, status, detail);
            }
            error(status, message)
        }
        Ok(()) if parts.method == Method::OPTIONS => StatusCode::NO_CONTENT.into_response(),
        Ok(()) if parts.method == Method::GET && parts.uri.path() == "/api/health" => {
            respond(
                StatusCode::OK,
                json!({"ok":true,"service":"konoasset-bridge","version":VERSION}),
            )
        }
        Ok(()) => dispatch(server, parts, body).await,
    };
    let status = response.status();
    let headers = response.headers_mut();
    // トークンを含むダッシュボードとサンドボックス化したフレームは CORS の対象外。
    if !headers.contains_key(header::CONTENT_SECURITY_POLICY) {
        cors(headers, allowed);
    }
    if status != StatusCode::NO_CONTENT {
        headers.insert(
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        );
        if !status.is_success() || (!cacheable && !headers.contains_key(header::CACHE_CONTROL)) {
            headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
        }
    }
    response
}

fn is_external_http_path(path: &str) -> bool {
    matches!(
        path,
        "/api/booth/tags/fetch" | "/api/updates/check" | "/api/booth/crawl/fetch" | "/api/vtyle/register"
    ) || path.starts_with("/api/booth/")
        || path.starts_with("/api/updates")
}

async fn dispatch(server: Arc<Server>, parts: Parts, body: Body) -> Response {
    let path = parts.uri.path();
    // 本文受信・ローカル CRUD 実行・外部 HTTP 取得のセマフォを分離し、Head-of-Line Blocking を防ぐ。
    if mcp::external(path) && parts.method == Method::POST {
        // 本文の受信中に失効したトークンは実行直前にも再検査する。
        let app = server.app.clone();
        let bearer = single(&parts.headers, "authorization")
            .unwrap_or_default()
            .to_owned();
        let rpc = path == "/mcp";
        match tokio::task::spawn_blocking(move || {
            let ctx = app.lock().ok()?;
            Some(mcp::authorize(&ctx.config, rpc, &bearer))
        })
        .await
        {
            Ok(Some(Ok(_))) => (),
            Ok(Some(Err(denied))) => {
                drain_small_body(&parts.headers, body).await;
                return server.audit.reject(&parts, denied);
            }
            _ => {
                drain_small_body(&parts.headers, body).await;
                return error(StatusCode::SERVICE_UNAVAILABLE, "Service unavailable");
            }
        }
    }
    let scoped = parts.method == Method::POST && !global(path);
    let before = if scoped {
        let app = server.app.clone();
        tokio::task::spawn_blocking(move || app.lock().ok()?.library_id.clone())
            .await
            .ok()
            .flatten()
    } else {
        None
    };
    let payload = if parts.method == Method::POST {
        let Ok(_body_slot) = server.body_slots.clone().acquire_owned().await else {
            return error(StatusCode::SERVICE_UNAVAILABLE, "Server shutting down");
        };
        let limit = match path {
            "/api/migration/preview" | "/api/migration/import" => 16 * 1024 * 1024,
            "/api/extension/ping" | "/api/extension/open-folder" | "/api/extension/open-guide" => {
                16 * 1024
            }
            _ if path.starts_with("/api/plugins/") => plugins::body_limit(path, &parts.headers),
            _ => MAX_BODY,
        };
        let rejected = |status, detail, message: String| {
            if mcp::external(path) {
                server.audit.denied(&parts, status, detail);
            }
            error(status, message)
        };
        let length = single(&parts.headers, "content-length").and_then(|v| v.parse::<u64>().ok());
        if let Some(length) = length.filter(|&n| n > limit as u64) {
            drain_small_body(&parts.headers, body).await;
            return rejected(
                StatusCode::PAYLOAD_TOO_LARGE,
                "body_too_large",
                format!("Request body too large ({length} bytes > {limit} bytes)"),
            );
        }
        match tokio::time::timeout(Duration::from_secs(15), to_bytes(body, limit)).await {
            Err(_) => {
                return rejected(
                    StatusCode::REQUEST_TIMEOUT,
                    "timeout",
                    "Request timeout".into(),
                );
            }
            Ok(Err(_)) => {
                return rejected(
                    StatusCode::PAYLOAD_TOO_LARGE,
                    "body_too_large",
                    "Request body too large".into(),
                );
            }
            Ok(Ok(bytes)) => Some(bytes),
        }
    } else if parts.method == Method::GET {
        None
    } else {
        return error(StatusCode::METHOD_NOT_ALLOWED, "Method not allowed");
    };
    let pool = if is_external_http_path(path) {
        server.external_workers.clone()
    } else {
        server.workers.clone()
    };
    let Ok(worker) = pool.acquire_owned().await else {
        return error(StatusCode::SERVICE_UNAVAILABLE, "Server shutting down");
    };
    match tokio::task::spawn_blocking(move || {
        let _worker = worker;
        handle(&server, parts, payload.as_deref(), before.as_deref())
    })
    .await
    {
        Ok(Ok(response)) => response,
        Ok(Err(e)) => error(StatusCode::INTERNAL_SERVER_ERROR, e),
        Err(_) => error(StatusCode::INTERNAL_SERVER_ERROR, "Request failed"),
    }
}

fn connection_view(query: Option<&str>) -> bool {
    form_urlencoded::parse(query.unwrap_or_default().as_bytes())
        .filter(|(k, v)| k == "view" && !v.is_empty())
        .map(|(_, v)| v)
        .eq(["connection"])
}

fn global(path: &str) -> bool {
    matches!(
        path,
        "/api/config"
            | "/api/shared-bodies"
            | "/api/categorize/rules"
            | "/api/unity/projects"
            | "/api/booth/tags/fetch"
            | "/api/extension/ping"
            | "/api/extension/open-folder"
            | "/api/extension/open-guide"
    ) || mcp::external(path)
        || path.starts_with("/api/mcp/")
        || path.starts_with("/api/plugins/")
        || path.starts_with("/api/shortcuts/")
        || path.starts_with("/api/migration/")
}

fn api_error(err: anyhow::Error, post: bool) -> Response {
    let status = if !post {
        StatusCode::INTERNAL_SERVER_ERROR
    } else if err.is::<crate::protection::Running>() {
        StatusCode::CONFLICT
    } else if let Some(io) = err.downcast_ref::<std::io::Error>() {
        if io.kind() == std::io::ErrorKind::NotFound {
            StatusCode::NOT_FOUND
        } else {
            StatusCode::INTERNAL_SERVER_ERROR
        }
    } else if err.is::<rusqlite::Error>() || err.is::<tempfile::PersistError>() {
        StatusCode::INTERNAL_SERVER_ERROR
    } else {
        StatusCode::BAD_REQUEST
    };
    error(status, err)
}

fn handle(
    server: &Server,
    parts: Parts,
    payload: Option<&[u8]>,
    before: Option<&str>,
) -> anyhow::Result<Response> {
    let normalized_path = match Policy::validate_and_normalize_path(parts.uri.path()) {
        Ok(p) => p,
        Err(_) => return Ok(error(StatusCode::BAD_REQUEST, "Invalid request path")),
    };
    let path = normalized_path.as_str();
    if mcp::external(path) {
        return Ok(server.audit.execute(&server.app, &server.native, &parts, payload));
    }
    let plugin = path == "/api/plugins" || path.starts_with("/api/plugins/");
    let mut patch = match payload {
        _ if plugin => None,
        None => None,
        Some([]) => Some(json!({})),
        Some(bytes) => match serde_json::from_slice::<Value>(bytes) {
            Ok(v) if v.is_object() => Some(v),
            Ok(_) => return Ok(error(StatusCode::BAD_REQUEST, "Expected a JSON object")),
            Err(e) => return Ok(error(StatusCode::BAD_REQUEST, e)),
        },
    };
    // 保存先を参照しない静的ファイルの読み込みでは台帳や SQLite を開き直さない。
    if payload.is_none() && !path.starts_with("/api/") && !parts.headers.contains_key(LIBRARY) {
        let token = server.policy.current_token();
        return assets::get(
            &server.extension,
            path,
            &token,
            &server.policy.frame_policy,
        );
    }
    let mut ctx = server
        .app
        .lock()
        .map_err(|_| anyhow::anyhow!("設定を取得できません"))?;
    if let Err(e) = ctx.snapshot() {
        let offline = ctx.managed
            && ctx.library_id.is_none()
            && payload.is_none()
            && path == "/api/config";
        if path.starts_with("/api/") && !offline && !path.starts_with("/api/extension/") {
            return Ok(respond(
                StatusCode::CONFLICT,
                json!({"code":"target_mismatch", "error":e.to_string()}),
            ));
        }
    }
    let shown = single(&parts.headers, LIBRARY);
    let requested = patch
        .as_mut()
        .and_then(Value::as_object_mut)
        .and_then(|m| m.remove("libraryId"));
    let scoped = payload.is_some() && !global(path);
    let identified = shown.is_some_and(|s| !s.is_empty())
        || requested
            .as_ref()
            .and_then(Value::as_str)
            .is_some_and(|s| !s.is_empty());
    if (scoped && (!identified || before != ctx.library_id.as_deref()))
        || (parts.headers.contains_key(LIBRARY)
            && (shown.is_none() || shown != ctx.library_id.as_deref()))
        || requested.is_some_and(|id| {
            !id.is_null() && (id.as_str().is_none() || id.as_str() != ctx.library_id.as_deref())
        })
    {
        return Ok(respond(
            StatusCode::CONFLICT,
            json!({
                "code":"library_changed", "error":"ライブラリが変更されました。画面を再読み込みしてください"
            }),
        ));
    }
    if scoped && ctx.check_identity().is_err() {
        return Ok(respond(
            StatusCode::CONFLICT,
            json!({
                "code":"target_mismatch","error":"Plus本体で保存先と共有承認を確認し、画面を再読み込みしてください"
            }),
        ));
    }
    if plugin {
        return plugins::handle(&mut ctx, &server.native, &server.bundled, &parts, payload);
    }
    if path.starts_with("/api/mcp/") {
        let response = server.audit.manage(
            &mut ctx,
            &server.native,
            server.port,
            &parts,
            patch.as_ref(),
        );
        if matches!(path, "/api/mcp/config" | "/api/mcp/kill-switch")
            && response.status().is_success()
        {
            server.policy.sync_from_config(&ctx.config);
        }
        return Ok(response);
    }
    if let Some(body) = &patch
        && let Err(err) = crate::config::check_project_path(&ctx.config, body)
    {
        return Ok(api_error(err, true));
    }
    if path == "/api/booth/tags/fetch"
        && let Some(body) = &patch
    {
        // 認証と libraryId の検査後、この読み取り専用の外部取得では DB ロックを保持しない。
        drop(ctx);
        return Ok(match crate::booth::tags(body) {
            Ok(value) => respond(StatusCode::OK, value),
            Err(e) => api_error(e, true),
        });
    }
    if path == "/api/updates/check"
        && let Some(body) = &patch
    {
        // C-2: 外部 HTTP 通信と待機中は Mutex<Context> を解放する。
        drop(ctx);
        return Ok(match crate::booth::check_unlocked(&server.app, body) {
            Ok(value) => respond(StatusCode::OK, value),
            Err(e) => api_error(e, true),
        });
    }
    if path == "/api/booth/crawl/fetch"
        && let Some(body) = &patch
    {
        // C-2: 外部 HTTP 通信と待機中は Mutex<Context> を解放する。
        drop(ctx);
        return Ok(match crate::booth::fetch_unlocked(&server.app, body) {
            Ok(value) => respond(StatusCode::OK, value),
            Err(e) => api_error(e, true),
        });
    }
    if path == "/api/booth/crawl/register"
        && let Some(body) = &patch
    {
        // M-01: 外部 HTTP 通信中は Mutex<Context> を解放する。
        drop(ctx);
        return Ok(match crate::booth::booth_unlocked(&server.app, body) {
            Ok(value) => respond(StatusCode::OK, value),
            Err(e) => api_error(e, true),
        });
    }
    if path == "/api/booth/auto-capture"
        && let Some(body) = &patch
    {
        // M-01: 外部 HTTP 通信中は Mutex<Context> を解放する。
        drop(ctx);
        return Ok(match crate::booth::capture_unlocked(&server.app, body) {
            Ok(value) => respond(StatusCode::OK, value),
            Err(e) => api_error(e, true),
        });
    }
    if path == "/api/booth/flush-purchased"
        && let Some(body) = &patch
    {
        // M-01: 外部 HTTP 通信中は Mutex<Context> を解放する。
        drop(ctx);
        return Ok(match crate::booth::flush_unlocked(&server.app, body) {
            Ok(value) => respond(StatusCode::OK, value),
            Err(e) => api_error(e, true),
        });
    }
    if path == "/api/booth/backfill-thumbnails"
        && let Some(body) = &patch
    {
        // M-01: 外部 HTTP 通信と待機中は Mutex<Context> を解放する。
        drop(ctx);
        return Ok(match crate::booth::backfill_thumbnails_unlocked(&server.app, body) {
            Ok(value) => respond(StatusCode::OK, value),
            Err(e) => api_error(e, true),
        });
    }
    if path == "/api/vtyle/register"
        && let Some(body) = &patch
    {
        // M-01: 外部 HTTP 通信中は Mutex<Context> を解放する。
        drop(ctx);
        return Ok(match crate::booth::vtyle_unlocked(&server.app, body) {
            Ok(value) => respond(StatusCode::OK, value),
            Err(e) => api_error(e, true),
        });
    }
    if payload.is_none() && path.starts_with("/api/assets/") && path.ends_with("/thumbnail") {
        let asset_id = path
            .strip_prefix("/api/assets/")
            .and_then(|s| s.strip_suffix("/thumbnail"))
            .map(|s| s.trim_matches('/'))
            .unwrap_or_default();
        let resolved = assets::resolve_thumbnail(&ctx.library_root, asset_id)?;
        drop(ctx);
        return match resolved {
            Some((target, mime)) => assets::serve_thumbnail(&target, mime),
            None => Ok(error(StatusCode::NOT_FOUND, "Thumbnail not found")),
        };
    }
    let value = match path {
        "/api/config" => {
            if let Some(patch) = patch {
                let origin = if parts.headers.contains_key(header::ORIGIN) {
                    single(&parts.headers, "origin").unwrap_or("null")
                } else {
                    ""
                };
                if !origin.is_empty()
                    && !server.policy.is_local_admin_origin(origin)
                    && patch
                        .as_object()
                        .is_some_and(|obj| obj.keys().any(|k| Policy::is_security_config_key(k)))
                {
                    return Ok(error(
                        StatusCode::FORBIDDEN,
                        format!("Origin not allowed to modify security configuration: {origin}"),
                    ));
                }
                let previous = crate::config::plugin(&ctx.config);
                match ctx.update_config(patch) {
                    Ok(config) => {
                        if crate::config::plugin(&ctx.config) != previous {
                            server.native.stop_all();
                        }
                        config
                    }
                    Err(e) => return Ok(api_error(e, true)),
                }
            } else if connection_view(parts.uri.query()) {
                ctx.connection_config()
            } else {
                ctx.public_config()?
            }
        }
        "/api/stats" if patch.is_none() => ctx.stats()?,
        _ if path.starts_with("/api/") => {
            let query = parts.uri.query().unwrap_or_default();
            let body = patch.as_ref();
            let result = if path.starts_with("/api/migration/") {
                let res = crate::migration::route(&mut ctx, path, body);
                if path == "/api/migration/import" && matches!(res, Ok(Some((200, _)))) {
                    server.native.stop_all();
                    ctx.settings_changed.send_replace(());
                    ctx.configure_desktop();
                    server.policy.sync_from_config(&ctx.config);
                }
                res
            } else if path.starts_with("/api/booth/")
                || path.starts_with("/api/updates")
                || path == "/api/vtyle/register"
            {
                crate::booth::route(&ctx, path, query, body)
            } else if path.starts_with("/api/downloads/") || path.starts_with("/api/watcher/") {
                crate::downloads::route(&mut ctx, path, query, body)
            } else if path.starts_with("/api/unity/")
                || path.starts_with("/api/shortcuts/")
                || path.starts_with("/api/extension/")
                || (path.starts_with("/api/outfits/") && path.ends_with("/send-unity"))
            {
                crate::desktop::route(&mut ctx, path, query, body, &server.extension, server.port)
            } else if path.starts_with("/api/boxes")
                || (path.starts_with("/api/assets/")
                    && (path.ends_with("/boxes") || path.ends_with("/sensitive")))
            {
                crate::boxes::route(&ctx, path, query, body)
            } else if path.starts_with("/api/assets")
                || path.starts_with("/api/licenses")
                || path.starts_with("/api/categorize/")
                || path == "/api/shared-bodies"
            {
                crate::assets::route(&ctx, path, query, body)
            } else {
                crate::storage::route(&ctx, path, query, body)
            };
            return Ok(match result {
                Ok(Some((status, value))) => respond(StatusCode::from_u16(status)?, value),
                Ok(None) => unknown_endpoint(path),
                Err(e) => api_error(e, body.is_some()),
            });
        }
        _ => {
            drop(ctx);
            let token = server.policy.current_token();
            return assets::get(
                &server.extension,
                path,
                &token,
                &server.policy.frame_policy,
            );
        }
    };
    Ok(respond(StatusCode::OK, value))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parts(host: &str, path: &str) -> Parts {
        Request::builder()
            .uri(path)
            .header(header::HOST, host)
            .body(Body::empty())
            .unwrap()
            .into_parts()
            .0
    }

    fn post_parts(host: &str, path: &str) -> Parts {
        Request::builder()
            .method(Method::POST)
            .uri(path)
            .header(header::HOST, host)
            .body(Body::empty())
            .unwrap()
            .into_parts()
            .0
    }

    #[test]
    fn host_is_loopback_and_api_token_is_default_enabled() {
        let default_policy = Policy::new(&json!({"api_token":"secret"}), 18321, false);
        let disabled_policy = Policy::new(
            &json!({"api_token":"secret","require_auth_token":false}),
            18321,
            false,
        );
        let enabled_policy = Policy::new(
            &json!({"api_token":"secret","require_auth_token":true}),
            18321,
            false,
        );
        for host in ["LOCALHOST:18321", "127.0.0.1:18321", "[::1]:18321"] {
            let req = parts(host, "/api/stats");
            assert!(default_policy.authorize(&req, "").is_err());
            assert!(default_policy.authorize(&req, "null").is_err());
            assert!(disabled_policy.authorize(&req, "").is_ok());
            assert!(disabled_policy.authorize(&req, "null").is_err());

            let mut strict = parts(host, "/api/stats");
            assert!(enabled_policy.authorize(&strict, "").is_err());
            strict.headers.insert(TOKEN, HeaderValue::from_static("secre"));
            assert!(enabled_policy.authorize(&strict, "").is_err());
            strict.headers.insert(TOKEN, HeaderValue::from_static("secret"));
            assert!(default_policy.authorize(&strict, "").is_ok());
            assert!(enabled_policy.authorize(&strict, "").is_ok());
            assert!(enabled_policy.authorize(&strict, "null").is_err());
        }
        for host in ["localhost.example", "localhost@evil.test", "[::2]"] {
            assert!(default_policy.authorize(&parts(host, "/api/health"), "").is_err());
            assert!(enabled_policy.authorize(&parts(host, "/api/health"), "").is_err());
        }
    }

    #[test]
    fn sensitive_endpoints_always_require_token_and_extension_origins_require_allowlist_and_token() {
        let disabled_policy = Policy::new(
            &json!({
                "api_token": "secret",
                "require_auth_token": false,
                "allowed_extension_ids": ["abcdef"]
            }),
            18321,
            false,
        );
        for req in [
            post_parts("127.0.0.1:18321", "/api/config"),
            parts("127.0.0.1:18321", "/api/mcp/config"),
            post_parts("127.0.0.1:18321", "/api/mcp/config"),
            post_parts("127.0.0.1:18321", "/api/plugins/install/folder"),
            parts("127.0.0.1:18321", "/api/migration/export"),
            post_parts("127.0.0.1:18321", "/api/migration/import"),
        ] {
            assert!(disabled_policy.authorize(&req, "").is_err());
            let mut authed = req;
            authed.headers.insert(TOKEN, HeaderValue::from_static("secret"));
            assert!(disabled_policy.authorize(&authed, "").is_ok());
        }
        // /api/mcp/openapi は除外対象
        assert!(disabled_policy.authorize(&parts("127.0.0.1:18321", "/api/mcp/openapi"), "").is_ok());

        // 許可リスト外の拡張機能オリジンは /api/health やトークン付きでも拒否 (H-5)
        for unapproved in ["chrome-extension://unknown", "moz-extension://evil"] {
            let health = parts("127.0.0.1:18321", "/api/health");
            assert!(disabled_policy.authorize(&health, unapproved).is_err());
            let mut authed = parts("127.0.0.1:18321", "/api/stats");
            authed.headers.insert(TOKEN, HeaderValue::from_static("secret"));
            assert!(disabled_policy.authorize(&authed, unapproved).is_err());
            assert!(!disabled_policy.allows_with_headers(
                unapproved,
                &authed.method,
                authed.uri.path(),
                &authed.headers
            ));
        }

        // 許可リストに登録された拡張機能オリジンはトークン必須で許可
        for origin in ["chrome-extension://abcdef", "moz-extension://abcdef"] {
            assert!(!disabled_policy.allows(origin));
            let req = parts("127.0.0.1:18321", "/api/stats");
            assert!(disabled_policy.authorize(&req, origin).is_err());
            assert!(!disabled_policy.allows_with_headers(
                origin,
                &req.method,
                req.uri.path(),
                &req.headers
            ));
            let health = parts("127.0.0.1:18321", "/api/health");
            assert!(disabled_policy.authorize(&health, origin).is_ok());
            let mut authed = parts("127.0.0.1:18321", "/api/stats");
            authed.headers.insert(TOKEN, HeaderValue::from_static("secret"));
            assert!(disabled_policy.authorize(&authed, origin).is_ok());
            assert!(disabled_policy.allows_with_headers(
                origin,
                &authed.method,
                authed.uri.path(),
                &authed.headers
            ));
        }
        // 不正オリジンはトークンがあっても拒否
        let mut evil = parts("127.0.0.1:18321", "/api/stats");
        evil.headers.insert(TOKEN, HeaderValue::from_static("secret"));
        assert!(disabled_policy.authorize(&evil, "https://evil.example").is_err());
    }

    #[test]
    fn all_mutating_endpoints_require_token_even_when_require_auth_token_is_false() {
        let disabled_policy = Policy::new(
            &json!({"api_token":"secret","require_auth_token":false}),
            18321,
            false,
        );
        for path in [
            "/api/unity/send",
            "/api/downloads/import",
            "/api/assets/bulk-update",
            "/api/extension/open-folder",
        ] {
            let req = post_parts("127.0.0.1:18321", path);
            assert!(
                disabled_policy.authorize(&req, "").is_err(),
                "expected {path} to require token"
            );
            let mut authed = req;
            authed.headers.insert(TOKEN, HeaderValue::from_static("secret"));
            assert!(
                disabled_policy.authorize(&authed, "").is_ok(),
                "expected {path} with valid token to succeed"
            );
        }
    }

    #[test]
    fn kill_switch_policy_sync_clears_allowed_origins_rotates_api_token_and_syncs_require_token() {
        let loopback_origin = concat!("http", "://localhost:3000");
        let policy = Policy::new(
            &json!({
                "api_token": "old-secret",
                "allowed_origins": [loopback_origin],
                "require_auth_token": false
            }),
            18321,
            false,
        );
        assert!(policy.allows(loopback_origin));
        assert!(policy.authorize(&parts("127.0.0.1:18321", "/api/stats"), "").is_ok());
        assert!(policy.authorize(&parts("127.0.0.1:18321", "/api/assets"), "").is_ok());

        // Simulate post-kill-switch / config sync enabling require_auth_token
        policy.sync_from_config(&json!({
            "api_token": "new-rotated-secret",
            "allowed_origins": [],
            "require_auth_token": true
        }));
        assert!(!policy.allows(loopback_origin));
        assert!(policy.requires_token());
        assert_eq!(
            policy
                .authorize(&parts("127.0.0.1:18321", "/api/stats"), "")
                .unwrap_err()
                .0,
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            policy
                .authorize(&parts("127.0.0.1:18321", "/api/assets"), "")
                .unwrap_err()
                .0,
            StatusCode::UNAUTHORIZED
        );

        let mut req_old = parts("127.0.0.1:18321", "/api/stats");
        req_old
            .headers
            .insert(TOKEN, HeaderValue::from_static("old-secret"));
        assert_eq!(
            policy.authorize(&req_old, "").unwrap_err().0,
            StatusCode::UNAUTHORIZED
        );

        let mut req_new = parts("127.0.0.1:18321", "/api/stats");
        req_new
            .headers
            .insert(TOKEN, HeaderValue::from_static("new-rotated-secret"));
        assert!(policy.authorize(&req_new, "").is_ok());
    }

    #[test]
    fn policy_rejects_non_loopback_wildcards_and_malformed_allowed_origins() {
        let bad_origins = [
            concat!("https", "://evil.test"),
            concat!("http", "://192.168.1.10:3000"),
            "*",
            concat!("https", "://*.localhost"),
            concat!("http", "://user@localhost:3000"),
            concat!("http", "://localhost:3000/path"),
            concat!("http", "://localhost:3000/"),
            concat!("https", "://localhost:8443?a=1"),
            concat!("https", "://localhost:8443#frag"),
            "javascript:alert(1)",
            concat!("tauri", "://evil.test"),
            concat!("chrome-extension", "://abc:1234"),
            concat!("chrome-extension", "://.."),
        ];
        let mut all_origins: Vec<&str> = bad_origins.to_vec();
        let ok_localhost = concat!("http", "://localhost:3000");
        let ok_v4 = concat!("http", "://127.0.0.1:8080");
        let ok_v6 = concat!("https", "://[::1]:8443");
        let ok_ext = concat!("chrome-extension", "://abcdefghijklmnop");
        all_origins.extend([ok_localhost, ok_v4, ok_v6, ok_ext]);
        let policy = Policy::new(
            &json!({
                "api_token": "secret",
                "allowed_origins": all_origins,
                "allowed_extension_ids": ["..", "bad:1234", "validext123"]
            }),
            18321,
            false,
        );
        for bad in bad_origins {
            assert!(!policy.allows(bad), "Policy::new must reject {bad}");
            assert!(
                !policy.is_allowed_extension_origin(bad),
                "Policy::new extension allowlist must reject {bad}"
            );
        }
        assert!(policy.allows(ok_localhost));
        assert!(policy.allows(ok_v4));
        assert!(policy.allows(ok_v6));
        assert!(policy.is_allowed_extension_origin(ok_ext));
        assert!(policy.is_allowed_extension_origin(concat!("chrome-extension", "://validext123")));
        assert!(!policy.is_allowed_extension_origin(concat!("chrome-extension", "://..")));
        assert!(!policy.is_allowed_extension_origin(concat!("chrome-extension", "://bad:1234")));
    }

    #[test]
    fn kill_switch_endpoint_forces_require_auth_token_and_rejects_unauthenticated_reads() {
        let dir = tempfile::tempdir().unwrap();
        let lib = dir.path().join("konoasset_data");
        let plugin = dir.path().join("plugin_data");
        std::fs::create_dir_all(lib.join("metadata")).unwrap();
        std::fs::create_dir_all(&plugin).unwrap();
        let cfg_path = dir.path().join("config.json");
        std::fs::write(
            &cfg_path,
            serde_json::to_vec_pretty(&json!({
                "konoasset_data_dir": lib,
                "plugin_data_dir": plugin,
                "port": 18321,
                "watch_dirs": [],
                "unity_projects": [],
                "api_token": "initial-token",
                "require_auth_token": false,
                "mcp_enabled": true,
                "rest_api_enabled": true,
                "allowed_origins": [concat!("http", "://localhost:3000")]
            }))
            .unwrap(),
        )
        .unwrap();
        let mut ctx = crate::Context::open(cfg_path).unwrap();
        let policy = Policy::new(&ctx.config, 18321, false);
        assert!(!policy.requires_token());
        assert!(policy.authorize(&parts("127.0.0.1:18321", "/api/stats"), "").is_ok());
        assert!(policy.authorize(&parts("127.0.0.1:18321", "/api/assets"), "").is_ok());

        let audit = mcp::Audit::default();
        let native = plugins::native::Manager::new(18321);
        let ks_parts = post_parts("127.0.0.1:18321", "/api/mcp/kill-switch");
        let resp = audit.manage(&mut ctx, &native, 18321, &ks_parts, Some(&json!({})));
        assert!(resp.status().is_success());
        policy.sync_from_config(&ctx.config);

        assert_eq!(ctx.config["require_auth_token"], true);
        assert!(policy.requires_token());
        for path in ["/api/stats", "/api/assets"] {
            let err = policy.authorize(&parts("127.0.0.1:18321", path), "").unwrap_err();
            assert_eq!(err.0, StatusCode::UNAUTHORIZED, "expected 401 for {path}");
        }
    }

    #[test]
    fn session_endpoint_is_disabled_for_all_origins() {
        let policy = Policy::new(&json!({"api_token":"secret"}), 18321, false);
        for origin in [
            "",
            concat!("http", "://tauri.localhost"),
            concat!("tauri", "://localhost"),
            concat!("http", "://localhost:1420"),
        ] {
            let mut req = parts("127.0.0.1:18321", "/api/session");
            req.headers
                .insert("sec-fetch-dest", HeaderValue::from_static("empty"));
            assert!(policy.authorize(&req, origin).is_err());
        }
    }

    #[test]
    fn frame_policy_only_trusts_app_origins() {
        let extra_origin = concat!("http", "://localhost:3000");
        let cfg = json!({"allowed_origins":[extra_origin]});
        let req = parts("localhost", "/api/session");
        let dev_origin = concat!("http", "://localhost:1420");
        for dev in [true, false] {
            let policy = Policy::new(&cfg, 5000, dev);
            assert_eq!(policy.frame_policy.contains(dev_origin), dev);
            assert!(policy.authorize(&req, dev_origin).is_err());
            assert!(policy.authorize(&req, concat!("tauri", "://localhost")).is_err());
            for origin in [concat!("http", "://localhost:5000"), extra_origin] {
                assert!(policy.allows(origin));
                assert!(policy.authorize(&req, origin).is_err());
                assert!(!policy.frame_policy.contains(origin));
            }
            let ext_origin = concat!("chrome-extension", "://test");
            assert!(!policy.allows(ext_origin));
            assert!(policy.authorize(&req, ext_origin).is_err());
            assert!(!policy.frame_policy.contains(ext_origin));
        }
        let test = Policy::new(&json!({"port":18322}), 5000, true);
        assert_eq!(test.frame_policy, "frame-ancestors 'self'");
        assert!(test.allows("http://localhost:5000"));
        for origin in [
            "http://localhost:18322",
            "tauri://localhost",
            dev_origin,
            "moz-extension://test",
        ] {
            assert!(!test.allows(origin));
            assert!(test.authorize(&req, origin).is_err());
        }
    }

    #[test]
    fn connection_view_requires_a_single_nonempty_parameter() {
        assert!(connection_view(Some("view=&view=%63onnection")));
        assert!(!connection_view(Some("view=connection&view=full")));
        assert!(!connection_view(None));
    }

    #[test]
    fn dashboard_html_and_missing_host_are_protected() {
        let policy = Policy::new(
            &json!({"api_token":"secret","require_auth_token":true}),
            18321,
            false,
        );
        // Host ヘッダ欠落は拒否される
        let no_host = Request::builder()
            .uri("/api/health")
            .body(())
            .unwrap()
            .into_parts()
            .0;
        assert!(policy.authorize(&no_host, "").is_err());

        // GET / と GET /dashboard.html は fetch/XHR (Sec-Fetch-Dest: empty)・cross-site・拡張オリジンを拒否
        for path in ["/", "/dashboard.html"] {
            let mut fetch_req = parts("127.0.0.1:18321", path);
            fetch_req
                .headers
                .insert("sec-fetch-dest", HeaderValue::from_static("empty"));
            assert!(policy.authorize(&fetch_req, "").is_err());

            let mut cross_req = parts("127.0.0.1:18321", path);
            cross_req
                .headers
                .insert("sec-fetch-site", HeaderValue::from_static("cross-site"));
            assert!(policy.authorize(&cross_req, "").is_err());

            let ext_req = parts("127.0.0.1:18321", path);
            assert!(policy.authorize(&ext_req, "chrome-extension://abcdef").is_err());

            // 通常のブラウザナビゲーションや Tauri iframe は許可
            let mut doc_req = parts("127.0.0.1:18321", path);
            doc_req
                .headers
                .insert("sec-fetch-dest", HeaderValue::from_static("document"));
            doc_req
                .headers
                .insert("sec-fetch-site", HeaderValue::from_static("same-origin"));
            assert!(policy.authorize(&doc_req, "").is_ok());

            let mut iframe_req = parts("127.0.0.1:18321", path);
            iframe_req
                .headers
                .insert("sec-fetch-dest", HeaderValue::from_static("iframe"));
            assert!(policy.authorize(&iframe_req, "").is_ok());
        }
    }

    #[test]
    fn sync_from_config_clears_api_token_when_empty() {
        let policy = Policy::new(
            &json!({"api_token":"initial-secret","require_auth_token":true}),
            18321,
            false,
        );
        let mut req_initial = parts("127.0.0.1:18321", "/api/stats");
        req_initial
            .headers
            .insert(TOKEN, HeaderValue::from_static("initial-secret"));
        assert!(policy.authorize(&req_initial, "").is_ok());

        policy.sync_from_config(&json!({"api_token":"","require_auth_token":true}));
        assert_eq!(policy.current_token(), "");
        assert!(policy.authorize(&req_initial, "").is_err());
    }

    #[test]
    fn h01_privileged_endpoints_reject_extensions_and_allowed_origins_with_403() {
        let extra_origin = concat!("http", "://localhost:3000");
        let ext_chrome = concat!("chrome-extension", "://abcdef");
        let ext_moz = concat!("moz-extension", "://abcdef");
        let policy = Policy::new(
            &json!({
                "api_token": "secret",
                "require_auth_token": true,
                "allowed_origins": [extra_origin],
                "allowed_extension_ids": ["abcdef"]
            }),
            18321,
            false,
        );

        let privileged: &[(Method, &str)] = &[
            (Method::POST, "/api/plugins/native-policy"),
            (Method::POST, "/api/plugins//native-policy/"),
            (Method::POST, "/api/plugins/install/files"),
            (Method::POST, "/api/plugins/install/folder"),
            (Method::POST, "/api/plugins/install/zip"),
            (Method::POST, "/api/plugins/bundled/install"),
            (Method::POST, "/api/plugins/demo-plugin/approve"),
            (Method::POST, "/api/plugins/demo-plugin/revoke"),
            (Method::POST, "/api/plugins/demo-plugin/toggle"),
            (Method::POST, "/api/plugins/demo-plugin/stop"),
            (Method::POST, "/api/plugins/demo-plugin/uninstall"),
            (Method::POST, "/api/plugins/demo-plugin/purge-storage"),
            (Method::POST, "/api/plugins/open-folder"),
            (Method::POST, "/api/plugins/demo-plugin/open-folder"),
            (Method::GET, "/api/mcp/status"),
            (Method::POST, "/api/mcp/config"),
            (Method::POST, "/api/mcp/token/reveal"),
            (Method::POST, "/api/mcp//token/reveal/"),
            (Method::POST, "/api/mcp/local-token/reveal"),
            (Method::POST, "/api/mcp/kill-switch"),
            (Method::GET, "/api/migration/export"),
            (Method::POST, "/api/migration/preview"),
            (Method::POST, "/api/migration/import"),
            (Method::POST, "/api/unity/send"),
            (Method::POST, "/api/outfits/outfit-1/send-unity"),
            (Method::POST, "/api/extension/open-folder"),
            (Method::POST, "/api/extension/open-guide"),
            (Method::OPTIONS, "/api/mcp/token/reveal"),
            (Method::OPTIONS, "/api/plugins/native-policy"),
        ];

        for (method, path) in privileged {
            for denied_origin in [extra_origin, ext_chrome, ext_moz] {
                let mut req = Request::builder()
                    .method(method.clone())
                    .uri(*path)
                    .header(header::HOST, "127.0.0.1:18321")
                    .header(TOKEN, "secret")
                    .body(Body::empty())
                    .unwrap()
                    .into_parts()
                    .0;
                let err = policy.authorize(&req, denied_origin).unwrap_err();
                assert_eq!(
                    err.0,
                    StatusCode::FORBIDDEN,
                    "expected 403 for {method} {path} from {denied_origin}"
                );
                assert!(
                    !policy.allows_with_headers(denied_origin, method, path, &req.headers),
                    "CORS must not allow {denied_origin} on {method} {path}"
                );
                req.headers.remove(TOKEN);
                assert_eq!(
                    policy.authorize(&req, denied_origin).unwrap_err().0,
                    StatusCode::FORBIDDEN,
                    "expected 403 without token for {method} {path} from {denied_origin}"
                );
            }

            for admin_origin in [
                "",
                concat!("tauri", "://localhost"),
                concat!("http", "://tauri.localhost"),
                concat!("https", "://tauri.localhost"),
                concat!("http", "://127.0.0.1:18321"),
                concat!("http", "://localhost:18321"),
            ] {
                let req = Request::builder()
                    .method(method.clone())
                    .uri(*path)
                    .header(header::HOST, "127.0.0.1:18321")
                    .header(TOKEN, "secret")
                    .body(Body::empty())
                    .unwrap()
                    .into_parts()
                    .0;
                assert!(
                    policy.authorize(&req, admin_origin).is_ok(),
                    "expected admin origin '{admin_origin}' to be allowed on {method} {path}"
                );
            }
        }

        // /api/mcp/openapi (GET) は除外対象、ブラウザ拡張の通常連携 API も引き続き許可される
        for (method, path) in [
            (Method::GET, "/api/mcp/openapi"),
            (Method::GET, "/api/health"),
            (Method::GET, "/api/stats"),
            (Method::GET, "/api/config"),
            (Method::POST, "/api/config"),
            (Method::POST, "/api/extension/ping"),
            (Method::POST, "/api/downloads/auto-link"),
            (Method::POST, "/api/booth/auto-capture"),
            (Method::POST, "/api/vtyle/register"),
        ] {
            let req = Request::builder()
                .method(method.clone())
                .uri(path)
                .header(header::HOST, "127.0.0.1:18321")
                .header(TOKEN, "secret")
                .body(Body::empty())
                .unwrap()
                .into_parts()
                .0;
            assert!(
                policy.authorize(&req, ext_chrome).is_ok(),
                "expected extension to remain allowed on {method} {path}"
            );
        }
    }

    #[test]
    fn h01_config_post_rejects_security_keys_from_extension_and_allowed_origins() {
        let dir = tempfile::tempdir().unwrap();
        let lib = dir.path().join("konoasset_data");
        let plugin = dir.path().join("plugin_data");
        let ext = dir.path().join("extension");
        std::fs::create_dir_all(lib.join("metadata")).unwrap();
        std::fs::create_dir_all(&plugin).unwrap();
        std::fs::create_dir_all(&ext).unwrap();
        let cfg_path = dir.path().join("config.json");
        let extra_origin = concat!("http", "://localhost:3000");
        std::fs::write(
            &cfg_path,
            serde_json::to_vec_pretty(&json!({
                "konoasset_data_dir": lib,
                "plugin_data_dir": plugin,
                "port": 18321,
                "watch_dirs": [],
                "unity_projects": [],
                "api_token": "secret",
                "require_auth_token": true,
                "allowed_origins": [extra_origin],
                "allowed_extension_ids": ["abcdef"]
            }))
            .unwrap(),
        )
        .unwrap();
        let ctx = crate::Context::open(cfg_path).unwrap();
        let policy = Policy::new(&ctx.config, 18321, false);
        let server = Server {
            app: Arc::new(std::sync::Mutex::new(ctx)),
            extension: ext,
            policy,
            port: 18321,
            bundled: dir.path().join("bundled_plugins"),
            native: plugins::native::Manager::new(18321),
            audit: mcp::Audit::default(),
            body_slots: Arc::new(tokio::sync::Semaphore::new(8)),
            workers: Arc::new(tokio::sync::Semaphore::new(4)),
            external_workers: Arc::new(tokio::sync::Semaphore::new(2)),
        };

        let security_payloads = [
            json!({"allowed_origins": []}),
            json!({"allowed_extension_ids": ["evil"]}),
            json!({"allow_native_plugins": true}),
            json!({"require_auth_token": false}),
            json!({"allow_write_while_running": true}),
            json!({"booth_auto_mode": true, "allow_write_while_running": true}),
        ];

        for denied_origin in [concat!("chrome-extension", "://abcdef"), extra_origin] {
            for payload in &security_payloads {
                let req = Request::builder()
                    .method(Method::POST)
                    .uri("/api/config")
                    .header(header::HOST, "127.0.0.1:18321")
                    .header(header::ORIGIN, denied_origin)
                    .header(TOKEN, "secret")
                    .body(Body::empty())
                    .unwrap()
                    .into_parts()
                    .0;
                let bytes = serde_json::to_vec(payload).unwrap();
                let resp = handle(&server, req, Some(&bytes), None).unwrap();
                assert_eq!(
                    resp.status(),
                    StatusCode::FORBIDDEN,
                    "expected 403 for {payload} from {denied_origin}"
                );
            }

            // 非特権キー（BOOTH 自動取得設定・言語）は拡張オリジンから更新可能
            let ok_req = Request::builder()
                .method(Method::POST)
                .uri("/api/config")
                .header(header::HOST, "127.0.0.1:18321")
                .header(header::ORIGIN, denied_origin)
                .header(TOKEN, "secret")
                .body(Body::empty())
                .unwrap()
                .into_parts()
                .0;
            let ok_bytes = serde_json::to_vec(&json!({"booth_auto_mode": true, "ui_lang": "en"})).unwrap();
            let ok_resp = handle(&server, ok_req, Some(&ok_bytes), None).unwrap();
            assert_eq!(ok_resp.status(), StatusCode::OK);
        }

        // Tauri 本体オリジンからは allow_write_while_running 更新が可能
        let tauri_req = Request::builder()
            .method(Method::POST)
            .uri("/api/config")
            .header(header::HOST, "127.0.0.1:18321")
            .header(header::ORIGIN, concat!("tauri", "://localhost"))
            .header(TOKEN, "secret")
            .body(Body::empty())
            .unwrap()
            .into_parts()
            .0;
        let tauri_bytes = serde_json::to_vec(&json!({"allow_write_while_running": true})).unwrap();
        let tauri_resp = handle(&server, tauri_req, Some(&tauri_bytes), None).unwrap();
        assert_eq!(tauri_resp.status(), StatusCode::OK);
    }

    #[test]
    fn external_http_endpoints_use_separate_semaphore_pool() {
        for ext in [
            "/api/booth/tags/fetch",
            "/api/updates/check",
            "/api/booth/crawl/fetch",
            "/api/booth/items",
            "/api/updates",
            "/api/vtyle/register",
        ] {
            assert!(is_external_http_path(ext), "expected external: {ext}");
        }
        for local in [
            "/api/health",
            "/api/config",
            "/api/stats",
            "/api/assets",
            "/api/boxes",
            "/api/downloads/list",
        ] {
            assert!(!is_external_http_path(local), "expected local: {local}");
        }
    }

    #[test]
    fn host_header_rejects_omitted_port_when_listening_on_non_80_port() {
        let policy = Policy::new(
            &json!({"api_token":"secret","require_auth_token":true}),
            18321,
            false,
        );
        for omitted in ["127.0.0.1", "localhost", "[::1]"] {
            let mut req = parts(omitted, "/api/health");
            req.headers.insert(TOKEN, HeaderValue::from_static("secret"));
            let err = policy.authorize(&req, "").unwrap_err();
            assert_eq!(err.0, StatusCode::FORBIDDEN, "expected 403 for Host: {omitted}");
        }
        for wrong_port in ["127.0.0.1:80", "localhost:18322", "[::1]:8080"] {
            let mut req = parts(wrong_port, "/api/health");
            req.headers.insert(TOKEN, HeaderValue::from_static("secret"));
            let err = policy.authorize(&req, "").unwrap_err();
            assert_eq!(err.0, StatusCode::FORBIDDEN, "expected 403 for Host: {wrong_port}");
        }
        for valid in ["127.0.0.1:18321", "localhost:18321", "[::1]:18321"] {
            let req = parts(valid, "/api/health");
            assert!(policy.authorize(&req, "").is_ok(), "expected ok for Host: {valid}");
        }

        let policy80 = Policy::new(
            &json!({"api_token":"secret","require_auth_token":true}),
            80,
            false,
        );
        for omitted in ["127.0.0.1", "localhost", "[::1]", "127.0.0.1:80"] {
            let req = parts(omitted, "/api/health");
            assert!(policy80.authorize(&req, "").is_ok(), "expected ok on port 80 for Host: {omitted}");
        }
    }

    #[test]
    fn boxes_and_sensitive_write_endpoints_are_library_scoped() {
        for scoped_path in [
            "/api/boxes",
            "/api/boxes/create",
            "/api/boxes/box-1",
            "/api/boxes/box-1/delete",
            "/api/boxes/box-1/assets/add",
            "/api/boxes/move",
            "/api/boxes/import-share",
            "/api/assets/asset-1/boxes",
            "/api/assets/asset-1/sensitive",
        ] {
            assert!(!global(scoped_path), "expected {scoped_path} to require libraryId/check_identity");
        }

        // 実ハンドラ経由で X-KonoAsset-Library-Id 欠落・不一致の POST が 409 CONFLICT で拒否されること
        let dir = tempfile::tempdir().unwrap();
        let lib = dir.path().join("konoasset_data");
        let plugin = dir.path().join("plugin_data");
        std::fs::create_dir_all(lib.join("metadata")).unwrap();
        std::fs::create_dir_all(&plugin).unwrap();
        let cfg_path = dir.path().join("config.json");
        std::fs::write(
            &cfg_path,
            serde_json::to_vec_pretty(&json!({
                "konoasset_data_dir": lib,
                "plugin_data_dir": plugin,
                "port": 18321,
                "watch_dirs": [],
                "unity_projects": [],
                "api_token": "test-token",
                "require_auth_token": true
            }))
            .unwrap(),
        )
        .unwrap();
        let ctx = crate::Context::open(cfg_path).unwrap();
        let lib_id = ctx.library_id.clone();
        let policy = Policy::new(&ctx.config, 18321, false);
        let server = Server {
            app: Arc::new(std::sync::Mutex::new(ctx)),
            extension: dir.path().to_path_buf(),
            policy,
            bundled: dir.path().to_path_buf(),
            native: plugins::native::Manager::new(18321),
            audit: mcp::Audit::default(),
            port: 18321,
            body_slots: Arc::new(tokio::sync::Semaphore::new(8)),
            workers: Arc::new(tokio::sync::Semaphore::new(4)),
            external_workers: Arc::new(tokio::sync::Semaphore::new(2)),
        };

        for path in [
            "/api/boxes/create",
            "/api/assets/asset-1/boxes",
            "/api/assets/asset-1/sensitive",
        ] {
            // ライブラリIDなし -> 409 CONFLICT
            let req_missing = post_parts("127.0.0.1:18321", path);
            let res_missing = handle(&server, req_missing, Some(b"{}"), lib_id.as_deref()).unwrap();
            assert_eq!(
                res_missing.status(),
                StatusCode::CONFLICT,
                "expected 409 when libraryId missing on {path}"
            );

            // ライブラリID不一致 -> 409 CONFLICT
            let mut req_wrong = post_parts("127.0.0.1:18321", path);
            req_wrong
                .headers
                .insert(LIBRARY, HeaderValue::from_static("wrong-library-id"));
            let res_wrong = handle(&server, req_wrong, Some(b"{}"), lib_id.as_deref()).unwrap();
            assert_eq!(
                res_wrong.status(),
                StatusCode::CONFLICT,
                "expected 409 when libraryId mismatched on {path}"
            );
        }
    }

    #[test]
    fn host_port_must_match_server_port_and_auth_returns_401_vs_403() {
        let policy = Policy::new(
            &json!({"api_token":"secret","require_auth_token":true}),
            19450,
            false,
        );
        // 動的ポート一致のみ許可（非 80 番ポートではポート省略を 403 拒否）
        for ok_host in ["127.0.0.1:19450", "localhost:19450", "[::1]:19450"] {
            let mut req = parts(ok_host, "/api/stats");
            req.headers.insert(TOKEN, HeaderValue::from_static("secret"));
            assert!(policy.authorize(&req, "").is_ok(), "host={ok_host}");
        }
        // ポート不一致・非 80 番ポートでのポート省略は 403 FORBIDDEN
        for wrong_host in [
            "127.0.0.1:18321",
            "localhost:8080",
            "[::1]:18321",
            "127.0.0.1",
            "localhost",
            "[::1]",
        ] {
            let mut req = parts(wrong_host, "/api/stats");
            req.headers.insert(TOKEN, HeaderValue::from_static("secret"));
            let (status, _) = policy.authorize(&req, "").unwrap_err();
            assert_eq!(status, StatusCode::FORBIDDEN, "host={wrong_host}");
        }
        // トークン欠落・不一致は 401 UNAUTHORIZED
        let no_token = parts("127.0.0.1:19450", "/api/stats");
        assert_eq!(
            policy.authorize(&no_token, "").unwrap_err().0,
            StatusCode::UNAUTHORIZED
        );
        let mut wrong_token = parts("127.0.0.1:19450", "/api/stats");
        wrong_token
            .headers
            .insert(TOKEN, HeaderValue::from_static("wrong"));
        assert_eq!(
            policy.authorize(&wrong_token, "").unwrap_err().0,
            StatusCode::UNAUTHORIZED
        );
        // Origin 拒否は 403 FORBIDDEN を維持
        let mut bad_origin = parts("127.0.0.1:19450", "/api/stats");
        bad_origin
            .headers
            .insert(TOKEN, HeaderValue::from_static("secret"));
        let evil_origin = concat!("https", "://evil.example");
        assert_eq!(
            policy.authorize(&bad_origin, evil_origin).unwrap_err().0,
            StatusCode::FORBIDDEN
        );
    }

    #[test]
    fn reject_double_slash_and_traversal_paths_and_sync_mcp_policy_on_trailing_slash() {
        let dir = tempfile::tempdir().expect("create tempdir");
        let lib = dir.path().join("konoasset_data");
        let plugin = dir.path().join("plugin_data");
        std::fs::create_dir_all(lib.join("metadata")).expect("create metadata dir");
        std::fs::create_dir_all(&plugin).expect("create plugin dir");
        let cfg_path = dir.path().join("config.json");
        std::fs::write(
            &cfg_path,
            serde_json::to_vec_pretty(&json!({
                "konoasset_data_dir": lib,
                "plugin_data_dir": plugin,
                "port": 18321,
                "watch_dirs": [],
                "unity_projects": [],
                "api_token": "initial-secret-token",
                "require_auth_token": true,
                "mcp_enabled": true
            }))
            .expect("serialize config"),
        )
        .expect("write config");
        let ctx = crate::Context::open(cfg_path).expect("open context");
        let policy = Policy::new(&ctx.config, 18321, false);

        // 1. トラバーサルやエンコード済みスラッシュを含む異常パスは authorize で 400 BAD_REQUEST
        for bad in [
            "/api/mcp/../api/mcp/kill-switch",
            "/api/mcp/%2e%2e/api/mcp/kill-switch",
            "/api/mcp/%2E%2E/api/mcp/config",
            "/api/mcp/%2fapi/mcp/kill-switch",
            "/api/mcp/./kill-switch",
        ] {
            let mut req = post_parts("127.0.0.1:18321", bad);
            req.headers
                .insert(TOKEN, HeaderValue::from_static("initial-secret-token"));
            let (status, _) = policy.authorize(&req, "").unwrap_err();
            assert_eq!(
                status,
                StatusCode::BAD_REQUEST,
                "expected 400 BAD_REQUEST for {bad}"
            );
        }

        // ファイル名中の通常の %2e は 400 で誤拒否されないこと
        let mut encoded_dot = parts("127.0.0.1:18321", "/api/assets/foo%2ebar");
        encoded_dot
            .headers
            .insert(TOKEN, HeaderValue::from_static("initial-secret-token"));
        assert!(policy.authorize(&encoded_dot, "").is_ok());

        // 2. /api/mcp//api/mcp/* は strip_prefix により 404 拒否（バイパス不可）、末尾スラッシュ付き /api/mcp/kill-switch/ は正規化され policy 同期されること
        let server = Server {
            app: Arc::new(std::sync::Mutex::new(ctx)),
            extension: dir.path().to_path_buf(),
            policy,
            bundled: dir.path().to_path_buf(),
            native: plugins::native::Manager::new(18321),
            audit: mcp::Audit::default(),
            port: 18321,
            body_slots: Arc::new(tokio::sync::Semaphore::new(8)),
            workers: Arc::new(tokio::sync::Semaphore::new(4)),
            external_workers: Arc::new(tokio::sync::Semaphore::new(2)),
        };

        let token_initial = server.policy.current_token();
        for bad in ["/api/mcp//api/mcp/kill-switch", "/api/mcp//api/mcp/config"] {
            let req = post_parts("127.0.0.1:18321", bad);
            let res = handle(&server, req, Some(b"{}"), None).expect("handle bad path");
            assert_eq!(res.status(), StatusCode::NOT_FOUND, "bad={bad}");
            assert_eq!(
                server.policy.current_token(),
                token_initial,
                "bypass path must not alter policy token: {bad}"
            );
        }

        let token_before = server.policy.current_token();
        let req_trailing = post_parts("127.0.0.1:18321", "/api/mcp/kill-switch/");
        let res_trailing = handle(&server, req_trailing, Some(b"{}"), None)
            .expect("handle trailing slash kill-switch");
        assert_eq!(res_trailing.status(), StatusCode::OK);
        let token_after = server.policy.current_token();
        assert_ne!(
            token_before, token_after,
            "expected server.policy token to sync after /api/mcp/kill-switch/"
        );
    }
}
