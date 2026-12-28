//! 旧経路の具体例と期待値を実装側の登録表から独立に保持する。
use super::*;
use std::collections::HashSet;

pub(super) const HOST: &str = "127.0.0.1:18321";
pub(super) const LOCAL: &str = "http://localhost:18321";
const EXTRA: &str = "http://localhost:3000";
const EXTENSION: &str = "chrome-extension://abcdef";
pub(super) const BAD: &str = "https://invalid.example";

// 列はローカルのトークンなし・誤り・マスター・セッション・認証設定OFF時のなし、
// 追加 Origin のマスター、拡張のマスター・セッション、不正 Origin のマスター、拡張の OPTIONS。
// 200 は HTTP 認可通過を示す。外部 API の Bearer 検証は下の実リクエストでも確認する。
type Expected = [u16; 10];
const STATIC: Expected = [200, 200, 200, 200, 200, 200, 200, 200, 200, 200];
const PAGE: Expected = [200, 200, 200, 200, 200, 200, 403, 403, 403, 200];
const HEALTH: Expected = [200, 200, 200, 200, 200, 200, 200, 200, 403, 200];
const EXCHANGE: Expected = [200, 200, 200, 200, 200, 403, 403, 403, 403, 403];
const EXT_PAIR: Expected = [403, 403, 403, 403, 403, 403, 403, 403, 403, 403];
const EXT_CODE: Expected = [401, 401, 200, 401, 401, 200, 200, 401, 403, 200];
const READ: Expected = [401, 401, 200, 200, 401, 200, 200, 401, 403, 200];
const WRITE: Expected = [401, 401, 200, 200, 401, 200, 200, 401, 403, 200];
const ADMIN: Expected = [401, 401, 200, 403, 401, 403, 403, 403, 403, 403];

pub(super) const EXTERNAL_GET: &[&str] = &[
    "/api/v1/status",
    "/api/v1/assets",
    "/api/v1/assets/test",
    "/api/v1/assets/test/compatible",
    "/api/v1/boxes",
    "/api/v1/outfits",
    "/api/v1/outfits/test/credits",
    "/api/v1/stats",
];
pub(super) const EXTERNAL_POST: &[&str] = &["/mcp", "/api/v1/downloads/import"];

const GROUPS: &[(Method, Expected, &[&str])] = &[
    (Method::GET, PAGE, &["/", "/dashboard.html"]),
    (
        Method::GET,
        STATIC,
        &[
            "/dashboard.css",
            "/dashboard.js",
            "/dashboard-health.js",
            "/dashboard-storage.js",
            "/dashboard-ui.js",
            "/dashboard-organize.js",
            "/dashboard-unity-booth.js",
            "/dashboard-autocat-modal.js",
            "/dashboard-downloads-outfits.js",
            "/i18n.js",
            "/port_sync.js",
            "/search-query.js",
            "/icons/icon-32.png",
            "/plugin-frame",
            "/extension-setup-guide.html",
            "/locales/zh-CN.json",
        ],
    ),
    (Method::GET, HEALTH, &["/api/health"]),
    (Method::GET, EXCHANGE, &["/api/dashboard-session/status"]),
    (Method::POST, EXCHANGE, &["/api/dashboard-session/exchange"]),
    (Method::POST, EXT_PAIR, &["/api/extension/pairing/claim"]),
    (Method::POST, EXT_CODE, &["/api/extension/dashboard-code"]),
    (
        Method::GET,
        READ,
        &[
            "/api/stats",
            "/api/config",
            "/api/assets",
            "/api/assets/unclassified",
            "/api/assets/health-check",
            "/api/assets/search",
            "/api/assets/a/compatible",
            "/api/assets/a/thumbnail",
            "/api/licenses",
            "/api/categorize/rules",
            "/api/shared-bodies",
            "/api/boxes",
            "/api/backups",
            "/api/hashes/duplicates",
            "/api/storage/analyze",
            "/api/outfits",
            "/api/outfits/a/credits",
            "/api/booth/crawl",
            "/api/updates",
            "/api/watcher/queue",
            "/api/downloads/history-dbs",
            "/api/extension/setup-info",
            "/api/shortcuts/status",
            "/api/unity/projects",
            "/api/unity/history",
            "/api/unity/assets/a/files",
            "/api/plugins",
            "/api/plugins/bundled",
            "/api/plugins/orphaned-storage",
            "/api/plugins/demo/files/ui/main.js",
            "/api/plugins/demo/media",
            "/api/plugins/demo/media/bg",
            "/api/plugins/demo/logs",
            "/api/plugins/demo/storage",
            "/api/mcp/openapi",
        ],
    ),
    (
        Method::POST,
        WRITE,
        &[
            "/api/config",
            "/api/assets/search",
            "/api/assets/health-check",
            "/api/assets/preview-archive",
            "/api/assets/bulk-update",
            "/api/assets/a/extra",
            "/api/assets/a/archive-original",
            "/api/assets/a/boxes",
            "/api/assets/a/sensitive",
            "/api/licenses/bulk",
            "/api/shared-bodies",
            "/api/categorize/preview",
            "/api/categorize/apply",
            "/api/categorize/rules",
            "/api/boxes",
            "/api/boxes/create",
            "/api/boxes/move",
            "/api/boxes/import-share",
            "/api/boxes/import-share/preview",
            "/api/boxes/b",
            "/api/boxes/b/delete",
            "/api/boxes/b/clear",
            "/api/boxes/b/share",
            "/api/boxes/b/assets/add",
            "/api/boxes/b/assets/remove",
            "/api/boxes/b/shared-items/rematch",
            "/api/boxes/box-11/shared-items/1/delete",
            "/api/hashes/scan",
            "/api/outfits",
            "/api/outfits/o/delete",
            "/api/backups",
            "/api/backups/prune",
            "/api/backups/delete",
            "/api/backups/b/restore",
            "/api/booth/tags/fetch",
            "/api/booth/auto-capture",
            "/api/booth/flush-purchased",
            "/api/booth/backfill-thumbnails",
            "/api/booth/crawl/add",
            "/api/booth/crawl/42/delete",
            "/api/booth/crawl/fetch",
            "/api/booth/crawl/register",
            "/api/vtyle/register",
            "/api/updates/check",
            "/api/updates/42/dismiss",
            "/api/watcher/scan",
            "/api/watcher/queue/2/status",
            "/api/downloads/scan",
            "/api/downloads/import",
            "/api/downloads/auto-link",
            "/api/extension/ping",
            "/api/shortcuts/config",
            "/api/shortcuts/toggle-unity",
            "/api/plugins/rescan",
            "/api/plugins/demo/storage",
            "/api/plugins/demo/media/bg",
            "/api/plugins/demo/media/bg/delete",
        ],
    ),
    (
        Method::GET,
        ADMIN,
        &[
            "/api/migration/export",
            "/api/mcp/status",
            "/api/mcp/audit",
            "/api/plugins/install/logs",
            "/api/plugins/install/storage",
            "/api/plugins/install/files/ui/main.js",
            "/api/plugins/install/media",
            "/api/plugins/install/media/icon",
        ],
    ),
    (
        Method::POST,
        ADMIN,
        &[
            "/api/dashboard-session/issue",
            "/api/unity/projects",
            "/api/unity/send",
            "/api/outfits/a/send-unity",
            "/api/extension/open-folder",
            "/api/extension/open-guide",
            "/api/extension/pairing/open",
            "/api/migration/export",
            "/api/migration/import",
            "/api/migration/preview",
            "/api/mcp/config",
            "/api/mcp/audit/clear",
            "/api/mcp/kill-switch",
            "/api/mcp/token/reveal",
            "/api/mcp/token/rotate",
            "/api/mcp/r18",
            "/api/mcp/local-token",
            "/api/mcp/local-token/reveal",
            "/api/plugins/native-policy",
            "/api/plugins/open-folder",
            "/api/plugins/bundled/install",
            "/api/plugins/install/files",
            "/api/plugins/install/folder",
            "/api/plugins/install/zip",
            "/api/plugins/install/storage",
            "/api/plugins/install/media/icon",
            "/api/plugins/install/media/icon/delete",
            "/api/plugins/demo/open-folder",
            "/api/plugins/demo/approve",
            "/api/plugins/demo/revoke",
            "/api/plugins/demo/stop",
            "/api/plugins/demo/uninstall",
            "/api/plugins/demo/purge-storage",
            "/api/plugins/demo/toggle",
        ],
    ),
    (
        Method::GET,
        [200, 200, 200, 200, 200, 200, 200, 200, 403, 200],
        EXTERNAL_GET,
    ),
    (
        Method::POST,
        [200, 200, 200, 200, 200, 200, 200, 200, 403, 200],
        EXTERNAL_POST,
    ),
];

fn make_policy(required: bool) -> Policy {
    Policy::new(
        &json!({
            "api_token": "master",
            "require_auth_token": required,
            "allowed_origins": [EXTRA],
            "allowed_extension_ids": ["abcdef"]
        }),
        18321,
        false,
    )
}

fn session(policy: &Policy) -> String {
    let code = policy.issue_dashboard_code().unwrap();
    match policy.exchange_dashboard_code(&code).unwrap() {
        super::super::sessions::ExchangeResult::Issued(token) => token,
        other => panic!("expected issued session token, got {other:?}"),
    }
}

#[test]
fn every_method_and_path_matches_the_legacy_authorization_matrix() {
    let strict = make_policy(true);
    let relaxed = make_policy(false);
    let session = session(&strict);
    let mut covered = HashSet::new();
    for (method, expected, paths) in GROUPS {
        for &path in *paths {
            let mut req = parts(HOST, path);
            req.method = method.clone();
            let Resolution::Known(route) = routes::resolve(method, path, &req.headers) else {
                panic!("未登録 {method} {path}");
            };
            assert!(
                covered.insert((method, route.pattern)),
                "重複 {method} {path}"
            );
            for (i, (policy, origin, token)) in [
                (&strict, LOCAL, ""),
                (&strict, LOCAL, "wrong"),
                (&strict, LOCAL, "master"),
                (&strict, LOCAL, session.as_str()),
                (&relaxed, LOCAL, ""),
                (&strict, EXTRA, "master"),
                (&strict, EXTENSION, "master"),
                (&strict, EXTENSION, session.as_str()),
                (&strict, BAD, "master"),
                (&strict, EXTENSION, ""),
            ]
            .into_iter()
            .enumerate()
            {
                req.headers.remove(TOKEN);
                if !token.is_empty() {
                    req.headers.insert(TOKEN, token.parse().unwrap());
                }
                if i == 9 {
                    req.method = Method::OPTIONS;
                    req.headers.insert(
                        header::ACCESS_CONTROL_REQUEST_METHOD,
                        method.as_str().parse().unwrap(),
                    );
                    assert_eq!(
                        policy.allows_with_headers(origin, &req.method, path, &req.headers),
                        expected[i] == 200,
                        "CORS {method} {path}"
                    );
                }
                let actual = policy
                    .authorize(&req, origin)
                    .map_or_else(|e| e.0.as_u16(), |_| 200);
                assert_eq!(actual, expected[i], "{method} {path} 列 {i}");
            }
            req.headers.clear();
            req.headers
                .insert(TOKEN, HeaderValue::from_static("master"));
            assert_eq!(
                strict.authorize(&req, LOCAL).unwrap_err().0,
                StatusCode::FORBIDDEN,
                "Host 欠落 {path}"
            );
        }
    }
    for route in routes::ROUTES {
        assert!(
            covered.contains(&(&route.method, route.pattern)),
            "期待値のない経路 {route:?}"
        );
    }
    assert_eq!(covered.len(), routes::ROUTES.len());
}

#[test]
fn unmapped_verbs_and_paths_never_reach_a_handler() {
    for required in [false, true] {
        let policy = make_policy(required);
        for path in [
            "/api/session",
            "/unknown",
            "/api/config/extra",
            "/api/mcp",
            "/api/mcp/status/extra",
            "/api/plugins/demo/not-an-action",
            "/api/plugins/demo/approve/nested",
            "/api/migration/future",
            "/api/assets/a/b/thumbnail",
            "/locales/dir/en.json",
            "/locales/en.js",
            "/api/v1/missing",
        ] {
            for verb in [
                Method::GET,
                Method::POST,
                Method::PUT,
                Method::PATCH,
                Method::DELETE,
                Method::OPTIONS,
                Method::HEAD,
            ] {
                let mut req = parts(HOST, path);
                req.method = verb.clone();
                req.headers
                    .insert(TOKEN, HeaderValue::from_static("master"));
                assert!(policy.authorize(&req, LOCAL).is_err(), "{verb} {path}");
                assert!(!policy.allows_with_headers(LOCAL, &verb, path, &req.headers));
            }
        }
        for (method, _, paths) in GROUPS {
            for &path in *paths {
                let mut req = parts(HOST, path);
                req.headers
                    .insert(TOKEN, HeaderValue::from_static("master"));
                for verb in [
                    Method::DELETE,
                    Method::HEAD,
                    Method::PUT,
                    Method::PATCH,
                    Method::GET,
                    Method::POST,
                ] {
                    if verb == *method
                        || GROUPS
                            .iter()
                            .any(|(v, _, examples)| v == verb && examples.contains(&path))
                    {
                        continue;
                    }
                    req.method = verb.clone();
                    assert!(policy.authorize(&req, LOCAL).is_err(), "{verb} {path}");
                }
            }
        }
    }
}

#[test]
fn security_and_unknown_keys_require_local_master() {
    let policy = make_policy(true);
    let mut req = post_parts(HOST, "/api/config");
    let session = session(&policy);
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
        "future_unknown_key",
    ] {
        let body = json!({"ui_lang": "ja", (key): true});
        for (origin, token, expected) in [
            (EXTENSION, "master", 403),
            (EXTRA, "master", 403),
            (LOCAL, session.as_str(), 403),
            (LOCAL, "wrong", 401),
            (LOCAL, "master", 200),
        ] {
            req.headers.insert(header::ORIGIN, origin.parse().unwrap());
            req.headers.insert(TOKEN, token.parse().unwrap());
            let actual = policy
                .check_config(&req.headers, &body)
                .map_or_else(|e| e.0.as_u16(), |_| 200);
            assert_eq!(actual, expected, "{key} {origin}");
            assert!(
                policy
                    .check_config(
                        &req.headers,
                        &json!({"libraryId": "example", "ui_lang":"ja"})
                    )
                    .is_ok()
            );
        }
    }
}
