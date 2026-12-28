//! アセット一覧、整理、互換検索とカテゴリ判定。
use crate::{Context, config, store};
use anyhow::Result;
use regex::Regex;
use serde_json::{Value, json};
use std::sync::LazyLock;

mod archive;
mod categorize;
pub(crate) mod compat;
mod defaults;
mod edit;
mod health;
mod search;
mod settings;
mod sidecar;

pub(crate) use archive::{allowed_dirs, allowed_in, copy_unique, hash, local};
pub(crate) use categorize::suggest_import;
pub(crate) use health::prepare_inspection;
pub(crate) use settings::{load_groups, load_rules};
#[cfg(test)]
pub(crate) use sidecar::MAX_SAFE_URL_LEN;
pub(crate) use sidecar::{
    list_extras, normalize_license_candidate, normalize_meta, sanitize_http_url, upsert_extra,
    upsert_license,
};

pub(crate) fn string(v: &Value) -> &str {
    v.as_str().unwrap_or_default()
}
pub(crate) fn text(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Null => "None".into(),
        Value::Bool(true) => "True".into(),
        Value::Bool(false) => "False".into(),
        _ => v.to_string(),
    }
}
pub(crate) fn values(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}
pub(crate) fn clean(v: &Value) -> Vec<String> {
    values(v)
        .iter()
        .map(|v| text(v).trim().to_owned())
        .filter(|s| !s.is_empty())
        .collect()
}
pub(crate) fn flag(row: &Value, key: &str, default: bool) -> bool {
    match row.get(key) {
        None => default,
        Some(Value::Bool(b)) => *b,
        Some(Value::Array(a)) => !a.is_empty(),
        Some(Value::Object(o)) => !o.is_empty(),
        Some(Value::String(s)) => !s.is_empty(),
        Some(Value::Number(n)) => n.as_f64() != Some(0.0),
        Some(Value::Null) => false,
    }
}

fn is_blank_value(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => true,
        Some(Value::String(s)) => s.trim().is_empty(),
        Some(other) => text(other).trim().is_empty(),
    }
}

fn missing(asset: &Value) -> Vec<&'static str> {
    let kind = string(&asset["assetType"]);
    let mut fields = vec![];
    if !flag(&asset["description"], "tags", false) {
        fields.push("tags")
    }
    if matches!(kind, "AvatarWearable" | "WorldObject" | "OtherAsset")
        && is_blank_value(asset.get("category"))
    {
        fields.push("category")
    }
    if kind == "AvatarWearable" && !flag(asset, "supportedAvatars", false) {
        fields.push("supportedAvatars")
    }
    fields
}

pub(crate) fn box_assets(ctx: &Context) -> Result<Vec<Value>> {
    let mut extras = sidecar::list_box_extras(ctx.conn()?)?;
    let mut items = store::list_all_assets(&ctx.library_root)?;
    for item in &mut items {
        let id = string(&item["id"]);
        if let Some(extra) = extras.remove(id) {
            item["extra"] = extra;
        }
    }
    Ok(items)
}

pub(crate) fn list_enriched_assets(ctx: &Context) -> Result<Vec<Value>> {
    static SHOP: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"https?://[a-zA-Z0-9-]+\.booth\.pm/(?:[a-z]{2}/)?items/\d+")
            .expect("static BOOTH shop item URL regex must be valid")
    });
    let mut licenses = sidecar::list_licenses_map(ctx.conn()?)?;
    let mut extras = sidecar::list_extras_map(ctx.conn()?)?;
    let groups = load_groups(&config::plugin(&ctx.config))?;
    let mut items = store::list_all_assets(&ctx.library_root)?;
    for item in &mut items {
        let id = string(&item["id"]);
        let mut extra = extras.remove(id).unwrap_or_else(sidecar::empty_extra);
        let license = licenses.remove(id).unwrap_or(Value::Null);
        let desc = &item["description"];
        if !flag(&extra, "booth_shop_url", false) {
            if let Some(url) = SHOP.find(string(&desc["memo"])) {
                extra["booth_shop_url"] = json!(url.as_str());
            } else if let Some(id) = desc["boothItemId"].as_i64() {
                extra["booth_shop_url"] = json!(format!("https://booth.pm/ja/items/{id}"));
            }
        }
        item["license"] = license;
        item["missingFields"] = json!(missing(item));
        item["meta"] = extra["meta"].clone();
        item["extra"] = extra;
        if item["assetType"] == "Avatar" {
            item["suggestedCompatTags"] = json!(compat::suggested(
                string(&item["description"]["name"]),
                &groups
            ));
        }
    }
    Ok(items)
}

fn include_manual(query: &str) -> bool {
    let raw = query
        .split('&')
        .filter_map(|p| p.split_once('='))
        .find(|(k, v)| crate::percent_decode_query(k) == "includeManualFit" && !v.is_empty())
        .map_or_else(String::new, |(_, v)| {
            crate::percent_decode_query(v).to_lowercase()
        });
    !matches!(raw.as_str(), "0" | "false" | "no" | "off")
}

pub(crate) fn route(
    app: &crate::App,
    ctx: std::sync::MutexGuard<'_, Context>,
    path: &str,
    query: &str,
    body: Option<&Value>,
) -> Result<Option<(u16, Value)>> {
    let id = |suffix: &str| {
        path.strip_prefix("/api/assets/")
            .and_then(|s| s.strip_suffix(suffix))
            .map(|s| s.trim_matches('/'))
    };
    if let Some(job) = prepare_inspection(&ctx, path, query, body) {
        drop(ctx);
        return job.run().map(Some);
    }
    if let (Some(id), Some(body)) = (id("/archive-original"), body) {
        return archive::write(app, ctx, id, body).map(Some);
    }
    let ctx = &*ctx;
    let result = match (path, body) {
        ("/api/shared-bodies" | "/api/categorize/rules", _) => {
            settings::handle(ctx, body, path.ends_with("/rules"))?
        }
        ("/api/licenses", None) => json!({"items":sidecar::list_licenses(ctx.conn()?)?}),
        ("/api/assets" | "/api/assets/unclassified", None) => {
            let mut items = list_enriched_assets(ctx)?;
            if path.ends_with("/unclassified") {
                items.retain(|a| !values(&a["missingFields"]).is_empty())
            }
            let mut result = json!({});
            result["items"] = Value::Array(items);
            result
        }
        ("/api/assets/search", maybe_body) => {
            return search::search_route(ctx, query, maybe_body).map(Some);
        }
        ("/api/assets/bulk-update", Some(body)) => edit::bulk(ctx, body, false)?,
        ("/api/licenses/bulk", Some(body)) => edit::licenses(ctx, body)?,
        ("/api/categorize/preview", Some(body)) => {
            categorize::preview(ctx, flag(body, "onlyUnclassified", true))?
        }
        ("/api/categorize/apply", Some(body)) => edit::bulk(ctx, body, true)?,
        (_, None) if let Some(id) = id("/compatible") => {
            let Some(v) = compat::compatible(list_enriched_assets(ctx)?, id, include_manual(query))
            else {
                return Ok(Some((404, json!({"error":"Asset not found"}))));
            };
            v
        }
        (_, Some(body)) if let Some(id) = id("/extra") => upsert_extra(ctx.conn()?, id, body)?,
        _ => return Ok(None),
    };
    Ok(Some((200, result)))
}
