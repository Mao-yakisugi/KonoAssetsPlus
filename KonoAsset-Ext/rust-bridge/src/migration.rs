//! 引っ越し用 JSON。元のファイルや実行権限は移行しない。
mod export;
mod import;
mod state;

use crate::{Context, store};
use anyhow::{Result, ensure};
use serde_json::{Value, json};
use std::collections::HashMap;

const FORMAT: &str = "konoasset-plus-migration-v1";
const SAFE: &[&str] = &[
    "ui_theme",
    "ui_lang",
    "ui_lang_auto",
    "watch_extensions",
    "booth_auto_mode",
    "booth_auto_register_purchased",
    "booth_capture_unpurchased",
    "r18_import_enabled",
    "sensitive_keywords",
    "unity_toggle_hotkey_enabled",
    "unity_toggle_hotkey",
    "app_shortcuts_enabled",
];

fn s(v: &Value) -> &str {
    v.as_str().unwrap_or_default()
}
fn array(v: &Value) -> &[Value] {
    v.as_array().map_or(&[], Vec::as_slice)
}
fn object(v: &Value) -> Value {
    if v.is_object() { v.clone() } else { json!({}) }
}
fn number(v: &Value) -> Option<u64> {
    v.as_u64().or_else(|| s(v).trim().parse().ok())
}
fn names(v: &Value) -> (String, String) {
    (
        s(&v["name"]).trim().to_lowercase(),
        s(&v["creator"]).trim().to_lowercase(),
    )
}

#[derive(Default)]
struct Lookup {
    refs: HashMap<String, Value>,
    booth: HashMap<u64, String>,
    names: HashMap<(String, String), String>,
}

impl Lookup {
    fn load(ctx: &Context) -> Result<Self> {
        let mut map = Self::default();
        store::visit_assets_ref(&ctx.library_root, |_, asset| map.insert(asset))?;
        Ok(map)
    }
    fn insert(&mut self, asset: &Value) {
        let id = s(&asset["id"]).trim();
        if id.is_empty() {
            return;
        }
        let desc = &asset["description"];
        let booth = number(&desc["boothItemId"]);
        if let Some(n) = booth {
            self.booth.entry(n).or_insert_with(|| id.to_owned());
        }
        let pair = names(desc);
        if !pair.0.is_empty() {
            self.names.entry(pair).or_insert_with(|| id.to_owned());
        }
        self.refs.insert(
            id.to_owned(),
            json!({"assetId":id,"boothItemId":booth,
            "name":s(&desc["name"]),"creator":s(&desc["creator"])}),
        );
    }
    fn reference(&self, id: &str) -> Value {
        self.refs
            .get(id)
            .cloned()
            .unwrap_or_else(|| json!({"assetId":id,"boothItemId":null,"name":"","creator":""}))
    }
    fn resolve(&self, item: &Value) -> Option<&str> {
        self.refs
            .get_key_value(s(&item["assetId"]).trim())
            .map(|(k, _)| k.as_str())
            .or_else(|| {
                self.booth
                    .get(&number(&item["boothItemId"])?)
                    .map(String::as_str)
            })
            .or_else(|| self.names.get(&names(item)).map(String::as_str))
    }
}

fn preview(bundle: &Value, map: &Lookup) -> Value {
    let cfg = &bundle["config"];
    let keys: Vec<_> = SAFE
        .iter()
        .copied()
        .filter(|k| cfg.get(*k).is_some())
        .collect();
    let mut matched = 0;
    let mut unmatched = 0;
    for item in array(&bundle["assetBoxes"])
        .iter()
        .filter(|i| i.is_object())
    {
        if map.resolve(item).is_some() {
            matched += 1
        } else {
            unmatched += 1
        }
    }
    json!({
        "ok":true,"format":FORMAT,"exportedAt":s(&bundle["exportedAt"]),"appVersion":s(&bundle["appVersion"]),
        "counts":{"configKeys":keys.len(),"boxes":array(&bundle["boxes"]).len(),
            "assetBoxLinksTotal":matched+unmatched,"assetBoxLinksMatched":matched,"assetBoxLinksUnmatched":unmatched,
            "sharedBoxItems":array(&bundle["sharedBoxItems"]).len(),"outfits":array(&bundle["outfits"]).len(),
            "assetExtras":array(&bundle["assetExtras"]).len(),"assetLicenses":array(&bundle["assetLicenses"]).len(),
            "plugins":bundle["plugins"].as_object().map_or(0,|m|m.len()),
            "hasClientPrefs":bundle["clientPrefs"].as_object().is_some_and(|p|!p.is_empty())},
        "configKeys":keys,
        "securityNoteCode":"migration_security_note_excluded",
        "securityNote":"認証トークン・MCP/API有効化状態・ネイティブプラグイン許可は安全のため自動復元されません。"
    })
}

pub(crate) fn route(
    app: &crate::App,
    mut job: crate::library_io::LibraryIo,
    path: &str,
    body: Option<&Value>,
    committed: impl FnOnce(&mut Context),
) -> Result<Option<(u16, Value)>> {
    if path == "/api/migration/export" {
        job.open_reader()?;
    }
    let ctx = job.view();
    let result = match (path, body) {
        ("/api/migration/export", _) => {
            let map = Lookup::load(ctx)?;
            let prefs = body
                .and_then(|v| v.get("clientPrefs"))
                .unwrap_or(&Value::Null);
            let bundle = export::bundle(ctx, &map, prefs)?;
            let counts = preview(&bundle, &map);
            job.current(app)?.check_identity()?;
            let mut out = json!({"ok":true,"preview":counts});
            out["bundle"] = bundle;
            out
        }
        ("/api/migration/preview" | "/api/migration/import", Some(input)) => {
            let decoded;
            let value = if input["bundle"].is_null()
                && let Some(raw) = input["bundleJson"].as_str()
            {
                decoded = serde_json::from_str::<Value>(raw)
                    .map_err(|e| anyhow::anyhow!("JSON形式が不正です: {e}"))?;
                &decoded
            } else {
                &input["bundle"]
            };
            ensure!(
                value.is_object(),
                "バックアップJSONの形式が正しくありません（オブジェクトである必要があります）"
            );
            ensure!(
                value["format"] == FORMAT,
                "未対応のバックアップ形式です（期待: {FORMAT}）"
            );
            let map = Lookup::load(ctx)?;
            if path.ends_with("/preview") {
                let result = preview(value, &map);
                job.current(app)?.check_identity()?;
                result
            } else {
                import::restore(app, &job, value, &map, s(&input["mode"]), committed)?
            }
        }
        _ => return Ok(None),
    };
    Ok(Some((200, result)))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn lookup_prefers_exact_id_then_first_booth_then_normalized_name() {
        let mut idx = Lookup::default();
        for (id, name) in [("a", "First"), ("b", "Second")] {
            idx.insert(
                &json!({"id":id,"description":{"name":name,"creator":"Creator","boothItemId":12}}),
            );
        }
        assert_eq!(
            idx.resolve(&json!({"assetId":"b","boothItemId":12})),
            Some("b")
        );
        assert_eq!(idx.resolve(&json!({"boothItemId":"12"})), Some("a"));
        assert_eq!(
            idx.resolve(&json!({"name":"  second","creator":"CREATOR"})),
            Some("b")
        );
        assert_eq!(idx.resolve(&json!({})), None);
    }
}
