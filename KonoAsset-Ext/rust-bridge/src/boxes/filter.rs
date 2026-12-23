use super::{R18, array, codec, flag, s, storage};
use crate::{Context, assets};
use anyhow::Result;
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

const DEFAULTS: &[&str] = &[
    "r-18",
    "r18",
    "r-18g",
    "r18g",
    "18禁",
    "nsfw",
    "成人向け",
    "成年向け",
    "erotic",
    "hentai",
    "センシティブ",
];
fn contains_ascii_ignore_case(haystack: &[u8], needle: &[u8]) -> bool {
    if needle.is_empty() {
        return true;
    }
    haystack
        .windows(needle.len())
        .any(|w| w.eq_ignore_ascii_case(needle))
}

fn contains_ascii_word_ignore_case(text: &str, keyword: &str) -> bool {
    text.split(|c: char| !c.is_ascii_alphanumeric())
        .any(|token| token.eq_ignore_ascii_case(keyword))
}

pub(crate) struct Filter {
    ascii_words: Vec<String>,
    ascii_substrings: Vec<String>,
    unicode_substrings: Vec<String>,
}

impl Filter {
    pub fn new(config: &Value) -> Self {
        let mut keywords: Vec<_> = array(&config["sensitive_keywords"])
            .iter()
            .map(|x| s(x).trim().to_lowercase())
            .filter(|x| !x.is_empty())
            .collect();
        if keywords.is_empty() {
            keywords.extend(DEFAULTS.iter().map(|&x| x.to_owned()));
        }
        let mut ascii_words = Vec::new();
        let mut ascii_substrings = Vec::new();
        let mut unicode_substrings = Vec::new();
        for k in keywords {
            if k.is_ascii() && k.bytes().all(|c| c.is_ascii_alphanumeric()) {
                ascii_words.push(k);
            } else if k.is_ascii() {
                ascii_substrings.push(k);
            } else {
                unicode_substrings.push(k);
            }
        }
        Self {
            ascii_words,
            ascii_substrings,
            unicode_substrings,
        }
    }
    fn sensitive_field(&self, text: &str) -> bool {
        if text.is_empty() {
            return false;
        }
        let bytes = text.as_bytes();
        if self
            .ascii_words
            .iter()
            .any(|k| contains_ascii_word_ignore_case(text, k))
            || self
                .ascii_substrings
                .iter()
                .any(|k| contains_ascii_ignore_case(bytes, k.as_bytes()))
        {
            return true;
        }
        if self.unicode_substrings.is_empty() {
            return false;
        }
        // Unicode キーワードは ASCII のみのテキストにはほぼ含まれないため、非 ASCII 文字があるか直接照合する。
        if text.is_ascii() {
            return false;
        }
        let lower = text.to_lowercase();
        self.unicode_substrings.iter().any(|k| lower.contains(k))
    }
    pub fn sensitive(&self, it: &Value) -> bool {
        if flag(&it["extra"]["is_adult"]) {
            return true;
        }
        let desc = if it["description"].is_object() {
            &it["description"]
        } else {
            it
        };
        self.sensitive_field(s(&desc["name"]))
            || self.sensitive_field(s(&it["category"]))
            || array(&desc["tags"])
                .iter()
                .any(|t| self.sensitive_field(s(t)))
            || self.sensitive_field(s(&desc["memo"]))
    }
}
pub(crate) struct Library {
    pub boxes: Vec<Value>,
    pub assets: Vec<Value>,
    pub hidden: BTreeSet<String>,
    pub sensitive: BTreeSet<String>,
    pub restricted: BTreeSet<String>,
    pub links: storage::Links,
    pub filter: Filter,
}
impl Library {
    pub fn read(ctx: &Context) -> Result<Self> {
        Self::from_assets(ctx, assets::box_assets(ctx)?)
    }

    pub(crate) fn from_assets(ctx: &Context, assets: Vec<Value>) -> Result<Self> {
        let db = ctx.conn()?;
        let boxes = storage::list_boxes(db)?;
        let hidden: BTreeSet<_> = boxes
            .iter()
            .filter(|b| flag(&b["aiHidden"]) || flag(&b["isR18Default"]))
            .map(|b| s(&b["id"]).to_owned())
            .chain([R18.into()])
            .collect();
        let links = storage::links(db)?;
        let filter = Filter::new(&ctx.config);
        let mut sensitive = BTreeSet::new();
        let mut restricted = BTreeSet::new();
        for asset in &assets {
            let id = s(&asset["id"]);
            if id.is_empty() {
                continue;
            }
            let bids = links.boxes.get(id);
            if filter.sensitive(asset) || bids.is_some_and(|b| b.iter().any(|i| i == R18)) {
                restricted.insert(id.to_owned());
                sensitive.insert(id.to_owned());
            } else if s(&asset["extra"]["sensitive_override"])
                .trim()
                .eq_ignore_ascii_case("force_hide")
                || bids.is_some_and(|b| b.iter().any(|i| hidden.contains(i)))
            {
                sensitive.insert(id.to_owned());
            }
        }
        Ok(Self {
            boxes,
            assets,
            hidden,
            sensitive,
            restricted,
            links,
            filter,
        })
    }
}

fn take_field(map: &mut serde_json::Map<String, Value>, key: &str) -> Value {
    map.remove(key).unwrap_or(Value::Null)
}

fn take_string(map: &mut serde_json::Map<String, Value>, key: &str) -> Value {
    match map.remove(key) {
        Some(v @ Value::String(_)) => v,
        _ => Value::String(String::new()),
    }
}

fn take_array(map: &mut serde_json::Map<String, Value>, key: &str) -> Value {
    match map.remove(key) {
        Some(v @ Value::Array(_)) => v,
        _ => Value::Array(Vec::new()),
    }
}

pub(super) fn metadata(a: &Value) -> Value {
    metadata_owned(a.clone())
}

fn metadata_owned(mut a: Value) -> Value {
    let Some(mut obj) = a.as_object_mut().map(std::mem::take) else {
        return json!({});
    };
    let mut desc = match obj.remove("description") {
        Some(Value::Object(m)) => m,
        _ => serde_json::Map::new(),
    };
    let mut link = obj
        .get("extra")
        .map(|e| codec::url(s(&e["booth_url"])))
        .unwrap_or_default();
    let booth_item_id = take_field(&mut desc, "boothItemId");
    if link.is_empty()
        && let Some(id) = codec::booth_id(&booth_item_id)
    {
        link = codec::canonical(id);
    }
    let created_at = match desc.remove("createdAt") {
        Some(v) if !v.is_null() => v,
        _ => json!(0),
    };
    let mut out = serde_json::Map::with_capacity(11);
    out.insert("name".to_owned(), take_string(&mut desc, "name"));
    out.insert("creator".to_owned(), take_string(&mut desc, "creator"));
    out.insert("assetType".to_owned(), take_string(&mut obj, "assetType"));
    out.insert("category".to_owned(), take_string(&mut obj, "category"));
    out.insert("tags".to_owned(), take_array(&mut desc, "tags"));
    out.insert(
        "supportedAvatars".to_owned(),
        take_array(&mut obj, "supportedAvatars"),
    );
    out.insert(
        "dependencies".to_owned(),
        take_array(&mut desc, "dependencies"),
    );
    out.insert("boothItemId".to_owned(), booth_item_id);
    out.insert("boothUrl".to_owned(), Value::String(link));
    out.insert("createdAt".to_owned(), created_at);
    out.insert(
        "publishedAt".to_owned(),
        take_field(&mut desc, "publishedAt"),
    );
    Value::Object(out)
}
pub(super) fn list(ctx: &Context) -> Result<Value> {
    let lib = Library::read(ctx)?;
    let mut meta = BTreeMap::new();
    for mut a in lib.assets {
        let id = a
            .as_object_mut()
            .and_then(|m| m.remove("id"))
            .and_then(|v| match v {
                Value::String(s) => Some(s),
                _ => None,
            })
            .unwrap_or_default();
        if !id.is_empty() && !lib.restricted.contains(&id) {
            meta.insert(id, metadata_owned(a));
        }
    }
    let mut shared: BTreeMap<String, Vec<Value>> = BTreeMap::new();
    for it in storage::list_shared(ctx.conn()?)? {
        if it["boxId"] != R18 && !lib.filter.sensitive(&it) {
            shared
                .entry(s(&it["boxId"]).to_owned())
                .or_default()
                .push(it);
        }
    }
    Ok(
        json!({"boxes":lib.boxes,"libraryId":ctx.library_id,"assetBoxMap":lib.links.boxes,
        "boxAssetAddedMap":lib.links.times,"sharedBoxItems":shared,"sensitiveAssetIds":lib.sensitive,
        "aiHiddenBoxIds":lib.hidden,"maxNormalBoxes":storage::LIMIT,"normalBoxCount":lib.boxes.iter().filter(|b|!flag(&b["isR18Default"])).count(),
        "r18BoxId":R18,"assetMetaMap":meta}),
    )
}
