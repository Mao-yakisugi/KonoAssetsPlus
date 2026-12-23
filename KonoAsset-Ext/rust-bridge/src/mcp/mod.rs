//! 本体の認証とは独立したローカル連携。監査には固定の経路名だけを残す。
mod admin;
pub(crate) mod stdio;
mod tools;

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
    sync::{LazyLock, Mutex},
};
use subtle::ConstantTimeEq;

static ENDPOINTS: LazyLock<Vec<Value>> =
    LazyLock::new(|| serde_json::from_str(include_str!("endpoints.json")).expect("REST API 定義"));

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

#[derive(Default)]
pub(crate) struct Audit(Mutex<VecDeque<Value>>);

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
    fn record(&self, channel: &str, action: &str, status: StatusCode, scope: &str, detail: &str) {
        let mut logs = self.0.lock().unwrap_or_else(|e| e.into_inner());
        logs.truncate(99);
        logs.push_front(json!({"at":crate::now(),"channel":channel,"action":action.chars().take(120).collect::<String>(),
            "status":status.as_u16(),"tokenScope":scope,"r18Blocked":true,"detail":detail}));
    }
    pub(crate) fn denied(&self, parts: &Parts, status: StatusCode, detail: &str) {
        let (channel, action) = route(parts);
        self.record(channel, &action, status, "none", detail);
    }
    pub(crate) fn reject(&self, parts: &Parts, reason: Denied) -> Response {
        self.denied(parts, reason.0, reason.1);
        error(reason.0, reason.2)
    }
    pub(crate) fn execute(
        &self,
        mut ctx: std::sync::MutexGuard<'_, Context>,
        native: &Manager,
        parts: &Parts,
        payload: Option<&[u8]>,
    ) -> Response {
        let path = parts.uri.path();
        let rpc = path == "/mcp";
        let scope = match authorize(
            &ctx.config,
            rpc,
            single(&parts.headers, "authorization").unwrap_or_default(),
        ) {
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
            if ctx.snapshot().is_err() {
                return error(StatusCode::CONFLICT, "Library unavailable");
            }
            if path == "/api/v1/status" && parts.method == Method::GET {
                let endpoints = ENDPOINTS
                    .iter()
                    .map(|ep| {
                        format!(
                            "{} /api/v1{}",
                            ep["method"].as_str().unwrap(),
                            ep["path"].as_str().unwrap()
                        )
                    })
                    .collect::<Vec<_>>();
                return respond(
                    StatusCode::OK,
                    json!({"ok":true,"version":VERSION,"mcpEnabled":ctx.config["mcp_enabled"]==true,
                    "restApiEnabled":true,"tokenScope":scope,"allowSensitive":false,"allowWrite":ctx.config["mcp_allow_write"]==true,"endpoints":endpoints}),
                );
            }
            if rpc && let Some(call) = tools::prepare_native(&ctx, native, &body) {
                // 停止・ポリシー変更がプラグインの応答待ちに巻き込まれないようにする。
                drop(ctx);
                return call();
            }
            tools::handle(&mut ctx, native, parts, &body).unwrap_or_else(|_| {
                error(StatusCode::INTERNAL_SERVER_ERROR, "External request failed")
            })
        })();
        let status = response
            .extensions()
            .get::<StatusCode>()
            .copied()
            .unwrap_or(response.status());
        self.record(channel, &action, status, scope, "");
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
        let entries = log.0.lock().unwrap();
        assert_eq!(entries.len(), 100);
        assert_eq!(entries[0]["action"], "GET /api/v1/assets/{id}");
    }
}
