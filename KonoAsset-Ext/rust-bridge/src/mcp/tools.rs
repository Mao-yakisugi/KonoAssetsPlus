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

fn writable(ctx: &Context) -> bool {
    ctx.config["mcp_allow_write"] == true
}

pub(super) fn list(ctx: &Context, native: &Manager) -> Result<Value> {
    Ok(Value::Array(catalog::all(ctx, native)?))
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

fn core(ctx: &mut Context, name: &str, args: &Value) -> Result<Value> {
    let (field, kind) = match name {
        "konoasset.get_asset" => ("assetId", "Asset"),
        "konoasset.get_outfit_credits" => ("outfitId", "Outfit"),
        "konoasset.find_compatible_assets" => ("avatarId", "Avatar asset"),
        IMPORT if !writable(ctx) => return Ok(tool_error(import::DENIED)),
        IMPORT => return Ok(text_result(import::run(ctx, args)?)),
        _ => ("", ""),
    };
    let id = string(&args[field]).trim();
    if !field.is_empty() && id.is_empty() {
        return Ok(tool_error(format!("{field} is required")));
    }
    let lib = Visible::load(ctx)?;
    let data = match name {
        "konoasset.list_assets" => Some(lib.query(args)?),
        "konoasset.get_asset" => lib.detail(id),
        "konoasset.list_boxes" => Some(lib.boxes()),
        "konoasset.list_outfits" => Some(lib.outfits(ctx)?),
        "konoasset.get_outfit_credits" => lib.credits(ctx, id)?,
        "konoasset.find_compatible_assets" => lib.compatible(id, args["includeManualFit"] == true),
        "konoasset.get_statistics" => Some(lib.stats()),
        _ => unreachable!(),
    };
    Ok(match data {
        Some(result) => text_result(result),
        None => tool_error(format!("{kind} not found: {}", privacy::scrub(id))),
    })
}

// 実行前に承認・ハッシュ・ツール名を検証。外部プロセスの応答待ちでは Context を保持しない。
pub(super) fn prepare_native(
    ctx: &Context,
    native: &Manager,
    body: &Value,
) -> Option<impl FnOnce() -> Response + Send + use<>> {
    if body["method"] != "tools/call" || ctx.config["allow_native_plugins"] != true {
        return None;
    }
    let params = &body["params"];
    let name = string(&params["name"]).trim();
    if !name.starts_with("plugin.") {
        return None;
    }
    let t = catalog::all(ctx, native)
        .ok()?
        .into_iter()
        .find(|t| t["name"] == name && t["source"] == "native_mcp")?;
    let call = native.prepare_call(string(&t["pluginId"]), string(&t["localName"]));
    let filter = Filter::new(&ctx.config);
    let args = params
        .get("arguments")
        .filter(|a| a.is_object())
        .cloned()
        .unwrap_or_else(|| json!({}));
    let id = body["id"].clone();
    Some(move || {
        let result = match call.and_then(|run| run(&args)) {
            Ok(v) => privacy::native_result(v, &filter),
            Err(_) => tool_error("Tool execution failed"),
        };
        respond(
            StatusCode::OK,
            json!({"jsonrpc":"2.0","id":id,"result":result}),
        )
    })
}

fn plugin(ctx: &Context, native: &Manager, name: &str, args: &Value) -> Result<Option<Value>> {
    let Some(t) = catalog::all(ctx, native)?
        .into_iter()
        .find(|t| t["name"] == name && t["source"] == "sandbox_declarative")
    else {
        return Ok(None);
    };
    if !values(&t["permissions"]).iter().any(|p| p == "assets:read") {
        return Ok(Some(tool_error(format!(
            "Sandbox plugin '{}' requires 'assets:read' to query assets via MCP",
            string(&t["pluginId"])
        ))));
    }
    let data = Visible::load(ctx)?.query(args)?;
    Ok(Some(text_result(
        json!({"pluginId":t["pluginId"],"tool":t["localName"],
        "count":data["totalMatched"],"items":data["items"]}),
    )))
}

fn rpc(ctx: &mut Context, native: &Manager, body: &Value) -> Response {
    let id = &body["id"];
    let ok = |result: Value| {
        respond(
            StatusCode::OK,
            json!({"jsonrpc":"2.0","id":id,"result":result}),
        )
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
        "ping" => ok(json!({})),
        "initialize" => ok(
            json!({"protocolVersion":"2024-11-05","capabilities":{"tools":{"listChanged":false}},
            "serverInfo":{"name":"konoasset-plus-mcp","version":VERSION}}),
        ),
        "tools/list" => {
            let Ok(tools) = catalog::all(ctx, native) else {
                return err(-32603, "Internal error");
            };
            let public = tools
                .iter()
                .map(|t| {
                    json!({"name":t["name"],"description":t["description"],
                "inputSchema":t["inputSchema"]})
                })
                .collect::<Vec<_>>();
            ok(json!({"tools":public}))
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
                core(ctx, name, args).map(Some)
            } else if let Some(rest) = name.strip_prefix("plugin.") {
                if !rest.contains('.') {
                    return err(
                        -32602,
                        &format!("Invalid plugin tool name: {}", privacy::scrub(name)),
                    );
                }
                plugin(ctx, native, name, args)
            } else {
                Ok(None)
            };
            match result {
                Ok(Some(result)) => ok(result),
                Ok(None) => err(-32601, &format!("Tool not found: {}", privacy::scrub(name))),
                Err(_) => ok(tool_error("Tool execution failed")),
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

fn rest(ctx: &mut Context, parts: &Parts, body: &Value) -> Result<Response> {
    let path = parts.uri.path();
    let unknown = || {
        error(
            StatusCode::NOT_FOUND,
            format!(
                "Unknown API v1 endpoint: /api/v1/{}",
                privacy::scrub(path.trim_start_matches("/api/v1/"))
            ),
        )
    };
    if parts.method == Method::POST {
        if path != "/api/v1/downloads/import" {
            return Ok(unknown());
        }
        if !writable(ctx) {
            return Ok(error(StatusCode::FORBIDDEN, import::DENIED));
        }
        return Ok(match import::run(ctx, body) {
            Ok(data) => respond(StatusCode::OK, data),
            Err(_) => error(StatusCode::BAD_REQUEST, "Import failed"),
        });
    }
    if parts.method != Method::GET {
        return Ok(unknown());
    }
    let params = query(parts);
    let lib = Visible::load(ctx)?;
    let data = match path {
        "/api/v1/assets" => lib.query(&params)?,
        "/api/v1/boxes" => lib.boxes(),
        "/api/v1/outfits" => lib.outfits(ctx)?,
        "/api/v1/stats" => lib.stats(),
        _ => {
            let (kind, id, data) = if let Some(rest) = path.strip_prefix("/api/v1/assets/") {
                let compat = rest.strip_suffix("/compatible");
                let id = percent_decode(compat.unwrap_or(rest).trim_matches('/'));
                let data = if compat.is_some() {
                    let manual = matches!(
                        string(&params["includeManualFit"]).to_lowercase().as_str(),
                        "1" | "true" | "yes"
                    );
                    lib.compatible(id.trim(), manual)
                } else {
                    lib.detail(id.trim())
                };
                ("Asset", id, data)
            } else if let Some(oid) = path
                .strip_prefix("/api/v1/outfits/")
                .and_then(|s| s.strip_suffix("/credits"))
            {
                let id = percent_decode(oid.trim_matches('/'));
                let data = lib.credits(ctx, id.trim())?;
                ("Outfit", id, data)
            } else {
                return Ok(unknown());
            };
            let Some(item) = data else {
                return Ok(error(
                    StatusCode::NOT_FOUND,
                    format!("{kind} not found: {}", privacy::scrub(&id)),
                ));
            };
            item
        }
    };
    Ok(respond(StatusCode::OK, data))
}

pub(super) fn handle(
    ctx: &mut Context,
    native: &Manager,
    parts: &Parts,
    body: &Value,
) -> Result<Response> {
    if parts.uri.path() == "/mcp" {
        return Ok(rpc(ctx, native, body));
    }
    // 内部エラーの詳細には DB の情報やローカルパスが含まれることがある。
    Ok(rest(ctx, parts, body)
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
}
