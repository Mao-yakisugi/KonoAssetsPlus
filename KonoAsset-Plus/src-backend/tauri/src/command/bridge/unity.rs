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

#[tauri::command]
#[specta::specta]
pub async fn save_unity_projects(
    app: AppHandle,
    projects_json: String,
) -> Result<LocalBridgeFetchResponse, String> {
    let parsed: serde_json::Value = serde_json::from_str(&projects_json)
        .map_err(|_| "save_unity_projects requires valid JSON object".to_string())?;
    let obj = parsed
        .as_object()
        .ok_or_else(|| "save_unity_projects requires JSON object".to_string())?;
    let Some(projects_arr) = obj.get("projects").and_then(serde_json::Value::as_array) else {
        return Err("save_unity_projects requires projects array".to_string());
    };
    #[cfg(all(windows, not(feature = "e2e")))]
    let confirm = {
        let count = projects_arr.len();
        let mut preview_items: Vec<String> = projects_arr
            .iter()
            .take(5)
            .filter_map(|item| item.get("path").and_then(serde_json::Value::as_str))
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .collect();
        if count > 5 {
            preview_items.push(format!("…（他 {} 件）", count - 5));
        }
        let preview = if preview_items.is_empty() {
            "（一覧をクリア）".to_string()
        } else {
            preview_items.join(" / ")
        };
        move || crate::local_bridge::confirm_unity_projects_save(count, &preview)
    };
    #[cfg(not(all(windows, not(feature = "e2e"))))]
    {
        let _ = projects_arr;
    }
    super::confirmed_bridge_post(
        app,
        "/api/unity/projects".to_string(),
        projects_json,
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
    let parsed: serde_json::Value = serde_json::from_str(&payload_json)
        .map_err(|_| "send_to_unity requires valid JSON object".to_string())?;
    let obj = parsed
        .as_object()
        .ok_or_else(|| "send_to_unity requires JSON object".to_string())?;
    let mode = obj
        .get("mode")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    if !matches!(mode, "" | "copy_to_inbox" | "open_in_unity") {
        return Err(format!("unsupported unity send mode: {mode}"));
    }
    if mode == "open_in_unity" {
        enforce_os_open_rate_limit()?;
    }
    #[cfg(all(windows, not(feature = "e2e")))]
    let confirm = {
        let mode_for_dlg = if mode.is_empty() {
            "copy_to_inbox"
        } else {
            mode
        }
        .to_string();
        let project_for_dlg = obj
            .get("projectPath")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("(OS 関連付け起動)")
            .to_string();
        let rel_for_dlg = obj
            .get("relPath")
            .and_then(serde_json::Value::as_str)
            .or_else(|| obj.get("assetId").and_then(serde_json::Value::as_str))
            .unwrap_or("(未指定)")
            .to_string();
        move || {
            crate::local_bridge::confirm_unity_send(&mode_for_dlg, &project_for_dlg, &rel_for_dlg)
        }
    };
    super::confirmed_bridge_post(
        app,
        "/api/unity/send".to_string(),
        payload_json,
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
    let parsed: serde_json::Value = serde_json::from_str(&payload_json)
        .map_err(|_| "send_outfit_to_unity requires valid JSON object".to_string())?;
    let obj = parsed
        .as_object()
        .ok_or_else(|| "send_outfit_to_unity requires JSON object".to_string())?;
    #[cfg(all(windows, not(feature = "e2e")))]
    let confirm = {
        let id_for_dlg = id.clone();
        let project_for_dlg = obj
            .get("projectPath")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("(未指定)")
            .to_string();
        move || crate::local_bridge::confirm_unity_outfit_send(&id_for_dlg, &project_for_dlg)
    };
    #[cfg(not(all(windows, not(feature = "e2e"))))]
    {
        let _ = obj;
    }
    super::confirmed_bridge_post(
        app,
        format!("/api/outfits/{id}/send-unity"),
        payload_json,
        "Unity outfit send",
        #[cfg(all(windows, not(feature = "e2e")))]
        confirm,
    )
    .await
}
