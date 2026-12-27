mod assets;
mod handler;
mod path;
mod policy;
mod response;
mod routes;
mod sessions;
mod transport;

#[cfg(test)]
mod tests;

use axum::Router;
use policy::Policy;
pub(crate) use policy::single;
use response::unknown_endpoint;
pub(crate) use response::{error, file_body, respond};
use std::{path::PathBuf, sync::Arc};
use transport::serve;

use crate::{App, VERSION, mcp, plugins};

const JSON: &str = "application/json; charset=utf-8";
const MAX_BODY: usize = 10 * 1024 * 1024;
const TOKEN: &str = "x-konoasset-token";
const LIBRARY: &str = "x-konoasset-library-id";

struct Server {
    app: App,
    read_snapshot: Arc<std::sync::RwLock<crate::ReadSnapshot>>,
    extension: PathBuf,
    policy: Policy,
    port: u16,
    bundled: PathBuf,
    native: plugins::native::Manager,
    audit: mcp::Audit,
    body_slots: Arc<tokio::sync::Semaphore>,
    workers: Arc<tokio::sync::Semaphore>,
    external_workers: Arc<tokio::sync::Semaphore>,
}

pub fn open_dashboard(port: u16) -> anyhow::Result<()> {
    if std::env::var("KONOASSET_DISABLE_OS_OPEN").as_deref() != Ok("1") {
        crate::desktop::open_local_http_url(port, "/")?;
    }
    Ok(())
}

pub fn router(app: App, extension: PathBuf, port: u16) -> Router {
    let dev = std::env::var("KAP_DEV_SERVER").as_deref() == Ok("1");
    // 認証と接続元の設定は /api/config の更新対象外。
    let mut bundled = extension.with_file_name("bundled_plugins");
    let native = plugins::native::Manager::new(port);
    let (policy, audit, read_snapshot) = {
        let mut ctx = app.lock().unwrap_or_else(|e| e.into_inner());
        let fixture = cfg!(debug_assertions) && std::env::var_os("KAP_TEST_WEB_FIXTURES").is_some();
        if fixture && !bundled.exists() {
            bundled = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../bundled_plugins");
        }
        if !fixture
            && !crate::config::is_test_port_num(port)
            && !crate::config::is_test_port(&ctx.config)
            && let Err(e) = plugins::initialize(&mut ctx, &bundled)
        {
            eprintln!("同梱プラグインを初期化できませんでした。{e}");
        }
        native.set_max_processes(
            ctx.config["max_native_plugin_processes"]
                .as_u64()
                .unwrap_or(5) as usize,
        );
        let plugin_dir = crate::config::plugin(&ctx.config);
        if ctx.config["allow_native_plugins"] == true {
            native.sync(&plugin_dir.join("plugins"), true);
        }
        ctx.sync_read_snapshot();
        (
            Policy::new(&ctx.config, port, dev),
            mcp::Audit::open(&plugin_dir),
            ctx.read_snapshot(),
        )
    };
    Router::new().fallback(serve).with_state(Arc::new(Server {
        app,
        read_snapshot,
        extension,
        policy,
        bundled,
        native,
        audit,
        port,
        body_slots: Arc::new(tokio::sync::Semaphore::new(8)),
        workers: Arc::new(tokio::sync::Semaphore::new(4)),
        external_workers: Arc::new(tokio::sync::Semaphore::new(2)),
    }))
}
