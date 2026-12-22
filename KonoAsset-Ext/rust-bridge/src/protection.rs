//! 同じ保存先を再度開いた場合にも、ライブラリ単位で処理を直列化する。
use anyhow::{Result, ensure};
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    sync::{Arc, LazyLock, Mutex, Weak},
};
use uuid::Uuid;

type LibraryLocks = HashMap<PathBuf, Weak<Mutex<()>>>;
static LOCKS: LazyLock<Mutex<LibraryLocks>> = LazyLock::new(Mutex::default);

pub fn library_lock(path: &Path) -> Result<Arc<Mutex<()>>> {
    let key = crate::resolve(path)?;
    let mut locks = LOCKS.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(lock) = locks.get(&key).and_then(Weak::upgrade) {
        return Ok(lock);
    }
    locks.retain(|_, lock| lock.strong_count() > 0);
    let lock = Arc::new(Mutex::new(()));
    locks.insert(key, Arc::downgrade(&lock));
    Ok(lock)
}

pub fn validate_header(raw: &Value, filename: &str) -> Result<()> {
    ensure!(
        raw["version"].as_u64() == Some(3) && raw["data"].is_array(),
        "未対応のメタデータ形式です {filename}"
    );
    Ok(())
}

fn strings(items: &Value) -> bool {
    items
        .as_array()
        .is_some_and(|items| items.iter().all(Value::is_string))
}

fn uuid(value: &Value) -> Option<Uuid> {
    Uuid::parse_str(value.as_str()?).ok()
}

// 書き込みや復元前の厳密な検証用。閲覧時は旧レコードの項目不足を許容する。
pub fn validate(raw: &Value, filename: &str) -> Result<()> {
    validate_header(raw, filename)?;
    let mut seen = HashSet::new();
    for item in raw["data"].as_array().unwrap() {
        let desc = &item["description"];
        ensure!(
            uuid(&item["id"]).is_some_and(|id| seen.insert(id))
                && desc["name"].is_string()
                && desc["creator"].is_string()
                && strings(&desc["tags"])
                && desc["dependencies"]
                    .as_array()
                    .is_some_and(|deps| deps.iter().all(|id| uuid(id).is_some()))
                && desc["createdAt"].is_i64()
                && ["memo", "imageFilename"]
                    .iter()
                    .all(|&key| desc[key].is_null() || desc[key].is_string())
                && (desc["boothItemId"].is_null() || desc["boothItemId"].is_u64())
                && (desc["publishedAt"].is_null() || desc["publishedAt"].is_i64())
                && (filename == "avatars.json" || item["category"].is_string())
                && (filename != "avatarWearables.json" || strings(&item["supportedAvatars"])),
            "v3 レコードが不正です {filename}"
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn concurrent_handles_share_one_lock() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let a = library_lock(tmp.path())?;
        let b = library_lock(&tmp.path().join("."))?;
        let _guard = a.lock().unwrap();
        assert!(b.try_lock().is_err());
        Ok(())
    }

    #[test]
    fn strict_record_checks() -> Result<()> {
        let item = json!({
            "id":"12345678-90ab-cdef-1234-567890abcdef",
            "description":{"name":"A","creator":"B","tags":[],"dependencies":[],
                "createdAt": i64::MIN, "boothItemId": u64::MAX}
        });
        let mut raw = json!({"version":3,"data":[item]});
        validate(&raw, "avatars.json")?;
        assert!(validate(&raw, "avatarWearables.json").is_err());
        raw["data"][0]["category"] = json!("服");
        raw["data"][0]["supportedAvatars"] = json!(["A"]);
        validate(&raw, "avatarWearables.json")?;
        raw["data"][0]["description"]["createdAt"] = json!(true);
        assert!(validate(&raw, "avatars.json").is_err());
        let duplicates = json!({"version":3,"data":[item, item]});
        assert!(validate(&duplicates, "avatars.json").is_err());
        Ok(())
    }
}
