use super::LocalBridgeFetchResponse;
use tauri::AppHandle;

use super::open::enforce_os_open_rate_limit;

pub(super) fn validate_outfit_id(outfit_id: &str) -> Result<&str, String> {
    let id = outfit_id.trim();
    if id.is_empty()
        || id.len() > 64
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
        || id == "."
        || id == ".."
        || id.contains("..")
    {
        return Err("invalid outfit_id".to_string());
    }
    Ok(id)
}

// 承認ダイアログの表示と実際に送る値が一致しない入力は拒否する。
fn checked_text(value: &str, limit: usize) -> Result<&str, String> {
    if value.is_empty() || value.trim() != value || value.chars().count() > limit
        || value.chars().any(|c| c.is_control() || matches!(c,
            '\u{061c}' | '\u{200e}' | '\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}'))
    {
        return Err("Invalid Unity confirmation field".into());
    }
    Ok(value)
}

fn checked_optional_text(value: &str, limit: usize) -> Result<&str, String> {
    if value.is_empty() {
        return Ok(value);
    }
    checked_text(value, limit)
}

fn project_path(raw: &str) -> Result<&str, String> {
    checked_text(raw, 1024)?;
    let bytes = raw.as_bytes();
    if !bytes.first().is_some_and(u8::is_ascii_alphabetic)
        || bytes.get(1) != Some(&b':')
        || !matches!(bytes.get(2), Some(b'/' | b'\\'))
        || raw
            .split(['/', '\\'])
            .any(|part| matches!(part, "." | ".."))
    {
        return Err("Invalid Unity project path".into());
    }
    Ok(raw)
}

#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct UnitySend {
    asset_id: String,
    rel_path: String,
    mode: String,
    project_path: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    project_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    write_license_memo: Option<bool>,
    #[serde(default, skip_serializing)]
    library_id: Option<String>,
    #[serde(skip)]
    normalized_json: String,
}

fn validate_optional_library_id(raw: Option<&str>) -> Result<Option<String>, String> {
    let Some(val) = raw else {
        return Ok(None);
    };
    let trimmed = val.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.len() > 128
        || !trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
    {
        return Err("Invalid libraryId".to_string());
    }
    Ok(Some(trimmed.to_string()))
}

impl UnitySend {
    fn parse(raw: &str) -> Result<Self, String> {
        let parsed: serde_json::Value =
            serde_json::from_str(raw).map_err(|_| "Invalid Unity payload")?;
        let mut send: Self =
            serde_json::from_value(parsed).map_err(|_| "Invalid Unity payload")?;
        checked_text(&send.asset_id, 128)?;
        if !send
            .asset_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
        {
            return Err("Invalid Unity asset ID".into());
        }
        checked_text(&send.rel_path, 1024)?;
        if send.rel_path.contains(':')
            || send
                .rel_path
                .split(['/', '\\'])
                .any(|part| matches!(part, "" | "." | ".."))
        {
            return Err("Invalid Unity asset path".into());
        }
        checked_optional_text(&send.project_name, 128)?;
        send.library_id = validate_optional_library_id(send.library_id.as_deref())?;
        match send.mode.as_str() {
            "open_in_unity" if send.project_path.is_empty() => {}
            "copy_to_inbox" | "open_in_unity" => {
                project_path(&send.project_path)?;
            }
            _ => return Err("Invalid Unity send mode".into()),
        }
        send.normalized_json = serde_json::to_value(&send)
            .map_err(|_| "Invalid Unity payload")?
            .to_string();
        Ok(send)
    }
}

#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct UnityProjectEntry {
    #[serde(default, skip_serializing_if = "String::is_empty")]
    name: String,
    path: String,
}

#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SaveUnityProjectsPayload {
    projects: Vec<UnityProjectEntry>,
}

impl SaveUnityProjectsPayload {
    fn parse(raw: &str) -> Result<(Vec<String>, String), String> {
        let parsed: serde_json::Value = serde_json::from_str(raw)
            .map_err(|_| "save_unity_projects requires valid JSON object".to_string())?;
        let payload: Self =
            serde_json::from_value(parsed).map_err(|_| "Invalid Unity projects list")?;
        if payload.projects.len() > 64 {
            return Err("Invalid Unity projects list".into());
        }
        let mut paths = Vec::with_capacity(payload.projects.len());
        for item in &payload.projects {
            checked_optional_text(&item.name, 128)?;
            paths.push(project_path(&item.path)?.to_owned());
        }
        let normalized_json = serde_json::to_value(&payload)
            .map_err(|_| "Invalid Unity projects list")?
            .to_string();
        Ok((paths, normalized_json))
    }
}

#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SendOutfitToUnityPayload {
    project_path: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    project_name: String,
    #[serde(default, skip_serializing)]
    library_id: Option<String>,
}

impl SendOutfitToUnityPayload {
    fn parse(raw: &str) -> Result<(String, Option<String>, String), String> {
        let parsed: serde_json::Value = serde_json::from_str(raw)
            .map_err(|_| "send_outfit_to_unity requires valid JSON object".to_string())?;
        let payload: Self =
            serde_json::from_value(parsed).map_err(|_| "Invalid Unity outfit payload")?;
        let project = project_path(&payload.project_path)?.to_owned();
        checked_optional_text(&payload.project_name, 128)?;
        let library_id = validate_optional_library_id(payload.library_id.as_deref())?;
        let normalized_json = serde_json::to_value(&payload)
            .map_err(|_| "Invalid Unity outfit payload")?
            .to_string();
        Ok((project, library_id, normalized_json))
    }
}

async fn resolve_library_headers(
    app: &AppHandle,
    explicit_library_id: Option<String>,
) -> Result<Vec<(String, String)>, String> {
    if let Some(lib_id) = explicit_library_id {
        return Ok(vec![("x-konoasset-library-id".to_string(), lib_id)]);
    }
    let resp = super::http::execute_verified_bridge_fetch(
        app.clone(),
        "/api/config?view=connection".to_string(),
        "GET",
        vec![],
        None,
    )
    .await?;
    use base64::Engine;
    let decoded = base64::engine::general_purpose::STANDARD
        .decode(&resp.body_base64)
        .map_err(|_| "Failed to decode bridge connection config".to_string())?;
    let val: serde_json::Value = serde_json::from_slice(&decoded)
        .map_err(|_| "Failed to parse bridge connection config".to_string())?;
    let lib_id = val["libraryId"]
        .as_str()
        .and_then(|s| validate_optional_library_id(Some(s)).ok().flatten())
        .ok_or_else(|| "Active library ID is unavailable".to_string())?;
    Ok(vec![("x-konoasset-library-id".to_string(), lib_id)])
}

#[tauri::command]
#[specta::specta]
pub async fn save_unity_projects(
    app: AppHandle,
    projects_json: String,
) -> Result<LocalBridgeFetchResponse, String> {
    let (paths, normalized_json) = SaveUnityProjectsPayload::parse(&projects_json)?;
    #[cfg(all(windows, not(feature = "e2e")))]
    let confirm = move || crate::local_bridge::confirm_unity_projects_save(&paths);
    #[cfg(not(all(windows, not(feature = "e2e"))))]
    let _ = paths;
    super::confirmed_bridge_post(
        app,
        "/api/unity/projects".to_string(),
        normalized_json,
        "Unity projects save",
        #[cfg(all(windows, not(feature = "e2e")))]
        confirm,
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn send_to_unity(
    app: AppHandle,
    payload_json: String,
) -> Result<LocalBridgeFetchResponse, String> {
    let send = UnitySend::parse(&payload_json)?;
    if send.mode == "open_in_unity" {
        enforce_os_open_rate_limit()?;
    }
    let headers = resolve_library_headers(&app, send.library_id.clone()).await?;
    let body = send.normalized_json;
    #[cfg(all(windows, not(feature = "e2e")))]
    let confirm = move || {
        crate::local_bridge::confirm_unity_send(
            &send.mode,
            &send.project_path,
            &send.asset_id,
            &send.rel_path,
        )
    };
    super::confirmed_bridge_post_with_headers(
        app,
        "/api/unity/send".to_string(),
        headers,
        body,
        "Unity asset send",
        #[cfg(all(windows, not(feature = "e2e")))]
        confirm,
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn send_outfit_to_unity(
    app: AppHandle,
    outfit_id: String,
    payload_json: String,
) -> Result<LocalBridgeFetchResponse, String> {
    let id = validate_outfit_id(&outfit_id)?.to_string();
    let (project, library_id, normalized_json) = SendOutfitToUnityPayload::parse(&payload_json)?;
    let headers = resolve_library_headers(&app, library_id).await?;
    #[cfg(all(windows, not(feature = "e2e")))]
    let confirm = {
        let id_for_dlg = id.clone();
        move || crate::local_bridge::confirm_unity_outfit_send(&id_for_dlg, &project)
    };
    #[cfg(not(all(windows, not(feature = "e2e"))))]
    let _ = project;
    super::confirmed_bridge_post_with_headers(
        app,
        format!("/api/outfits/{id}/send-unity"),
        headers,
        normalized_json,
        "Unity outfit send",
        #[cfg(all(windows, not(feature = "e2e")))]
        confirm,
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn unity_send_requires_an_unambiguous_target() {
        let valid = json!({"assetId":"asset-123","relPath":"a/b.prefab","projectPath":"D:/Project","mode":"copy_to_inbox","projectName":"Example","writeLicenseMemo":true});
        let parsed = UnitySend::parse(&format!("  {}  ", valid)).expect("valid payload");
        assert_eq!(parsed.normalized_json, valid.to_string());
        // 重複キーは検証済みの単一値へ正規化される。
        let dup_raw = r#"{"assetId":"asset-123","assetId":"asset-456","relPath":"a/b.prefab","projectPath":"D:/Project","mode":"copy_to_inbox"}"#;
        let dup = UnitySend::parse(dup_raw).expect("deduplicated payload");
        assert_eq!(dup.asset_id, "asset-456");
        let reparsed: serde_json::Value = serde_json::from_str(&dup.normalized_json).unwrap();
        assert_eq!(reparsed["assetId"], "asset-456");
        assert_eq!(dup.normalized_json.matches("\"assetId\"").count(), 1);
        let too_long = "a".repeat(129);
        for (field, value) in [
            ("assetId", ""),
            ("assetId", "id\nother"),
            ("relPath", "../secret"),
            ("projectPath", ""),
            ("projectPath", "D:/a\u{202e}b"),
            ("projectName", "bad\nname"),
            ("projectName", "bad\u{202e}name"),
            ("projectName", too_long.as_str()),
            ("mode", "unknown"),
            ("projectPath", "D:/a/../other"),
            ("extra", "untrusted"),
        ] {
            let mut bad = valid.clone();
            bad[field] = json!(value);
            assert!(UnitySend::parse(&bad.to_string()).is_err(), "{field}");
        }
    }

    #[test]
    fn unity_project_confirmation_includes_every_path() {
        let mut items = vec![json!({"path":"D:/Project"}); 6];
        items[5] = json!({"name":"Main","path":"C:/Other"});
        let (paths, normalized) =
            SaveUnityProjectsPayload::parse(&json!({"projects":items}).to_string()).unwrap();
        assert_eq!(paths[5], "C:/Other");
        let reparsed: serde_json::Value = serde_json::from_str(&normalized).unwrap();
        assert_eq!(reparsed["projects"][5]["name"], "Main");

        for bad_payload in [
            json!({"projects":[{"path":"C:/Other\nhidden"}]}),
            json!({"projects":[{"name":"bad\u{202e}name","path":"C:/Other"}]}),
            json!({"projects":[{"name":"x".repeat(129),"path":"C:/Other"}]}),
            json!({"projects":[{"path":"C:/Other","extra":1}]}),
            json!({"projects":[{}]}),
            json!({"projects":[{"path":"C:/Other"}],"extra":true}),
        ] {
            assert!(
                SaveUnityProjectsPayload::parse(&bad_payload.to_string()).is_err(),
                "{bad_payload}"
            );
        }
    }

    #[test]
    fn send_outfit_to_unity_rejects_unknown_fields_and_invalid_project_name() {
        let valid = json!({"projectPath":"D:/Project","projectName":"AvatarProject"});
        let (project, library_id, normalized) =
            SendOutfitToUnityPayload::parse(&valid.to_string()).expect("valid outfit payload");
        assert_eq!(project, "D:/Project");
        assert_eq!(library_id, None);
        assert_eq!(normalized, valid.to_string());

        let with_lib = json!({"projectPath":"D:/Project","libraryId":"lib-123"});
        let (_, parsed_lib, lib_norm) =
            SendOutfitToUnityPayload::parse(&with_lib.to_string()).expect("payload with libraryId");
        assert_eq!(parsed_lib.as_deref(), Some("lib-123"));
        assert!(!lib_norm.contains("libraryId"));

        let min_valid = json!({"projectPath":"D:/Project"});
        assert!(SendOutfitToUnityPayload::parse(&min_valid.to_string()).is_ok());

        for bad in [
            json!({"projectPath":"D:/Project","extra":"nope"}),
            json!({"projectPath":"D:/Project","projectName":"bad\nname"}),
            json!({"projectPath":"D:/Project","projectName":"bad\u{202e}name"}),
            json!({"projectPath":"D:/Project","projectName":"a".repeat(129)}),
            json!({"projectPath":"D:/Project","projectName":" leading"}),
            json!({"projectPath":"D:/Project/../Other"}),
        ] {
            assert!(
                SendOutfitToUnityPayload::parse(&bad.to_string()).is_err(),
                "{bad}"
            );
        }
    }
}
