//! Tauri / specta の公開コマンドを維持し、検証と通信を分離する。
mod config;
mod http;
mod iframe;
mod mcp;
mod media;
mod migration;
mod open;
mod plugins;
mod ports;
mod proxy;
mod unity;

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LocalBridgeFetchResponse {
    pub status: u16,
    pub content_type: Option<String>,
    pub body_base64: String,
}
pub use config::*;
pub use iframe::*;
pub use mcp::*;
pub use media::*;
pub use migration::*;
pub use open::*;
pub use plugins::*;
pub use ports::*;
pub use proxy::*;
pub use unity::*;

#[cfg(test)]
mod tests;

#[cfg(any(test, all(windows, not(feature = "e2e"))))]
fn ensure_native_confirmation(confirmed: bool, action: &str) -> Result<(), String> {
    if confirmed {
        Ok(())
    } else {
        Err(format!("{action} was cancelled by the user"))
    }
}

/// 特権 POST はネイティブ確認が完了してから管理下のブリッジへ送信する。
async fn confirmed_bridge_post(
    app: tauri::AppHandle,
    path: String,
    body: String,
    action: &'static str,
    #[cfg(all(windows, not(feature = "e2e")))] confirm: impl FnOnce() -> bool + Send + 'static,
) -> Result<LocalBridgeFetchResponse, String> {
    confirmed_bridge_post_with_headers(
        app,
        path,
        vec![],
        body,
        action,
        #[cfg(all(windows, not(feature = "e2e")))]
        confirm,
    )
    .await
}

/// ライブラリ境界ヘッダ (`X-KonoAsset-Library-Id`) 等を伴う特権 POST をネイティブ確認後に送信する。
async fn confirmed_bridge_post_with_headers(
    app: tauri::AppHandle,
    path: String,
    extra_headers: Vec<(String, String)>,
    body: String,
    action: &'static str,
    #[cfg(all(windows, not(feature = "e2e")))] confirm: impl FnOnce() -> bool + Send + 'static,
) -> Result<LocalBridgeFetchResponse, String> {
    #[cfg(all(windows, not(feature = "e2e")))]
    {
        let confirmed = tokio::task::spawn_blocking(confirm)
            .await
            .map_err(|e| format!("Failed to run native confirmation: {e}"))?;
        ensure_native_confirmation(confirmed, action)?;
        let mut headers = vec![("content-type".to_string(), "application/json".to_string())];
        headers.extend(extra_headers);
        http::execute_verified_bridge_fetch(app, path, "POST", headers, Some(body)).await
    }
    #[cfg(not(all(windows, not(feature = "e2e"))))]
    {
        let _ = (app, path, extra_headers, body);
        Err(format!("{action} requires native confirmation"))
    }
}
