use super::{Result, Value, clean, flag, json, string, text};
use anyhow::ensure;
use regex::Regex;
use rusqlite::{Connection, OptionalExtension, Row, params};
use std::sync::LazyLock;

fn opt_string_val(row: &Row<'_>, idx: usize) -> rusqlite::Result<Value> {
    Ok(match row.get::<_, Option<String>>(idx)? {
        Some(s) => Value::String(s),
        None => Value::Null,
    })
}

fn extra_row_fixed(row: &Row<'_>) -> rusqlite::Result<(String, Value)> {
    let asset_id: String = row.get(0)?;
    let raw_tags = row.get::<_, Option<String>>(5)?.unwrap_or_default();
    let tags_val: Value = serde_json::from_str(&raw_tags).unwrap_or_default();
    let cleaned_tags = json!(clean(&tags_val));
    let raw_meta = row.get::<_, Option<String>>(9)?.unwrap_or_default();
    let parsed_meta = serde_json::from_str::<Value>(&raw_meta)
        .ok()
        .filter(Value::is_object)
        .unwrap_or_default();
    let sensitive_override = Value::String(row.get::<_, Option<String>>(11)?.unwrap_or_default());

    let mut map = serde_json::Map::with_capacity(13);
    map.insert("asset_id".to_owned(), Value::String(asset_id.clone()));
    map.insert("release_date".to_owned(), opt_string_val(row, 1)?);
    map.insert("purchase_date".to_owned(), opt_string_val(row, 2)?);
    map.insert("booth_shop_url".to_owned(), opt_string_val(row, 3)?);
    map.insert("manual_fit".to_owned(), Value::Bool(row.get::<_, bool>(4)?));
    map.insert("avatar_compat_tags".to_owned(), cleaned_tags);
    map.insert("polygon_count".to_owned(), opt_string_val(row, 6)?);
    map.insert("material_count".to_owned(), opt_string_val(row, 7)?);
    map.insert("spec_notes".to_owned(), opt_string_val(row, 8)?);
    map.insert("is_adult".to_owned(), Value::Bool(row.get::<_, bool>(10)?));
    map.insert("sensitive_override".to_owned(), sensitive_override);
    map.insert("updated_at".to_owned(), opt_string_val(row, 12)?);
    map.insert("meta".to_owned(), parsed_meta);
    Ok((asset_id, Value::Object(map)))
}

fn license_row_fixed(row: &Row<'_>) -> rusqlite::Result<(String, Value)> {
    let asset_id: String = row.get(0)?;
    let mut map = serde_json::Map::with_capacity(8);
    map.insert("asset_id".to_owned(), Value::String(asset_id.clone()));
    map.insert("allow_modify".to_owned(), opt_string_val(row, 1)?);
    map.insert("allow_redistribute".to_owned(), opt_string_val(row, 2)?);
    map.insert("allow_commercial".to_owned(), opt_string_val(row, 3)?);
    map.insert("require_credit".to_owned(), opt_string_val(row, 4)?);
    map.insert("license_url".to_owned(), opt_string_val(row, 5)?);
    map.insert("notes".to_owned(), opt_string_val(row, 6)?);
    map.insert("updated_at".to_owned(), opt_string_val(row, 7)?);
    Ok((asset_id, Value::Object(map)))
}

fn row_value(row: &Row<'_>) -> rusqlite::Result<Value> {
    let cols = row.as_ref().column_names();
    let mut map = serde_json::Map::with_capacity(cols.len());
    for (idx, name) in cols.iter().enumerate() {
        let val = if matches!(*name, "manual_fit" | "is_adult") {
            Value::Bool(row.get::<_, bool>(idx)?)
        } else {
            opt_string_val(row, idx)?
        };
        map.insert((*name).to_owned(), val);
    }
    Ok(Value::Object(map))
}

fn extra_row(row: &Row<'_>) -> rusqlite::Result<Value> {
    let mut v = row_value(row)?;
    let obj = v.as_object_mut().unwrap();
    let raw_tags = obj
        .get("avatar_compat_tags")
        .map(string)
        .unwrap_or_default();
    let tags: Value = serde_json::from_str(raw_tags).unwrap_or_default();
    let cleaned_tags = json!(clean(&tags));
    obj.insert("avatar_compat_tags".to_owned(), cleaned_tags);
    let meta = obj.remove("meta_json").unwrap_or_default();
    let parsed_meta = serde_json::from_str::<Value>(string(&meta))
        .ok()
        .filter(Value::is_object)
        .unwrap_or_default();
    obj.insert("meta".to_owned(), parsed_meta);
    if obj.get("sensitive_override").is_none_or(Value::is_null) {
        obj.insert(
            "sensitive_override".to_owned(),
            Value::String(String::new()),
        );
    }
    Ok(v)
}

pub(crate) fn list_box_extras(db: &Connection) -> Result<std::collections::HashMap<String, Value>> {
    let mut stmt = db.prepare(
        "SELECT asset_id, booth_shop_url, is_adult, sensitive_override FROM asset_extras",
    )?;
    let mut result = std::collections::HashMap::new();
    let rows = stmt.query_map([], |row| {
        let id: String = row.get(0)?;
        let booth_shop_url = row.get::<_, Option<String>>(1)?.unwrap_or_default();
        let is_adult: bool = row.get(2)?;
        let sensitive_override = row.get::<_, Option<String>>(3)?.unwrap_or_default();
        let mut map = serde_json::Map::with_capacity(3);
        map.insert("booth_shop_url".to_owned(), Value::String(booth_shop_url));
        map.insert("is_adult".to_owned(), Value::Bool(is_adult));
        map.insert(
            "sensitive_override".to_owned(),
            Value::String(sensitive_override),
        );
        Ok((id, Value::Object(map)))
    })?;
    for row in rows {
        let (k, v) = row?;
        result.insert(k, v);
    }
    Ok(result)
}

pub(crate) fn list_extras_map(db: &Connection) -> Result<std::collections::HashMap<String, Value>> {
    let mut stmt = db.prepare(
        "SELECT asset_id, release_date, purchase_date, booth_shop_url, manual_fit,
                avatar_compat_tags, polygon_count, material_count, spec_notes,
                meta_json, is_adult, sensitive_override, updated_at
         FROM asset_extras",
    )?;
    let mut result = std::collections::HashMap::new();
    for row in stmt.query_map([], extra_row_fixed)? {
        let (key, val) = row?;
        result.insert(key, val);
    }
    Ok(result)
}

pub(crate) fn list_extras(db: &Connection) -> Result<Value> {
    let map = list_extras_map(db)?;
    let mut obj = serde_json::Map::with_capacity(map.len());
    for (k, v) in map {
        obj.insert(k, v);
    }
    Ok(Value::Object(obj))
}

pub(super) fn list_licenses_map(
    db: &Connection,
) -> Result<std::collections::HashMap<String, Value>> {
    let mut stmt = db.prepare(
        "SELECT asset_id, allow_modify, allow_redistribute, allow_commercial,
                require_credit, license_url, notes, updated_at
         FROM asset_licenses",
    )?;
    let mut result = std::collections::HashMap::new();
    for row in stmt.query_map([], license_row_fixed)? {
        let (key, val) = row?;
        result.insert(key, val);
    }
    Ok(result)
}

pub(super) fn list_licenses(db: &Connection) -> Result<Value> {
    let map = list_licenses_map(db)?;
    let mut obj = serde_json::Map::with_capacity(map.len());
    for (k, v) in map {
        obj.insert(k, v);
    }
    Ok(Value::Object(obj))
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
