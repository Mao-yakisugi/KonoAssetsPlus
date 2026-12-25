use super::{
    R18, Reply, add_shared, codec, create_box,
    filter::{Library, metadata},
    flag, missing, s, scrub,
    storage::{self, LINK},
    success,
};
use crate::{Context, now};
use anyhow::{Result, ensure};
use regex::Regex;
use rusqlite::params;
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    sync::LazyLock,
};

fn key(v: &Value) -> (String, String) {
    (
        s(&v["name"]).trim().to_lowercase(),
        s(&v["creator"]).trim().to_lowercase(),
    )
}
struct Index<'a> {
    booth: HashMap<i64, &'a Value>,
    names: HashMap<(String, String), &'a Value>,
}
impl<'a> Index<'a> {
    fn new(lib: &'a Library) -> Self {
        let mut index = Self {
            booth: HashMap::new(),
            names: HashMap::new(),
        };
        for a in &lib.assets {
            let desc = &a["description"];
            if let Some(id) = codec::booth_id(&desc["boothItemId"]) {
                index.booth.entry(id).or_insert(a);
            }
            if !s(&desc["name"]).trim().is_empty() {
                index.names.entry(key(desc)).or_insert(a);
            }
        }
        index
    }
    fn find(&self, item: &Value) -> Option<&Value> {
        codec::booth_id(&item["boothItemId"])
            .and_then(|id| self.booth.get(&id))
            .or_else(|| self.names.get(&key(item)))
            .copied()
    }
}

pub(super) fn import(ctx: &Context, body: &Value, preview: bool) -> Result<Reply> {
    let input = codec::parse(body)?;
    let db = ctx.conn()?;
    let lib = Library::read(ctx)?;
    let index = Index::new(&lib);
    let mut seen = HashSet::new();
    let mut matched = Vec::new();
    let mut unmatched = Vec::new();
    for it in input.items {
        ensure!(
            !lib.filter.sensitive(&it),
            "制限対象の共有データは取り込めません"
        );
        if let Some(asset) = index.find(&it) {
            let aid = s(&asset["id"]);
            ensure!(
                !lib.restricted.contains(aid),
                "制限対象の共有データは取り込めません"
            );
            if aid.is_empty() || !seen.insert(aid) {
                continue;
            }
            let desc = &asset["description"];
            let field = |k: &str| if flag(&desc[k]) { &desc[k] } else { &it[k] };
            matched.push(json!({"assetId":aid,"name":field("name"),"creator":field("creator"),"boothItemId":field("boothItemId")}));
        } else {
            unmatched.push(it);
        }
    }
    if preview {
        return Ok(success(
            json!({"ok":true,"sourceKind":input.kind,"suggestedName":input.name,"suggestedIcon":input.icon,
            "totalCount":matched.len()+unmatched.len(),"matchedCount":matched.len(),"unmatchedCount":unmatched.len(),
            "matchedItems":matched,"unmatchedItems":unmatched}),
        ));
    }
    let target = s(&body["targetBoxId"]).trim();
    let merged = !target.is_empty();
    let bid = if merged {
        if !lib.boxes.iter().any(|b| b["id"] == target) {
            return Ok(missing(format!("Target box not found: {target}")));
        }
        ensure!(target != R18, "制限対象のボックスには取り込めません");
        target.to_owned()
    } else {
        let name = body["name"]
            .as_str()
            .filter(|x| !x.is_empty())
            .unwrap_or(&input.name);
        let icon = body["icon"]
            .as_str()
            .filter(|x| !x.is_empty())
            .unwrap_or(&input.icon);
        let b = create_box(
            db,
            name,
            icon,
            body.get("aiHidden").map(flag).unwrap_or(input.hidden),
        )?;
        s(&b["id"]).to_owned()
    };
    let at = now();
    let mut q = db.prepare(LINK)?;
    for it in &matched {
        q.execute(params![bid, s(&it["assetId"]), at])?;
    }
    if !unmatched.is_empty() {
        add_shared(db, &bid, &unmatched)?;
    }
    let items = storage::shared(db, Some(&bid))?
        .into_iter()
        .filter(|it| !lib.filter.sensitive(it))
        .collect::<Vec<_>>();
    Ok(success(
        json!({"ok":true,"sourceKind":input.kind,"mergedIntoExisting":merged,"box":storage::get(db,&bid)?,
        "matchedCount":matched.len(),"unmatchedCount":unmatched.len(),"unmatchedItems":items}),
    ))
}

pub(super) fn rematch(ctx: &Context, bid: &str) -> Result<Value> {
    let lib = Library::read(ctx)?;
    let db = ctx.conn()?;
    let index = Index::new(&lib);
    let mut promoted = 0;
    let at = now();
    let mut q = db.prepare(LINK)?;
    let items = storage::shared(db, Some(bid))?;
    for it in &items {
        if let Some(a) = index.find(it) {
            let aid = s(&a["id"]);
            if lib.restricted.contains(aid) || lib.filter.sensitive(it) || aid.is_empty() {
                continue;
            }
            q.execute(params![bid, aid, at])?;
            promoted += db.execute(
                "DELETE FROM shared_box_items WHERE box_id=? AND id=?",
                params![bid, it["id"].as_i64()],
            )?;
        }
    }
    Ok(
        json!({"ok":true,"boxId":bid,"promotedCount":promoted,"remainingCount":items.len()-promoted}),
    )
}

fn shop_url(a: &Value) -> String {
    static SHOP: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"https?://[a-zA-Z0-9-]+\.booth\.pm/(?:[a-z]{2}/)?items/\d+")
            .expect("valid SHOP regex literal")
    });
    let link = codec::url(s(&a["extra"]["booth_shop_url"]));
    if !link.is_empty() {
        return link;
    }
    let desc = &a["description"];
    if let Some(m) = SHOP.find(s(&desc["memo"])) {
        return m.as_str().to_owned();
    }
    desc["boothItemId"]
        .as_i64()
        .map(codec::canonical)
        .unwrap_or_default()
}
pub(super) fn export(ctx: &Context, b: &Value, include_memo: bool) -> Result<Value> {
    let db = ctx.conn()?;
    let lib = Library::read(ctx)?;
    let bid = s(&b["id"]);
    let assets: HashMap<_, _> = lib.assets.iter().map(|a| (s(&a["id"]), a)).collect();
    let mut items = Vec::new();
    let mut excluded = 0;
    let mut q = db.prepare(
        "SELECT asset_id,added_at FROM asset_boxes WHERE box_id=? ORDER BY added_at DESC",
    )?;
    let mut rows = q.query([bid])?;
    while let Some(row) = rows.next()? {
        let aid: String = row.get(0)?;
        let Some(a) = assets.get(aid.as_str()) else {
            continue;
        };
        if lib.sensitive.contains(&aid) {
            excluded += 1;
            continue;
        }
        let mut it = metadata(a);
        if let Some(fields) = it.as_object_mut() {
            fields.remove("dependencies");
            fields.remove("createdAt");
        }
        it["addedAt"] = json!(row.get::<_, String>(1)?);
        it["boothShopUrl"] = json!(shop_url(a));
        if include_memo {
            it["memo"] = json!(scrub(s(&a["description"]["memo"])));
        }
        items.push(it);
    }
    for mut it in storage::shared(db, Some(bid))? {
        if lib.filter.sensitive(&it) {
            excluded += 1;
            continue;
        }
        let memo = scrub(s(&it["memo"]));
        if let Some(fields) = it.as_object_mut() {
            fields.remove("boxId");
            fields.remove("id");
            fields.remove("memo");
        }
        if include_memo && !memo.is_empty() {
            it["memo"] = json!(memo);
        }
        it["boothUrl"] = json!(codec::url(s(&it["boothUrl"])));
        it["publishedAt"] = Value::Null;
        it["boothShopUrl"] = json!("");
        items.push(it);
    }
    let name = s(&b["name"]);
    let icon = s(&b["icon"]);
    let count = items.len();
    let code = codec::encode(b, &items, false)?;
    let compact = codec::encode(b, &items, true)?;
    let mut text = format!("{icon} {name}（{count}件・アセット本体データなし）");
    for (i, it) in items.iter().enumerate() {
        text.push_str(&format!("\n{}. {}", i + 1, s(&it["name"])));
        if !s(&it["creator"]).is_empty() {
            text.push_str(" / ");
            text.push_str(s(&it["creator"]));
        }
        if !s(&it["boothUrl"]).is_empty() {
            text.push(' ');
            text.push_str(s(&it["boothUrl"]));
        }
    }
    let payload = json!({"schema":"konoasset-box","format":"konoasset-plus-box-share-v1","version":1,"exportedAt":now(),
        "includesAssetFiles":false,"box":{"name":name,"icon":icon,"isR18":false},"itemCount":count,"items":items});
    let prefix = if icon.is_empty() {
        String::new()
    } else {
        format!("{icon} ")
    };
    let msg = format!("{prefix}{name}（{count}件・標準・詳細入り・本体データなし）\n{code}");
    let short = format!("{prefix}{name}（{count}件・超短縮・BOOTH ID・本体データなし）\n{compact}");
    let len = msg.chars().count();
    let short_len = short.chars().count();
    let mode = if len <= 2000 {
        "code"
    } else if short_len <= 2000 {
        "compact_code"
    } else {
        "file"
    };
    Ok(
        json!({"ok":true,"shareJson":serde_json::to_string_pretty(&payload)?,"payload":payload,"shareText":text,
        "shareCode":code,"discordMessage":msg,"codeLength":code.len(),"messageLength":len,"discordFits":len<=2000,"discordLimit":2000,
        "compactShareCode":compact,"compactDiscordMessage":short,"compactCodeLength":compact.len(),"compactMessageLength":short_len,
        "compactDiscordFits":short_len<=2000,"recommendedShareMode":mode,"itemCount":count,"excludedSensitiveCount":excluded}),
    )
}
