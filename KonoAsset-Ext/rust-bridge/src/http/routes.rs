//! 正規化済みのメソッドとパスを一度だけ解決し、認可・CORS・実行先で共有する。
use axum::http::{HeaderMap, Method};

use super::{assets, single};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Access {
    Dashboard,
    Public,
    Health,
    Exchange,
    ExtensionPair,
    Read,
    Write,
    Admin,
    Bearer,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Target {
    Static,
    HealthCheck,
    IssueCode,
    ExchangeCode,
    SessionStatus,
    ExtensionPairOpen,
    ExtensionPairClaim,
    ExtensionIssueCode,
    Config,
    Stats,
    Thumbnail,
    Assets,
    Boxes,
    Storage,
    Downloads,
    Desktop,
    Booth,
    Plugins,
    Migration,
    McpAdmin,
    External,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Scope {
    Global,
    Library,
}

#[derive(Debug)]
pub(super) struct Route {
    pub method: Method,
    pub pattern: &'static str,
    pub access: Access,
    pub target: Target,
    pub scope: Scope,
}

use Access::*;
use Scope::*;
use Target::*;

const fn get(pattern: &'static str, access: Access, target: Target) -> Route {
    Route {
        method: Method::GET,
        pattern,
        access,
        target,
        scope: Global,
    }
}

const fn post(pattern: &'static str, access: Access, target: Target, scope: Scope) -> Route {
    Route {
        method: Method::POST,
        pattern,
        access,
        target,
        scope,
    }
}

// ARCH-01: 公開 GET と認証例外はこの表だけで指定する。書き込みは必ずスコープを明記する。
// H-01: Admin はローカル管理オリジンかつマスタートークン専用。Exchange はローカルでコードを検査する。
pub(super) static ROUTES: &[Route] = &[
    get("/", Dashboard, Static),
    get("/dashboard.html", Dashboard, Static),
    get("/dashboard.css", Public, Static),
    get("/dashboard.js", Public, Static),
    get("/dashboard-health.js", Public, Static),
    get("/dashboard-storage.js", Public, Static),
    get("/dashboard-ui.js", Public, Static),
    get("/dashboard-organize.js", Public, Static),
    get("/dashboard-unity-booth.js", Public, Static),
    get("/dashboard-autocat-modal.js", Public, Static),
    get("/dashboard-downloads-outfits.js", Public, Static),
    get("/i18n.js", Public, Static),
    get("/port_sync.js", Public, Static),
    get("/search-query.js", Public, Static),
    get("/icons/icon-32.png", Public, Static),
    get("/plugin-frame", Public, Static),
    get("/extension-setup-guide.html", Public, Static),
    get("/locales/:locale", Public, Static),
    get("/api/health", Health, HealthCheck),
    post("/api/dashboard-session/issue", Admin, IssueCode, Global),
    post(
        "/api/dashboard-session/exchange",
        Exchange,
        ExchangeCode,
        Global,
    ),
    get("/api/dashboard-session/status", Exchange, SessionStatus),
    post(
        "/api/extension/pairing/open",
        Admin,
        ExtensionPairOpen,
        Global,
    ),
    post(
        "/api/extension/pairing/claim",
        ExtensionPair,
        ExtensionPairClaim,
        Global,
    ),
    post(
        "/api/extension/dashboard-code",
        Write,
        ExtensionIssueCode,
        Global,
    ),
    get("/api/config", Read, Config),
    post("/api/config", Write, Config, Global),
    get("/api/stats", Read, Stats),
    get("/api/shared-bodies", Read, Assets),
    post("/api/shared-bodies", Write, Assets, Global),
    get("/api/categorize/rules", Read, Assets),
    post("/api/categorize/rules", Write, Assets, Global),
    post("/api/categorize/preview", Write, Assets, Library),
    post("/api/categorize/apply", Write, Assets, Library),
    get("/api/licenses", Read, Assets),
    post("/api/licenses/bulk", Write, Assets, Library),
    get("/api/assets", Read, Assets),
    get("/api/assets/unclassified", Read, Assets),
    get("/api/assets/health-check", Read, Assets),
    post("/api/assets/health-check", Write, Assets, Library),
    get("/api/assets/search", Read, Assets),
    post("/api/assets/search", Write, Assets, Library),
    post("/api/assets/preview-archive", Write, Assets, Library),
    post("/api/assets/bulk-update", Write, Assets, Library),
    get("/api/assets/:id/thumbnail", Read, Thumbnail),
    get("/api/assets/:id/compatible", Read, Assets),
    post("/api/assets/:id/extra", Write, Assets, Library),
    post("/api/assets/:id/archive-original", Write, Assets, Library),
    post("/api/assets/:id/boxes", Write, Boxes, Library),
    post("/api/assets/:id/sensitive", Write, Boxes, Library),
    get("/api/boxes", Read, Boxes),
    post("/api/boxes", Write, Boxes, Library),
    post("/api/boxes/create", Write, Boxes, Library),
    post("/api/boxes/move", Write, Boxes, Library),
    post("/api/boxes/import-share", Write, Boxes, Library),
    post("/api/boxes/import-share/preview", Write, Boxes, Library),
    post("/api/boxes/:id", Write, Boxes, Library),
    post("/api/boxes/:id/delete", Write, Boxes, Library),
    post("/api/boxes/:id/clear", Write, Boxes, Library),
    post("/api/boxes/:id/assets/add", Write, Boxes, Library),
    post("/api/boxes/:id/assets/remove", Write, Boxes, Library),
    post("/api/boxes/:id/share", Write, Boxes, Library),
    post(
        "/api/boxes/:id/shared-items/:item/delete",
        Write,
        Boxes,
        Library,
    ),
    post("/api/boxes/:id/shared-items/rematch", Write, Boxes, Library),
    get("/api/hashes/duplicates", Read, Storage),
    post("/api/hashes/scan", Write, Storage, Library),
    get("/api/storage/analyze", Read, Storage),
    get("/api/outfits", Read, Storage),
    post("/api/outfits", Write, Storage, Library),
    get("/api/outfits/:id/credits", Read, Storage),
    post("/api/outfits/:id/delete", Write, Storage, Library),
    post("/api/outfits/:id/send-unity", Admin, Desktop, Library),
    get("/api/backups", Read, Storage),
    post("/api/backups", Write, Storage, Library),
    post("/api/backups/prune", Write, Storage, Library),
    post("/api/backups/delete", Write, Storage, Library),
    post("/api/backups/:id/restore", Write, Storage, Library),
    get("/api/watcher/queue", Read, Downloads),
    post("/api/watcher/scan", Write, Downloads, Library),
    post("/api/watcher/queue/:id/status", Write, Downloads, Library),
    get("/api/downloads/history-dbs", Read, Downloads),
    post("/api/downloads/scan", Write, Downloads, Library),
    post("/api/downloads/import", Write, Downloads, Library),
    post("/api/downloads/auto-link", Write, Downloads, Library),
    get("/api/unity/projects", Read, Desktop),
    post("/api/unity/projects", Admin, Desktop, Global),
    get("/api/unity/history", Read, Desktop),
    get("/api/unity/assets/:id/files", Read, Desktop),
    post("/api/unity/send", Admin, Desktop, Library),
    get("/api/extension/setup-info", Read, Desktop),
    post("/api/extension/ping", Write, Desktop, Global),
    post("/api/extension/open-folder", Admin, Desktop, Global),
    post("/api/extension/open-guide", Admin, Desktop, Global),
    get("/api/shortcuts/status", Read, Desktop),
    post("/api/shortcuts/config", Write, Desktop, Global),
    post("/api/shortcuts/toggle-unity", Write, Desktop, Global),
    get("/api/booth/crawl", Read, Booth),
    post("/api/booth/crawl/add", Write, Booth, Library),
    post("/api/booth/crawl/:id/delete", Write, Booth, Library),
    post("/api/booth/crawl/fetch", Write, Booth, Library),
    post("/api/booth/crawl/register", Write, Booth, Library),
    post("/api/booth/tags/fetch", Write, Booth, Global),
    post("/api/booth/auto-capture", Write, Booth, Library),
    post("/api/booth/flush-purchased", Write, Booth, Library),
    post("/api/booth/backfill-thumbnails", Write, Booth, Library),
    post("/api/vtyle/register", Write, Booth, Library),
    get("/api/updates", Read, Booth),
    post("/api/updates/check", Write, Booth, Library),
    post("/api/updates/:id/dismiss", Write, Booth, Library),
    get("/api/plugins", Read, Plugins),
    get("/api/plugins/orphaned-storage", Read, Plugins),
    get("/api/plugins/bundled", Read, Plugins),
    post("/api/plugins/rescan", Write, Plugins, Global),
    post("/api/plugins/bundled/install", Admin, Plugins, Global),
    post("/api/plugins/native-policy", Admin, Plugins, Global),
    post("/api/plugins/open-folder", Admin, Plugins, Global),
    post("/api/plugins/install/files", Admin, Plugins, Global),
    post("/api/plugins/install/folder", Admin, Plugins, Global),
    post("/api/plugins/install/zip", Admin, Plugins, Global),
    // install という ID も旧来の /install/ 配下に対する管理権限を維持する。
    get("/api/plugins/install/files/*file", Admin, Plugins),
    get("/api/plugins/install/media", Admin, Plugins),
    get("/api/plugins/install/media/:slot", Admin, Plugins),
    post("/api/plugins/install/media/:slot", Admin, Plugins, Global),
    post(
        "/api/plugins/install/media/:slot/delete",
        Admin,
        Plugins,
        Global,
    ),
    get("/api/plugins/install/logs", Admin, Plugins),
    get("/api/plugins/install/storage", Admin, Plugins),
    post("/api/plugins/install/storage", Admin, Plugins, Global),
    get("/api/plugins/:id/files/*file", Read, Plugins),
    get("/api/plugins/:id/media", Read, Plugins),
    get("/api/plugins/:id/media/:slot", Read, Plugins),
    post("/api/plugins/:id/media/:slot", Write, Plugins, Global),
    post(
        "/api/plugins/:id/media/:slot/delete",
        Write,
        Plugins,
        Global,
    ),
    get("/api/plugins/:id/logs", Read, Plugins),
    get("/api/plugins/:id/storage", Read, Plugins),
    post("/api/plugins/:id/storage", Write, Plugins, Global),
    post("/api/plugins/:id/open-folder", Admin, Plugins, Global),
    post("/api/plugins/:id/approve", Admin, Plugins, Global),
    post("/api/plugins/:id/revoke", Admin, Plugins, Global),
    post("/api/plugins/:id/stop", Admin, Plugins, Global),
    post("/api/plugins/:id/uninstall", Admin, Plugins, Global),
    post("/api/plugins/:id/purge-storage", Admin, Plugins, Global),
    post("/api/plugins/:id/toggle", Admin, Plugins, Global),
    get("/api/migration/export", Admin, Migration),
    post("/api/migration/export", Admin, Migration, Global),
    post("/api/migration/preview", Admin, Migration, Global),
    post("/api/migration/import", Admin, Migration, Global),
    get("/api/mcp/openapi", Read, McpAdmin),
    get("/api/mcp/status", Admin, McpAdmin),
    get("/api/mcp/audit", Admin, McpAdmin),
    post("/api/mcp/audit/clear", Admin, McpAdmin, Global),
    post("/api/mcp/kill-switch", Admin, McpAdmin, Global),
    post("/api/mcp/r18", Admin, McpAdmin, Global),
    post("/api/mcp/config", Admin, McpAdmin, Global),
    post("/api/mcp/local-token", Admin, McpAdmin, Global),
    post("/api/mcp/token/rotate", Admin, McpAdmin, Global),
    post("/api/mcp/token/reveal", Admin, McpAdmin, Global),
    post("/api/mcp/local-token/reveal", Admin, McpAdmin, Global),
    post("/mcp", Bearer, External, Global),
    get("/api/v1/status", Bearer, External),
    get("/api/v1/assets", Bearer, External),
    get("/api/v1/assets/:id", Bearer, External),
    get("/api/v1/assets/:id/compatible", Bearer, External),
    get("/api/v1/boxes", Bearer, External),
    get("/api/v1/outfits", Bearer, External),
    get("/api/v1/outfits/:id/credits", Bearer, External),
    get("/api/v1/stats", Bearer, External),
    post("/api/v1/downloads/import", Bearer, External, Global),
];

impl Route {
    fn matches(&self, path: &str) -> bool {
        if !self.pattern.contains([':', '*']) {
            return self.pattern == path;
        }
        let mut segments = path.split('/');
        for expected in self.pattern.split('/') {
            let Some(value) = segments.next() else {
                return false;
            };
            match expected {
                ":id" | ":slot" | ":item" => {
                    if value.is_empty() {
                        return false;
                    }
                }
                ":locale" => {
                    if !assets::valid_locale(value) {
                        return false;
                    }
                }
                "*file" => return !value.is_empty(),
                literal if literal == value => (),
                _ => return false,
            }
        }
        segments.next().is_none()
    }
}

#[derive(Clone, Copy, Debug)]
pub(super) enum Resolution {
    Known(&'static Route),
    Disabled,
    Unknown,
    UnknownExternal,
}

pub(super) fn resolve(method: &Method, path: &str, headers: &HeaderMap) -> Resolution {
    // C-1: 無認証の /api/session トークン払い出しを廃止（Tauri 側は IPC 経由で取得する）。
    if path == "/api/session" {
        return Resolution::Disabled;
    }
    // プリフライトも実際のメソッドの制限に従う。ヘッダーなしの OPTIONS は従来通り GET 優先。
    let lookup = |verb: &str| {
        ROUTES
            .iter()
            .find(|r| r.method.as_str() == verb && r.matches(path))
    };
    let route = if method != Method::OPTIONS {
        lookup(method.as_str())
    } else if headers.contains_key("access-control-request-method") {
        single(headers, "access-control-request-method").and_then(lookup)
    } else {
        lookup("GET").or_else(|| lookup("POST"))
    };
    match route {
        Some(route) => Resolution::Known(route),
        None if crate::mcp::external(path) => Resolution::UnknownExternal,
        None => Resolution::Unknown,
    }
}
