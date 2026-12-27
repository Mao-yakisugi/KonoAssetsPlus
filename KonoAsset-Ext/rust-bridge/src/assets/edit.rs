use super::{
    Context, Result, Value, clean, flag, json, sidecar::validate_license, string, upsert_license,
    values,
};
use crate::store;
use anyhow::ensure;
use std::collections::{HashMap, HashSet};

// 既存の編集 API は、取り込みと異なりリクエスト側にも明示的な許可が必要。
fn allow_running_edit(ctx: &Context, body: &Value) -> bool {
    body["allowIfRunning"] == true && crate::resolve_allow_if_running(&ctx.config, body)
}

fn update(
    ctx: &Context,
    reason: &str,
    allow: bool,
    dry: bool,
    mut edit: impl FnMut(&str, &mut Value) -> bool,
) -> Result<Value> {
    let mut modified = vec![];
    for (kind, _) in store::ASSET_TYPE_FILES {
        if reason == "auto_categorize" && kind == "Avatar" {
            continue;
        }
        let mut snapshot = store::load_raw(&ctx.library_root, kind)?;
        let mut changed = false;
        let items = snapshot.data["data"]
            .as_array_mut()
            .ok_or_else(|| anyhow::anyhow!("Invalid asset data array for {kind}"))?;
        for item in items {
            changed |= edit(kind, item);
        }
        if changed && !dry {
            modified.push((kind, snapshot))
        }
    }
    let mut backup = Value::Null;
    for (i, (kind, raw)) in modified.iter().enumerate() {
        let info = ctx.save_raw(kind, raw, reason, allow, i == 0)?;
        if i == 0 {
            backup = info
        }
    }
    Ok(backup)
}

#[derive(Default)]
struct Spec {
    category: String,
    clear: bool,
    tags: Vec<String>,
    remove_tags: Vec<String>,
    avatars: Vec<String>,
    remove_avatars: Vec<String>,
}

impl Spec {
    fn from(body: &Value, apply: bool) -> Self {
        let items = |key: &str| {
            if apply {
                clean(&body[key])
            } else {
                values(&body[key])
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned)
                    .collect()
            }
        };
        Self {
            category: string(&body["category"]).trim().to_owned(),
            clear: !apply && flag(body, "clearCategory", false),
            tags: items("addTags"),
            remove_tags: if apply { vec![] } else { items("removeTags") },
            avatars: items("addSupportedAvatars"),
            remove_avatars: if apply {
                vec![]
            } else {
                items("removeSupportedAvatars")
            },
        }
    }

    fn change(&self, kind: &str, item: &mut Value, apply: bool) -> Option<Value> {
        let mut updates = json!({});
        let category = if self.clear && flag(item, "category", false) {
            Some("")
        } else if !self.category.is_empty() {
            Some(self.category.as_str())
        } else {
            None
        };
        if kind != "Avatar"
            && let Some(new) = category
            && item["category"] != new
        {
            let diff =
                json!({"before":item.get("category").cloned().unwrap_or(json!("")),"after":new});
            if apply {
                updates = diff
            } else {
                updates["category"] = diff
            }
            item["category"] = json!(new);
        }
        if !self.tags.is_empty() || !self.remove_tags.is_empty() {
            change_list(
                &mut item["description"]["tags"],
                &self.tags,
                &self.remove_tags,
                &mut updates,
                "Tags",
            );
        }
        if kind == "AvatarWearable" && (!self.avatars.is_empty() || !self.remove_avatars.is_empty())
        {
            change_list(
                &mut item["supportedAvatars"],
                &self.avatars,
                &self.remove_avatars,
                &mut updates,
                "SupportedAvatars",
            );
        }
        if updates.as_object().is_none_or(|map| map.is_empty()) {
            return None;
        }
        let name = item["description"]
            .get("name")
            .cloned()
            .unwrap_or(json!(""));
        if apply {
            updates["assetId"] = item["id"].clone();
            updates["assetType"] = json!(kind);
            updates["name"] = name;
            Some(updates)
        } else {
            Some(json!({"id":item["id"],"assetType":kind,"name":name,"updates":updates}))
        }
    }
}

fn change_list(list: &mut Value, add: &[String], remove: &[String], diff: &mut Value, key: &str) {
    let (removed, mut kept): (Vec<_>, Vec<_>) = values(list)
        .iter()
        .cloned()
        .partition(|v| remove.iter().any(|s| v == s));
    let added: Vec<_> = add
        .iter()
        .filter(|s| !kept.iter().any(|v| v == *s))
        .cloned()
        .collect();
    if removed.is_empty() && added.is_empty() {
        return;
    }
    if !removed.is_empty() {
        diff[format!("removed{key}")] = json!(removed)
    }
    if !added.is_empty() {
        diff[format!("added{key}")] = json!(added);
        kept.extend(added.into_iter().map(Value::String));
        if key == "SupportedAvatars" {
            kept.sort_by(|a, b| string(a).cmp(string(b)));
            kept.dedup();
        }
    }
    *list = Value::Array(kept);
}

pub(super) fn bulk(ctx: &Context, body: &Value, apply: bool) -> Result<Value> {
    let mut by_id = HashMap::new();
    if apply {
        ensure!(body["assignments"].is_array(), "assignments must be a list");
        for entry in values(&body["assignments"]) {
            let id = string(&entry["assetId"]).trim();
            if !id.is_empty() {
                by_id.insert(id, Spec::from(entry, true));
            }
        }
    }
    let ids: HashSet<_> = values(&body["assetIds"])
        .iter()
        .filter_map(Value::as_str)
        .collect();
    let common = Spec::from(body, false);
    let dry = !apply && flag(body, "dryRun", false);
    let reason = if apply {
        "auto_categorize"
    } else {
        "bulk_organize"
    };
    let mut changes = vec![];
    let backup = update(
        ctx,
        reason,
        allow_running_edit(ctx, body),
        dry,
        |kind, item| {
            let id = string(&item["id"]);
            let spec = if apply {
                by_id.get(id)
            } else {
                ids.contains(id).then_some(&common)
            };
            if let Some(diff) = spec.and_then(|s| s.change(kind, item, apply)) {
                changes.push(diff);
                true
            } else {
                false
            }
        },
    )?;
    let mut result = json!({"updatedCount":changes.len(),"changes":changes,"backup":backup});
    if !apply {
        result["dryRun"] = json!(dry)
    }
    Ok(result)
}

pub(super) fn licenses(ctx: &Context, body: &Value) -> Result<Value> {
    let (license, tags) = validate_license(&body["license"])?;
    let mut items = vec![];
    let mut ids = HashSet::new();
    let mut asset_ids = values(&body["assetIds"])
        .iter()
        .filter_map(Value::as_str)
        .peekable();
    let allow = allow_running_edit(ctx, body);
    // タグ同期が拒否された場合にライセンスだけが SQLite に残らないようにする。
    let sync_tx = if asset_ids.peek().is_some() && flag(body, "syncToKonoAssetTags", false) {
        ctx.check_write(allow)?;
        Some(ctx.conn()?.unchecked_transaction()?)
    } else {
        None
    };
    for id in asset_ids {
        let db = match &sync_tx {
            Some(tx) => &**tx,
            None => ctx.conn()?,
        };
        items.push(upsert_license(db, id, &license)?);
        ids.insert(id);
    }
    let mut synced = 0;
    let mut backup = Value::Null;
    if let Some(tx) = sync_tx {
        backup = update(ctx, "license_tag_sync", allow, false, |_, item| {
            if !ids.contains(string(&item["id"])) {
                return false;
            }
            let old = values(&item["description"]["tags"]);
            let mut merged: Vec<_> = old
                .iter()
                .filter(|t| !string(t).starts_with("lic:"))
                .cloned()
                .collect();
            merged.extend(tags.iter().cloned().map(Value::String));
            if old == merged {
                return false;
            }
            item["description"]["tags"] = Value::Array(merged);
            synced += 1;
            true
        })?;
        tx.commit()?;
    }
    Ok(json!({"savedCount":items.len(),"syncedTagCount":synced,"backup":backup,"items":items}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn removal_before_addition() {
        let mut item = json!({"description":{"tags":["a","b"]},"supportedAvatars":["Z"]});
        let spec = Spec::from(
            &json!({"removeTags":["a"],"addTags":["a","a","b"],"addSupportedAvatars":["Y","Y"]}),
            false,
        );
        let diff = spec.change("AvatarWearable", &mut item, false).unwrap();
        assert_eq!(item["description"]["tags"], json!(["b", "a", "a"]));
        assert_eq!(item["supportedAvatars"], json!(["Y", "Z"]));
        assert_eq!(diff["updates"]["removedTags"], json!(["a"]));
    }
}
