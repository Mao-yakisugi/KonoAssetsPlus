use super::{Lookup, array, s, state};
use crate::{Context, assets, boxes, now, storage};
use anyhow::{Result, ensure};
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

pub(super) const LICENSE_KEYS: [&str; 4] = [
    "allow_modify",
    "allow_redistribute",
    "allow_commercial",
    "require_credit",
];
type Ids = HashMap<String, String>;

const MAX_IMPORT_ITEMS: usize = 20_000;

pub(super) fn restore(
    app: &crate::App,
    job: &crate::library_io::LibraryIo,
    b: &Value,
    map: &Lookup,
    mode: &str,
    committed: impl FnOnce(&mut Context),
) -> Result<Value> {
    let ctx = job.view();
    let mode = if mode.is_empty() {
        "merge".to_owned()
    } else {
        mode.trim().to_lowercase()
    };
    ensure!(
        mode == "merge" || mode == "replace",
        "mode must be 'merge' or 'replace'"
    );
    for key in [
        "boxes",
        "assetBoxes",
        "sharedBoxItems",
        "outfits",
        "assetExtras",
        "assetLicenses",
    ] {
        ensure!(
            array(&b[key]).len() <= MAX_IMPORT_ITEMS,
            "Import bundle exceeds maximum item limit for '{key}' ({MAX_IMPORT_ITEMS})"
        );
    }
    let replace = mode == "replace";
    let (cfg, keys) = state::config_patch(ctx, &b["config"])?;
    let (plugins, count, original) = state::plugin_patch(ctx, &b["plugins"], replace)?;
    let mut prefs = super::object(&b["clientPrefs"]);
    state::redact(&mut prefs, &cfg);
    let lock = crate::protection::library_lock(&ctx.library_root)?;
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    #[cfg(test)]
    crate::library_io::pause_for_test("backup");
    let safety = storage::create_backup(ctx, "pre_migration_import", true)?;
    let mut db = job.migration_writer()?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    job.verify_owner(&tx)?;
    if replace {
        tx.execute_batch(
            "DELETE FROM asset_boxes; DELETE FROM shared_box_items;
            DELETE FROM boxes WHERE is_r18_default=0; DELETE FROM outfits;",
        )?;
    }
    let (ids, boxes, skipped_boxes) = restore_boxes(&tx, b, replace)?;
    let (links, unmatched, shared) = restore_links(&tx, b, &ids, map)?;
    let outfits = restore_outfits(&tx, b, map)?;
    let (extras, licenses) = restore_extras(&tx, b, map)?;
    #[cfg(test)]
    crate::library_io::pause_for_test("transaction");
    // 通常の保存は Context → library_lock の順。逆順で待たず、競合時は再試行を求める。
    let mut live = app
        .try_lock()
        .map_err(|_| anyhow::anyhow!("ライブラリを使用中です。再試行してください"))?;
    job.verify(&live)?;
    live.check_identity()?;
    let mut undo = vec![];
    let result = (|| -> Result<()> {
        undo.push(state::FileChange::apply(ctx.path.clone(), &cfg)?);
        undo.push(state::FileChange::apply_checked(
            state::state_path(ctx)?,
            &plugins,
            original,
        )?);
        tx.commit()?;
        Ok(())
    })();
    if let Err(err) = result {
        let mut failures = Vec::new();
        for file in undo.into_iter().rev() {
            if let Err(e) = file.undo() {
                failures.push(e.to_string());
            }
        }
        if !failures.is_empty() {
            return Err(err.context(failures.join(", ")));
        }
        return Err(err);
    }
    live.config = cfg;
    committed(&mut live);
    drop(live);
    Ok(json!({
        "ok":true,"mode":mode,"safetyBackupId":safety["id"],
        "restored":{"configKeys":keys,"boxes":boxes,"skippedBoxes":skipped_boxes,"assetBoxLinks":links,
            "assetBoxLinksUnmatched":unmatched,"sharedBoxItems":shared,"outfits":outfits,
            "assetExtras":extras,"assetLicenses":licenses,"plugins":count},
        "clientPrefs":prefs
    }))
}

fn restore_boxes(db: &Connection, b: &Value, replace: bool) -> Result<(Ids, usize, usize)> {
    let mut ids = Ids::new();
    let mut names = Ids::new();
    let mut normal = HashSet::new();
    for bx in boxes::list_boxes(db)? {
        let id = s(&bx["id"]).to_owned();
        ids.insert(id.clone(), id.clone());
        if bx["isR18Default"] != true {
            names.insert(s(&bx["name"]).trim().to_lowercase(), id.clone());
            normal.insert(id);
        }
    }
    let mut count = 0;
    let mut skipped = 0;
    for bx in array(&b["boxes"]).iter().filter(|v| v.is_object()) {
        let orig = s(&bx["id"]).trim();
        let name: String = s(&bx["name"]).trim().chars().take(40).collect();
        if name.is_empty() {
            continue;
        }
        let icon: String = s(&bx["icon"]).trim().chars().take(8).collect();
        let protected = bx["isR18Default"] == true || orig == "box-10";
        let hidden = protected || bx["aiHidden"] == true;
        let key = if !orig.is_empty() {
            orig
        } else if protected {
            "box-10"
        } else {
            &name
        };
        let target = if protected || normal.contains(orig) {
            let id = if protected { "box-10" } else { orig };
            db.execute(
                "UPDATE boxes SET name=?, icon=?, ai_hidden=?,updated_at=? WHERE id=?",
                params![name, icon, hidden, now(), id],
            )?;
            count += 1;
            id.to_owned()
        } else if !replace && let Some(id) = names.get(&name.to_lowercase()) {
            id.clone()
        } else {
            if normal.len() >= 300 {
                skipped += 1;
                continue;
            }
            let bx = boxes::create_box(db, &name, &icon, hidden)?;
            let id = s(&bx["id"]).to_owned();
            normal.insert(id.clone());
            names.insert(name.to_lowercase(), id.clone());
            ids.entry(id.clone()).or_insert_with(|| id.clone());
            count += 1;
            id
        };
        ids.insert(key.to_owned(), target);
    }
    Ok((ids, count, skipped))
}

fn restore_links(
    db: &Connection,
    b: &Value,
    ids: &Ids,
    map: &Lookup,
) -> Result<(usize, usize, usize)> {
    let mut links = 0;
    let mut unmatched = 0;
    let mut insert =
        db.prepare("INSERT OR IGNORE INTO asset_boxes(box_id,asset_id,added_at) VALUES(?,?,?)")?;
    let stamp = now();
    for item in array(&b["assetBoxes"]) {
        let Some(bid) = ids.get(s(&item["boxId"]).trim()) else {
            continue;
        };
        if let Some(aid) = map.resolve(item) {
            links += insert.execute(params![bid, aid, stamp])?;
        } else {
            unmatched += 1;
        }
    }
    let mut shared = 0;
    for item in array(&b["sharedBoxItems"]) {
        if let Some(bid) = ids.get(s(&item["boxId"]).trim()) {
            shared += boxes::add_shared(db, bid, std::slice::from_ref(item))?;
        }
    }
    Ok((links, unmatched, shared))
}

fn restore_outfits(db: &Connection, b: &Value, map: &Lookup) -> Result<usize> {
    let mut count = 0;
    for row in array(&b["outfits"]) {
        let id = s(&row["id"]).trim();
        let name = s(&row["name"]).trim();
        if id.is_empty() || name.is_empty() {
            continue;
        }
        let mut seen = HashSet::new();
        let ids: Vec<_> = array(&row["assetRefs"])
            .iter()
            .filter_map(|v| map.resolve(v))
            .filter(|a| seen.insert(*a))
            .collect();
        storage::save_outfit(
            db,
            &json!({"id":id,"name":name,"asset_ids":ids,
            "avatar_id":map.resolve(&row["avatarRef"]).unwrap_or_default(),"notes":boxes::scrub(s(&row["notes"]))}),
        )?;
        count += 1;
    }
    Ok(count)
}

const MAX_SPEC_NOTES_CHARS: usize = 4096;
const MAX_SINGLE_LINE_CHARS: usize = 256;
const MAX_META_CURRENCY_CHARS: usize = 16;
const MAX_META_CAPTURED_AT_CHARS: usize = 64;
const MAX_COMPAT_TAGS: usize = 64;
const MAX_COMPAT_TAG_CHARS: usize = 64;
const MAX_META_PRICE: f64 = 1_000_000_000.0;

fn strip_single_line_controls(input: &str) -> String {
    input.chars().filter(|c| !c.is_control()).collect()
}

fn strip_multiline_controls(input: &str) -> String {
    input
        .chars()
        .filter(|&c| !c.is_control() || c == '\n' || c == '\t')
        .collect()
}

fn sanitize_single_line(raw: &str, max_chars: usize) -> String {
    strip_single_line_controls(&boxes::scrub(raw))
        .trim()
        .chars()
        .take(max_chars)
        .collect()
}

fn sanitize_spec_notes(raw: &str) -> String {
    strip_multiline_controls(&boxes::scrub(raw))
        .chars()
        .take(MAX_SPEC_NOTES_CHARS)
        .collect()
}

fn sanitize_avatar_compat_tags(value: &Value) -> Vec<Value> {
    value
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|item| item.as_str())
        .map(|tag| sanitize_single_line(tag, MAX_COMPAT_TAG_CHARS))
        .filter(|tag| !tag.is_empty())
        .take(MAX_COMPAT_TAGS)
        .map(Value::String)
        .collect()
}

fn sanitize_meta_string(value: &Value, max_chars: usize) -> Option<String> {
    let cleaned = sanitize_single_line(value.as_str()?, max_chars);
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned)
    }
}

fn sanitize_asset_extra_meta(raw_meta: &Value) -> Option<Value> {
    let obj = raw_meta.as_object()?;
    let mut out = serde_json::Map::new();
    // sidecar::normalize_meta が扱う 4 キーのみを厳密な型検証＋scrub付きで受け入れる。
    // トップレベル検証済みキー（spec_notes, manual_fit, avatar_compat_tags, booth_shop_url 等）や
    // 再帰キー "meta" の無検証上書きは一切許可しない。
    if let Some(v) = obj
        .get("source")
        .and_then(|v| sanitize_meta_string(v, MAX_SINGLE_LINE_CHARS))
    {
        out.insert("source".to_string(), Value::String(v));
    }
    if let Some(v) = obj
        .get("currency")
        .and_then(|v| sanitize_meta_string(v, MAX_META_CURRENCY_CHARS))
    {
        out.insert("currency".to_string(), Value::String(v));
    }
    if let Some(v) = obj
        .get("capturedAt")
        .and_then(|v| sanitize_meta_string(v, MAX_META_CAPTURED_AT_CHARS))
    {
        out.insert("capturedAt".to_string(), Value::String(v));
    }
    if let Some(price_val) = obj.get("price") {
        if let Some(u) = price_val.as_u64() {
            if (u as f64) <= MAX_META_PRICE {
                out.insert("price".to_string(), Value::Number(u.into()));
            }
        } else if let Some(p) = price_val.as_f64()
            && p.is_finite()
            && (0.0..=MAX_META_PRICE).contains(&p)
            && let Some(n) = serde_json::Number::from_f64(p)
        {
            out.insert("price".to_string(), Value::Number(n));
        }
    }
    if out.is_empty() {
        None
    } else {
        Some(Value::Object(out))
    }
}

fn build_sanitized_extra_patch(ex: &Value) -> Value {
    let mut patch = json!({
        "manual_fit": ex["manual_fit"].as_bool().unwrap_or(false),
        "avatar_compat_tags": Value::Array(sanitize_avatar_compat_tags(&ex["avatar_compat_tags"])),
        "spec_notes": sanitize_spec_notes(s(&ex["spec_notes"])),
        "booth_shop_url": assets::sanitize_http_url(s(&ex["booth_shop_url"])),
    });
    for key in [
        "release_date",
        "purchase_date",
        "polygon_count",
        "material_count",
    ] {
        patch[key] = sanitize_single_line(s(&ex[key]), MAX_SINGLE_LINE_CHARS).into();
    }
    if let Some(clean_meta) = sanitize_asset_extra_meta(&ex["meta"]) {
        patch["meta"] = clean_meta;
    }
    patch
}

fn build_sanitized_license_patch(lic: &Value) -> Value {
    let mut patch = json!({
        "license_url": assets::sanitize_http_url(s(&lic["license_url"])),
        "notes": boxes::scrub(s(&lic["notes"])),
    });
    for key in LICENSE_KEYS {
        let field = s(&lic[key]);
        patch[key] = if field.is_empty() {
            "unknown".into()
        } else {
            field.into()
        };
    }
    patch
}

fn restore_extras(db: &Connection, b: &Value, map: &Lookup) -> Result<(usize, usize)> {
    let mut extras = 0;
    let mut licenses = 0;
    for ex in array(&b["assetExtras"]) {
        let Some(id) = map.resolve(&ex["assetRef"]) else {
            continue;
        };
        let patch = build_sanitized_extra_patch(ex);
        assets::upsert_extra(db, id, &patch)?;
        extras += 1;
    }
    for lic in array(&b["assetLicenses"]) {
        let Some(id) = map.resolve(&lic["assetRef"]) else {
            continue;
        };
        let patch = build_sanitized_license_patch(lic);
        assets::upsert_license(db, id, &patch)?;
        licenses += 1;
    }
    Ok((extras, licenses))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn meta_cannot_override_top_level_or_bypass_scrub_or_nest_meta() {
        let ex = json!({
            "spec_notes": "line1\nline2\u{0000}\u{0007}\r\tOK",
            "manual_fit": false,
            "avatar_compat_tags": ["ok", 123, true, "", "a\u{0007}b", r"C:\Users\Alice\avatar.fbx"],
            "booth_shop_url": "https://booth.pm/ja/items/12345",
            "meta": {
                "spec_notes": "C:\\Users\\Alice\\secret.txt\u{0007}\u{001b}",
                "manual_fit": true,
                "avatar_compat_tags": "not-an-array",
                "booth_shop_url": "https://evil.example/override",
                "meta": { "spec_notes": "nested-bypass" },
                "source": "booth\u{0000} C:\\Users\\Alice\\leak.psd",
                "price": 1500,
                "currency": "JPY\u{0007}",
                "capturedAt": "2026-01-01T00:00:00Z"
            }
        });
        let patch = build_sanitized_extra_patch(&ex);
        assert_eq!(patch["spec_notes"], "line1\nline2\tOK");
        assert_eq!(patch["manual_fit"], false);
        assert_eq!(
            patch["avatar_compat_tags"],
            json!(["ok", "ab", "[local-path-redacted]"])
        );
        assert_eq!(patch["booth_shop_url"], "https://booth.pm/ja/items/12345");
        let meta = patch["meta"].as_object().unwrap();
        assert!(!meta.contains_key("spec_notes"));
        assert!(!meta.contains_key("manual_fit"));
        assert!(!meta.contains_key("avatar_compat_tags"));
        assert!(!meta.contains_key("booth_shop_url"));
        assert!(!meta.contains_key("meta"));
        assert_eq!(
            meta.get("source").and_then(|v| v.as_str()),
            Some("booth [local-path-redacted]")
        );
        assert_eq!(meta.get("price").and_then(|v| v.as_u64()), Some(1500));
        assert_eq!(meta.get("currency").and_then(|v| v.as_str()), Some("JPY"));
        assert_eq!(
            meta.get("capturedAt").and_then(|v| v.as_str()),
            Some("2026-01-01T00:00:00Z")
        );
    }

    #[test]
    fn enforces_length_and_count_limits_and_rejects_invalid_types() {
        let tags: Vec<Value> = (0..100).map(|i| json!(format!("tag-{i}"))).collect();
        let ex = json!({
            "spec_notes": "x".repeat(MAX_SPEC_NOTES_CHARS + 200),
            "manual_fit": "true",
            "avatar_compat_tags": tags,
            "meta": {
                "source": "s".repeat(500),
                "price": "free",
                "currency": 99,
                "capturedAt": ["2026-01-01"]
            }
        });
        let patch = build_sanitized_extra_patch(&ex);
        assert_eq!(
            patch["spec_notes"].as_str().unwrap().chars().count(),
            MAX_SPEC_NOTES_CHARS
        );
        assert_eq!(patch["manual_fit"], false);
        assert_eq!(
            patch["avatar_compat_tags"].as_array().unwrap().len(),
            MAX_COMPAT_TAGS
        );
        let meta = patch["meta"].as_object().unwrap();
        assert_eq!(
            meta["source"].as_str().unwrap().chars().count(),
            MAX_SINGLE_LINE_CHARS
        );
        assert!(!meta.contains_key("price"));
        assert!(!meta.contains_key("currency"));
        assert!(!meta.contains_key("capturedAt"));

        // 非オブジェクト・負値・NaN相当の価格・ネストのみの meta は無視される
        let bad_ex = json!({
            "meta": {
                "meta": { "source": "nested" },
                "price": -100
            }
        });
        let bad_patch = build_sanitized_extra_patch(&bad_ex);
        assert!(bad_patch.get("meta").is_none());
    }

    #[test]
    fn find03_rejects_malicious_and_invalid_urls_in_import_and_sidecar() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let db = crate::db::open(&dir.path().join("test.db"))?;
        let long_url = format!(
            "{}{}",
            concat!("https", "://example.test/"),
            "a".repeat(assets::MAX_SAFE_URL_LEN)
        );
        let bad_urls = [
            "javascript:alert(1)",
            "JavaScript:alert(1)",
            "java\tscript:alert(1)",
            "data:text/html,<script>alert(1)</script>",
            concat!("file", ":///C:/Windows/win.ini"),
            r"C:\Users\Alice\license.txt",
            r"\\server\share\file",
            "/relative/path",
            "//evil.test/path",
            "https:no-slashes.test",
            concat!("https", "://"),
            concat!("https", "://evil.test/foo\r\nbar"),
            concat!("https", "://evil.test/foo\u{0000}bar"),
            concat!("https", "://user@evil.test/phish"),
            long_url.as_str(),
        ];
        for bad in bad_urls {
            let ex_patch = build_sanitized_extra_patch(&json!({ "booth_shop_url": bad }));
            assert_eq!(
                ex_patch["booth_shop_url"], "",
                "import extra must reject {bad}"
            );
            let lic_patch = build_sanitized_license_patch(&json!({ "license_url": bad }));
            assert_eq!(
                lic_patch["license_url"], "",
                "import license must reject {bad}"
            );
            let stored_ex = assets::upsert_extra(&db, "a1", &json!({ "booth_shop_url": bad }))?;
            assert_eq!(
                stored_ex["booth_shop_url"], "",
                "sidecar upsert_extra must reject {bad}"
            );
            let stored_lic = assets::upsert_license(&db, "a1", &json!({ "license_url": bad }))?;
            assert_eq!(
                stored_lic["license_url"], "",
                "sidecar upsert_license must reject {bad}"
            );
        }
        for good in [
            concat!("https", "://booth.pm/ja/items/12345"),
            concat!("http", "://vn3.org/terms?lang=ja"),
        ] {
            let ex_patch = build_sanitized_extra_patch(&json!({ "booth_shop_url": good }));
            assert_eq!(ex_patch["booth_shop_url"], good);
            let lic_patch = build_sanitized_license_patch(&json!({ "license_url": good }));
            assert_eq!(lic_patch["license_url"], good);
            let stored_ex = assets::upsert_extra(&db, "a2", &json!({ "booth_shop_url": good }))?;
            assert_eq!(stored_ex["booth_shop_url"], good);
            let stored_lic = assets::upsert_license(&db, "a2", &json!({ "license_url": good }))?;
            assert_eq!(stored_lic["license_url"], good);
        }
        Ok(())
    }
}
