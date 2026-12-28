use super::privacy::{DEFAULT, check_text, clean, scrub, shop, texts};
use super::{Context, Result, Value, json, limit, string, values};
use crate::{VERSION, assets, boxes::filter::Library, storage};
use std::collections::{BTreeMap, HashSet};

pub(super) struct Visible {
    lib: Library,
    ids: HashSet<String>,
    excluded_assets: HashSet<String>,
    excluded_boxes: usize,
}

fn display(v: &Value) -> String {
    match v {
        Value::Number(n) => n.to_string(),
        _ => clean(v).to_owned(),
    }
}

fn scalar(v: &Value) -> Value {
    match v {
        Value::Number(_) => v.clone(),
        Value::String(s) => json!(scrub(s)),
        _ => Value::Null,
    }
}

pub(super) struct VisibleSnapshot {
    lib: Library,
    outfits: Option<Vec<Value>>,
}

impl Visible {
    /// Mutex<Context> を保持したまま重いフィルタリング・検索・集計を行わないよう、
    /// DB/メタデータのスナップショット取得のみをロック内で実行する。
    pub(super) fn snapshot(ctx: &Context, include_outfits: bool) -> Result<VisibleSnapshot> {
        let lib = Library::from_assets(ctx, assets::list_enriched_assets(ctx)?)?;
        let outfits = if include_outfits {
            Some(storage::list_outfits(ctx.conn()?)?)
        } else {
            None
        };
        Ok(VisibleSnapshot { lib, outfits })
    }

    pub(super) fn from_snapshot(snap: VisibleSnapshot) -> (Self, Vec<Value>) {
        let mut lib = snap.lib;
        for b in &lib.boxes {
            if check_text(&lib.filter, string(&b["name"])) {
                lib.hidden.insert(string(&b["id"]).to_owned());
            }
        }
        let excluded_boxes = lib
            .boxes
            .iter()
            .filter(|b| lib.hidden.contains(string(&b["id"])))
            .count();
        let mut excluded_assets = HashSet::new();
        lib.assets.retain(|a| {
            let id = string(&a["id"]);
            if id.is_empty() || id != scrub(id) {
                return false;
            }
            let sensitive = lib.sensitive.contains(id)
                || DEFAULT.sensitive(a)
                || lib
                    .links
                    .boxes
                    .get(id)
                    .is_some_and(|ids| ids.iter().any(|x| lib.hidden.contains(x)))
                || check_text(
                    &lib.filter,
                    &format!(
                        "{} {} {} {}",
                        string(&a["description"]["creator"]),
                        string(&a["extra"]["spec_notes"]),
                        texts(&a["extra"]["avatar_compat_tags"]).join(" "),
                        texts(&a["supportedAvatars"]).join(" ")
                    ),
                );
            if sensitive {
                excluded_assets.insert(id.to_owned());
                return false;
            }
            true
        });
        let ids = lib
            .assets
            .iter()
            .map(|a| string(&a["id"]).to_owned())
            .collect();
        (
            Self {
                lib,
                ids,
                excluded_assets,
                excluded_boxes,
            },
            snap.outfits.unwrap_or_default(),
        )
    }

    pub(super) fn any_r18_excluded(&self) -> bool {
        !self.excluded_assets.is_empty() || self.excluded_boxes > 0
    }

    pub(super) fn asset_r18_blocked(&self, id: &str) -> bool {
        self.excluded_assets.contains(id)
    }

    pub(super) fn boxes_r18_excluded(&self) -> bool {
        self.excluded_boxes > 0
    }

    fn summary(&self, a: &Value) -> Value {
        let d = &a["description"];
        let boxes = self
            .lib
            .links
            .boxes
            .get(string(&a["id"]))
            .into_iter()
            .flatten()
            .map(|s| scrub(s))
            .collect::<Vec<_>>();
        json!({"id":clean(&a["id"]),"assetType":clean(&a["assetType"]),
            "name":clean(&d["name"]),"creator":clean(&d["creator"]),"category":clean(&a["category"]),
            "tags":texts(&d["tags"]),"supportedAvatars":texts(&a["supportedAvatars"]),
            "boothItemId":scalar(&d["boothItemId"]),"boxIds":boxes})
    }

    pub(super) fn detail(&self, id: &str) -> Option<Value> {
        let a = self.lib.assets.iter().find(|a| a["id"] == id)?;
        let d = &a["description"];
        let e = &a["extra"];
        let mut out = self.summary(a);
        out["createdAt"] = scalar(&d["createdAt"]);
        out["boothShopUrl"] = json!(shop(string(&e["booth_shop_url"])));
        out["memo"] = json!(clean(&d["memo"]));
        out["manualFit"] = json!(assets::flag(e, "manual_fit", false));
        out["avatarCompatTags"] = json!(texts(&e["avatar_compat_tags"]));
        for (dst, src) in [
            ("releaseDate", "release_date"),
            ("purchaseDate", "purchase_date"),
            ("polygonCount", "polygon_count"),
            ("materialCount", "material_count"),
            ("specNotes", "spec_notes"),
        ] {
            out[dst] = json!(display(&e[src]));
        }
        Some(out)
    }

    pub(super) fn query(&self, args: &Value) -> Result<Value> {
        let cap = limit(&args["limit"], 50, 200)?;
        let lower = |k: &str| string(&args[k]).trim().to_lowercase();
        let (q, cat, tag, av) = (
            lower("query"),
            lower("category"),
            lower("tag"),
            lower("avatar"),
        );
        let bx = string(&args["boxId"]).trim();
        let mut items = vec![];
        let mut total_matched = 0usize;
        for a in &self.lib.assets {
            let row = self.summary(a);
            if !bx.is_empty() && !values(&row["boxIds"]).iter().any(|b| b == bx) {
                continue;
            }
            if !cat.is_empty() && string(&row["category"]).to_lowercase() != cat {
                continue;
            }
            let has = |field: &str, needle: &str| {
                needle.is_empty()
                    || values(&row[field])
                        .iter()
                        .any(|v| string(v).to_lowercase().contains(needle))
            };
            if !has("tags", &tag) || !has("supportedAvatars", &av) {
                continue;
            }
            if !q.is_empty() {
                let haystack = format!(
                    "{} {} {} {} {}",
                    string(&row["name"]),
                    string(&row["creator"]),
                    string(&row["category"]),
                    texts(&row["tags"]).join(" "),
                    texts(&row["supportedAvatars"]).join(" ")
                );
                if !haystack.to_lowercase().contains(&q) {
                    continue;
                }
            }
            total_matched += 1;
            if items.len() < cap {
                items.push(row);
            }
        }
        let returned_count = items.len();
        let truncated = total_matched > returned_count;
        Ok(json!({
            "totalMatched": total_matched,
            "returnedCount": returned_count,
            "truncated": truncated,
            "totalLibrary": self.lib.assets.len(),
            "items": items
        }))
    }

    pub(super) fn boxes(&self) -> Value {
        let mut counts = BTreeMap::<&str, usize>::new();
        for id in &self.ids {
            for bx in self.lib.links.boxes.get(id).into_iter().flatten() {
                *counts.entry(bx).or_default() += 1;
            }
        }
        let items = self.lib.boxes.iter().filter_map(|b| {
            let id = string(&b["id"]);
            if self.lib.hidden.contains(id) { return None; }
            Some(json!({"id":scrub(id),"name":clean(&b["name"]),"icon":clean(&b["icon"]),
                "sortOrder":b["sortOrder"],"aiHidden":false,"assetCount":counts.get(id).copied().unwrap_or(0)}))
        }).collect::<Vec<_>>();
        json!({"count":items.len(),"items":items})
    }

    fn outfit(&self, mut o: Value) -> Option<Value> {
        let avatar = string(&o["avatar_id"]);
        if (!avatar.is_empty() && !self.ids.contains(avatar))
            || clean(&o["id"]) != string(&o["id"])
            || check_text(
                &self.lib.filter,
                &format!("{} {}", string(&o["name"]), string(&o["notes"])),
            )
        {
            return None;
        }
        let raw = values(&o["asset_ids"]);
        let ids = raw
            .iter()
            .map(string)
            .filter(|id| self.ids.contains(*id))
            .collect::<Vec<_>>();
        if !raw.is_empty() && ids.is_empty() {
            return None;
        }
        let hidden = raw.len() - ids.len();
        o["asset_ids"] = json!(ids);
        if hidden > 0 {
            o["hiddenSensitiveCount"] = json!(hidden);
        }
        for k in ["name", "notes", "updated_at"] {
            o[k] = json!(clean(&o[k]));
        }
        Some(o)
    }

    pub(super) fn outfits(&self, raw_outfits: Vec<Value>) -> Value {
        let items = raw_outfits
            .into_iter()
            .filter_map(|o| self.outfit(o))
            .collect::<Vec<_>>();
        json!({"count":items.len(),"items":items})
    }

    pub(super) fn credits(mut self, raw_outfits: Vec<Value>, id: &str) -> Option<Value> {
        let o = raw_outfits
            .into_iter()
            .find(|o| o["id"] == id)
            .and_then(|o| self.outfit(o))?;
        for a in &mut self.lib.assets {
            for key in ["name", "creator"] {
                a["description"][key] = json!(clean(&a["description"][key]));
            }
            a["category"] = json!(clean(&a["category"]));
            a["extra"]["booth_shop_url"] = json!(shop(string(&a["extra"]["booth_shop_url"])));
        }
        let mut credits = storage::outfits::credits(&o, self.lib.assets);
        let items = values(&credits["items"]);
        let lines = items
            .iter()
            .map(|i| {
                let (name, url, creator) =
                    (string(&i["name"]), string(&i["url"]), string(&i["creator"]));
                if url.is_empty() {
                    format!("- {name} by {creator}")
                } else {
                    format!("- [{name}]({url}) by {creator}")
                }
            })
            .collect::<Vec<_>>();
        credits["count"] = json!(items.len());
        credits["markdown"] = json!(lines.join("\n"));
        Some(json!({"outfitId":id,"credits":credits}))
    }

    pub(super) fn compatible(mut self, id: &str, manual: bool) -> Option<Value> {
        let all = std::mem::take(&mut self.lib.assets);
        let raw = assets::compat::compatible(all, id, manual)?;
        // 内部 API の items[].asset は画像名や meta を含むため、必ず公開項目に限定する。
        let items = values(&raw["items"])
            .iter()
            .map(|row| {
                json!({
                    "asset":self.summary(&row["asset"]), "matchType":row["matchType"],
                    "matchedBy":texts(&row["matchedBy"]), "isManualFit":row["isManualFit"]
                })
            })
            .collect::<Vec<_>>();
        Some(
            json!({"avatarId":id,"avatarName":clean(&raw["avatarName"]),"queryTags":texts(&raw["queryTags"]),
            "includeManualFit":manual,"totalCount":items.len(),"directCount":raw["directCount"],
            "manualFitOnlyCount":raw["manualFitOnlyCount"],"items":items}),
        )
    }

    pub(super) fn stats(&self) -> Value {
        let mut types = BTreeMap::new();
        let mut cats = BTreeMap::new();
        for a in &self.lib.assets {
            let kind = clean(&a["assetType"]);
            let cat = clean(&a["category"]);
            *types
                .entry(if kind.is_empty() { "Unknown" } else { kind })
                .or_insert(0usize) += 1;
            *cats
                .entry(if cat.is_empty() { "未分類" } else { cat })
                .or_insert(0usize) += 1;
        }
        let mut cats = cats.into_iter().collect::<Vec<_>>();
        cats.sort_by_key(|(k, n)| (std::cmp::Reverse(*n), *k));
        let top = cats
            .into_iter()
            .take(20)
            .map(|(k, n)| json!({"category":k,"count":n}))
            .collect::<Vec<_>>();
        json!({"version":VERSION,"safeMode":true,"totalAssets":self.lib.assets.len(),"byType":types,"topCategories":top})
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn list_assets_reports_exact_total_matched_returned_count_and_truncated() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let lib = tmp.path().join("library");
        let plugin_data = tmp.path().join("plugin_data");
        fs::create_dir_all(lib.join("metadata"))?;
        fs::create_dir_all(&plugin_data)?;
        let mut avatars = Vec::new();
        for i in 0..5 {
            avatars.push(json!({
                "id": format!("av-{i}"),
                "description": {
                    "name": format!("Color {i}"),
                    "creator": "Alice",
                    "tags": ["blue"]
                }
            }));
        }
        avatars.push(json!({
            "id": "av-other",
            "description": {
                "name": "Monochrome",
                "creator": "Bob",
                "tags": ["red"]
            }
        }));
        fs::write(
            lib.join("metadata").join("avatars.json"),
            serde_json::to_vec(&json!({"version": 3, "data": avatars}))?,
        )?;
        let cfg_path = plugin_data.join("config.json");
        let cfg = json!({
            "konoasset_data_dir": lib,
            "plugin_data_dir": plugin_data,
            "port": 18322,
            "watch_dirs": [],
            "unity_projects": []
        });
        fs::write(&cfg_path, serde_json::to_vec_pretty(&cfg)?)?;
        let db = crate::db::open(&plugin_data.join("sidecar.db"))?;
        let ctx = Context {
            config: cfg,
            library_root: lib,
            library_id: Some("lib-test".into()),
            path: cfg_path,
            managed: false,
            db: Some(db),
            desktop: Default::default(),
            watch_cache: Default::default(),
            settings_changed: tokio::sync::watch::channel(()).0,
            read_snapshot: Default::default(),
        };
        let snap = Visible::snapshot(&ctx, false)?;
        let (vis, _) = Visible::from_snapshot(snap);

        // 上限 2 件で打ち切られる場合も totalMatched は全一致数 5、returnedCount は 2、truncated は true
        let limited = vis.query(&json!({"query": "Color", "limit": 2}))?;
        assert_eq!(limited["totalLibrary"], 6);
        assert_eq!(limited["totalMatched"], 5);
        assert_eq!(limited["returnedCount"], 2);
        assert_eq!(limited["truncated"], true);
        assert_eq!(limited["items"].as_array().map(Vec::len), Some(2));

        // 上限 10 件なら全一致 5 件が返り truncated は false
        let full = vis.query(&json!({"query": "Color", "limit": 10}))?;
        assert_eq!(full["totalMatched"], 5);
        assert_eq!(full["returnedCount"], 5);
        assert_eq!(full["truncated"], false);
        assert_eq!(full["items"].as_array().map(Vec::len), Some(5));
        Ok(())
    }
}
