use tauri::AppHandle;
#[cfg(all(windows, not(feature = "e2e")))]
use tauri::Manager;

use super::LocalBridgeFetchResponse;
#[cfg(any(test, all(windows, not(feature = "e2e"))))]
pub(super) fn resolve_verified_bridge_port(verified_port: Option<u16>) -> Result<u16, String> {
    match verified_port {
        Some(port) if port >= 1024 && port != crate::bridge_types::ports::RESERVED_TEST_PORT => Ok(port),
        _ => Err(
            "refusing to send bridge token: no verified KonoAsset-Plus managed bridge process is running"
                .to_string(),
        ),
    }
}

pub(super) fn encode_base64(input: &[u8]) -> String {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD.encode(input)
}

fn decode_chunked_body(raw: &[u8]) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    let mut pos = 0;
    loop {
        let Some(rel) = raw[pos..].windows(2).position(|w| w == b"\r\n") else {
            return Err("incomplete chunk size line".to_string());
        };
        let line = std::str::from_utf8(&raw[pos..pos + rel])
            .map_err(|_| "invalid chunk size encoding".to_string())?;
        let hex = line.split(';').next().unwrap_or("").trim();
        let len = usize::from_str_radix(hex, 16).map_err(|_| "invalid chunk size".to_string())?;
        pos += rel + 2;
        if len == 0 {
            break;
        }
        let end = pos
            .checked_add(len)
            .ok_or_else(|| "chunk size overflow".to_string())?;
        let next = end
            .checked_add(2)
            .ok_or_else(|| "chunk size overflow".to_string())?;
        if raw.get(end..next) != Some(b"\r\n") {
            return Err("missing chunk terminator".to_string());
        }
        out.extend_from_slice(&raw[pos..end]);
        pos = next;
    }
    Ok(out)
}

pub(super) fn parse_http_response(raw: &[u8]) -> Result<LocalBridgeFetchResponse, String> {
    let Some(header_end) = raw.windows(4).position(|w| w == b"\r\n\r\n") else {
        return Err("malformed HTTP response".to_string());
    };
    let head = std::str::from_utf8(&raw[..header_end])
        .map_err(|_| "invalid HTTP header encoding".to_string())?;
    let mut lines = head.split("\r\n");
    let status_line = lines
        .next()
        .ok_or_else(|| "missing status line".to_string())?;
    let status: u16 = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse().ok())
        .ok_or_else(|| "invalid status line".to_string())?;

    let mut content_type = None;
    let mut is_chunked = false;
    let mut content_length: Option<usize> = None;
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            let key = k.trim().to_ascii_lowercase();
            let val = v.trim();
            if key == "content-type" {
                content_type = Some(val.to_string());
            } else if key == "transfer-encoding" && val.to_ascii_lowercase().contains("chunked") {
                is_chunked = true;
            } else if key == "content-length" {
                content_length = val.parse::<usize>().ok();
            }
        }
    }

    let body_slice = &raw[header_end + 4..];
    let body_bytes = if is_chunked {
        std::borrow::Cow::Owned(decode_chunked_body(body_slice)?)
    } else if let Some(len) = content_length {
        if len > body_slice.len() {
            return Err("truncated HTTP response body".to_string());
        }
        std::borrow::Cow::Borrowed(&body_slice[..len])
    } else {
        std::borrow::Cow::Borrowed(body_slice)
    };

    Ok(LocalBridgeFetchResponse {
        status,
        content_type,
        body_base64: encode_base64(&body_bytes),
    })
}

#[cfg(any(test, all(windows, not(feature = "e2e"))))]
pub(super) fn decode_base64_bytes(b64: &str) -> Result<Vec<u8>, String> {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD
        .decode(b64)
        .map_err(|e| format!("base64 decode error: {e}"))
}

pub(super) async fn execute_verified_bridge_fetch(
    app: AppHandle,
    path: String,
    method: &'static str,
    extra_headers: Vec<(String, String)>,
    body: Option<String>,
) -> Result<LocalBridgeFetchResponse, String> {
    verified_request(
        app,
        path,
        method,
        extra_headers,
        body,
        16 * 1024 * 1024,
        parse_http_response,
    )
    .await
}

pub(super) async fn verified_request<T: Send + 'static>(
    app: AppHandle,
    path: String,
    method: &'static str,
    extra_headers: Vec<(String, String)>,
    body: Option<String>,
    limit: usize,
    parse: impl FnOnce(&[u8]) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    #[cfg(all(windows, not(feature = "e2e")))]
    {
        let resources = app.path().resource_dir().ok();
        let local_data = crate::app_paths::local_data_dir(&app).ok();
        tokio::task::spawn_blocking(move || -> Result<T, String> {
            use std::io::{Read, Write};
            use std::net::{SocketAddr, TcpStream};
            use std::time::Duration;

            // F-01: 管理下子プロセスが検証できない状態では X-KonoAsset-Token を絶対に送出しない（フェイルクローズ）。
            let port = resolve_verified_bridge_port(crate::local_bridge::verified_managed_port())?;
            let token = crate::local_bridge::read_configured_token(resources, local_data)
                .ok_or_else(|| "local bridge token unavailable".to_string())?;

            let mut stream = TcpStream::connect_timeout(
                &SocketAddr::from(([127, 0, 0, 1], port)),
                Duration::from_secs(3),
            )
            .map_err(|e| format!("failed to connect to local bridge: {e}"))?;
            let _ = stream.set_read_timeout(Some(Duration::from_secs(15)));
            let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));

            let has_ct = extra_headers.iter().any(|(k, _)| k == "content-type");
            let mut req = format!(
                "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nX-KonoAsset-Token: {token}\r\nConnection: close\r\n"
            );
            for (k, v) in &extra_headers {
                req.push_str(&format!("{k}: {v}\r\n"));
            }
            if let Some(ref b) = body {
                if !has_ct {
                    req.push_str("Content-Type: application/json\r\n");
                }
                req.push_str(&format!("Content-Length: {}\r\n", b.len()));
            }
            req.push_str("\r\n");
            stream
                .write_all(req.as_bytes())
                .map_err(|e| format!("header write: {e}"))?;
            if let Some(ref b) = body {
                stream
                    .write_all(b.as_bytes())
                    .map_err(|e| format!("body write: {e}"))?;
            }

            let mut raw = Vec::new();
            let mut buf = [0u8; 8192];
            loop {
                match stream.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        if raw.len() + n > limit {
                            return Err("local bridge response exceeded size limit".to_string());
                        }
                        raw.extend_from_slice(&buf[..n]);
                    }
                    Err(e) => return Err(format!("read error: {e}")),
                }
            }
            parse(&raw)
        })
        .await
        .map_err(|e| format!("bridge fetch task join error: {e}"))?
    }

    #[cfg(not(all(windows, not(feature = "e2e"))))]
    {
        let _ = (app, path, method, extra_headers, body, limit, parse);
        Err("Local bridge is only supported on Windows".to_string())
    }
}
