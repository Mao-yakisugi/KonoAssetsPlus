use super::{
    Audit, Context, ENDPOINTS, Manager, Parts, Response, StatusCode, VERSION, Value, error, json,
    respond, tools,
};
use anyhow::{Context as _, Result, ensure};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use sha2::{Digest, Sha256};
use std::{fs, path::Path};
use subtle::ConstantTimeEq;

const REDACTED_TOKEN_PLACEHOLDER: &str = "<REVEAL_OR_ROTATE_TOKEN>";
const LOCAL_FULL_APPROVAL_FILE: &str = ".local_full_approval.json";
const LOCAL_FULL_APPROVAL_MAX_LIFETIME_SECS: i64 = 65;
const LOCAL_FULL_APPROVAL_MAX_FUTURE_SKEW_SECS: i64 = 5;

static PARENT_APPROVAL_SECRET: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

pub(crate) fn set_parent_approval_secret(secret: String) -> bool {
    let trimmed = secret.trim();
    if trimmed.is_empty() || trimmed.contains(['\r', '\n']) {
        return false;
    }
    let mut slot = PARENT_APPROVAL_SECRET
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if slot.is_some() {
        return false;
    }
    *slot = Some(trimmed.to_owned());
    true
}

fn get_parent_approval_secret() -> String {
    PARENT_APPROVAL_SECRET
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
        .unwrap_or_default()
}

fn hmac_sha256(key: &[u8], msg: &[u8]) -> [u8; 32] {
    const BLOCK_SIZE: usize = 64;
    let mut key_block = [0u8; BLOCK_SIZE];
    if key.len() > BLOCK_SIZE {
        let digest = Sha256::digest(key);
        key_block[..32].copy_from_slice(&digest);
    } else {
        key_block[..key.len()].copy_from_slice(key);
    }
    let mut o_key_pad = [0x5cu8; BLOCK_SIZE];
    let mut i_key_pad = [0x36u8; BLOCK_SIZE];
    for i in 0..BLOCK_SIZE {
        o_key_pad[i] ^= key_block[i];
        i_key_pad[i] ^= key_block[i];
    }
    let mut inner = Sha256::new();
    inner.update(i_key_pad);
    inner.update(msg);
    let inner_hash = inner.finalize();

    let mut outer = Sha256::new();
    outer.update(o_key_pad);
    outer.update(inner_hash);
    let out = outer.finalize();
    let mut result = [0u8; 32];
    result.copy_from_slice(&out);
    result
}

fn decode_hex_32(hex: &str) -> Option<[u8; 32]> {
    if hex.len() != 64 {
        return None;
    }
    let mut out = [0u8; 32];
    let bytes = hex.as_bytes();
    for i in 0..32 {
        let hi = (bytes[i * 2] as char).to_digit(16)?;
        let lo = (bytes[i * 2 + 1] as char).to_digit(16)?;
        out[i] = ((hi << 4) | lo) as u8;
    }
    Some(out)
}

fn approval_canonical_message(token: &str, issued_at: i64, expires_at: i64) -> String {
    format!("v1:{token}:{issued_at}:{expires_at}")
}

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

fn openapi(base: &str) -> Value {
    let mut spec: Value =
        serde_json::from_str(include_str!("openapi.json")).unwrap_or_else(|_| json!({}));
    spec["info"]["version"] = json!(VERSION);
    spec["servers"][0]["url"] = json!(base);
    spec
}

fn mask_token(token: &str, prefix_len: usize) -> String {
    if token.is_empty() {
        return String::new();
    }
    let chars: Vec<char> = token.chars().collect();
    if chars.len() <= prefix_len + 4 {
        return "••••••••".to_owned();
    }
    let head: String = chars.iter().take(prefix_len).collect();
    let tail: String = chars.iter().skip(chars.len() - 4).collect();
    format!("{head}••••••••{tail}")
}

fn verify_and_consume_local_full_approval(plugin_dir: &Path, supplied: &str) -> Result<()> {
    let secret = get_parent_approval_secret();
    verify_and_consume_local_full_approval_with_secret_and_remover(
        plugin_dir,
        supplied,
        &secret,
        |p| fs::remove_file(p),
    )
}

fn verify_and_consume_local_full_approval_with_secret_and_remover<F>(
    plugin_dir: &Path,
    supplied: &str,
    secret: &str,
    remove_fn: F,
) -> Result<()>
where
    F: FnOnce(&Path) -> std::io::Result<()>,
{
    verify_and_consume_local_full_approval_at_now(
        plugin_dir,
        supplied,
        secret,
        chrono::Utc::now().timestamp(),
        remove_fn,
    )
}

fn verify_and_consume_local_full_approval_at_now<F>(
    plugin_dir: &Path,
    supplied: &str,
    secret: &str,
    now: i64,
    remove_fn: F,
) -> Result<()>
where
    F: FnOnce(&Path) -> std::io::Result<()>,
{
    let supplied = supplied.trim();
    ensure!(
        !supplied.is_empty(),
        "Tauri 本体のネイティブ確認ダイアログによる承認が必要です (approvalToken required)"
    );
    let secret = secret.trim();
    ensure!(
        !secret.is_empty(),
        "Tauri 親プロセスからの起動時シークレットが設定されていないため承認できません"
    );
    let path = plugin_dir.join(LOCAL_FULL_APPROVAL_FILE);
    let consumed = plugin_dir.join(format!(
        "{LOCAL_FULL_APPROVAL_FILE}.consumed.{}",
        uuid::Uuid::new_v4().simple()
    ));
    // 読み取り前に一意な消費済み名へ原子的に rename し、失敗時は fail-closed で拒否する。
    fs::rename(&path, &consumed).context(
        "Tauri 本体のネイティブ承認チケットが見つからないか、既に消費済みです。KonoAsset+Plus 本体画面から操作してください",
    )?;
    let read_res = fs::read(&consumed);
    // 消費済みファイルの削除に失敗した場合も fail-closed で承認を拒否する。
    remove_fn(&consumed)
        .context("ネイティブ承認チケットの安全な破棄に失敗したため承認を拒否しました")?;
    let raw = read_res.context("ネイティブ承認チケットの読み取りに失敗しました")?;
    let ticket: Value = serde_json::from_slice(&raw).context("承認チケットの形式が不正です")?;
    let expected = ticket["token"].as_str().unwrap_or_default().trim();
    let issued_at = ticket["issuedAt"]
        .as_i64()
        .context("承認チケットの issuedAt が不正です")?;
    let expires_at = ticket["expiresAt"]
        .as_i64()
        .context("承認チケットの expiresAt が不正です")?;
    let mac_hex = ticket["mac"].as_str().unwrap_or_default().trim();
    let provided_mac =
        decode_hex_32(mac_hex).context("ネイティブ承認チケットの署名が欠落または不正です")?;
    let expected_mac = hmac_sha256(
        secret.as_bytes(),
        approval_canonical_message(expected, issued_at, expires_at).as_bytes(),
    );
    ensure!(
        bool::from(provided_mac.ct_eq(&expected_mac)),
        "ネイティブ承認チケットの署名検証に失敗しました"
    );
    ensure!(
        issued_at <= expires_at,
        "ネイティブ承認チケットの時刻範囲が不正です"
    );
    ensure!(
        expires_at.saturating_sub(issued_at) <= LOCAL_FULL_APPROVAL_MAX_LIFETIME_SECS,
        "ネイティブ承認チケットの有効期間が上限を超えています"
    );
    ensure!(
        issued_at <= now.saturating_add(LOCAL_FULL_APPROVAL_MAX_FUTURE_SKEW_SECS),
        "ネイティブ承認チケットの発行時刻が不正（未来時刻）です"
    );
    ensure!(
        expires_at >= now,
        "ネイティブ承認チケットの有効期限が切れました。再度お試しください"
    );
    let matches = !expected.is_empty()
        && bool::from(
            Sha256::digest(supplied.as_bytes()).ct_eq(&Sha256::digest(expected.as_bytes())),
        );
    ensure!(matches, "ネイティブ承認チケットが一致しません");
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::TEST_ROOT_LOCK;
    use std::fs;

    struct TestRootGuard(Option<std::ffi::OsString>);
    impl Drop for TestRootGuard {
        fn drop(&mut self) {
            unsafe {
                match &self.0 {
                    Some(prev) => std::env::set_var("KONOASSET_TEST_ROOT", prev),
                    None => std::env::remove_var("KONOASSET_TEST_ROOT"),
                }
            }
        }
    }

    fn make_ctx(dir: &tempfile::TempDir) -> Result<(TestRootGuard, Context)> {
        let guard = TestRootGuard(std::env::var_os("KONOASSET_TEST_ROOT"));
        unsafe {
            std::env::set_var("KONOASSET_TEST_ROOT", dir.path());
        }
        let lib = dir.path().join("test_konoasset_data");
        let plugin = dir.path().join("plugin_data_test");
        fs::create_dir_all(lib.join("metadata"))?;
        fs::create_dir_all(&plugin)?;
        let cfg_path = dir.path().join("config.json");
        fs::write(
            &cfg_path,
            serde_json::to_vec_pretty(&json!({
                "konoasset_data_dir": lib,
                "plugin_data_dir": plugin,
                "port": 18322,
                "watch_dirs": [],
                "unity_projects": [],
                "mcp_enabled": true,
                "rest_api_enabled": true,
                "mcp_allow_write": true,
                "mcp_r18_allow_persistent": true,
                "mcp_local_full_token_enabled": true,
                "allow_native_plugins": true,
                "allowed_origins": ["http://localhost:3000"],
                "allowed_extension_ids": ["abcdefghijklmnop"],
                "mcp_token": "old-mcp-token",
                "mcp_local_full_token": "kap_local_old-full",
                "api_token": "old-api-token"
            }))?,
        )?;
        Ok((guard, Context::open(cfg_path)?))
    }

    #[test]
    fn audit_limit_and_clear_are_applied_once() -> Result<()> {
        let _lock = TEST_ROOT_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let dir = tempfile::tempdir()?;
        let (_guard, mut ctx) = make_ctx(&dir)?;
        let audit = Audit::default();
        let native = Manager::new(18322);
        audit.record_admin("first", "");
        audit.record_admin("second", "");
        for (limit, total) in [("-1", 1), ("0", 2), ("1", 1), ("bad", 2)] {
            let parts = axum::http::Request::get(format!("/api/mcp/audit/?limit={limit}"))
                .body(())?
                .into_parts()
                .0;
            let result = audit
                .management(&mut ctx, &native, 18322, &parts, None)?
                .unwrap();
            assert_eq!(result["total"], total);
            assert_eq!(result["logs"][0]["action"], "second");
        }
        let parts = axum::http::Request::post("/api/mcp/audit/clear")
            .body(())?
            .into_parts()
            .0;
        let result = audit
            .management(&mut ctx, &native, 18322, &parts, Some(&json!({})))?
            .unwrap();
        assert_eq!(result, json!({"ok":true,"cleared":2,"trailRecorded":true}));
        assert_eq!(audit.recent(100).len(), 1);
        Ok(())
    }

    fn kill_switch_parts() -> Parts {
        axum::http::Request::builder()
            .method("POST")
            .uri("/api/mcp/kill-switch")
            .body(())
            .unwrap()
            .into_parts()
            .0
    }

    #[test]
    fn kill_switch_clears_extension_ids_and_rotates_tokens_by_default() -> Result<()> {
        let _lock = TEST_ROOT_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let dir = tempfile::tempdir()?;
        let (_guard, mut ctx) = make_ctx(&dir)?;
        ctx.config["require_auth_token"] = json!(false);
        assert_eq!(
            ctx.config["allowed_extension_ids"],
            json!(["abcdefghijklmnop"])
        );
        assert_eq!(
            ctx.config["allowed_origins"],
            json!([concat!("http", "://localhost:3000")])
        );
        let audit = Audit::default();
        let native = Manager::new(18322);
        let parts = kill_switch_parts();

        let res = audit
            .management(&mut ctx, &native, 18322, &parts, Some(&json!({})))?
            .expect("kill-switch response");

        assert_eq!(res["ok"], true);
        assert_eq!(res["requireAuthToken"], true);
        assert_eq!(res["allowedOrigins"], json!([]));
        assert_eq!(res["allowedExtensionIds"], json!([]));
        assert_eq!(res["rotatedTokens"], true);
        assert_eq!(res["rotatedApiToken"], true);

        assert_eq!(ctx.config["require_auth_token"], true);
        assert_eq!(ctx.config["allowed_origins"], json!([]));
        assert_eq!(ctx.config["allowed_extension_ids"], json!([]));
        assert_ne!(ctx.config["mcp_token"], "old-mcp-token");
        assert_ne!(ctx.config["mcp_local_full_token"], "kap_local_old-full");
        assert_ne!(ctx.config["api_token"], "old-api-token");
        Ok(())
    }

    #[test]
    fn kill_switch_always_rotates_all_tokens_even_when_false_requested() -> Result<()> {
        let _lock = TEST_ROOT_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let dir = tempfile::tempdir()?;
        let (_guard, mut ctx) = make_ctx(&dir)?;
        assert_eq!(
            ctx.config["allowed_extension_ids"],
            json!(["abcdefghijklmnop"])
        );
        assert_eq!(
            ctx.config["allowed_origins"],
            json!(["http://localhost:3000"])
        );
        ctx.config["mcp_local_full_token"] = json!("kap_local_old-full");
        let audit = Audit::default();
        let native = Manager::new(18322);
        let parts = kill_switch_parts();

        let res = audit
            .management(
                &mut ctx,
                &native,
                18322,
                &parts,
                Some(&json!({"rotateTokens": false})),
            )?
            .expect("kill-switch response");

        // rotateTokens: false が渡されても常に全トークンが強制ローテーションされる
        assert_eq!(res["rotatedTokens"], true);
        assert_eq!(res["rotatedApiToken"], true);
        assert_eq!(ctx.config["allowed_origins"], json!([]));
        assert_eq!(ctx.config["allowed_extension_ids"], json!([]));
        assert_ne!(ctx.config["mcp_token"], "old-mcp-token");
        assert_ne!(ctx.config["api_token"], "old-api-token");
        assert_ne!(ctx.config["mcp_local_full_token"], "kap_local_old-full");
        Ok(())
    }

    #[test]
    fn enabling_mcp_does_not_implicitly_enable_rest_api() -> Result<()> {
        let mut cfg = json!({
            "mcp_enabled": false,
            "rest_api_enabled": false,
            "mcp_token": "existing-token"
        });
        configure(&mut cfg, &json!({"enabled": true}))?;
        assert_eq!(cfg["mcp_enabled"], true);
        assert_eq!(cfg["rest_api_enabled"], false);

        configure(&mut cfg, &json!({"restApiEnabled": true}))?;
        assert_eq!(cfg["rest_api_enabled"], true);
        Ok(())
    }

    fn write_signed_ticket(
        plugin_dir: &Path,
        token: &str,
        issued_at: i64,
        expires_at: i64,
        secret: &str,
    ) -> Result<std::path::PathBuf> {
        let mac = hmac_sha256(
            secret.as_bytes(),
            approval_canonical_message(token, issued_at, expires_at).as_bytes(),
        );
        let mut mac_hex = String::with_capacity(64);
        for b in mac {
            mac_hex.push_str(&format!("{b:02x}"));
        }
        let ticket_path = plugin_dir.join(LOCAL_FULL_APPROVAL_FILE);
        fs::write(
            &ticket_path,
            serde_json::to_vec(&json!({
                "token": token,
                "issuedAt": issued_at,
                "expiresAt": expires_at,
                "mac": mac_hex
            }))?,
        )?;
        Ok(ticket_path)
    }

    struct ApprovalSecretGuard(Option<String>);
    impl Drop for ApprovalSecretGuard {
        fn drop(&mut self) {
            let mut slot = PARENT_APPROVAL_SECRET
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            *slot = self.0.take();
        }
    }

    fn set_test_approval_secret(secret: &str) -> ApprovalSecretGuard {
        let mut slot = PARENT_APPROVAL_SECRET
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let prev = slot.replace(secret.to_owned());
        ApprovalSecretGuard(prev)
    }

    fn clear_test_approval_secret() -> ApprovalSecretGuard {
        let mut slot = PARENT_APPROVAL_SECRET
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let prev = slot.take();
        ApprovalSecretGuard(prev)
    }

    #[test]
    fn allowed_origins_validation_enforces_loopback_http_and_https_and_rejects_wildcards() {
        let valid_cases = [
            concat!("http", "://localhost:3000"),
            concat!("http", "://127.0.0.1:8080"),
            concat!("http", "://[::1]:3000"),
            concat!("https", "://localhost:8443"),
            concat!("https", "://127.0.0.1:8443"),
            concat!("https", "://[::1]:8443"),
            concat!("chrome-extension", "://abcdefghijklmnop"),
            concat!("moz-extension", "://1234-abcd"),
            concat!("tauri", "://localhost"),
        ];
        for valid in valid_cases {
            assert!(
                crate::config::validate_allowed_origin(valid).is_ok(),
                "expected valid origin: {valid}"
            );
        }
        let invalid_cases = [
            concat!("http", "://app.test"),
            concat!("http", "://192.168.1.10:3000"),
            concat!("https", "://app.test"),
            concat!("https", "://sub.app.test:8443"),
            concat!("https", "://*.app.test"),
            concat!("http", "://localhost:3000/path"),
            concat!("https", "://localhost:8443?a=1"),
            concat!("https", "://localhost:8443#frag"),
            concat!("https", "://user@localhost:8443"),
            "javascript:alert(1)",
            concat!("tauri", "://evil.test"),
            concat!("chrome-extension", "://abc:1234"),
        ];
        for invalid in invalid_cases {
            assert!(
                crate::config::validate_allowed_origin(invalid).is_err(),
                "expected invalid origin to be rejected: {invalid}"
            );
        }
    }

    #[test]
    fn status_and_config_redact_plaintext_tokens_until_reveal() -> Result<()> {
        let _lock = TEST_ROOT_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let dir = tempfile::tempdir()?;
        let (_guard, mut ctx) = make_ctx(&dir)?;
        let audit = Audit::default();
        let native = Manager::new(18322);
        let status_parts = axum::http::Request::builder()
            .method("GET")
            .uri("/api/mcp/status")
            .body(())
            .unwrap()
            .into_parts()
            .0;
        let st = audit
            .management(&mut ctx, &native, 18322, &status_parts, None)?
            .unwrap();
        assert!(st.get("token").is_none());
        assert!(st.get("localFullToken").is_none());
        assert_eq!(st["tokenConfigured"], true);
        assert_eq!(st["localFullTokenConfigured"], true);
        assert!(!st.to_string().contains("old-mcp-token"));
        assert!(!st.to_string().contains("kap_local_old-full"));

        let reveal_parts = axum::http::Request::builder()
            .method("POST")
            .uri("/api/mcp/token/reveal")
            .body(())
            .unwrap()
            .into_parts()
            .0;
        let rev = audit
            .management(&mut ctx, &native, 18322, &reveal_parts, Some(&json!({})))?
            .unwrap();
        assert_eq!(rev["token"], "old-mcp-token");
        Ok(())
    }

    #[test]
    fn local_token_noop_and_rotate_do_not_expose_plaintext_and_write_audit_logs() -> Result<()> {
        let _lock = TEST_ROOT_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let dir = tempfile::tempdir()?;
        let (_guard, mut ctx) = make_ctx(&dir)?;
        let plugin_dir = crate::config::plugin(&ctx.config);
        let audit = Audit::open(&plugin_dir);
        let native = Manager::new(18322);

        let local_parts = axum::http::Request::builder()
            .method("POST")
            .uri("/api/mcp/local-token")
            .body(())
            .unwrap()
            .into_parts()
            .0;
        // 既に mcp_local_full_token_enabled == true の状態への no-op リクエストで平文トークンが返らないこと
        let noop = audit
            .management(&mut ctx, &native, 18322, &local_parts, Some(&json!({})))?
            .unwrap();
        assert_eq!(noop["ok"], true);
        assert!(noop.get("localFullToken").is_none());
        let noop_str = noop.to_string();
        assert!(!noop_str.contains("old-mcp-token"));
        assert!(!noop_str.contains("kap_local_old-full"));

        // local-token ローテーションも平文を返さず監査ログを記録すること
        let local_rot = audit
            .management(
                &mut ctx,
                &native,
                18322,
                &local_parts,
                Some(&json!({"rotate": true})),
            )?
            .unwrap();
        let new_local = ctx.config["mcp_local_full_token"]
            .as_str()
            .unwrap()
            .to_owned();
        assert_ne!(new_local, "kap_local_old-full");
        assert!(local_rot.get("localFullToken").is_none());
        assert!(!local_rot.to_string().contains(&new_local));
        assert!(!local_rot.to_string().contains("old-mcp-token"));

        // token/rotate は監査ログを確実に記録し、平文トークンを返却しないこと
        let rotate_parts = axum::http::Request::builder()
            .method("POST")
            .uri("/api/mcp/token/rotate")
            .body(())
            .unwrap()
            .into_parts()
            .0;
        let rot = audit
            .management(&mut ctx, &native, 18322, &rotate_parts, Some(&json!({})))?
            .unwrap();
        let new_token = ctx.config["mcp_token"].as_str().unwrap().to_owned();
        assert_eq!(rot["ok"], true);
        assert_ne!(new_token, "old-mcp-token");
        assert!(rot.get("token").is_none());
        assert!(!rot.to_string().contains(&new_token));
        assert!(!rot.to_string().contains("old-mcp-token"));
        assert!(
            rot["clientSnippets"]
                .to_string()
                .contains(REDACTED_TOKEN_PLACEHOLDER)
        );

        // 平文取得は token/reveal 経由に一本化され、token_revealed 監査ログが記録されること
        let reveal_parts = axum::http::Request::builder()
            .method("POST")
            .uri("/api/mcp/token/reveal")
            .body(())
            .unwrap()
            .into_parts()
            .0;
        let rev = audit
            .management(&mut ctx, &native, 18322, &reveal_parts, Some(&json!({})))?
            .unwrap();
        assert_eq!(rev["ok"], true);
        assert_eq!(rev["token"], new_token);

        let audit_text = fs::read_to_string(plugin_dir.join("mcp_audit.jsonl"))?;
        assert!(audit_text.contains("\"local_token_rotated\""));
        assert!(audit_text.contains("\"token_rotated\""));
        assert!(audit_text.contains("\"token_revealed\""));
        Ok(())
    }

    #[test]
    fn local_full_activation_requires_signed_native_approval_ticket_and_fails_closed() -> Result<()>
    {
        let _lock = TEST_ROOT_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let dir = tempfile::tempdir()?;
        let (_guard, mut ctx) = make_ctx(&dir)?;
        let _secret_guard = set_test_approval_secret("parent-launch-secret-test-0123456789");
        ctx.config["mcp_local_full_token_enabled"] = json!(false);
        let plugin_dir = crate::config::plugin(&ctx.config);
        let audit = Audit::open(&plugin_dir);
        let native = Manager::new(18322);
        let parts = axum::http::Request::builder()
            .method("POST")
            .uri("/api/mcp/local-token")
            .body(())
            .unwrap()
            .into_parts()
            .0;

        // acknowledgedWarning のみでは有効化できない
        assert!(
            audit
                .management(
                    &mut ctx,
                    &native,
                    18322,
                    &parts,
                    Some(&json!({"enabled": true, "acknowledgedWarning": true}))
                )
                .is_err()
        );

        let now = chrono::Utc::now().timestamp();
        // 署名改ざんされたチケットは拒否され、消費済みとして残らない
        let bad_path = write_signed_ticket(
            &plugin_dir,
            "tampered-ticket",
            now,
            now + 60,
            "wrong-secret",
        )?;
        assert!(
            audit
                .management(
                    &mut ctx,
                    &native,
                    18322,
                    &parts,
                    Some(&json!({
                        "enabled": true,
                        "acknowledgedWarning": true,
                        "approvalToken": "tampered-ticket"
                    }))
                )
                .is_err()
        );
        assert!(!bad_path.exists());

        // 削除不能時は fail-closed で承認を拒否する
        let fail_del_path = write_signed_ticket(
            &plugin_dir,
            "undeletable-ticket",
            now,
            now + 60,
            "parent-launch-secret-test-0123456789",
        )?;
        let fail_del = verify_and_consume_local_full_approval_with_secret_and_remover(
            &plugin_dir,
            "undeletable-ticket",
            "parent-launch-secret-test-0123456789",
            |_| {
                Err(std::io::Error::new(
                    std::io::ErrorKind::PermissionDenied,
                    "locked",
                ))
            },
        );
        assert!(fail_del.is_err());
        assert!(!fail_del_path.exists());

        // 有効な署名付きワンタイム承認チケットがあれば 1 回だけ成功し、リプレイは拒否される
        let ticket_path = write_signed_ticket(
            &plugin_dir,
            "native-approved-ticket-123",
            now,
            now + 60,
            "parent-launch-secret-test-0123456789",
        )?;
        let ok = audit
            .management(
                &mut ctx,
                &native,
                18322,
                &parts,
                Some(&json!({
                    "enabled": true,
                    "acknowledgedWarning": true,
                    "approvalToken": "native-approved-ticket-123"
                })),
            )?
            .unwrap();
        assert_eq!(ok["localFullTokenEnabled"], true);
        assert!(ok.get("localFullToken").is_none());
        assert!(!ticket_path.exists());

        // 無効化後に同じチケットをリプレイしても拒否される
        ctx.config["mcp_local_full_token_enabled"] = json!(false);
        assert!(
            audit
                .management(
                    &mut ctx,
                    &native,
                    18322,
                    &parts,
                    Some(&json!({
                        "enabled": true,
                        "acknowledgedWarning": true,
                        "approvalToken": "native-approved-ticket-123"
                    }))
                )
                .is_err()
        );
        Ok(())
    }

    #[test]
    fn approval_ticket_enforces_lifetime_cap_and_future_skew_boundaries() -> Result<()> {
        let _lock = TEST_ROOT_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let dir = tempfile::tempdir()?;
        let plugin_dir = dir.path();
        let secret = "boundary-test-secret-0123456789";
        let now: i64 = 1_750_000_000;

        // 寿命上限ちょうど 65 秒は許可
        write_signed_ticket(plugin_dir, "tok-life-65", now, now + 65, secret)?;
        assert!(
            verify_and_consume_local_full_approval_at_now(
                plugin_dir,
                "tok-life-65",
                secret,
                now,
                |p| fs::remove_file(p),
            )
            .is_ok()
        );

        // 寿命上限超過 66 秒は拒否
        write_signed_ticket(plugin_dir, "tok-life-66", now, now + 66, secret)?;
        assert!(
            verify_and_consume_local_full_approval_at_now(
                plugin_dir,
                "tok-life-66",
                secret,
                now,
                |p| fs::remove_file(p),
            )
            .is_err()
        );

        // 未来時刻ちょうど now + 5 秒は許可（寿命 60 秒 <= 65 秒）
        write_signed_ticket(plugin_dir, "tok-future-5", now + 5, now + 65, secret)?;
        assert!(
            verify_and_consume_local_full_approval_at_now(
                plugin_dir,
                "tok-future-5",
                secret,
                now,
                |p| fs::remove_file(p),
            )
            .is_ok()
        );

        // 未来時刻超過 now + 6 秒は拒否
        write_signed_ticket(plugin_dir, "tok-future-6", now + 6, now + 66, secret)?;
        assert!(
            verify_and_consume_local_full_approval_at_now(
                plugin_dir,
                "tok-future-6",
                secret,
                now,
                |p| fs::remove_file(p),
            )
            .is_err()
        );

        // 期限切れ (expires_at == now - 1) および逆転 (issued_at > expires_at) は拒否
        write_signed_ticket(plugin_dir, "tok-expired", now - 60, now - 1, secret)?;
        assert!(
            verify_and_consume_local_full_approval_at_now(
                plugin_dir,
                "tok-expired",
                secret,
                now,
                |p| fs::remove_file(p),
            )
            .is_err()
        );
        write_signed_ticket(plugin_dir, "tok-reversed", now + 2, now + 1, secret)?;
        assert!(
            verify_and_consume_local_full_approval_at_now(
                plugin_dir,
                "tok-reversed",
                secret,
                now,
                |p| fs::remove_file(p),
            )
            .is_err()
        );
        Ok(())
    }

    #[test]
    fn approval_verification_ignores_env_var_fallback() -> Result<()> {
        let _lock = TEST_ROOT_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let dir = tempfile::tempdir()?;
        let plugin_dir = dir.path();
        let _cleared = clear_test_approval_secret();
        let prev_env = std::env::var_os("KAP_APPROVAL_SECRET");
        let secret = "env-only-secret-must-be-ignored";
        unsafe {
            std::env::set_var("KAP_APPROVAL_SECRET", secret);
        }
        let now = chrono::Utc::now().timestamp();
        write_signed_ticket(plugin_dir, "tok-env-only", now, now + 60, secret)?;
        let res = verify_and_consume_local_full_approval(plugin_dir, "tok-env-only");
        unsafe {
            match prev_env {
                Some(v) => std::env::set_var("KAP_APPROVAL_SECRET", v),
                None => std::env::remove_var("KAP_APPROVAL_SECRET"),
            }
        }
        assert!(res.is_err(), "env var fallback must not be accepted");
        Ok(())
    }

    #[test]
    fn trusted_native_readonly_tools_persists_and_cleared_by_kill_switch() -> Result<()> {
        let _lock = TEST_ROOT_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let dir = tempfile::tempdir()?;
        let (_guard, mut ctx) = make_ctx(&dir)?;
        let cfg_path = dir.path().join("config.json");

        let mut updated = ctx.config.clone();
        updated["mcp_trusted_native_readonly_tools"] = json!(["plugin.demo.inspect"]);
        ctx.save_settings(updated)?;

        let mut reopened = Context::open(cfg_path.clone())?;
        assert_eq!(
            reopened.config["mcp_trusted_native_readonly_tools"],
            json!(["plugin.demo.inspect"])
        );

        let audit = Audit::default();
        let native = Manager::new(18322);
        let parts = kill_switch_parts();
        let resp = audit
            .management(&mut reopened, &native, 18322, &parts, Some(&json!({})))?
            .expect("kill-switch response");
        assert_eq!(resp["trustedNativeReadonlyTools"], json!([]));

        let reloaded = Context::open(cfg_path)?;
        assert_eq!(
            reloaded.config["mcp_trusted_native_readonly_tools"],
            json!([])
        );
        Ok(())
    }

    #[test]
    fn reveal_local_token_redacts_standard_mcp_token_and_logs_audit() -> Result<()> {
        let _lock = TEST_ROOT_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let dir = tempfile::tempdir()?;
        let (_guard, mut ctx) = make_ctx(&dir)?;
        let plugin_dir = crate::config::plugin(&ctx.config);
        let audit = Audit::open(&plugin_dir);
        let native = Manager::new(18322);
        let parts = axum::http::Request::builder()
            .method("POST")
            .uri("/api/mcp/local-token/reveal")
            .body(())
            .unwrap()
            .into_parts()
            .0;

        let resp = audit
            .management(&mut ctx, &native, 18322, &parts, Some(&json!({})))?
            .expect("reveal response");
        assert_eq!(resp["localFullToken"], "kap_local_old-full");

        let serialized = serde_json::to_string(&resp)?;
        assert!(serialized.contains(REDACTED_TOKEN_PLACEHOLDER));
        assert!(!serialized.contains("old-mcp-token"));

        let audit_text = fs::read_to_string(plugin_dir.join("mcp_audit.jsonl"))?;
        assert!(audit_text.contains("\"local_token_revealed\""));
        assert!(audit_text.contains("\"local_full\""));
        Ok(())
    }
}
