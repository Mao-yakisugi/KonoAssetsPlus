//! ボックスとアセットの所属を管理し、リクエストごとに一括で確定する。
mod codec;
pub(crate) mod filter;
mod sharing;
mod storage;
#[cfg(test)]
mod tests;
use crate::{Context, assets, now, percent_decode};
use anyhow::{Result, ensure};
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use std::collections::HashSet;
use storage::{LIMIT, LINK};
pub(crate) use storage::{add_shared, create_box, list_boxes, list_shared};

pub(crate) use filter::Filter;
pub(crate) fn visible_assets(ctx: &Context) -> Result<Vec<Value>> {
    // 保護判定と Unity への送信には同じ読み取り結果を使う。
    let mut lib = filter::Library::from_assets(ctx, assets::list_enriched_assets(ctx)?)?;
    lib.assets.retain(|a| !lib.sensitive.contains(s(&a["id"])));
    Ok(lib.assets)
}

pub(crate) fn sensitive_ids(ctx: &Context) -> Result<std::collections::BTreeSet<String>> {
    Ok(filter::Library::read(ctx)?.sensitive)
}

pub(crate) const R18: &str = "box-10";
type Reply = (u16, Value);
fn s(v: &Value) -> &str {
    v.as_str().unwrap_or_default()
}
fn array(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}
fn flag(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(x) => *x,
        Value::Number(n) => n.as_f64() != Some(0.),
        Value::String(x) => !x.is_empty(),
        Value::Array(a) => !a.is_empty(),
        Value::Object(o) => !o.is_empty(),
    }
}
fn clip(text: &str, n: usize) -> String {
    text.trim().chars().take(n).collect()
}
pub(crate) fn scrub(text: &str) -> String {
    codec::scrub(text)
}
fn ids(v: &Value) -> Vec<&str> {
    array(v)
        .iter()
        .map(|x| s(x).trim())
        .filter(|x| !x.is_empty())
        .collect()
}
fn success(data: Value) -> Reply {
    (200, data)
}
fn missing(msg: String) -> Reply {
    (404, json!({"error":msg}))
}

pub(crate) fn route(
    ctx: &Context,
    path: &str,
    _query: &str,
    body: Option<&Value>,
) -> Result<Option<Reply>> {
    let Some(body) = body else {
        return if path == "/api/boxes" {
            Ok(Some(success(filter::list(ctx)?)))
        } else {
            Ok(None)
        };
    };
    let parts: Vec<_> = path.trim_end_matches('/').split('/').collect();
    if !matches!(
        parts.as_slice(),
        ["", "api", "boxes", ..] | ["", "api", "assets", _, "boxes" | "sensitive"]
    ) {
        return Ok(None);
    }
    let tx = ctx.conn()?.unchecked_transaction()?;
    let reply = match parts.as_slice() {
        ["", "api", "assets", aid, action] => {
            asset_action(&tx, percent_decode(aid).trim(), action, body)?
        }
        ["", "api", "boxes"] | ["", "api", "boxes", "create"] => {
            let b = create_box(
                &tx,
                s(&body["name"]),
                s(&body["icon"]),
                flag(&body["aiHidden"]),
            )?;
            let count: usize = tx.query_row(
                "SELECT count(*) FROM boxes WHERE is_r18_default=0",
                [],
                |r| r.get(0),
            )?;
            success(json!({"ok":true,"box":b,"normalBoxCount":count,"maxNormalBoxes":LIMIT}))
        }
        ["", "api", "boxes", "move"] => move_assets(&tx, body)?,
        ["", "api", "boxes", "import-share"] => sharing::import(ctx, body, false)?,
        ["", "api", "boxes", "import-share", "preview"] => sharing::import(ctx, body, true)?,
        ["", "api", "boxes", id, action @ ..] => {
            let Some(res) = box_action(ctx, percent_decode(id).trim(), action, body)? else {
                return Ok(None);
            };
            res
        }
        _ => return Ok(None),
    };
    if reply.0 == 200 {
        tx.commit()?;
    }
    Ok(Some(reply))
}

fn asset_action(db: &Connection, aid: &str, action: &str, b: &Value) -> Result<Reply> {
    ensure!(!aid.is_empty(), "asset_id is required");
    if action == "sensitive" {
        let mut patch = json!({});
        if b.get("override").is_some() {
            ensure!(
                s(&b["override"]).trim().eq_ignore_ascii_case("force_hide"),
                "非表示の解除はできません"
            );
            patch["sensitive_override"] = json!("force_hide");
        }
        if b.get("isAdult").is_some() {
            ensure!(flag(&b["isAdult"]), "年齢制限の解除はできません");
            patch["is_adult"] = json!(true);
        }
        let extra = assets::upsert_extra(db, aid, &patch)?;
        return Ok(success(json!({"ok":true,"assetId":aid,"extra":extra})));
    }
    let boxes = list_boxes(db)?;
    let mut seen = HashSet::new();
    let mut kept: Vec<_> = ids(&b["boxIds"])
        .into_iter()
        .filter(|id| seen.insert(*id) && boxes.iter().any(|i| i["id"] == *id))
        .collect();
    // 通常ボックスの入れ替えで既存の保護区分を外さない。
    let protected = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM asset_boxes WHERE asset_id=? AND box_id=?)",
        [aid, R18],
        |r| r.get::<_, bool>(0),
    )?;
    if protected && !kept.contains(&R18) {
        kept.push(R18);
    }
    db.execute("DELETE FROM asset_boxes WHERE asset_id=?", [aid])?;
    let at = now();
    let mut q = db.prepare(LINK)?;
    for bid in &kept {
        q.execute(params![bid, aid, at])?;
    }
    Ok(success(json!({"ok":true,"assetId":aid,"boxIds":kept})))
}

fn move_assets(db: &Connection, b: &Value) -> Result<Reply> {
    let dst = s(&b["toBoxId"]).trim();
    let src = s(&b["fromBoxId"]).trim();
    let src = if src.is_empty() { "all" } else { src };
    let boxes = list_boxes(db)?;
    if !boxes.iter().any(|i| i["id"] == dst) {
        return Ok(missing(format!("'Destination box not found: {dst}'")));
    }
    if src != "all" && !boxes.iter().any(|i| i["id"] == src) {
        return Ok(missing(format!("'Source box not found: {src}'")));
    }
    ensure!(src != R18 || src == dst, "年齢制限の解除はできません");
    let ids = ids(&b["assetIds"]);
    let at = now();
    let mut add = db.prepare(LINK)?;
    let mut delete=db.prepare("DELETE FROM asset_boxes WHERE asset_id=?1 AND box_id!=?2 AND box_id!=?3 AND (?4='all' OR box_id=?4)")?;
    for aid in &ids {
        delete.execute([*aid, dst, R18, src])?;
        add.execute(params![dst, aid, at])?;
    }
    Ok(success(
        json!({"ok":true,"fromBoxId":src,"toBoxId":dst,"movedCount":ids.len()}),
    ))
}

fn box_action(ctx: &Context, id: &str, action: &[&str], body: &Value) -> Result<Option<Reply>> {
    let db = ctx.conn()?;
    if let ["shared-items", item, "delete"] = action {
        let item = item
            .parse::<i64>()
            .map_err(|_| anyhow::anyhow!("invalid literal for int() with base 10: '{item}'"))?;
        let deleted = db.execute(
            "DELETE FROM shared_box_items WHERE box_id=? AND id=?",
            params![id, item],
        )?;
        return Ok(Some(success(
            json!({"ok":deleted>0,"boxId":id,"itemId":item}),
        )));
    }
    let Some(b) = list_boxes(db)?.into_iter().find(|b| b["id"] == id) else {
        let msg = format!("Box not found: {id}");
        return Ok(Some(missing(
            if matches!(action, ["delete" | "clear"] | ["assets", _]) {
                format!("'{msg}'")
            } else {
                msg
            },
        )));
    };
    let protected = id == R18 || flag(&b["isR18Default"]);
    let response = match action {
        [] => {
            let mut name = clip(s(&body["name"]), 40);
            if name.is_empty() {
                name = s(&b["name"]).into();
            }
            let icon = body["icon"].as_str().unwrap_or_else(|| s(&b["icon"]));
            let hidden = protected
                || body
                    .get("aiHidden")
                    .map(flag)
                    .unwrap_or_else(|| flag(&b["aiHidden"]));
            db.execute(
                "UPDATE boxes SET name=?,icon=?,ai_hidden=?,updated_at=? WHERE id=?",
                params![name, clip(icon, 8), hidden, now(), id],
            )?;
            let mut updated = storage::get(db, id)?;
            // Python 版の更新応答は所持アセットだけを集計する。
            updated["sharedItemCount"] = json!(0);
            json!({"ok":true,"box":updated})
        }
        ["delete"] => {
            ensure!(!protected, "R-18ボックスは完全別枠のため削除できません");
            let links = db.execute("DELETE FROM asset_boxes WHERE box_id=?", [id])?;
            let items = db.execute("DELETE FROM shared_box_items WHERE box_id=?", [id])?;
            db.execute("DELETE FROM boxes WHERE id=?", [id])?;
            json!({"ok":true,"boxId":id,"removedLinks":links,"removedSharedItems":items})
        }
        ["clear"] => {
            ensure!(!protected, "年齢制限の解除はできません");
            let removed = db.execute("DELETE FROM asset_boxes WHERE box_id=?", [id])?;
            json!({"ok":true,"boxId":id,"removedCount":removed})
        }
        ["assets", op @ ("add" | "remove")] => {
            let aids = ids(&body["assetIds"]);
            let mut count = 0;
            let key = if *op == "add" {
                let at = now();
                let mut q = db.prepare(LINK)?;
                for aid in &aids {
                    count += q.execute(params![id, aid, at])?;
                }
                "addedCount"
            } else {
                ensure!(!protected, "年齢制限の解除はできません");
                let mut q = db.prepare("DELETE FROM asset_boxes WHERE box_id=? AND asset_id=?")?;
                for aid in &aids {
                    count += q.execute([id, *aid])?;
                }
                "removedCount"
            };
            json!({"ok":true,"boxId":id,(key):count,"requestedCount":aids.len()})
        }
        ["share"] => {
            if protected || flag(&b["aiHidden"]) {
                return Ok(Some((
                    400,
                    json!({"error":"R-18 / 非公開ボックスの共有には確認が必要です","requiresR18Confirm":true}),
                )));
            }
            sharing::export(ctx, &b, flag(&body["includeMemo"]))?
        }
        ["shared-items", "rematch"] => sharing::rematch(ctx, id)?,
        _ => return Ok(None),
    };
    Ok(Some(success(response)))
}
