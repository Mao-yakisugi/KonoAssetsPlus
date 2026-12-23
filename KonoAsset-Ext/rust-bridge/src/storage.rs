//! 容量集計、重複検出、バックアップとコーデの内部 API。
mod backups;
mod hashes;
pub(crate) mod outfits;

pub(crate) use backups::create_backup;
pub(crate) use outfits::{list_outfits, save_outfit};

use crate::{Context, protection::library_lock};
use anyhow::{Result, bail};
use serde_json::{Value, json};

fn text(value: &Value) -> String {
    match value {
        Value::Null | Value::Bool(false) => String::new(),
        Value::Bool(true) => "True".into(),
        Value::String(s) => s.clone(),
        _ => value.to_string(),
    }
}

fn safe_name(name: &str) -> bool {
    !name.is_empty()
        && name.trim() == name
        && !name.ends_with('.')
        && !name.contains("..")
        && !name.contains(['/', '\\', '\0', ':'])
}

fn item_id<'a>(path: &'a str, prefix: &str, suffix: &str) -> Option<&'a str> {
    path.strip_prefix(prefix)?.strip_suffix(suffix)
}

pub(crate) fn route(
    ctx: &Context,
    path: &str,
    query: &str,
    body: Option<&Value>,
) -> Result<Option<(u16, Value)>> {
    let result = match (path, body) {
        ("/api/hashes/duplicates", None) => json!({"groups": hashes::duplicates(ctx.conn()?)?}),
        ("/api/hashes/scan", Some(_)) => hashes::scan(ctx.conn()?, &ctx.library_root)?,
        ("/api/storage/analyze", None) => {
            let mut top = 30;
            if let Some((_, s)) =
                form_urlencoded::parse(query.as_bytes()).find(|(k, v)| k == "topN" && !v.is_empty())
            {
                let Ok(n) = s.trim().parse::<i64>() else {
                    bail!("invalid literal for int() with base 10: '{s}'")
                };
                top = n.clamp(1, 200) as usize;
            }
            hashes::analyze(ctx, top)?
        }
        ("/api/outfits", None) => json!({"items": list_outfits(ctx.conn()?)?}),
        ("/api/outfits", Some(data)) => save_outfit(ctx.conn()?, data)?,
        (p, None) if let Some(id) = item_id(p, "/api/outfits/", "/credits") => {
            let Some(outfit) = outfits::get(ctx.conn()?, id.trim_matches('/'))? else {
                return Ok(Some((404, json!({"error":"Outfit not found"}))));
            };
            outfits::credits(&outfit, crate::assets::list_enriched_assets(ctx)?)
        }
        (p, Some(_)) if let Some(id) = item_id(p, "/api/outfits/", "/delete") => {
            let id = id.trim_matches('/');
            if ctx
                .conn()?
                .execute("DELETE FROM outfits WHERE id=?", [id])?
                == 0
            {
                return Ok(Some((404, json!({"error":"Outfit not found"}))));
            }
            json!({"deletedOutfitId":id})
        }
        (p, _) if p == "/api/backups" || p.starts_with("/api/backups/") => {
            let lock = library_lock(&ctx.library_root)?;
            let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
            return backups::route(ctx, p, body);
        }
        _ => return Ok(None),
    };
    Ok(Some((200, result)))
}
