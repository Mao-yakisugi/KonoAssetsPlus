use super::{SAFE, array, object, s};
use crate::{Context, config, protection::check_path};
use anyhow::{Context as _, Result, ensure};
use serde_json::{Value, json};
use std::{
    collections::HashSet,
    fs,
    io::{ErrorKind, Write},
    path::PathBuf,
};

pub(super) fn confidential(name: &str) -> bool {
    let key = name.to_ascii_lowercase();
    [
        "token",
        "secret",
        "password",
        "path",
        "privatekey",
        "api_key",
        "apikey",
        "authorization",
    ]
    .iter()
    .any(|word| key.contains(word))
}

pub(super) fn redact(value: &mut Value, cfg: &Value) {
    match value {
        Value::Object(m) => {
            m.retain(|name, _| !confidential(name));
            for item in m.values_mut() {
                redact(item, cfg);
            }
        }
        Value::Array(a) => {
            for item in a {
                redact(item, cfg);
            }
        }
        Value::String(text) => {
            for key in ["api_token", "mcp_token", "mcp_local_full_token"] {
                let secret = s(&cfg[key]);
                if !secret.is_empty()
                    && (text == secret || (secret.len() >= 12 && text.contains(secret)))
                {
                    *text = text.replace(secret, "[redacted]");
                }
            }
        }
        _ => {}
    }
}

pub(super) fn config_patch(ctx: &Context, patch: &Value) -> (Value, Vec<&'static str>) {
    let mut cfg = ctx.config.clone();
    let mut keys = vec![];
    for &key in SAFE {
        let Some(val) = patch.get(key) else { continue };
        let value = match key {
            "sensitive_keywords" if val.is_array() => {
                let mut seen = HashSet::new();
                let words: Vec<_> = array(val)
                    .iter()
                    .map(|v| s(v).trim().to_lowercase())
                    .filter(|v| !v.is_empty() && seen.insert(v.clone()))
                    .collect();
                if words.is_empty() {
                    config::defaults()[key].take()
                } else {
                    words.into()
                }
            }
            "watch_extensions" | "allowed_origins" if val.is_array() => Value::Array(
                array(val)
                    .iter()
                    .filter_map(|v| v.as_str())
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .map(Value::from)
                    .collect(),
            ),
            "ui_theme" | "ui_lang" | "unity_toggle_hotkey" if !s(val).trim().is_empty() => {
                s(val).trim().into()
            }
            "r18_import_enabled" if val == true && cfg[key] != true => continue,
            _ if cfg[key].is_boolean() && val.is_boolean() => val.clone(),
            _ => continue,
        };
        cfg[key] = value;
        keys.push(key);
    }
    (cfg, keys)
}

pub(super) fn state_path(ctx: &Context) -> Result<PathBuf> {
    let base = config::plugin(&ctx.config);
    let path = base.join("plugins/plugins_state.json");
    check_path(&base, &path)?;
    Ok(path)
}

fn load(ctx: &Context, export: bool) -> Result<Value> {
    let mut data = json!({});
    let path = state_path(ctx)?;
    if !path.try_exists()? {
        return Ok(data);
    }
    let source: Value = serde_json::from_slice(&fs::read(path)?)?;
    if let Some(entries) = source.as_object() {
        for (id, v) in entries.iter().filter(|(_, v)| v.is_object()) {
            let mut item = json!({"enabled":v["enabled"]==true,"storage":object(&v["storage"])});
            if !export && v["trust"].is_object() {
                item["trust"] = v["trust"].clone();
            }
            data[id] = item;
        }
    }
    Ok(data)
}

pub(super) fn export_plugins(ctx: &Context) -> Result<Value> {
    load(ctx, true)
}

pub(super) fn plugin_patch(
    ctx: &Context,
    incoming: &Value,
    replace: bool,
) -> Result<(Value, usize)> {
    let mut data = if replace {
        json!({})
    } else {
        load(ctx, false)?
    };
    let mut count = 0;
    for (key, item) in incoming.as_object().into_iter().flatten() {
        let id = key.trim();
        if id.is_empty() || !item.is_object() {
            continue;
        }
        let mut storage = object(&item["storage"]);
        redact(&mut storage, &ctx.config);
        if serde_json::to_vec(&storage)?.len() > 256 * 1024 {
            continue;
        }
        let mut entry = if data[id].is_object() {
            data[id].take()
        } else {
            json!({"enabled":item["enabled"]==true,"storage":{}})
        };
        for (k, v) in storage.as_object().into_iter().flatten() {
            entry["storage"][k] = v.clone();
        }
        // 移行元の承認情報は取り込まない。
        data[id] = entry;
        count += 1;
    }
    Ok((data, count))
}

/// SQLite の確定が失敗したときに、自分が置き換えたファイルだけを元に戻す。
pub(super) struct FileChange {
    path: PathBuf,
    old: Option<Vec<u8>>,
    written: Vec<u8>,
}
impl FileChange {
    pub(super) fn apply(path: PathBuf, value: &Value) -> Result<Self> {
        let old = match fs::read(&path) {
            Ok(bytes) => Some(bytes),
            Err(e) if e.kind() == ErrorKind::NotFound => None,
            Err(e) => return Err(e.into()),
        };
        let written = serde_json::to_vec_pretty(value)?;
        config::save(&path, value)?;
        Ok(Self { path, old, written })
    }
    pub(super) fn undo(self) -> Result<()> {
        ensure!(
            fs::read(&self.path)? == self.written,
            "外部で変更されたため設定の復元を保留しました"
        );
        if let Some(bytes) = self.old {
            let dir = self.path.parent().context("保存先が不正です")?;
            let mut f = tempfile::NamedTempFile::new_in(dir)?;
            f.write_all(&bytes)?;
            f.as_file().sync_all()?;
            f.persist(self.path)?;
        } else {
            fs::remove_file(&self.path)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rollback_retains_external_changes() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let path = tmp.path().join("settings.json");
        let new = FileChange::apply(path.clone(), &json!({"language": "ja"}))?;
        new.undo()?;
        assert!(!path.exists());
        fs::write(&path, b"{}")?;
        let change = FileChange::apply(path.clone(), &json!({"language": "en"}))?;
        change.undo()?;
        assert_eq!(fs::read(&path)?, b"{}");
        let change = FileChange::apply(path.clone(), &json!({"language":"ko"}))?;
        fs::write(&path, b"external")?;
        assert!(change.undo().is_err());
        assert_eq!(fs::read(path)?, b"external");
        Ok(())
    }
    #[test]
    fn excludes_nested_credentials() {
        let mut data = json!({"a":[{"apiToken":"hidden","keep":1}],"b":"hidden"});
        redact(&mut data, &json!({"api_token":"hidden"}));
        assert_eq!(data, json!({"a":[{"keep":1}],"b":"[redacted]"}));
    }
}
