use super::*;

#[test]
fn h01_config_post_rejects_security_keys_from_extension_and_allowed_origins() {
    let dir = tempfile::tempdir().unwrap();
    let lib = dir.path().join("konoasset_data");
    let plugin = dir.path().join("plugin_data");
    let ext = dir.path().join("extension");
    std::fs::create_dir_all(lib.join("metadata")).unwrap();
    std::fs::create_dir_all(&plugin).unwrap();
    std::fs::create_dir_all(&ext).unwrap();
    let cfg_path = dir.path().join("config.json");
    let extra_origin = concat!("http", "://localhost:3000");
    std::fs::write(
        &cfg_path,
        serde_json::to_vec_pretty(&json!({
            "konoasset_data_dir": lib,
            "plugin_data_dir": plugin,
            "port": 18321,
            "watch_dirs": [],
            "unity_projects": [],
            "api_token": "secret",
            "require_auth_token": true,
            "allowed_origins": [extra_origin],
            "allowed_extension_ids": ["abcdef"]
        }))
        .unwrap(),
    )
    .unwrap();
    let ctx = crate::Context::open(cfg_path).unwrap();
    let read_snapshot = ctx.read_snapshot();
    let policy = Policy::new(&ctx.config, 18321, false);
    let server = Server {
        app: Arc::new(std::sync::Mutex::new(ctx)),
        read_snapshot,
        extension: ext,
        policy,
        port: 18321,
        bundled: dir.path().join("bundled_plugins"),
        native: plugins::native::Manager::new(18321),
        audit: mcp::Audit::default(),
        body_slots: Arc::new(tokio::sync::Semaphore::new(8)),
        workers: Arc::new(tokio::sync::Semaphore::new(4)),
        external_workers: Arc::new(tokio::sync::Semaphore::new(2)),
    };

    let security_payloads = [
        json!({"allowed_origins": []}),
        json!({"allowed_extension_ids": ["evil"]}),
        json!({"allow_native_plugins": true}),
        json!({"require_auth_token": false}),
        json!({"share_original": true}),
    ];

    for denied_origin in [concat!("chrome-extension", "://abcdef"), extra_origin] {
        for payload in &security_payloads {
            let req = Request::builder()
                .method(Method::POST)
                .uri("/api/config")
                .header(header::HOST, "127.0.0.1:18321")
                .header(header::ORIGIN, denied_origin)
                .header(TOKEN, "secret")
                .body(Body::empty())
                .unwrap()
                .into_parts()
                .0;
            let bytes = serde_json::to_vec(payload).unwrap();
            let resp = handle(&server, req, "/api/config", Some(&bytes), None).unwrap();
            assert_eq!(
                resp.status(),
                StatusCode::FORBIDDEN,
                "expected 403 for {payload} from {denied_origin}"
            );
        }

        // 非特権キー（BOOTH 自動取得・起動中強制自動登録・言語）は拡張オリジンから更新可能
        let ok_req = Request::builder()
            .method(Method::POST)
            .uri("/api/config")
            .header(header::HOST, "127.0.0.1:18321")
            .header(header::ORIGIN, denied_origin)
            .header(TOKEN, "secret")
            .body(Body::empty())
            .unwrap()
            .into_parts()
            .0;
        let ok_bytes = serde_json::to_vec(
            &json!({"booth_auto_mode": true, "allow_write_while_running": true, "ui_lang": "en"}),
        )
        .unwrap();
        let ok_resp = handle(&server, ok_req, "/api/config", Some(&ok_bytes), None).unwrap();
        assert_eq!(ok_resp.status(), StatusCode::OK);
    }

    // Tauri 本体オリジンからは特権設定（allowed_extension_ids 等）の更新が可能
    let tauri_req = Request::builder()
        .method(Method::POST)
        .uri("/api/config")
        .header(header::HOST, "127.0.0.1:18321")
        .header(header::ORIGIN, concat!("tauri", "://localhost"))
        .header(TOKEN, "secret")
        .body(Body::empty())
        .unwrap()
        .into_parts()
        .0;
    let tauri_bytes = serde_json::to_vec(
        &json!({"allowed_extension_ids": ["mkbmfgiodgebomknolkageifhimohlak"]}),
    )
    .unwrap();
    let tauri_resp = handle(&server, tauri_req, "/api/config", Some(&tauri_bytes), None).unwrap();
    assert_eq!(tauri_resp.status(), StatusCode::OK);
}

#[test]
fn boxes_and_sensitive_write_endpoints_are_library_scoped() {
    for scoped_path in [
        "/api/boxes",
        "/api/boxes/create",
        "/api/boxes/box-1",
        "/api/boxes/box-1/delete",
        "/api/boxes/box-1/assets/add",
        "/api/boxes/box-11/shared-items/1/delete",
        "/api/boxes/move",
        "/api/boxes/import-share",
        "/api/assets/asset-1/boxes",
        "/api/assets/asset-1/sensitive",
    ] {
        assert!(
            matches!(routes::resolve(&Method::POST, scoped_path, &Default::default()), Resolution::Known(route) if route.scope == Scope::Library),
            "expected {scoped_path} to require libraryId/check_identity"
        );
    }

    // 実ハンドラ経由で X-KonoAsset-Library-Id 欠落・不一致の POST が 409 CONFLICT で拒否されること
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
            "api_token": "test-token",
            "require_auth_token": true
        }))
        .unwrap(),
    )
    .unwrap();
    let ctx = crate::Context::open(cfg_path).unwrap();
    let read_snapshot = ctx.read_snapshot();
    let lib_id = ctx.library_id.clone();
    let policy = Policy::new(&ctx.config, 18321, false);
    let server = Server {
        app: Arc::new(std::sync::Mutex::new(ctx)),
        read_snapshot,
        extension: dir.path().to_path_buf(),
        policy,
        bundled: dir.path().to_path_buf(),
        native: plugins::native::Manager::new(18321),
        audit: mcp::Audit::default(),
        port: 18321,
        body_slots: Arc::new(tokio::sync::Semaphore::new(8)),
        workers: Arc::new(tokio::sync::Semaphore::new(4)),
        external_workers: Arc::new(tokio::sync::Semaphore::new(2)),
    };

    for path in [
        "/api/boxes/create",
        "/api/assets/asset-1/boxes",
        "/api/assets/asset-1/sensitive",
    ] {
        // ライブラリIDなし -> 409 CONFLICT
        let req_missing = post_parts("127.0.0.1:18321", path);
        let res_missing =
            handle(&server, req_missing, path, Some(b"{}"), lib_id.as_deref()).unwrap();
        assert_eq!(
            res_missing.status(),
            StatusCode::CONFLICT,
            "expected 409 when libraryId missing on {path}"
        );

        // ライブラリID不一致 -> 409 CONFLICT
        let mut req_wrong = post_parts("127.0.0.1:18321", path);
        req_wrong
            .headers
            .insert(LIBRARY, HeaderValue::from_static("wrong-library-id"));
        let res_wrong = handle(&server, req_wrong, path, Some(b"{}"), lib_id.as_deref()).unwrap();
        assert_eq!(
            res_wrong.status(),
            StatusCode::CONFLICT,
            "expected 409 when libraryId mismatched on {path}"
        );
    }
}

#[test]
fn reject_double_slash_and_traversal_paths_and_sync_mcp_policy_on_trailing_slash() {
    let dir = tempfile::tempdir().expect("create tempdir");
    let lib = dir.path().join("konoasset_data");
    let plugin = dir.path().join("plugin_data");
    std::fs::create_dir_all(lib.join("metadata")).expect("create metadata dir");
    std::fs::create_dir_all(&plugin).expect("create plugin dir");
    let cfg_path = dir.path().join("config.json");
    std::fs::write(
        &cfg_path,
        serde_json::to_vec_pretty(&json!({
            "konoasset_data_dir": lib,
            "plugin_data_dir": plugin,
            "port": 18321,
            "watch_dirs": [],
            "unity_projects": [],
            "api_token": "initial-secret-token",
            "require_auth_token": true,
            "mcp_enabled": true
        }))
        .expect("serialize config"),
    )
    .expect("write config");
    let ctx = crate::Context::open(cfg_path).expect("open context");
    let policy = Policy::new(&ctx.config, 18321, false);

    // 1. トラバーサルやエンコード済みスラッシュを含む異常パスは authorize で 400 BAD_REQUEST
    for bad in [
        "/api/mcp/../api/mcp/kill-switch",
        "/api/mcp/%2e%2e/api/mcp/kill-switch",
        "/api/mcp/%2E%2E/api/mcp/config",
        "/api/mcp/%2fapi/mcp/kill-switch",
        "/api/mcp/./kill-switch",
    ] {
        let mut req = post_parts("127.0.0.1:18321", bad);
        req.headers
            .insert(TOKEN, HeaderValue::from_static("initial-secret-token"));
        let (status, _) = policy.authorize(&req, "").unwrap_err();
        assert_eq!(
            status,
            StatusCode::BAD_REQUEST,
            "expected 400 BAD_REQUEST for {bad}"
        );
    }

    // ファイル名中の通常の %2e は 400 で誤拒否されないこと
    let mut encoded_dot = parts("127.0.0.1:18321", "/api/assets/foo%2ebar");
    encoded_dot
        .headers
        .insert(TOKEN, HeaderValue::from_static("initial-secret-token"));
    assert_eq!(
        policy.authorize(&encoded_dot, "").unwrap_err().0,
        StatusCode::NOT_FOUND
    );
    encoded_dot.uri = "/api/assets/foo%2ebar/compatible".parse().unwrap();
    assert!(policy.authorize(&encoded_dot, "").is_ok());

    // 2. /api/mcp//api/mcp/* は strip_prefix により 404 拒否（バイパス不可）、末尾スラッシュ付き /api/mcp/kill-switch/ は正規化され policy 同期されること
    let read_snapshot = ctx.read_snapshot();
    let server = Server {
        app: Arc::new(std::sync::Mutex::new(ctx)),
        read_snapshot,
        extension: dir.path().to_path_buf(),
        policy,
        bundled: dir.path().to_path_buf(),
        native: plugins::native::Manager::new(18321),
        audit: mcp::Audit::default(),
        port: 18321,
        body_slots: Arc::new(tokio::sync::Semaphore::new(8)),
        workers: Arc::new(tokio::sync::Semaphore::new(4)),
        external_workers: Arc::new(tokio::sync::Semaphore::new(2)),
    };

    let token_initial = server.policy.current_token();
    for bad in ["/api/mcp//api/mcp/kill-switch", "/api/mcp//api/mcp/config"] {
        let normalized = Policy::validate_and_normalize_path(bad).expect("normalize bad path");
        let req = post_parts("127.0.0.1:18321", bad);
        let res = handle(&server, req, &normalized, Some(b"{}"), None).expect("handle bad path");
        assert_eq!(res.status(), StatusCode::NOT_FOUND, "bad={bad}");
        assert_eq!(
            server.policy.current_token(),
            token_initial,
            "bypass path must not alter policy token: {bad}"
        );
    }

    let token_before = server.policy.current_token();
    let normalized_trailing = Policy::validate_and_normalize_path("/api/mcp/kill-switch/")
        .expect("normalize trailing slash");
    let req_trailing = post_parts("127.0.0.1:18321", "/api/mcp/kill-switch/");
    let app = Arc::clone(&server.app);
    let (checked, received) = std::sync::mpsc::channel();
    crate::library_io::IO_PAUSE.set(Some((
        "native-stop",
        Box::new(move || {
            let ctx = app
                .try_lock()
                .expect("プロセス終了待ち中に Context を保持しない");
            assert_eq!(ctx.config["allow_native_plugins"], false);
            checked.send(()).unwrap();
        }),
    )));
    let res_trailing = handle(
        &server,
        req_trailing,
        &normalized_trailing,
        Some(b"{}"),
        None,
    )
    .expect("handle trailing slash kill-switch");
    assert_eq!(res_trailing.status(), StatusCode::OK);
    received.try_recv().expect("終了処理に到達する");
    let token_after = server.policy.current_token();
    assert_ne!(
        token_before, token_after,
        "expected server.policy token to sync after /api/mcp/kill-switch/"
    );
}

#[tokio::test]
async fn sec02_duplicate_slash_paths_cannot_bypass_audit_or_cors() {
    let dir = tempfile::tempdir().expect("create tempdir");
    let lib = dir.path().join("konoasset_data");
    let plugin = dir.path().join("plugin_data");
    std::fs::create_dir_all(lib.join("metadata")).expect("create metadata dir");
    std::fs::create_dir_all(&plugin).expect("create plugin dir");
    let cfg_path = dir.path().join("config.json");
    let extra_origin = concat!("http", "://localhost:3000");
    let ext_origin = concat!("chrome-extension", "://abcdef");
    let evil_origin = concat!("https", "://evil.example");
    std::fs::write(
        &cfg_path,
        serde_json::to_vec_pretty(&json!({
            "konoasset_data_dir": lib,
            "plugin_data_dir": plugin,
            "port": 18321,
            "watch_dirs": [],
            "unity_projects": [],
            "api_token": "secret",
            "require_auth_token": true,
            "mcp_enabled": true,
            "rest_api_enabled": true,
            "mcp_token": "valid-mcp-token",
            "allowed_origins": [extra_origin],
            "allowed_extension_ids": ["abcdef"]
        }))
        .expect("serialize config"),
    )
    .expect("write config");
    let ctx = crate::Context::open(cfg_path).expect("open context");
    let read_snapshot = ctx.read_snapshot();
    let policy = Policy::new(&ctx.config, 18321, false);
    let server = Arc::new(Server {
        app: Arc::new(std::sync::Mutex::new(ctx)),
        read_snapshot,
        extension: dir.path().to_path_buf(),
        policy,
        bundled: dir.path().to_path_buf(),
        native: plugins::native::Manager::new(18321),
        audit: mcp::Audit::default(),
        port: 18321,
        body_slots: Arc::new(tokio::sync::Semaphore::new(8)),
        workers: Arc::new(tokio::sync::Semaphore::new(4)),
        external_workers: Arc::new(tokio::sync::Semaphore::new(2)),
    });

    // 1. 重複スラッシュ付き外部 MCP / REST パスに対する不正トークン -> 401 かつ正規化アクションで監査ログ記録
    for (method, raw_path, expected_action) in [
        (Method::POST, "//mcp", "POST /mcp"),
        (Method::GET, "//api/v1/status", "GET /api/v1/status"),
    ] {
        let req = Request::builder()
            .method(method.clone())
            .uri(raw_path)
            .header(header::HOST, "127.0.0.1:18321")
            .header(header::AUTHORIZATION, "Bearer wrong-token")
            .body(Body::empty())
            .unwrap();
        let resp = serve(State(Arc::clone(&server)), req).await;
        assert_eq!(
            resp.status(),
            StatusCode::UNAUTHORIZED,
            "expected 401 for invalid token on {raw_path}"
        );
        let logs = server.audit.recent(20);
        assert!(
            logs.iter().any(|e| {
                e["action"].as_str() == Some(expected_action) && e["status"].as_u64() == Some(401)
            }),
            "expected audit log for {expected_action} on {raw_path}; logs={logs:?}"
        );

        // 不正 Origin -> 403 かつ CORS ヘッダなし、正規化アクションで origin_denied 監査記録
        let req_origin = Request::builder()
            .method(method)
            .uri(raw_path)
            .header(header::HOST, "127.0.0.1:18321")
            .header(header::ORIGIN, evil_origin)
            .header(header::AUTHORIZATION, "Bearer valid-mcp-token")
            .body(Body::empty())
            .unwrap();
        let resp_origin = serve(State(Arc::clone(&server)), req_origin).await;
        assert_eq!(
            resp_origin.status(),
            StatusCode::FORBIDDEN,
            "expected 403 for evil origin on {raw_path}"
        );
        assert!(
            resp_origin
                .headers()
                .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
                .is_none(),
            "ACAO must not be set on evil origin for {raw_path}"
        );
        let logs = server.audit.recent(20);
        assert!(
            logs.iter().any(|e| {
                e["action"].as_str() == Some(expected_action)
                    && e["status"].as_u64() == Some(403)
                    && e["detail"].as_str() == Some("origin_denied")
            }),
            "expected origin_denied audit log for {expected_action} on {raw_path}; logs={logs:?}"
        );
    }

    // 2. 重複スラッシュ付き管理エンドポイント (//api/mcp/reveal, //api/mcp/token/reveal) で誤った CORS 許可・認可バイパスが起きないこと
    for raw_path in ["//api/mcp/reveal", "//api/mcp/token/reveal"] {
        for denied_origin in [ext_origin, extra_origin, evil_origin] {
            let req = Request::builder()
                .method(Method::POST)
                .uri(raw_path)
                .header(header::HOST, "127.0.0.1:18321")
                .header(header::ORIGIN, denied_origin)
                .header(TOKEN, "secret")
                .body(Body::empty())
                .unwrap();
            let resp = serve(State(Arc::clone(&server)), req).await;
            assert_eq!(
                resp.status(),
                StatusCode::FORBIDDEN,
                "expected 403 for {raw_path} from {denied_origin}"
            );
            assert!(
                resp.headers()
                    .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
                    .is_none(),
                "CORS ACAO must not be allowed for {raw_path} from {denied_origin}"
            );
        }
    }

    // 3. 不正パスは serve() 冒頭で即座に 400 Bad Request（CORS なし + nosniff + no-store）
    for bad_path in [
        "/api/%2e%2e/config",
        "/api/a%2fb",
        "/api/a%5cb",
        "/api/a%00b",
    ] {
        let req = Request::builder()
            .method(Method::GET)
            .uri(bad_path)
            .header(header::HOST, "127.0.0.1:18321")
            .header(header::ORIGIN, extra_origin)
            .header(TOKEN, "secret")
            .body(Body::empty())
            .unwrap();
        let resp = serve(State(Arc::clone(&server)), req).await;
        assert_eq!(
            resp.status(),
            StatusCode::BAD_REQUEST,
            "expected 400 for malformed path {bad_path}"
        );
        assert!(
            resp.headers()
                .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
                .is_none(),
            "ACAO must not be set on 400 for {bad_path}"
        );
        assert_eq!(
            resp.headers()
                .get(header::X_CONTENT_TYPE_OPTIONS)
                .and_then(|v| v.to_str().ok()),
            Some("nosniff")
        );
        assert_eq!(
            resp.headers()
                .get(header::CACHE_CONTROL)
                .and_then(|v| v.to_str().ok()),
            Some("no-store")
        );
    }
}

#[tokio::test]
async fn f03_plugin_native_startup_does_not_block_kill_switch_or_other_apis() {
    let dir = tempfile::tempdir().expect("create tempdir");
    let lib = dir.path().join("konoasset_data");
    let plugin = dir.path().join("plugin_data");
    let plugins_root = plugin.join("plugins");
    let slow_dir = plugins_root.join("slow-native-test");
    std::fs::create_dir_all(lib.join("metadata")).expect("create metadata dir");
    std::fs::create_dir_all(&slow_dir).expect("create slow plugin dir");
    std::fs::write(
        slow_dir.join("server.js"),
        "setTimeout(() => process.exit(0), 2500);\n",
    )
    .expect("write server.js");
    std::fs::write(
        slow_dir.join("manifest.json"),
        serde_json::to_vec_pretty(&json!({
            "id": "slow-native-test",
            "name": "Slow Native Test",
            "version": "1.0.0",
            "runtime": "native",
            "permissions": ["backend:process", "mcp:server"],
            "backend": {
                "runner": "node",
                "entry": "server.js",
                "transport": "stdio",
                "startupTimeoutSec": 3
            }
        }))
        .expect("serialize manifest"),
    )
    .expect("write manifest.json");

    let cfg_path = dir.path().join("config.json");
    std::fs::write(
        &cfg_path,
        serde_json::to_vec_pretty(&json!({
            "konoasset_data_dir": lib,
            "plugin_data_dir": plugin,
            "port": 18321,
            "watch_dirs": [],
            "unity_projects": [],
            "api_token": "secret-token",
            "require_auth_token": true,
            "allow_native_plugins": true,
            "mcp_enabled": true
        }))
        .expect("serialize config"),
    )
    .expect("write config");
    let ctx = crate::Context::open(cfg_path).expect("open context");
    let read_snapshot = ctx.read_snapshot();
    let policy = Policy::new(&ctx.config, 18321, false);
    let server = Arc::new(Server {
        app: Arc::new(std::sync::Mutex::new(ctx)),
        read_snapshot,
        extension: dir.path().to_path_buf(),
        policy,
        bundled: dir.path().to_path_buf(),
        native: plugins::native::Manager::new(18321),
        audit: mcp::Audit::default(),
        port: 18321,
        body_slots: Arc::new(tokio::sync::Semaphore::new(8)),
        workers: Arc::new(tokio::sync::Semaphore::new(4)),
        external_workers: Arc::new(tokio::sync::Semaphore::new(2)),
    });

    // 1. Discover contentHash and approve plugin without enabling yet.
    let list_req = Request::builder()
        .method(Method::GET)
        .uri("/api/plugins")
        .header(header::HOST, "127.0.0.1:18321")
        .header(TOKEN, "secret-token")
        .body(Body::empty())
        .unwrap();
    let list_resp = serve(State(Arc::clone(&server)), list_req).await;
    assert_eq!(list_resp.status(), StatusCode::OK);
    let list_bytes = to_bytes(list_resp.into_body(), 1024 * 1024).await.unwrap();
    let list_json: Value = serde_json::from_slice(&list_bytes).unwrap();
    let content_hash = list_json["plugins"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["id"] == "slow-native-test")
        .and_then(|p| p["contentHash"].as_str())
        .expect("slow-native-test contentHash")
        .to_owned();

    let approve_body = serde_json::to_vec(&json!({
        "expectedHash": content_hash,
        "expectedPermissions": ["backend:process", "mcp:server"],
        "enable": false
    }))
    .unwrap();
    let approve_req = Request::builder()
        .method(Method::POST)
        .uri("/api/plugins/slow-native-test/approve")
        .header(header::HOST, "127.0.0.1:18321")
        .header(header::CONTENT_TYPE, "application/json")
        .header(TOKEN, "secret-token")
        .body(Body::from(approve_body))
        .unwrap();
    let approve_resp = serve(State(Arc::clone(&server)), approve_req).await;
    assert_eq!(approve_resp.status(), StatusCode::OK);

    // 2. Start slow native plugin toggle on a concurrent task (waits ~2.5s in MCP init).
    let server_toggle = Arc::clone(&server);
    let toggle_handle = tokio::spawn(async move {
        let toggle_req = Request::builder()
            .method(Method::POST)
            .uri("/api/plugins/slow-native-test/toggle")
            .header(header::HOST, "127.0.0.1:18321")
            .header(header::CONTENT_TYPE, "application/json")
            .header(TOKEN, "secret-token")
            .body(Body::from(r#"{"enabled":true}"#))
            .unwrap();
        serve(State(server_toggle), toggle_req).await
    });

    // Give the toggle task a moment to enter native.start / MCP initialize wait.
    tokio::time::sleep(Duration::from_millis(200)).await;

    // 3. Emergency /api/mcp/kill-switch MUST NOT be blocked by the running plugin handler.
    let started = Instant::now();
    let ks_req = Request::builder()
        .method(Method::POST)
        .uri("/api/mcp/kill-switch")
        .header(header::HOST, "127.0.0.1:18321")
        .header(header::CONTENT_TYPE, "application/json")
        .header(TOKEN, "secret-token")
        .body(Body::from(r#"{"rotateTokens":false}"#))
        .unwrap();
    let ks_resp = serve(State(Arc::clone(&server)), ks_req).await;
    let ks_elapsed = started.elapsed();
    assert_eq!(ks_resp.status(), StatusCode::OK);
    assert!(
        ks_elapsed < Duration::from_millis(1200),
        "kill-switch was blocked by plugin operation: elapsed={ks_elapsed:?}"
    );

    // 4. Short-lived config update (/api/plugins/native-policy) also completes without blocking.
    // Note: kill-switch always rotates api_token, so use the newly rotated token.
    let rotated_token = server.policy.current_token();
    let policy_req = Request::builder()
        .method(Method::POST)
        .uri("/api/plugins/native-policy")
        .header(header::HOST, "127.0.0.1:18321")
        .header(header::CONTENT_TYPE, "application/json")
        .header(TOKEN, rotated_token.as_str())
        .body(Body::from(r#"{"allowNativePlugins":false}"#))
        .unwrap();
    let policy_resp = serve(State(Arc::clone(&server)), policy_req).await;
    assert_eq!(policy_resp.status(), StatusCode::OK);
    assert_eq!(
        server.app.lock().unwrap().config["allow_native_plugins"],
        json!(false)
    );

    // Wait for the slow toggle task to finish cleanly.
    let _ = toggle_handle.await.expect("toggle task should not panic");
    assert_ne!(server.native.status()["slow-native-test"]["running"], true);
    server.native.stop_all();
}

#[tokio::test]
async fn f02_post_body_exceeding_10mb_returns_413_payload_too_large() {
    let dir = tempfile::tempdir().expect("create tempdir");
    let lib = dir.path().join("konoasset_data");
    let plugin = dir.path().join("plugin_data");
    std::fs::create_dir_all(lib.join("metadata")).expect("create metadata dir");
    std::fs::create_dir_all(&plugin).expect("create plugin dir");
    let cfg_path = dir.path().join("config.json");
    std::fs::write(
        &cfg_path,
        serde_json::to_vec_pretty(&json!({
            "konoasset_data_dir": lib,
            "plugin_data_dir": plugin,
            "port": 18321,
            "watch_dirs": [],
            "unity_projects": [],
            "api_token": "secret-token",
            "require_auth_token": true
        }))
        .expect("serialize config"),
    )
    .expect("write config");
    let ctx = crate::Context::open(cfg_path).expect("open context");
    let read_snapshot = ctx.read_snapshot();
    let policy = Policy::new(&ctx.config, 18321, false);
    let server = Arc::new(Server {
        app: Arc::new(std::sync::Mutex::new(ctx)),
        read_snapshot,
        extension: dir.path().to_path_buf(),
        policy,
        bundled: dir.path().to_path_buf(),
        native: plugins::native::Manager::new(18321),
        audit: mcp::Audit::default(),
        port: 18321,
        body_slots: Arc::new(tokio::sync::Semaphore::new(8)),
        workers: Arc::new(tokio::sync::Semaphore::new(4)),
        external_workers: Arc::new(tokio::sync::Semaphore::new(2)),
    });

    let oversized_len = (11 * 1024 * 1024_usize).to_string();
    let req = Request::builder()
        .method(Method::POST)
        .uri("/api/config")
        .header(header::HOST, "127.0.0.1:18321")
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::CONTENT_LENGTH, oversized_len)
        .header(TOKEN, "secret-token")
        .body(Body::from("{}"))
        .unwrap();
    let resp = serve(State(Arc::clone(&server)), req).await;
    assert_eq!(resp.status(), StatusCode::PAYLOAD_TOO_LARGE);
}

#[tokio::test]
async fn f05_readonly_mcp_audit_and_reveal_release_ctx_lock_before_io() {
    let dir = tempfile::tempdir().expect("create tempdir");
    let lib = dir.path().join("konoasset_data");
    let plugin = dir.path().join("plugin_data");
    std::fs::create_dir_all(lib.join("metadata")).expect("create metadata dir");
    std::fs::create_dir_all(&plugin).expect("create plugin dir");
    let cfg_path = dir.path().join("config.json");
    std::fs::write(
        &cfg_path,
        serde_json::to_vec_pretty(&json!({
            "konoasset_data_dir": lib,
            "plugin_data_dir": plugin,
            "port": 18321,
            "watch_dirs": [],
            "unity_projects": [],
            "api_token": "secret-token",
            "require_auth_token": true,
            "mcp_enabled": true,
            "mcp_token": "mcp-test-token-value"
        }))
        .expect("serialize config"),
    )
    .expect("write config");
    let ctx = crate::Context::open(cfg_path).expect("open context");
    let read_snapshot = ctx.read_snapshot();
    let policy = Policy::new(&ctx.config, 18321, false);
    let server = Arc::new(Server {
        app: Arc::new(std::sync::Mutex::new(ctx)),
        read_snapshot,
        extension: dir.path().to_path_buf(),
        policy,
        bundled: dir.path().to_path_buf(),
        native: plugins::native::Manager::new(18321),
        audit: mcp::Audit::open(&plugin),
        port: 18321,
        body_slots: Arc::new(tokio::sync::Semaphore::new(8)),
        workers: Arc::new(tokio::sync::Semaphore::new(4)),
        external_workers: Arc::new(tokio::sync::Semaphore::new(2)),
    });

    let audit_req = Request::builder()
        .method(Method::GET)
        .uri("/api/mcp/audit?limit=10")
        .header(header::HOST, "127.0.0.1:18321")
        .header(TOKEN, "secret-token")
        .body(Body::empty())
        .unwrap();
    let audit_resp = serve(State(Arc::clone(&server)), audit_req).await;
    assert_eq!(audit_resp.status(), StatusCode::OK);
    let audit_bytes = to_bytes(audit_resp.into_body(), 1024 * 1024).await.unwrap();
    let audit_json: Value = serde_json::from_slice(&audit_bytes).unwrap();
    assert_eq!(audit_json["ok"], true);

    let reveal_req = Request::builder()
        .method(Method::POST)
        .uri("/api/mcp/token/reveal")
        .header(header::HOST, "127.0.0.1:18321")
        .header(header::CONTENT_TYPE, "application/json")
        .header(TOKEN, "secret-token")
        .body(Body::from("{}"))
        .unwrap();
    let reveal_resp = serve(State(Arc::clone(&server)), reveal_req).await;
    assert_eq!(reveal_resp.status(), StatusCode::OK);
    let reveal_bytes = to_bytes(reveal_resp.into_body(), 1024 * 1024)
        .await
        .unwrap();
    let reveal_json: Value = serde_json::from_slice(&reveal_bytes).unwrap();
    assert_eq!(reveal_json["ok"], true);
    assert_eq!(reveal_json["token"], "mcp-test-token-value");
}

#[test]
fn kill_switch_completes_while_unity_and_migration_io_are_paused() {
    let _lock = crate::config::TEST_ROOT_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let dir = tempfile::tempdir().unwrap();
    let prev = std::env::var_os("KONOASSET_TEST_ROOT");
    unsafe {
        std::env::set_var("KONOASSET_TEST_ROOT", dir.path());
    }
    struct Guard(Option<std::ffi::OsString>);
    impl Drop for Guard {
        fn drop(&mut self) {
            unsafe {
                match &self.0 {
                    Some(v) => std::env::set_var("KONOASSET_TEST_ROOT", v),
                    None => std::env::remove_var("KONOASSET_TEST_ROOT"),
                }
            }
        }
    }
    let _guard = Guard(prev);

    let lib = dir.path().join("test_konoasset_data");
    let plugin = dir.path().join("plugin_data_test");
    let ext = dir.path().join("extension");
    std::fs::create_dir_all(lib.join("metadata")).unwrap();
    std::fs::create_dir_all(&plugin).unwrap();
    std::fs::create_dir_all(&ext).unwrap();
    let cfg_path = dir.path().join("config.json");
    let extra_origin = concat!("http", "://localhost:3000");
    std::fs::write(
        &cfg_path,
        serde_json::to_vec_pretty(&json!({
            "konoasset_data_dir": lib,
            "plugin_data_dir": plugin,
            "port": 18322,
            "watch_dirs": [],
            "unity_projects": [],
            "api_token": "secret",
            "require_auth_token": true,
            "allowed_origins": [extra_origin],
            "allowed_extension_ids": ["abcdef"]
        }))
        .unwrap(),
    )
    .unwrap();
    let project = plugin.join("Project");
    std::fs::create_dir_all(project.join("Assets")).unwrap();
    std::fs::create_dir_all(project.join("ProjectSettings")).unwrap();
    let id = "12345678-1234-4234-8234-123456789abc";
    let asset_dir = lib.join("data").join(id);
    std::fs::create_dir_all(&asset_dir).unwrap();
    std::fs::write(asset_dir.join("test.unitypackage"), "package").unwrap();
    std::fs::write(lib.join("metadata/avatars.json"), json!({"version":3, "data":[
        {"id":id,"description":{"name":"Demo","tags":[],"creator":"Demo","createdAt":1,"dependencies":[]}}
    ]}).to_string()).unwrap();
    let mut ctx = crate::Context::open(cfg_path).unwrap();
    ctx.config["unity_projects"] = json!([{"name":"Test","path":project}]);
    let library = ctx.library_id.clone().unwrap();
    let read_snapshot = ctx.read_snapshot();
    let policy = Policy::new(&ctx.config, 18322, false);
    let server = Arc::new(Server {
        app: Arc::new(std::sync::Mutex::new(ctx)),
        read_snapshot,
        extension: ext,
        policy,
        port: 18322,
        bundled: dir.path().join("bundled_plugins"),
        native: plugins::native::Manager::new(18322),
        audit: mcp::Audit::default(),
        body_slots: Arc::new(tokio::sync::Semaphore::new(8)),
        workers: Arc::new(tokio::sync::Semaphore::new(4)),
        external_workers: Arc::new(tokio::sync::Semaphore::new(2)),
    });

    let import = "/api/migration/import";
    let bundle = json!({"bundle":{"format":"konoasset-plus-migration-v1","boxes":[{"name":"Migration demo"}]}});
    for (path, payload, stage) in [
        (
            "/api/unity/send",
            json!({"assetId":id,"projectPath":project,"relPath":"test.unitypackage","libraryId":library}),
            "copy",
        ),
        ("/api/migration/export", json!({}), "export"),
        (import, bundle.clone(), "backup"),      // バックアップ
        (import, bundle.clone(), "transaction"), // DB 一括処理後、コミット前
    ] {
        let (ready, started) = std::sync::mpsc::channel();
        let (resume, wait) = std::sync::mpsc::channel();
        let worker = Arc::clone(&server);
        let before = library.clone();
        let running = std::thread::spawn(move || {
            crate::library_io::IO_PAUSE.set(Some((
                stage,
                Box::new(move || {
                    ready.send(()).unwrap();
                    wait.recv_timeout(Duration::from_secs(10)).unwrap();
                }),
            )));
            let req = post_parts("127.0.0.1:18322", path);
            let response = handle(
                &worker,
                req,
                path,
                Some(payload.to_string().as_bytes()),
                Some(&before),
            )
            .unwrap();
            let status = response.status();
            let body = tokio::runtime::Builder::new_current_thread()
                .build()
                .unwrap()
                .block_on(to_bytes(response.into_body(), 4096))
                .unwrap();
            (status, String::from_utf8_lossy(&body).into_owned())
        });
        if started.recv_timeout(Duration::from_secs(5)).is_err() {
            drop(resume);
            panic!("{path}: {:?}", running.join());
        }
        assert!(server.app.try_lock().is_ok(), "{path}");
        let kill = "/api/mcp/kill-switch";
        let req = post_parts("127.0.0.1:18322", kill);
        let token = server.policy.current_token();
        assert_eq!(
            handle(&server, req, kill, Some(b"{}"), None)
                .unwrap()
                .status(),
            StatusCode::OK
        );
        assert_ne!(server.policy.current_token(), token);
        resume.send(()).unwrap();
        let (status, msg) = running.join().unwrap();
        assert_eq!(status, StatusCode::BAD_REQUEST, "{path}: {msg}");
        assert!(msg.contains("変更されました"), "{path}: {msg}");
    }
    let imported_count = || {
        let live = server.app.lock().unwrap();
        live.conn()
            .unwrap()
            .query_row(
                "SELECT count(*) FROM boxes WHERE name = 'Migration demo'",
                [],
                |row| row.get::<_, usize>(0),
            )
            .unwrap()
    };
    assert_eq!(imported_count(), 0);
    let req = post_parts("127.0.0.1:18322", import);
    let response = handle(
        &server,
        req,
        import,
        Some(bundle.to_string().as_bytes()),
        Some(&library),
    )
    .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(imported_count(), 1);
    assert!(
        !project
            .join("KonoAsset_Inbox/Demo/test.unitypackage")
            .exists()
    );
}
