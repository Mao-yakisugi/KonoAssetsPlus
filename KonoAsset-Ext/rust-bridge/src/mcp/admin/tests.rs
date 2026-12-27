use super::super::*;
use super::approval::{
    LOCAL_FULL_APPROVAL_FILE, PARENT_APPROVAL_SECRET, approval_canonical_message, hmac_sha256,
    verify_and_consume_local_full_approval_at_now,
    verify_and_consume_local_full_approval_with_secret_and_remover,
};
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
