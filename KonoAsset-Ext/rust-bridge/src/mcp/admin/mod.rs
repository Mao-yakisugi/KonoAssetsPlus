mod approval;
#[cfg(test)]
mod tests;

use super::{
    Audit, Context, ENDPOINTS, Manager, Parts, Response, StatusCode, Value, error, json, respond,
    tools,
};
use anyhow::{Context as _, Result, ensure};
pub(crate) use approval::set_parent_approval_secret;
use approval::{
    REDACTED_TOKEN_PLACEHOLDER, generate, mask_token, openapi,
    verify_and_consume_local_full_approval,
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};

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
    // M-2: enabled と restApiEnabled は独立させ、明示指定されたフラグのみ更新する。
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
                crate::config::validate_allowed_origin(origin)?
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

fn snippets(endpoint: &str, base: &str, token: &str, local: &str) -> Result<Value> {
    let token = if token.is_empty() {
        "<ENABLE_MCP_TO_GENERATE_TOKEN>"
    } else {
        token
    };
    let http = |name: &str, t: &str| json!({"mcpServers":{(name):{"url":endpoint,"headers":{"Authorization":format!("Bearer {t}")}}}});
    let curl = |t: &str| format!(r#"curl -H "Authorization: Bearer {t}" "{base}/assets?limit=20""#);
    let prompt = include_str!("../prompt.txt")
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

struct Tokens<'a> {
    standard: &'a str,
    local_enabled: bool,
    local: &'a str,
}

impl<'a> Tokens<'a> {
    fn from_config(cfg: &'a Value) -> Self {
        let local_enabled = cfg["mcp_local_full_token_enabled"] == true;
        Self {
            standard: cfg["mcp_token"].as_str().unwrap_or_default(),
            local_enabled,
            local: if local_enabled {
                cfg["mcp_local_full_token"].as_str().unwrap_or_default()
            } else {
                ""
            },
        }
    }

    fn masked_snippets(&self, endpoint: &str, base: &str) -> Result<Value> {
        snippets(
            endpoint,
            base,
            placeholder(!self.standard.is_empty()),
            placeholder(!self.local.is_empty()),
        )
    }
}

fn placeholder(configured: bool) -> &'static str {
    if configured {
        REDACTED_TOKEN_PLACEHOLDER
    } else {
        ""
    }
}

fn admin_urls(port: u16) -> (String, String) {
    (
        format!("http://127.0.0.1:{port}/api/v1"),
        format!("http://127.0.0.1:{port}/mcp"),
    )
}

fn admin_path(parts: &Parts) -> Option<&str> {
    let raw = parts.uri.path().strip_prefix("/api/mcp/")?;
    Some(raw.strip_suffix('/').unwrap_or(raw))
}

pub(crate) enum ReadonlyMcpSnapshot {
    OpenApi,
    Audit,
    AuditClear,
    TokenReveal {
        token: String,
    },
    LocalTokenReveal {
        local_enabled: bool,
        local: String,
        token_configured: bool,
    },
}

pub(crate) fn snapshot_readonly<'a>(
    ctx: &Context,
    parts: &'a Parts,
    has_body: bool,
) -> (&'a str, Option<ReadonlyMcpSnapshot>) {
    let path = admin_path(parts).unwrap_or_default();
    let snap = match (path, has_body) {
        ("openapi", false) => Some(ReadonlyMcpSnapshot::OpenApi),
        ("audit", false) => Some(ReadonlyMcpSnapshot::Audit),
        ("audit/clear", true) => Some(ReadonlyMcpSnapshot::AuditClear),
        ("token/reveal", true) => Some(ReadonlyMcpSnapshot::TokenReveal {
            token: ctx.config["mcp_token"]
                .as_str()
                .unwrap_or_default()
                .to_owned(),
        }),
        ("local-token/reveal", true) => {
            let tokens = Tokens::from_config(&ctx.config);
            Some(ReadonlyMcpSnapshot::LocalTokenReveal {
                local_enabled: tokens.local_enabled,
                local: tokens.local.to_owned(),
                token_configured: !tokens.standard.is_empty(),
            })
        }
        _ => None,
    };
    (path, snap)
}

impl Audit {
    pub(crate) fn recent(&self, n: usize) -> Vec<Value> {
        self.logs
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .take(n.min(100))
            .cloned()
            .collect()
    }

    pub(crate) fn handle_readonly(
        &self,
        snap: ReadonlyMcpSnapshot,
        port: u16,
        parts: &Parts,
    ) -> Response {
        match self.readonly_value(snap, port, parts) {
            Ok(v) => respond(StatusCode::OK, v),
            Err(e) => error(StatusCode::BAD_REQUEST, e),
        }
    }

    fn record_admin(&self, action: &str, detail: &str) {
        self.record("system", action, StatusCode::OK, "internal", detail, false);
    }

    fn readonly_value(&self, snap: ReadonlyMcpSnapshot, port: u16, parts: &Parts) -> Result<Value> {
        let (base, endpoint) = admin_urls(port);
        match snap {
            ReadonlyMcpSnapshot::OpenApi => Ok(openapi(&base)),
            ReadonlyMcpSnapshot::Audit => {
                let n = form_urlencoded::parse(parts.uri.query().unwrap_or_default().as_bytes())
                    .find(|(key, _)| key == "limit")
                    .and_then(|(_, v)| v.parse::<i64>().ok())
                    .unwrap_or(50);
                let logs = self.recent(if n == 0 { 50 } else { n.clamp(1, 100) as usize });
                let r18_count = logs.iter().filter(|l| l["r18Blocked"] == true).count();
                Ok(json!({"ok":true,"total":logs.len(),"r18BlockedCount":r18_count,"logs":logs}))
            }
            ReadonlyMcpSnapshot::AuditClear => {
                let count = self.clear_with_trail();
                Ok(json!({"ok":true,"cleared":count,"trailRecorded":true}))
            }
            ReadonlyMcpSnapshot::TokenReveal { token } => {
                ensure!(!token.is_empty(), "MCP token is not configured");
                let revealed_snippets = snippets(&endpoint, &base, &token, "")?;
                self.record_admin("token_revealed", "standard");
                Ok(json!({
                    "ok": true,
                    "token": token,
                    "endpoint": endpoint,
                    "restApiBase": base,
                    "clientSnippets": revealed_snippets
                }))
            }
            ReadonlyMcpSnapshot::LocalTokenReveal {
                local_enabled,
                local,
                token_configured,
            } => {
                ensure!(
                    local_enabled && !local.is_empty(),
                    "Local-LLM Full Access Token is not enabled"
                );
                let masked_token = placeholder(token_configured);
                let revealed_snippets = snippets(&endpoint, &base, masked_token, &local)?;
                self.record_admin("local_token_revealed", "local_full");
                Ok(json!({
                    "ok": true,
                    "localFullTokenEnabled": true,
                    "localFullToken": local,
                    "clientSnippets": revealed_snippets
                }))
            }
        }
    }

    #[cfg(test)]
    pub(crate) fn manage(
        &self,
        ctx: &mut Context,
        native: &Manager,
        port: u16,
        parts: &Parts,
        body: Option<&Value>,
    ) -> Response {
        Self::management_response(self.management(ctx, native, port, parts, body))
    }

    pub(crate) fn manage_locked(
        &self,
        ctx: &mut Context,
        native: &Manager,
        port: u16,
        path: &str,
        body: Option<&Value>,
    ) -> Response {
        Self::management_response(self.management_locked(ctx, native, port, path, body))
    }

    fn management_response(result: Result<Option<Value>>) -> Response {
        match result {
            Ok(Some(v)) if v["ok"] == false && v["errorCode"].is_string() => {
                respond(StatusCode::BAD_REQUEST, v)
            }
            Ok(Some(v)) => respond(StatusCode::OK, v),
            Ok(None) => error(StatusCode::NOT_FOUND, "Unknown MCP endpoint"),
            Err(e) => error(StatusCode::BAD_REQUEST, e),
        }
    }

    #[cfg(test)]
    fn management(
        &self,
        ctx: &mut Context,
        native: &Manager,
        port: u16,
        parts: &Parts,
        body: Option<&Value>,
    ) -> Result<Option<Value>> {
        let (path, snap) = snapshot_readonly(ctx, parts, body.is_some());
        match snap {
            Some(snap) => self.readonly_value(snap, port, parts).map(Some),
            None => self.management_locked(ctx, native, port, path, body),
        }
    }

    fn management_locked(
        &self,
        ctx: &mut Context,
        native: &Manager,
        port: u16,
        path: &str,
        body: Option<&Value>,
    ) -> Result<Option<Value>> {
        let result = match (path, body) {
            ("kill-switch", Some(_)) => self.kill_switch(ctx)?,
            ("r18", Some(b)) => Self::safe_mode(ctx, b)?,
            ("local-token", Some(b)) => self.update_local_token(ctx, port, b)?,
            ("token/rotate", Some(_)) => self.rotate_token(ctx, port)?,
            ("config", Some(b)) => {
                let mut candidate = ctx.config.clone();
                configure(&mut candidate, b)?;
                ctx.save_settings(candidate)?;
                let mut result = self.config_response(ctx, port)?;
                result["ok"] = true.into();
                result
            }
            ("status", None) => {
                let mut result = self.config_response(ctx, port)?;
                self.add_status(&mut result, ctx, native, port)?;
                result
            }
            _ => return Ok(None),
        };
        Ok(Some(result))
    }

    fn kill_switch(&self, ctx: &mut Context) -> Result<Value> {
        let mut candidate = ctx.config.clone();
        for key in [
            "mcp_enabled",
            "rest_api_enabled",
            "mcp_allow_write",
            "mcp_r18_allow_persistent",
            "mcp_local_full_token_enabled",
            "allow_native_plugins",
        ] {
            candidate[key] = false.into();
        }
        candidate["require_auth_token"] = true.into();
        candidate["allowed_origins"] = json!([]);
        candidate["allowed_extension_ids"] = json!([]);
        candidate["mcp_trusted_native_readonly_tools"] = json!([]);
        // Kill Switch では rotateTokens=false が渡されても常に全トークンを強制ローテーション・失効させる。
        candidate["mcp_token"] = generate(false)?;
        if candidate["mcp_local_full_token"]
            .as_str()
            .is_some_and(|s| !s.is_empty())
        {
            candidate["mcp_local_full_token"] = generate(true)?;
        }
        let mut api_bytes = [0_u8; 24];
        getrandom::fill(&mut api_bytes)
            .map_err(|e| anyhow::anyhow!("API token generation failed: {e}"))?;
        candidate["api_token"] = json!(URL_SAFE_NO_PAD.encode(api_bytes));
        ctx.save_settings(candidate)?;
        self.record_admin("kill_switch", "rotate_tokens=true");
        Ok(
            json!({"ok":true,"enabled":false,"restApiEnabled":false,"allowWrite":false,
            "mcpR18Mode":"off","localFullTokenEnabled":false,"requireAuthToken":true,
            "allowedOrigins":[],"allowedExtensionIds":[],"trustedNativeReadonlyTools":[],
            "rotatedTokens":true,"rotatedApiToken":true}),
        )
    }

    fn safe_mode(ctx: &mut Context, b: &Value) -> Result<Value> {
        let mut candidate = ctx.config.clone();
        if !(b["mode"].is_null()
            || b["mode"]
                .as_str()
                .is_some_and(|v| v.trim().eq_ignore_ascii_case("off")))
        {
            return Ok(json!({
                "ok": false,
                "errorCode": "mcp_r18_locked_safe_mode",
                "error": "安全モードでは制限を解除できません"
            }));
        }
        candidate["mcp_r18_allow_persistent"] = false.into();
        ctx.save_settings(candidate)?;
        Ok(json!({"ok":true,"mode":"off","sessionActive":false,"persistent":false}))
    }

    fn update_local_token(&self, ctx: &mut Context, port: u16, b: &Value) -> Result<Value> {
        let mut candidate = ctx.config.clone();
        let was_enabled = candidate["mcp_local_full_token_enabled"] == true;
        let mut toggled_to: Option<bool> = None;
        if let Some(flag) = boolean(b, "enabled")? {
            if flag && !was_enabled {
                ensure!(
                    b["acknowledgedWarning"] == true,
                    "acknowledgedWarning must be true to enable Local-LLM Full Access Token"
                );
                let plugin_dir = crate::config::plugin(&candidate);
                verify_and_consume_local_full_approval(
                    &plugin_dir,
                    b["approvalToken"].as_str().unwrap_or_default(),
                )?;
            }
            if flag != was_enabled {
                toggled_to = Some(flag);
            }
            candidate["mcp_local_full_token_enabled"] = flag.into();
        }
        let mut rotated_local = false;
        if b["rotate"] == true
            || (candidate["mcp_local_full_token_enabled"] == true
                && candidate["mcp_local_full_token"]
                    .as_str()
                    .is_none_or(str::is_empty))
        {
            candidate["mcp_local_full_token"] = generate(true)?;
            rotated_local = true;
        }
        ctx.save_settings(candidate)?;
        if let Some(enabled_now) = toggled_to {
            self.record_admin(
                if enabled_now {
                    "local_token_enabled"
                } else {
                    "local_token_disabled"
                },
                "local_full",
            );
        }
        if rotated_local {
            self.record_admin("local_token_rotated", "local_full");
        }
        let (base, endpoint) = admin_urls(port);
        let tokens = Tokens::from_config(&ctx.config);
        Ok(json!({
            "ok": true,
            "localFullTokenEnabled": tokens.local_enabled,
            "localFullTokenConfigured": !tokens.local.is_empty(),
            "localFullTokenPreview": mask_token(tokens.local, 10),
            "clientSnippets": tokens.masked_snippets(&endpoint, &base)?
        }))
    }

    fn rotate_token(&self, ctx: &mut Context, port: u16) -> Result<Value> {
        let mut candidate = ctx.config.clone();
        candidate["mcp_token"] = generate(false)?;
        ctx.save_settings(candidate)?;
        self.record_admin("token_rotated", "standard");
        let (base, endpoint) = admin_urls(port);
        let token = ctx.config["mcp_token"].as_str().unwrap_or_default();
        let token_configured = !token.is_empty();
        Ok(json!({
            "ok": true,
            "tokenConfigured": token_configured,
            "tokenPreview": mask_token(token, 6),
            "endpoint": endpoint,
            "restApiBase": base,
            "clientSnippets": snippets(&endpoint, &base, placeholder(token_configured), "")?
        }))
    }

    fn config_response(&self, ctx: &Context, port: u16) -> Result<Value> {
        let cfg = &ctx.config;
        let (base, endpoint) = admin_urls(port);
        let tokens = Tokens::from_config(cfg);
        let masked_snippets = tokens.masked_snippets(&endpoint, &base)?;
        let mut result = json!({
            "enabled":cfg["mcp_enabled"]==true,"restApiEnabled":cfg["rest_api_enabled"]==true,"allowWrite":cfg["mcp_allow_write"]==true,
            "r18ImportEnabled":cfg["r18_import_enabled"]==true,"mcpR18Mode":"off","mcpR18SessionActive":false,"mcpR18Persistent":false,
            "localFullTokenEnabled":tokens.local_enabled,
            "localFullTokenConfigured":!tokens.local.is_empty(),
            "localFullTokenPreview":mask_token(tokens.local, 10),
            "allowedOrigins":cfg["allowed_origins"],
            "sensitiveKeywords":cfg["sensitive_keywords"],"endpoint":endpoint,"restApiBase":base,
            "tokenConfigured":!tokens.standard.is_empty(),
            "tokenPreview":mask_token(tokens.standard, 6)
        });
        result["clientSnippets"] = masked_snippets;
        Ok(result)
    }

    fn add_status(
        &self,
        result: &mut Value,
        ctx: &Context,
        native: &Manager,
        port: u16,
    ) -> Result<()> {
        let logs = self.recent(50);
        result["openapiUrl"] = json!(format!("http://127.0.0.1:{port}/api/mcp/openapi"));
        result["allowNativePlugins"] = json!(ctx.config["allow_native_plugins"] == true);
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
        let r18_recent = logs.iter().filter(|l| l["r18Blocked"] == true).count();
        result["auditStats"] = json!({"totalRecent":logs.len(),"r18BlockedRecent":r18_recent});
        result["auditLogs"] = Value::Array(logs);
        Ok(())
    }
}
