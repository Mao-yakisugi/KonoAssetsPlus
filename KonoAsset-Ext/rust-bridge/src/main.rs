use anyhow::{Context as _, Result, ensure};
use clap::Parser;
use konoasset_bridge::{Context, background::Background, config, http};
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

const APPROVAL_SECRET_HANDSHAKE_PREFIX: &str = "KAP_APPROVAL_SECRET=";
const EXIT_ADDR_IN_USE: i32 = 98;
#[cfg(any(test, windows))]
const EXIT_ALREADY_RUNNING: i32 = 99;

#[cfg(any(test, windows))]
fn duplicate_instance_exit_code(parent_stdin: bool) -> Option<i32> {
    parent_stdin.then_some(EXIT_ALREADY_RUNNING)
}

fn parse_parent_stdin_handshake_line(line: &str) -> Option<String> {
    let trimmed = line.trim_end_matches(['\r', '\n']);
    let secret = trimmed
        .strip_prefix(APPROVAL_SECRET_HANDSHAKE_PREFIX)?
        .trim();
    if secret.is_empty() || secret.contains(['\r', '\n']) {
        return None;
    }
    Some(secret.to_owned())
}

fn read_parent_stdin_until_eof<R: io::BufRead>(mut reader: R, on_secret: impl FnOnce(String)) {
    let mut first_line = String::new();
    if let Ok(n) = reader.read_line(&mut first_line) {
        if n == 0 {
            return;
        }
        if let Some(secret) = parse_parent_stdin_handshake_line(&first_line) {
            on_secret(secret);
        }
    }
    let _ = io::copy(&mut reader, &mut io::sink());
}

fn spawn_parent_stdin_watcher(parent: bool) -> Option<tokio::sync::oneshot::Receiver<()>> {
    if !parent {
        return None;
    }
    let (tx, rx) = tokio::sync::oneshot::channel();
    // 標準入力のブロッキング読み取りでランタイムの終了を妨げない。
    std::thread::spawn(move || {
        let stdin = io::stdin();
        read_parent_stdin_until_eof(io::BufReader::new(stdin.lock()), |secret| {
            let _ = konoasset_bridge::set_parent_approval_secret(secret);
        });
        let _ = tx.send(());
    });
    Some(rx)
}

async fn shutdown(parent_rx: Option<tokio::sync::oneshot::Receiver<()>>) {
    match parent_rx {
        Some(rx) => {
            tokio::select! {
                _ = tokio::signal::ctrl_c() => {},
                _ = rx => {},
            }
        }
        None => {
            let _ = tokio::signal::ctrl_c().await;
        }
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
        if let Some(code) = duplicate_instance_exit_code(args.parent_stdin) {
            eprintln!("BRIDGE_ERROR:ALREADY_RUNNING {}", path.display());
            std::process::exit(code);
        }
        return Ok(());
    };
    let ctx = Context::open(path)?;
    let host = args
        .host
        .as_deref()
        .filter(|s| !s.is_empty())
        .or_else(|| ctx.config["host"].as_str())
        .context("Invalid host")?;
    let allow_non_loopback = allow_non_loopback_from_env();
    check_bind_host(host, allow_non_loopback)?;
    let configured = u16::try_from(ctx.config["port"].as_u64().context("Invalid port")?)?;
    let port = args.port.unwrap_or(configured);
    ensure!(
        port == 0 || config::is_test_port_num(port) == config::is_test_port_num(configured),
        "テスト環境と通常環境のポートは兼用できません"
    );
    let listener = match tokio::net::TcpListener::bind((host, port)).await {
        Ok(listener) => listener,
        Err(err) if err.kind() == std::io::ErrorKind::AddrInUse => {
            eprintln!("BRIDGE_ERROR:ADDR_IN_USE {host}:{port} ({err})");
            std::process::exit(EXIT_ADDR_IN_USE);
        }
        Err(err) => return Err(err.into()),
    };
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
    let parent_rx = spawn_parent_stdin_watcher(args.parent_stdin);
    let (stop, stopped) = tokio::sync::oneshot::channel();
    let server = axum::serve(listener, app)
        .with_graceful_shutdown(async {
            let _ = stopped.await;
        })
        .into_future();
    tokio::pin!(server);
    let result = tokio::select! {
        result = &mut server => result,
        _ = shutdown(parent_rx) => {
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

/// LOW-01: リリースビルドでは平文 HTTP の非ループバックバインドを完全に禁止する。
/// デバッグビルドのみ開発・試験用途として `KAP_ALLOW_NON_LOOPBACK_BIND=1` を受け付ける。
fn allow_non_loopback_from_env() -> bool {
    #[cfg(debug_assertions)]
    {
        env::var("KAP_ALLOW_NON_LOOPBACK_BIND").as_deref() == Ok("1")
    }
    #[cfg(not(debug_assertions))]
    {
        false
    }
}

fn is_loopback_host(host: &str) -> bool {
    matches!(
        host.trim().to_ascii_lowercase().as_str(),
        "127.0.0.1" | "::1" | "[::1]" | "localhost"
    )
}

fn check_bind_host(host: &str, allow_non_loopback: bool) -> Result<()> {
    let permitted = cfg!(debug_assertions) && allow_non_loopback;
    ensure!(
        permitted || is_loopback_host(host),
        "Refusing to bind to non-loopback host '{host}'. Use 127.0.0.1, ::1, or localhost."
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loopback_host_validation_rejects_non_loopback_without_opt_in() {
        for ok in [
            "127.0.0.1",
            "::1",
            "[::1]",
            "localhost",
            "LOCALHOST",
            " 127.0.0.1 ",
        ] {
            assert!(is_loopback_host(ok), "expected loopback: {ok}");
            assert!(check_bind_host(ok, false).is_ok());
        }
        for bad in ["0.0.0.0", "::", "192.168.1.10", "example.com", ""] {
            assert!(!is_loopback_host(bad), "expected non-loopback: {bad}");
            assert!(check_bind_host(bad, false).is_err());
            assert!(check_bind_host(bad, true).is_ok());
        }
    }

    #[test]
    fn parent_stdin_handshake_parses_first_line_once_and_ignores_invalid() {
        assert_eq!(
            parse_parent_stdin_handshake_line("KAP_APPROVAL_SECRET=abc123\n"),
            Some("abc123".to_string())
        );
        assert_eq!(
            parse_parent_stdin_handshake_line("KAP_APPROVAL_SECRET=abc123\r\n"),
            Some("abc123".to_string())
        );
        assert_eq!(
            parse_parent_stdin_handshake_line("KAP_APPROVAL_SECRET=\n"),
            None
        );
        assert_eq!(parse_parent_stdin_handshake_line("OTHER=abc123\n"), None);

        let mut captured = Vec::new();
        let input = b"KAP_APPROVAL_SECRET=first-secret\nKAP_APPROVAL_SECRET=second-secret\n";
        read_parent_stdin_until_eof(io::Cursor::new(&input[..]), |s| captured.push(s));
        assert_eq!(captured, vec!["first-secret".to_string()]);

        let mut empty_captured = Vec::new();
        read_parent_stdin_until_eof(io::Cursor::new(b""), |s| empty_captured.push(s));
        assert!(empty_captured.is_empty());
    }

    #[test]
    fn duplicate_instance_reports_exit_code_only_for_managed_parent_launch() {
        assert_eq!(duplicate_instance_exit_code(false), None);
        assert_eq!(
            duplicate_instance_exit_code(true),
            Some(EXIT_ALREADY_RUNNING)
        );
    }
}
