use anyhow::{Result, ensure};
use axum::http::Uri;
use serde_json::{Value, json};
use std::{
    env,
    io::{self, BufRead, Read, Write},
};

fn endpoint(url: &str) -> Result<Uri> {
    let uri: Uri = url.trim().parse()?;
    ensure!(
        matches!(uri.scheme_str(), Some("http" | "https"))
            && matches!(uri.host(), Some("127.0.0.1" | "localhost" | "[::1]"))
            && uri.authority().is_some_and(|s| !s.as_str().contains('@'))
            && uri
                .port()
                .is_none_or(|_| uri.port_u16().is_some_and(|p| p != 0)),
        "KAP_MCP_URL にはローカルの HTTP URL を指定してください"
    );
    Ok(uri)
}

fn rpc_error(id: &Value, code: i32, message: &str) -> Value {
    json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}})
}

#[cfg(windows)]
fn post(url: &Uri, token: &str, bytes: &[u8]) -> Result<Option<Value>> {
    let (code, body) = crate::web::winhttp::post(url, token, bytes)?;
    ensure!((200..300).contains(&code), "HTTP {code}");
    if body.iter().all(u8::is_ascii_whitespace) {
        return Ok(None);
    }
    Ok(Some(serde_json::from_slice(&body)?))
}

#[cfg(not(windows))]
fn post(_: &Uri, _: &str, _: &[u8]) -> Result<Option<Value>> {
    anyhow::bail!("WinHTTP を利用できません")
}

pub fn run() -> Result<()> {
    let url = endpoint(&env::var("KAP_MCP_URL").unwrap_or_else(|_| {
        format!(
            "http://127.0.0.1:{}/mcp",
            crate::config::DEFAULT_BRIDGE_PORT
        )
    }))?;
    let token = env::var("KAP_MCP_TOKEN").unwrap_or_default();
    let mut input = io::stdin().lock();
    let mut output = io::stdout().lock();
    const LIMIT: u64 = 10 * 1024 * 1024;
    let mut bytes = Vec::new();
    loop {
        bytes.clear();
        if input
            .by_ref()
            .take(LIMIT + 1)
            .read_until(b'\n', &mut bytes)?
            == 0
        {
            break;
        }
        let result = if bytes.len() as u64 > LIMIT {
            if !bytes.ends_with(b"\n") {
                input.skip_until(b'\n')?;
            }
            rpc_error(&Value::Null, -32600, "Request too large")
        } else if bytes.iter().all(u8::is_ascii_whitespace) {
            continue;
        } else if let Ok(req) = serde_json::from_slice::<Value>(&bytes) {
            match post(&url, token.trim(), &bytes) {
                Ok(Some(v)) => v,
                Ok(None) => continue,
                Err(_) if req["id"].is_null() => continue,
                Err(e) => rpc_error(&req["id"], -32000, &e.to_string()),
            }
        } else {
            rpc_error(&Value::Null, -32700, "Parse error")
        };
        serde_json::to_writer(&mut output, &result)?;
        output.write_all(b"\n")?;
        output.flush()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bearer_only_to_loopback() {
        assert!(endpoint("http://127.0.0.1:18321/mcp").is_ok());
        for url in [
            "http://localhost.evil/mcp",
            "https://remote@localhost/mcp",
            "file://localhost/x",
            "http://other.invalid/mcp",
        ] {
            assert!(endpoint(url).is_err());
        }
    }
}
