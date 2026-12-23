use super::{R18, array, clip, codec, s};
use crate::now;
use anyhow::{Result, ensure};
use rusqlite::{Connection, Row, params};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashSet};

pub(super) const LIMIT: usize = 300;
pub(super) const LINK: &str =
    "INSERT OR IGNORE INTO asset_boxes(box_id,asset_id,added_at) VALUES (?1,?2,?3)";

pub(crate) fn list_boxes(db: &Connection) -> Result<Vec<Value>> {
    let mut q = db.prepare(
        "SELECT b.id, b.name, coalesce(b.icon, ''), b.sort_order, b.ai_hidden, b.is_r18_default, b.updated_at,
                coalesce(ac.cnt, 0), coalesce(sc.cnt, 0)
         FROM boxes b
         LEFT JOIN (SELECT box_id, count(*) AS cnt FROM asset_boxes GROUP BY box_id) ac ON ac.box_id = b.id
         LEFT JOIN (SELECT box_id, count(*) AS cnt FROM shared_box_items GROUP BY box_id) sc ON sc.box_id = b.id
         ORDER BY b.is_r18_default, b.sort_order, b.id",
    )?;
    Ok(q.query_map([],|r|Ok(json!({
        "id":r.get::<_,String>(0)?,"name":r.get::<_,String>(1)?,"icon":r.get::<_,String>(2)?,
        "sortOrder":r.get::<_,i64>(3)?,"aiHidden":r.get::<_,bool>(4)?,"isR18Default":r.get::<_,bool>(5)?,
        "updatedAt":r.get::<_,String>(6)?,"assetCount":r.get::<_,i64>(7)?,"sharedItemCount":r.get::<_,i64>(8)?
    })))?.collect::<rusqlite::Result<_>>()?)
}
pub(super) fn get(db: &Connection, id: &str) -> Result<Value> {
    list_boxes(db)?
        .into_iter()
        .find(|b| b["id"] == id)
        .ok_or_else(|| anyhow::anyhow!("Box not found: {id}"))
}
pub(crate) fn create_box(db: &Connection, name: &str, icon: &str, hidden: bool) -> Result<Value> {
    let (count, order): (usize, i64) = db.query_row(
        "SELECT count(*),coalesce(max(sort_order),0)+1 FROM boxes WHERE is_r18_default=0",
        [],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    ensure!(
        count < LIMIT,
        "通常ボックスは最大{LIMIT}個まで作成できます（R-18ボックスは別枠）"
    );
    let ids = db
        .prepare("SELECT id FROM boxes")?
        .query_map([], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<HashSet<_>>>()?;
    let id = (1..=LIMIT + 50)
        .map(|i| format!("box-{i}"))
        .find(|i| i != R18 && !ids.contains(i))
        .unwrap_or_else(|| format!("box-{}", &uuid::Uuid::new_v4().simple().to_string()[..8]));
    let mut name = clip(name, 40);
    if name.is_empty() {
        name = format!("ボックス {}", count + 1);
    }
    db.execute("INSERT INTO boxes(id,name,icon,sort_order,ai_hidden,is_r18_default,updated_at) VALUES (?,?,?,?,?,0,?)",
        params![id,name,clip(icon,8),order,hidden,now()])?;
    get(db, &id)
}

fn shared_row(row: &Row<'_>) -> rusqlite::Result<Value> {
    let string = |i: usize| {
        row.get::<_, Option<String>>(i)
            .map(Option::unwrap_or_default)
    };
    let list = |i| -> rusqlite::Result<Vec<String>> {
        Ok(serde_json::from_str(&string(i)?).unwrap_or_default())
    };
    Ok(
        json!({"id":row.get::<_,i64>(0)?,"boxId":string(1)?,"name":string(2)?,
        "creator":string(3)?,"assetType":string(4)?,"category":string(5)?,"boothItemId":row.get::<_,Option<i64>>(6)?,
        "boothUrl":string(7)?,"tags":list(8)?,"supportedAvatars":list(9)?,"memo":string(10)?,"addedAt":string(11)?}),
    )
}
pub(super) fn shared(db: &Connection, bid: Option<&str>) -> Result<Vec<Value>> {
    let mut q=db.prepare("SELECT id,box_id,name,creator,asset_type,category,booth_item_id,booth_url,tags_json,supported_avatars_json,memo,added_at FROM shared_box_items
        WHERE (?1 IS NULL OR box_id=?1) ORDER BY id")?;
    Ok(q.query_map([bid], shared_row)?
        .collect::<rusqlite::Result<_>>()?)
}
pub(crate) fn list_shared(db: &Connection) -> Result<Vec<Value>> {
    shared(db, None)
}
pub(crate) fn add_shared(db: &Connection, bid: &str, items: &[Value]) -> Result<usize> {
    ensure!(
        db.query_row(
            "SELECT EXISTS(SELECT 1 FROM boxes WHERE id=?)",
            [bid],
            |r| r.get::<_, bool>(0)
        )?,
        "Box not found: {bid}"
    );
    let mut q=db.prepare("INSERT INTO shared_box_items(box_id,name,creator,asset_type,category,booth_item_id,booth_url,tags_json,supported_avatars_json,memo,added_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)")?;
    let at = now();
    let mut count = 0;
    for it in items {
        let text = |key: &str, n| clip(s(&it[key]), n);
        let name = text("name", 200);
        if name.is_empty() {
            continue;
        }
        let id = codec::booth_id(&it["boothItemId"]);
        let mut link = codec::url(&text("boothUrl", 300));
        if link.is_empty()
            && let Some(id) = id
        {
            link = codec::canonical(id);
        }
        let list = |key: &str, n| {
            serde_json::to_string(
                &array(&it[key])
                    .iter()
                    .map(|v| clip(s(v), n))
                    .filter(|t| !t.is_empty())
                    .take(30)
                    .collect::<Vec<_>>(),
            )
        };
        count += q.execute(params![
            bid,
            name,
            text("creator", 120),
            text("assetType", 40),
            text("category", 80),
            id,
            link,
            list("tags", 50)?,
            list("supportedAvatars", 80)?,
            codec::scrub(&text("memo", 500)),
            at
        ])?;
    }
    Ok(count)
}

#[derive(Default)]
pub(crate) struct Links {
    pub boxes: BTreeMap<String, Vec<String>>,
    pub times: BTreeMap<String, BTreeMap<String, String>>,
}
pub(super) fn links(db: &Connection) -> Result<Links> {
    let mut links = Links::default();
    let mut q=db.prepare("SELECT ab.asset_id,ab.box_id,ab.added_at FROM asset_boxes ab JOIN boxes b ON b.id=ab.box_id ORDER BY b.sort_order,ab.box_id")?;
    let mut rows = q.query([])?;
    while let Some(row) = rows.next()? {
        let aid: String = row.get(0)?;
        let bid: String = row.get(1)?;
        links
            .boxes
            .entry(aid.clone())
            .or_default()
            .push(bid.clone());
        links.times.entry(bid).or_default().insert(aid, row.get(2)?);
    }
    Ok(links)
}
