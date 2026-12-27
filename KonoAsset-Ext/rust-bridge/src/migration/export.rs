use super::{FORMAT, Lookup, SAFE, array, object, s, state};
use crate::{Context, VERSION, boxes, now, storage};
use anyhow::Result;
use rusqlite::Connection;
use serde_json::{Value, json};
use std::collections::BTreeMap;

pub(super) fn bundle(ctx: &Context, lookup: &Lookup, prefs: &Value) -> Result<Value> {
    #[cfg(test)]
    crate::library_io::pause_for_test("export");
    let db = ctx.conn()?;
    let mut config = json!({});
    for &key in SAFE {
        if let Some(value) = ctx.config.get(key) {
            config[key] = value.clone();
        }
    }
    let (boxes, links) = export_boxes(db, lookup)?;
    let shared = export_shared(db)?;
    let outfits = storage::list_outfits(db)?
        .into_iter()
        .map(|o| {
            let id = s(&o["avatar_id"]).trim();
            let avatar = (!id.is_empty()).then(|| lookup.reference(id));
            let refs: Vec<_> = array(&o["asset_ids"])
                .iter()
                .map(|id| lookup.reference(s(id)))
                .collect();
            json!({"id":o["id"],"name":o["name"],"avatarRef":avatar,"assetRefs":refs,
            "notes":boxes::scrub(s(&o["notes"]))})
        })
        .collect::<Vec<_>>();
    let mut out = json!({
        "format":FORMAT,"version":1,"appVersion":VERSION,"exportedAt":now(),
        "includesAssetFiles":false,"config":config,
        "plugins":state::export_plugins(ctx)?,"clientPrefs":object(prefs)
    });
    out["boxes"] = boxes.into();
    out["assetBoxes"] = links.into();
    out["sharedBoxItems"] = shared.into();
    out["outfits"] = outfits.into();
    out["assetExtras"] = extras(db, lookup)?.into();
    out["assetLicenses"] = licenses(db, lookup)?.into();
    state::redact(&mut out, &ctx.config);
    // 秘密情報を含まないことを示す書式上の必須フラグ。
    out["includesSecrets"] = Value::Bool(false);
    Ok(out)
}

fn export_boxes(db: &Connection, lookup: &Lookup) -> Result<(Vec<Value>, Vec<Value>)> {
    let mut boxes = boxes::list_boxes(db)?;
    let mut links = vec![];
    let mut query = db.prepare(
        "SELECT asset_id,added_at FROM asset_boxes WHERE box_id=? ORDER BY added_at DESC",
    )?;
    for bx in &mut boxes {
        if let Some(obj) = bx.as_object_mut() {
            obj.retain(|k, _| {
                matches!(
                    k.as_str(),
                    "id" | "name" | "icon" | "sortOrder" | "aiHidden" | "isR18Default"
                )
            });
        }
        let mut rows = query.query([s(&bx["id"])])?;
        while let Some(row) = rows.next()? {
            let mut item = lookup.reference(&row.get::<_, String>(0)?);
            item["boxId"] = bx["id"].clone();
            item["boxName"] = bx["name"].clone();
            item["addedAt"] = row.get::<_, String>(1)?.into();
            links.push(item);
        }
    }
    Ok((boxes, links))
}

fn export_shared(db: &Connection) -> Result<Vec<Value>> {
    // Python 版は共有項目の最初の出現順でボックスごとにまとめる。
    let mut order = BTreeMap::new();
    let mut shared = boxes::list_shared(db)?;
    for (n, item) in shared.iter_mut().enumerate() {
        order.entry(s(&item["boxId"]).to_owned()).or_insert(n);
        if let Some(obj) = item.as_object_mut() {
            obj.remove("id");
        }
        item["memo"] = boxes::scrub(s(&item["memo"])).into();
    }
    shared.sort_by_key(|v| order[s(&v["boxId"])]);
    Ok(shared)
}

fn extras(db: &Connection, lookup: &Lookup) -> Result<Vec<Value>> {
    let mut q = db.prepare("SELECT * FROM asset_extras")?;
    let rows = q.query_map([], |r| {
        let text = |k: &str| r.get::<_, Option<String>>(k).map(Option::unwrap_or_default);
        let parse = |k: &str| -> rusqlite::Result<Value> {
            Ok(serde_json::from_str(&text(k)?).unwrap_or(Value::Null))
        };
        Ok(json!({"assetRef":lookup.reference(&text("asset_id")?),
            "release_date":text("release_date")?,"purchase_date":text("purchase_date")?,
            "booth_shop_url":text("booth_shop_url")?,"manual_fit":r.get::<_,bool>("manual_fit")?,
            "avatar_compat_tags":array(&parse("avatar_compat_tags")?),
            "polygon_count":text("polygon_count")?,"material_count":text("material_count")?,
            "spec_notes":boxes::scrub(&text("spec_notes")?),"meta":object(&parse("meta_json")?)
        }))
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

fn licenses(db: &Connection, lookup: &Lookup) -> Result<Vec<Value>> {
    let mut q = db.prepare("SELECT * FROM asset_licenses")?;
    let rows = q.query_map([], |r| {
        let text = |k: &str| r.get::<_, Option<String>>(k).map(Option::unwrap_or_default);
        let mut item = json!({"assetRef":lookup.reference(&text("asset_id")?),
            "license_url":text("license_url")?,"notes":boxes::scrub(&text("notes")?)});
        for key in super::import::LICENSE_KEYS {
            let field = text(key)?;
            item[key] = if field.is_empty() {
                "unknown".into()
            } else {
                field.into()
            };
        }
        Ok(item)
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}
