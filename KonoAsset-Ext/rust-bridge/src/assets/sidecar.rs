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
    let Some(obj) = v.as_object_mut() else {
        return Err(rusqlite::Error::InvalidQuery);
    };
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
    static NUMBER: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"\d[\d,]*(?:\.\d+)?").expect("valid NUMBER regex literal"));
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

pub(crate) const MAX_SAFE_URL_LEN: usize = 1024;

pub(crate) fn sanitize_http_url(raw: &str) -> String {
    let scrubbed = crate::boxes::scrub(raw);
    let trimmed = scrubbed.trim();
    if trimmed.is_empty()
        || trimmed.chars().any(|c| c.is_control() || c.is_whitespace())
        || trimmed.chars().count() > MAX_SAFE_URL_LEN
    {
        return String::new();
    }
    let lower = trimmed.to_ascii_lowercase();
    let rest = if let Some(r) = lower.strip_prefix("http://") {
        r
    } else if let Some(r) = lower.strip_prefix("https://") {
        r
    } else {
        return String::new();
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.is_empty()
        || authority == "."
        || authority == ".."
        || authority.contains('\\')
        || authority.contains('@')
    {
        return String::new();
    }
    trimmed.to_owned()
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
            let val = if key == "booth_shop_url" {
                sanitize_http_url(&text(v))
            } else {
                text(v).trim().to_owned()
            };
            extra[key] = json!(val);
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

pub(crate) fn validate_license(raw: &Value) -> Result<(Value, Vec<String>)> {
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
    license["license_url"] = json!(sanitize_http_url(
        &raw.get("license_url").map(text).unwrap_or_default()
    ));
    license["notes"] = json!(raw.get("notes").map(text).unwrap_or_default().trim());
    Ok((license, tags))
}

fn has_license_signal(lic: &Value) -> bool {
    !string(&lic["license_url"]).trim().is_empty()
        || !string(&lic["notes"]).trim().is_empty()
        || lic["allow_modify"].as_str().unwrap_or("unknown") != "unknown"
        || lic["allow_redistribute"].as_str().unwrap_or("unknown") != "unknown"
        || lic["allow_commercial"].as_str().unwrap_or("unknown") != "unknown"
        || lic["require_credit"].as_str().unwrap_or("unknown") != "unknown"
}

fn trim_trailing_url_punct(url: &str) -> &str {
    url.trim().trim_end_matches(|c: char| {
        matches!(
            c,
            ')' | '）'
                | ']'
                | '］'
                | '}'
                | '｝'
                | '>'
                | '＞'
                | '.'
                | ','
                | '。'
                | '、'
                | '！'
                | '!'
                | '？'
                | '?'
                | ';'
                | '；'
                | ':'
                | '：'
                | '\''
                | '"'
                | '」'
                | '』'
                | '】'
                | '〉'
                | '》'
        )
    })
}

fn normalize_for_license_match(raw: &str) -> String {
    raw.chars()
        .map(|c| match c {
            '\u{3000}' => ' ',
            'Ａ'..='Ｚ' | 'ａ'..='ｚ' | '０'..='９' => {
                char::from_u32(c as u32 - 0xFEE0).unwrap_or(c)
            }
            '（' => '(',
            '）' => ')',
            '：' => ':',
            _ => c,
        })
        .collect()
}

fn mask_modify_false_positives(src: &str) -> String {
    static RE_MASK_1: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)改変(?:後|済|済み|データ|版|した(?:もの|データ|ファイル|アセット|モデル)?|して|時)?(?:データ|版|ファイル|アセット|モデル)?(?:の|を)?(?:再配布|二次配布|再頒布)").expect("valid RE_MASK_1 regex")
    });
    static RE_MASK_2: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)(?:再配布|二次配布|再頒布).{0,4}改変").expect("valid RE_MASK_2 regex")
    });
    static RE_MASK_EN: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)(?:redistribution\s+of\s+modified|redistributing\s+modified|re-?distribute\s+modified)").expect("valid RE_MASK_EN regex")
    });
    static RE_MASK_R18: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)(?:R-?18|成人向け|センシティブ|NSFW)(?:向け|用)?(?:の)?(?:改変|modification|modify).{0,6}(?:禁止|NG|不可|お断り|prohibited|not\s+allowed)").expect("valid RE_MASK_R18 regex")
    });

    let s = RE_MASK_1.replace_all(src, "[MASK_MOD_REDIST]");
    let s = RE_MASK_2.replace_all(&s, "[MASK_MOD_REDIST]");
    let s = RE_MASK_EN.replace_all(&s, "[MASK_MOD_REDIST]");
    RE_MASK_R18.replace_all(&s, "[MASK_MOD_R18]").into_owned()
}

pub(crate) fn extract_license_from_text(src: &str) -> Option<Value> {
    static RE_URL: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"(?i)https?://[^\s<>"')）\]］}｝>＞。、，,]+"#).expect("valid RE_URL regex")
    });
    static RE_VN3_URL: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)vn3\.org|uvn3").expect("valid RE_VN3_URL regex"));
    static RE_TERMS_URL: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)license|terms|kiyaku|tos|rule|agreement")
            .expect("valid RE_TERMS_URL regex")
    });
    static RE_VN3_TXT: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)\bVN3\b|VN3ライセンス").expect("valid RE_VN3_TXT regex"));
    static RE_MOD_COND: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)改変.{0,6}(?:条件付|条件|要相談|相談|要連絡|一部可|一部|応相談|制限)|一部改変|modification.{0,12}(?:conditional|ask|contact)").expect("valid RE_MOD_COND regex")
    });
    static RE_MOD_NORMAL_OK: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)通常改変.{0,4}(?:OK|可|可能|許可|自由)")
            .expect("valid RE_MOD_NORMAL_OK regex")
    });
    static RE_MOD_NG: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)改変.{0,4}(?:禁止|NG|不可|お断り)|no\s+modif|modifications?\s+(?:not\s+allowed|prohibited|forbidden)|do\s+not\s+modify").expect("valid RE_MOD_NG regex")
    });
    static RE_MOD_OK: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)改変.{0,4}(?:OK|可|可能|自由|歓迎|許可)|modifications?\s*(?:ok|allowed|permitted)|modifiable").expect("valid RE_MOD_OK regex")
    });
    static RE_REDIST_COND: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)(?:再配布|二次配布|再頒布).{0,6}(?:条件付|条件|要相談|相談|要連絡|応相談|一部|限定|許可を得)|redistribution.{0,12}(?:conditional|ask|contact)").expect("valid RE_REDIST_COND regex")
    });
    static RE_REDIST_NG: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)(?:再配布|二次配布|再頒布|無断転載).{0,6}(?:禁止|NG|不可|お断り)|no\s+redistribut|redistribution\s+(?:not\s+allowed|prohibited|forbidden)|do\s+not\s+redistribute").expect("valid RE_REDIST_NG regex")
    });
    static RE_REDIST_OK: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)(?:再配布|二次配布|再頒布).{0,4}(?:OK|可|可能|自由|許可)|redistribution\s*(?:ok|allowed|permitted)").expect("valid RE_REDIST_OK regex")
    });
    static RE_COMM_COND_EXC: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)商用(?:利用)?.{0,10}(?:不可|禁止|NG).{0,6}(?:\(|,|、|但し|ただし|※).{0,24}(?:個人|VTuber|配信|収益化|動画).{0,12}(?:OK|可|可能|許可)").expect("valid RE_COMM_COND_EXC regex")
    });
    static RE_COMM_COND: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)商用(?:利用)?[はの]?(?:条件付|条件|要相談|相談|要連絡|応相談|個人.{0,4}可|一部)|個人(?:利用|の?収益化|VTuber)?.{0,8}(?:のみ|限定).{0,6}(?:OK|可|可能)|commercial.{0,12}(?:conditional|ask|contact|personal\s+streaming\s+ok)").expect("valid RE_COMM_COND regex")
    });
    static RE_COMM_NG: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)商用(?:利用)?.{0,4}(?:禁止|NG|不可|お断り)|非商用|non-?commercial|no\s+commercial|commercial\s+use\s+(?:not\s+allowed|prohibited|forbidden)").expect("valid RE_COMM_NG regex")
    });
    static RE_COMM_OK: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)商用(?:利用)?.{0,4}(?:OK|可|可能|自由|許可)|commercial(?:\s+use)?\s*(?:ok|allowed|permitted)").expect("valid RE_COMM_OK regex")
    });
    static RE_CRED_NONE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)クレジット(?:表記)?(?:は|も)?.{0,4}(?:不要|なし|無し|いりません)|no\s+credit|credit\s+(?:is\s+)?not\s+required").expect("valid RE_CRED_NONE regex")
    });
    static RE_CRED_OPT: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"(?i)クレジット(?:表記)?(?:は|も)?.{0,4}(?:任意|お好みで)|credit\s*(?:is\s+)?optional",
        )
        .expect("valid RE_CRED_OPT regex")
    });
    static RE_CRED_REQ: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)クレジット(?:表記)?(?:は|も)?.{0,4}(?:必須|必要|明記|お願い)|credit\s*(?:is\s+)?required|must\s+credit|attribution\s+required").expect("valid RE_CRED_REQ regex")
    });

    let norm = normalize_for_license_match(src);
    let norm = norm.trim();
    if norm.is_empty() {
        return None;
    }
    let urls: Vec<&str> = RE_URL
        .find_iter(norm)
        .map(|m| trim_trailing_url_punct(m.as_str()))
        .filter(|u| !u.is_empty())
        .collect();
    let vn3_url = urls.iter().copied().find(|u| RE_VN3_URL.is_match(u));
    let terms_url = vn3_url
        .or_else(|| urls.iter().copied().find(|u| RE_TERMS_URL.is_match(u)))
        .unwrap_or("");
    let license_url: String = terms_url.chars().take(500).collect();

    let m_text = mask_modify_false_positives(norm);
    let allow_modify = if RE_MOD_COND.is_match(&m_text) {
        "conditional"
    } else if RE_MOD_NORMAL_OK.is_match(&m_text) {
        "ok"
    } else if RE_MOD_NG.is_match(&m_text) {
        "ng"
    } else if RE_MOD_OK.is_match(&m_text) {
        "ok"
    } else {
        "unknown"
    };
    let allow_redistribute = if RE_REDIST_COND.is_match(norm) {
        "conditional"
    } else if RE_REDIST_NG.is_match(norm) {
        "ng"
    } else if RE_REDIST_OK.is_match(norm) {
        "ok"
    } else {
        "unknown"
    };
    let allow_commercial = if RE_COMM_COND_EXC.is_match(norm) || RE_COMM_COND.is_match(norm) {
        "conditional"
    } else if RE_COMM_NG.is_match(norm) {
        "ng"
    } else if RE_COMM_OK.is_match(norm) {
        "ok"
    } else {
        "unknown"
    };
    let require_credit = if RE_CRED_NONE.is_match(norm) {
        "not_required"
    } else if RE_CRED_OPT.is_match(norm) {
        "optional"
    } else if RE_CRED_REQ.is_match(norm) {
        "required"
    } else {
        "unknown"
    };

    let is_vn3 = vn3_url.is_some() || RE_VN3_TXT.is_match(norm);
    let mut lic = json!({
        "allow_modify": allow_modify,
        "allow_redistribute": allow_redistribute,
        "allow_commercial": allow_commercial,
        "require_credit": require_credit,
        "license_url": license_url,
        "notes": "",
    });
    if !has_license_signal(&lic) && !is_vn3 {
        return None;
    }
    lic["notes"] = json!(if is_vn3 {
        "VN3ライセンス (BOOTH自動取得)"
    } else {
        "BOOTH自動取得"
    });
    Some(lic)
}

pub(crate) fn normalize_license_candidate(raw: &Value, description: &str) -> Option<Value> {
    if raw.is_object()
        && let Ok((clean, _)) = validate_license(raw)
        && has_license_signal(&clean)
    {
        return Some(clean);
    }
    extract_license_from_text(description)
}

pub(crate) fn upsert_license(db: &Connection, aid: &str, license: &Value) -> Result<Value> {
    ensure!(license.is_object(), "license must be an object");
    let get = |k: &str| license[k].as_str().unwrap_or("unknown");
    let safe_url = sanitize_http_url(string(&license["license_url"]));
    Ok(db.query_row("INSERT INTO asset_licenses(asset_id,allow_modify,allow_redistribute,allow_commercial,
        require_credit,license_url,notes,updated_at) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(asset_id) DO UPDATE SET
        allow_modify=excluded.allow_modify,allow_redistribute=excluded.allow_redistribute,
        allow_commercial=excluded.allow_commercial,require_credit=excluded.require_credit,
        license_url=excluded.license_url,notes=excluded.notes,updated_at=excluded.updated_at RETURNING *",
        params![aid,get("allow_modify"),get("allow_redistribute"),get("allow_commercial"),get("require_credit"),
            safe_url,string(&license["notes"]),crate::now()],row_value)?)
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

    #[test]
    fn booth_license_extraction_and_false_positive_guards() {
        let lic = extract_license_from_text(
            "利用規約（VN3ライセンス: https://vn3.org/terms。）改変OK / 再配布NG / 商用利用可 / クレジット表記不要",
        )
        .unwrap();
        assert_eq!(lic["allow_modify"], "ok");
        assert_eq!(lic["allow_redistribute"], "ng");
        assert_eq!(lic["allow_commercial"], "ok");
        assert_eq!(lic["require_credit"], "not_required");
        assert_eq!(lic["license_url"], "https://vn3.org/terms");
        assert!(lic["notes"].as_str().unwrap().contains("VN3"));

        let fp = extract_license_from_text("改変後の再配布禁止です。").unwrap();
        assert_eq!(fp["allow_modify"], "unknown");
        assert_eq!(fp["allow_redistribute"], "ng");

        let r18 = extract_license_from_text("R-18改変禁止・通常改変OK・二次配布禁止").unwrap();
        assert_eq!(r18["allow_modify"], "ok");
        assert_eq!(r18["allow_redistribute"], "ng");

        let comm = extract_license_from_text("商用利用不可（個人VTuberの収益化配信はOK）").unwrap();
        assert_eq!(comm["allow_commercial"], "conditional");

        let en = extract_license_from_text(
            "Modification OK, No redistribution, Non-commercial, Credit required.",
        )
        .unwrap();
        assert_eq!(en["allow_modify"], "ok");
        assert_eq!(en["allow_redistribute"], "ng");
        assert_eq!(en["allow_commercial"], "ng");
        assert_eq!(en["require_credit"], "required");

        assert!(
            extract_license_from_text("かわいい春服セットです。よろしくお願いします！").is_none()
        );
    }
}
