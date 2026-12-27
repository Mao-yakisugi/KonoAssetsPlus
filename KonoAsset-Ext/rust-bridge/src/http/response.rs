use axum::{
    Json,
    body::Body,
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use serde_json::{Value, json};

use super::JSON;

fn cors(headers: &mut HeaderMap, allowed: Option<HeaderValue>) {
    if let Some(origin) = allowed {
        headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin);
        headers.insert(header::VARY, HeaderValue::from_static("Origin"));
    }
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_METHODS,
        HeaderValue::from_static("GET, POST, OPTIONS"),
    );
    headers.insert(header::ACCESS_CONTROL_ALLOW_HEADERS, HeaderValue::from_static(
        "Content-Type, Authorization, X-KonoAsset-Token, X-KonoAsset-Library-Id, X-Filename, Range"
    ));
    headers.insert(
        header::ACCESS_CONTROL_EXPOSE_HEADERS,
        HeaderValue::from_static("Accept-Ranges, Content-Range, Content-Length"),
    );
}

// 動画全体をメモリに展開せず、送信側が次のデータを要求したときだけ読み進める。
pub(crate) fn file_body(file: std::fs::File, len: u64) -> Body {
    use std::{
        pin::Pin,
        task::{Context, Poll},
    };
    use tokio::io::{AsyncRead, ReadBuf};
    struct Chunks {
        file: tokio::fs::File,
        remaining: u64,
        buffer: Box<[u8]>,
    }
    impl futures_core::Stream for Chunks {
        type Item = std::io::Result<axum::body::Bytes>;
        fn poll_next(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
            let s = self.get_mut();
            if s.remaining == 0 {
                return Poll::Ready(None);
            }
            let size = s.remaining.min(s.buffer.len() as u64) as usize;
            let mut buf = ReadBuf::new(&mut s.buffer[..size]);
            match std::task::ready!(Pin::new(&mut s.file).poll_read(cx, &mut buf)) {
                Ok(()) if !buf.filled().is_empty() => {
                    s.remaining -= buf.filled().len() as u64;
                    Poll::Ready(Some(Ok(axum::body::Bytes::copy_from_slice(buf.filled()))))
                }
                other => {
                    s.remaining = 0;
                    Poll::Ready(Some(Err(other
                        .err()
                        .unwrap_or_else(|| std::io::ErrorKind::UnexpectedEof.into()))))
                }
            }
        }
    }
    Body::from_stream(Chunks {
        file: tokio::fs::File::from_std(file),
        remaining: len,
        buffer: vec![0; len.min(64 * 1024) as usize].into_boxed_slice(),
    })
}

pub(crate) fn respond(status: StatusCode, value: Value) -> Response {
    (status, [(header::CONTENT_TYPE, JSON)], Json(value)).into_response()
}

pub(crate) fn error(status: StatusCode, message: impl ToString) -> Response {
    respond(status, json!({"error": message.to_string()}))
}

pub(super) fn unknown_endpoint(path: &str) -> Response {
    error(StatusCode::NOT_FOUND, format!("Unknown endpoint: {path}"))
}

pub(super) fn finalize_response(
    mut response: Response,
    allowed: Option<HeaderValue>,
    cacheable: bool,
) -> Response {
    let status = response.status();
    let headers = response.headers_mut();
    // トークンを含むダッシュボードとサンドボックス化したフレームは CORS の対象外。
    if !headers.contains_key(header::CONTENT_SECURITY_POLICY) {
        cors(headers, allowed);
    }
    if status != StatusCode::NO_CONTENT {
        headers.insert(
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        );
        if !status.is_success() || (!cacheable && !headers.contains_key(header::CACHE_CONTROL)) {
            headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
        }
    }
    response
}
