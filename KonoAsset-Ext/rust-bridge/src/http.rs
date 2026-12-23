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
    workers: Arc<tokio::sync::Semaphore>,
}

struct Policy {
    clients: Vec<&'static str>,
    origins: Vec<String>,
    extra: std::sync::RwLock<Vec<String>>,
    test_mode: bool,
    frame_policy: String,
    token: String,
    require_token: bool,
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
    let policy = {
        let mut ctx = app.lock().expect("設定を取得できません");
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
        if ctx.config["allow_native_plugins"] == true {
            native.sync(&crate::config::plugin(&ctx.config).join("plugins"), true);
        }
        Policy::new(&ctx.config, port, dev)
    };
    Router::new().fallback(serve).with_state(Arc::new(Server {
        app,
        extension,
        policy,
        bundled,
        native,
        audit: Default::default(),
        port,
        workers: Arc::new(tokio::sync::Semaphore::new(4)),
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
            clients,
            origins,
            extra: std::sync::RwLock::new(Self::extra_origins(config)),
            test_mode,
            frame_policy,
            token: config["api_token"].as_str().unwrap_or_default().to_owned(),
            require_token: config["require_auth_token"].as_bool().unwrap_or(true),
        }
    }

    fn extra_origins(config: &Value) -> Vec<String> {
        config["allowed_origins"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .map(str::to_owned)
            .collect()
    }

    fn allows(&self, origin: &str) -> bool {
        !matches!(origin, "" | "null")
            && (self.origins.iter().any(|s| s == origin)
                || self.clients.contains(&origin)
                || (!self.test_mode
                    && (self
                        .extra
                        .read()
                        .is_ok_and(|list| list.iter().any(|o| o == origin))
                        || origin.starts_with("chrome-extension://")
                        || origin.starts_with("moz-extension://"))))
    }

    fn authorize(&self, parts: &Parts, origin: &str) -> Result<(), String> {
        let headers = &parts.headers;
        if !valid_host(headers) {
            return Err("Invalid Host header".into());
        }
        let path = parts.uri.path();
        let method = &parts.method;
        if method == Method::GET && path == "/api/session" {
            return if self.clients.contains(&origin) {
                Ok(())
            } else {
                Err("Client origin required".into())
            };
        }
        if method == Method::OPTIONS || method == Method::POST || path.starts_with("/api/") {
            if !origin.is_empty() && !self.allows(origin) {
                return Err(format!("Origin not allowed: {origin}"));
            }
            let exempt =
                method == Method::OPTIONS || (method == Method::GET && path == "/api/health");
            if !exempt && !mcp::external(path) && self.require_token && !self.token.is_empty() {
                let supplied = single(headers, TOKEN).unwrap_or_default();
                if !bool::from(supplied.as_bytes().ct_eq(self.token.as_bytes())) {
                    return Err("Invalid or missing X-KonoAsset-Token".into());
                }
            }
        }
        if method == Method::POST
            && matches!(
                path,
                "/api/extension/open-folder" | "/api/extension/open-guide"
            )
            && !origin.is_empty()
            && !self.clients.contains(&origin)
            && !self.origins.iter().any(|o| o == origin)
        {
            return Err(format!("Origin not allowed for local action: {origin}"));
        }
        Ok(())
    }
}

pub(crate) fn single<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    let mut values = headers.get_all(name).iter();
    let first = values.next()?.to_str().ok()?.trim();
    values.next().is_none().then_some(first)
}

fn valid_host(headers: &HeaderMap) -> bool {
    if !headers.contains_key(header::HOST) {
        return true;
    }
    let Some(host) = single(headers, "host") else {
        return false;
    };
    let Ok(authority) = host.parse::<Authority>() else {
        return false;
    };
    !host.contains('@')
        && matches!(
            authority.host().to_ascii_lowercase().as_str(),
            "127.0.0.1" | "localhost" | "[::1]"
        )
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
    let locale = parts.uri.path().starts_with("/locales/");
    let origin = if parts.headers.contains_key(header::ORIGIN) {
        single(&parts.headers, "origin").unwrap_or("null")
    } else {
        ""
    };
    let allowed = server
        .policy
        .allows(origin)
        .then(|| parts.headers[header::ORIGIN].clone());
    let mut response = match server.policy.authorize(&parts, origin) {
        Err(message) => {
            drain_small_body(&parts.headers, body).await;
            if mcp::external(parts.uri.path()) {
                server
                    .audit
                    .denied(&parts, StatusCode::FORBIDDEN, "origin_denied");
            }
            error(StatusCode::FORBIDDEN, message)
        }
        Ok(()) if parts.method == Method::OPTIONS => StatusCode::NO_CONTENT.into_response(),
        Ok(()) if parts.method == Method::GET && parts.uri.path() == "/api/health" => {
            respond(StatusCode::OK, json!({"ok":true,"version":VERSION}))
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
        if !locale || !status.is_success() {
            headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
        }
    }
    response
}

async fn dispatch(server: Arc<Server>, parts: Parts, body: Body) -> Response {
    // ヘルスチェックは待たせず、同期処理と本文の同時展開数を制限する。
    let Ok(worker) = server.workers.clone().acquire_owned().await else {
        return error(StatusCode::SERVICE_UNAVAILABLE, "Server shutting down");
    };
    let path = parts.uri.path();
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
        || path.starts_with("/api/boxes")
        || (path.starts_with("/api/assets/")
            && (path.ends_with("/boxes") || path.ends_with("/sensitive")))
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
    let path = parts.uri.path();
    if mcp::external(path) {
        let ctx = server
            .app
            .lock()
            .map_err(|_| anyhow::anyhow!("設定を取得できません"))?;
        return Ok(server.audit.execute(ctx, &server.native, &parts, payload));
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
        return assets::get(
            &server.extension,
            path,
            &server.policy.token,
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
            && matches!(path, "/api/config" | "/api/session");
        if path.starts_with("/api/") && !offline && !path.starts_with("/api/extension/") {
            return Ok(respond(
                StatusCode::CONFLICT,
                json!({"code":"target_mismatch", "error":e.to_string()}),
            ));
        }
    }
    if path == "/api/session" {
        return Ok(respond(
            StatusCode::OK,
            json!({"token":server.policy.token}),
        ));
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
        if path == "/api/mcp/config" && response.status().is_success() {
            *server
                .policy
                .extra
                .write()
                .unwrap_or_else(|e| e.into_inner()) = Policy::extra_origins(&ctx.config);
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
    let value = match path {
        "/api/config" => {
            if let Some(patch) = patch {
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
                    *server
                        .policy
                        .extra
                        .write()
                        .unwrap_or_else(|e| e.into_inner()) = Policy::extra_origins(&ctx.config);
                }
                res
            } else if path.starts_with("/api/booth/")
                || path.starts_with("/api/updates")
                || path == "/api/vtyle/register"
            {
                crate::booth::route(&mut ctx, path, query, body)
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
            return assets::get(
                &server.extension,
                path,
                &server.policy.token,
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

    #[test]
    fn host_is_loopback_and_api_requires_the_exact_token() {
        let policy = Policy::new(&json!({"api_token":"secret"}), 18321, false);
        for host in ["LOCALHOST:18321", "127.0.0.1", "[::1]:18321"] {
            let mut req = parts(host, "/api/stats");
            assert!(policy.authorize(&req, "").is_err());
            req.headers.insert(TOKEN, HeaderValue::from_static("secre"));
            assert!(policy.authorize(&req, "").is_err());
            req.headers
                .insert(TOKEN, HeaderValue::from_static("secret"));
            assert!(policy.authorize(&req, "").is_ok());
            assert!(policy.authorize(&req, "null").is_err());
        }
        for host in ["localhost.example", "localhost@evil.test", "[::2]"] {
            assert!(policy.authorize(&parts(host, "/api/health"), "").is_err());
        }
    }

    #[test]
    fn session_and_frame_only_trust_app_origins() {
        let cfg = json!({"allowed_origins":["https://example.org"]});
        let req = parts("localhost", "/api/session");
        let dev_origin = "http://localhost:1420";
        for dev in [true, false] {
            let policy = Policy::new(&cfg, 5000, dev);
            assert_eq!(policy.frame_policy.contains(dev_origin), dev);
            assert_eq!(policy.authorize(&req, dev_origin).is_ok(), dev);
            assert!(policy.authorize(&req, "tauri://localhost").is_ok());
            for origin in [
                "http://localhost:5000",
                "https://example.org",
                "chrome-extension://test",
            ] {
                assert!(policy.allows(origin));
                assert!(policy.authorize(&req, origin).is_err());
                assert!(!policy.frame_policy.contains(origin));
            }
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
}
