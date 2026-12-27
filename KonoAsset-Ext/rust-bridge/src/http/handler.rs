use super::{
    LIBRARY, Server, assets, error, mcp, plugins,
    policy::DASHBOARD_COOKIE_NAME,
    respond,
    routes::{Route, Scope, Target},
    sessions::{
        DASHBOARD_CODE_TTL, DASHBOARD_COOKIE_TTL_SECS, EXCHANGE_RATE_WINDOW,
        EXTENSION_PAIRING_TTL, ExchangeResult,
    },
    single, unknown_endpoint,
};
use crate::Context;
use axum::{
    http::{StatusCode, request::Parts},
    response::Response,
};
use serde_json::{Value, json};
use std::sync::MutexGuard;

pub(super) fn connection_view(query: Option<&str>) -> bool {
    form_urlencoded::parse(query.unwrap_or_default().as_bytes())
        .filter(|(k, v)| k == "view" && !v.is_empty())
        .map(|(_, v)| v)
        .eq(["connection"])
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

type BoothRequest = fn(&crate::App, &Value) -> anyhow::Result<Value>;

fn booth_request(path: &str) -> Option<BoothRequest> {
    use crate::booth;
    Some(match path {
        "/api/booth/tags/fetch" => |_, body| booth::tags(body),
        "/api/updates/check" => booth::check_unlocked,
        "/api/booth/crawl/fetch" => booth::fetch_unlocked,
        "/api/booth/crawl/register" => booth::booth_unlocked,
        "/api/booth/auto-capture" => booth::capture_unlocked,
        "/api/booth/flush-purchased" => booth::flush_unlocked,
        "/api/booth/backfill-thumbnails" => booth::backfill_thumbnails_unlocked,
        "/api/vtyle/register" => booth::vtyle_unlocked,
        _ => return None,
    })
}

fn parse_patch(target: Target, payload: Option<&[u8]>) -> anyhow::Result<Option<Value>> {
    let bytes = match (target, payload) {
        (Target::Plugins, _) | (_, None) => return Ok(None),
        (_, Some([])) => return Ok(Some(json!({}))),
        (_, Some(bytes)) => bytes,
    };
    let patch: Value = serde_json::from_slice(bytes)?;
    anyhow::ensure!(patch.is_object(), "Expected a JSON object");
    Ok(Some(patch))
}

fn exchange_code(server: &Server, patch: Option<&Value>) -> anyhow::Result<Response> {
    let code = patch
        .and_then(|v| v.get("code"))
        .and_then(Value::as_str)
        .unwrap_or_default();
    match server.policy.exchange_dashboard_code(code)? {
        ExchangeResult::Issued(session_token) => {
            let mut resp = respond(
                StatusCode::OK,
                json!({"ok": true, "sessionToken": session_token, "scope": "dashboard"}),
            );
            let cookie_val = server
                .policy
                .issue_persistent_dashboard_cookie()?
                .unwrap_or_else(|| session_token.clone());
            let set_cookie = format!(
                "{DASHBOARD_COOKIE_NAME}={cookie_val}; Path=/; HttpOnly; SameSite=Strict; Max-Age={DASHBOARD_COOKIE_TTL_SECS}"
            );
            if let Ok(header_val) = axum::http::HeaderValue::from_str(&set_cookie) {
                resp.headers_mut()
                    .append(axum::http::header::SET_COOKIE, header_val);
            }
            Ok(resp)
        }
        ExchangeResult::Invalid => Ok(error(
            StatusCode::UNAUTHORIZED,
            "Invalid or expired dashboard exchange code",
        )),
        ExchangeResult::RateLimited => {
            let mut resp = error(
                StatusCode::TOO_MANY_REQUESTS,
                "Too many failed dashboard exchange attempts; retry later",
            );
            if let Ok(val) =
                axum::http::HeaderValue::from_str(&EXCHANGE_RATE_WINDOW.as_secs().to_string())
            {
                resp.headers_mut()
                    .insert(axum::http::header::RETRY_AFTER, val);
            }
            Ok(resp)
        }
    }
}

fn check_library(
    ctx: &mut Context,
    parts: &Parts,
    path: &str,
    route: &Route,
    patch: &mut Option<Value>,
    before: Option<&str>,
) -> Option<Response> {
    if let Err(e) = ctx.snapshot() {
        let offline = ctx.managed
            && ctx.library_id.is_none()
            && patch.is_none()
            && route.target == Target::Config;
        if path.starts_with("/api/") && !offline && !path.starts_with("/api/extension/") {
            return Some(respond(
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
    let scoped = route.scope == Scope::Library;
    let current = ctx.library_id.as_deref();
    let mismatched = |id: Option<&str>| id.is_none() || id != current;
    let identified = shown.is_some_and(|s| !s.is_empty())
        || requested
            .as_ref()
            .and_then(Value::as_str)
            .is_some_and(|s| !s.is_empty());
    if (scoped && (!identified || before != current))
        || (parts.headers.contains_key(LIBRARY) && mismatched(shown))
        || requested.is_some_and(|id| !id.is_null() && mismatched(id.as_str()))
    {
        return Some(respond(
            StatusCode::CONFLICT,
            json!({
                "code":"library_changed", "error":"ライブラリが変更されました。画面を再読み込みしてください"
            }),
        ));
    }
    if scoped && ctx.check_identity().is_err() {
        return Some(respond(
            StatusCode::CONFLICT,
            json!({
                "code":"target_mismatch","error":"Plus本体で保存先と共有承認を確認し、画面を再読み込みしてください"
            }),
        ));
    }
    None
}

fn handle_mcp(
    server: &Server,
    mut ctx: MutexGuard<'_, Context>,
    parts: &Parts,
    path: &str,
    patch: Option<&Value>,
) -> Response {
    let (subpath, snap) = mcp::snapshot_readonly(&ctx, parts, patch.is_some());
    if let Some(snap) = snap {
        drop(ctx);
        return server.audit.handle_readonly(snap, server.port, parts);
    }
    let stopping =
        (subpath == "kill-switch" && patch.is_some()).then(|| server.native.detach_all());
    let response =
        server
            .audit
            .manage_locked(&mut ctx, &server.native, server.port, subpath, patch);
    if matches!(path, "/api/mcp/config" | "/api/mcp/kill-switch") && response.status().is_success()
    {
        ctx.sync_read_snapshot();
        server.policy.sync_from_config(&ctx.config);
    }
    drop(ctx);
    // transport::dispatch の spawn_blocking 上で、設定保存に失敗した場合も終了を待つ。
    if let Some(stopping) = stopping {
        stopping.finish();
    }
    response
}

fn route_api(
    server: &Server,
    ctx: MutexGuard<'_, Context>,
    target: Target,
    path: &str,
    query: &str,
    body: Option<&Value>,
) -> anyhow::Result<Response> {
    let result = match target {
        Target::Booth => crate::booth::route(&ctx, path, query, body),
        Target::Downloads => crate::downloads::route(&server.app, ctx, path, query, body),
        Target::Boxes => crate::boxes::route(&ctx, path, query, body),
        Target::Assets => crate::assets::route(&server.app, ctx, path, query, body),
        Target::Storage => crate::storage::route(&server.app, ctx, path, query, body),
        _ => return Ok(unknown_endpoint(path)),
    };
    api_result(result, path, body.is_some())
}

fn api_result(
    result: anyhow::Result<Option<(u16, Value)>>,
    path: &str,
    has_body: bool,
) -> anyhow::Result<Response> {
    Ok(match result {
        Ok(Some((status, value))) => respond(StatusCode::from_u16(status)?, value),
        Ok(None) => unknown_endpoint(path),
        Err(e) => api_error(e, has_body),
    })
}

pub(super) fn handle(
    server: &Server,
    parts: Parts,
    path: &str,
    route: &Route,
    payload: Option<&[u8]>,
    before: Option<&str>,
) -> anyhow::Result<Response> {
    if route.target == Target::External {
        return Ok(server
            .audit
            .execute(&server.app, &server.native, &parts, payload));
    }

    let mut patch = match parse_patch(route.target, payload) {
        Ok(patch) => patch,
        Err(e) => return Ok(error(StatusCode::BAD_REQUEST, e)),
    };
    if matches!(route.target, Target::IssueCode | Target::ExtensionIssueCode) {
        let code = server.policy.issue_dashboard_code()?;
        return Ok(respond(
            StatusCode::OK,
            json!({"ok": true, "code": code, "expiresInSec": DASHBOARD_CODE_TTL.as_secs()}),
        ));
    }
    if route.target == Target::ExchangeCode {
        return exchange_code(server, patch.as_ref());
    }
    if route.target == Target::SessionStatus {
        let authenticated = server.policy.has_valid_dashboard_session(&parts.headers)
            || server.policy.has_valid_master_token(&parts.headers);
        return Ok(respond(
            StatusCode::OK,
            json!({
                "ok": true,
                "authenticated": authenticated,
                "scope": if authenticated { "dashboard" } else { "" }
            }),
        ));
    }
    if route.target == Target::ExtensionPairOpen {
        server.policy.open_extension_pairing_window();
        return Ok(respond(
            StatusCode::OK,
            json!({"ok": true, "expiresInSec": EXTENSION_PAIRING_TTL.as_secs()}),
        ));
    }
    if route.target == Target::ExtensionPairClaim {
        return Ok(match server.policy.claim_extension_pairing_token() {
            Some(api_token) => respond(
                StatusCode::OK,
                json!({"ok": true, "apiToken": api_token, "port": server.port}),
            ),
            None => error(
                StatusCode::FORBIDDEN,
                "Pairing window is not open. Click Restart (Sync Auth) in KonoAsset+Plus.",
            ),
        });
    }
    if route.target == Target::Config
        && let Some(body) = &patch
        && let Err((status, message)) = server.policy.check_config(&parts.headers, body)
    {
        return Ok(error(status, message));
    }
    // 保存先を参照しない静的ファイルの読み込みでは台帳や SQLite を開き直さない。
    if route.target == Target::Static && !parts.headers.contains_key(LIBRARY) {
        return assets::get(&server.extension, path, &server.policy.frame_policy);
    }
    // 接続状態の軽量読み取りは ReadSnapshot から応答し、長時間の書き込み/バックアップ I/O でブロックしない。
    if payload.is_none()
        && route.target == Target::Config
        && connection_view(parts.uri.query())
        && !parts.headers.contains_key(LIBRARY)
        && let Ok(snap) = server.read_snapshot.read().map(|g| g.clone())
        && snap.library_id.is_some()
    {
        return Ok(respond(StatusCode::OK, snap.connection_config()));
    }
    let mut ctx = server
        .app
        .lock()
        .map_err(|_| anyhow::anyhow!("設定を取得できません"))?;
    if let Some(response) = check_library(&mut ctx, &parts, path, route, &mut patch, before) {
        return Ok(response);
    }
    if route.target == Target::Plugins {
        let snap = plugins::snapshot_context(&ctx, &server.native)?;
        drop(ctx);
        return plugins::handle(
            &server.app,
            snap,
            &server.native,
            &server.bundled,
            &parts,
            payload,
        );
    }
    if route.target == Target::McpAdmin {
        return Ok(handle_mcp(server, ctx, &parts, path, patch.as_ref()));
    }
    if let Some(body) = &patch {
        if let Err(err) = crate::config::check_project_path(&ctx.config, body) {
            return Ok(api_error(err, true));
        }
        if route.target == Target::Booth
            && let Some(fetch) = booth_request(path)
        {
            // C-2 / M-01: 認証と libraryId の検査後、外部 HTTP 通信と待機中は Mutex<Context> を解放する。
            drop(ctx);
            return Ok(match fetch(&server.app, body) {
                Ok(value) => respond(StatusCode::OK, value),
                Err(e) => api_error(e, true),
            });
        }
    }
    if matches!(route.target, Target::Desktop | Target::Migration) {
        let io = crate::library_io::LibraryIo::capture(&ctx);
        drop(ctx);
        let body = patch.as_ref();
        let mut stopping = None;
        let result = if route.target == Target::Desktop {
            crate::desktop::route(&server.app, io, path, body, &server.extension, server.port)
        } else {
            crate::migration::route(&server.app, io, path, body, |ctx| {
                stopping = Some(server.native.detach_all());
                ctx.sync_read_snapshot();
                ctx.settings_changed.send_replace(());
                ctx.configure_desktop();
                server.policy.sync_from_config(&ctx.config);
            })
        };
        if let Some(stopping) = stopping {
            stopping.finish();
        }
        return api_result(result, path, body.is_some());
    }
    dispatch(server, ctx, &parts, path, route.target, &mut patch)
}

fn dispatch(
    server: &Server,
    mut ctx: MutexGuard<'_, Context>,
    parts: &Parts,
    path: &str,
    target: Target,
    patch: &mut Option<Value>,
) -> anyhow::Result<Response> {
    let value = match target {
        Target::Thumbnail => {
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

        Target::Config => {
            if let Some(patch) = patch.take() {
                let previous = crate::config::plugin(&ctx.config);
                match ctx.update_config(patch) {
                    Ok(config) => {
                        let stopping = (crate::config::plugin(&ctx.config) != previous)
                            .then(|| server.native.detach_all());
                        server.policy.sync_from_config(&ctx.config);
                        drop(ctx);
                        if let Some(stopping) = stopping {
                            stopping.finish();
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
        Target::Stats => {
            // DB 件数のみ短時間で取得し、ディスク走査（メタデータ/バックアップ集計）は Mutex 外で実行する。
            let snap = ctx.stats_snapshot()?;
            drop(ctx);
            crate::stats::compute_stats(snap)?
        }
        Target::Static => {
            drop(ctx);
            return assets::get(&server.extension, path, &server.policy.frame_policy);
        }
        target => {
            return route_api(
                server,
                ctx,
                target,
                path,
                parts.uri.query().unwrap_or_default(),
                patch.as_ref(),
            );
        }
    };
    Ok(respond(StatusCode::OK, value))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_patch_preserves_plugin_bytes_and_distinguishes_empty_post_from_get() {
        assert_eq!(parse_patch(Target::Plugins, Some(b"raw")).unwrap(), None);
        assert_eq!(parse_patch(Target::Config, None).unwrap(), None);
        assert_eq!(
            parse_patch(Target::Config, Some(b"")).unwrap(),
            Some(json!({}))
        );
        for bytes in [b"null".as_slice(), b"[]", b"1"] {
            let err = parse_patch(Target::Config, Some(bytes)).unwrap_err();
            assert_eq!(err.to_string(), "Expected a JSON object");
        }
        let err = parse_patch(Target::Config, Some(b"{")).unwrap_err();
        assert!(err.is::<serde_json::Error>());
    }
}
