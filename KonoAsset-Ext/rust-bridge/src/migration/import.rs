use super::{Lookup, array, s, state};
use crate::{Context, assets, boxes, now, storage};
use anyhow::{Result, ensure};
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

pub(super) const LICENSE_KEYS: [&str; 4] = [
    "allow_modify",
    "allow_redistribute",
    "allow_commercial",
    "require_credit",
];
type Ids = HashMap<String, String>;

const MAX_IMPORT_ITEMS: usize = 20_000;

pub(super) fn restore(ctx: &mut Context, b: &Value, map: &Lookup, mode: &str) -> Result<Value> {
    let mode = if mode.is_empty() {
        "merge".to_owned()
    } else {
        mode.trim().to_lowercase()
    };
    ensure!(
        mode == "merge" || mode == "replace",
        "mode must be 'merge' or 'replace'"
    );
    for key in [
        "boxes",
        "assetBoxes",
        "sharedBoxItems",
        "outfits",
        "assetExtras",
        "assetLicenses",
    ] {
        ensure!(
            array(&b[key]).len() <= MAX_IMPORT_ITEMS,
            "Import bundle exceeds maximum item limit for '{key}' ({MAX_IMPORT_ITEMS})"
        );
    }
    let replace = mode == "replace";
    let (cfg, keys) = state::config_patch(ctx, &b["config"]);
    let (plugins, count) = state::plugin_patch(ctx, &b["plugins"], replace)?;
    let lock = crate::protection::library_lock(&ctx.library_root)?;
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let safety = storage::create_backup(ctx, "pre_migration_import", true)?;
    let db = ctx.conn()?;
    let tx = rusqlite::Transaction::new_unchecked(db, rusqlite::TransactionBehavior::Immediate)?;
    if replace {
        tx.execute_batch(
            "DELETE FROM asset_boxes; DELETE FROM shared_box_items;
            DELETE FROM boxes WHERE is_r18_default=0; DELETE FROM outfits;",
        )?;
    }
    let (ids, boxes, skipped_boxes) = restore_boxes(&tx, b, replace)?;
    let (links, unmatched, shared) = restore_links(&tx, b, &ids, map)?;
    let outfits = restore_outfits(&tx, b, map)?;
    let (extras, licenses) = restore_extras(&tx, b, map)?;
    ctx.check_identity()?;
    let mut undo = vec![];
    let result = (|| -> Result<()> {
        undo.push(state::FileChange::apply(ctx.path.clone(), &cfg)?);
        undo.push(state::FileChange::apply(state::state_path(ctx)?, &plugins)?);
        tx.commit()?;
        Ok(())
    })();
    if let Err(err) = result {
        let mut failures = Vec::new();
        for file in undo.into_iter().rev() {
            if let Err(e) = file.undo() {
                failures.push(e.to_string());
            }
        }
        if !failures.is_empty() {
            return Err(err.context(failures.join(", ")));
        }
        return Err(err);
    }
    ctx.config = cfg;
    let mut prefs = super::object(&b["clientPrefs"]);
    state::redact(&mut prefs, &ctx.config);
    Ok(json!({
        "ok":true,"mode":mode,"safetyBackupId":safety["id"],
        "restored":{"configKeys":keys,"boxes":boxes,"skippedBoxes":skipped_boxes,"assetBoxLinks":links,
            "assetBoxLinksUnmatched":unmatched,"sharedBoxItems":shared,"outfits":outfits,
            "assetExtras":extras,"assetLicenses":licenses,"plugins":count},
        "clientPrefs":prefs
    }))
}

fn restore_boxes(db: &Connection, b: &Value, replace: bool) -> Result<(Ids, usize, usize)> {
    let mut ids = Ids::new();
    let mut names = Ids::new();
    let mut normal = HashSet::new();
    for bx in boxes::list_boxes(db)? {
        let id = s(&bx["id"]).to_owned();
        ids.insert(id.clone(), id.clone());
        if bx["isR18Default"] != true {
            names.insert(s(&bx["name"]).trim().to_lowercase(), id.clone());
            normal.insert(id);
        }
    }
    let mut count = 0;
    let mut skipped = 0;
    for bx in array(&b["boxes"]).iter().filter(|v| v.is_object()) {
        let orig = s(&bx["id"]).trim();
        let name: String = s(&bx["name"]).trim().chars().take(40).collect();
        if name.is_empty() {
            continue;
        }
        let icon: String = s(&bx["icon"]).trim().chars().take(8).collect();
        let protected = bx["isR18Default"] == true || orig == "box-10";
        let hidden = protected || bx["aiHidden"] == true;
        let key = if !orig.is_empty() {
            orig
        } else if protected {
            "box-10"
        } else {
            &name
        };
        let target = if protected || normal.contains(orig) {
            let id = if protected { "box-10" } else { orig };
            db.execute(
                "UPDATE boxes SET name=?, icon=?, ai_hidden=?,updated_at=? WHERE id=?",
                params![name, icon, hidden, now(), id],
            )?;
            count += 1;
            id.to_owned()
        } else if !replace && let Some(id) = names.get(&name.to_lowercase()) {
            id.clone()
        } else {
            if normal.len() >= 300 {
                skipped += 1;
                continue;
            }
            let bx = boxes::create_box(db, &name, &icon, hidden)?;
            let id = s(&bx["id"]).to_owned();
            normal.insert(id.clone());
            names.insert(name.to_lowercase(), id.clone());
            ids.entry(id.clone()).or_insert_with(|| id.clone());
            count += 1;
            id
        };
        ids.insert(key.to_owned(), target);
    }
    Ok((ids, count, skipped))
}

fn restore_links(
    db: &Connection,
    b: &Value,
    ids: &Ids,
    map: &Lookup,
) -> Result<(usize, usize, usize)> {
    let mut links = 0;
    let mut unmatched = 0;
    let mut insert =
        db.prepare("INSERT OR IGNORE INTO asset_boxes(box_id,asset_id,added_at) VALUES(?,?,?)")?;
    let stamp = now();
    for item in array(&b["assetBoxes"]) {
        let Some(bid) = ids.get(s(&item["boxId"]).trim()) else {
            continue;
        };
        if let Some(aid) = map.resolve(item) {
            links += insert.execute(params![bid, aid, stamp])?;
        } else {
            unmatched += 1;
        }
    }
    let mut shared = 0;
    for item in array(&b["sharedBoxItems"]) {
        if let Some(bid) = ids.get(s(&item["boxId"]).trim()) {
            shared += boxes::add_shared(db, bid, std::slice::from_ref(item))?;
        }
    }
    Ok((links, unmatched, shared))
}

fn restore_outfits(db: &Connection, b: &Value, map: &Lookup) -> Result<usize> {
    let mut count = 0;
    for row in array(&b["outfits"]) {
        let id = s(&row["id"]).trim();
        let name = s(&row["name"]).trim();
        if id.is_empty() || name.is_empty() {
            continue;
        }
        let mut seen = HashSet::new();
        let ids: Vec<_> = array(&row["assetRefs"])
            .iter()
            .filter_map(|v| map.resolve(v))
            .filter(|a| seen.insert(*a))
            .collect();
        storage::save_outfit(
            db,
            &json!({"id":id,"name":name,"asset_ids":ids,
            "avatar_id":map.resolve(&row["avatarRef"]).unwrap_or_default(),"notes":boxes::scrub(s(&row["notes"]))}),
        )?;
        count += 1;
    }
    Ok(count)
}

fn restore_extras(db: &Connection, b: &Value, map: &Lookup) -> Result<(usize, usize)> {
    let mut extras = 0;
    let mut licenses = 0;
    for ex in array(&b["assetExtras"]) {
        let Some(id) = map.resolve(&ex["assetRef"]) else {
            continue;
        };
        let mut patch = json!({"manual_fit":ex["manual_fit"]==true,
            "avatar_compat_tags":array(&ex["avatar_compat_tags"]),"spec_notes":boxes::scrub(s(&ex["spec_notes"]))});
        for key in [
            "release_date",
            "purchase_date",
            "booth_shop_url",
            "polygon_count",
            "material_count",
        ] {
            patch[key] = s(&ex[key]).into();
        }
        // 移行用 meta は許可キーのホワイトリストのみをパッチへ反映する。
        const ALLOWED_META_KEYS: &[&str] = &[
            "release_date",
            "purchase_date",
            "booth_shop_url",
            "polygon_count",
            "material_count",
            "spec_notes",
            "manual_fit",
            "avatar_compat_tags",
            "meta",
        ];
        for (k, v) in ex["meta"].as_object().into_iter().flatten() {
            if ALLOWED_META_KEYS.contains(&k.as_str()) {
                patch[k] = v.clone();
            }
        }
        assets::upsert_extra(db, id, &patch)?;
        extras += 1;
    }
    for lic in array(&b["assetLicenses"]) {
        let Some(id) = map.resolve(&lic["assetRef"]) else {
            continue;
        };
        let mut patch =
            json!({"license_url":s(&lic["license_url"]),"notes":boxes::scrub(s(&lic["notes"]))});
        for key in LICENSE_KEYS {
            let field = s(&lic[key]);
            patch[key] = if field.is_empty() {
                "unknown".into()
            } else {
                field.into()
            };
        }
        assets::upsert_license(db, id, &patch)?;
        licenses += 1;
    }
    Ok((extras, licenses))
}
