//! 自動転送・Cookie・認証を無効にした同期リクエスト。ハンドルは要求ごとに閉じる。
use super::{Instant, Reply, Result, Service, Uri, ensure};
use anyhow::Context;
use std::{
    ffi::c_void,
    io,
    ptr::{null, null_mut},
};
use windows_sys::Win32::Networking::WinHttp::*;

struct Handle(*mut c_void);
impl Drop for Handle {
    fn drop(&mut self) {
        // SAFETY: 成功した WinHTTP 呼び出しの返り値を一度だけ閉じる。
        unsafe {
            WinHttpCloseHandle(self.0);
        }
    }
}

fn handle(raw: *mut c_void) -> Result<Handle> {
    if raw.is_null() {
        return Err(io::Error::last_os_error().into());
    }
    Ok(Handle(raw))
}
fn check(ok: i32) -> Result<()> {
    if ok == 0 {
        return Err(io::Error::last_os_error().into());
    }
    Ok(())
}
fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain([0]).collect()
}

impl Handle {
    fn header(&self, query: u32) -> Option<String> {
        let mut buffer = [0u16; 4097];
        let mut size = std::mem::size_of_val(&buffer) as u32;
        // SAFETY: 文字列を要求し、バッファのサイズはバイト単位で指定する。
        check(unsafe {
            WinHttpQueryHeaders(
                self.0,
                query,
                null(),
                buffer.as_mut_ptr().cast(),
                &mut size,
                null_mut(),
            )
        })
        .ok()?;
        String::from_utf16(buffer.get(..size as usize / 2)?).ok()
    }
}

pub(super) fn request(service: Service, uri: &Uri, deadline: Instant) -> Result<Reply> {
    let (agent, accept) = match service {
        Service::Booth => (
            "KonoAssetExtBridge/0.2 (+local-companion)",
            "application/json",
        ),
        Service::Vtyle => (
            "Mozilla/5.0 (compatible; KonoAssetExtBridge/0.5)",
            "text/html,application/xhtml+xml",
        ),
        Service::Image => ("Mozilla/5.0 (compatible; KonoAssetExt/1.0)", "image/*"),
    };
    let request = send(uri, deadline, agent, accept, None)?;
    let status = request.status()?;
    if matches!(status, 301 | 302 | 303 | 307 | 308) {
        return Ok(Reply::Redirect(
            request
                .header(WINHTTP_QUERY_LOCATION)
                .context("転送先がありません")?,
        ));
    }
    ensure!((200..300).contains(&status), "HTTP {status}");
    let mime = request
        .header(WINHTTP_QUERY_CONTENT_TYPE)
        .unwrap_or_default()
        .to_ascii_lowercase();
    Ok(Reply::Body(mime, request.body(service.limit(), deadline)?))
}

pub(crate) fn post(uri: &Uri, token: &str, bytes: &[u8]) -> Result<(u16, Vec<u8>)> {
    let deadline = Instant::now() + std::time::Duration::from_secs(20);
    let mut headers = String::from("Content-Type: application/json\r\n");
    if !token.is_empty() {
        ensure!(
            token.bytes().all(|b| b.is_ascii_graphic()),
            "不正なトークンです"
        );
        headers.push_str(&format!("Authorization: Bearer {token}\r\n"));
    }
    let req = send(
        uri,
        deadline,
        "KonoAsset-Bridge",
        "application/json",
        Some((&headers, bytes)),
    )?;
    Ok((req.status()?, req.body(16 * 1024 * 1024, deadline)?))
}

// 親ハンドルは子の読み取りが終わるまで保持する。
struct Request {
    handle: Handle,
    _conn: Handle,
    _session: Handle,
}

fn send(
    uri: &Uri,
    deadline: Instant,
    agent: &str,
    accept: &str,
    post: Option<(&str, &[u8])>,
) -> Result<Request> {
    let host = wide(uri.host().context("ホストが不正です")?);
    let path = wide(uri.path_and_query().map_or("/", |p| p.as_str()));
    let secure = uri.scheme_str() == Some("https");
    let port = uri.port_u16().unwrap_or(if secure { 443 } else { 80 });
    let method = wide(if post.is_some() { "POST" } else { "GET" });
    let timeout = deadline
        .saturating_duration_since(Instant::now())
        .as_millis()
        .max(1) as i32;
    // SAFETY: WinHTTP 同期モードでのみ使用。終端付き文字列と各親ハンドルは
    // 呼び出し中有効。接続先と要求パスは検証済みの URI から別々に渡す。
    unsafe {
        let session = handle(WinHttpOpen(
            wide(agent).as_ptr(),
            WINHTTP_ACCESS_TYPE_NO_PROXY,
            null(),
            null(),
            0,
        ))?;
        check(WinHttpSetTimeouts(
            session.0, timeout, timeout, timeout, timeout,
        ))?;
        let conn = handle(WinHttpConnect(session.0, host.as_ptr(), port, 0))?;
        let accept = wide(accept);
        let request = handle(WinHttpOpenRequest(
            conn.0,
            method.as_ptr(),
            path.as_ptr(),
            null(),
            null(),
            [accept.as_ptr(), null()].as_ptr(),
            if secure { WINHTTP_FLAG_SECURE } else { 0 },
        ))?;
        let flags: u32 =
            WINHTTP_DISABLE_REDIRECTS | WINHTTP_DISABLE_AUTHENTICATION | WINHTTP_DISABLE_COOKIES;
        check(WinHttpSetOption(
            request.0,
            WINHTTP_OPTION_DISABLE_FEATURE,
            (&flags as *const u32).cast(),
            4,
        ))?;
        if let Some((headers, bytes)) = post {
            let len = u32::try_from(bytes.len())?;
            check(WinHttpSendRequest(
                request.0,
                wide(headers).as_ptr(),
                u32::MAX,
                bytes.as_ptr().cast(),
                len,
                len,
                0,
            ))?;
        } else {
            check(WinHttpSendRequest(request.0, null(), 0, null(), 0, 0, 0))?;
        }
        check(WinHttpReceiveResponse(request.0, null_mut()))?;
        Ok(Request {
            handle: request,
            _conn: conn,
            _session: session,
        })
    }
}
impl Request {
    fn header(&self, query: u32) -> Option<String> {
        self.handle.header(query)
    }
    fn status(&self) -> Result<u16> {
        Ok(self
            .header(WINHTTP_QUERY_STATUS_CODE)
            .context("HTTP ステータスが不正です")?
            .parse()?)
    }
    fn body(&self, limit: usize, deadline: Instant) -> Result<Vec<u8>> {
        let request = &self.handle;
        // SAFETY: 同期モードでのみバッファを渡し、読み取り件数は容量以下。
        unsafe {
            let length = request
                .header(WINHTTP_QUERY_CONTENT_LENGTH)
                .map(|s| s.parse::<usize>())
                .transpose()?
                .unwrap_or_default();
            ensure!(length <= limit, "取得サイズが上限を超えました");
            let mut bytes = Vec::with_capacity(length);
            let mut chunk = [0u8; 16384];
            loop {
                ensure!(Instant::now() < deadline, "取得がタイムアウトしました");
                let mut read = 0;
                check(WinHttpReadData(
                    request.0,
                    chunk.as_mut_ptr().cast(),
                    chunk.len() as u32,
                    &mut read,
                ))?;
                ensure!(Instant::now() <= deadline, "取得がタイムアウトしました");
                if read == 0 {
                    break;
                }
                ensure!(
                    bytes.len() + read as usize <= limit,
                    "取得サイズが上限を超えました"
                );
                bytes.extend_from_slice(&chunk[..read as usize]);
            }
            Ok(bytes)
        }
    }
}
