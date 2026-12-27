use super::{
    dialogs::confirm_native_action,
    files::{
        GENERIC_WRITE, NEXT_TMP_ID, WRITE_DAC, atomic_replace_file, build_roots, find_bridge,
        resolve_config_path, validate_not_reparse_file,
    },
    safe_path::validate_local_safe_dir,
    win_acl::restrict_file_to_current_user,
};
use hmac::{Hmac, KeyInit, Mac};
use sha2::Sha256;
use std::{
    fs::{self, OpenOptions},
    io::Write,
    os::windows::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    sync::{Mutex, atomic::Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

pub(super) const LOCAL_FULL_APPROVAL_FILE: &str = ".local_full_approval.json";
const LOCAL_FULL_APPROVAL_TTL_SECS: u64 = 60;
const APPROVAL_SECRET_HANDSHAKE_PREFIX: &str = "KAP_APPROVAL_SECRET=";
pub(super) static APPROVAL_SECRET: Mutex<Option<String>> = Mutex::new(None);
pub(super) fn clear_approval_secret() {
    let mut secret_slot = APPROVAL_SECRET.lock().unwrap_or_else(|e| e.into_inner());
    *secret_slot = None;
}

pub(super) fn require_approval_secret() -> Result<String, String> {
    APPROVAL_SECRET
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            "Local bridge is not managed by this KonoAsset+Plus instance; restart the bridge to approve local_full".to_string()
        })
}

pub(super) fn resolve_plugin_data_dir_from_config(cfg_path: &Path) -> Option<PathBuf> {
    if let Ok(text) = super::files::read_config(cfg_path)
        && let Ok(val) = serde_json::from_str::<serde_json::Value>(&text)
        && let Some(dir) = val
            .get("plugin_data_dir")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
    {
        let candidate = PathBuf::from(dir);
        match validate_local_safe_dir(&candidate) {
            Ok(()) => return Some(candidate),
            Err(err) => {
                log::warn!(
                    "Rejected unsafe plugin_data_dir from {}: {err}",
                    cfg_path.display()
                );
            }
        }
    }
    let fallback = cfg_path.parent().map(Path::to_path_buf)?;
    match validate_local_safe_dir(&fallback) {
        Ok(()) => Some(fallback),
        Err(err) => {
            log::warn!(
                "Rejected unsafe fallback plugin_data_dir {}: {err}",
                fallback.display()
            );
            None
        }
    }
}

fn resolve_plugin_data_dir(
    resources: Option<PathBuf>,
    local_data: Option<PathBuf>,
) -> Option<PathBuf> {
    let found = find_bridge(build_roots(resources, local_data.clone()));
    let cfg_path = resolve_config_path(found.as_ref(), local_data)?;
    resolve_plugin_data_dir_from_config(&cfg_path)
}

pub(super) fn hmac_sha256_hex(key: &[u8], msg: &[u8]) -> String {
    type HmacSha256 = Hmac<Sha256>;
    let mut mac = HmacSha256::new_from_slice(key).expect("HMAC-SHA256 accepts keys of any length");
    mac.update(msg);
    let digest = mac.finalize().into_bytes();
    let mut hex = String::with_capacity(64);
    for b in digest {
        hex.push_str(&format!("{b:02x}"));
    }
    hex
}

pub(super) fn generate_approval_secret() -> String {
    format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    )
}

pub(super) fn write_parent_stdin_handshake<W: Write>(
    writer: &mut W,
    secret: &str,
) -> std::io::Result<()> {
    let trimmed = secret.trim();
    if trimmed.is_empty() || trimmed.contains(['\r', '\n']) {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "approval secret must be non-empty single line",
        ));
    }
    writeln!(writer, "{APPROVAL_SECRET_HANDSHAKE_PREFIX}{trimmed}")?;
    writer.flush()
}

pub(super) fn write_local_full_approval_ticket_with_secret(
    plugin_data_dir: &Path,
    secret: &str,
) -> Result<String, String> {
    let secret = secret.trim();
    if secret.is_empty() {
        return Err("Bridge approval secret is not initialized; restart local bridge".to_string());
    }
    validate_local_safe_dir(plugin_data_dir).map_err(|e| format!("Unsafe plugin_data_dir: {e}"))?;
    fs::create_dir_all(plugin_data_dir)
        .map_err(|e| format!("Failed to prepare plugin_data_dir: {e}"))?;
    validate_local_safe_dir(plugin_data_dir)
        .map_err(|e| format!("Unsafe plugin_data_dir after create: {e}"))?;
    let token = format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    );
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let expires_at = now.saturating_add(LOCAL_FULL_APPROVAL_TTL_SECS);
    let canonical = format!("v1:{token}:{now}:{expires_at}");
    let mac = hmac_sha256_hex(secret.as_bytes(), canonical.as_bytes());
    let payload = serde_json::json!({
        "token": token,
        "issuedAt": now,
        "expiresAt": expires_at,
        "mac": mac,
    });
    let serialized = serde_json::to_string(&payload)
        .map_err(|e| format!("Failed to serialize approval ticket: {e}"))?;
    let target = plugin_data_dir.join(LOCAL_FULL_APPROVAL_FILE);
    validate_not_reparse_file(&target).map_err(|e| format!("Unsafe approval ticket path: {e}"))?;
    let tmp_id = NEXT_TMP_ID.fetch_add(1, Ordering::Relaxed);
    let tmp = plugin_data_dir.join(format!(
        "{LOCAL_FULL_APPROVAL_FILE}.{}.{tmp_id}.tmp",
        std::process::id()
    ));
    let mut file = OpenOptions::new()
        .access_mode(GENERIC_WRITE | WRITE_DAC)
        .create_new(true)
        .open(&tmp)
        .map_err(|e| format!("Failed to create approval ticket: {e}"))?;
    if let Err(err) = restrict_file_to_current_user(&file)
        .and_then(|_| file.write_all(serialized.as_bytes()))
        .and_then(|_| file.sync_all())
    {
        drop(file);
        let _ = fs::remove_file(&tmp);
        return Err(format!("Failed to write approval ticket: {err}"));
    }
    drop(file);
    if let Err(err) = atomic_replace_file(&tmp, &target) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("Failed to commit approval ticket: {err}"));
    }
    Ok(token)
}

/// Tauri ネイティブ確認ダイアログを表示し、承認時のみ `local_full` 有効化用のワンタイム承認トークンを発行する。
pub fn approve_local_full_token(
    resources: Option<PathBuf>,
    local_data: Option<PathBuf>,
) -> Result<Option<String>, String> {
    let secret = require_approval_secret()?;
    let plugin_dir = resolve_plugin_data_dir(resources, local_data)
        .ok_or_else(|| "Bridge plugin_data_dir could not be resolved".to_string())?;
    let title = "KonoAsset-Plus — local_full MCP トークン有効化の確認";
    let body = concat!(
        "local_full（書き込み可能）MCP トークンを有効化しますか？\n\n",
        "有効化すると、このトークンを持つ外部 AI / MCP クライアントが、アセットのタグ編集・コーデ登録・インポートなどの書き込み操作を実行できるようになります。\n",
        "信頼できるローカル AI クライアントでのみ使用してください。"
    );
    if !confirm_native_action(title, body) {
        return Ok(None);
    }
    write_local_full_approval_ticket_with_secret(&plugin_dir, &secret).map(Some)
}
