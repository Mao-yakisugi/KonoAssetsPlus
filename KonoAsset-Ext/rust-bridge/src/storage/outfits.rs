use super::text;
use anyhow::{Result, ensure};
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

fn clean_ids(value: &Value) -> Vec<String> {
    value
        .as_array()
        .into_iter()
        .flatten()
        .map(|v| match v {
            Value::Null => "None".to_string(),
            Value::Bool(false) => "False".to_string(),
            _ => text(v).trim().to_owned(),
        })
        .filter(|id| !id.is_empty())
        .collect()
}

fn deserialize(row: &Row<'_>) -> rusqlite::Result<Value> {
    let raw = row
        .get::<_, Option<String>>("asset_ids")?
        .unwrap_or_default();
    let ids = clean_ids(&serde_json::from_str(&raw).unwrap_or(Value::Null));
    Ok(json!({
        "id":row.get::<_,String>("id")?, "name":row.get::<_,String>("name")?,
        "avatar_id":row.get::<_,Option<String>>("avatar_id")?,
        "asset_ids":ids,"notes":row.get::<_,Option<String>>("notes")?,
        "updated_at":row.get::<_,String>("updated_at")?
    }))
}

pub(super) fn get(db: &Connection, id: &str) -> Result<Option<Value>> {
    Ok(db
        .query_row("SELECT * FROM outfits WHERE id=?", [id], deserialize)
        .optional()?)
}

pub(crate) fn list_outfits(db: &Connection) -> Result<Vec<Value>> {
    let mut stmt = db.prepare("SELECT * FROM outfits ORDER BY updated_at DESC")?;
    Ok(stmt
        .query_map([], deserialize)?
        .collect::<rusqlite::Result<_>>()?)
}

pub(crate) fn save_outfit(db: &Connection, outfit: &Value) -> Result<Value> {
    let name = text(&outfit["name"]);
    ensure!(!name.trim().is_empty(), "コーデ名を入力してください");
    let mut id = text(&outfit["id"]).trim().to_string();
    if id.is_empty() {
        id = format!("outfit-{}", &Uuid::new_v4().simple().to_string()[..10]);
    }
    let mut avatar = text(&outfit["avatarId"]);
    if avatar.is_empty() {
        avatar = text(&outfit["avatar_id"]);
    }
    let ids = clean_ids(outfit.get("assetIds").unwrap_or(&outfit["asset_ids"]));
    let notes = text(&outfit["notes"]);
    Ok(db.query_row(
        "INSERT INTO outfits (id,name,avatar_id,asset_ids,notes,updated_at) VALUES (?,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET name=excluded.name,avatar_id=excluded.avatar_id,
            asset_ids=excluded.asset_ids,notes=excluded.notes,updated_at=excluded.updated_at
         RETURNING *",
        params![
            id,
            name.trim(),
            avatar.trim(),
            serde_json::to_string(&ids)?,
            notes.trim(),
            crate::now()
        ],
        deserialize,
    )?)
}

pub(crate) fn credits(outfit: &Value, assets: Vec<Value>) -> Value {
    let by_id: HashMap<_, _> = assets
        .iter()
        .filter_map(|a| Some((a["id"].as_str()?, a)))
        .collect();
    let mut seen = HashSet::new();
    let name = outfit["name"]
        .as_str()
        .filter(|s| !s.is_empty())
        .unwrap_or("コーデ");
    let mut markdown = format!("# {name} 使用アセット一覧\n\n");
    if let Some(notes) = outfit["notes"].as_str().filter(|s| !s.is_empty()) {
        markdown.push_str(&format!("メモ: {notes}\n\n"));
    }
    let mut warnings = Vec::new();
    let mut items = Vec::new();
    let ids = std::iter::once(&outfit["avatar_id"])
        .chain(outfit["asset_ids"].as_array().into_iter().flatten());
    for id in ids.filter_map(Value::as_str).filter(|id| seen.insert(*id)) {
        let Some(a) = by_id.get(id) else { continue };
        let desc = &a["description"];
        let name = desc["name"]
            .as_str()
            .filter(|s| !s.is_empty())
            .unwrap_or(id);
        let creator = text(&desc["creator"]);
        let mut url = text(&a["extra"]["booth_shop_url"]);
        if url.is_empty() && (desc["boothItemId"].is_i64() || desc["boothItemId"].is_u64()) {
            url = format!("https://booth.pm/ja/items/{}", desc["boothItemId"]);
        }
        let role = if a["assetType"] == "Avatar" {
            "素体アバター"
        } else {
            a["category"]
                .as_str()
                .filter(|s| !s.is_empty())
                .or_else(|| a["assetType"].as_str())
                .unwrap_or_default()
        };
        let label = if url.is_empty() {
            name.to_owned()
        } else {
            format!("[{name}]({url})")
        };
        markdown.push_str(&format!("- {label} / {creator} （{role}）"));
        let mut alerts = Vec::new();
        for (key, value, label) in [
            ("require_credit", "required", "クレジット必須"),
            ("allow_commercial", "ng", "商用NG"),
            ("allow_modify", "ng", "改変NG"),
        ] {
            if a["license"][key] == value {
                alerts.push(label);
            }
        }
        if !alerts.is_empty() {
            let message = alerts.join(", ");
            warnings.push(format!("{name}: {message}"));
            markdown.push_str(&format!("  ※{message}"));
        }
        markdown.push('\n');
        items.push(
            json!({"id":id,"name":name,"creator":creator,"role":role,"url":url,"warnings":alerts}),
        );
    }
    json!({"outfitId":outfit["id"],"outfitName":outfit["name"],"itemCount":items.len(),
        "warnings":warnings,"markdown":markdown,"items":items})
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn upsert_and_credits() -> Result<()> {
        let db = crate::db::open(std::path::Path::new(":memory:"))?;
        let mut data =
            json!({"name":" コーデ ", "avatarId":"a", "assetIds":[" b ","","a","b","unknown"]});
        let saved = save_outfit(&db, &data)?;
        assert!(saved["id"].as_str().unwrap().starts_with("outfit-"));
        data["id"] = saved["id"].clone();
        data["notes"] = json!(" メモ ");
        let saved = save_outfit(&db, &data)?;
        assert_eq!(list_outfits(&db)?, vec![saved.clone()]);
        let result = credits(
            &saved,
            vec![
                json!({"id":"b","assetType":"AvatarWearable","category":"服","license":{"allow_modify":"ng","allow_commercial":"ng","require_credit":"required"}}),
                json!({"id":"a","assetType":"Avatar","description":{"name":"A","boothItemId":123,"creator":"作者"}}),
            ],
        );
        assert_eq!(
            result["markdown"],
            "# コーデ 使用アセット一覧\n\nメモ: メモ\n\n- [A](https://booth.pm/ja/items/123) / 作者 （素体アバター）\n- b /  （服）  ※クレジット必須, 商用NG, 改変NG\n"
        );
        assert_eq!(
            result["warnings"],
            json!(["b: クレジット必須, 商用NG, 改変NG"])
        );
        Ok(())
    }
}
