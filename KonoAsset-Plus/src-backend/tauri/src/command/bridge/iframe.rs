#[cfg(all(windows, not(feature = "e2e")))]
use super::http::execute_verified_bridge_fetch;
#[cfg(any(test, all(windows, not(feature = "e2e"))))]
use super::{LocalBridgeFetchResponse, http::decode_base64_bytes};
#[cfg(any(test, all(windows, not(feature = "e2e"))))]
use std::time::{Duration, Instant};
use tauri::AppHandle;

#[cfg(test)]
pub(super) fn is_allowed_iframe_auth_url(raw_url: &str, expected_origin: &str) -> bool {
    let Some(rest) = raw_url.strip_prefix(expected_origin) else {
        return false;
    };
    if rest.is_empty() {
        return true;
    }
    if !rest.starts_with(['/', '?', '#']) {
        return false;
    }
    let path = rest.split(['?', '#']).next().unwrap_or("");
    matches!(path, "" | "/" | "/dashboard.html")
}

#[cfg(any(test, all(windows, not(feature = "e2e"))))]
pub(super) fn validate_iframe_handshake_nonce(nonce: &str) -> Result<&str, String> {
    if !(16..=128).contains(&nonce.len())
        || !nonce
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err("Invalid iframe handshake nonce".to_string());
    }
    Ok(nonce)
}

// 交換コードの有効期間と同じ30秒間は再送を拒否する。未失効の記録は追い出さない。
#[cfg(any(test, all(windows, not(feature = "e2e"))))]
const IFRAME_ISSUE_WINDOW: Duration = Duration::from_secs(30);
#[cfg(any(test, all(windows, not(feature = "e2e"))))]
const MAX_IFRAME_ATTEMPTS: usize = 8;

#[cfg(any(test, all(windows, not(feature = "e2e"))))]
fn consume_iframe_nonce_at(
    attempts: &mut Vec<(Instant, String)>,
    nonce: &str,
    now: Instant,
) -> Result<(), String> {
    let nonce = validate_iframe_handshake_nonce(nonce)?;
    attempts.retain(|(at, _)| now.saturating_duration_since(*at) < IFRAME_ISSUE_WINDOW);
    if attempts.iter().any(|(_, used)| used == nonce) {
        return Err("Iframe handshake nonce already used".to_string());
    }
    if attempts.len() >= MAX_IFRAME_ATTEMPTS {
        return Err("Iframe handshake rate limit exceeded".to_string());
    }
    attempts.push((now, nonce.to_owned()));
    Ok(())
}

#[cfg(any(test, all(windows, not(feature = "e2e"))))]
pub(super) fn parse_dashboard_exchange_code(
    resp: &LocalBridgeFetchResponse,
) -> Result<Option<String>, String> {
    if resp.status != 200 {
        return Ok(None);
    }
    let bytes = decode_base64_bytes(&resp.body_base64)?;
    let val: serde_json::Value =
        serde_json::from_slice(&bytes).map_err(|e| format!("invalid session issue JSON: {e}"))?;
    if val.get("ok").and_then(serde_json::Value::as_bool) != Some(true) {
        return Ok(None);
    }
    Ok(val
        .get("code")
        .and_then(serde_json::Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned))
}

#[tauri::command]
#[specta::specta]
pub async fn authorize_bridge_iframe(
    app: AppHandle,
    nonce: String,
) -> Result<Option<String>, String> {
    #[cfg(all(windows, not(feature = "e2e")))]
    {
        // 全ウィンドウで検査と消費を不可分に行う。通信失敗時も消費を取り消さない。
        static ATTEMPTS: std::sync::Mutex<Vec<(Instant, String)>> =
            std::sync::Mutex::new(Vec::new());
        {
            let mut attempts = ATTEMPTS
                .lock()
                .map_err(|_| "Iframe handshake state unavailable".to_string())?;
            consume_iframe_nonce_at(&mut attempts, &nonce, Instant::now())?;
        }
        let resp = execute_verified_bridge_fetch(
            app,
            "/api/dashboard-session/issue".to_string(),
            "POST",
            vec![("content-type".to_string(), "application/json".to_string())],
            Some("{}".to_string()),
        )
        .await?;
        parse_dashboard_exchange_code(&resp)
    }

    #[cfg(not(all(windows, not(feature = "e2e"))))]
    {
        let _ = (app, nonce);
        Ok(None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn iframe_nonce_rejects_replay_without_spending_retry_budget() {
        let mut attempts = Vec::new();
        let now = Instant::now();
        let nonce = "0123456789abcdef";
        assert!(consume_iframe_nonce_at(&mut attempts, "short", now).is_err());
        assert!(consume_iframe_nonce_at(&mut attempts, &"a".repeat(129), now).is_err());
        consume_iframe_nonce_at(&mut attempts, nonce, now).unwrap();
        assert!(consume_iframe_nonce_at(&mut attempts, nonce, now).is_err());
        consume_iframe_nonce_at(&mut attempts, "fedcba9876543210", now).unwrap();
        assert_eq!(attempts.len(), 2);
    }

    #[test]
    fn iframe_issue_limit_expires_only_the_oldest_attempt() {
        let mut attempts = Vec::new();
        let start = Instant::now();
        let first = "0123456789abcdef";
        consume_iframe_nonce_at(&mut attempts, first, start).unwrap();
        let later = start + Duration::from_secs(1);
        for i in 1..MAX_IFRAME_ATTEMPTS {
            consume_iframe_nonce_at(&mut attempts, &format!("{i:016x}"), later).unwrap();
        }

        let expiry = start + IFRAME_ISSUE_WINDOW;
        let next = "fedcba9876543210";
        let before = expiry - Duration::from_millis(1);
        assert!(consume_iframe_nonce_at(&mut attempts, next, before).is_err());
        assert_eq!(attempts.len(), MAX_IFRAME_ATTEMPTS);
        consume_iframe_nonce_at(&mut attempts, first, expiry).unwrap();
        assert!(consume_iframe_nonce_at(&mut attempts, next, expiry).is_err());
        consume_iframe_nonce_at(&mut attempts, next, later + IFRAME_ISSUE_WINDOW).unwrap();
        assert_eq!(attempts.len(), 2);
    }
}
