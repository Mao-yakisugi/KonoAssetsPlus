//! verify-updater-config.mjs と同じく、明示的な手動更新と署名付き更新だけを許可する。
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::Value;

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
                "bundle.createUpdaterArtifacts must be true when KAP_ENFORCE_UPDATER_CONFIG is enabled",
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
            || url.contains("konoasset.dev")
            || url.contains("siloneco/konoasset")
            || contains_placeholder(&url)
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
            "https://placeholder.invalid/latest.json",
        ] {
            cfg["plugins"]["updater"]["endpoints"] = json!([endpoint]);
            assert!(validate(&cfg, false).is_err());
        }
        cfg["plugins"]["updater"]["endpoints"] = json!(["https://updates.invalid/latest.json"]);
        assert!(validate(&cfg, true).is_ok());
        cfg["plugins"]["updater"]["pubkey"] = json!(STANDARD.encode("untrusted comment: minisign secret key\nRWQf6LRCGA9i53mlYecO4IzT51TGPpvWucNSCh1CBM0QTaLn73Y7GFO3\n"));
        assert!(validate(&cfg, true).is_err());
    }
}
