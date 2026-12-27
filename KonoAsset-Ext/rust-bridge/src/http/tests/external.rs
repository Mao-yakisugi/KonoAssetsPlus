use super::matrix::{BAD, EXTERNAL_GET, EXTERNAL_POST, HOST, LOCAL};
use super::*;

fn server(dir: &std::path::Path) -> Arc<Server> {
    let lib = dir.join("library");
    let plugin = dir.join("plugins");
    std::fs::create_dir_all(lib.join("metadata")).unwrap();
    std::fs::create_dir_all(&plugin).unwrap();
    let cfg_path = dir.join("config.json");
    std::fs::write(
        &cfg_path,
        serde_json::to_vec(&json!({
            "konoasset_data_dir": lib, "plugin_data_dir": plugin, "port":18321,
            "watch_dirs": [], "unity_projects": [], "api_token":"master-secret",
            "require_auth_token": true, "mcp_enabled":false, "rest_api_enabled":false,
            "mcp_token":"ordinary-secret", "mcp_local_full_token":"local-secret",
            "mcp_local_full_token_enabled":false, "mcp_allow_write":false,
        }))
        .unwrap(),
    )
    .unwrap();
    let ctx = crate::Context::open(cfg_path).unwrap();
    ctx.sync_read_snapshot();
    Arc::new(Server {
        read_snapshot: ctx.read_snapshot(),
        policy: Policy::new(&ctx.config, 18321, false),
        app: Arc::new(std::sync::Mutex::new(ctx)),
        extension: dir.join("extension"),
        bundled: dir.to_owned(),
        native: plugins::native::Manager::new(18321),
        audit: mcp::Audit::default(),
        port: 18321,
        body_slots: Arc::new(tokio::sync::Semaphore::new(8)),
        workers: Arc::new(tokio::sync::Semaphore::new(4)),
        external_workers: Arc::new(tokio::sync::Semaphore::new(2)),
    })
}

async fn call(
    server: &Arc<Server>,
    method: &Method,
    path: &str,
    origin: &str,
    auth: &str,
) -> (u16, Value) {
    let mut builder = Request::builder()
        .method(method.clone())
        .uri(path)
        .header(header::HOST, HOST)
        .header(header::ORIGIN, origin)
        .header(TOKEN, "master-secret");
    if !auth.is_empty() {
        builder = builder.header(header::AUTHORIZATION, auth);
    }
    let body = if path == "/mcp" {
        Body::from(r#"{"jsonrpc":"2.0","method":"ping","id":1}"#)
    } else {
        Body::empty()
    };
    let response = serve(State(server.clone()), builder.body(body).unwrap()).await;
    let status = response.status().as_u16();
    let bytes = to_bytes(response.into_body(), 1024 * 1024).await.unwrap();
    let text = std::str::from_utf8(&bytes).unwrap();
    for secret in [
        "master-secret",
        "ordinary-secret",
        "local-secret",
        BAD,
        "secret.psd",
    ] {
        assert!(
            !text.contains(secret),
            "応答に秘匿情報が含まれています {method} {path}"
        );
    }
    (status, serde_json::from_slice(&bytes).unwrap_or_default())
}

#[tokio::test]
async fn bearer_matrix_checks_every_external_method_before_dispatch() {
    let dir = tempfile::tempdir().unwrap();
    let server = server(dir.path());
    let external = EXTERNAL_GET
        .iter()
        .map(|p| (Method::GET, *p))
        .chain(EXTERNAL_POST.iter().map(|p| (Method::POST, *p)))
        .chain([
            (Method::GET, "/mcp"),
            (Method::GET, "/api/v1/secret.psd"),
            (Method::POST, "/api/v1/status"),
        ])
        .collect::<Vec<_>>();
    for (method, path) in &external {
        assert_eq!(
            call(&server, method, path, LOCAL, "Bearer ordinary-secret")
                .await
                .0,
            503,
            "{method} {path}"
        );
    }
    {
        let mut ctx = server.app.lock().unwrap();
        ctx.config["mcp_enabled"] = json!(true);
        ctx.config["rest_api_enabled"] = json!(true);
        ctx.sync_read_snapshot();
    }
    for (method, path) in &external {
        for (origin, auth, expected) in [
            (LOCAL, "", 401),
            (LOCAL, "Bearer invalid", 401),
            (LOCAL, "Bearer local-secret", 401),
            (BAD, "Bearer ordinary-secret", 403),
        ] {
            assert_eq!(
                call(&server, method, path, origin, auth).await.0,
                expected,
                "{method} {path}"
            );
        }
    }
    {
        let mut ctx = server.app.lock().unwrap();
        ctx.config["mcp_local_full_token_enabled"] = json!(true);
        ctx.sync_read_snapshot();
    }
    for (auth, scope) in [
        ("Bearer ordinary-secret", "standard"),
        ("Bearer local-secret", "local_full"),
    ] {
        for (method, path) in &external {
            let expected = match *path {
                "/mcp" if *method == Method::GET => 405,
                "/api/v1/downloads/import" => 403,
                "/api/v1/assets/test"
                | "/api/v1/assets/test/compatible"
                | "/api/v1/outfits/test/credits"
                | "/api/v1/secret.psd" => 404,
                "/api/v1/status" if *method == Method::POST => 404,
                _ => 200,
            };
            let (status, value) = call(&server, method, path, LOCAL, auth).await;
            assert_eq!(status, expected, "{scope} {method} {path}");
            if *path == "/api/v1/status" && *method == Method::GET {
                assert_eq!(value["tokenScope"], scope);
                assert_eq!(value["allowWrite"], false);
                assert_eq!(value["allowSensitive"], false);
            }
        }
    }
}

#[tokio::test]
async fn duplicate_security_headers_are_rejected_and_dashboard_is_secret_free() {
    let dir = tempfile::tempdir().unwrap();
    let server = server(dir.path());
    for (path, name, value, expected) in [
        ("/api/health", "host", HOST, 403),
        ("/api/health", "origin", LOCAL, 403),
        ("/api/stats", TOKEN, "master-secret", 401),
        ("/", "sec-fetch-site", "same-origin", 403),
        ("/", "sec-fetch-dest", "document", 403),
        (
            "/api/unity/projects",
            "access-control-request-method",
            "GET",
            404,
        ),
    ] {
        let mut builder = Request::builder().uri(path);
        if name != "host" {
            builder = builder.header(header::HOST, HOST);
        }
        if name == "access-control-request-method" {
            builder = builder
                .method(Method::OPTIONS)
                .header(TOKEN, "master-secret");
        }
        let request = builder
            .header(name, value)
            .header(name, value)
            .body(Body::empty())
            .unwrap();
        let response = serve(State(server.clone()), request).await;
        assert_eq!(response.status().as_u16(), expected, "{name}");
    }
    assert_eq!(
        call(&server, &Method::GET, "/dashboard.html", LOCAL, "")
            .await
            .0,
        200
    );
}
