use super::*;
use regex::Regex;
use sha2::{Digest, Sha256};
use std::sync::LazyLock;

pub(super) fn list_checks(db: &Connection) -> Result<Vec<Value>> {
    list(
        db,
        "SELECT * FROM booth_update_checks ORDER BY has_update DESC,last_checked_at DESC",
    )
}

fn specs(text: &str) -> (String, String) {
    static POLY: LazyLock<[Regex; 3]> = LazyLock::new(|| {
        [
            r"(?i)(?:ポリゴン数|総ポリゴン数|全体ポリゴン数|Polygons?|Tris|Triangles)\s*[:：≒≈約]?\s*[△▲]?\s*([0-9][0-9,]{2,9})",
            r"[△▲]\s*([0-9][0-9,]{2,9})",
            r"(?i)([0-9][0-9,]{2,9})\s*(?:ポリゴン|ポリ|tris|triangles|polygons)\b",
        ]
        .map(|s| Regex::new(s).expect("static polygon spec regex must be valid"))
    });
    static MAT: LazyLock<[Regex; 2]> = LazyLock::new(|| {
        [
            r"(?i)(?:マテリアル数?|Materials?)\s*[:：]?\s*(\d{1,3})",
            r"(?i)(\d{1,3})\s*(?:マテリアル|materials)\b",
        ]
        .map(|s| Regex::new(s).expect("static material spec regex must be valid"))
    });
    let polygon = POLY
        .iter()
        .find_map(|re| {
            let n = re.captures(text)?[1].replace(',', "").parse::<u64>().ok()?;
            if n < 100 {
                return None;
            }
            let mut s = n.to_string();
            for i in (1..s.len()).rev().skip(2).step_by(3) {
                s.insert(i, ',');
            }
            Some(s)
        })
        .unwrap_or_default();
    let material = MAT
        .iter()
        .find_map(|re| Some(re.captures(text)?[1].to_owned()))
        .unwrap_or_default();
    (polygon, material)
}

struct Snapshot {
    title: String,
    price: String,
    description: String,
    variations: String,
    signature: String,
}
impl Snapshot {
    fn new(raw: &Value) -> Self {
        let title = field(raw, "name");
        let price = field(raw, "price");
        let description = string(&raw["description"]).to_owned();
        let variations = values(&raw["variations"])
            .iter()
            .filter(|v| v.is_object())
            .map(|v| {
                ["name", "price", "status"]
                    .map(|key| v.get(key).map(text).unwrap_or_default())
                    .join(":")
            })
            .collect::<Vec<_>>();
        // Python 版の sort_keys=True と空白も含めて一致させ、移行時の誤検出を防ぐ。
        let hash = format!("{:x}", Sha256::digest(description.as_bytes()));
        let payload = format!(
            r#"{{"descHash": "{}", "price": {}, "title": {}, "variations": {}}}"#,
            &hash[..16],
            json!(price),
            json!(title),
            json_strings(&variations)
        );
        let signature = format!("{:x}", Sha256::digest(payload.as_bytes()));
        Self {
            title,
            price,
            description,
            signature,
            variations: variations.join(" | "),
        }
    }

    fn changes(&self, previous: Option<&Value>) -> (bool, String) {
        let Some(prev) = previous else {
            return (
                false,
                "初回スナップショット記録（次回から更新を検知）".into(),
            );
        };
        if prev["signature"] == self.signature {
            return (false, "変更なし".into());
        }
        let mut reasons = vec![];
        if prev["last_title"] != self.title {
            reasons.push("タイトル更新（バージョン表記等）".into());
        }
        if prev["variations_summary"] != self.variations {
            reasons.push("バリエーション・同梱構成に変化".into());
        }
        if prev["last_price"] != self.price {
            reasons.push(format!(
                "価格変更 ({} → {})",
                string(&prev["last_price"]),
                self.price
            ));
        }
        if reasons.is_empty() {
            reasons.push("商品説明文が更新されました".into())
        }
        (true, reasons.join(" / "))
    }
}

pub(crate) fn check_unlocked(app: &crate::App, body: &Value) -> Result<Value> {
    let filter = selection(body)?;
    let wait = delay(body, 0.5);
    let targets = {
        let ctx = app
            .lock()
            .map_err(|_| anyhow::anyhow!("設定を取得できません"))?;
        let _ = ctx.conn()?;
        let mut seen = HashSet::new();
        let mut targets = vec![];
        store::visit_assets_ref(&ctx.library_root, |_, asset| {
            let desc = &asset["description"];
            if let Some(id) = desc["boothItemId"].as_i64()
                && filter.as_ref().is_none_or(|f| f.contains(&id))
                && seen.insert(id)
            {
                let name = if flag(desc, "name", false) {
                    string(&desc["name"]).to_owned()
                } else {
                    format!("BOOTH #{id}")
                };
                targets.push((id, string(&asset["id"]).to_owned(), name));
            }
        })?;
        targets
    };
    // C-2: 外部 HTTP 取得およびレート制限待機は Mutex<Context> を解放した状態で実行する。
    let mut fetched = Vec::with_capacity(targets.len());
    let mut errors = vec![];
    for (id, aid, name) in spaced(targets, wait) {
        match web::booth(id) {
            Ok(raw) => fetched.push((id, aid, name, Snapshot::new(&raw))),
            Err(e) => errors.push(format!("BOOTH #{id}: {e}")),
        }
    }
    let mut updated = 0;
    let mut extracted = 0;
    let mut items = vec![];
    for (id, aid, name, snap) in fetched {
        let ctx = app
            .lock()
            .map_err(|_| anyhow::anyhow!("設定を取得できません"))?;
        let db = ctx.conn()?;
        ctx.check_identity()?;
        let tx = db.unchecked_transaction()?;
        let prev = tx
            .query_row(
                "SELECT * FROM booth_update_checks WHERE booth_item_id=?",
                [id],
                row,
            )
            .optional()?;
        let (changed, reason) = snap.changes(prev.as_ref());
        tx.execute("INSERT INTO booth_update_checks(booth_item_id,asset_id,asset_name,signature,
            last_title,last_price,variations_summary,has_update,update_reason,last_checked_at) VALUES (?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(booth_item_id) DO UPDATE SET asset_id=excluded.asset_id,asset_name=excluded.asset_name,
            signature=excluded.signature,last_title=excluded.last_title,last_price=excluded.last_price,
            variations_summary=excluded.variations_summary,has_update=excluded.has_update,
            update_reason=excluded.update_reason,last_checked_at=excluded.last_checked_at",
            params![id,aid,name,snap.signature,snap.title,snap.price,snap.variations,changed,reason,crate::now()])?;
        let (poly, mat) = specs(&format!("{}\n{}", snap.title, snap.description));
        if !poly.is_empty() || !mat.is_empty() {
            let (old_poly,old_mat):(String,String)=tx.query_row(
                "SELECT COALESCE(polygon_count,''),COALESCE(material_count,'') FROM asset_extras WHERE asset_id=?",
                [&aid],|r|Ok((r.get(0)?,r.get(1)?))).optional()?.unwrap_or_default();
            let mut patch = json!({});
            if old_poly.is_empty() && !poly.is_empty() {
                patch["polygon_count"] = json!(poly);
            }
            if old_mat.is_empty() && !mat.is_empty() {
                patch["material_count"] = json!(mat);
            }
            if patch != json!({}) {
                assets::upsert_extra(&tx, &aid, &patch)?;
                extracted += 1;
            }
        }
        tx.commit()?;
        if changed {
            updated += 1;
        }
        items.push(prev);
    }
    Ok(
        json!({"checkedCount":items.len(),"updatesFoundCount":updated,"specsExtractedCount":extracted,"errors":errors,"items":items}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn extract_specs() {
        assert_eq!(specs("ポリゴン数：約8"), ("".into(), "".into()));
        assert_eq!(
            specs("総ポリゴン数 約 △1,234,567  マテリアル数：12"),
            ("1,234,567".into(), "12".into())
        );
        assert_eq!(specs("999 tris / 3 Materials"), ("999".into(), "3".into()));
    }
    #[test]
    fn description_change() {
        let snap = Snapshot::new(&json!({"name":"服","description":"追記","price":100}));
        let prev =
            json!({"signature":"old","last_title":"服","last_price":"100","variations_summary":""});
        assert_eq!(
            snap.changes(Some(&prev)),
            (true, "商品説明文が更新されました".into())
        );
    }
}
