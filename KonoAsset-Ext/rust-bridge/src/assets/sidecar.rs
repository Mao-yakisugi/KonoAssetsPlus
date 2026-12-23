use super::{Result, Value, clean, flag, json, string, text};
use anyhow::ensure;
use regex::Regex;
use rusqlite::{Connection, OptionalExtension, Row, params};
use std::sync::LazyLock;

fn row_value(row: &Row<'_>) -> rusqlite::Result<Value> {
    let mut value = json!({});
    for (idx, name) in row.as_ref().column_names().iter().enumerate() {
        value[*name] = if matches!(*name, "manual_fit" | "is_adult") {
            json!(row.get::<_, bool>(idx)?)
        } else {
            json!(row.get::<_, Option<String>>(idx)?)
        };
    }
    Ok(value)
}

fn extra_row(row: &Row<'_>) -> rusqlite::Result<Value> {
    let mut v = row_value(row)?;
    let tags: Value = serde_json::from_str(string(&v["avatar_compat_tags"])).unwrap_or_default();
    v["avatar_compat_tags"] = json!(clean(&tags));
    let meta = v
        .as_object_mut()
        .unwrap()
        .remove("meta_json")
        .unwrap_or_default();
    v["meta"] = serde_json::from_str::<Value>(string(&meta))
        .ok()
        .filter(Value::is_object)
        .unwrap_or_default();
    if v["sensitive_override"].is_null() {
        v["sensitive_override"] = json!("")
    }
    Ok(v)
}

pub(crate) fn list_extras(db: &Connection) -> Result<Value> {
    let mut stmt = db.prepare("SELECT * FROM asset_extras")?;
    let mut result = json!({});
    for row in stmt.query_map([], extra_row)? {
        let v = row?;
        let key = string(&v["asset_id"]).to_owned();
        result[key] = v;
    }
    Ok(result)
}

pub(super) fn list_licenses(db: &Connection) -> Result<Value> {
    let mut stmt = db.prepare("SELECT * FROM asset_licenses")?;
    let mut result = json!({});
    for row in stmt.query_map([], row_value)? {
        let v = row?;
        let key = string(&v["asset_id"]).to_owned();
        result[key] = v;
    }
    Ok(result)
}

pub(super) fn empty_extra() -> Value {
    json!({"release_date":"","purchase_date":"","booth_shop_url":"","manual_fit":false,
        "avatar_compat_tags":[],"polygon_count":"","material_count":"","spec_notes":"","meta":null})
}

fn parse_price(raw: &Value) -> (Value, Value) {
    static NUMBER: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\d[\d,]*(?:\.\d+)?").unwrap());
    let mut currency = Value::Null;
    let value = if raw.is_number() {
        raw.as_f64()
    } else {
        let s = string(raw).to_uppercase();
        for (symbol, code) in [
            ("¥", "JPY"),
            ("￥", "JPY"),
            ("円", "JPY"),
            ("JPY", "JPY"),
            ("$", "USD"),
            ("USD", "USD"),
            ("€", "EUR"),
            ("EUR", "EUR"),
            ("£", "GBP"),
            ("GBP", "GBP"),
            ("₩", "KRW"),
            ("KRW", "KRW"),
        ] {
            if s.contains(symbol) {
                currency = json!(code);
                break;
            }
        }
        if s.contains("無料") || s.contains("FREE") {
            return (
                json!(0),
                if currency.is_null() {
                    json!("JPY")
                } else {
                    currency
                },
            );
        }
        NUMBER
            .find(&s)
            .and_then(|m| m.as_str().replace(',', "").parse().ok())
    };
    let price = match value {
        Some(x) if x.is_finite() && x >= 0. && x.fract() == 0. => json!(x as u64),
        Some(x) if x.is_finite() && x >= 0. => json!(format!("{x:.2}").parse::<f64>().ok()),
        _ => Value::Null,
    };
    (price, currency)
}

pub(crate) fn normalize_meta(meta: &Value) -> Value {
    let source: String = string(&meta["source"])
        .trim()
        .to_lowercase()
        .chars()
        .take(40)
        .collect();
    let (price, mut currency) = parse_price(&meta["price"]);
    let code = string(&meta["currency"]).trim().to_uppercase();
    if code.len() == 3 && code.bytes().all(|b| b.is_ascii_uppercase()) {
        currency = json!(code)
    }
    let mut captured: String = string(&meta["capturedAt"])
        .trim()
        .chars()
        .take(40)
        .collect();
    if captured.is_empty() {
        if source.is_empty() && price.is_null() && currency.is_null() {
            return Value::Null;
        }
        captured = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    }
    json!({"source":source,"price":price,"currency":currency,"capturedAt":captured})
}

pub(crate) fn upsert_extra(db: &Connection, aid: &str, patch: &Value) -> Result<Value> {
    let mut extra = db
        .query_row(
            "SELECT * FROM asset_extras WHERE asset_id=?",
            [aid],
            extra_row,
        )
        .optional()?
        .unwrap_or_else(empty_extra);
    for key in [
        "release_date",
        "purchase_date",
        "booth_shop_url",
        "polygon_count",
        "material_count",
        "spec_notes",
    ] {
        if let Some(v) = patch.get(key) {
            extra[key] = json!(text(v).trim())
        }
    }
    let manual = flag(patch, "manual_fit", flag(&extra, "manual_fit", false));
    // 追加情報の更新によって既存の表示制限が解除されないようにする。
    let adult = flag(&extra, "is_adult", false) || flag(patch, "is_adult", false);
    let sensitive = if string(&patch["sensitive_override"])
        .trim()
        .eq_ignore_ascii_case("force_hide")
    {
        "force_hide"
    } else {
        string(&extra["sensitive_override"])
    };
    let tags = match patch.get("avatar_compat_tags") {
        Some(Value::String(s)) => json!(
            s.split(',')
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
        ),
        Some(v) => json!(clean(v)),
        None => extra["avatar_compat_tags"].clone(),
    };
    let meta = patch
        .get("meta")
        .map(normalize_meta)
        .unwrap_or_else(|| extra["meta"].clone());
    let meta_json = if meta.is_object() {
        meta.to_string()
    } else {
        String::new()
    };
    Ok(db.query_row("INSERT INTO asset_extras(asset_id,release_date,purchase_date,booth_shop_url,manual_fit,
        avatar_compat_tags,polygon_count,material_count,spec_notes,meta_json,is_adult,sensitive_override,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(asset_id) DO UPDATE SET
        release_date=excluded.release_date,purchase_date=excluded.purchase_date,booth_shop_url=excluded.booth_shop_url,
        manual_fit=excluded.manual_fit,avatar_compat_tags=excluded.avatar_compat_tags,polygon_count=excluded.polygon_count,
        material_count=excluded.material_count,spec_notes=excluded.spec_notes,meta_json=excluded.meta_json,
        is_adult=excluded.is_adult,sensitive_override=excluded.sensitive_override,updated_at=excluded.updated_at
        RETURNING *",params![aid,string(&extra["release_date"]),string(&extra["purchase_date"]),
        string(&extra["booth_shop_url"]),manual,tags.to_string(),string(&extra["polygon_count"]),
        string(&extra["material_count"]),string(&extra["spec_notes"]),meta_json,adult,sensitive,crate::now()],extra_row)?)
}

pub(super) fn validate_license(raw: &Value) -> Result<(Value, Vec<String>)> {
    let mut tags = vec![];
    let mut license = json!({});
    for (key, label) in [
        ("allow_modify", "改変"),
        ("allow_redistribute", "再配布"),
        ("allow_commercial", "商用"),
        ("require_credit", "クレジット"),
    ] {
        let value = raw.get(key).map(text).unwrap_or_else(|| "unknown".into());
        let suffix = match (key == "require_credit", value.as_str()) {
            (_, "unknown") => "",
            (false, "ok") => "OK",
            (false, "ng") => "NG",
            (false, "conditional") => "条件付",
            (true, "required") => "必須",
            (true, "optional") => "任意",
            (true, "not_required") => "不要",
            _ => anyhow::bail!("Invalid {key}: {value}"),
        };
        if !suffix.is_empty() {
            tags.push(format!("lic:{label}{suffix}"))
        }
        license[key] = json!(value);
    }
    for key in ["license_url", "notes"] {
        license[key] = json!(raw.get(key).map(text).unwrap_or_default().trim());
    }
    Ok((license, tags))
}

pub(crate) fn upsert_license(db: &Connection, aid: &str, license: &Value) -> Result<Value> {
    ensure!(license.is_object(), "license must be an object");
    let get = |k: &str| license[k].as_str().unwrap_or("unknown");
    Ok(db.query_row("INSERT INTO asset_licenses(asset_id,allow_modify,allow_redistribute,allow_commercial,
        require_credit,license_url,notes,updated_at) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(asset_id) DO UPDATE SET
        allow_modify=excluded.allow_modify,allow_redistribute=excluded.allow_redistribute,
        allow_commercial=excluded.allow_commercial,require_credit=excluded.require_credit,
        license_url=excluded.license_url,notes=excluded.notes,updated_at=excluded.updated_at RETURNING *",
        params![aid,get("allow_modify"),get("allow_redistribute"),get("allow_commercial"),get("require_credit"),
            string(&license["license_url"]),string(&license["notes"]),crate::now()],row_value)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn metadata_and_partial_updates() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let db = crate::db::open(&dir.path().join("test.db"))?;
        upsert_extra(
            &db,
            "a",
            &json!({"avatar_compat_tags":" test, ,甲","meta":{"price":"¥2,450"}}),
        )?;
        let result = upsert_extra(&db, "a", &json!({"manual_fit":true}))?;
        assert_eq!(result["avatar_compat_tags"], json!(["test", "甲"]));
        assert_eq!(result["meta"]["price"], 2450);
        assert_eq!(result["meta"]["currency"], "JPY");
        assert_eq!(parse_price(&json!("free")), (json!(0), json!("JPY")));
        assert!(validate_license(&json!({"allow_modify":"no"})).is_err());
        Ok(())
    }
}
