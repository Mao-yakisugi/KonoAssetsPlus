use anyhow::{Context as _, Result, ensure};
use clap::Parser;
use konoasset_bridge::{Context, background::Background, http};
use std::{
    env, io,
    path::PathBuf,
    sync::{Arc, Mutex},
};

#[derive(Parser)]
#[command(name = "KonoAsset-Bridge", version)]
struct Args {
    #[arg(long)]
    config: Option<PathBuf>,
    #[arg(long)]
    host: Option<String>,
    #[arg(long)]
    port: Option<u16>,
    /// フォルダー監視、終了時の自動登録、グローバルホットキーを無効にします。
    #[arg(long)]
    no_watch: bool,
    /// 待受開始時に既定のブラウザーを開きます。
    #[arg(long)]
    open: bool,
    /// 標準入出力で MCP メッセージを中継します。
    #[arg(long)]
    mcp_stdio: bool,
    #[arg(long, hide = true)]
    parent_stdin: bool,
}

#[cfg(windows)]
fn acquire(path: &std::path::Path) -> Result<Option<std::os::windows::io::OwnedHandle>> {
    use sha2::{Digest, Sha256};
    use std::os::windows::io::{FromRawHandle, OwnedHandle};
    use windows_sys::Win32::{
        Foundation::{ERROR_ALREADY_EXISTS, GetLastError},
        System::Threading::CreateMutexW,
    };
    let path = konoasset_bridge::resolve(path)?;
    let key = Sha256::digest(path.to_string_lossy().to_lowercase().as_bytes());
    let name: Vec<u16> = format!("KonoAssetPlusBridge-{key:x}\0")
        .encode_utf16()
        .collect();
    // Python と名前を共有する。所有権を取得せず、最後のハンドルを閉じるまで存続する。
    let raw = unsafe { CreateMutexW(std::ptr::null(), 0, name.as_ptr()) };
    if raw.is_null() {
        return Err(io::Error::last_os_error().into());
    }
    let exists = unsafe { GetLastError() } == ERROR_ALREADY_EXISTS;
    let handle = unsafe { OwnedHandle::from_raw_handle(raw) };
    Ok((!exists).then_some(handle))
}

async fn shutdown(parent: bool) {
    let (tx, rx) = tokio::sync::oneshot::channel();
    if parent {
        // 標準入力のブロッキング読み取りでランタイムの終了を妨げない。
        std::thread::spawn(move || {
            let _ = io::copy(&mut io::stdin().lock(), &mut io::sink());
            let _ = tx.send(());
        });
    }
    tokio::select! {
        _ = tokio::signal::ctrl_c() => {},
        _ = rx, if parent => {},
    }
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<()> {
    let args = Args::parse();
    if args.mcp_stdio {
        return konoasset_bridge::mcp_stdio();
    }
    let exe = env::current_exe()?;
    let root = exe.parent().context("実行ファイルの場所が不明です")?;
    let path = args
        .config
        .unwrap_or_else(|| root.join("plugin_data/config.json"));
    #[cfg(windows)]
    let Some(_instance) = acquire(&path)? else {
        return Ok(());
    };
    let ctx = Context::open(path)?;
    let host = args
        .host
        .as_deref()
        .filter(|s| !s.is_empty())
        .or_else(|| ctx.config["host"].as_str())
        .context("Invalid host")?;
    let configured = u16::try_from(ctx.config["port"].as_u64().context("Invalid port")?)?;
    let port = args.port.unwrap_or(configured);
    ensure!(
        port == 0 || (port == 18322) == (configured == 18322),
        "テスト環境と通常環境のポートは兼用できません"
    );
    let listener = tokio::net::TcpListener::bind((host, port)).await?;
    let addr = listener.local_addr()?;
    let state = Arc::new(Mutex::new(ctx));
    let mut extension = root.join("extension");
    if !extension.exists()
        && root.ends_with("rust-bridge")
        && let Some(parent) = root.parent()
    {
        extension = parent.join("extension");
    }
    let app = http::router(state.clone(), extension, addr.port());
    let background = (!args.no_watch).then(|| Background::start(state.clone()));
    println!(
        "KonoAsset-Ext Bridge v{} running at http://{addr}/",
        konoasset_bridge::VERSION
    );
    if args.open
        && let Err(e) = http::open_dashboard(addr.port())
    {
        eprintln!("ブラウザーを開けませんでした。{e}");
    }
    let (stop, stopped) = tokio::sync::oneshot::channel();
    let server = axum::serve(listener, app)
        .with_graceful_shutdown(async {
            let _ = stopped.await;
        })
        .into_future();
    tokio::pin!(server);
    let result = tokio::select! {
        result = &mut server => result,
        _ = shutdown(args.parent_stdin) => {
            let _ = stop.send(());
            // 読みかけの HTTP 本文で終了が止まらないようにする。
            // 開始済みの同期保存はランタイムの破棄時に完了を待つ。
            tokio::time::timeout(std::time::Duration::from_secs(2), server).await.unwrap_or(Ok(()))
        }
    };
    if let Some(background) = background {
        background.stop(state, args.parent_stdin).await?;
    }
    result?;
    Ok(())
}
