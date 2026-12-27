use super::policy::Policy;
impl Policy {
    fn hex_val(b: u8) -> Option<u8> {
        match b {
            b'0'..=b'9' => Some(b - b'0'),
            b'a'..=b'f' => Some(b - b'a' + 10),
            b'A'..=b'F' => Some(b - b'A' + 10),
            _ => None,
        }
    }

    fn percent_decode_segment(segment: &str) -> Result<String, &'static str> {
        let bytes = segment.as_bytes();
        let mut out = Vec::with_capacity(bytes.len());
        let mut i = 0;
        while i < bytes.len() {
            if bytes[i] == b'%' {
                if i + 2 >= bytes.len() {
                    return Err("invalid_percent_encoding");
                }
                let hi = Self::hex_val(bytes[i + 1]).ok_or("invalid_percent_encoding")?;
                let lo = Self::hex_val(bytes[i + 2]).ok_or("invalid_percent_encoding")?;
                out.push((hi << 4) | lo);
                i += 3;
            } else {
                out.push(bytes[i]);
                i += 1;
            }
        }
        String::from_utf8(out).map_err(|_| "invalid_utf8_segment")
    }

    /// リクエストパスを検証し単一の正規化済みパス（連続 '/' 圧縮・末尾 '/' 除去、ルート "/" は維持）へ統一する。
    /// '\\', '\0', '%2f', '%5c', '%00' およびデコード後に '.' / '..' となるセグメントは拒否する。
    pub(super) fn validate_and_normalize_path(raw_path: &str) -> Result<String, &'static str> {
        if raw_path.is_empty() || !raw_path.starts_with('/') {
            return Err("invalid_path");
        }
        if raw_path.contains('\\') || raw_path.contains('\0') {
            return Err("invalid_path");
        }
        let lower = raw_path.to_ascii_lowercase();
        if lower.contains("%2f") || lower.contains("%5c") || lower.contains("%00") {
            return Err("invalid_path");
        }
        for segment in raw_path.split('/') {
            if segment.is_empty() {
                continue;
            }
            let decoded = Self::percent_decode_segment(segment)?;
            if decoded == "." || decoded == ".." {
                return Err("traversal_segment");
            }
        }
        Ok(Self::normalize_api_path(raw_path))
    }
    fn normalize_api_path(path: &str) -> String {
        let mut out = String::with_capacity(path.len());
        let mut prev_slash = false;
        for ch in path.chars() {
            if ch == '/' {
                if !prev_slash {
                    out.push('/');
                    prev_slash = true;
                }
            } else {
                out.push(ch);
                prev_slash = false;
            }
        }
        if out.len() > 1 && out.ends_with('/') {
            out.pop();
        }
        out
    }
}
pub(super) fn rewrite_uri_path(
    uri: &mut axum::http::Uri,
    normalized_path: &str,
) -> Result<(), &'static str> {
    let path_and_query = match uri.query() {
        Some(query) => format!("{normalized_path}?{query}"),
        None => normalized_path.to_string(),
    };
    let mut uri_parts = uri.clone().into_parts();
    uri_parts.path_and_query = Some(
        path_and_query
            .parse()
            .map_err(|_| "invalid_normalized_path")?,
    );
    *uri = axum::http::Uri::from_parts(uri_parts).map_err(|_| "invalid_normalized_uri")?;
    Ok(())
}
