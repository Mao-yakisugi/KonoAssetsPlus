use super::{
    Audit, Context, ENDPOINTS, Manager, Parts, Response, StatusCode, VERSION, Value, error, json,
    respond, tools,
};
use anyhow::{Context as _, Result, ensure};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use std::sync::LazyLock;

fn generate(local: bool) -> Result<Value> {
    let mut bytes = [0u8; 24];
    getrandom::fill(&mut bytes).map_err(|_| anyhow::anyhow!("トークンの生成に失敗しました"))?;
    let token = URL_SAFE_NO_PAD.encode(bytes);
    Ok(if local {
        json!(format!("kap_local_{token}"))
    } else {
        json!(token)
    })
}

fn boolean(v: &Value, key: &str) -> Result<Option<bool>> {
    if v[key].is_null() {
        return Ok(None);
    }
    Ok(Some(
        v[key]
            .as_bool()
            .with_context(|| format!("{key} must be a boolean"))?,
    ))
}

fn configure(cfg: &mut Value, b: &Value) -> Result<()> {
    for (key, field) in [
        ("enabled", "mcp_enabled"),
        ("restApiEnabled", "rest_api_enabled"),
        ("allowWrite", "mcp_allow_write"),
        ("r18ImportEnabled", "r18_import_enabled"),
    ] {
        if let Some(flag) = boolean(b, key)? {
            cfg[field] = flag.into();
        }
    }
    if b["enabled"] == true && b["restApiEnabled"].is_null() {
        cfg["rest_api_enabled"] = true.into();
    }
    for (key, field) in [
        ("allowedOrigins", "allowed_origins"),
        ("sensitiveKeywords", "sensitive_keywords"),
    ] {
        if b[key].is_null() {
            continue;
        }
        let values = b[key]
            .as_array()
            .with_context(|| format!("{key} must be a list"))?;
        let mut list = Vec::new();
        let mut seen = std::collections::HashSet::new();
        for value in values {
            let raw = value
                .as_str()
                .with_context(|| format!("{key} must be a list of strings"))?
                .trim();
            let item = if key == "allowedOrigins" {
                let origin = raw.trim_end_matches('/');
                if origin.is_empty() {
                    continue;
                }
                static ORIGIN: LazyLock<regex::Regex> = LazyLock::new(|| {
                    regex::Regex::new(
                        r"(?i)^(?:https?|chrome-extension|moz-extension|tauri)://[^\s/?#@]+$",
                    )
                    .unwrap()
                });
                ensure!(
                    ORIGIN.is_match(origin),
                    "不正なオリジン形式です: {origin}（例: http://localhost:3000）"
                );
                origin.to_owned()
            } else {
                raw.to_lowercase()
            };
            if !item.is_empty() && seen.insert(item.clone()) {
                list.push(item);
            }
        }
        cfg[field] = if list.is_empty() && key == "sensitiveKeywords" {
            crate::config::defaults()[field].take()
        } else {
            json!(list)
        };
    }
    if (cfg["mcp_enabled"] == true || cfg["rest_api_enabled"] == true)
        && cfg["mcp_token"].as_str().is_none_or(str::is_empty)
    {
        cfg["mcp_token"] = generate(false)?;
    }
    Ok(())
}

fn openapi(base: &str) -> Value {
    let mut spec: Value = serde_json::from_str(include_str!("openapi.json")).expect("OpenAPI 定義");
    spec["info"]["version"] = json!(VERSION);
    spec["servers"][0]["url"] = json!(base);
    spec
}

fn snippets(endpoint: &str, base: &str, token: &str, local: &str) -> Result<Value> {
    let token = if token.is_empty() {
        "<ENABLE_MCP_TO_GENERATE_TOKEN>"
    } else {
        token
    };
    let http = |name: &str, t: &str| json!({"mcpServers":{(name):{"url":endpoint,"headers":{"Authorization":format!("Bearer {t}")}}}});
    let curl = |t: &str| format!(r#"curl -H "Authorization: Bearer {t}" "{base}/assets?limit=20""#);
    let prompt = include_str!("prompt.txt")
        .replace("\r\n", "\n")
        .replace("{endpoint_url}", endpoint)
        .replace("{rest_base_url}", base);
    let mut result = json!({
        "streamableHttp":http("konoasset-plus",token),
        "stdioBridge":{"mcpServers":{"konoasset-plus":{
            "command":std::env::current_exe()?,"args":["--mcp-stdio"],
            "env":{"KAP_MCP_URL":endpoint,"KAP_MCP_TOKEN":token}
        }}},
        "restApiBase":base,"restCurl":curl(token),"restEndpoints":&*ENDPOINTS,
        "openapiSpec":openapi(base),"aiPrompt":prompt
    });
    if !local.is_empty() {
        result["localFullHttp"] = http("konoasset-plus-local-full", local);
        result["localFullRestCurl"] = json!(curl(local));
    }
    Ok(result)
}

impl Audit {
    fn recent(&self, n: usize) -> Vec<Value> {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .take(n.min(100))
            .cloned()
            .collect()
    }

    pub(crate) fn manage(
        &self,
        ctx: &mut Context,
        native: &Manager,
        port: u16,
        parts: &Parts,
        body: Option<&Value>,
    ) -> Response {
        match self.management(ctx, native, port, parts, body) {
            Ok(Some(v)) => respond(StatusCode::OK, v),
            Ok(None) => error(StatusCode::NOT_FOUND, "Unknown MCP endpoint"),
            Err(e) => error(StatusCode::BAD_REQUEST, e),
        }
    }

    fn management(
        &self,
        ctx: &mut Context,
        native: &Manager,
        port: u16,
        parts: &Parts,
        body: Option<&Value>,
    ) -> Result<Option<Value>> {
        let base = format!("http://127.0.0.1:{port}/api/v1");
        let endpoint = format!("http://127.0.0.1:{port}/mcp");
        let path = parts.uri.path().trim_start_matches("/api/mcp/");
        let mut candidate = ctx.config.clone();
        match (path, body) {
            ("openapi", None) => return Ok(Some(openapi(&base))),
            ("audit", None) => {
                let n = form_urlencoded::parse(parts.uri.query().unwrap_or_default().as_bytes())
                    .find(|(key, _)| key == "limit")
                    .and_then(|(_, v)| v.parse::<i64>().ok())
                    .unwrap_or(50);
                let logs = self.recent(if n == 0 { 50 } else { n.clamp(1, 100) as usize });
                return Ok(Some(
                    json!({"ok":true,"total":logs.len(),"r18BlockedCount":logs.len(),"logs":logs}),
                ));
            }
            ("audit/clear", Some(_)) => {
                let mut logs = self.0.lock().unwrap_or_else(|e| e.into_inner());
                let count = logs.len();
                logs.clear();
                return Ok(Some(json!({"ok":true,"cleared":count})));
            }
            ("kill-switch", Some(b)) => {
                for key in [
                    "mcp_enabled",
                    "rest_api_enabled",
                    "mcp_allow_write",
                    "mcp_r18_allow_persistent",
                    "mcp_local_full_token_enabled",
                ] {
                    candidate[key] = false.into();
                }
                let rotate = b["rotateTokens"] == true;
                if rotate {
                    candidate["mcp_token"] = generate(false)?;
                    if candidate["mcp_local_full_token"]
                        .as_str()
                        .is_some_and(|s| !s.is_empty())
                    {
                        candidate["mcp_local_full_token"] = generate(true)?;
                    }
                }
                ctx.save_settings(candidate)?;
                self.record(
                    "system",
                    "kill_switch",
                    StatusCode::OK,
                    "internal",
                    if rotate {
                        "rotate_tokens=true"
                    } else {
                        "all external access disabled"
                    },
                );
                return Ok(Some(
                    json!({"ok":true,"enabled":false,"restApiEnabled":false,"allowWrite":false,
                    "mcpR18Mode":"off","localFullTokenEnabled":false,"rotatedTokens":rotate}),
                ));
            }
            ("r18", Some(b)) => {
                ensure!(
                    b["mode"].is_null()
                        || b["mode"]
                            .as_str()
                            .is_some_and(|v| v.trim().eq_ignore_ascii_case("off")),
                    "安全モードでは制限を解除できません"
                );
                candidate["mcp_r18_allow_persistent"] = false.into();
                ctx.save_settings(candidate)?;
                return Ok(Some(
                    json!({"ok":true,"mode":"off","sessionActive":false,"persistent":false}),
                ));
            }
            ("config", Some(b)) => configure(&mut candidate, b)?,
            ("local-token", Some(b)) => {
                if let Some(flag) = boolean(b, "enabled")? {
                    ensure!(
                        !flag
                            || candidate["mcp_local_full_token_enabled"] == true
                            || b["acknowledgedWarning"] == true,
                        "acknowledgedWarning must be true to enable Local-LLM Full Access Token"
                    );
                    candidate["mcp_local_full_token_enabled"] = flag.into();
                }
                if b["rotate"] == true
                    || (candidate["mcp_local_full_token_enabled"] == true
                        && candidate["mcp_local_full_token"]
                            .as_str()
                            .is_none_or(str::is_empty))
                {
                    candidate["mcp_local_full_token"] = generate(true)?;
                }
            }
            ("token/rotate", Some(_)) => candidate["mcp_token"] = generate(false)?,
            ("status", None) => {}
            _ => return Ok(None),
        }
        if body.is_some() {
            ctx.save_settings(candidate)?;
        }
        let cfg = &ctx.config;
        let local_enabled = cfg["mcp_local_full_token_enabled"] == true;
        let local = if local_enabled {
            cfg["mcp_local_full_token"].as_str().unwrap_or_default()
        } else {
            ""
        };
        let token = cfg["mcp_token"].as_str().unwrap_or_default();
        let snippets = snippets(&endpoint, &base, token, local)?;
        if path == "local-token" {
            return Ok(Some(
                json!({"ok":true,"localFullTokenEnabled":local_enabled,"localFullToken":local,"clientSnippets":snippets}),
            ));
        }
        if path == "token/rotate" {
            return Ok(Some(
                json!({"ok":true,"token":token,"endpoint":endpoint,"restApiBase":base,"clientSnippets":snippets}),
            ));
        }
        let mut result = json!({
            "enabled":cfg["mcp_enabled"]==true,"restApiEnabled":cfg["rest_api_enabled"]==true,"allowWrite":cfg["mcp_allow_write"]==true,
            "r18ImportEnabled":cfg["r18_import_enabled"]==true,"mcpR18Mode":"off","mcpR18SessionActive":false,"mcpR18Persistent":false,
            "localFullTokenEnabled":local_enabled,"localFullToken":local,"allowedOrigins":cfg["allowed_origins"],
            "sensitiveKeywords":cfg["sensitive_keywords"],"endpoint":endpoint,"restApiBase":base,"token":token
        });
        result["clientSnippets"] = snippets;
        if path == "status" {
            let logs = self.recent(50);
            result["openapiUrl"] = json!(format!("http://127.0.0.1:{port}/api/mcp/openapi"));
            result["allowNativePlugins"] = json!(cfg["allow_native_plugins"] == true);
            result["tools"] = tools::list(ctx, native)?;
            result["runningNativeCount"] = json!(
                native
                    .status()
                    .as_object()
                    .into_iter()
                    .flat_map(|m| m.values())
                    .filter(|v| v["running"] == true)
                    .count()
            );
            result["restEndpoints"] = json!(&*ENDPOINTS);
            result["auditStats"] = json!({"totalRecent":logs.len(),"r18BlockedRecent":logs.len()});
            result["auditLogs"] = Value::Array(logs);
        } else {
            result["ok"] = true.into();
        }
        Ok(Some(result))
    }
}
