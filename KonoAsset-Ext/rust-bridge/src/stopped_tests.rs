//! このサーバーはテストハーネスだけに含める。製品では本体検出を差し替えない。
use super::{Context, background::Background, http};
use std::{
    env, io,
    path::PathBuf,
    process::Command,
    sync::{Arc, Mutex},
};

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
    let app = Arc::new(Mutex::new(Context::open(path)?));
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

fn compare(name: &str) {
    let status = Command::new(if cfg!(windows) { "python" } else { "python3" })
        .args(["-X", "utf8", "-B", "tests/compare.py"])
        .arg(env::current_exe().unwrap())
        .args([name, "--mock-stopped"])
        .status()
        .unwrap();
    assert!(status.success(), "停止中の互換試験失敗 {name}");
}
#[test]
fn booth() {
    compare("booth");
}
#[test]
fn downloads() {
    compare("downloads");
}
#[test]
fn auto_flush() {
    compare("auto_flush");
}
