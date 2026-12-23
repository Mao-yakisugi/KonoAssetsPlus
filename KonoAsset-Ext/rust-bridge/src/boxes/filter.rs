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
pub(crate) struct Filter(Vec<String>);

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
        Self(keywords)
    }
    fn sensitive_text(&self, text: &str) -> bool {
        let text = text.to_lowercase();
        self.0.iter().any(|k| {
            if k.bytes().all(|c| c.is_ascii_alphanumeric()) {
                text.split(|c: char| !c.is_ascii_alphanumeric())
                    .any(|token| token == k)
            } else {
                text.contains(k)
            }
        })
    }
    pub fn sensitive(&self, it: &Value) -> bool {
        let desc = if it["description"].is_object() {
            &it["description"]
        } else {
            it
        };
        let tags = array(&desc["tags"])
            .iter()
            .map(s)
            .collect::<Vec<_>>()
            .join(" ");
        flag(&it["extra"]["is_adult"])
            || self.sensitive_text(&format!(
                "{} {} {} {}",
                s(&desc["name"]),
                s(&it["category"]),
                tags,
                s(&desc["memo"])
            ))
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

pub(super) fn metadata(a: &Value) -> Value {
    let d = &a["description"];
    let mut link = codec::url(s(&a["extra"]["booth_url"]));
    if link.is_empty()
        && let Some(id) = codec::booth_id(&d["boothItemId"])
    {
        link = codec::canonical(id);
    }
    json!({"name":s(&d["name"]),"creator":s(&d["creator"]),"assetType":s(&a["assetType"]),"category":s(&a["category"]),
        "tags":array(&d["tags"]),"supportedAvatars":array(&a["supportedAvatars"]),"dependencies":array(&d["dependencies"]),
        "boothItemId":d["boothItemId"],"boothUrl":link,"createdAt":d.get("createdAt").filter(|v|!v.is_null()).cloned().unwrap_or(json!(0)),
        "publishedAt":d["publishedAt"]})
}
pub(super) fn list(ctx: &Context) -> Result<Value> {
    let lib = Library::read(ctx)?;
    let mut meta = BTreeMap::new();
    for a in &lib.assets {
        let id = s(&a["id"]);
        if !id.is_empty() && !lib.restricted.contains(id) {
            meta.insert(id, metadata(a));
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
