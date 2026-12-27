//! 認証後の MCP と REST v1。両経路で同じ公開項目・非表示判定を利用する。
mod catalog;
mod import;
mod library;
mod privacy;

use crate::{
    Context, VERSION,
    assets::{string, values},
    boxes::Filter,
    http::{error, respond},
    percent_decode,
    plugins::native::Manager,
};
use anyhow::Result;
use axum::{
    http::{Method, StatusCode, request::Parts},
    response::{IntoResponse, Response},
};
use library::Visible;
use serde_json::{Value, json};

const IMPORT: &str = "konoasset.import_downloads";

fn writable(ctx: &Context, scope: &str) -> bool {
    ctx.config["mcp_allow_write"] == true
        && ctx.config["mcp_local_full_token_enabled"] == true
        && scope == "local_full"
}

pub(super) fn list(ctx: &Context, native: &Manager) -> Result<Value> {
    Ok(Value::Array(catalog::all(ctx, native, None)?))
}

fn limit(v: &Value, default: i64, max: i64) -> Result<usize> {
    let n = match v {
        Value::Null => default,
        Value::String(s) if s.is_empty() => default,
        Value::String(s) => s.trim().parse()?,
        _ => v.as_i64().unwrap_or(default),
    };
    Ok(if n == 0 { default } else { n.clamp(1, max) } as usize)
}

fn tool_error(message: impl AsRef<str>) -> Value {
    json!({"content":[{"type":"text","text":message.as_ref()}],"isError":true})
}

fn text_result(payload: Value) -> Value {
    json!({"content":[{"type":"text","text":payload.to_string()}]})
}

#[derive(Clone, Copy)]
pub(super) struct R18Blocked(pub bool);

const NATIVE_WRITE_DENIED: &str = "Native plugin tool requires explicit MCP write permission ('mcp_allow_write=true' with 'local_full' scope) or explicit user approval in 'mcp_trusted_native_readonly_tools'.";

pub(super) fn native_tool_allowed(ctx: &Context, scope: &str, tool: &Value) -> bool {
    if writable(ctx, scope) {
        return true;
    }
    let name = string(&tool["name"]);
    tool["readOnly"] == true
        && !name.is_empty()
        && values(&ctx.config["mcp_trusted_native_readonly_tools"])
            .iter()
            .any(|approved| approved == name)
}

fn core(app: &crate::App, name: &str, args: &Value, scope: &str) -> Result<(Value, bool)> {
    if name == IMPORT {
        let can_write = {
            let ctx = app
                .lock()
                .map_err(|_| anyhow::anyhow!("設定を取得できません"))?;
            writable(&ctx, scope)
        };
        if !can_write {
            return Ok((tool_error(import::DENIED), false));
        }
        let result = import::run_unlocked(app, args, scope)?;
        let r18_blocked = result["skippedSensitiveCount"].as_u64().unwrap_or(0) > 0;
        return Ok((text_result(result), r18_blocked));
    }
    let (field, kind) = match name {
        "konoasset.get_asset" => ("assetId", "Asset"),
        "konoasset.get_outfit_credits" => ("outfitId", "Outfit"),
        "konoasset.find_compatible_assets" => ("avatarId", "Avatar asset"),
        _ => ("", ""),
    };
    let id = string(&args[field]).trim();
    if !field.is_empty() && id.is_empty() {
        return Ok((tool_error(format!("{field} is required")), false));
    }
    let include_outfits = matches!(
        name,
        "konoasset.list_outfits" | "konoasset.get_outfit_credits"
    );
    let snap = {
        let ctx = app
            .lock()
            .map_err(|_| anyhow::anyhow!("設定を取得できません"))?;
        Visible::snapshot(&ctx, include_outfits)?
    };
    let (lib, outfits) = Visible::from_snapshot(snap);
    let r18_blocked = match name {
        "konoasset.get_asset" => lib.asset_r18_blocked(id),
        "konoasset.list_boxes" => lib.boxes_r18_excluded(),
        _ => lib.any_r18_excluded(),
    };
    let data = match name {
        "konoasset.list_assets" => Some(lib.query(args)?),
        "konoasset.get_asset" => lib.detail(id),
        "konoasset.list_boxes" => Some(lib.boxes()),
        "konoasset.list_outfits" => Some(lib.outfits(outfits)),
        "konoasset.get_outfit_credits" => lib.credits(outfits, id),
        "konoasset.find_compatible_assets" => lib.compatible(id, args["includeManualFit"] == true),
        "konoasset.get_statistics" => Some(lib.stats()),
        _ => anyhow::bail!("Unknown core tool: {name}"),
    };
    let payload = match data {
        Some(result) => text_result(result),
        None => tool_error(format!("{kind} not found: {}", privacy::scrub(id))),
    };
    Ok((payload, r18_blocked))
}

// 実行前に承認・ハッシュ・ツール名・書き込み権限を検証。外部プロセスの応答待ちでは Context を保持しない。
pub(super) fn prepare_native(
    ctx: &Context,
    native: &Manager,
    body: &Value,
    scope: &str,
) -> Option<Box<dyn FnOnce() -> Response + Send>> {
    if body["method"] != "tools/call" || ctx.config["allow_native_plugins"] != true {
        return None;
    }
    let params = &body["params"];
    let name = string(&params["name"]).trim();
    if !name.starts_with("plugin.") {
        return None;
    }
    let t = catalog::all(ctx, native, None)
        .ok()?
        .into_iter()
        .find(|t| t["name"] == name && t["source"] == "native_mcp")?;
    let id = body["id"].clone();
    if !native_tool_allowed(ctx, scope, &t) {
        return Some(Box::new(move || {
            let mut res = respond(
                StatusCode::OK,
                json!({"jsonrpc":"2.0","id":id,"result":tool_error(NATIVE_WRITE_DENIED)}),
            );
            res.extensions_mut().insert(StatusCode::FORBIDDEN);
            res
        }));
    }
    let call = native.prepare_call(string(&t["pluginId"]), string(&t["localName"]));
    let filter = Filter::new(&ctx.config);
    let args = params
        .get("arguments")
        .filter(|a| a.is_object())
        .cloned()
        .unwrap_or_else(|| json!({}));
    Some(Box::new(move || {
        let (result, r18_blocked) = match call.and_then(|run| run(&args)) {
            Ok(v) => privacy::native_result(v, &filter),
            Err(_) => (tool_error("Tool execution failed"), false),
        };
        let mut res = respond(
            StatusCode::OK,
            json!({"jsonrpc":"2.0","id":id,"result":result}),
        );
        res.extensions_mut().insert(R18Blocked(r18_blocked));
        res
    }))
}

fn plugin(
    app: &crate::App,
    native: &Manager,
    name: &str,
    args: &Value,
) -> Result<Option<(Value, bool)>> {
    let (t, snap) = {
        let ctx = app
            .lock()
            .map_err(|_| anyhow::anyhow!("設定を取得できません"))?;
        let Some(t) = catalog::all(&ctx, native, None)?
            .into_iter()
            .find(|t| t["name"] == name && t["source"] == "sandbox_declarative")
        else {
            return Ok(None);
        };
        if !values(&t["permissions"]).iter().any(|p| p == "assets:read") {
            return Ok(Some((
                tool_error(format!(
                    "Sandbox plugin '{}' requires 'assets:read' to query assets via MCP",
                    string(&t["pluginId"])
                )),
                false,
            )));
        }
        let snap = Visible::snapshot(&ctx, false)?;
        (t, snap)
    };
    let (lib, _) = Visible::from_snapshot(snap);
    let r18_blocked = lib.any_r18_excluded();
    let data = lib.query(args)?;
    Ok(Some((
        text_result(json!({"pluginId":t["pluginId"],"tool":t["localName"],
            "count":data["totalMatched"],"items":data["items"]})),
        r18_blocked,
    )))
}

fn rpc(app: &crate::App, native: &Manager, body: &Value, scope: &str) -> Response {
    let id = &body["id"];
    let ok = |result: Value, r18_blocked: bool| {
        let mut r = respond(
            StatusCode::OK,
            json!({"jsonrpc":"2.0","id":id,"result":result}),
        );
        r.extensions_mut().insert(R18Blocked(r18_blocked));
        r
    };
    let err = |code: i32, message: &str| {
        let mut r = respond(
            StatusCode::OK,
            json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}}),
        );
        r.extensions_mut().insert(StatusCode::BAD_REQUEST);
        r
    };
    if !body.is_object() {
        return err(-32600, "Invalid Request");
    }
    match string(&body["method"]) {
        "notifications/initialized" => StatusCode::ACCEPTED.into_response(),
        "ping" => ok(json!({}), false),
        "initialize" => ok(
            json!({"protocolVersion":"2024-11-05","capabilities":{"tools":{"listChanged":false}},
            "serverInfo":{"name":"konoasset-plus-mcp","version":VERSION}}),
            false,
        ),
        "tools/list" => {
            let tools = {
                let Ok(ctx) = app.lock() else {
                    return err(-32603, "Internal error");
                };
                match catalog::all(&ctx, native, Some(scope)) {
                    Ok(tools) => tools,
                    Err(_) => return err(-32603, "Internal error"),
                }
            };
            let public = tools
                .iter()
                .map(|t| {
                    json!({"name":t["name"],"description":t["description"],
                "inputSchema":t["inputSchema"]})
                })
                .collect::<Vec<_>>();
            ok(json!({"tools":public}), false)
        }
        "tools/call" => {
            let params = &body["params"];
            let name = string(&params["name"]).trim();
            let empty = json!({});
            let args = params
                .get("arguments")
                .filter(|a| a.is_object())
                .unwrap_or(&empty);
            if name.is_empty() {
                return err(-32602, "Missing tool name");
            }
            let result = if catalog::CORE.iter().any(|t| t["name"] == name) {
                core(app, name, args, scope).map(Some)
            } else if let Some(rest) = name.strip_prefix("plugin.") {
                if !rest.contains('.') {
                    return err(
                        -32602,
                        &format!("Invalid plugin tool name: {}", privacy::scrub(name)),
                    );
                }
                plugin(app, native, name, args)
            } else {
                Ok(None)
            };
            match result {
                Ok(Some((result, r18_blocked))) => ok(result, r18_blocked),
                Ok(None) => err(-32601, &format!("Tool not found: {}", privacy::scrub(name))),
                Err(_) => ok(tool_error("Tool execution failed"), false),
            }
        }
        method => err(
            -32601,
            &format!("Method not found: {}", privacy::scrub(method)),
        ),
    }
}

fn query(parts: &Parts) -> Value {
    let mut params = json!({});
    for (key, value) in form_urlencoded::parse(parts.uri.query().unwrap_or_default().as_bytes()) {
        if !value.is_empty() && params.get(key.as_ref()).is_none() {
            params[key.as_ref()] = json!(value);
        }
    }
    if params["query"].is_null() {
        params["query"] = params["q"].clone();
    }
    if !params["box"].is_null() {
        params["boxId"] = params["box"].clone();
    }
    params
}

pub(crate) fn unknown_rest_endpoint(path: &str) -> Response {
    error(
        StatusCode::NOT_FOUND,
        format!(
            "Unknown API v1 endpoint: /api/v1/{}",
            privacy::scrub(path.trim_start_matches("/api/v1/"))
        ),
    )
}

fn rest(app: &crate::App, parts: &Parts, body: &Value, scope: &str) -> Result<Response> {
    let path = parts.uri.path();
    if parts.method == Method::POST {
        if path != "/api/v1/downloads/import" {
            return Ok(unknown_rest_endpoint(path));
        }
        let can_write = {
            let ctx = app
                .lock()
                .map_err(|_| anyhow::anyhow!("設定を取得できません"))?;
            writable(&ctx, scope)
        };
        if !can_write {
            return Ok(error(StatusCode::FORBIDDEN, import::DENIED));
        }
        return Ok(match import::run_unlocked(app, body, scope) {
            Ok(data) => {
                let r18_blocked = data["skippedSensitiveCount"].as_u64().unwrap_or(0) > 0;
                let mut res = respond(StatusCode::OK, data);
                res.extensions_mut().insert(R18Blocked(r18_blocked));
                res
            }
            Err(_) => error(StatusCode::BAD_REQUEST, "Import failed"),
        });
    }
    if parts.method != Method::GET {
        return Ok(unknown_rest_endpoint(path));
    }
    let params = query(parts);
    let include_outfits = path == "/api/v1/outfits"
        || (path.starts_with("/api/v1/outfits/") && path.ends_with("/credits"));
    let snap = {
        let ctx = app
            .lock()
            .map_err(|_| anyhow::anyhow!("設定を取得できません"))?;
        Visible::snapshot(&ctx, include_outfits)?
    };
    let (lib, outfits) = Visible::from_snapshot(snap);
    let (data, r18_blocked) = match path {
        "/api/v1/assets" => (lib.query(&params)?, lib.any_r18_excluded()),
        "/api/v1/boxes" => (lib.boxes(), lib.boxes_r18_excluded()),
        "/api/v1/outfits" => (lib.outfits(outfits), lib.any_r18_excluded()),
        "/api/v1/stats" => (lib.stats(), lib.any_r18_excluded()),
        _ => {
            let (kind, id, data, blocked) = if let Some(rest) = path.strip_prefix("/api/v1/assets/")
            {
                let compat = rest.strip_suffix("/compatible");
                let id = percent_decode(compat.unwrap_or(rest).trim_matches('/'));
                let (data, blocked) = if compat.is_some() {
                    let manual = matches!(
                        string(&params["includeManualFit"]).to_lowercase().as_str(),
                        "1" | "true" | "yes"
                    );
                    let excluded = lib.any_r18_excluded();
                    (lib.compatible(id.trim(), manual), excluded)
                } else {
                    (lib.detail(id.trim()), lib.asset_r18_blocked(id.trim()))
                };
                ("Asset", id, data, blocked)
            } else if let Some(oid) = path
                .strip_prefix("/api/v1/outfits/")
                .and_then(|s| s.strip_suffix("/credits"))
            {
                let id = percent_decode(oid.trim_matches('/'));
                let blocked = lib.any_r18_excluded();
                let data = lib.credits(outfits, id.trim());
                ("Outfit", id, data, blocked)
            } else {
                return Ok(unknown_rest_endpoint(path));
            };
            let Some(item) = data else {
                let mut res = error(
                    StatusCode::NOT_FOUND,
                    format!("{kind} not found: {}", privacy::scrub(&id)),
                );
                res.extensions_mut().insert(R18Blocked(blocked));
                return Ok(res);
            };
            (item, blocked)
        }
    };
    let mut res = respond(StatusCode::OK, data);
    res.extensions_mut().insert(R18Blocked(r18_blocked));
    Ok(res)
}

pub(super) fn handle(
    app: &crate::App,
    native: &Manager,
    parts: &Parts,
    body: &Value,
    scope: &str,
) -> Result<Response> {
    if parts.uri.path() == "/mcp" {
        return Ok(rpc(app, native, body, scope));
    }
    // 内部エラーの詳細には DB の情報やローカルパスが含まれることがある。
    Ok(rest(app, parts, body, scope)
        .unwrap_or_else(|_| error(StatusCode::INTERNAL_SERVER_ERROR, "Request failed")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tools_and_limits() {
        assert_eq!(catalog::CORE.len(), 8);
        assert_eq!(limit(&json!(999), 50, 200).unwrap(), 200);
        assert_eq!(limit(&json!("-2"), 50, 200).unwrap(), 1);
        assert_eq!(limit(&Value::Null, 50, 200).unwrap(), 50);
        let (parts, _) = axum::http::Request::builder()
            .uri("/api/v1/assets?q=one+two&box=b&limit=4&limit=5")
            .body(())
            .unwrap()
            .into_parts();
        let args = query(&parts);
        assert_eq!(args["query"], "one two");
        assert_eq!(args["boxId"], "b");
        assert_eq!(args["limit"], "4");
    }

    fn test_context(root: &std::path::Path, mut config: Value) -> Context {
        config["konoasset_data_dir"] = json!(root);
        config["plugin_data_dir"] = json!(root);
        Context {
            path: root.join("config.json"),
            config,
            library_root: root.to_path_buf(),
            library_id: None,
            managed: false,
            db: None,
            desktop: Default::default(),
            watch_cache: Default::default(),
            settings_changed: tokio::sync::watch::channel(()).0,
            read_snapshot: Default::default(),
        }
    }

    #[test]
    fn unknown_core_tool_returns_an_error_without_panicking() -> Result<()> {
        let root = tempfile::tempdir()?;
        let mut ctx = test_context(root.path(), crate::config::defaults());
        ctx.db = Some(crate::db::open(&root.path().join("test.db"))?);
        let app = std::sync::Arc::new(std::sync::Mutex::new(ctx));
        let error = core(&app, "konoasset.unknown", &json!({}), "standard").unwrap_err();
        assert_eq!(error.to_string(), "Unknown core tool: konoasset.unknown");
        Ok(())
    }

    #[test]
    fn native_tool_write_policy_requires_explicit_readonly_or_write_permission() {
        let root = tempfile::tempdir().unwrap();
        let mut cfg = crate::config::defaults();
        cfg["mcp_allow_write"] = json!(false);
        cfg["mcp_local_full_token_enabled"] = json!(false);
        let make_ctx = |config| test_context(root.path(), config);
        let ctx = make_ctx(cfg.clone());
        let write_tool =
            json!({"name":"plugin.demo.mutate","source":"native_mcp","readOnly":false});
        let undeclared_tool = json!({"name":"plugin.demo.unknown","source":"native_mcp"});
        let readonly_tool =
            json!({"name":"plugin.demo.inspect","source":"native_mcp","readOnly":true});

        // H-4: 自己申告 readOnly: true は明示承認がない限り拒否される。
        assert!(!native_tool_allowed(&ctx, "standard", &write_tool));
        assert!(!native_tool_allowed(&ctx, "standard", &undeclared_tool));
        assert!(!native_tool_allowed(&ctx, "standard", &readonly_tool));

        // H-4: mcp_local_full_token_enabled == false の場合でも standard トークンで書き込み不可。
        let mut cfg_write_no_full = cfg.clone();
        cfg_write_no_full["mcp_allow_write"] = json!(true);
        cfg_write_no_full["mcp_local_full_token_enabled"] = json!(false);
        let ctx_write_no_full = make_ctx(cfg_write_no_full);
        assert!(!writable(&ctx_write_no_full, "standard"));
        assert!(!native_tool_allowed(
            &ctx_write_no_full,
            "standard",
            &write_tool
        ));
        assert!(!native_tool_allowed(
            &ctx_write_no_full,
            "standard",
            &readonly_tool
        ));

        // 明示的に承認された readOnly ツールのみ standard スコープで許可。
        let mut cfg_approved = cfg.clone();
        cfg_approved["mcp_trusted_native_readonly_tools"] = json!(["plugin.demo.inspect"]);
        let ctx_approved = make_ctx(cfg_approved);
        assert!(native_tool_allowed(
            &ctx_approved,
            "standard",
            &readonly_tool
        ));
        assert!(!native_tool_allowed(&ctx_approved, "standard", &write_tool));

        // local_full 有効時かつ mcp_allow_write=true のときのみ local_full で書き込み許可。
        let mut cfg_full = cfg;
        cfg_full["mcp_allow_write"] = json!(true);
        cfg_full["mcp_local_full_token_enabled"] = json!(true);
        let ctx_full = make_ctx(cfg_full);
        assert!(!writable(&ctx_full, "standard"));
        assert!(writable(&ctx_full, "local_full"));
        assert!(!native_tool_allowed(&ctx_full, "standard", &write_tool));
        assert!(native_tool_allowed(&ctx_full, "local_full", &write_tool));
        assert!(!native_tool_allowed(&ctx_full, "standard", &readonly_tool));
    }
}
