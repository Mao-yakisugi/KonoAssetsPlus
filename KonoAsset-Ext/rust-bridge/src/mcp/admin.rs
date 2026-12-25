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
const APPROVAL_SECRET_ENV: &str = "KAP_APPROVAL_SECRET";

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
    let secret = std::env::var(APPROVAL_SECRET_ENV).unwrap_or_default();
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
    remove_fn(&consumed).context(
        "ネイティブ承認チケットの安全な破棄に失敗したため承認を拒否しました",
    )?;
    let raw = read_res.context("ネイティブ承認チケットの読み取りに失敗しました")?;
    let ticket: Value =
        serde_json::from_slice(&raw).context("承認チケットの形式が不正です")?;
    let expected = ticket["token"].as_str().unwrap_or_default().trim();
    let issued_at = ticket["issuedAt"]
        .as_i64()
        .context("承認チケットの issuedAt が不正です")?;
    let expires_at = ticket["expiresAt"]
        .as_i64()
        .context("承認チケットの expiresAt が不正です")?;
    let mac_hex = ticket["mac"].as_str().unwrap_or_default().trim();
    let provided_mac = decode_hex_32(mac_hex)
        .context("ネイティブ承認チケットの署名が欠落または不正です")?;
    let expected_mac = hmac_sha256(
        secret.as_bytes(),
        approval_canonical_message(expected, issued_at, expires_at).as_bytes(),
    );
    ensure!(
        bool::from(provided_mac.ct_eq(&expected_mac)),
        "ネイティブ承認チケットの署名検証に失敗しました"
    );
    let now = chrono::Utc::now().timestamp();
    ensure!(
        issued_at <= expires_at && expires_at >= now,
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

impl Audit {
    pub(super) fn recent(&self, n: usize) -> Vec<Value> {
        self.logs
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
            Ok(Some(v)) if v["ok"] == false && v["errorCode"].is_string() => {
                respond(StatusCode::BAD_REQUEST, v)
            }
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
        let Some(raw_subpath) = parts.uri.path().strip_prefix("/api/mcp/") else {
            return Ok(None);
        };
        let path = raw_subpath.strip_suffix('/').unwrap_or(raw_subpath);
        let mut candidate = ctx.config.clone();
        match (path, body) {
            ("openapi", None) => return Ok(Some(openapi(&base))),
            ("audit", None) => {
                let n = form_urlencoded::parse(parts.uri.query().unwrap_or_default().as_bytes())
                    .find(|(key, _)| key == "limit")
                    .and_then(|(_, v)| v.parse::<i64>().ok())
                    .unwrap_or(50);
                let logs = self.recent(if n == 0 { 50 } else { n.clamp(1, 100) as usize });
                let r18_count = logs.iter().filter(|l| l["r18Blocked"] == true).count();
                return Ok(Some(
                    json!({"ok":true,"total":logs.len(),"r18BlockedCount":r18_count,"logs":logs}),
                ));
            }
            ("audit/clear", Some(_)) => {
                let count = self.clear_with_trail();
                return Ok(Some(json!({"ok":true,"cleared":count,"trailRecorded":true})));
            }
            ("kill-switch", Some(_)) => {
                native.stop_all();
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
                self.record(
                    "system",
                    "kill_switch",
                    StatusCode::OK,
                    "internal",
                    "rotate_tokens=true",
                    false,
                );
                return Ok(Some(
                    json!({"ok":true,"enabled":false,"restApiEnabled":false,"allowWrite":false,
                    "mcpR18Mode":"off","localFullTokenEnabled":false,"requireAuthToken":true,
                    "allowedOrigins":[],"allowedExtensionIds":[],"trustedNativeReadonlyTools":[],
                    "rotatedTokens":true,"rotatedApiToken":true}),
                ));
            }
            ("r18", Some(b)) => {
                if !(b["mode"].is_null()
                    || b["mode"]
                        .as_str()
                        .is_some_and(|v| v.trim().eq_ignore_ascii_case("off")))
                {
                    return Ok(Some(json!({
                        "ok": false,
                        "errorCode": "mcp_r18_locked_safe_mode",
                        "error": "安全モードでは制限を解除できません"
                    })));
                }
                candidate["mcp_r18_allow_persistent"] = false.into();
                ctx.save_settings(candidate)?;
                return Ok(Some(
                    json!({"ok":true,"mode":"off","sessionActive":false,"persistent":false}),
                ));
            }
            ("config", Some(b)) => configure(&mut candidate, b)?,
            ("local-token", Some(b)) => {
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
                    self.record(
                        "system",
                        if enabled_now {
                            "local_token_enabled"
                        } else {
                            "local_token_disabled"
                        },
                        StatusCode::OK,
                        "internal",
                        "local_full",
                        false,
                    );
                }
                if rotated_local {
                    self.record(
                        "system",
                        "local_token_rotated",
                        StatusCode::OK,
                        "internal",
                        "local_full",
                        false,
                    );
                }
                let cfg = &ctx.config;
                let local_enabled = cfg["mcp_local_full_token_enabled"] == true;
                let local = if local_enabled {
                    cfg["mcp_local_full_token"].as_str().unwrap_or_default()
                } else {
                    ""
                };
                let token_configured = !cfg["mcp_token"].as_str().unwrap_or_default().is_empty();
                let local_configured = local_enabled && !local.is_empty();
                let masked_snippets = snippets(
                    &endpoint,
                    &base,
                    if token_configured {
                        REDACTED_TOKEN_PLACEHOLDER
                    } else {
                        ""
                    },
                    if local_configured {
                        REDACTED_TOKEN_PLACEHOLDER
                    } else {
                        ""
                    },
                )?;
                return Ok(Some(json!({
                    "ok": true,
                    "localFullTokenEnabled": local_enabled,
                    "localFullTokenConfigured": local_configured,
                    "localFullTokenPreview": mask_token(local, 10),
                    "clientSnippets": masked_snippets
                })));
            }
            ("token/rotate", Some(_)) => {
                candidate["mcp_token"] = generate(false)?;
                ctx.save_settings(candidate)?;
                self.record(
                    "system",
                    "token_rotated",
                    StatusCode::OK,
                    "internal",
                    "standard",
                    false,
                );
                let token = ctx.config["mcp_token"].as_str().unwrap_or_default();
                let token_configured = !token.is_empty();
                let masked_snippets = snippets(
                    &endpoint,
                    &base,
                    if token_configured {
                        REDACTED_TOKEN_PLACEHOLDER
                    } else {
                        ""
                    },
                    "",
                )?;
                return Ok(Some(json!({
                    "ok": true,
                    "tokenConfigured": token_configured,
                    "tokenPreview": mask_token(token, 6),
                    "endpoint": endpoint,
                    "restApiBase": base,
                    "clientSnippets": masked_snippets
                })));
            }
            ("token/reveal", Some(_)) => {
                let token = ctx.config["mcp_token"].as_str().unwrap_or_default();
                ensure!(!token.is_empty(), "MCP token is not configured");
                let revealed_snippets = snippets(&endpoint, &base, token, "")?;
                self.record(
                    "system",
                    "token_revealed",
                    StatusCode::OK,
                    "internal",
                    "standard",
                    false,
                );
                return Ok(Some(json!({
                    "ok": true,
                    "token": token,
                    "endpoint": endpoint,
                    "restApiBase": base,
                    "clientSnippets": revealed_snippets
                })));
            }
            ("local-token/reveal", Some(_)) => {
                let local_enabled = ctx.config["mcp_local_full_token_enabled"] == true;
                let local = if local_enabled {
                    ctx.config["mcp_local_full_token"].as_str().unwrap_or_default()
                } else {
                    ""
                };
                ensure!(
                    local_enabled && !local.is_empty(),
                    "Local-LLM Full Access Token is not enabled"
                );
                let token_configured = !ctx.config["mcp_token"]
                    .as_str()
                    .unwrap_or_default()
                    .is_empty();
                let masked_token = if token_configured {
                    REDACTED_TOKEN_PLACEHOLDER
                } else {
                    ""
                };
                let revealed_snippets = snippets(&endpoint, &base, masked_token, local)?;
                self.record(
                    "system",
                    "local_token_revealed",
                    StatusCode::OK,
                    "internal",
                    "local_full",
                    false,
                );
                return Ok(Some(json!({
                    "ok": true,
                    "localFullTokenEnabled": true,
                    "localFullToken": local,
                    "clientSnippets": revealed_snippets
                })));
            }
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
        // 通常レスポンス (/api/mcp/status, /api/mcp/config) では平文トークンを返さずマスク/設定済みフラグのみ返す。
        let token_configured = !token.is_empty();
        let local_configured = local_enabled && !local.is_empty();
        let masked_snippets = snippets(
            &endpoint,
            &base,
            if token_configured { REDACTED_TOKEN_PLACEHOLDER } else { "" },
            if local_configured { REDACTED_TOKEN_PLACEHOLDER } else { "" },
        )?;
        let mut result = json!({
            "enabled":cfg["mcp_enabled"]==true,"restApiEnabled":cfg["rest_api_enabled"]==true,"allowWrite":cfg["mcp_allow_write"]==true,
            "r18ImportEnabled":cfg["r18_import_enabled"]==true,"mcpR18Mode":"off","mcpR18SessionActive":false,"mcpR18Persistent":false,
            "localFullTokenEnabled":local_enabled,
            "localFullTokenConfigured":local_configured,
            "localFullTokenPreview":mask_token(local, 10),
            "allowedOrigins":cfg["allowed_origins"],
            "sensitiveKeywords":cfg["sensitive_keywords"],"endpoint":endpoint,"restApiBase":base,
            "tokenConfigured":token_configured,
            "tokenPreview":mask_token(token, 6)
        });
        result["clientSnippets"] = masked_snippets;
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
            let r18_recent = logs.iter().filter(|l| l["r18Blocked"] == true).count();
            result["auditStats"] = json!({"totalRecent":logs.len(),"r18BlockedRecent":r18_recent});
            result["auditLogs"] = Value::Array(logs);
        } else {
            result["ok"] = true.into();
        }
        Ok(Some(result))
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
    fn kill_switch_respects_explicit_rotate_tokens_false() -> Result<()> {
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

    struct ApprovalSecretGuard(Option<std::ffi::OsString>);
    impl Drop for ApprovalSecretGuard {
        fn drop(&mut self) {
            unsafe {
                match &self.0 {
                    Some(prev) => std::env::set_var(APPROVAL_SECRET_ENV, prev),
                    None => std::env::remove_var(APPROVAL_SECRET_ENV),
                }
            }
        }
    }

    fn set_test_approval_secret(secret: &str) -> ApprovalSecretGuard {
        let guard = ApprovalSecretGuard(std::env::var_os(APPROVAL_SECRET_ENV));
        unsafe {
            std::env::set_var(APPROVAL_SECRET_ENV, secret);
        }
        guard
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
        let new_local = ctx.config["mcp_local_full_token"].as_str().unwrap().to_owned();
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
        assert!(rot["clientSnippets"].to_string().contains(REDACTED_TOKEN_PLACEHOLDER));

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
    fn local_full_activation_requires_signed_native_approval_ticket_and_fails_closed() -> Result<()> {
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
            |_| Err(std::io::Error::new(std::io::ErrorKind::PermissionDenied, "locked")),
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
