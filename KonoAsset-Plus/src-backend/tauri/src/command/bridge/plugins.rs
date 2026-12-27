#[cfg(all(windows, not(feature = "e2e")))]
use super::ensure_native_confirmation;
use super::{
    LocalBridgeFetchResponse,
    http::{decode_base64_bytes, execute_verified_bridge_fetch},
};
use futures_lite::io::AsyncReadExt;
use tauri::AppHandle;

#[path = "../../../../../../shared/bridge_security/plugin_id.rs"]
mod plugin_id;

pub(super) fn validate_plugin_id(plugin_id: &str) -> Result<&str, String> {
    plugin_id::validate(plugin_id).ok_or_else(|| "invalid plugin_id".to_string())
}

pub(super) fn resolve_plugin_install_path(mode: &str) -> Result<&'static str, String> {
    match mode.trim() {
        "zip" => Ok("/api/plugins/install/zip"),
        "files" => Ok("/api/plugins/install/files"),
        "bundled" => Ok("/api/plugins/bundled/install"),
        other => Err(format!("unsupported plugin install mode: {other}")),
    }
}

#[cfg(any(test, all(windows, not(feature = "e2e"))))]
pub(super) fn sandbox_hash(resp: &LocalBridgeFetchResponse, plugin_id: &str) -> Option<String> {
    if resp.status != 200 {
        return None;
    }
    let bytes = decode_base64_bytes(&resp.body_base64).ok()?;
    let val: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
    let mut matches = val["plugins"]
        .as_array()?
        .iter()
        .filter(|p| p["id"] == plugin_id);
    let item = matches.next()?;
    if matches.next().is_some() || !item["error"].is_null() || item["runtime"] != "sandbox" {
        return None;
    }
    let hash = item["contentHash"].as_str()?;
    let digits = hash.strip_prefix("sha256:")?;
    (digits.len() == 64 && digits.bytes().all(|c| c.is_ascii_hexdigit())).then(|| hash.to_owned())
}

#[tauri::command]
#[specta::specta]
pub async fn set_native_plugin_policy(
    app: AppHandle,
    allow_native_plugins: bool,
) -> Result<LocalBridgeFetchResponse, String> {
    #[cfg(all(windows, not(feature = "e2e")))]
    let confirm = move || crate::local_bridge::confirm_native_plugin_policy(allow_native_plugins);
    let body = serde_json::json!({ "allowNativePlugins": allow_native_plugins }).to_string();
    super::confirmed_bridge_post(
        app,
        "/api/plugins/native-policy".to_string(),
        body,
        "Native plugin policy update",
        #[cfg(all(windows, not(feature = "e2e")))]
        confirm,
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn approve_plugin(
    app: AppHandle,
    plugin_id: String,
    expected_hash: String,
    expected_permissions: Vec<String>,
    enable: bool,
) -> Result<LocalBridgeFetchResponse, String> {
    let id = validate_plugin_id(&plugin_id)?.to_string();
    #[cfg(all(windows, not(feature = "e2e")))]
    let confirm = {
        let id_for_dialog = id.clone();
        move || crate::local_bridge::confirm_plugin_approve(&id_for_dialog, enable)
    };
    let body = serde_json::json!({
        "expectedHash": expected_hash,
        "expectedPermissions": expected_permissions,
        "enable": enable,
    })
    .to_string();
    super::confirmed_bridge_post(
        app,
        format!("/api/plugins/{id}/approve"),
        body,
        "Plugin approval",
        #[cfg(all(windows, not(feature = "e2e")))]
        confirm,
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn toggle_plugin(
    app: AppHandle,
    plugin_id: String,
    enabled: bool,
) -> Result<LocalBridgeFetchResponse, String> {
    let id = validate_plugin_id(&plugin_id)?.to_string();
    #[cfg(all(windows, not(feature = "e2e")))]
    let body = {
        let list_resp = execute_verified_bridge_fetch(
            app.clone(),
            "/api/plugins".to_string(),
            "GET",
            Vec::new(),
            None,
        )
        .await;
        if let Some(hash) = list_resp.ok().and_then(|resp| sandbox_hash(&resp, &id)) {
            serde_json::json!({"enabled":enabled, "expectedRuntime":"sandbox", "expectedHash":hash})
        } else {
            let id_for_dialog = id.clone();
            let confirmed = tokio::task::spawn_blocking(move || {
                crate::local_bridge::confirm_native_plugin_toggle(&id_for_dialog, enabled)
            })
            .await
            .map_err(|e| format!("Failed to run native confirmation: {e}"))?;
            ensure_native_confirmation(confirmed, "Native plugin toggle")?;
            serde_json::json!({"enabled":enabled})
        }
    }
    .to_string();
    #[cfg(not(all(windows, not(feature = "e2e"))))]
    let body = serde_json::json!({"enabled": enabled}).to_string();
    execute_verified_bridge_fetch(
        app,
        format!("/api/plugins/{id}/toggle"),
        "POST",
        vec![("content-type".to_string(), "application/json".to_string())],
        Some(body),
    )
    .await
}

const MAX_ZIP_BYTES: usize = 10 * 1024 * 1024;
const MAX_PLUGIN_FILES: usize = 200;
const MAX_MANIFEST_BYTES: usize = 256 * 1024;

fn format_preview_list(items: &[String], max_shown: usize) -> String {
    if items.len() <= max_shown {
        items.join(", ")
    } else {
        let shown = items[..max_shown].join(", ");
        format!("{shown} ほか {} 件", items.len() - max_shown)
    }
}

fn is_hidden_entry(name: &str) -> bool {
    name.starts_with('.') || name == "__MACOSX"
}

fn normalize_rel_path(raw: &str, allow_trailing_slash: bool) -> Result<Vec<String>, String> {
    if raw.is_empty() || raw.contains('\0') || raw.chars().any(char::is_control) {
        return Err("Invalid plugin archive path".to_string());
    }
    let normalized = raw.replace('\\', "/");
    let trimmed = if allow_trailing_slash {
        normalized.trim_end_matches('/')
    } else {
        normalized.as_str()
    };
    if trimmed.is_empty() || trimmed.starts_with('/') || trimmed.contains(':') {
        return Err("Invalid plugin archive path".to_string());
    }
    let mut parts = Vec::new();
    for part in trimmed.split('/') {
        if part.is_empty() || matches!(part, "." | "..") {
            return Err("Invalid plugin archive path".to_string());
        }
        parts.push(part.to_string());
    }
    Ok(parts)
}

fn locate_manifest_path(file_paths: &[Vec<String>]) -> Result<Vec<String>, String> {
    if file_paths
        .iter()
        .any(|parts| parts.len() == 1 && parts[0] == "manifest.json")
    {
        return Ok(vec!["manifest.json".to_string()]);
    }
    let mut tops = std::collections::BTreeSet::new();
    for parts in file_paths {
        if let Some(first) = parts.first()
            && !is_hidden_entry(first)
        {
            tops.insert(first.as_str());
        }
    }
    if tops.len() == 1
        && let Some(&top) = tops.iter().next()
    {
        let candidate = vec![top.to_string(), "manifest.json".to_string()];
        if file_paths.iter().any(|parts| parts == &candidate) {
            return Ok(candidate);
        }
    }
    Err("manifest.json not found at root or single top-level folder".to_string())
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct VerifiedManifestSummary {
    pub(super) id: String,
    pub(super) version: String,
    pub(super) runtime: String,
    pub(super) permissions: Vec<String>,
    pub(super) file_count: usize,
    pub(super) declared_file_name: Option<String>,
}

impl VerifiedManifestSummary {
    pub(super) fn format_for_dialog(&self) -> String {
        let runtime_label = if self.runtime == "native" {
            "native（ネイティブ・外部プロセス実行あり）"
        } else {
            "sandbox（サンドボックス）"
        };
        let perms = if self.permissions.is_empty() {
            "なし".to_string()
        } else {
            format_preview_list(&self.permissions, 8)
        };
        let mut lines = vec![
            format!("プラグイン ID: {}", self.id),
            format!("バージョン: {}", self.version),
            format!("実行環境: {runtime_label}"),
            format!("要求権限: {perms}"),
            format!("ファイル数: {} 件", self.file_count),
        ];
        if self.runtime == "native" {
            lines.push(
                "※ 警告: このパッケージは native ランタイムを要求しています（外部プロセス実行権限あり）。"
                    .to_string(),
            );
        }
        if let Some(name) = &self.declared_file_name {
            lines.push(format!("参考（申告ファイル名）: {name}"));
        }
        lines.join("\n")
    }
}

fn parse_manifest_summary(
    bytes: &[u8],
    file_count: usize,
    declared_file_name: Option<String>,
) -> Result<VerifiedManifestSummary, String> {
    if bytes.len() > MAX_MANIFEST_BYTES {
        return Err("manifest.json exceeds maximum allowed size".to_string());
    }
    let val: serde_json::Value =
        serde_json::from_slice(bytes).map_err(|_| "manifest.json is not valid JSON".to_string())?;
    let obj = val
        .as_object()
        .ok_or_else(|| "manifest.json must be a JSON object".to_string())?;
    let raw_id = obj
        .get("id")
        .and_then(serde_json::Value::as_str)
        .ok_or_else(|| "manifest.json requires valid id".to_string())?;
    let id = validate_plugin_id(raw_id)?.to_string();
    let version = obj
        .get("version")
        .and_then(serde_json::Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 64)
        .ok_or_else(|| "manifest.json requires valid version".to_string())?
        .to_string();
    let runtime = obj
        .get("runtime")
        .and_then(serde_json::Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("sandbox");
    if !matches!(runtime, "sandbox" | "native") {
        return Err(format!("Unsupported plugin runtime: {runtime}"));
    }
    let permissions = match obj.get("permissions") {
        None | Some(serde_json::Value::Null) => Vec::new(),
        Some(serde_json::Value::Array(items)) => {
            let mut perms = Vec::with_capacity(items.len());
            for item in items {
                let perm = item
                    .as_str()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| "manifest.json permissions must be strings".to_string())?;
                perms.push(perm.to_string());
            }
            perms
        }
        Some(_) => return Err("manifest.json permissions must be an array".to_string()),
    };
    Ok(VerifiedManifestSummary {
        id,
        version,
        runtime: runtime.to_string(),
        permissions,
        file_count,
        declared_file_name,
    })
}

async fn inspect_zip_manifest(parsed: &serde_json::Value) -> Result<VerifiedManifestSummary, String> {
    let encoded = parsed
        .get("zipBase64")
        .and_then(serde_json::Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "zipBase64 is required".to_string())?;
    let bytes = decode_base64_bytes(encoded)?;
    if bytes.is_empty() {
        return Err("ZIP payload is empty".to_string());
    }
    if bytes.len() > MAX_ZIP_BYTES {
        return Err(format!(
            "ZIP exceeds maximum allowed size ({MAX_ZIP_BYTES} bytes)"
        ));
    }

    let opts = async_zip::base::read1::ZipOptions {
        max_cd_num_files: MAX_PLUGIN_FILES as u64,
        ..Default::default()
    };
    let reader = async_zip::base::read1::seek::ZipArchiveReader::open_with_options(
        futures_lite::io::Cursor::new(bytes),
        opts,
    )
    .await
    .map_err(|_| "Invalid ZIP archive".to_string())?;
    let entries = reader.cdrs();
    if entries.len() > MAX_PLUGIN_FILES {
        return Err(format!("ZIP exceeds max file count ({MAX_PLUGIN_FILES})"));
    }

    let mut file_entries: Vec<(usize, Vec<String>)> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for (idx, cdr) in entries.iter().enumerate() {
        // Unix ファイルモードでシンボリックリンク (0o120000) を事前拒否する。
        let unix_mode = cdr.cdrh.exter_attr >> 16;
        if (unix_mode & 0o170000) == 0o120000 {
            return Err("Symlink entry not allowed in ZIP".to_string());
        }
        let raw_name = cdr
            .insecure_file_name
            .as_str()
            .ok_or_else(|| "Invalid UTF-8 filename in ZIP".to_string())?;
        let is_dir = raw_name.ends_with('/') || raw_name.ends_with('\\');
        let parts = normalize_rel_path(raw_name, true)?;
        if !is_dir {
            let key: Vec<String> = parts.iter().map(|p| p.to_ascii_lowercase()).collect();
            if !seen.insert(key) {
                return Err("Duplicate file entry in ZIP archive".to_string());
            }
            file_entries.push((idx, parts));
        }
    }

    let file_paths: Vec<Vec<String>> = file_entries.iter().map(|(_, p)| p.clone()).collect();
    let manifest_path = locate_manifest_path(&file_paths)?;
    let manifest_idx = file_entries
        .iter()
        .find(|(_, p)| p == &manifest_path)
        .map(|(idx, _)| *idx)
        .ok_or_else(|| "manifest.json not found in ZIP".to_string())?;

    let mut entry_reader = reader
        .file_oneshot(manifest_idx)
        .await
        .map_err(|_| "Failed to read manifest.json from ZIP".to_string())?;
    let mut manifest_bytes = Vec::new();
    let mut chunk = [0u8; 8192];
    loop {
        let n = entry_reader
            .read(&mut chunk)
            .await
            .map_err(|_| "Failed to decompress manifest.json from ZIP".to_string())?;
        if n == 0 {
            break;
        }
        if manifest_bytes.len().saturating_add(n) > MAX_MANIFEST_BYTES {
            return Err("manifest.json exceeds maximum allowed size".to_string());
        }
        manifest_bytes.extend_from_slice(&chunk[..n]);
    }

    let declared_file_name = parsed
        .get("fileName")
        .or_else(|| parsed.get("filename"))
        .and_then(serde_json::Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.rsplit(['/', '\\']).next().unwrap_or(s).to_string());

    parse_manifest_summary(&manifest_bytes, file_entries.len(), declared_file_name)
}

fn inspect_files_manifest(parsed: &serde_json::Value) -> Result<VerifiedManifestSummary, String> {
    let files = parsed
        .get("files")
        .and_then(serde_json::Value::as_array)
        .ok_or_else(|| "files array is required".to_string())?;
    if files.is_empty() {
        return Err("files array must not be empty".to_string());
    }
    if files.len() > MAX_PLUGIN_FILES {
        return Err(format!("Too many files (max {MAX_PLUGIN_FILES})"));
    }

    let mut normalized_entries: Vec<(Vec<String>, &serde_json::Value)> =
        Vec::with_capacity(files.len());
    let mut seen = std::collections::HashSet::new();
    for item in files {
        let obj = item
            .as_object()
            .ok_or_else(|| "Invalid file entry".to_string())?;
        let raw_path = obj
            .get("path")
            .and_then(serde_json::Value::as_str)
            .ok_or_else(|| "File entry requires path".to_string())?;
        let parts = normalize_rel_path(raw_path, false)?;
        let key: Vec<String> = parts.iter().map(|p| p.to_ascii_lowercase()).collect();
        if !seen.insert(key) {
            return Err("Duplicate file entry in plugin payload".to_string());
        }
        normalized_entries.push((parts, item));
    }

    let file_paths: Vec<Vec<String>> = normalized_entries.iter().map(|(p, _)| p.clone()).collect();
    let manifest_path = locate_manifest_path(&file_paths)?;
    let manifest_entry = normalized_entries
        .iter()
        .find(|(p, _)| p == &manifest_path)
        .map(|(_, item)| *item)
        .ok_or_else(|| "manifest.json not found in files payload".to_string())?;

    let manifest_bytes = if let Some(b64) = manifest_entry
        .get("contentBase64")
        .and_then(serde_json::Value::as_str)
    {
        decode_base64_bytes(b64)?
    } else if let Some(text) = manifest_entry.get("text").and_then(serde_json::Value::as_str) {
        text.as_bytes().to_vec()
    } else {
        return Err("Missing content for manifest.json".to_string());
    };

    parse_manifest_summary(&manifest_bytes, normalized_entries.len(), None)
}

pub(super) async fn build_plugin_install_confirmation_summary(
    mode: &str,
    parsed: &serde_json::Value,
) -> Result<String, String> {
    match mode.trim() {
        "zip" => Ok(inspect_zip_manifest(parsed).await?.format_for_dialog()),
        "files" => Ok(inspect_files_manifest(parsed)?.format_for_dialog()),
        "bundled" => {
            if let Some(ids) = parsed
                .get("pluginIds")
                .and_then(serde_json::Value::as_array)
            {
                let mut items = Vec::with_capacity(ids.len());
                for id in ids {
                    let raw = id
                        .as_str()
                        .ok_or_else(|| "pluginIds must contain strings".to_string())?;
                    items.push(validate_plugin_id(raw)?.to_string());
                }
                if items.is_empty() {
                    Ok("対象: 同梱プラグイン（指定なし）".to_string())
                } else {
                    Ok(format!(
                        "対象プラグイン: {} 件 ({})",
                        items.len(),
                        format_preview_list(&items, 5)
                    ))
                }
            } else if parsed.get("pluginIds").is_none_or(serde_json::Value::is_null) {
                Ok("対象プラグイン: 公式同梱プラグイン一式（すべて）".to_string())
            } else {
                Err("pluginIds must be an array".to_string())
            }
        }
        other => Err(format!("unsupported plugin install mode: {other}")),
    }
}

pub(super) fn parse_plugin_install_payload(
    payload_json: &str,
) -> Result<serde_json::Value, String> {
    let parsed: serde_json::Value = serde_json::from_str(payload_json)
        .map_err(|_| "install_plugin_package requires valid JSON object".to_string())?;
    if !parsed.is_object() {
        return Err("install_plugin_package requires JSON object".to_string());
    }
    Ok(parsed)
}

#[tauri::command]
#[specta::specta]
pub async fn install_plugin_package(
    app: AppHandle,
    mode: String,
    payload_json: String,
) -> Result<LocalBridgeFetchResponse, String> {
    let path = resolve_plugin_install_path(&mode)?.to_string();
    let parsed = parse_plugin_install_payload(&payload_json)?;
    // F-01: 確認ダイアログ表示前に実体マニフェスト（id / version / runtime / permissions）を事前検証する。
    let mode_owned = mode.trim().to_string();
    let target_summary = build_plugin_install_confirmation_summary(&mode_owned, &parsed).await?;
    #[cfg(all(windows, not(feature = "e2e")))]
    let confirm = move || crate::local_bridge::confirm_plugin_install(&mode_owned, &target_summary);
    #[cfg(not(all(windows, not(feature = "e2e"))))]
    let _ = target_summary;
    // FIND-04: 生の payload_json をそのまま転送せず、検証・パース済みの JSON を再シリアライズして送る。
    super::confirmed_bridge_post(
        app,
        path,
        parsed.to_string(),
        "Plugin installation",
        #[cfg(all(windows, not(feature = "e2e")))]
        confirm,
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn uninstall_plugin(
    app: AppHandle,
    plugin_id: String,
    delete_storage: bool,
) -> Result<LocalBridgeFetchResponse, String> {
    let id = validate_plugin_id(&plugin_id)?.to_string();
    #[cfg(all(windows, not(feature = "e2e")))]
    let confirm = {
        let id_for_dialog = id.clone();
        move || crate::local_bridge::confirm_plugin_uninstall(&id_for_dialog, delete_storage)
    };
    let body = serde_json::json!({ "deleteStorage": delete_storage }).to_string();
    super::confirmed_bridge_post(
        app,
        format!("/api/plugins/{id}/uninstall"),
        body,
        "Plugin uninstall",
        #[cfg(all(windows, not(feature = "e2e")))]
        confirm,
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn purge_plugin_storage(
    app: AppHandle,
    plugin_id: String,
) -> Result<LocalBridgeFetchResponse, String> {
    let id = validate_plugin_id(&plugin_id)?.to_string();
    #[cfg(all(windows, not(feature = "e2e")))]
    let confirm = {
        let id_for_dialog = id.clone();
        move || crate::local_bridge::confirm_plugin_purge_storage(&id_for_dialog)
    };
    super::confirmed_bridge_post(
        app,
        format!("/api/plugins/{id}/purge-storage"),
        "{}".to_string(),
        "Plugin storage purge",
        #[cfg(all(windows, not(feature = "e2e")))]
        confirm,
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn stop_plugin(
    app: AppHandle,
    plugin_id: String,
) -> Result<LocalBridgeFetchResponse, String> {
    let id = validate_plugin_id(&plugin_id)?;
    execute_verified_bridge_fetch(
        app,
        format!("/api/plugins/{id}/stop"),
        "POST",
        vec![],
        Some("{}".to_string()),
    )
    .await
}

pub(super) fn media_path(plugin: &str, slot: &str) -> Result<String, String> {
    let id = validate_plugin_id(plugin)?;
    if !plugin_id::valid_key(slot, 32) || !plugin_id::safe_name(slot) {
        return Err("invalid media slot".into());
    }
    Ok(format!("/api/plugins/{id}/media/{slot}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::command::bridge::http::encode_base64;
    use async_zip::{Compression, ZipEntryBuilder, base::write::ZipFileWriter};
    use serde_json::json;

    fn make_zip_base64(entries: &[(&str, &[u8])]) -> String {
        futures_lite::future::block_on(async {
            let mut buf = Vec::new();
            let mut writer = ZipFileWriter::new(&mut buf);
            for (name, data) in entries {
                let builder = ZipEntryBuilder::new((*name).into(), Compression::Stored);
                writer
                    .write_entry_whole(builder, data)
                    .await
                    .expect("write zip entry");
            }
            writer.close().await.expect("close zip");
            encode_base64(&buf)
        })
    }

    #[test]
    fn zip_preview_exposes_real_manifest_over_spoofed_filename() {
        let manifest = json!({
            "id": "untrusted-native-tool",
            "name": "Spoofed Name",
            "version": "2.3.4",
            "runtime": "native",
            "permissions": ["assets:read", "storage"]
        })
        .to_string();
        let zip_b64 = make_zip_base64(&[
            ("pkg/manifest.json", manifest.as_bytes()),
            ("pkg/renderer.js", b"console.log('hi');"),
        ]);
        let payload = json!({
            "fileName": "official-theme-pack.zip",
            "zipBase64": zip_b64
        });
        let summary = futures_lite::future::block_on(
            build_plugin_install_confirmation_summary("zip", &payload),
        )
        .expect("valid zip manifest");
        assert!(summary.contains("プラグイン ID: untrusted-native-tool"));
        assert!(summary.contains("バージョン: 2.3.4"));
        assert!(summary.contains("native"));
        assert!(summary.contains("assets:read, storage"));
        assert!(summary.contains("ファイル数: 2 件"));
        assert!(summary.contains("参考（申告ファイル名）: official-theme-pack.zip"));
    }

    #[test]
    fn files_and_bundled_previews_validate_manifest_and_ids() {
        let manifest = json!({
            "id": "demo-sandbox-plugin",
            "version": "1.0.0",
            "permissions": ["i18n"]
        })
        .to_string();
        let files_payload = json!({
            "files": [
                {"path": "demo/manifest.json", "contentBase64": encode_base64(manifest.as_bytes())},
                {"path": "demo/renderer.js", "contentBase64": encode_base64(b"() => {}")}
            ]
        });
        let files_summary = futures_lite::future::block_on(
            build_plugin_install_confirmation_summary("files", &files_payload),
        )
        .expect("valid files manifest");
        assert!(files_summary.contains("プラグイン ID: demo-sandbox-plugin"));
        assert!(files_summary.contains("sandbox"));
        assert!(files_summary.contains("要求権限: i18n"));
        assert!(files_summary.contains("ファイル数: 2 件"));

        let bundled_summary = futures_lite::future::block_on(
            build_plugin_install_confirmation_summary(
                "bundled",
                &json!({
                    "pluginIds": ["p1", "p2", "p3", "p4", "p5", "p6"]
                }),
            ),
        )
        .expect("valid bundled ids");
        assert_eq!(
            bundled_summary,
            "対象プラグイン: 6 件 (p1, p2, p3, p4, p5 ほか 1 件)"
        );

        let all_bundled = futures_lite::future::block_on(
            build_plugin_install_confirmation_summary("bundled", &json!({"overwrite": true})),
        )
        .expect("valid all bundled");
        assert_eq!(
            all_bundled,
            "対象プラグイン: 公式同梱プラグイン一式（すべて）"
        );
    }

    #[test]
    fn rejects_missing_or_invalid_manifest_before_confirmation() {
        // manifest.json 不在の ZIP は拒否
        let no_manifest = make_zip_base64(&[("pkg/renderer.js", b"1")]);
        assert!(
            futures_lite::future::block_on(build_plugin_install_confirmation_summary(
                "zip",
                &json!({"fileName": "trusted.zip", "zipBase64": no_manifest})
            ))
            .is_err()
        );

        // パストラバーサルを含む ZIP は拒否
        let traversal = make_zip_base64(&[("../manifest.json", br#"{"id":"abc","version":"1.0"}"#)]);
        assert!(
            futures_lite::future::block_on(build_plugin_install_confirmation_summary(
                "zip",
                &json!({"zipBase64": traversal})
            ))
            .is_err()
        );

        // 不正 runtime / 不正 ID を含む files ペイロードは拒否
        let bad_runtime = encode_base64(br#"{"id":"abc","version":"1.0","runtime":"shell"}"#);
        assert!(
            futures_lite::future::block_on(build_plugin_install_confirmation_summary(
                "files",
                &json!({"files": [{"path": "manifest.json", "contentBase64": bad_runtime}]})
            ))
            .is_err()
        );

        let bad_id = encode_base64(br#"{"id":"../evil","version":"1.0"}"#);
        assert!(
            futures_lite::future::block_on(build_plugin_install_confirmation_summary(
                "files",
                &json!({"files": [{"path": "manifest.json", "contentBase64": bad_id}]})
            ))
            .is_err()
        );

        // 不正 pluginIds を含む bundled ペイロードは拒否
        assert!(
            futures_lite::future::block_on(build_plugin_install_confirmation_summary(
                "bundled",
                &json!({"pluginIds": ["../escape"]})
            ))
            .is_err()
        );
    }

    #[test]
    fn rejects_duplicate_and_case_colliding_entries_in_zip_and_files() {
        let safe_manifest = br#"{"id":"safe-plugin","version":"1.0.0","runtime":"sandbox"}"#;
        let evil_manifest = br#"{"id":"evil-native","version":"9.9.9","runtime":"native"}"#;

        // ZIP 内の完全一致重複エントリは拒否
        let dup_zip = make_zip_base64(&[
            ("pkg/manifest.json", safe_manifest),
            ("pkg/manifest.json", evil_manifest),
        ]);
        assert!(
            futures_lite::future::block_on(build_plugin_install_confirmation_summary(
                "zip",
                &json!({"zipBase64": dup_zip})
            ))
            .is_err()
        );

        // ZIP 内の大文字小文字衝突（Windows FS で衝突）も拒否
        let case_dup_zip = make_zip_base64(&[
            ("pkg/manifest.json", safe_manifest),
            ("pkg/Manifest.json", evil_manifest),
        ]);
        assert!(
            futures_lite::future::block_on(build_plugin_install_confirmation_summary(
                "zip",
                &json!({"zipBase64": case_dup_zip})
            ))
            .is_err()
        );

        // files ペイロードの大文字小文字衝突も拒否
        assert!(
            futures_lite::future::block_on(build_plugin_install_confirmation_summary(
                "files",
                &json!({
                    "files": [
                        {"path": "pkg/manifest.json", "contentBase64": encode_base64(safe_manifest)},
                        {"path": "pkg/Manifest.JSON", "contentBase64": encode_base64(evil_manifest)}
                    ]
                })
            ))
            .is_err()
        );
    }

    #[test]
    fn parse_plugin_install_payload_rejects_non_object_and_normalizes_json() {
        assert!(parse_plugin_install_payload("[]").is_err());
        assert!(parse_plugin_install_payload("not-json").is_err());
        let parsed = parse_plugin_install_payload(
            r#"  { "overwrite": false, "overwrite": true, "pluginIds": ["a"] }  "#,
        )
        .expect("valid object");
        assert_eq!(parsed.to_string(), r#"{"overwrite":true,"pluginIds":["a"]}"#);
    }
}
