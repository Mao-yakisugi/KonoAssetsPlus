use tauri::AppHandle;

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

pub(super) fn is_http_token(value: &str) -> bool {
    !value.is_empty()
        && value.bytes().all(|b| {
            b.is_ascii_alphanumeric()
                || matches!(
                    b,
                    b'!' | b'#'
                        | b'$'
                        | b'%'
                        | b'&'
                        | b'\''
                        | b'*'
                        | b'+'
                        | b'-'
                        | b'.'
                        | b'^'
                        | b'_'
                        | b'`'
                        | b'|'
                        | b'~'
                )
        })
}

pub(super) fn validate_http_method(method: &str) -> Result<(), String> {
    if !is_http_token(method) {
        return Err("invalid HTTP method".to_string());
    }
    Ok(())
}

pub(super) fn validate_http_path(path: &str) -> Result<(), String> {
    if !path.starts_with('/') || path.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("invalid HTTP request path".to_string());
    }
    Ok(())
}

#[cfg(any(test, all(windows, not(feature = "e2e"))))]
pub(super) fn validate_http_token_value(token: &str) -> Result<(), String> {
    if token.is_empty()
        || token
            .chars()
            .any(|c| c.is_control() || matches!(c, '\r' | '\n' | '\0'))
    {
        return Err("invalid bridge auth token".to_string());
    }
    Ok(())
}

pub(super) fn validate_extra_headers(extra_headers: &[(String, String)]) -> Result<(), String> {
    for (k, v) in extra_headers {
        if !is_http_token(k) {
            return Err("invalid HTTP header name".to_string());
        }
        if v.chars()
            .any(|c| matches!(c, '\r' | '\n' | '\0') || (c.is_control() && c != '\t'))
        {
            return Err("invalid HTTP header value".to_string());
        }
    }
    Ok(())
}

#[cfg(any(test, all(windows, not(feature = "e2e"))))]
pub(super) fn build_http_request(
    method: &str,
    path: &str,
    port: u16,
    token: &str,
    extra_headers: &[(String, String)],
    body_len: Option<usize>,
) -> Result<String, String> {
    validate_http_method(method)?;
    validate_http_path(path)?;
    validate_http_token_value(token)?;
    validate_extra_headers(extra_headers)?;

    let has_ct = extra_headers
        .iter()
        .any(|(k, _)| k.eq_ignore_ascii_case("content-type"));
    let mut req = format!(
        "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nX-KonoAsset-Token: {token}\r\nConnection: close\r\n"
    );
    for (k, v) in extra_headers {
        req.push_str(&format!("{k}: {v}\r\n"));
    }
    if let Some(len) = body_len {
        if !has_ct {
            req.push_str("Content-Type: application/json\r\n");
        }
        req.push_str(&format!("Content-Length: {len}\r\n"));
    }
    req.push_str("\r\n");
    Ok(req)
}

#[cfg_attr(any(not(windows), feature = "e2e"), allow(dead_code))]
fn read_timeout_for_path(path: &str) -> std::time::Duration {
    let path_only = path.split('?').next().unwrap_or(path);
    let is_long_running = matches!(
        path_only,
        "/api/booth/tags/fetch"
            | "/api/booth/backfill-thumbnails"
            | "/api/updates/check"
            | "/api/unity/send"
            | "/api/hashes/scan"
    ) || path_only.starts_with("/api/migration/")
        || (path_only.starts_with("/api/outfits/") && path_only.ends_with("/send-unity"));
    std::time::Duration::from_secs(if is_long_running { 90 } else { 15 })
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
    // FIND-02: 生 HTTP/1.1 送信前に入口で method / path / extra_headers を厳格検証する。
    validate_http_method(method)?;
    validate_http_path(&path)?;
    validate_extra_headers(&extra_headers)?;

    #[cfg(all(windows, not(feature = "e2e")))]
    {
        let resources = crate::app_paths::resource_dir(&app).ok();
        let local_data = crate::app_paths::local_data_dir(&app).ok();
        tokio::task::spawn_blocking(move || -> Result<T, String> {
            use std::io::{Read, Write};
            use std::net::{SocketAddr, TcpStream};
            use std::time::Duration;

            // F-01: 管理下子プロセスが検証できない状態では X-KonoAsset-Token を絶対に送出しない（フェイルクローズ）。
            let port = resolve_verified_bridge_port(crate::local_bridge::verified_managed_port())?;
            let token = crate::local_bridge::read_configured_token(resources, local_data)
                .ok_or_else(|| "local bridge token unavailable".to_string())?;
            let req = build_http_request(
                method,
                &path,
                port,
                &token,
                &extra_headers,
                body.as_ref().map(String::len),
            )?;

            let mut stream = TcpStream::connect_timeout(
                &SocketAddr::from(([127, 0, 0, 1], port)),
                Duration::from_secs(3),
            )
            .map_err(|e| format!("failed to connect to local bridge: {e}"))?;
            let _ = stream.set_read_timeout(Some(read_timeout_for_path(&path)));
            let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));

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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn build_http_request_accepts_valid_inputs() {
        let req = build_http_request(
            "POST",
            "/api/plugins/install/zip?overwrite=true",
            18321,
            "valid-token_123.ABC",
            &[("X-Custom-Header".to_string(), "ok\tvalue".to_string())],
            Some(2),
        )
        .expect("valid request should succeed");
        assert!(req.starts_with("POST /api/plugins/install/zip?overwrite=true HTTP/1.1\r\n"));
        assert!(req.contains("X-KonoAsset-Token: valid-token_123.ABC\r\n"));
        assert!(req.contains("X-Custom-Header: ok\tvalue\r\n"));
        assert!(req.contains("Content-Type: application/json\r\n"));
        assert!(req.contains("Content-Length: 2\r\n"));
    }

    #[test]
    fn rejects_crlf_nul_and_control_chars_in_method() {
        for bad in [
            "",
            "GET\r\nX-Injected: 1",
            "GET\n",
            "GET\0",
            "GET POST",
            "GET\t",
            "G\x07ET",
            "GET:",
        ] {
            assert!(
                build_http_request(bad, "/api/health", 18321, "tok", &[], None).is_err(),
                "method {bad:?} must be rejected"
            );
        }
    }

    #[test]
    fn rejects_invalid_or_injected_path() {
        for bad in [
            "",
            "api/health",
            "http://127.0.0.1/api/health",
            "/api/health HTTP/1.1\r\nX-Injected: 1",
            "/api/health\r\n",
            "/api/health\n",
            "/api/health\0",
            "/api/health with-space",
            "/api/health\t",
            "/api/\x1fhealth",
        ] {
            assert!(
                build_http_request("GET", bad, 18321, "tok", &[], None).is_err(),
                "path {bad:?} must be rejected"
            );
        }
    }

    #[test]
    fn rejects_crlf_nul_and_control_chars_in_token() {
        for bad in [
            "",
            "abc\r\nX-Evil: 1",
            "abc\ndef",
            "abc\rdef",
            "abc\0def",
            "abc\x07def",
            "abc\x7fdef",
        ] {
            assert!(
                build_http_request("GET", "/api/health", 18321, bad, &[], None).is_err(),
                "token {bad:?} must be rejected"
            );
        }
    }

    #[test]
    fn rejects_crlf_nul_and_invalid_header_names_and_values() {
        for bad_name in [
            "",
            "X-Test\r\nEvil",
            "X-Test\n",
            "X-Test\0",
            "X Test",
            "X-Test:Injected",
            "X-\x1fTest",
        ] {
            assert!(
                build_http_request(
                    "GET",
                    "/api/health",
                    18321,
                    "tok",
                    &[(bad_name.to_string(), "ok".to_string())],
                    None,
                )
                .is_err(),
                "header name {bad_name:?} must be rejected"
            );
        }

        for bad_val in [
            "val\r\nX-Injected: 1",
            "val\nnext",
            "val\rnext",
            "val\0next",
            "val\x0bnext",
            "val\x1fnext",
            "val\x7fnext",
        ] {
            assert!(
                build_http_request(
                    "GET",
                    "/api/health",
                    18321,
                    "tok",
                    &[("X-Test".to_string(), bad_val.to_string())],
                    None,
                )
                .is_err(),
                "header value {bad_val:?} must be rejected"
            );
        }
    }
}
