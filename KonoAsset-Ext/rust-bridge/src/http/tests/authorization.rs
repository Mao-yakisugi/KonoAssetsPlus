use super::sessions::DASHBOARD_SESSION_PREFIX;
use super::*;

#[test]
fn host_is_loopback_and_api_token_is_default_enabled() {
    let default_policy = Policy::new(&json!({"api_token":"secret"}), 18321, false);
    let disabled_policy = Policy::new(
        &json!({"api_token":"secret","require_auth_token":false}),
        18321,
        false,
    );
    let enabled_policy = Policy::new(
        &json!({"api_token":"secret","require_auth_token":true}),
        18321,
        false,
    );
    for host in ["LOCALHOST:18321", "127.0.0.1:18321", "[::1]:18321"] {
        let req = parts(host, "/api/stats");
        assert!(default_policy.authorize(&req, "").is_err());
        assert!(default_policy.authorize(&req, "null").is_err());
        assert_eq!(
            disabled_policy.authorize(&req, "").unwrap_err().0,
            StatusCode::UNAUTHORIZED
        );
        assert!(disabled_policy.authorize(&req, "null").is_err());

        let mut strict = parts(host, "/api/stats");
        assert!(enabled_policy.authorize(&strict, "").is_err());
        strict
            .headers
            .insert(TOKEN, HeaderValue::from_static("secre"));
        assert!(enabled_policy.authorize(&strict, "").is_err());
        strict
            .headers
            .insert(TOKEN, HeaderValue::from_static("secret"));
        assert!(default_policy.authorize(&strict, "").is_ok());
        assert!(enabled_policy.authorize(&strict, "").is_ok());
        assert!(enabled_policy.authorize(&strict, "null").is_err());
    }
    for host in ["localhost.example", "localhost@evil.test", "[::2]"] {
        assert!(
            default_policy
                .authorize(&parts(host, "/api/health"), "")
                .is_err()
        );
        assert!(
            enabled_policy
                .authorize(&parts(host, "/api/health"), "")
                .is_err()
        );
    }
}

#[test]
fn sensitive_endpoints_always_require_token_and_extension_origins_require_allowlist_and_token() {
    let disabled_policy = Policy::new(
        &json!({
            "api_token": "secret",
            "require_auth_token": false,
            "allowed_extension_ids": ["abcdef"]
        }),
        18321,
        false,
    );
    for req in [
        post_parts("127.0.0.1:18321", "/api/config"),
        parts("127.0.0.1:18321", "/api/mcp/status"),
        post_parts("127.0.0.1:18321", "/api/mcp/config"),
        post_parts("127.0.0.1:18321", "/api/plugins/install/folder"),
        parts("127.0.0.1:18321", "/api/migration/export"),
        post_parts("127.0.0.1:18321", "/api/migration/import"),
    ] {
        assert!(disabled_policy.authorize(&req, "").is_err());
        let mut authed = req;
        authed
            .headers
            .insert(TOKEN, HeaderValue::from_static("secret"));
        assert!(disabled_policy.authorize(&authed, "").is_ok());
    }
    // 同一パスでハンドラーがない GET はマスターでも拒否。
    let mut missing = parts("127.0.0.1:18321", "/api/mcp/config");
    assert_eq!(
        disabled_policy.authorize(&missing, "").unwrap_err().0,
        StatusCode::UNAUTHORIZED
    );
    missing
        .headers
        .insert(TOKEN, HeaderValue::from_static("secret"));
    assert_eq!(
        disabled_policy.authorize(&missing, "").unwrap_err().0,
        StatusCode::NOT_FOUND
    );
    // OpenAPI 定義も通常の読み取りと同様にトークン必須。
    assert!(
        disabled_policy
            .authorize(&parts("127.0.0.1:18321", "/api/mcp/openapi"), "")
            .is_err()
    );

    // 許可リスト外の拡張機能オリジンは /api/health やトークン付きでも拒否 (H-5)
    for unapproved in ["chrome-extension://unknown", "moz-extension://evil"] {
        let health = parts("127.0.0.1:18321", "/api/health");
        assert!(disabled_policy.authorize(&health, unapproved).is_err());
        let mut authed = parts("127.0.0.1:18321", "/api/stats");
        authed
            .headers
            .insert(TOKEN, HeaderValue::from_static("secret"));
        assert!(disabled_policy.authorize(&authed, unapproved).is_err());
        assert!(!disabled_policy.allows_with_headers(
            unapproved,
            &authed.method,
            authed.uri.path(),
            &authed.headers
        ));
    }

    // 許可リストに登録された拡張機能オリジンはトークン必須で許可
    for origin in ["chrome-extension://abcdef", "moz-extension://abcdef"] {
        assert!(!disabled_policy.allows(origin));
        let req = parts("127.0.0.1:18321", "/api/stats");
        assert!(disabled_policy.authorize(&req, origin).is_err());
        assert!(!disabled_policy.allows_with_headers(
            origin,
            &req.method,
            req.uri.path(),
            &req.headers
        ));
        let health = parts("127.0.0.1:18321", "/api/health");
        assert!(disabled_policy.authorize(&health, origin).is_ok());
        let mut authed = parts("127.0.0.1:18321", "/api/stats");
        authed
            .headers
            .insert(TOKEN, HeaderValue::from_static("secret"));
        assert!(disabled_policy.authorize(&authed, origin).is_ok());
        assert!(disabled_policy.allows_with_headers(
            origin,
            &authed.method,
            authed.uri.path(),
            &authed.headers
        ));
    }
    // 不正オリジンはトークンがあっても拒否
    let mut evil = parts("127.0.0.1:18321", "/api/stats");
    evil.headers
        .insert(TOKEN, HeaderValue::from_static("secret"));
    assert!(
        disabled_policy
            .authorize(&evil, "https://evil.example")
            .is_err()
    );
}

#[test]
fn all_mutating_endpoints_require_token_even_when_require_auth_token_is_false() {
    let disabled_policy = Policy::new(
        &json!({"api_token":"secret","require_auth_token":false}),
        18321,
        false,
    );
    for path in [
        "/api/unity/send",
        "/api/downloads/import",
        "/api/assets/bulk-update",
        "/api/extension/open-folder",
    ] {
        let req = post_parts("127.0.0.1:18321", path);
        assert!(
            disabled_policy.authorize(&req, "").is_err(),
            "expected {path} to require token"
        );
        let mut authed = req;
        authed
            .headers
            .insert(TOKEN, HeaderValue::from_static("secret"));
        assert!(
            disabled_policy.authorize(&authed, "").is_ok(),
            "expected {path} with valid token to succeed"
        );
    }
}

#[test]
fn kill_switch_policy_sync_clears_allowed_origins_rotates_api_token_and_syncs_require_token() {
    let loopback_origin = concat!("http", "://localhost:3000");
    let policy = Policy::new(
        &json!({
            "api_token": "old-secret",
            "allowed_origins": [loopback_origin],
            "require_auth_token": false
        }),
        18321,
        false,
    );
    assert!(policy.allows(loopback_origin));
    assert!(
        policy
            .authorize(&parts("127.0.0.1:18321", "/api/stats"), "")
            .is_err()
    );
    assert!(
        policy
            .authorize(&parts("127.0.0.1:18321", "/api/assets"), "")
            .is_err()
    );

    // Simulate post-kill-switch / config sync enabling require_auth_token
    policy.sync_from_config(&json!({
        "api_token": "new-rotated-secret",
        "allowed_origins": [],
        "require_auth_token": true
    }));
    assert!(!policy.allows(loopback_origin));
    assert!(policy.requires_token());
    assert_eq!(
        policy
            .authorize(&parts("127.0.0.1:18321", "/api/stats"), "")
            .unwrap_err()
            .0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        policy
            .authorize(&parts("127.0.0.1:18321", "/api/assets"), "")
            .unwrap_err()
            .0,
        StatusCode::UNAUTHORIZED
    );

    let mut req_old = parts("127.0.0.1:18321", "/api/stats");
    req_old
        .headers
        .insert(TOKEN, HeaderValue::from_static("old-secret"));
    assert_eq!(
        policy.authorize(&req_old, "").unwrap_err().0,
        StatusCode::UNAUTHORIZED
    );

    let mut req_new = parts("127.0.0.1:18321", "/api/stats");
    req_new
        .headers
        .insert(TOKEN, HeaderValue::from_static("new-rotated-secret"));
    assert!(policy.authorize(&req_new, "").is_ok());
}

#[test]
fn policy_rejects_non_loopback_wildcards_and_malformed_allowed_origins() {
    let bad_origins = [
        concat!("https", "://evil.test"),
        concat!("http", "://192.168.1.10:3000"),
        "*",
        concat!("https", "://*.localhost"),
        concat!("http", "://user@localhost:3000"),
        concat!("http", "://localhost:3000/path"),
        concat!("http", "://localhost:3000/"),
        concat!("https", "://localhost:8443?a=1"),
        concat!("https", "://localhost:8443#frag"),
        "javascript:alert(1)",
        concat!("tauri", "://evil.test"),
        concat!("chrome-extension", "://abc:1234"),
        concat!("chrome-extension", "://.."),
    ];
    let mut all_origins: Vec<&str> = bad_origins.to_vec();
    let ok_localhost = concat!("http", "://localhost:3000");
    let ok_v4 = concat!("http", "://127.0.0.1:8080");
    let ok_v6 = concat!("https", "://[::1]:8443");
    let ok_ext = concat!("chrome-extension", "://abcdefghijklmnop");
    all_origins.extend([ok_localhost, ok_v4, ok_v6, ok_ext]);
    let policy = Policy::new(
        &json!({
            "api_token": "secret",
            "allowed_origins": all_origins,
            "allowed_extension_ids": ["..", "bad:1234", "validext123"]
        }),
        18321,
        false,
    );
    for bad in bad_origins {
        assert!(!policy.allows(bad), "Policy::new must reject {bad}");
        assert!(
            !policy.is_allowed_extension_origin(bad),
            "Policy::new extension allowlist must reject {bad}"
        );
    }
    assert!(policy.allows(ok_localhost));
    assert!(policy.allows(ok_v4));
    assert!(policy.allows(ok_v6));
    assert!(policy.is_allowed_extension_origin(ok_ext));
    assert!(policy.is_allowed_extension_origin(concat!("chrome-extension", "://validext123")));
    assert!(!policy.is_allowed_extension_origin(concat!("chrome-extension", "://..")));
    assert!(!policy.is_allowed_extension_origin(concat!("chrome-extension", "://bad:1234")));
}

#[test]
fn kill_switch_endpoint_forces_require_auth_token_and_rejects_unauthenticated_reads() {
    let dir = tempfile::tempdir().unwrap();
    let lib = dir.path().join("konoasset_data");
    let plugin = dir.path().join("plugin_data");
    std::fs::create_dir_all(lib.join("metadata")).unwrap();
    std::fs::create_dir_all(&plugin).unwrap();
    let cfg_path = dir.path().join("config.json");
    std::fs::write(
        &cfg_path,
        serde_json::to_vec_pretty(&json!({
            "konoasset_data_dir": lib,
            "plugin_data_dir": plugin,
            "port": 18321,
            "watch_dirs": [],
            "unity_projects": [],
            "api_token": "initial-token",
            "require_auth_token": false,
            "mcp_enabled": true,
            "rest_api_enabled": true,
            "allowed_origins": [concat!("http", "://localhost:3000")]
        }))
        .unwrap(),
    )
    .unwrap();
    let mut ctx = crate::Context::open(cfg_path).unwrap();
    let policy = Policy::new(&ctx.config, 18321, false);
    assert!(policy.requires_token());
    assert!(
        policy
            .authorize(&parts("127.0.0.1:18321", "/api/stats"), "")
            .is_err()
    );
    assert!(
        policy
            .authorize(&parts("127.0.0.1:18321", "/api/assets"), "")
            .is_err()
    );

    let audit = mcp::Audit::default();
    let native = plugins::native::Manager::new(18321);
    let ks_parts = post_parts("127.0.0.1:18321", "/api/mcp/kill-switch");
    let resp = audit.manage(&mut ctx, &native, 18321, &ks_parts, Some(&json!({})));
    assert!(resp.status().is_success());
    policy.sync_from_config(&ctx.config);

    assert_eq!(ctx.config["require_auth_token"], true);
    assert!(policy.requires_token());
    for path in ["/api/stats", "/api/assets"] {
        let err = policy
            .authorize(&parts("127.0.0.1:18321", path), "")
            .unwrap_err();
        assert_eq!(err.0, StatusCode::UNAUTHORIZED, "expected 401 for {path}");
    }
}

#[test]
fn session_endpoint_is_disabled_for_all_origins() {
    let policy = Policy::new(&json!({"api_token":"secret"}), 18321, false);
    for origin in [
        "",
        concat!("http", "://tauri.localhost"),
        concat!("tauri", "://localhost"),
        concat!("http", "://localhost:1420"),
    ] {
        let mut req = parts("127.0.0.1:18321", "/api/session");
        req.headers
            .insert("sec-fetch-dest", HeaderValue::from_static("empty"));
        assert!(policy.authorize(&req, origin).is_err());
    }
}

#[test]
fn frame_policy_only_trusts_app_origins() {
    let extra_origin = concat!("http", "://localhost:3000");
    let cfg = json!({"allowed_origins":[extra_origin]});
    let req = parts("localhost", "/api/session");
    let dev_origin = concat!("http", "://localhost:1420");
    for dev in [true, false] {
        let policy = Policy::new(&cfg, 5000, dev);
        assert_eq!(policy.frame_policy.contains(dev_origin), dev);
        assert!(policy.authorize(&req, dev_origin).is_err());
        assert!(
            policy
                .authorize(&req, concat!("tauri", "://localhost"))
                .is_err()
        );
        for origin in [concat!("http", "://localhost:5000"), extra_origin] {
            assert!(policy.allows(origin));
            assert!(policy.authorize(&req, origin).is_err());
            assert!(!policy.frame_policy.contains(origin));
        }
        let ext_origin = concat!("chrome-extension", "://test");
        assert!(!policy.allows(ext_origin));
        assert!(policy.authorize(&req, ext_origin).is_err());
        assert!(!policy.frame_policy.contains(ext_origin));
    }
    let test = Policy::new(&json!({"port":18322}), 5000, true);
    assert_eq!(test.frame_policy, "frame-ancestors 'self'");
    assert!(test.allows("http://localhost:5000"));
    for origin in [
        "http://localhost:18322",
        "tauri://localhost",
        dev_origin,
        "moz-extension://test",
    ] {
        assert!(!test.allows(origin));
        assert!(test.authorize(&req, origin).is_err());
    }
}

#[test]
fn connection_view_requires_a_single_nonempty_parameter() {
    assert!(connection_view(Some("view=&view=%63onnection")));
    assert!(!connection_view(Some("view=connection&view=full")));
    assert!(!connection_view(None));
}

#[test]
fn dashboard_html_and_missing_host_are_protected() {
    let policy = Policy::new(
        &json!({"api_token":"secret","require_auth_token":true}),
        18321,
        false,
    );
    // Host ヘッダ欠落は拒否される
    let no_host = Request::builder()
        .uri("/api/health")
        .body(())
        .unwrap()
        .into_parts()
        .0;
    assert!(policy.authorize(&no_host, "").is_err());

    // GET / と GET /dashboard.html は fetch/XHR (Sec-Fetch-Dest: empty)・cross-site・拡張オリジンを拒否
    for path in ["/", "/dashboard.html"] {
        let mut fetch_req = parts("127.0.0.1:18321", path);
        fetch_req
            .headers
            .insert("sec-fetch-dest", HeaderValue::from_static("empty"));
        assert!(policy.authorize(&fetch_req, "").is_err());

        let mut cross_req = parts("127.0.0.1:18321", path);
        cross_req
            .headers
            .insert("sec-fetch-site", HeaderValue::from_static("cross-site"));
        assert!(policy.authorize(&cross_req, "").is_err());

        let ext_req = parts("127.0.0.1:18321", path);
        assert!(
            policy
                .authorize(&ext_req, "chrome-extension://abcdef")
                .is_err()
        );

        // 通常のブラウザナビゲーションや Tauri iframe は許可
        let mut doc_req = parts("127.0.0.1:18321", path);
        doc_req
            .headers
            .insert("sec-fetch-dest", HeaderValue::from_static("document"));
        doc_req
            .headers
            .insert("sec-fetch-site", HeaderValue::from_static("same-origin"));
        assert!(policy.authorize(&doc_req, "").is_ok());

        let mut iframe_req = parts("127.0.0.1:18321", path);
        iframe_req
            .headers
            .insert("sec-fetch-dest", HeaderValue::from_static("iframe"));
        assert!(policy.authorize(&iframe_req, "").is_ok());
    }
}

#[test]
fn sync_from_config_clears_api_token_when_empty() {
    let policy = Policy::new(
        &json!({"api_token":"initial-secret","require_auth_token":true}),
        18321,
        false,
    );
    let mut req_initial = parts("127.0.0.1:18321", "/api/stats");
    req_initial
        .headers
        .insert(TOKEN, HeaderValue::from_static("initial-secret"));
    assert!(policy.authorize(&req_initial, "").is_ok());

    policy.sync_from_config(&json!({"api_token":"","require_auth_token":true}));
    assert_eq!(policy.current_token(), "");
    assert!(policy.authorize(&req_initial, "").is_err());
}

#[test]
fn h01_privileged_endpoints_reject_extensions_and_allowed_origins_with_403() {
    let extra_origin = concat!("http", "://localhost:3000");
    let ext_chrome = concat!("chrome-extension", "://abcdef");
    let ext_moz = concat!("moz-extension", "://abcdef");
    let policy = Policy::new(
        &json!({
            "api_token": "secret",
            "require_auth_token": true,
            "allowed_origins": [extra_origin],
            "allowed_extension_ids": ["abcdef"]
        }),
        18321,
        false,
    );

    let privileged: &[(Method, &str)] = &[
        (Method::POST, "/api/plugins/native-policy"),
        (Method::POST, "/api/plugins//native-policy/"),
        (Method::POST, "/api/plugins/install/files"),
        (Method::POST, "/api/plugins/install/folder"),
        (Method::POST, "/api/plugins/install/zip"),
        (Method::POST, "/api/plugins/bundled/install"),
        (Method::POST, "/api/plugins/demo-plugin/approve"),
        (Method::POST, "/api/plugins/demo-plugin/revoke"),
        (Method::POST, "/api/plugins/demo-plugin/toggle"),
        (Method::POST, "/api/plugins/demo-plugin/stop"),
        (Method::POST, "/api/plugins/demo-plugin/uninstall"),
        (Method::POST, "/api/plugins/demo-plugin/purge-storage"),
        (Method::POST, "/api/plugins/open-folder"),
        (Method::POST, "/api/plugins/demo-plugin/open-folder"),
        (Method::GET, "/api/mcp/status"),
        (Method::POST, "/api/mcp/config"),
        (Method::POST, "/api/mcp/token/reveal"),
        (Method::POST, "/api/mcp//token/reveal/"),
        (Method::POST, "/api/mcp/local-token/reveal"),
        (Method::POST, "/api/mcp/kill-switch"),
        (Method::GET, "/api/migration/export"),
        (Method::POST, "/api/migration/preview"),
        (Method::POST, "/api/migration/import"),
        (Method::POST, "/api/unity/projects"),
        (Method::POST, "/api/unity/send"),
        (Method::POST, "/api/outfits/outfit-1/send-unity"),
        (Method::POST, "/api/extension/open-folder"),
        (Method::POST, "/api/extension/open-guide"),
        (Method::OPTIONS, "/api/mcp/token/reveal"),
        (Method::OPTIONS, "/api/plugins/native-policy"),
    ];

    for (method, path) in privileged {
        for denied_origin in [extra_origin, ext_chrome, ext_moz] {
            let mut req = Request::builder()
                .method(method.clone())
                .uri(*path)
                .header(header::HOST, "127.0.0.1:18321")
                .header(TOKEN, "secret")
                .body(Body::empty())
                .unwrap()
                .into_parts()
                .0;
            let err = policy.authorize(&req, denied_origin).unwrap_err();
            assert_eq!(
                err.0,
                StatusCode::FORBIDDEN,
                "expected 403 for {method} {path} from {denied_origin}"
            );
            assert!(
                !policy.allows_with_headers(denied_origin, method, path, &req.headers),
                "CORS must not allow {denied_origin} on {method} {path}"
            );
            req.headers.remove(TOKEN);
            assert_eq!(
                policy.authorize(&req, denied_origin).unwrap_err().0,
                StatusCode::FORBIDDEN,
                "expected 403 without token for {method} {path} from {denied_origin}"
            );
        }

        for admin_origin in [
            "",
            concat!("tauri", "://localhost"),
            concat!("http", "://tauri.localhost"),
            concat!("https", "://tauri.localhost"),
            concat!("http", "://127.0.0.1:18321"),
            concat!("http", "://localhost:18321"),
        ] {
            let req = Request::builder()
                .method(method.clone())
                .uri(*path)
                .header(header::HOST, "127.0.0.1:18321")
                .header(TOKEN, "secret")
                .body(Body::empty())
                .unwrap()
                .into_parts()
                .0;
            assert!(
                policy.authorize(&req, admin_origin).is_ok(),
                "expected admin origin '{admin_origin}' to be allowed on {method} {path}"
            );
        }
    }

    // /api/mcp/openapi (GET) は除外対象、ブラウザ拡張の通常連携 API も引き続き許可される
    for (method, path) in [
        (Method::GET, "/api/mcp/openapi"),
        (Method::GET, "/api/health"),
        (Method::GET, "/api/stats"),
        (Method::GET, "/api/config"),
        (Method::POST, "/api/config"),
        (Method::POST, "/api/extension/ping"),
        (Method::POST, "/api/downloads/auto-link"),
        (Method::POST, "/api/booth/auto-capture"),
        (Method::POST, "/api/vtyle/register"),
    ] {
        let req = Request::builder()
            .method(method.clone())
            .uri(path)
            .header(header::HOST, "127.0.0.1:18321")
            .header(TOKEN, "secret")
            .body(Body::empty())
            .unwrap()
            .into_parts()
            .0;
        assert!(
            policy.authorize(&req, ext_chrome).is_ok(),
            "expected extension to remain allowed on {method} {path}"
        );
    }
}

#[test]
fn f02_dashboard_session_exchange_is_onetime_and_scoped_away_from_admin_apis() {
    let policy = Policy::new(
        &json!({"api_token":"master-secret","require_auth_token":true}),
        18321,
        false,
    );
    let dash_origin = concat!("http", "://127.0.0.1:18321");
    let ext_origin = concat!("chrome-extension", "://abcdef");

    // Issuing a dashboard exchange code requires master token and local admin origin.
    let issue_no_tok = post_parts("127.0.0.1:18321", "/api/dashboard-session/issue");
    assert_eq!(
        policy.authorize(&issue_no_tok, "").unwrap_err().0,
        StatusCode::UNAUTHORIZED
    );
    let mut issue_master = post_parts("127.0.0.1:18321", "/api/dashboard-session/issue");
    issue_master
        .headers
        .insert(TOKEN, HeaderValue::from_static("master-secret"));
    assert!(policy.authorize(&issue_master, "").is_ok());
    assert_eq!(
        policy.authorize(&issue_master, ext_origin).unwrap_err().0,
        StatusCode::FORBIDDEN
    );

    // Exchange endpoint allows local dashboard origin without master token, rejects extensions.
    let exch_req = post_parts("127.0.0.1:18321", "/api/dashboard-session/exchange");
    assert!(policy.authorize(&exch_req, dash_origin).is_ok());
    assert_eq!(
        policy.authorize(&exch_req, ext_origin).unwrap_err().0,
        StatusCode::FORBIDDEN
    );

    // One-time code exchanges exactly once for a scoped dashboard session token.
    let code = policy.issue_dashboard_code().unwrap();
    let super::super::sessions::ExchangeResult::Issued(session) =
        policy.exchange_dashboard_code(&code).unwrap()
    else {
        panic!("first exchange must succeed");
    };
    assert!(session.starts_with(DASHBOARD_SESSION_PREFIX));
    assert_ne!(session, "master-secret");
    assert_eq!(
        policy.exchange_dashboard_code(&code).unwrap(),
        super::super::sessions::ExchangeResult::Invalid,
        "reused exchange code must be rejected"
    );
    assert_eq!(
        policy.exchange_dashboard_code("invalid-code").unwrap(),
        super::super::sessions::ExchangeResult::Invalid
    );

    // Scoped session can access normal dashboard UI APIs.
    for (method, path) in [
        (Method::GET, "/api/stats"),
        (Method::GET, "/api/assets"),
        (Method::GET, "/api/config"),
        (Method::GET, "/api/unity/projects"),
        (Method::POST, "/api/assets/bulk-update"),
    ] {
        let req = Request::builder()
            .method(method.clone())
            .uri(path)
            .header(header::HOST, "127.0.0.1:18321")
            .header(TOKEN, session.as_str())
            .body(Body::empty())
            .unwrap()
            .into_parts()
            .0;
        assert!(
            policy.authorize(&req, dash_origin).is_ok(),
            "dashboard session should be allowed on {method} {path}"
        );
    }

    // Scoped session MUST be forbidden on privileged admin endpoints.
    for (method, path) in [
        (Method::POST, "/api/dashboard-session/issue"),
        (Method::POST, "/api/mcp/config"),
        (Method::POST, "/api/mcp/token/reveal"),
        (Method::POST, "/api/mcp/local-token/reveal"),
        (Method::POST, "/api/mcp/kill-switch"),
        (Method::POST, "/api/plugins/native-policy"),
        (Method::POST, "/api/plugins/install/zip"),
        (Method::POST, "/api/plugins/bundled/install"),
        (Method::POST, "/api/plugins/demo/approve"),
        (Method::POST, "/api/plugins/demo/toggle"),
        (Method::POST, "/api/migration/import"),
        (Method::POST, "/api/extension/open-folder"),
        (Method::POST, "/api/unity/projects"),
        (Method::POST, "/api/unity/send"),
        (Method::POST, "/api/outfits/outfit-1/send-unity"),
    ] {
        let req = Request::builder()
            .method(method.clone())
            .uri(path)
            .header(header::HOST, "127.0.0.1:18321")
            .header(TOKEN, session.as_str())
            .body(Body::empty())
            .unwrap()
            .into_parts()
            .0;
        let err = policy.authorize(&req, dash_origin).unwrap_err();
        assert_eq!(
            err.0,
            StatusCode::FORBIDDEN,
            "dashboard session must get 403 on {method} {path}"
        );
    }

    // Rotating master api_token invalidates all active dashboard sessions.
    policy.sync_from_config(&json!({"api_token": "rotated-master", "require_auth_token": true}));
    let mut after_rotate = parts("127.0.0.1:18321", "/api/stats");
    after_rotate
        .headers
        .insert(TOKEN, HeaderValue::from_str(&session).unwrap());
    assert_eq!(
        policy.authorize(&after_rotate, dash_origin).unwrap_err().0,
        StatusCode::UNAUTHORIZED
    );
}

#[test]
fn find01_extension_origin_cannot_post_unity_projects_but_can_get() {
    let ext_origin = concat!("chrome-extension", "://abcdefghijklmnopabcdefghijklmnop");
    let policy = Policy::new(
        &json!({
            "api_token": "master-secret",
            "require_auth_token": true,
            "allowed_extension_ids": ["abcdefghijklmnopabcdefghijklmnop"]
        }),
        18321,
        false,
    );

    for path in ["/api/unity/projects", "/api/unity/projects/"] {
        let mut req = post_parts("127.0.0.1:18321", path);
        req.headers
            .insert(TOKEN, HeaderValue::from_static("master-secret"));
        assert_eq!(
            policy.authorize(&req, ext_origin).unwrap_err().0,
            StatusCode::FORBIDDEN,
            "extension origin must get 403 on POST {path}"
        );
    }

    let mut get_req = parts("127.0.0.1:18321", "/api/unity/projects");
    get_req
        .headers
        .insert(TOKEN, HeaderValue::from_static("master-secret"));
    assert!(
        policy.authorize(&get_req, ext_origin).is_ok(),
        "extension origin must still be allowed to GET /api/unity/projects"
    );
}

#[test]
fn external_http_endpoints_use_separate_semaphore_pool() {
    for ext in [
        "/api/booth/tags/fetch",
        "/api/updates/check",
        "/api/booth/crawl/fetch",
        "/api/booth/crawl/register",
        "/api/booth/auto-capture",
        "/api/booth/flush-purchased",
        "/api/booth/backfill-thumbnails",
        "/api/vtyle/register",
    ] {
        assert!(is_external_http_path(ext), "expected external: {ext}");
    }
    for local in [
        "/api/health",
        "/api/config",
        "/api/stats",
        "/api/assets",
        "/api/boxes",
        "/api/downloads/list",
        "/api/booth/crawl",
        "/api/updates",
    ] {
        assert!(!is_external_http_path(local), "expected local: {local}");
    }
}

#[test]
fn host_header_rejects_omitted_port_when_listening_on_non_80_port() {
    let policy = Policy::new(
        &json!({"api_token":"secret","require_auth_token":true}),
        18321,
        false,
    );
    for omitted in ["127.0.0.1", "localhost", "[::1]"] {
        let mut req = parts(omitted, "/api/health");
        req.headers
            .insert(TOKEN, HeaderValue::from_static("secret"));
        let err = policy.authorize(&req, "").unwrap_err();
        assert_eq!(
            err.0,
            StatusCode::FORBIDDEN,
            "expected 403 for Host: {omitted}"
        );
    }
    for wrong_port in ["127.0.0.1:80", "localhost:18322", "[::1]:8080"] {
        let mut req = parts(wrong_port, "/api/health");
        req.headers
            .insert(TOKEN, HeaderValue::from_static("secret"));
        let err = policy.authorize(&req, "").unwrap_err();
        assert_eq!(
            err.0,
            StatusCode::FORBIDDEN,
            "expected 403 for Host: {wrong_port}"
        );
    }
    for valid in ["127.0.0.1:18321", "localhost:18321", "[::1]:18321"] {
        let req = parts(valid, "/api/health");
        assert!(
            policy.authorize(&req, "").is_ok(),
            "expected ok for Host: {valid}"
        );
    }

    let policy80 = Policy::new(
        &json!({"api_token":"secret","require_auth_token":true}),
        80,
        false,
    );
    for omitted in ["127.0.0.1", "localhost", "[::1]", "127.0.0.1:80"] {
        let req = parts(omitted, "/api/health");
        assert!(
            policy80.authorize(&req, "").is_ok(),
            "expected ok on port 80 for Host: {omitted}"
        );
    }
}

#[test]
fn arch01_authorize_is_fail_closed_for_non_get_and_non_public_paths() {
    let policy = Policy::new(
        &json!({"api_token":"secret","require_auth_token":true}),
        18321,
        false,
    );

    // 非 /api/ パスへの PUT / DELETE / PATCH / HEAD はトークン無しで 401、不正 Origin で 403 になること
    for method in [Method::PUT, Method::DELETE, Method::PATCH, Method::HEAD] {
        for path in ["/", "/dashboard.html", "/plugin-frame", "/unknown"] {
            let req = Request::builder()
                .method(method.clone())
                .uri(path)
                .header(header::HOST, "127.0.0.1:18321")
                .body(Body::empty())
                .unwrap()
                .into_parts()
                .0;
            let err = policy.authorize(&req, "").unwrap_err();
            assert_eq!(
                err.0,
                StatusCode::UNAUTHORIZED,
                "expected 401 without token for {method} {path}"
            );

            let bad_origin = concat!("https", "://evil.test");
            let err_origin = policy.authorize(&req, bad_origin).unwrap_err();
            assert_eq!(
                err_origin.0,
                StatusCode::FORBIDDEN,
                "expected 403 for disallowed origin on {method} {path}"
            );
        }
    }

    // ホワイトリスト外の未知非 /api/ パスへの GET も無認証では拒否されること
    let unknown_get = Request::builder()
        .method(Method::GET)
        .uri("/internal-secret")
        .header(header::HOST, "127.0.0.1:18321")
        .body(Body::empty())
        .unwrap()
        .into_parts()
        .0;
    assert_eq!(
        policy.authorize(&unknown_get, "").unwrap_err().0,
        StatusCode::UNAUTHORIZED
    );

    // 正当な公開静的アセット GET パスは引き続き無認証で取得できること
    for static_path in [
        "/",
        "/dashboard.html",
        "/dashboard.js",
        "/dashboard-health.js",
        "/dashboard-storage.js",
        "/i18n.js",
        "/icons/icon-32.png",
        "/plugin-frame",
        "/extension-setup-guide.html",
        "/locales/ja.json",
    ] {
        let req = Request::builder()
            .method(Method::GET)
            .uri(static_path)
            .header(header::HOST, "127.0.0.1:18321")
            .body(Body::empty())
            .unwrap()
            .into_parts()
            .0;
        assert!(
            policy.authorize(&req, "").is_ok(),
            "expected static GET {static_path} to remain allowed"
        );
    }
}

#[test]
fn host_port_must_match_server_port_and_auth_returns_401_vs_403() {
    let policy = Policy::new(
        &json!({"api_token":"secret","require_auth_token":true}),
        19450,
        false,
    );
    // 動的ポート一致のみ許可（非 80 番ポートではポート省略を 403 拒否）
    for ok_host in ["127.0.0.1:19450", "localhost:19450", "[::1]:19450"] {
        let mut req = parts(ok_host, "/api/stats");
        req.headers
            .insert(TOKEN, HeaderValue::from_static("secret"));
        assert!(policy.authorize(&req, "").is_ok(), "host={ok_host}");
    }
    // ポート不一致・非 80 番ポートでのポート省略は 403 FORBIDDEN
    for wrong_host in [
        "127.0.0.1:18321",
        "localhost:8080",
        "[::1]:18321",
        "127.0.0.1",
        "localhost",
        "[::1]",
    ] {
        let mut req = parts(wrong_host, "/api/stats");
        req.headers
            .insert(TOKEN, HeaderValue::from_static("secret"));
        let (status, _) = policy.authorize(&req, "").unwrap_err();
        assert_eq!(status, StatusCode::FORBIDDEN, "host={wrong_host}");
    }
    // トークン欠落・不一致は 401 UNAUTHORIZED
    let no_token = parts("127.0.0.1:19450", "/api/stats");
    assert_eq!(
        policy.authorize(&no_token, "").unwrap_err().0,
        StatusCode::UNAUTHORIZED
    );
    let mut wrong_token = parts("127.0.0.1:19450", "/api/stats");
    wrong_token
        .headers
        .insert(TOKEN, HeaderValue::from_static("wrong"));
    assert_eq!(
        policy.authorize(&wrong_token, "").unwrap_err().0,
        StatusCode::UNAUTHORIZED
    );
    // Origin 拒否は 403 FORBIDDEN を維持
    let mut bad_origin = parts("127.0.0.1:19450", "/api/stats");
    bad_origin
        .headers
        .insert(TOKEN, HeaderValue::from_static("secret"));
    let evil_origin = concat!("https", "://evil.example");
    assert_eq!(
        policy.authorize(&bad_origin, evil_origin).unwrap_err().0,
        StatusCode::FORBIDDEN
    );
}

#[test]
fn config_reload_cannot_disable_normal_port_authentication() {
    let policy = Policy::new(&json!({"api_token":"secret"}), 18321, false);
    policy.sync_from_config(&json!({"require_auth_token":false,"port":18322}));
    let req = parts("127.0.0.1:18321", "/api/assets");
    assert_eq!(
        policy.authorize(&req, "").unwrap_err().0,
        StatusCode::UNAUTHORIZED
    );
    let test = Policy::new(
        &json!({"port":18322,"require_auth_token":false}),
        18322,
        false,
    );
    assert!(
        test.authorize(&parts("127.0.0.1:18322", "/api/assets"), "")
            .is_ok()
    );
}

#[test]
fn f01_health_challenge_proof_binds_token_nonce_and_port() {
    let p1 = Policy::new(&json!({"api_token":"tok-alpha"}), 18321, false);
    let p2 = Policy::new(&json!({"api_token":"tok-alpha"}), 18325, false);
    let p_wrong = Policy::new(&json!({"api_token":"tok-other"}), 18321, false);
    let p_empty = Policy::new(&json!({"api_token":""}), 18321, false);

    let nonce = "0123456789abcdef0123456789abcdef";
    let proof1 = p1
        .health_challenge_proof(nonce)
        .expect("proof for port 18321");
    let proof2 = p2
        .health_challenge_proof(nonce)
        .expect("proof for port 18325");
    let proof_wrong = p_wrong
        .health_challenge_proof(nonce)
        .expect("proof for other token");

    assert_eq!(proof1.len(), 64);
    assert!(proof1.bytes().all(|b| b.is_ascii_hexdigit()));
    assert_ne!(
        proof1, proof2,
        "challengeProof must be bound to active port"
    );
    assert_ne!(
        proof1, proof_wrong,
        "challengeProof must depend on api_token"
    );
    assert_ne!(
        proof1,
        p1.health_challenge_proof("fedcba9876543210fedcba9876543210")
            .unwrap(),
        "challengeProof must depend on nonce"
    );
    assert!(p_empty.health_challenge_proof(nonce).is_none());
}

#[test]
fn official_extension_auto_pairing_and_persistent_dashboard_cookie_boundaries() {
    let policy = Policy::new(
        &json!({
            "api_token": "master-secret-token",
            "require_auth_token": true
        }),
        18321,
        false,
    );

    let official_chrome = "chrome-extension://mkbmfgiodgebomknolkageifhimohlak";
    let unofficial_chrome = "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

    // 公式固定拡張 ID は既定で許可され、pairing/claim は公式拡張 Origin のみ通過
    assert!(policy.is_official_extension_origin(official_chrome));
    assert!(policy.is_allowed_extension_origin(official_chrome));
    assert!(!policy.is_official_extension_origin(unofficial_chrome));

    let mut claim_req = parts("127.0.0.1:18321", "/api/extension/pairing/claim");
    claim_req.method = Method::POST;
    assert!(policy.authorize(&claim_req, official_chrome).is_ok());
    assert!(policy.authorize(&claim_req, unofficial_chrome).is_err());
    assert!(policy.authorize(&claim_req, "http://127.0.0.1:18321").is_err());

    // 窓未開放では取得不可、開放後は 1 回限りでトークン取得可能
    assert!(policy.claim_extension_pairing_token().is_none());
    policy.open_extension_pairing_window();
    assert_eq!(
        policy.claim_extension_pairing_token().as_deref(),
        Some("master-secret-token")
    );
    assert!(policy.claim_extension_pairing_token().is_none());

    // 永続ダッシュボード Cookie は通常 API で有効だが、Admin API では拒否される
    let cookie_val = policy
        .issue_persistent_dashboard_cookie()
        .unwrap()
        .expect("persistent cookie");
    let cookie_header = format!("kap_dash_session={cookie_val}");

    let mut stats_req = parts("127.0.0.1:18321", "/api/stats");
    stats_req
        .headers
        .insert(header::COOKIE, HeaderValue::from_str(&cookie_header).unwrap());
    assert!(policy.authorize(&stats_req, "http://127.0.0.1:18321").is_ok());

    let mut admin_req = parts("127.0.0.1:18321", "/api/mcp/status");
    admin_req
        .headers
        .insert(header::COOKIE, HeaderValue::from_str(&cookie_header).unwrap());
    assert_eq!(
        policy
            .authorize(&admin_req, "http://127.0.0.1:18321")
            .unwrap_err()
            .0,
        StatusCode::FORBIDDEN
    );

    // api_token ローテーションで既存の永続 Cookie も即座に無効化される
    policy.sync_from_config(&json!({
        "api_token": "rotated-secret-token",
        "require_auth_token": true
    }));
    assert_eq!(
        policy
            .authorize(&stats_req, "http://127.0.0.1:18321")
            .unwrap_err()
            .0,
        StatusCode::UNAUTHORIZED
    );
}
