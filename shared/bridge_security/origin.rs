// 両アプリで使用している http::Uri を呼び出し側から取り込む。
use super::Uri;

/// 許可リストに登録可能な Origin だけを正規化する。URL のパスは "/" も含めて拒否。
pub(super) fn validate(raw: &str) -> Result<String, String> {
    if raw.is_empty()
        || raw.ends_with('/')
        || raw.chars().any(|c| c.is_whitespace() || c.is_control())
        || raw.contains(['*', '@', '?', '#', '\\'])
    {
        return Err(format!("不正なオリジン形式です: {raw}"));
    }
    let uri: Uri = raw
        .parse()
        .map_err(|_| format!("不正なオリジン形式です: {raw}"))?;
    let scheme = uri
        .scheme_str()
        .ok_or("スキームがありません")?
        .to_ascii_lowercase();
    if !matches!(uri.path(), "" | "/") || uri.query().is_some() {
        return Err(format!("オリジンにパスやクエリは含められません: {raw}"));
    }
    let authority = uri.authority().ok_or("ホストが指定されていません")?;
    let host = authority.host().to_ascii_lowercase();
    let port = authority.port_u16();
    // 解析に失敗したポートを「指定なし」として扱わない。
    if port == Some(0) || (port.is_none() && !authority.as_str().eq_ignore_ascii_case(&host)) {
        return Err(format!("不正なポート番号です: {raw}"));
    }
    match scheme.as_str() {
        "http" | "https" if matches!(host.as_str(), "127.0.0.1" | "localhost" | "[::1]") => {}
        "tauri" if host == "localhost" && port.is_none() => {}
        "chrome-extension" | "moz-extension"
            if port.is_none()
                && !host.split('.').any(str::is_empty)
                && host
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.')) => {}
        _ => return Err(format!("許可されていないオリジンです: {raw}")),
    }
    match (scheme.as_str(), port) {
        ("http", Some(80)) | ("https", Some(443)) | (_, None) => Ok(format!("{scheme}://{host}")),
        (_, Some(port)) => Ok(format!("{scheme}://{host}:{port}")),
    }
}

#[cfg(test)]
mod tests {
    use super::validate;

    #[test]
    fn origin_policy_is_identical_before_approval_and_storage() {
        for (raw, expected) in [
            ("http://LOCALHOST:80", "http://localhost"),
            ("https://[::1]:443", "https://[::1]"),
            ("http://127.0.0.1:4321", "http://127.0.0.1:4321"),
            ("tauri://localhost", "tauri://localhost"),
            ("chrome-extension://abc", "chrome-extension://abc"),
            ("moz-extension://abc-123", "moz-extension://abc-123"),
        ] {
            assert_eq!(validate(raw).unwrap(), expected);
            assert!(validate(&format!("{raw}/")).is_err());
        }
        for raw in [
            "",
            " http://127.0.0.1:3000",
            "http://127.0.0.1:3000 ",
            "http://127.0.0.1:3000/",
            "http://127.0.0.1:0",
            "http://[::1]:0",
            "http://127.0.0.1:*",
            "http://localhost:0",
            "http://localhost:65536",
            "http://localhost:",
            "http://localhost/x",
            "http://localhost?x",
            "http://localhost#x",
            "http://x@localhost",
            "http://*",
            "http://example.org",
            "tauri://localhost:80",
            "chrome-extension://a..b",
            "moz-extension://abc:123",
            "http://localhost\n",
        ] {
            assert!(validate(raw).is_err(), "{raw}");
        }
    }
}
