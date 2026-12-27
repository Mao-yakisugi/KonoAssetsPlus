use std::{
    fs::{self, OpenOptions},
    io::{Read, Write},
    os::windows::{
        ffi::OsStrExt,
        fs::{MetadataExt, OpenOptionsExt},
    },
    path::{Path, PathBuf},
};
use uuid::Uuid;

use super::{
    DEFAULT_BRIDGE_PORT, ports::validate_bridge_port, win_acl::restrict_file_to_current_user,
};

pub(super) use super::safe_path::validate_not_reparse_file;

const FILE_FLAG_DELETE_ON_CLOSE: u32 = 0x0400_0000;
pub(super) const BRIDGE_SUBDIR: &str = "KonoAsset-Ext";
pub(super) const BRIDGE_EXE: &str = "KonoAsset-Bridge.exe";

pub(super) fn random_tmp_suffix() -> String {
    Uuid::new_v4().simple().to_string()
}
const MOVEFILE_REPLACE_EXISTING: u32 = 0x0000_0001;
const MOVEFILE_WRITE_THROUGH: u32 = 0x0000_0008;
pub(super) const GENERIC_WRITE: u32 = 0x4000_0000;
pub(super) const WRITE_DAC: u32 = 0x0004_0000;
#[link(name = "kernel32")]
unsafe extern "system" {
    fn MoveFileExW(existing: *const u16, new: *const u16, flags: u32) -> i32;
}

pub(super) fn atomic_replace_file(src: &Path, dst: &Path) -> std::io::Result<()> {
    let src_w: Vec<u16> = src
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let dst_w: Vec<u16> = dst
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    // SAFETY: src_w と dst_w は NUL 終端された有効な UTF-16 パスバッファ。
    let ok = unsafe {
        MoveFileExW(
            src_w.as_ptr(),
            dst_w.as_ptr(),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
    };
    if ok != 0 {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error())
    }
}

pub(super) struct Bridge {
    pub(super) dir: PathBuf,
    pub(super) exe_path: PathBuf,
}

/// Tauri の `resource_dir()` 等が Windows で返す VerbatimDisk 形式 (`\\?\C:\...`) を
/// 通常のドライブパス (`C:\...`) へ正規化する。
/// UNC (`\\?\UNC\...`) やデバイスパス (`\\.\...`)、`..` を含むパスは変換しない。
pub(super) fn strip_verbatim_disk_prefix(path: PathBuf) -> PathBuf {
    use std::{
        ffi::OsString,
        os::windows::ffi::OsStringExt,
        path::{Component, Prefix},
    };
    let is_verbatim_disk = matches!(
        path.components().next(),
        Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::VerbatimDisk(_))
    );
    if !is_verbatim_disk || path.components().any(|c| matches!(c, Component::ParentDir)) {
        return path;
    }
    let wide: Vec<u16> = path.as_os_str().encode_wide().collect();
    const VERBATIM_PREFIX: [u16; 4] = [b'\\' as u16, b'\\' as u16, b'?' as u16, b'\\' as u16];
    if wide.len() >= 7
        && wide.starts_with(&VERBATIM_PREFIX)
        && u8::try_from(wide[4]).is_ok_and(|b| b.is_ascii_alphabetic())
        && wide[5] == b':' as u16
        && wide[6] == b'\\' as u16
    {
        PathBuf::from(OsString::from_wide(&wide[4..]))
    } else {
        path
    }
}

pub(super) fn find_bridge(roots: impl IntoIterator<Item = PathBuf>) -> Option<Bridge> {
    roots.into_iter().find_map(|root| {
        let root = strip_verbatim_disk_prefix(root);
        // 起点だけを正規化し、そこから先の実体が指定した相対位置にあることを確認する（ジャンクション拒否）。
        let dir = root.join(BRIDGE_SUBDIR);
        let expected = root.canonicalize().ok()?.join(BRIDGE_SUBDIR);
        if dir.canonicalize().ok()? != expected {
            return None;
        }
        let exe_path = dir.join(BRIDGE_EXE);
        let valid_exe = exe_path.is_file()
            && exe_path
                .canonicalize()
                .is_ok_and(|path| path == expected.join(BRIDGE_EXE));
        valid_exe.then_some(Bridge { dir, exe_path })
    })
}

/// M-01: リリースビルドではユーザー書き込み可能な `local_data` を探索対象から除外し、
/// インストール先 (`resources` および `exe.parent()`) のみに限定する。
pub(super) fn build_roots_with_fallback(
    resources: Option<PathBuf>,
    local_data: Option<PathBuf>,
    allow_local_data_fallback: bool,
) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    #[cfg(debug_assertions)]
    if allow_local_data_fallback {
        roots.push(strip_verbatim_disk_prefix(
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.."),
        ));
    }
    if let Some(r) = resources {
        roots.push(strip_verbatim_disk_prefix(r));
    }
    if let Ok(exe) = std::env::current_exe()
        && let Some(dir) = exe.parent()
    {
        roots.push(strip_verbatim_disk_prefix(dir.to_path_buf()));
    }
    if allow_local_data_fallback && let Some(l) = local_data {
        roots.push(strip_verbatim_disk_prefix(l));
    }
    roots
}

pub(super) fn build_roots(resources: Option<PathBuf>, local_data: Option<PathBuf>) -> Vec<PathBuf> {
    build_roots_with_fallback(resources, local_data, cfg!(debug_assertions))
}

fn validate_config_path(path: &Path) -> Result<(), String> {
    let parent = path.parent().ok_or("Missing config directory")?;
    super::safe_path::validate_local_safe_dir(parent)?;
    validate_not_reparse_file(path)
}

pub(super) fn read_config(path: &Path) -> Result<String, String> {
    const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
    validate_config_path(path)?;
    let mut file = OpenOptions::new()
        .read(true)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
        .map_err(|e| e.to_string())?;
    let meta = file.metadata().map_err(|e| e.to_string())?;
    if !meta.is_file() || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err("Unsafe config file".into());
    }
    let mut raw = String::new();
    file.read_to_string(&mut raw).map_err(|e| e.to_string())?;
    validate_config_path(path)?;
    Ok(raw)
}

pub(super) fn config_path(dir: &Path, local_data: Option<PathBuf>) -> Option<PathBuf> {
    let portable = dir.join("plugin_data/config.json");
    validate_config_path(&portable).ok()?;
    if portable.is_file() || local_data.is_none() {
        return Some(portable);
    }
    let fallback = local_data?.join("bridge_data/config.json");
    validate_config_path(&fallback).ok()?;
    if fallback.is_file() {
        return Some(fallback);
    }
    // 初回のみ書き込み可否を調べる。既存のファイルは開かない。
    let data = dir.join("plugin_data");
    if fs::create_dir_all(&data).is_ok()
        && validate_config_path(&portable).is_ok()
        && OpenOptions::new()
            .create_new(true)
            .write(true)
            .custom_flags(FILE_FLAG_DELETE_ON_CLOSE)
            .open(data.join(format!(".write_probe_{}", random_tmp_suffix())))
            .is_ok()
    {
        Some(portable)
    } else {
        Some(fallback)
    }
}

pub(super) fn resolve_config_path(
    found: Option<&Bridge>,
    local_data: Option<PathBuf>,
) -> Option<PathBuf> {
    if let Some(bridge) = found {
        return config_path(&bridge.dir, local_data);
    }
    let fallback = local_data?.join("bridge_data/config.json");
    validate_config_path(&fallback).ok()?;
    Some(fallback)
}

pub fn configured_port(path: &Path) -> u16 {
    let Ok(raw) = read_config(path) else {
        return DEFAULT_BRIDGE_PORT;
    };
    let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return DEFAULT_BRIDGE_PORT;
    };
    let Some(port_u64) = val.get("port").and_then(serde_json::Value::as_u64) else {
        return DEFAULT_BRIDGE_PORT;
    };
    let Ok(port) = u16::try_from(port_u64) else {
        return DEFAULT_BRIDGE_PORT;
    };
    if validate_bridge_port(port).is_ok() {
        port
    } else {
        DEFAULT_BRIDGE_PORT
    }
}

pub(super) fn read_configured_token_in_roots(
    roots: impl IntoIterator<Item = PathBuf>,
    local_data: Option<PathBuf>,
) -> Option<String> {
    read_configured_field_in_roots(roots, local_data, "api_token")
}

pub fn read_configured_token(
    resources: Option<PathBuf>,
    local_data: Option<PathBuf>,
) -> Option<String> {
    read_configured_token_in_roots(build_roots(resources, local_data.clone()), local_data)
}

pub(super) fn read_configured_field_in_roots(
    roots: impl IntoIterator<Item = PathBuf>,
    local_data: Option<PathBuf>,
    field: &str,
) -> Option<String> {
    let found = find_bridge(roots);
    let cfg_path = resolve_config_path(found.as_ref(), local_data)?;
    let raw = read_config(&cfg_path).ok()?;
    let val = serde_json::from_str::<serde_json::Value>(&raw).ok()?;
    val.get(field)
        .and_then(serde_json::Value::as_str)
        .filter(|s| {
            !s.is_empty()
                && !s
                    .chars()
                    .any(|c| c.is_control() || matches!(c, '\r' | '\n' | '\0'))
        })
        .map(str::to_owned)
}

pub fn read_configured_mcp_token(
    resources: Option<PathBuf>,
    local_data: Option<PathBuf>,
) -> Option<String> {
    read_configured_field_in_roots(
        build_roots(resources, local_data.clone()),
        local_data,
        "mcp_token",
    )
}

pub fn write_configured_port(path: &Path, port: u16) -> Result<(), String> {
    validate_bridge_port(port).map_err(|state| format!("PORT_INVALID:{port}:{state:?}"))?;
    let raw = read_config(path)
        .map_err(|e| format!("CONFIG_READ_FAILED: Cannot read existing config.json: {e}"))?;
    let mut doc: serde_json::Value = serde_json::from_str(&raw)
        .map_err(|e| format!("CONFIG_PARSE_FAILED: Existing config.json is invalid JSON: {e}"))?;
    let map = doc
        .as_object_mut()
        .ok_or_else(|| "CONFIG_INVALID_ROOT: config.json root must be an object".to_string())?;
    for required in ["konoasset_data_dir", "plugin_data_dir"] {
        let valid = map
            .get(required)
            .and_then(serde_json::Value::as_str)
            .is_some_and(|s| !s.trim().is_empty());
        if !valid {
            return Err(format!(
                "CONFIG_MISSING_REQUIRED_KEY: Refusing to write incomplete config.json without '{required}'"
            ));
        }
    }
    map.insert("port".to_string(), serde_json::json!(port));
    let bytes = serde_json::to_vec_pretty(&doc)
        .map_err(|e| format!("CONFIG_SERIALIZE_FAILED: Failed to serialize config.json: {e}"))?;
    validate_config_path(path)?;
    let tmp = path.with_extension(format!("json.tmp.{}", random_tmp_suffix()));
    let mut f = OpenOptions::new()
        .access_mode(GENERIC_WRITE | WRITE_DAC)
        .create_new(true)
        .open(&tmp)
        .map_err(|e| format!("CONFIG_TEMP_CREATE_FAILED: {e}"))?;
    if let Err(err) = restrict_file_to_current_user(&f) {
        drop(f);
        let _ = fs::remove_file(&tmp);
        return Err(format!("CONFIG_TEMP_ACL_FAILED: {err}"));
    }
    if let Err(err) = f.write_all(&bytes).and_then(|()| f.sync_all()) {
        drop(f);
        let _ = fs::remove_file(&tmp);
        return Err(format!("CONFIG_TEMP_WRITE_FAILED: {err}"));
    }
    drop(f);
    validate_config_path(&tmp)?;
    validate_config_path(path)?;
    if let Err(err) = atomic_replace_file(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("CONFIG_ATOMIC_REPLACE_FAILED: {err}"));
    }
    validate_config_path(path)
}

/// 原子的書き込みヘルパー（bridge_port.json 同期用）。
/// M-03: `create_dir_all` の前後および `atomic_replace_file` 直前に親ディレクトリ安全性を検証する。
pub(super) fn write_port_file_atomic(dir: &Path, port: u16) -> std::io::Result<()> {
    super::safe_path::validate_local_safe_dir(dir)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidInput, e))?;
    fs::create_dir_all(dir)?;
    super::safe_path::validate_local_safe_dir(dir)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidInput, e))?;
    let target = dir.join("bridge_port.json");
    validate_not_reparse_file(&target)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidInput, e))?;
    let tmp = dir.join(format!("bridge_port.json.tmp.{}", random_tmp_suffix()));
    let payload = format!(r#"{{"port":{port}}}"#) + "\n";
    {
        let mut f = OpenOptions::new().write(true).create_new(true).open(&tmp)?;
        f.write_all(payload.as_bytes())?;
        f.sync_all()?;
    }
    if let Err(err) = super::safe_path::validate_local_safe_dir(dir)
        .and_then(|()| validate_not_reparse_file(&target))
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidInput, e))
        .and_then(|()| atomic_replace_file(&tmp, &target))
    {
        let _ = fs::remove_file(&tmp);
        return Err(err);
    }
    Ok(())
}

/// 既存の `bridge_port.json` が既に同じポート番号を指しているか判定する（改行差異を無視）。
/// Git 追跡済みの `KonoAsset-Ext/extension/bridge_port.json`（既定 18321）を開発起動のたびに
/// 上書きして作業ツリーを汚さないために使用する。
pub(super) fn port_file_matches(path: &Path, port: u16) -> bool {
    let Ok(text) = fs::read_to_string(path) else {
        return false;
    };
    let Ok(val) = serde_json::from_str::<serde_json::Value>(&text) else {
        return false;
    };
    val.get("port").and_then(serde_json::Value::as_u64) == Some(u64::from(port))
}

/// ブラウザ拡張フォルダ (`extension/bridge_port.json`) および Tauri `app_paths::local_data_dir` 由来の
/// ユーザー書き込み可能領域へポート番号を同期する。
/// Program Files 等の読み取り専用インストール先への書き込み失敗時はエラー種別を明示ログ出力し、
/// ユーザー領域への同期＋拡張側のフォールバック探索へ委ねる。
pub(super) fn write_extension_port_file(
    bridge_dir: &Path,
    local_data: Option<&Path>,
    port: u16,
) -> Option<String> {
    let mut warning = None;
    let ext_dir = bridge_dir.join("extension");
    let ext_port_file = ext_dir.join("bridge_port.json");
    if ext_dir.is_dir() && !port_file_matches(&ext_port_file, port) {
        match write_port_file_atomic(&ext_dir, port) {
            Ok(()) => {}
            Err(err) if err.kind() == std::io::ErrorKind::PermissionDenied => {
                log::info!(
                    "Extension directory {} is read-only; skipping install-dir bridge_port.json sync (browser extension will use port discovery/storage): {err}",
                    ext_dir.display()
                );
                warning = Some(format!(
                    "BRIDGE_PORT_SYNC_SKIPPED: Extension directory {} is read-only; update the bridge port manually in the browser extension settings.",
                    ext_dir.display()
                ));
            }
            Err(err) => {
                log::warn!(
                    "Failed to sync extension bridge_port.json at {}: {err}",
                    ext_dir.display()
                );
                warning = Some(format!(
                    "BRIDGE_PORT_SYNC_FAILED: Failed to update extension bridge_port.json at {} ({err}). Update the bridge port manually if needed.",
                    ext_dir.display()
                ));
            }
        }
    }
    if let Some(user_sync_dir) = local_data
        && let Err(err) = write_port_file_atomic(user_sync_dir, port)
    {
        log::warn!(
            "Failed to sync user-writable bridge_port.json at {}: {err}",
            user_sync_dir.display()
        );
    }
    warning
}
