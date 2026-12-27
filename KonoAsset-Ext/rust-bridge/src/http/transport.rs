use axum::{
    body::{Body, to_bytes},
    extract::{Request, State},
    http::{HeaderMap, Method, StatusCode, header, request::Parts},
    response::{IntoResponse, Response},
};
use serde_json::json;
use std::{sync::Arc, time::Duration};

use super::{
    MAX_BODY, Server, VERSION, error,
    handler::handle,
    mcp,
    path::rewrite_uri_path,
    plugins,
    policy::{Policy, request_origin},
    respond,
    response::finalize_response,
    routes::{self, Resolution, Route, Scope, Target},
    single,
};

async fn drain_small_body(headers: &HeaderMap, body: Body) {
    if let Some(len) = single(headers, "content-length")
        .and_then(|v| v.parse::<usize>().ok())
        .filter(|&n| n > 0 && n <= 64 * 1024)
    {
        let _ = tokio::time::timeout(Duration::from_millis(50), to_bytes(body, len)).await;
    }
}

fn valid_health_challenge(challenge: &str) -> bool {
    (16..=64).contains(&challenge.len())
        && challenge
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

/// F-01: ブラウザ拡張が `X-KonoAsset-Token` を送出する前に相手先ブリッジの正当性を検証できるよう、
/// 任意のチャレンジ nonce に対し `HMAC-SHA256(api_token, "konoasset-bridge-health-v1:<nonce>:<port>")` を返す。
fn health_response(server: &Server, parts: &Parts) -> Response {
    let mut challenge: Option<String> = None;
    if let Some(query) = parts.uri.query() {
        for (key, value) in form_urlencoded::parse(query.as_bytes()) {
            if key == "challenge" {
                if challenge.is_some() || !valid_health_challenge(&value) {
                    return error(StatusCode::BAD_REQUEST, "Invalid health challenge");
                }
                challenge = Some(value.into_owned());
            }
        }
    }
    let mut body = json!({"ok":true,"service":"konoasset-bridge","version":VERSION});
    if let Some(nonce) = challenge
        && let Some(proof) = server.policy.health_challenge_proof(&nonce)
    {
        body["challengeProof"] = json!(proof);
    }
    respond(StatusCode::OK, body)
}

pub(super) async fn serve(State(server): State<Arc<Server>>, request: Request) -> Response {
    let (mut parts, body) = request.into_parts();
    let origin = request_origin(&parts.headers);
    let bad_path_allowed = (!matches!(origin, "" | "null")
        && server.policy.is_local_admin_origin(origin))
    .then(|| parts.headers.get(header::ORIGIN).cloned())
    .flatten();
    let normalized_path = match Policy::validate_and_normalize_path(parts.uri.path()) {
        Ok(path) => path,
        Err(_) => {
            drain_small_body(&parts.headers, body).await;
            return finalize_response(
                error(StatusCode::BAD_REQUEST, "Invalid request path"),
                bad_path_allowed,
                false,
            );
        }
    };
    if rewrite_uri_path(&mut parts.uri, &normalized_path).is_err() {
        drain_small_body(&parts.headers, body).await;
        return finalize_response(
            error(StatusCode::BAD_REQUEST, "Invalid request path"),
            bad_path_allowed,
            false,
        );
    }
    let path = normalized_path.as_str();
    let cacheable = path.starts_with("/locales/")
        || path.starts_with("/icons/")
        || (path.starts_with("/api/assets/") && path.ends_with("/thumbnail"));
    let resolution = routes::resolve(&parts.method, path, &parts.headers);
    let allowed = if server
        .policy
        .cors_allowed(origin, &parts.method, resolution, &parts.headers)
    {
        parts.headers.get(header::ORIGIN).cloned()
    } else {
        None
    };

    let response = match server
        .policy
        .authorize_normalized(&parts, origin, resolution)
    {
        Err((StatusCode::NOT_FOUND, _)) if matches!(resolution, Resolution::UnknownExternal) => {
            drain_small_body(&parts.headers, body).await;
            match check_bearer(&server, &parts).await {
                Err(denied) => denied,
                Ok(()) => {
                    let denied = if path == "/mcp" {
                        error(StatusCode::METHOD_NOT_ALLOWED, "POST required")
                    } else {
                        mcp::unknown_rest_endpoint(path)
                    };
                    server
                        .audit
                        .denied(&parts, denied.status(), "unknown_endpoint");
                    denied
                }
            }
        }
        Err((status, message)) => {
            drain_small_body(&parts.headers, body).await;
            if mcp::external(path) {
                let detail = if status == StatusCode::UNAUTHORIZED {
                    "token_denied"
                } else {
                    "origin_denied"
                };
                server.audit.denied(&parts, status, detail);
            }
            error(status, message)
        }
        Ok(_) if parts.method == Method::OPTIONS => StatusCode::NO_CONTENT.into_response(),
        Ok(route) if route.target == Target::HealthCheck => health_response(&server, &parts),
        Ok(route) => dispatch(server, parts, body, normalized_path, route).await,
    };
    finalize_response(response, allowed, cacheable)
}

// 監査対象の未知経路でも認証を省略しない。実処理の直前にも Audit::execute で再検査する。
async fn check_bearer(server: &Server, parts: &Parts) -> Result<(), Response> {
    let snap = server.read_snapshot.clone();
    let bearer = single(&parts.headers, "authorization")
        .unwrap_or_default()
        .to_owned();
    let rpc = parts.uri.path() == "/mcp";
    match tokio::task::spawn_blocking(move || {
        let guard = snap.read().ok()?;
        Some(mcp::authorize(&guard.config, rpc, &bearer))
    })
    .await
    {
        Ok(Some(Ok(_))) => Ok(()),
        Ok(Some(Err(denied))) => Err(server.audit.reject(parts, denied)),
        _ => Err(error(
            StatusCode::SERVICE_UNAVAILABLE,
            "Service unavailable",
        )),
    }
}

pub(super) fn is_external_http_path(path: &str) -> bool {
    matches!(
        path,
        "/api/booth/tags/fetch"
            | "/api/booth/crawl/fetch"
            | "/api/booth/crawl/register"
            | "/api/booth/auto-capture"
            | "/api/booth/flush-purchased"
            | "/api/booth/backfill-thumbnails"
            | "/api/updates/check"
            | "/api/vtyle/register"
    )
}

async fn dispatch(
    server: Arc<Server>,
    parts: Parts,
    body: Body,
    normalized_path: String,
    route: &'static Route,
) -> Response {
    let path = normalized_path.as_str();
    // 本文受信・ローカル CRUD 実行・外部 HTTP 取得のセマフォを分離し、Head-of-Line Blocking を防ぐ。
    if route.target == Target::External
        && parts.method == Method::POST
        && let Err(response) = check_bearer(&server, &parts).await
    {
        drain_small_body(&parts.headers, body).await;
        return response;
    }
    let scoped = route.scope == Scope::Library;
    let before = if scoped {
        server
            .read_snapshot
            .read()
            .ok()
            .and_then(|s| s.library_id.clone())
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
            if route.target == Target::External {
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
        handle(
            &server,
            parts,
            &normalized_path,
            route,
            payload.as_deref(),
            before.as_deref(),
        )
    })
    .await
    {
        Ok(Ok(response)) => response,
        Ok(Err(e)) => error(StatusCode::INTERNAL_SERVER_ERROR, e),
        Err(_) => error(StatusCode::INTERNAL_SERVER_ERROR, "Request failed"),
    }
}
