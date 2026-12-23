use super::{Context, VERSION, config, resolve, store};
use anyhow::{Context as _, Result};
use serde_json::{Value, json};
use std::{fs, path::Path};

fn unclassified(kind: &str, asset: &Value) -> bool {
    asset["description"]["tags"]
        .as_array()
        .is_none_or(Vec::is_empty)
        || (kind != "Avatar"
            && asset["category"]
                .as_str()
                .is_none_or(|s| s.trim().is_empty()))
        || (kind == "AvatarWearable"
            && asset["supportedAvatars"]
                .as_array()
                .is_none_or(Vec::is_empty))
}

fn backups(dir: &Path, metadata: &Path, id: &str) -> Result<usize> {
    if !dir.exists() {
        return Ok(0);
    }
    let base = resolve(dir)?;
    let source = resolve(metadata)?;
    Ok(fs::read_dir(dir)?
        .flatten()
        .filter(|entry| {
            let path = entry.path();
            if !path.is_dir() || !resolve(&path).is_ok_and(|p| p == base.join(entry.file_name())) {
                return false;
            }
            let Some(item) = fs::read(path.join("manifest.json"))
                .ok()
                .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
            else {
                return false;
            };
            item["id"] == entry.file_name().to_string_lossy().as_ref()
                && match item.get("libraryId") {
                    Some(owner) => owner == id,
                    None => item["sourceMetadataDir"]
                        .as_str()
                        .is_some_and(|s| resolve(Path::new(s)).is_ok_and(|p| p == source)),
                }
        })
        .count())
}

impl Context {
    pub fn stats(&self) -> Result<Value> {
        let id = self.library_id.as_deref().context("ライブラリ未接続")?;
        let db = self.db.as_ref().context("SQLite未接続")?;
        let (mut total, mut missing) = (0_usize, 0_usize);
        store::visit_assets_ref(&self.library_root, |kind, asset| {
            total += 1;
            missing += usize::from(unclassified(kind, asset));
        })?;
        let dir = config::plugin(&self.config)
            .join("libraries")
            .join(id)
            .join("backups");
        // 同じスナップショットで件数だけを取得し、大きな JSON 列の展開を避ける。
        let counts = db.query_row(
            "SELECT COUNT(*) FILTER (WHERE status='pending'),
                    COUNT(*) FILTER (WHERE status='duplicate'),
                    (SELECT COUNT(*) FROM booth_crawl_list),
                    (SELECT COUNT(*) FROM asset_licenses),
                    (SELECT COUNT(*) FROM outfits),
                    (SELECT COUNT(*) FROM booth_update_checks WHERE has_update <> 0)
             FROM watch_queue",
            [],
            |row| {
                let mut counts = [0_i64; 6];
                for (i, n) in counts.iter_mut().enumerate() {
                    *n = row.get(i)?;
                }
                Ok(counts)
            },
        )?;
        Ok(json!({
            "ok": true, "version": VERSION,
            "environment": config::environment(&self.config),
            "konoassetRunning": store::is_konoasset_running(),
            "konoassetDataDir": config::root(&self.config),
            "counts": {
                "assets": total,
                "unclassified": missing,
                "backups": backups(&dir, &self.library_root.join("metadata"), id)?,
                "watchQueuePending": counts[0], "watchQueueDuplicate": counts[1],
                "boothCrawlTotal": counts[2], "licensedAssets": counts[3],
                "unityProjects": self.config["unity_projects"].as_array().map_or(0, Vec::len),
                "outfits": counts[4], "updatesAvailable": counts[5],
            }
        }))
    }
}
