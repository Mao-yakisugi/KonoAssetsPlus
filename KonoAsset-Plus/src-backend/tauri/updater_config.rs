//! verify-updater-config.mjs と同じく、明示的な手動更新と署名付き更新だけを許可する。
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::Value;

fn percent_decode_once(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%'
            && i + 2 < bytes.len()
            && let (Some(hi), Some(lo)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2]))
        {
            out.push((hi << 4) | lo);
            i += 3;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

/// F-04: ランタイム (`update_handler.rs`) と同じ基準で、最大 3 回の反復パーセントデコード・
/// 末尾ドット除去・区切り正規化により本家 `konoasset.dev` / `siloneco/konoasset*` およびプレースホルダを遮断する。
fn is_disallowed_endpoint_url(raw_url: &str, host: &str) -> bool {
    let normalized_host = host.trim_end_matches('.').to_ascii_lowercase();
    if normalized_host.is_empty()
        || normalized_host == "konoasset.dev"
        || normalized_host.ends_with(".konoasset.dev")
    {
        return true;
    }
    let mut current = raw_url.to_ascii_lowercase();
    for depth in 0..=3 {
        if current.contains("konoasset.dev")
            || current.contains("siloneco/konoasset")
            || contains_placeholder(&current)
            || current
                .split(['/', '\\', '?', '#', '&', '='])
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .windows(2)
                .any(|pair| pair[0] == "siloneco" && pair[1].starts_with("konoasset"))
        {
            return true;
        }
        if depth == 3 {
            break;
        }
        let decoded = percent_decode_once(&current);
        if decoded == current {
            break;
        }
        current = decoded.to_ascii_lowercase();
    }
    false
}

fn contains_placeholder(s: &str) -> bool {
    let lower = s.to_ascii_lowercase();
    [
        "your_pubkey",
        "your_owner",
        "your_repo",
        "replace_with_owner",
        "replace_with_repo",
        "replace_with_konoasset_plus",
        "replace_with",
        "placeholder",
        "changeme",
        "example.com",
    ]
    .iter()
    .any(|n| lower.contains(n))
}

fn valid_public_key(key: &str) -> bool {
    let Ok(decoded) = STANDARD.decode(key) else {
        return false;
    };
    let Ok(text) = std::str::from_utf8(&decoded) else {
        return false;
    };
    let lower = text.to_ascii_lowercase();
    if [
        "secret key",
        "private key",
        "-----begin",
        "tauri_signing_private_key",
    ]
    .iter()
    .any(|marker| lower.contains(marker))
    {
        return false;
    }
    let mut lines = text.lines().map(str::trim).filter(|s| !s.is_empty());
    lines
        .next()
        .is_some_and(|line| line.to_ascii_lowercase().starts_with("untrusted comment:"))
        && lines
            .next()
            .is_some_and(|line| line.starts_with("RW") && line.len() >= 40)
        && lines.next().is_none()
}

pub(super) fn validate(root: &Value, enforced: bool) -> Result<(), &'static str> {
    let enabled = root["bundle"]["createUpdaterArtifacts"]
        .as_bool()
        .ok_or("bundle.createUpdaterArtifacts must be an explicit boolean")?;
    let updater = &root["plugins"]["updater"];
    let pubkey = updater["pubkey"]
        .as_str()
        .ok_or("plugins.updater.pubkey must be a string")?;
    let endpoints = updater["endpoints"]
        .as_array()
        .ok_or("plugins.updater.endpoints must be an array")?;

    if !enabled {
        if enforced {
            return Err(
                "bundle.createUpdaterArtifacts must be true for enforced/release builds unless KAP_ALLOW_MANUAL_UPDATER=1 is set",
            );
        }
        // trim 前の値を比較する。欠落・空白・片方だけの設定は手動更新として扱わない。
        if !pubkey.is_empty() || !endpoints.is_empty() {
            return Err("manual updates require an empty pubkey and an empty endpoints array");
        }
        return Ok(());
    }

    let key = pubkey.trim();
    if contains_placeholder(key) || !valid_public_key(key) {
        return Err("plugins.updater.pubkey must be a Minisign public key");
    }
    if endpoints.is_empty() {
        return Err("plugins.updater.endpoints must not be empty for signed updates");
    }
    for endpoint in endpoints {
        let url = endpoint
            .as_str()
            .ok_or("updater endpoint must be a string")?
            .trim()
            .to_ascii_lowercase();
        let target = url
            .strip_prefix("https://")
            .ok_or("updater endpoint must use https://")?;
        let (host, path) = target
            .split_once('/')
            .ok_or("updater endpoint must have a manifest path")?;
        if host.is_empty()
            || url.chars().any(char::is_whitespace)
            || !path
                .split(['?', '#'])
                .next()
                .is_some_and(|p| p.ends_with(".json"))
            || is_disallowed_endpoint_url(&url, host)
        {
            return Err("invalid updater manifest endpoint");
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn manual() -> Value {
        json!({"bundle":{"createUpdaterArtifacts":false}, "plugins":{"updater":{"pubkey":"","endpoints":[]}}})
    }

    #[test]
    fn manual_must_be_explicit_and_cannot_override_enforcement() {
        assert!(validate(&manual(), false).is_ok());
        assert!(validate(&manual(), true).is_err());
        for field in ["pubkey", "endpoints"] {
            let mut cfg = manual();
            cfg["plugins"]["updater"]
                .as_object_mut()
                .unwrap()
                .remove(field);
            assert!(validate(&cfg, false).is_err());
        }
        for flag in [Value::Null, json!("false"), json!(true)] {
            let mut cfg = manual();
            cfg["bundle"]["createUpdaterArtifacts"] = flag;
            assert!(validate(&cfg, false).is_err());
        }
        for key in [Value::Null, json!(false), json!(" "), json!("placeholder")] {
            let mut cfg = manual();
            cfg["plugins"]["updater"]["pubkey"] = key;
            assert!(validate(&cfg, false).is_err());
        }
        let mut cfg = manual();
        cfg["plugins"]["updater"]["endpoints"] = json!(["https://updates.invalid/latest.json"]);
        assert!(validate(&cfg, false).is_err());
    }

    #[test]
    fn signed_mode_requires_public_key_and_safe_manifest() {
        let mut cfg = manual();
        cfg["bundle"]["createUpdaterArtifacts"] = json!(true);
        cfg["plugins"]["updater"]["pubkey"] = json!(STANDARD.encode("untrusted comment: minisign public key\nRWQf6LRCGA9i53mlYecO4IzT51TGPpvWucNSCh1CBM0QTaLn73Y7GFO3\n"));
        assert!(validate(&cfg, true).is_err());
        for endpoint in [
            "http://updates.invalid/latest.json",
            "https://konoasset.dev/latest.json",
            "https://releases.konoasset.dev./latest.json",
            "https://github.com/siloneco/KonoAsset/releases/latest/download/latest.json",
            "https://github.com/siloneco/konoasset-plus/releases/latest/download/latest.json",
            "https://github.com/siloneco%2fKonoAsset/releases/latest/download/latest.json",
            "https://github.com/siloneco%252fKonoAsset/releases/latest/download/latest.json",
            "https://github.com/siloneco//KonoAsset/releases/latest/download/latest.json",
            "https://updates.invalid/latest.json?next=konoasset%252edev",
            "https://placeholder.invalid/latest.json",
            "https://updates.invalid/your%255Frepo/latest.json",
        ] {
            cfg["plugins"]["updater"]["endpoints"] = json!([endpoint]);
            assert!(validate(&cfg, false).is_err(), "must reject {endpoint}");
        }
        cfg["plugins"]["updater"]["endpoints"] = json!(["https://updates.invalid/latest.json"]);
        assert!(validate(&cfg, true).is_ok());
        cfg["plugins"]["updater"]["pubkey"] = json!(STANDARD.encode("untrusted comment: minisign secret key\nRWQf6LRCGA9i53mlYecO4IzT51TGPpvWucNSCh1CBM0QTaLn73Y7GFO3\n"));
        assert!(validate(&cfg, true).is_err());
    }
}
