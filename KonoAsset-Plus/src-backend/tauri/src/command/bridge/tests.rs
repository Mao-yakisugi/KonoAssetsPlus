use super::http::{encode_base64, parse_http_response, resolve_verified_bridge_port};
use super::*;

#[test]
fn validates_paths_methods_and_headers() {
    assert!(validate_bridge_request_path("/api/assets?limit=10").is_ok());
    assert!(validate_bridge_request_path("/locales/ja.json").is_ok());
    assert!(validate_bridge_request_path("/api/health").is_ok());
    assert!(validate_bridge_request_path("/health").is_err());
    assert!(validate_bridge_request("/api/config", "GET").is_ok());
    assert!(validate_bridge_request("/api/config", "POST").is_ok());
    for bad in [
        "",
        "//evil.com",
        "/api/../x",
        "http://127.0.0.1/api/x",
        "/api/x\r\nH: v",
        "/other",
        "/api/unknown-endpoint",
    ] {
        assert!(validate_bridge_request_path(bad).is_err(), "{bad}");
    }
    assert_eq!(validate_bridge_method(Some("post")).unwrap(), "POST");
    assert!(validate_bridge_method(Some("DELETE")).is_err());
    assert!(validate_bridge_method(Some("TRACE")).is_err());

    let mut hdrs = std::collections::HashMap::new();
    hdrs.insert("X-KonoAsset-Library-Id".to_string(), "lib-1".to_string());
    hdrs.insert("X-KonoAsset-Token".to_string(), "spoofed".to_string());
    hdrs.insert("Authorization".to_string(), "Bearer secret".to_string());
    hdrs.insert(
        "X-KonoAsset-Approval-Token".to_string(),
        "ticket".to_string(),
    );
    hdrs.insert("Host".to_string(), "evil.example".to_string());
    let cleaned = sanitize_request_headers(Some(hdrs)).unwrap();
    assert_eq!(
        cleaned,
        vec![("x-konoasset-library-id".to_string(), "lib-1".to_string())]
    );

    let mut bad_hdrs = std::collections::HashMap::new();
    bad_hdrs.insert(
        "Content-Type".to_string(),
        "text/plain\r\nX-Inject: 1".to_string(),
    );
    assert!(sanitize_request_headers(Some(bad_hdrs)).is_err());
}

#[test]
fn parses_content_length_chunked_and_binary_base64() {
    let cl =
        b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 7\r\n\r\n{\"a\":1}";
    let r1 = parse_http_response(cl).unwrap();
    assert_eq!(r1.status, 200);
    assert_eq!(r1.content_type.as_deref(), Some("application/json"));
    assert_eq!(r1.body_base64, encode_base64(b"{\"a\":1}"));

    let ch = b"HTTP/1.1 201 Created\r\nTransfer-Encoding: chunked\r\n\r\n4;e=1\r\nWiki\r\n5\r\npedia\r\n0\r\n\r\n";
    let r2 = parse_http_response(ch).unwrap();
    assert_eq!(r2.status, 201);
    assert_eq!(r2.body_base64, encode_base64(b"Wikipedia"));

    let png = b"HTTP/1.1 200 OK\r\nContent-Type: image/png\r\nContent-Length: 4\r\n\r\n\x89PNG";
    let r3 = parse_http_response(png).unwrap();
    assert_eq!(r3.body_base64, encode_base64(b"\x89PNG"));
}

#[test]
fn f02_iframe_handshake_uses_exchange_code_without_master_token_or_eval() {
    let nonce = "a1b2c3d4e5f60718293a4b5c6d7e8f90";
    assert_eq!(validate_iframe_handshake_nonce(nonce).unwrap(), nonce);
    for bad_nonce in ["", "short", "has space 1234567890", "bad!char@1234567890"] {
        assert!(
            validate_iframe_handshake_nonce(bad_nonce).is_err(),
            "expected invalid nonce to be rejected: {bad_nonce}"
        );
    }

    let ok_resp = LocalBridgeFetchResponse {
        status: 200,
        content_type: Some("application/json".to_string()),
        body_base64: encode_base64(br#"{"ok":true,"code":"ephemeral_code_123"}"#),
    };
    assert_eq!(
        parse_dashboard_exchange_code(&ok_resp).unwrap().as_deref(),
        Some("ephemeral_code_123")
    );
    let err_resp = LocalBridgeFetchResponse {
        status: 401,
        content_type: Some("application/json".to_string()),
        body_base64: encode_base64(br#"{"error":"unauthorized"}"#),
    };
    assert_eq!(parse_dashboard_exchange_code(&err_resp).unwrap(), None);

    let origin = concat!("http", "://127.0.0.1:18321");
    for tail in [
        "/",
        "/?lang=ja",
        "/dashboard.html",
        "/dashboard.html?lang=en#top",
    ] {
        let allowed = format!("{origin}{tail}");
        assert!(
            is_allowed_iframe_auth_url(&allowed, origin),
            "expected allowed dashboard iframe URL: {allowed}"
        );
    }
    for tail in [
        "/plugin-frame",
        "/plugin-frame?id=demo",
        "/api/plugins/demo/ui/index.html",
        "/dashboard.html/extra",
        "//dashboard.html",
        "/extension-setup-guide.html",
    ] {
        let denied = format!("{origin}{tail}");
        assert!(
            !is_allowed_iframe_auth_url(&denied, origin),
            "expected denied iframe URL: {denied}"
        );
    }
}

#[test]
fn native_confirmation_gate_fails_closed() {
    assert!(ensure_native_confirmation(true, "MCP token reveal").is_ok());
    assert!(ensure_native_confirmation(false, "MCP token reveal").is_err());
    assert!(ensure_native_confirmation(false, "MCP kill switch").is_err());
    for action in [
        "Native plugin policy update",
        "Plugin installation",
        "MCP configuration update",
        "Migration import",
        "Unity projects save",
        "Unity asset send",
        "Unity outfit send",
    ] {
        assert!(ensure_native_confirmation(false, action).is_err(), "{action}");
    }
}

#[test]
fn unverified_listener_is_rejected_fail_closed() {
    assert!(resolve_verified_bridge_port(None).is_err());
    assert!(resolve_verified_bridge_port(Some(0)).is_err());
    assert!(resolve_verified_bridge_port(Some(80)).is_err());
    assert_eq!(resolve_verified_bridge_port(Some(18325)).unwrap(), 18325);
}

#[test]
fn f01_privileged_paths_and_bypass_variants_are_blocked_from_generic_proxy() {
    for blocked in [
        "/api/mcp/token/reveal",
        "/api/mcp/token/reveal?foo=1",
        "/api/mcp/token/reveal/",
        "/api/mcp/token/rotate",
        "/api/mcp/token/rotate/",
        "/api/mcp/local-token",
        "/api/mcp/local-token/reveal",
        "/api/mcp/local-token/reveal/",
        "/api/mcp/kill-switch",
        "/api/mcp/kill-switch?force=1",
        "/api/mcp/config",
        "/API/MCP/CONFIG",
        "/api/mcp/config/",
        "/api//mcp/config",
        "/api/mcp/%63onfig",
        "/api/mcp/r18",
        "/api/mcp/audit/clear",
        "/api/plugins/native-policy",
        "/API/PLUGINS/NATIVE-POLICY/",
        "/api/plugins/%6eative-policy",
        "/api/plugins/install/zip",
        "/api/plugins/install/files",
        "/api/plugins/install/folder",
        "/api/plugins/bundled/install",
        "/api/plugins/demo/approve",
        "/api/plugins/demo/APPROVE/",
        "/api/plugins/demo/%61pprove",
        "/api/plugins/demo/toggle",
        "/api/plugins/demo/TOGGLE/",
        "/api/plugins/demo/%74oggle",
        "/api/plugins/demo/uninstall",
        "/api/plugins/demo/UNINSTALL/",
        "/api/plugins/demo/%75ninstall",
        "/api/plugins/demo/purge-storage",
        "/api/plugins/demo/PURGE-STORAGE/",
        "/api/plugins/demo/%70urge-storage",
        "/api/migration/import",
        "/API/MIGRATION/IMPORT/",
        "/api/migration/export",
        "/API/MIGRATION/EXPORT/",
        "/api/migration/%65xport",
        "/api/dashboard-session/issue",
        "/api/dashboard-session/exchange",
        "/api/v1/status",
        "/api/v1/assets",
        "/API/V1/STATUS",
        "/mcp",
        "/API/MCP/TOKEN/REVEAL",
        "/api//mcp/token/reveal",
        "/api/mcp/token/%72eveal",
        "/api/mcp/%2e%2e/mcp/kill-switch",
        "/api/mcp/token/reveal%2fextra",
        "/api/mcp/token\\reveal",
        "/api/mcp/token/reveal/extra",
    ] {
        assert!(
            validate_bridge_request(blocked, "GET").is_err()
                && validate_bridge_request(blocked, "POST").is_err(),
            "expected privileged path to be blocked: {blocked}"
        );
    }

    assert!(
        validate_generic_proxy_config_post_body(Some(r#"{"ui_lang":"ja","ui_theme":"dark"}"#))
            .is_ok()
    );
    let exported =
        include_str!("../../../../../../shared/bridge_security/fixtures/user_settings.json");
    validate_generic_proxy_config_post_body(Some(exported)).unwrap();
    for key in [
        "unity_hotkey",
        "unity_hotkey_enabled",
        "allow_native_plugins",
        "api_token",
        "require_auth_token",
        "allow_write_while_running",
        "allowed_origins",
        "mcp_enabled",
        "mcp_local_full_token_enabled",
        "watch_dirs",
        "unity_projects",
        "konoasset_data_dir",
        "plugin_data_dir",
    ] {
        let payload = format!(r#"{{"ui_lang":"ja","{key}":true}}"#);
        assert!(
            validate_generic_proxy_config_post_body(Some(&payload)).is_err(),
            "POST /api/config via generic proxy must block {key}"
        );
    }
    assert!(validate_generic_proxy_config_post_body(None).is_err());
    assert!(validate_generic_proxy_config_post_body(Some("not-json")).is_err());

    let plugins_resp = LocalBridgeFetchResponse {
        status: 200,
        content_type: Some("application/json".to_string()),
        body_base64: encode_base64(
            serde_json::json!({"plugins":[
                {"id":"sb","runtime":"sandbox","contentHash":format!("sha256:{}", "a".repeat(64))},
                {"id":"unverified","runtime":"sandbox"},
                {"id":"nat","runtime":"native"}
            ]})
            .to_string()
            .as_bytes(),
        ),
    };
    assert_eq!(
        sandbox_hash(&plugins_resp, "sb"),
        Some(format!("sha256:{}", "a".repeat(64)))
    );
    for id in ["nat", "unknown-id", "unverified"] {
        assert!(sandbox_hash(&plugins_resp, id).is_none());
    }

    assert_eq!(
        resolve_mcp_reveal_path("read_only").unwrap(),
        "/api/mcp/token/reveal"
    );
    assert_eq!(
        resolve_mcp_reveal_path("local_full").unwrap(),
        "/api/mcp/local-token/reveal"
    );
    for bad_kind in ["", "local", "remote", "mcp", "../kill-switch"] {
        assert!(
            resolve_mcp_reveal_path(bad_kind).is_err(),
            "expected invalid reveal kind to be rejected: {bad_kind}"
        );
    }
}

#[test]
fn f01_manage_mcp_local_token_rejects_simultaneous_enable_and_rotate() {
    assert_eq!(
        classify_mcp_local_token_action(true, false).unwrap(),
        McpLocalTokenConfirmation::EnableWithApproval
    );
    assert_eq!(
        classify_mcp_local_token_action(false, true).unwrap(),
        McpLocalTokenConfirmation::ConfirmAction("再生成")
    );
    assert_eq!(
        classify_mcp_local_token_action(false, false).unwrap(),
        McpLocalTokenConfirmation::ConfirmAction("無効化")
    );
    assert!(
        classify_mcp_local_token_action(true, true).is_err(),
        "simultaneous enabled=true and rotate=true must be rejected"
    );
}

#[test]
fn m02_bulk_update_body_enforces_field_allowlist_and_batch_limit() {
    assert!(validate_generic_proxy_bulk_update_body(Some(
        r#"{"assetIds":["a1","a2"],"category":"Hair","addTags":["cute"],"dryRun":true,"allowIfRunning":false}"#
    ))
    .is_ok());
    // Unknown field rejected
    assert!(
        validate_generic_proxy_bulk_update_body(Some(r#"{"assetIds":["a1"],"unexpectedField":1}"#))
            .is_err()
    );
    // allowIfRunning=true rejected via generic proxy
    assert!(
        validate_generic_proxy_bulk_update_body(Some(
            r#"{"assetIds":["a1"],"allowIfRunning":true}"#
        ))
        .is_err()
    );
    // Empty assetIds rejected
    assert!(validate_generic_proxy_bulk_update_body(Some(r#"{"assetIds":[]}"#)).is_err());
    // Batch size > 100 rejected
    let too_many: Vec<String> = (0..=MAX_PROXY_BULK_UPDATE_ASSETS)
        .map(|i| format!("asset-{i}"))
        .collect();
    let over_payload = serde_json::json!({ "assetIds": too_many }).to_string();
    assert!(validate_generic_proxy_bulk_update_body(Some(&over_payload)).is_err());
}

#[test]
fn find06_os_open_and_unity_endpoints_blocked_from_generic_proxy_and_rate_limited() {
    for path in [
        "/api/plugins/open-folder",
        "/api/extension/open-folder",
        "/api/extension/open-guide",
        "/api/plugins/demo-plugin/open-folder",
        "/api/unity/projects",
        "/api/unity/send",
        "/api/outfits/outfit-1/send-unity",
    ] {
        assert!(
            validate_bridge_request(path, "POST").is_err(),
            "expected {path} to be blocked from generic proxy"
        );
    }
    assert_eq!(sanitize_guide_lang(Some("en")), "en");
    assert_eq!(sanitize_guide_lang(Some("zh-TW")), "zh-TW");
    assert_eq!(sanitize_guide_lang(Some("evil&url=1")), "ja");
    assert!(validate_outfit_id("outfit_1-a.b").is_ok());
    for bad_id in ["", ".", "..", "../x", "a/b", "a%2fb"] {
        assert!(
            validate_outfit_id(bad_id).is_err(),
            "bad outfit_id: {bad_id}"
        );
    }

    let mut state: Option<std::time::Instant> = None;
    let t0 = std::time::Instant::now();
    assert!(check_os_open_rate_limit_at(&mut state, t0, OS_OPEN_MIN_INTERVAL).is_ok());
    assert!(
        check_os_open_rate_limit_at(
            &mut state,
            t0 + std::time::Duration::from_millis(500),
            OS_OPEN_MIN_INTERVAL
        )
        .is_err()
    );
    assert!(
        check_os_open_rate_limit_at(
            &mut state,
            t0 + std::time::Duration::from_millis(1000),
            OS_OPEN_MIN_INTERVAL
        )
        .is_ok()
    );
}

#[test]
fn plugin_id_is_checked_before_native_confirmation() {
    for id in [
        "x", "Aa", "aB", "a.b", "_a", "-a", "con", "nul", "prn", "aux",
    ] {
        assert!(validate_plugin_id(id).is_err(), "{id}");
    }
    for prefix in ["com", "lpt"] {
        for digit in 0..=9 {
            assert!(validate_plugin_id(&format!("{prefix}{digit}")).is_err());
        }
    }
    assert!(validate_plugin_id(&"a".repeat(50)).is_err());
    assert!(validate_plugin_id(&"a".repeat(49)).is_ok());
    for id in ["0a", "a_", "a-", "com10", "lpt0-extra"] {
        assert_eq!(validate_plugin_id(id).unwrap(), id);
    }
}

#[test]
fn proxy_rejects_privileged_subtrees_and_reserved_plugin_ids() {
    for blocked in [
        "/api/mcp/token/reveal",
        "/api/mcp/token/rotate",
        "/api/mcp/local-token",
        "/api/mcp/local-token/reveal",
        "/api/mcp/kill-switch",
        "/api/mcp/config",
        "/api/mcp/r18",
        "/api/mcp/audit/clear",
        "/api/plugins/native-policy",
        "/api/plugins/install",
        "/api/plugins/bundled/install",
        "/api/plugins/open-folder",
        "/api/extension/open-folder",
        "/api/extension/open-guide",
        "/api/unity/projects",
        "/api/unity/send",
        "/api/migration/import",
        "/api/migration/export",
        "/api/dashboard-session",
        "/api/v1",
        "/mcp",
    ] {
        for method in ["GET", "POST"] {
            for suffix in ["", "/", "/storage", "/media/a", "/files/a", "/stop"] {
                let path = format!("{blocked}{suffix}");
                assert!(
                    validate_bridge_request(&path, method).is_err(),
                    "{method} {path}"
                );
            }
        }
    }
    for id in ["%69nstall", "NATIVE-POLICY", "open-%66older"] {
        let path = format!("/api/plugins/{id}/media/slot?x=1");
        for method in ["GET", "POST"] {
            assert!(
                validate_bridge_request(&path, method).is_err(),
                "{method} {path}"
            );
        }
    }
}

#[test]
fn proxy_routes_enforce_body_policy_after_decoding() {
    let (_, config) = validate_bridge_request("/api/%63onfig/?test", "POST").unwrap();
    for key in [
        "allowed_origins",
        "allowed_extension_ids",
        "allow_native_plugins",
        "require_auth_token",
        "allow_write_while_running",
        "api_token",
        "mcp_enabled",
        "rest_api_enabled",
        "mcp_token",
        "mcp_allow_write",
        "mcp_local_full_token_enabled",
        "mcp_local_full_token",
        "mcp_r18_allow_persistent",
        "mcp_trusted_native_readonly_tools",
        "konoasset_data_dir",
        "plugin_data_dir",
        "share_original",
        "watch_dirs",
        "unity_projects",
        "port",
        "host",
        "future_sensitive_key",
    ] {
        let body = format!(r#"{{"ui_lang":"ja","{key}":true}}"#);
        assert!(config.validate(Some(&body)).is_err(), "{key}");
    }
    let (_, bulk) = validate_bridge_request("/api/assets/bulk-%75pdate/", "POST").unwrap();
    assert!(bulk.validate(Some("{}")).is_err());
    for (method, path) in [
        ("GET", "/api/plugins/demo/files/a/b"),
        ("GET", "/api/plugins/demo/logs"),
        ("POST", "/api/plugins/demo/media/slot/delete"),
        ("GET", "/api/assets/asset/thumbnail"),
    ] {
        assert!(
            validate_bridge_request(path, method).is_ok(),
            "{method} {path}"
        );
    }
}

#[test]
fn dedicated_admin_commands_are_not_available_to_generic_proxy() {
    for path in [
        "/api/mcp/status",
        "/api/migration/preview",
        "/api/plugins/demo/stop",
        "/API/MCP/%73TATUS/?query",
        "/api/migration/%70review",
        "/api/plugins/demo/%73top/",
    ] {
        for method in ["GET", "POST"] {
            assert!(
                validate_bridge_request(path, method).is_err(),
                "{method} {path}"
            );
        }
    }
    for id in ["", ".", "..", "a/stop", "a%2Fstop", "x?y", "a\r\nInjected"] {
        assert!(validate_plugin_id(id).is_err());
    }
    assert!(validate_preview_body(r#"{"bundle":{}}"#).is_ok());
    assert!(validate_preview_body(r#"{"bundleJson":"{}"}"#).is_ok());
    for invalid in [
        "",
        "[]",
        "{}",
        r#"{"bundle":null}"#,
        r#"{"bundleJson":"[]"}"#,
    ] {
        assert!(validate_preview_body(invalid).is_err(), "{invalid}");
    }
    let too_large = " ".repeat(16 * 1024 * 1024) + r#"{"bundle":{}}"#;
    assert!(validate_preview_body(&too_large).is_err());
}

#[test]
fn rejected_proxy_input_is_not_reflected_in_errors() {
    let value = "kap_dash_input";
    let payload = format!(r#"{{"{value}":true}}"#);
    for error in [
        validate_bridge_request(&format!("/{value}"), "GET").unwrap_err(),
        validate_generic_proxy_config_post_body(Some(&payload)).unwrap_err(),
        validate_generic_proxy_bulk_update_body(Some(&payload)).unwrap_err(),
        validate_bridge_method(Some(value)).unwrap_err(),
    ] {
        assert!(!error.to_ascii_lowercase().contains(value));
    }
}

#[test]
fn http_rejects_bad_chunk_boundaries_and_reserved_port() {
    for body in ["1\r\nx!!0\r\n\r\n", "ffffffffffffffed\r\n"] {
        let response = format!("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n{body}");
        assert!(parse_http_response(response.as_bytes()).is_err());
    }
    assert!(
        resolve_verified_bridge_port(Some(crate::bridge_types::ports::RESERVED_TEST_PORT)).is_err()
    );
}

#[test]
fn mcp_config_rejects_untrusted_keys_and_values_before_confirmation() {
    use serde_json::json;
    for invalid in [
        json!({}),
        json!([]),
        json!({"allowWrite\n":true}),
        json!({"mcp_allow_write":true}),
        json!({"enabled":"false"}),
        json!({"allowWrite":null}),
        json!({"restApiEnabled":1}),
        json!({"sensitiveKeywords":[true]}),
        json!({"sensitiveKeywords":["a\nb"]}),
        json!({"allowedOrigins":["https://example.invalid"]}),
        json!({"allowedOrigins":["http://localhost:3000/path"]}),
        json!({"sensitiveKeywords":["\u{202e}test"]}),
        json!({"sensitiveKeywords":["a".repeat(513)]}),
    ] {
        assert!(mcp_config_summary(&invalid).is_err(), "{invalid}");
    }
    let summary = mcp_config_summary(&json!({
        "enabled":true,"allowWrite":true,"r18ImportEnabled":false,"restApiEnabled":false,
        "allowedOrigins":["http://localhost:3000"],"sensitiveKeywords":["sample"]
    }))
    .unwrap();
    for change in [
        "mcp_enabled=true",
        "mcp_allow_write=true",
        "r18_import_enabled=false",
        "rest_api_enabled=false",
        r#"allowedOrigins=["http://localhost:3000"]"#,
        r#"sensitiveKeywords=["sample"]"#,
    ] {
        assert!(summary.contains(change), "{change}");
    }
}

#[test]
fn mcp_safe_mode_cannot_be_unlocked_by_ipc() {
    assert_eq!(super::mcp::validate_mcp_r18_mode("off").unwrap(), "off");
    for mode in ["session", "persistent", "", "unknown"] {
        assert_eq!(
            super::mcp::validate_mcp_r18_mode(mode).unwrap_err(),
            "mcp_r18_locked_safe_mode"
        );
    }
}

#[test]
fn proxy_routes_allow_asset_boxes_and_unity_toggle_with_strict_methods() {
    for (method, path) in [
        ("GET", "/api/boxes"),
        ("POST", "/api/boxes/create"),
        ("POST", "/api/boxes/move"),
        ("POST", "/api/boxes/import-share"),
        ("POST", "/api/boxes/import-share/preview"),
        ("POST", "/api/boxes/box-1"),
        ("POST", "/api/boxes/box-1/delete"),
        ("POST", "/api/boxes/box-1/clear"),
        ("POST", "/api/boxes/box-1/assets/add"),
        ("POST", "/api/boxes/box-1/assets/remove"),
        ("POST", "/api/boxes/box-1/share"),
        ("POST", "/api/boxes/box-1/shared-items/rematch"),
        ("POST", "/api/boxes/box-1/shared-items/item-42/delete"),
        ("POST", "/api/assets/asset-1/boxes"),
        ("POST", "/api/shortcuts/toggle-unity"),
    ] {
        assert!(
            validate_bridge_request(path, method).is_ok(),
            "expected allowed route: {method} {path}"
        );
    }

    // メソッド不一致・未許可サブパス・トラバーサルは拒否を維持
    for (method, path) in [
        ("POST", "/api/boxes"),
        ("GET", "/api/boxes/create"),
        ("GET", "/api/boxes/box-1"),
        ("GET", "/api/boxes/box-1/delete"),
        ("GET", "/api/assets/asset-1/boxes"),
        ("GET", "/api/shortcuts/toggle-unity"),
        ("POST", "/api/boxes/box-1/unknown"),
        ("POST", "/api/boxes/box-1/shared-items//delete"),
        ("POST", "/api/boxes/../mcp/config"),
    ] {
        assert!(
            validate_bridge_request(path, method).is_err(),
            "expected rejected route: {method} {path}"
        );
    }
}
