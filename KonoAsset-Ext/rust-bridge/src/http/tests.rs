use super::*;
use super::{
    handler::connection_view,
    routes::{Resolution, Scope},
    transport::is_external_http_path,
};
use axum::{
    body::{Body, to_bytes},
    extract::{Request, State},
    http::{HeaderValue, Method, StatusCode, header, request::Parts},
    response::Response,
};
use serde_json::{Value, json};
use std::time::{Duration, Instant};

// 正規化済み経路を受け取り、認可後の処理を直接テストする。
fn handle(
    server: &Server,
    parts: Parts,
    path: &str,
    payload: Option<&[u8]>,
    before: Option<&str>,
) -> anyhow::Result<Response> {
    let Resolution::Known(route) = routes::resolve(&parts.method, path, &parts.headers) else {
        return Ok(unknown_endpoint(path));
    };
    handler::handle(server, parts, path, route, payload, before)
}

fn parts(host: &str, path: &str) -> Parts {
    Request::builder()
        .uri(path)
        .header(header::HOST, host)
        .body(Body::empty())
        .unwrap()
        .into_parts()
        .0
}

fn post_parts(host: &str, path: &str) -> Parts {
    Request::builder()
        .method(Method::POST)
        .uri(path)
        .header(header::HOST, host)
        .body(Body::empty())
        .unwrap()
        .into_parts()
        .0
}

mod authorization;
mod external;
mod matrix;
mod requests;
