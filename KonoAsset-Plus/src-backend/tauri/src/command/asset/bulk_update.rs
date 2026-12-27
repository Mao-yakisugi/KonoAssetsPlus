use std::{
    collections::{BTreeSet, HashSet},
    sync::Arc,
};

use model::AssetTrait;
use serde::{Deserialize, Serialize};
use storage::asset_storage::AssetStorage;
use tauri::{State, async_runtime::Mutex};
use uuid::Uuid;

const MAX_BULK_UPDATE_ASSETS: usize = 500;
const MAX_BULK_UPDATE_LIST_ITEMS: usize = 64;
const MAX_BULK_UPDATE_VALUE_CHARS: usize = 128;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct BulkUpdateRequest {
    asset_ids: Vec<String>,
    #[serde(default)]
    dry_run: bool,
    #[serde(default)]
    allow_if_running: Option<bool>,
    #[serde(default)]
    category: Option<String>,
    #[serde(default)]
    clear_category: bool,
    #[serde(default)]
    add_tags: Vec<String>,
    #[serde(default)]
    remove_tags: Vec<String>,
    #[serde(default)]
    add_supported_avatars: Vec<String>,
    #[serde(default)]
    remove_supported_avatars: Vec<String>,
}

#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct BulkUpdateAssetResult {
    pub ok: bool,
    pub dry_run: bool,
    pub updated_count: usize,
    pub updated_ids: Vec<String>,
}

fn clean_list(items: Vec<String>, field: &str) -> Result<Vec<String>, String> {
    if items.len() > MAX_BULK_UPDATE_LIST_ITEMS {
        return Err(format!("{field} exceeds maximum items"));
    }
    let mut out = Vec::new();
    for raw in items {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        if trimmed.chars().count() > MAX_BULK_UPDATE_VALUE_CHARS
            || trimmed.chars().any(char::is_control)
        {
            return Err(format!("{field} contains invalid value"));
        }
        if !out.iter().any(|s: &String| s == trimmed) {
            out.push(trimmed.to_string());
        }
    }
    Ok(out)
}

fn parse_request(raw: &str) -> Result<(HashSet<Uuid>, BulkUpdateSpec), String> {
    let req: BulkUpdateRequest =
        serde_json::from_str(raw).map_err(|_| "Invalid bulk update payload".to_string())?;
    if req.asset_ids.is_empty() || req.asset_ids.len() > MAX_BULK_UPDATE_ASSETS {
        return Err(format!(
            "assetIds must contain between 1 and {MAX_BULK_UPDATE_ASSETS} entries"
        ));
    }
    let mut ids = HashSet::with_capacity(req.asset_ids.len());
    for raw_id in &req.asset_ids {
        let id = Uuid::parse_str(raw_id.trim())
            .map_err(|_| format!("Invalid asset UUID: {}", raw_id.trim()))?;
        ids.insert(id);
    }
    let category = match req.category {
        Some(c) => {
            let trimmed = c.trim();
            if trimmed.chars().count() > MAX_BULK_UPDATE_VALUE_CHARS
                || trimmed.chars().any(char::is_control)
            {
                return Err("category contains invalid value".to_string());
            }
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        }
        None => None,
    };
    let spec = BulkUpdateSpec {
        dry_run: req.dry_run,
        category,
        clear_category: req.clear_category,
        add_tags: clean_list(req.add_tags, "addTags")?,
        remove_tags: clean_list(req.remove_tags, "removeTags")?,
        add_supported_avatars: clean_list(req.add_supported_avatars, "addSupportedAvatars")?,
        remove_supported_avatars: clean_list(
            req.remove_supported_avatars,
            "removeSupportedAvatars",
        )?,
    };
    let _ = req.allow_if_running;
    Ok((ids, spec))
}

struct BulkUpdateSpec {
    dry_run: bool,
    category: Option<String>,
    clear_category: bool,
    add_tags: Vec<String>,
    remove_tags: Vec<String>,
    add_supported_avatars: Vec<String>,
    remove_supported_avatars: Vec<String>,
}

impl BulkUpdateSpec {
    #[cfg_attr(any(not(windows), feature = "e2e"), allow(dead_code))]
    fn summary(&self) -> String {
        let mut parts = Vec::new();
        if self.clear_category {
            parts.push("カテゴリ消去".to_string());
        } else if let Some(ref c) = self.category {
            parts.push(format!("カテゴリ={c}"));
        }
        if !self.add_tags.is_empty() {
            parts.push(format!("タグ追加({})", self.add_tags.join(", ")));
        }
        if !self.remove_tags.is_empty() {
            parts.push(format!("タグ削除({})", self.remove_tags.join(", ")));
        }
        if !self.add_supported_avatars.is_empty() {
            parts.push(format!(
                "対応アバター追加({})",
                self.add_supported_avatars.join(", ")
            ));
        }
        if !self.remove_supported_avatars.is_empty() {
            parts.push(format!(
                "対応アバター削除({})",
                self.remove_supported_avatars.join(", ")
            ));
        }
        if parts.is_empty() {
            "変更なし".to_string()
        } else {
            parts.join(" / ")
        }
    }

    fn apply_list(list: &mut Vec<String>, add: &[String], remove: &[String]) -> bool {
        let before = list.clone();
        if !remove.is_empty() {
            list.retain(|item| !remove.iter().any(|r| r == item));
        }
        for item in add {
            if !list.iter().any(|existing| existing == item) {
                list.push(item.clone());
            }
        }
        *list != before
    }

    fn apply_set(set: &mut BTreeSet<String>, add: &[String], remove: &[String]) -> bool {
        let mut changed = false;
        for item in remove {
            changed |= set.remove(item);
        }
        for item in add {
            changed |= set.insert(item.clone());
        }
        changed
    }

    fn apply_category(&self, category: &mut String) -> bool {
        if self.clear_category && !category.is_empty() {
            category.clear();
            return true;
        }
        if let Some(ref next) = self.category
            && category != next
        {
            *category = next.clone();
            return true;
        }
        false
    }
}

/// 複数アセットのタグ／カテゴリを本体 `AssetStorage` へ直接・整合性を保って一括反映する。
/// `dryRun: false` の場合は Windows ネイティブ確認ダイアログによるユーザー承認を必須とする。
#[tauri::command]
#[specta::specta]
pub async fn bulk_update_assets_confirmed(
    basic_store: State<'_, Arc<Mutex<AssetStorage>>>,
    payload_json: String,
) -> Result<BulkUpdateAssetResult, String> {
    let (target_ids, spec) = parse_request(&payload_json)?;

    // まず対象アセットと実変更件数をドライラン評価する
    let matched_ids = {
        let store = basic_store.lock().await;
        let mut matched = Vec::new();
        for mut a in store.get_avatar_store().get_all().await {
            if target_ids.contains(&a.get_id())
                && BulkUpdateSpec::apply_list(
                    &mut a.description.tags,
                    &spec.add_tags,
                    &spec.remove_tags,
                )
            {
                matched.push(a.get_id().to_string());
            }
        }
        for mut w in store.get_avatar_wearable_store().get_all().await {
            if target_ids.contains(&w.get_id()) {
                let mut changed = false;
                changed |= spec.apply_category(&mut w.category);
                changed |= BulkUpdateSpec::apply_list(
                    &mut w.description.tags,
                    &spec.add_tags,
                    &spec.remove_tags,
                );
                changed |= BulkUpdateSpec::apply_set(
                    &mut w.supported_avatars,
                    &spec.add_supported_avatars,
                    &spec.remove_supported_avatars,
                );
                if changed {
                    matched.push(w.get_id().to_string());
                }
            }
        }
        for mut wo in store.get_world_object_store().get_all().await {
            if target_ids.contains(&wo.get_id()) {
                let mut changed = false;
                changed |= spec.apply_category(&mut wo.category);
                changed |= BulkUpdateSpec::apply_list(
                    &mut wo.description.tags,
                    &spec.add_tags,
                    &spec.remove_tags,
                );
                if changed {
                    matched.push(wo.get_id().to_string());
                }
            }
        }
        for mut o in store.get_other_asset_store().get_all().await {
            if target_ids.contains(&o.get_id()) {
                let mut changed = false;
                changed |= spec.apply_category(&mut o.category);
                changed |= BulkUpdateSpec::apply_list(
                    &mut o.description.tags,
                    &spec.add_tags,
                    &spec.remove_tags,
                );
                if changed {
                    matched.push(o.get_id().to_string());
                }
            }
        }
        matched
    };

    if spec.dry_run || matched_ids.is_empty() {
        return Ok(BulkUpdateAssetResult {
            ok: true,
            dry_run: spec.dry_run,
            updated_count: matched_ids.len(),
            updated_ids: matched_ids,
        });
    }

    #[cfg(all(windows, not(feature = "e2e")))]
    {
        let count = matched_ids.len();
        let summary = spec.summary();
        let confirmed = tokio::task::spawn_blocking(move || {
            crate::local_bridge::confirm_plugin_bulk_update(count, &summary)
        })
        .await
        .map_err(|e| format!("Failed to run native confirmation: {e}"))?;
        if !confirmed {
            return Err("Bulk asset update was cancelled by the user".to_string());
        }
    }

    let store = basic_store.lock().await;
    store.check_write_access()?;
    store.check_identity()?;

    let mut updated_ids = Vec::new();
    let mut track = |id: Uuid, changed: bool| {
        if changed {
            updated_ids.push(id.to_string());
        }
        changed
    };

    store
        .get_avatar_store()
        .update_many_and_save(|a| {
            if !target_ids.contains(&a.get_id()) {
                return false;
            }
            let c = BulkUpdateSpec::apply_list(
                &mut a.description.tags,
                &spec.add_tags,
                &spec.remove_tags,
            );
            track(a.get_id(), c)
        })
        .await?;

    store
        .get_avatar_wearable_store()
        .update_many_and_save(|w| {
            if !target_ids.contains(&w.get_id()) {
                return false;
            }
            let mut c = false;
            c |= spec.apply_category(&mut w.category);
            c |= BulkUpdateSpec::apply_list(
                &mut w.description.tags,
                &spec.add_tags,
                &spec.remove_tags,
            );
            c |= BulkUpdateSpec::apply_set(
                &mut w.supported_avatars,
                &spec.add_supported_avatars,
                &spec.remove_supported_avatars,
            );
            track(w.get_id(), c)
        })
        .await?;

    store
        .get_world_object_store()
        .update_many_and_save(|wo| {
            if !target_ids.contains(&wo.get_id()) {
                return false;
            }
            let mut c = false;
            c |= spec.apply_category(&mut wo.category);
            c |= BulkUpdateSpec::apply_list(
                &mut wo.description.tags,
                &spec.add_tags,
                &spec.remove_tags,
            );
            track(wo.get_id(), c)
        })
        .await?;

    store
        .get_other_asset_store()
        .update_many_and_save(|o| {
            if !target_ids.contains(&o.get_id()) {
                return false;
            }
            let mut c = false;
            c |= spec.apply_category(&mut o.category);
            c |= BulkUpdateSpec::apply_list(
                &mut o.description.tags,
                &spec.add_tags,
                &spec.remove_tags,
            );
            track(o.get_id(), c)
        })
        .await?;

    Ok(BulkUpdateAssetResult {
        ok: true,
        dry_run: false,
        updated_count: updated_ids.len(),
        updated_ids,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parse_request_validates_uuids_and_limits() {
        let id = Uuid::new_v4().to_string();
        let raw = json!({
            "assetIds": [id],
            "dryRun": true,
            "addTags": ["tag1", " tag2 ", "tag1"],
            "removeTags": ["old"],
            "category": "Clothes"
        })
        .to_string();
        let (ids, spec) = parse_request(&raw).unwrap();
        assert_eq!(ids.len(), 1);
        assert_eq!(spec.add_tags, vec!["tag1", "tag2"]);
        assert_eq!(spec.category.as_deref(), Some("Clothes"));

        assert!(parse_request(r#"{"assetIds":[]}"#).is_err());
        assert!(parse_request(r#"{"assetIds":["not-a-uuid"]}"#).is_err());
        assert!(parse_request(&json!({"assetIds":[id],"unknown":1}).to_string()).is_err());
    }
}
