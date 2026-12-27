use super::LocalBridgeFetchResponse;
use tauri::AppHandle;

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct BridgeExtensionPairingInfo {
    pub api_token: String,
    pub port: u16,
}

fn validate_control_and_bidi(value: &str, max_chars: usize, field: &str) -> Result<(), String> {
    if value.chars().count() > max_chars {
        return Err(format!("{field} exceeds maximum length"));
    }
    if value.chars().any(|c| {
        c.is_control()
            || matches!(
                c,
                '\u{061c}'
                    | '\u{200e}'
                    | '\u{200f}'
                    | '\u{2028}'..='\u{202e}'
                    | '\u{2066}'..='\u{2069}'
            )
    }) {
        return Err(format!("{field} contains disallowed control characters"));
    }
    Ok(())
}

fn validate_local_dir_text(raw: &str, field: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    validate_control_and_bidi(trimmed, 1024, field)?;
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    if trimmed.starts_with("\\\\")
        || trimmed.starts_with("//")
        || trimmed
            .split(['/', '\\'])
            .any(|seg| matches!(seg, "." | ".."))
    {
        return Err(format!("{field} contains invalid path syntax"));
    }
    Ok(trimmed.to_string())
}

fn validate_extension_id_entry(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 256 {
        return Err("Invalid browser extension ID".to_string());
    }
    let body = trimmed
        .strip_prefix("chrome-extension://")
        .or_else(|| trimmed.strip_prefix("moz-extension://"))
        .unwrap_or(trimmed);
    if body.is_empty()
        || body == "."
        || body == ".."
        || body.contains("://")
        || body.split('.').any(str::is_empty)
        || !body
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    {
        return Err(format!("Invalid browser extension ID: {trimmed}"));
    }
    Ok(trimmed.to_string())
}

#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
struct BridgeConfigPatch {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    share_original: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    konoasset_data_dir: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    watch_dirs: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    booth_capture_unpurchased: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    allowed_extension_ids: Option<Vec<String>>,
}

impl BridgeConfigPatch {
    fn parse(raw: &str) -> Result<(String, String), String> {
        let parsed: serde_json::Value = serde_json::from_str(raw)
            .map_err(|_| "update_bridge_config requires valid JSON object".to_string())?;
        let mut patch: Self =
            serde_json::from_value(parsed).map_err(|_| "Invalid bridge config payload")?;

        let mut summary_lines = Vec::new();
        if let Some(share) = patch.share_original {
            summary_lines.push(format!(
                "本家共有モード (share_original): {}",
                if share { "ON" } else { "OFF" }
            ));
        }
        if let Some(ref dir) = patch.konoasset_data_dir {
            let clean = validate_local_dir_text(dir, "konoasset_data_dir")?;
            summary_lines.push(format!(
                "データディレクトリ: {}",
                if clean.is_empty() { "(自動検出)" } else { &clean }
            ));
            patch.konoasset_data_dir = Some(clean);
        }
        if let Some(ref dirs) = patch.watch_dirs {
            if dirs.len() > 32 {
                return Err("watch_dirs exceeds maximum of 32 entries".to_string());
            }
            let mut clean_dirs = Vec::with_capacity(dirs.len());
            for d in dirs {
                let clean = validate_local_dir_text(d, "watch_dirs")?;
                if !clean.is_empty() && !clean_dirs.contains(&clean) {
                    clean_dirs.push(clean);
                }
            }
            summary_lines.push(format!("監視フォルダ ({} 件): {}", clean_dirs.len(), clean_dirs.join(", ")));
            patch.watch_dirs = Some(clean_dirs);
        }
        if let Some(capture) = patch.booth_capture_unpurchased {
            summary_lines.push(format!(
                "未購入BOOTH自動取得: {}",
                if capture { "ON" } else { "OFF" }
            ));
        }
        if let Some(ref ext_ids) = patch.allowed_extension_ids {
            if ext_ids.len() > 16 {
                return Err("allowed_extension_ids exceeds maximum of 16 entries".to_string());
            }
            let mut clean_ids = Vec::with_capacity(ext_ids.len());
            for id in ext_ids {
                let clean = validate_extension_id_entry(id)?;
                if !clean_ids.contains(&clean) {
                    clean_ids.push(clean);
                }
            }
            summary_lines.push(format!(
                "許可ブラウザ拡張 ID ({} 件): {}",
                clean_ids.len(),
                if clean_ids.is_empty() {
                    "(なし)".to_string()
                } else {
                    clean_ids.join(", ")
                }
            ));
            patch.allowed_extension_ids = Some(clean_ids);
        }

        if summary_lines.is_empty() {
            return Err("update_bridge_config requires at least one setting field".to_string());
        }

        let normalized_json = serde_json::to_value(&patch)
            .map_err(|_| "Failed to serialize bridge config patch")?
            .to_string();
        Ok((summary_lines.join("\n"), normalized_json))
    }
}

#[tauri::command]
#[specta::specta]
pub async fn update_bridge_config(
    app: AppHandle,
    config_json: String,
) -> Result<LocalBridgeFetchResponse, String> {
    let (summary, normalized_json) = BridgeConfigPatch::parse(&config_json)?;
    #[cfg(all(windows, not(feature = "e2e")))]
    let confirm = move || crate::local_bridge::confirm_bridge_config_save(&summary);
    #[cfg(not(all(windows, not(feature = "e2e"))))]
    let _ = summary;
    super::confirmed_bridge_post(
        app,
        "/api/config".to_string(),
        normalized_json,
        "Bridge config save",
        #[cfg(all(windows, not(feature = "e2e")))]
        confirm,
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn reveal_bridge_api_token(app: AppHandle) -> Result<BridgeExtensionPairingInfo, String> {
    #[cfg(all(windows, not(feature = "e2e")))]
    {
        let confirmed =
            tokio::task::spawn_blocking(crate::local_bridge::confirm_reveal_bridge_api_token)
                .await
                .map_err(|e| format!("Failed to run native confirmation: {e}"))?;
        super::ensure_native_confirmation(confirmed, "Bridge API token reveal")?;
        let port = crate::local_bridge::verified_managed_port()
            .ok_or_else(|| "Local bridge is not running under KonoAsset+Plus management".to_string())?;
        let resources = crate::app_paths::resource_dir(&app).ok();
        let local_data = crate::app_paths::local_data_dir(&app).ok();
        let token = crate::local_bridge::read_configured_token(resources, local_data)
            .ok_or_else(|| "Local bridge API token is unavailable".to_string())?;
        Ok(BridgeExtensionPairingInfo {
            api_token: token,
            port,
        })
    }
    #[cfg(not(all(windows, not(feature = "e2e"))))]
    {
        let _ = app;
        Err("Bridge API token reveal requires Windows native confirmation".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn bridge_config_patch_validates_fields_and_rejects_unknown_keys() {
        let valid = json!({
            "share_original": false,
            "watch_dirs": ["D:\\Downloads"],
            "booth_capture_unpurchased": true,
            "allowed_extension_ids": ["abcdefghijklmnopabcdefghijklmnop"]
        });
        let (summary, normalized) = BridgeConfigPatch::parse(&valid.to_string()).unwrap();
        assert!(summary.contains("監視フォルダ"));
        assert!(summary.contains("許可ブラウザ拡張 ID"));
        let reparsed: serde_json::Value = serde_json::from_str(&normalized).unwrap();
        assert_eq!(reparsed["allowed_extension_ids"][0], "abcdefghijklmnopabcdefghijklmnop");

        for bad in [
            json!({}),
            json!({"api_token": "hijack"}),
            json!({"watch_dirs": ["\\\\server\\share"]}),
            json!({"konoasset_data_dir": "C:\\a\\..\\b"}),
            json!({"allowed_extension_ids": ["bad id with spaces"]}),
        ] {
            assert!(
                BridgeConfigPatch::parse(&bad.to_string()).is_err(),
                "expected rejection for {bad}"
            );
        }
    }
}
