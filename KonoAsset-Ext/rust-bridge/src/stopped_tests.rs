//! このサーバーはテストハーネスだけに含める。製品では本体検出を差し替えない。
use super::{Context, background::Background, http};
use serde_json::json;
use std::{
    env, io,
    path::{Path, PathBuf},
    process::Command,
    sync::{Arc, Mutex},
};

pub(crate) fn inspection_context(root: &Path) -> Context {
    Context {
        path: root.join("config.json"),
        config: json!({
            "plugin_data_dir": root.join("plugin"),
            "port": crate::config::TEST_PORT
        }),
        library_root: root.to_owned(),
        library_id: None,
        managed: false,
        db: None,
        desktop: Default::default(),
        watch_cache: Default::default(),
        settings_changed: tokio::sync::watch::channel(()).0,
        read_snapshot: Default::default(),
    }
}

// 走査開始時に別の読み取り要求を同期実行し、時間に依存せずロック競合を検出する。
thread_local! {
    static INSPECTION: std::cell::Cell<Option<Box<dyn FnOnce()>>> = const { std::cell::Cell::new(None) };
}

pub(crate) fn on_inspection() {
    if let Some(probe) = INSPECTION.take() {
        probe();
    }
}

#[test]
fn inspections_allow_other_requests_and_reject_a_stale_hash_scan() -> anyhow::Result<()> {
    use crate::{assets, storage};
    let temp = tempfile::tempdir()?;
    let root = temp.path();
    std::fs::create_dir_all(root.join("data/avatar"))?;
    std::fs::create_dir_all(root.join("metadata"))?;
    let file = root.join("data/avatar/test.zip");
    std::fs::write(&file, "abc")?;
    let mut ctx = inspection_context(root);
    ctx.db = Some(crate::db::open(&root.join("test.db"))?);
    ctx.library_id = Some("first".into());
    let app = Arc::new(Mutex::new(ctx));
    for (path, body, expected) in [
        ("/api/assets/health-check", None, 200),
        (
            "/api/assets/preview-archive",
            Some(json!({"path":file})),
            200,
        ),
        ("/api/storage/analyze", None, 200),
        ("/api/hashes/scan", Some(json!({})), 409),
    ] {
        let other = Arc::clone(&app);
        INSPECTION.set(Some(Box::new(move || {
            let ctx = other
                .try_lock()
                .unwrap_or_else(|_| panic!("Context locked at {path}"));
            let result = assets::route(&other, ctx, "/api/licenses", "", None).unwrap();
            assert_eq!(result.unwrap().0, 200);
            if path == "/api/hashes/scan" {
                other.lock().unwrap().library_id = Some("second".into());
            }
        })));
        let route = if path.starts_with("/api/assets/") {
            assets::route
        } else {
            storage::route
        };
        let result = route(&app, app.lock().unwrap(), path, "", body.as_ref())?.unwrap();
        assert!(INSPECTION.take().is_none(), "{path}");
        assert_eq!(result.0, expected, "{path}");
        if expected == 409 {
            assert_eq!(result.1["code"], "library_changed");
        }
    }
    let ctx = app.lock().unwrap();
    let count: i64 = ctx
        .conn()?
        .query_row("SELECT COUNT(*) FROM asset_hashes", [], |r| r.get(0))?;
    assert_eq!(count, 0);
    Ok(())
}

#[tokio::test]
async fn serve() -> anyhow::Result<()> {
    let Some(path) = env::var_os("KAP_TEST_CONFIG") else {
        return Ok(());
    };
    let path = PathBuf::from(path);
    assert!(
        path.canonicalize()?
            .starts_with(env::temp_dir().canonicalize()?)
    );
    let ctx = Context::open(path)?;
    if env::var_os("KAP_MOCK_RUNNING").is_some() {
        // ハンドラが誤って true を渡しても保存直前の保護だけで拒否できることを確認する。
        let check = ctx.check_write_with_running(Some(true), true);
        if ctx.config["allow_write_while_running"] == true {
            check?;
        } else {
            assert!(check.unwrap_err().is::<crate::protection::Running>());
        }
    }
    let app = Arc::new(Mutex::new(ctx));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let addr = listener.local_addr()?;
    let router = http::router(app.clone(), PathBuf::from("extension"), addr.port());
    let background =
        (env::var("KAP_TEST_WATCH").as_deref() == Ok("1")).then(|| Background::start(app.clone()));
    println!("http://{addr}/");
    axum::serve(listener, router)
        .with_graceful_shutdown(async {
            tokio::task::spawn_blocking(|| io::copy(&mut io::stdin().lock(), &mut io::sink()))
                .await
                .unwrap()
                .unwrap();
        })
        .await?;
    if let Some(task) = background {
        task.stop(app, true).await?;
    }
    Ok(())
}

fn compare(name: &str, mode: &str) {
    let status = Command::new(if cfg!(windows) { "python" } else { "python3" })
        .args(["-X", "utf8", "-B", "tests/compare.py"])
        .arg(env::current_exe().unwrap())
        .args([name, mode])
        .status()
        .unwrap();
    assert!(status.success(), "HTTP {mode} {name}");
}
#[test]
fn booth() {
    compare("booth", "--mock-stopped");
}
#[test]
fn downloads() {
    compare("downloads", "--mock-stopped");
}
#[test]
fn auto_flush() {
    compare("auto_flush", "--mock-stopped");
}

#[test]
fn running_edits() {
    compare("running_edits", "--mock-running");
}

#[test]
fn archive_and_edit_when_stopped() {
    compare("assets", "--mock-stopped");
}
