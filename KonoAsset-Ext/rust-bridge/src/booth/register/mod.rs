mod backfill;
mod media;
#[cfg(test)]
mod tests;

use super::*;
use crate::{boxes::Filter, config};

pub(crate) use backfill::backfill_thumbnails_unlocked;
#[cfg(test)]
pub(super) use backfill::backfill_thumbnails_unlocked_with;
use media::Staged;
pub(super) use media::{fetch_thumbnail_with_fallback, is_low_res_booth_thumbnail};
pub(crate) use media::{is_valid_image_file, mark_adult, sniff_image_ext};

type ThumbCache = HashMap<i64, Option<(&'static str, Vec<u8>)>>;

fn load_booth_items_by_id(ctx: &Context, captured: &[Value]) -> Result<HashMap<i64, Value>> {
    let mut by_id: HashMap<i64, Value> = crawl::items(ctx.conn()?)?
        .into_iter()
        .filter_map(|v| v["booth_item_id"].as_i64().map(|id| (id, v)))
        .collect();
    for it in captured {
        if let Some(bid) = it["booth_item_id"].as_i64()
            && let Some(row) = by_id.get_mut(&bid)
        {
            for key in ["description", "meta", "license"] {
                if !it[key].is_null() {
                    row[key] = it[key].clone();
                }
            }
        }
    }
    Ok(by_id)
}

pub(crate) fn booth_unlocked(app: &crate::App, body: &Value) -> Result<Value> {
    let target_ids = ids(body)?;
    let allow_if_running = {
        let ctx = app
            .lock()
            .map_err(|_| anyhow::anyhow!("設定を取得できません"))?;
        crate::resolve_allow_if_running(&ctx.config, body)
    };
    booth_items_unlocked_with(
        app,
        body,
        &target_ids,
        &[],
        allow_if_running,
        fetch_thumbnail_with_fallback,
    )
}

pub(super) fn booth_items_unlocked(
    app: &crate::App,
    opts: &Value,
    ids: &[i64],
    captured: &[Value],
    allow_if_running: bool,
) -> Result<Value> {
    booth_items_unlocked_with(
        app,
        opts,
        ids,
        captured,
        allow_if_running,
        fetch_thumbnail_with_fallback,
    )
}

fn registration_kind(opts: &Value) -> Result<&str> {
    let kind = if flag(opts, "assetType", false) {
        string(&opts["assetType"])
    } else {
        "AvatarWearable"
    };
    ensure!(
        store::ASSET_TYPE_FILES
            .iter()
            .any(|(name, _)| *name == kind),
        "Unknown assetType: {kind}"
    );
    Ok(kind)
}

fn existing_booth_ids(assets: &[Value]) -> HashSet<i64> {
    assets
        .iter()
        .filter_map(|a| a["description"]["boothItemId"].as_i64())
        .collect()
}

pub(super) fn booth_items_unlocked_with<F>(
    app: &crate::App,
    opts: &Value,
    ids: &[i64],
    captured: &[Value],
    allow_if_running: bool,
    mut thumb_fetcher: F,
) -> Result<Value>
where
    F: FnMut(i64, &str) -> Option<(&'static str, Vec<u8>)>,
{
    registration_kind(opts)?;
    let skip_existing = flag(opts, "skipExisting", true);
    let (expected_library_id, thumb_targets): (Option<String>, Vec<(i64, String)>) = {
        let ctx = app
            .lock()
            .map_err(|_| anyhow::anyhow!("設定を取得できません"))?;
        ctx.check_import_with(allow_if_running)?;
        let by_id = load_booth_items_by_id(&ctx, captured)?;
        let mut existing_ids = existing_booth_ids(&store::list_all_assets(&ctx.library_root)?);
        let mut queued = HashSet::new();
        let mut targets = Vec::new();
        for id in ids {
            let Some(item) = by_id.get(id) else {
                continue;
            };
            if !existing_ids.insert(*id) && skip_existing {
                continue;
            }
            if queued.insert(*id) {
                targets.push((*id, string(&item["thumbnail_url"]).trim().to_owned()));
            }
        }
        (ctx.library_id.clone(), targets)
    };

    // M-01: サムネイル取得の外部 HTTP 通信は Mutex<Context> を解放した状態で実行する。
    let mut thumbs: ThumbCache = HashMap::with_capacity(thumb_targets.len());
    for (bid, primary_url) in thumb_targets {
        let fetched = thumb_fetcher(bid, &primary_url);
        thumbs.insert(bid, fetched);
    }

    let ctx = app
        .lock()
        .map_err(|_| anyhow::anyhow!("設定を取得できません"))?;
    ensure!(
        ctx.library_id == expected_library_id,
        "ライブラリが変更されました。画面を再読み込みしてください"
    );
    ctx.check_identity()?;
    ctx.check_import_with(allow_if_running)?;
    let by_id = load_booth_items_by_id(&ctx, captured)?;
    let items = ids.iter().filter_map(|id| by_id.get(id));
    register_with_thumbs(&ctx, opts, items, Some(&thumbs), false, allow_if_running)
}

pub(crate) fn vtyle_unlocked(app: &crate::App, body: &Value) -> Result<Value> {
    vtyle_unlocked_with(app, body, web::vtyle)
}

pub(super) fn vtyle_unlocked_with<F>(
    app: &crate::App,
    body: &Value,
    mut vtyle_fetcher: F,
) -> Result<Value>
where
    F: FnMut(&str) -> Result<Value>,
{
    registration_kind(body)?;
    let (expected_library_id, allow_if_running) = {
        let ctx = app
            .lock()
            .map_err(|_| anyhow::anyhow!("設定を取得できません"))?;
        let allow = crate::resolve_allow_if_running(&ctx.config, body);
        ctx.check_import_with(allow)?;
        (ctx.library_id.clone(), allow)
    };

    // M-01: VTYLE メタデータ取得の外部 HTTP 通信は Mutex<Context> を解放した状態で実行する。
    let mut items = values(&body["items"]).to_vec();
    if items.is_empty() {
        let mut seen = HashSet::new();
        for id in string(&body["text"])
            .lines()
            .filter_map(parse_vtyle)
            .filter(|s| seen.insert(*s))
        {
            items.push(vtyle_fetcher(id).unwrap_or_else(|_| {
                json!({
                    "productId":id,"url":format!("https://shop.vtyle.com/products/{id}"),
                    "title":format!("VTYLE Product {id}"),"creator":"VTYLE Shop"
                })
            }));
        }
    }

    let ctx = app
        .lock()
        .map_err(|_| anyhow::anyhow!("設定を取得できません"))?;
    ensure!(
        ctx.library_id == expected_library_id,
        "ライブラリが変更されました。画面を再読み込みしてください"
    );
    ctx.check_identity()?;
    ctx.check_import_with(allow_if_running)?;
    let empty = ThumbCache::new();
    register_with_thumbs(&ctx, body, &items, Some(&empty), true, allow_if_running)
}

fn vtyle_url(item: &Value) -> String {
    let url = string(&item["url"])
        .trim()
        .split('?')
        .next()
        .unwrap_or_default()
        .trim_end_matches('/');
    let pid = field(item, "productId");
    if url.is_empty() && !pid.is_empty() {
        format!("https://shop.vtyle.com/products/{pid}")
    } else {
        url.to_owned()
    }
}

fn memo(item: &Value, url: &str, vtyle: bool) -> String {
    if vtyle {
        return if url.is_empty() {
            "VTYLE Shop".into()
        } else {
            format!("VTYLE: {url}")
        };
    }
    let mut lines = vec![format!("BOOTH: {url}")];
    for (k, label) in [("price", "価格"), ("category_hint", "BOOTHカテゴリ")] {
        if flag(item, k, false) {
            lines.push(format!("{label}: {}", string(&item[k])))
        }
    }
    if flag(item, "description", false) {
        lines.push(String::new());
        lines.push(
            string(&item["description"])
                .trim()
                .chars()
                .take(1500)
                .collect(),
        );
    }
    lines.join("\n")
}

struct Product<'a> {
    item: &'a Value,
    id: Option<i64>,
    url: String,
    fallback: String,
    creator_default: &'static str,
    hint: &'a str,
    raw_tags: Value,
}

impl Product<'_> {
    fn entry(
        &self,
        record: &Value,
        category: &str,
        auto: &Value,
        expand: bool,
        adult: bool,
    ) -> Value {
        let item = self.item;
        let (source, avatars) = if self.id.is_some() {
            ("booth", json!(record::avatars(auto, expand)))
        } else {
            ("vtyle", json!(values(&auto["effectiveAvatars"])))
        };
        let mut entry = json!({
            "id": record["id"],
            "url": self.url,
            "name": record["description"]["name"],
            "category": category,
            "genreChain": values(&auto["genreChain"]),
            "detectedAvatars": avatars,
            "meta": record::meta(&item["meta"], source, &item["price"])
        });
        if let Some(id) = self.id {
            entry["boothItemId"] = json!(id);
            entry["isAdult"] = json!(adult);
            entry["license"] = resolve_booth_license(item, string(&item["description"]));
        }
        entry
    }
}

#[derive(Default)]
struct RegistrationBatch {
    existing_ids: HashSet<i64>,
    existing_urls: HashSet<String>,
    added: Vec<Value>,
    skipped: Vec<Value>,
    registered: Vec<i64>,
    restricted: HashSet<String>,
}

impl RegistrationBatch {
    fn new(ctx: &Context, all: &[Value], vtyle: bool) -> Result<Self> {
        let existing_ids = existing_booth_ids(all);
        let mut existing_urls = HashSet::new();
        if vtyle {
            let extra = assets::list_extras(ctx.conn()?)?;
            for a in all {
                existing_urls.insert(
                    string(&extra[string(&a["id"])]["booth_shop_url"])
                        .trim_end_matches('/')
                        .to_owned(),
                );
            }
        }
        Ok(Self {
            existing_ids,
            existing_urls,
            ..Self::default()
        })
    }

    fn select<'a>(
        &mut self,
        item: &'a Value,
        opts: &Value,
        vtyle: bool,
    ) -> Result<Option<Product<'a>>> {
        if vtyle {
            let url = vtyle_url(item);
            if !url.is_empty() && !self.existing_urls.insert(url.clone()) {
                self.skipped.push(json!(url));
                return Ok(None);
            }
            return Ok(Some(Product {
                item,
                id: None,
                url,
                fallback: format!("VTYLE Product {}", field(item, "productId")),
                creator_default: "VTYLE Shop",
                hint: string(&item["categoryHint"]),
                raw_tags: item["tags"].clone(),
            }));
        }
        let Some(bid) = item["booth_item_id"].as_i64() else {
            anyhow::bail!("Missing booth_item_id for BOOTH registration item");
        };
        let skip = !self.existing_ids.insert(bid) && flag(opts, "skipExisting", true);
        if !skip || item["status"] == "pending" {
            self.registered.push(bid);
        }
        if skip {
            self.skipped.push(json!(bid));
            return Ok(None);
        }
        Ok(Some(Product {
            item,
            id: Some(bid),
            url: normalize_url(string(&item["url"]), Some(bid)),
            fallback: format!("BOOTH Item {bid}"),
            creator_default: "Unknown",
            hint: string(&item["category_hint"]),
            raw_tags: serde_json::from_str(string(&item["booth_tags"]))
                .unwrap_or_else(|_| json!([])),
        }))
    }

    fn commit(
        self,
        files: &mut Staged<'_>,
        kind: &str,
        raw: &store::Snapshot,
        vtyle: bool,
    ) -> Result<Value> {
        let Self {
            added,
            skipped,
            registered,
            restricted,
            ..
        } = self;
        let ctx = files.ctx;
        let allow_if_running = files.allow_if_running;
        ctx.check_import_with(allow_if_running)?;
        let tx = ctx.conn()?.unchecked_transaction()?;
        for bid in registered {
            tx.execute(
                "UPDATE booth_crawl_list SET status='registered' WHERE booth_item_id=?",
                [bid],
            )?;
        }
        for entry in &added {
            let aid = string(&entry["id"]);
            files.create_folder(aid)?;
            let adult = restricted.contains(aid);
            assets::upsert_extra(
                &tx,
                aid,
                &json!({"booth_shop_url":entry["url"],"meta":entry["meta"],"is_adult":adult}),
            )?;
            if entry["license"].is_object() {
                assets::upsert_license(&tx, aid, &entry["license"])?;
            }
            if adult {
                mark_adult(&tx, aid)?;
            }
        }
        let backup = if !added.is_empty() {
            ctx.save_raw(
                kind,
                raw,
                if vtyle {
                    "vtyle_register"
                } else {
                    "booth_bulk_register"
                },
                allow_if_running,
                true,
            )?
        } else {
            Value::Null
        };
        if let Err(e) = tx.commit() {
            if !added.is_empty() {
                files.committed = true;
                ctx.rollback_raw(kind, raw, allow_if_running)?;
                files.committed = false;
            }
            return Err(e.into());
        }
        files.committed = true;
        let mut result = json!({"registeredCount":added.len(),"skippedExistingCount":skipped.len(),"added":added,"backup":backup});
        result[if vtyle {
            "skippedUrls"
        } else {
            "skippedBoothItemIds"
        }] = json!(skipped);
        Ok(result)
    }
}

fn default_tags(opts: &Value, vtyle: bool) -> Vec<String> {
    let mut defaults = vec![];
    if vtyle {
        defaults.push("shop:VTYLE".to_owned());
    }
    defaults.extend(
        values(&opts["defaultTags"])
            .iter()
            .filter_map(Value::as_str)
            .map(str::to_owned),
    );
    defaults
}

fn item_text<'a>(item: &'a Value, key: &str, fallback: &'a str) -> &'a str {
    if flag(item, key, false) {
        string(&item[key])
    } else {
        fallback
    }
    .trim()
}

fn register_with_thumbs<'a>(
    ctx: &Context,
    opts: &Value,
    items: impl IntoIterator<Item = &'a Value>,
    prefetched_thumbs: Option<&ThumbCache>,
    vtyle: bool,
    allow_if_running: bool,
) -> Result<Value> {
    let kind = registration_kind(opts)?;
    let root = &ctx.library_root;
    let plugin = config::plugin(&ctx.config);
    let rules = assets::load_rules(&plugin)?;
    let groups = assets::load_groups(&plugin)?;
    let all = store::list_all_assets(root)?;
    let known: Vec<_> = all
        .iter()
        .filter(|a| a["assetType"] == "Avatar")
        .map(|a| string(&a["description"]["name"]).trim())
        .collect();
    let mut batch = RegistrationBatch::new(ctx, &all, vtyle)?;
    let expand = vtyle || flag(opts, "expandSharedBodies", true);
    let defaults = default_tags(opts, vtyle);
    let mut raw = store::load_raw(root, kind)?;
    let now = chrono::Utc::now().timestamp_millis();
    let mut files = Staged {
        ctx,
        allow_if_running,
        folders: vec![],
        images: vec![],
        committed: false,
    };
    let filter = Filter::new(&Value::Null);
    let custom = Filter::new(&ctx.config);
    for item in items {
        let Some(product) = batch.select(item, opts, vtyle)? else {
            continue;
        };
        let name = item_text(item, "title", &product.fallback);
        let creator = item_text(item, "creator", product.creator_default);
        let desc = string(&item["description"]);
        let auto = if vtyle || flag(opts, "autoCategorize", true) {
            let pseudo = json!({"id":"","assetType":kind,"category":product.hint,"description":{
                "name":name,"creator":creator,"tags":product.raw_tags,"memo":if vtyle&&!desc.is_empty(){desc}else{product.url.as_str()}
            }});
            assets::suggest_import(&pseudo, &rules, &known, &groups)
        } else {
            Value::Null
        };
        let category = [
            string(&opts["defaultCategory"]),
            string(&auto["suggestedCategory"]),
            if vtyle { "" } else { product.hint },
        ]
        .into_iter()
        .find(|v| !v.is_empty())
        .unwrap_or_default()
        .trim();
        let mut tags = defaults.clone();
        if !vtyle {
            tags.extend(clean(&product.raw_tags))
        }
        let image = files.registration_thumbnail(product.id, item, prefetched_thumbs)?;
        let record = record(
            kind,
            json!({"name":name,"creator":creator,"tags":tags,"memo":memo(item,&product.url,vtyle),
            "createdAt":now,"imageFilename":image,"boothItemId":product.id}),
            category,
            &auto,
            expand,
        );
        let aid = string(&record["id"]);
        let check_text = json!({"name":name,"category":category,"tags":record["description"]["tags"],"memo":desc});
        let adult = flag(item, "is_adult", false)
            || flag(item, "isAdult", false)
            || filter.sensitive(&check_text)
            || custom.sensitive(&check_text);
        if adult {
            batch.restricted.insert(aid.to_owned());
        }
        let entry = product.entry(&record, category, &auto, expand, adult);
        raw.data["data"]
            .as_array_mut()
            .ok_or_else(|| anyhow::anyhow!("Asset metadata data field is not an array"))?
            .push(record);
        batch.added.push(entry);
    }

    batch.commit(&mut files, kind, &raw, vtyle)
}

fn resolve_booth_license(item: &Value, desc: &str) -> Value {
    let raw_lic = if item["license"].is_object() {
        item["license"].clone()
    } else if !string(&item["license_json"]).trim().is_empty() {
        serde_json::from_str(string(&item["license_json"])).unwrap_or(Value::Null)
    } else {
        Value::Null
    };
    assets::normalize_license_candidate(&raw_lic, desc).unwrap_or(Value::Null)
}
