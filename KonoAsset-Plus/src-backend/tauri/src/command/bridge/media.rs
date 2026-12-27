//! 認証付きの単一範囲だけを取得する。呼び出し元に URL や HTTP ヘッダーを指定させない。
use super::{http, plugins::media_path};

const MIB: usize = 1024 * 1024;
const MAX_HEADERS: usize = 16 * 1024;

#[derive(serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PluginMediaChunk {
    content_type: String,
    total: u32,
    revision: String,
    body_base64: String,
}

fn parse_chunk(raw: &[u8], start: usize) -> Result<PluginMediaChunk, String> {
    let split = raw
        .windows(4)
        .position(|v| v == b"\r\n\r\n")
        .filter(|&n| n <= MAX_HEADERS)
        .ok_or("invalid media headers")?;
    let head = std::str::from_utf8(&raw[..split]).map_err(|_| "invalid media headers")?;
    let mut lines = head.split("\r\n");
    if lines.next().and_then(|s| s.split_ascii_whitespace().nth(1)) != Some("206") {
        return Err("plugin media range unavailable".into());
    }
    let header = |name: &str| {
        let mut values = head
            .lines()
            .filter_map(|line| line.split_once(':'))
            .filter(|(key, _)| key.eq_ignore_ascii_case(name))
            .map(|(_, value)| value.trim());
        values
            .next()
            .filter(|s| !s.is_empty() && values.next().is_none())
            .ok_or("invalid media header")
    };
    let mime = header("content-type")?;
    let limit = match mime {
        "video/mp4" | "video/webm" => 60 * MIB,
        "image/png" | "image/jpeg" | "image/gif" | "image/webp" | "font/woff2" | "font/woff"
        | "font/ttf" | "font/otf" => 25 * MIB,
        _ => return Err("invalid media type".into()),
    };
    let range = header("content-range")?;
    let total = range
        .rsplit_once('/')
        .and_then(|(_, n)| n.parse::<usize>().ok())
        .filter(|&n| start < n && n <= limit)
        .ok_or("invalid media size")?;
    let end = (start + MIB).min(total);
    let body = &raw[split + 4..];
    if range != format!("bytes {start}-{}/{total}", end - 1)
        || body.len() != end - start
        || header("content-length")? != body.len().to_string()
        || head.lines().any(|l| {
            l.split_once(':')
                .is_some_and(|(k, _)| k.eq_ignore_ascii_case("transfer-encoding"))
        })
    {
        return Err("inconsistent media range".into());
    }
    Ok(PluginMediaChunk {
        content_type: mime.to_owned(),
        total: total as u32,
        revision: header("x-kap-media-revision")?.to_owned(),
        body_base64: http::encode_base64(body),
    })
}

#[tauri::command]
#[specta::specta]
pub async fn read_plugin_media_chunk(
    app: tauri::AppHandle,
    plugin_id: String,
    slot: String,
    offset: u32,
) -> Result<PluginMediaChunk, String> {
    let path = media_path(&plugin_id, &slot)?;
    let start = offset as usize;
    if start >= 60 * MIB || !start.is_multiple_of(MIB) {
        return Err("invalid media offset".into());
    }
    http::verified_request(
        app,
        path,
        "GET",
        vec![("range".into(), format!("bytes={start}-{}", start + MIB - 1))],
        None,
        MIB + MAX_HEADERS + 4,
        move |raw| parse_chunk(raw, start),
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_media_ranges_and_type_limits() {
        let response = |mime: &str, start: usize, total: usize| {
            let mut raw = format!("HTTP/1.1 206 Partial Content\r\nContent-Type: {mime}\r\nContent-Length: {MIB}\r\nContent-Range: bytes {start}-{}/{total}\r\nX-Kap-Media-Revision: v1\r\n\r\n",start+MIB-1).into_bytes();
            raw.resize(raw.len() + MIB, 42);
            raw
        };
        for (mime, size) in [("image/png", 25), ("font/woff2", 25), ("video/mp4", 60)] {
            let start = (size - 1) * MIB;
            let mut raw = response(mime, start, size * MIB);
            assert_eq!(parse_chunk(&raw, start).unwrap().total as usize, size * MIB);
            assert!(parse_chunk(&raw, 0).is_err());
            raw.pop();
            assert!(parse_chunk(&raw, start).is_err());
            assert!(parse_chunk(&response(mime, 0, size * MIB + 1), 0).is_err());
        }
        assert!(parse_chunk(&response("text/html", 0, MIB), 0).is_err());
        assert!(media_path("demo", "banner").is_ok());
        assert!(media_path("../demo", "banner").is_err());
        assert!(media_path("demo", "bad/slot").is_err());
    }
}
