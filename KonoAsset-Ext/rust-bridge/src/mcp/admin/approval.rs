use super::super::{VERSION, Value, json};
use anyhow::{Context as _, Result, ensure};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use sha2::{Digest, Sha256};
use std::{fs, path::Path};
use subtle::ConstantTimeEq;

pub(super) const REDACTED_TOKEN_PLACEHOLDER: &str = "<REVEAL_OR_ROTATE_TOKEN>";
pub(super) const LOCAL_FULL_APPROVAL_FILE: &str = ".local_full_approval.json";
const LOCAL_FULL_APPROVAL_MAX_LIFETIME_SECS: i64 = 65;
const LOCAL_FULL_APPROVAL_MAX_FUTURE_SKEW_SECS: i64 = 5;

pub(super) static PARENT_APPROVAL_SECRET: std::sync::Mutex<Option<String>> =
    std::sync::Mutex::new(None);

pub(crate) fn set_parent_approval_secret(secret: String) -> bool {
    let trimmed = secret.trim();
    if trimmed.is_empty() || trimmed.contains(['\r', '\n']) {
        return false;
    }
    let mut slot = PARENT_APPROVAL_SECRET
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if slot.is_some() {
        return false;
    }
    *slot = Some(trimmed.to_owned());
    true
}

fn get_parent_approval_secret() -> String {
    PARENT_APPROVAL_SECRET
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
        .unwrap_or_default()
}

pub(super) fn hmac_sha256(key: &[u8], msg: &[u8]) -> [u8; 32] {
    const BLOCK_SIZE: usize = 64;
    let mut key_block = [0u8; BLOCK_SIZE];
    if key.len() > BLOCK_SIZE {
        let digest = Sha256::digest(key);
        key_block[..32].copy_from_slice(&digest);
    } else {
        key_block[..key.len()].copy_from_slice(key);
    }
    let mut o_key_pad = [0x5cu8; BLOCK_SIZE];
    let mut i_key_pad = [0x36u8; BLOCK_SIZE];
    for i in 0..BLOCK_SIZE {
        o_key_pad[i] ^= key_block[i];
        i_key_pad[i] ^= key_block[i];
    }
    let mut inner = Sha256::new();
    inner.update(i_key_pad);
    inner.update(msg);
    let inner_hash = inner.finalize();

    let mut outer = Sha256::new();
    outer.update(o_key_pad);
    outer.update(inner_hash);
    let out = outer.finalize();
    let mut result = [0u8; 32];
    result.copy_from_slice(&out);
    result
}

fn decode_hex_32(hex: &str) -> Option<[u8; 32]> {
    if hex.len() != 64 {
        return None;
    }
    let mut out = [0u8; 32];
    let bytes = hex.as_bytes();
    for i in 0..32 {
        let hi = (bytes[i * 2] as char).to_digit(16)?;
        let lo = (bytes[i * 2 + 1] as char).to_digit(16)?;
        out[i] = ((hi << 4) | lo) as u8;
    }
    Some(out)
}

pub(super) fn approval_canonical_message(token: &str, issued_at: i64, expires_at: i64) -> String {
    format!("v1:{token}:{issued_at}:{expires_at}")
}

pub(super) fn generate(local: bool) -> Result<Value> {
    let mut bytes = [0u8; 24];
    getrandom::fill(&mut bytes).map_err(|_| anyhow::anyhow!("トークンの生成に失敗しました"))?;
    let token = URL_SAFE_NO_PAD.encode(bytes);
    Ok(if local {
        json!(format!("kap_local_{token}"))
    } else {
        json!(token)
    })
}

pub(super) fn openapi(base: &str) -> Value {
    let mut spec: Value =
        serde_json::from_str(include_str!("../openapi.json")).unwrap_or_else(|_| json!({}));
    spec["info"]["version"] = json!(VERSION);
    spec["servers"][0]["url"] = json!(base);
    spec
}

pub(super) fn mask_token(token: &str, prefix_len: usize) -> String {
    if token.is_empty() {
        return String::new();
    }
    let chars: Vec<char> = token.chars().collect();
    if chars.len() <= prefix_len + 4 {
        return "••••••••".to_owned();
    }
    let head: String = chars.iter().take(prefix_len).collect();
    let tail: String = chars.iter().skip(chars.len() - 4).collect();
    format!("{head}••••••••{tail}")
}

pub(super) fn verify_and_consume_local_full_approval(
    plugin_dir: &Path,
    supplied: &str,
) -> Result<()> {
    let secret = get_parent_approval_secret();
    verify_and_consume_local_full_approval_with_secret_and_remover(
        plugin_dir,
        supplied,
        &secret,
        |p| fs::remove_file(p),
    )
}

pub(super) fn verify_and_consume_local_full_approval_with_secret_and_remover<F>(
    plugin_dir: &Path,
    supplied: &str,
    secret: &str,
    remove_fn: F,
) -> Result<()>
where
    F: FnOnce(&Path) -> std::io::Result<()>,
{
    verify_and_consume_local_full_approval_at_now(
        plugin_dir,
        supplied,
        secret,
        chrono::Utc::now().timestamp(),
        remove_fn,
    )
}

pub(super) fn verify_and_consume_local_full_approval_at_now<F>(
    plugin_dir: &Path,
    supplied: &str,
    secret: &str,
    now: i64,
    remove_fn: F,
) -> Result<()>
where
    F: FnOnce(&Path) -> std::io::Result<()>,
{
    let supplied = supplied.trim();
    ensure!(
        !supplied.is_empty(),
        "Tauri 本体のネイティブ確認ダイアログによる承認が必要です (approvalToken required)"
    );
    let secret = secret.trim();
    ensure!(
        !secret.is_empty(),
        "Tauri 親プロセスからの起動時シークレットが設定されていないため承認できません"
    );
    let path = plugin_dir.join(LOCAL_FULL_APPROVAL_FILE);
    let consumed = plugin_dir.join(format!(
        "{LOCAL_FULL_APPROVAL_FILE}.consumed.{}",
        uuid::Uuid::new_v4().simple()
    ));
    // 読み取り前に一意な消費済み名へ原子的に rename し、失敗時は fail-closed で拒否する。
    fs::rename(&path, &consumed).context(
        "Tauri 本体のネイティブ承認チケットが見つからないか、既に消費済みです。KonoAsset+Plus 本体画面から操作してください",
    )?;
    let read_res = fs::read(&consumed);
    // 消費済みファイルの削除に失敗した場合も fail-closed で承認を拒否する。
    remove_fn(&consumed)
        .context("ネイティブ承認チケットの安全な破棄に失敗したため承認を拒否しました")?;
    let raw = read_res.context("ネイティブ承認チケットの読み取りに失敗しました")?;
    let ticket: Value = serde_json::from_slice(&raw).context("承認チケットの形式が不正です")?;
    let expected = ticket["token"].as_str().unwrap_or_default().trim();
    let issued_at = ticket["issuedAt"]
        .as_i64()
        .context("承認チケットの issuedAt が不正です")?;
    let expires_at = ticket["expiresAt"]
        .as_i64()
        .context("承認チケットの expiresAt が不正です")?;
    let mac_hex = ticket["mac"].as_str().unwrap_or_default().trim();
    let provided_mac =
        decode_hex_32(mac_hex).context("ネイティブ承認チケットの署名が欠落または不正です")?;
    let expected_mac = hmac_sha256(
        secret.as_bytes(),
        approval_canonical_message(expected, issued_at, expires_at).as_bytes(),
    );
    ensure!(
        bool::from(provided_mac.ct_eq(&expected_mac)),
        "ネイティブ承認チケットの署名検証に失敗しました"
    );
    ensure!(
        issued_at <= expires_at,
        "ネイティブ承認チケットの時刻範囲が不正です"
    );
    ensure!(
        expires_at.saturating_sub(issued_at) <= LOCAL_FULL_APPROVAL_MAX_LIFETIME_SECS,
        "ネイティブ承認チケットの有効期間が上限を超えています"
    );
    ensure!(
        issued_at <= now.saturating_add(LOCAL_FULL_APPROVAL_MAX_FUTURE_SKEW_SECS),
        "ネイティブ承認チケットの発行時刻が不正（未来時刻）です"
    );
    ensure!(
        expires_at >= now,
        "ネイティブ承認チケットの有効期限が切れました。再度お試しください"
    );
    let matches = !expected.is_empty()
        && bool::from(
            Sha256::digest(supplied.as_bytes()).ct_eq(&Sha256::digest(expected.as_bytes())),
        );
    ensure!(matches, "ネイティブ承認チケットが一致しません");
    Ok(())
}
