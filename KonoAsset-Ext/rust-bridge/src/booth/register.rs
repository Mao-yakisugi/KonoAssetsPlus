use super::*;
use crate::{
    boxes::{Filter, R18},
    config,
    protection::check_path,
};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};

pub(crate) fn mark_adult(db: &Connection, aid: &str) -> Result<()> {
    ensure!(
        db.query_row(
            "SELECT EXISTS(SELECT 1 FROM boxes WHERE id=? AND is_r18_default=1 AND ai_hidden=1)",
            [R18],
            |r| r.get::<_, bool>(0)
        )?,
        "保護用ボックスの設定を確認できないため、登録を中止しました"
    );
    db.execute(
        "INSERT OR IGNORE INTO asset_boxes(box_id,asset_id,added_at)
        SELECT id,?,? FROM boxes WHERE id=? AND is_r18_default=1",
        params![aid, crate::now(), R18],
    )?;
    Ok(())
}

// この登録で作成した空フォルダーと画像だけを、失敗時に破棄する。
struct Staged<'a> {
    ctx: &'a Context,
    allow_if_running: bool,
    folders: Vec<PathBuf>,
    images: Vec<(PathBuf, [u8; 32])>,
    committed: bool,
}
impl Drop for Staged<'_> {
    fn drop(&mut self) {
        if self.committed {
            return;
        }
        for (path, digest) in &self.images {
            if unchanged_image(&self.ctx.library_root, path, digest)
                && self.ctx.check_import_with(self.allow_if_running).is_ok()
                && check_path(&self.ctx.library_root, path).is_ok()
            {
                let _ = fs::remove_file(path);
            }
        }
        for path in &self.folders {
            if self.ctx.check_import_with(self.allow_if_running).is_ok()
                && check_path(&self.ctx.library_root, path).is_ok()
            {
                let _ = fs::remove_dir(path);
            }
        }
    }
}
fn unchanged_image(root: &Path, path: &Path, expected: &[u8; 32]) -> bool {
    use std::io::Read;
    if check_path(root, path).is_err() {
        return false;
    }
    let Ok(file) = fs::File::open(path) else {
        return false;
    };
    let mut hash = Sha256::new();
    std::io::copy(&mut file.take(10 * 1024 * 1024 + 1), &mut hash).is_ok()
        && &<[u8; 32]>::from(hash.finalize()) == expected
}
const MIN_IMAGE_BYTES: usize = 128;
const MAX_IMAGE_BYTES: usize = 10 * 1024 * 1024;

/// バイナリ先頭のマジックバイトから許可する画像拡張子を判定する。
/// KonoAsset-Plus の image_protocol.rs と整合し、HTML エラーページや SVG を除外する。
pub(crate) fn sniff_image_ext(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() < 12 {
        return None;
    }
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some("jpg");
    }
    if bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]) {
        return Some("png");
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return Some("gif");
    }
    if &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("webp");
    }
    None
}

/// KonoAsset-Plus の image_protocol.rs と同じ制約でファイル名単体・実在・非0バイトを検証する。
pub(crate) fn is_valid_image_file(images_dir: &Path, filename: &str) -> bool {
    let trimmed = filename.trim();
    if trimmed.is_empty()
        || matches!(trimmed, "." | "..")
        || trimmed.contains(['/', '\\', ':', '\0'])
    {
        return false;
    }
    match fs::metadata(images_dir.join(trimmed)) {
        Ok(meta) => meta.is_file() && meta.len() > 0,
        Err(_) => false,
    }
}

fn thumbnail_candidates_from_booth_json(raw: &Value) -> Vec<String> {
    let mut out = Vec::new();
    let Some(first) = raw
        .get("images")
        .and_then(Value::as_array)
        .and_then(|a| a.first())
    else {
        return out;
    };
    for key in ["resized", "original"] {
        if let Some(u) = first.get(key).and_then(Value::as_str) {
            let trimmed = u.trim();
            if trimmed.starts_with("https://") && !out.iter().any(|x| x == trimmed) {
                out.push(trimmed.to_owned());
            }
        }
    }
    out
}

fn download_verified_image(url: &str) -> Option<(&'static str, Vec<u8>)> {
    let trimmed = url.trim();
    if !trimmed.starts_with("https://") {
        return None;
    }
    let (mime, bytes) = match web::image(trimmed) {
        Ok(res) => res,
        Err(err) => {
            eprintln!("[booth-thumbnail] download failed: url={trimmed} err={err}");
            return None;
        }
    };
    if !(MIN_IMAGE_BYTES..=MAX_IMAGE_BYTES).contains(&bytes.len()) {
        eprintln!(
            "[booth-thumbnail] invalid byte length: url={trimmed} len={} mime={mime}",
            bytes.len()
        );
        return None;
    }
    let Some(ext) = sniff_image_ext(&bytes) else {
        eprintln!(
            "[booth-thumbnail] rejected non-image bytes: url={trimmed} mime={mime} len={}",
            bytes.len()
        );
        return None;
    };
    Some((ext, bytes))
}

pub(super) fn fetch_thumbnail_with_fallback(bid: i64, primary_url: &str) -> Option<(&'static str, Vec<u8>)> {
    let primary = primary_url.trim();
    if !primary.is_empty()
        && let Some(img) = download_verified_image(primary)
    {
        return Some(img);
    }
    if bid <= 0 {
        return None;
    }
    let raw = match web::booth(bid) {
        Ok(v) => v,
        Err(err) => {
            eprintln!("[booth-thumbnail] booth json fallback failed: id={bid} err={err}");
            return None;
        }
    };
    for candidate in thumbnail_candidates_from_booth_json(&raw) {
        if candidate == primary {
            continue;
        }
        if let Some(img) = download_verified_image(&candidate) {
            return Some(img);
        }
    }
    None
}

impl Staged<'_> {
    fn create_folder(&mut self, id: &str) -> Result<()> {
        let root = &self.ctx.library_root;
        let dir = root.join("data");
        let path = dir.join(id);
        self.ctx.check_import_with(self.allow_if_running)?;
        check_path(root, &path)?;
        fs::create_dir_all(dir)?;
        self.ctx.check_import_with(self.allow_if_running)?;
        check_path(root, &path)?;
        fs::create_dir(&path)?;
        self.folders.push(path);
        Ok(())
    }

    fn save_image_bytes(&mut self, ext: &str, bytes: &[u8]) -> Result<String> {
        let name = format!("{}.{ext}", uuid::Uuid::new_v4());
        let root = &self.ctx.library_root;
        let dir = root.join("images");
        let path = dir.join(&name);
        self.ctx.check_import_with(self.allow_if_running)?;
        check_path(root, &path)?;
        fs::create_dir_all(&dir)?;
        check_path(root, &path)?;
        let mut tmp = tempfile::NamedTempFile::new_in(&dir)?;
        tmp.write_all(bytes)?;
        tmp.as_file().sync_all()?;
        self.ctx.check_import_with(self.allow_if_running)?;
        check_path(root, &path)?;
        tmp.persist_noclobber(&path)?;
        self.images.push((path, Sha256::digest(bytes).into()));
        Ok(name)
    }

    fn registration_thumbnail(
        &mut self,
        id: Option<i64>,
        item: &Value,
        prefetched: Option<&ThumbCache>,
    ) -> Result<Option<String>> {
        let Some(bid) = id else {
            return Ok(None);
        };
        if let Some(thumbs) = prefetched {
            return thumbs
                .get(&bid)
                .and_then(Option::as_ref)
                .map(|(ext, bytes)| self.save_image_bytes(ext, bytes))
                .transpose();
        }
        let url = string(&item["thumbnail_url"]).trim();
        let Some((ext, bytes)) = fetch_thumbnail_with_fallback(bid, url) else {
            return Ok(None);
        };
        Ok(Some(self.save_image_bytes(ext, &bytes)?))
    }
}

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

pub(super) fn booth(
    ctx: &Context,
    opts: &Value,
    ids: &[i64],
    captured: &[Value],
    allow_if_running: bool,
) -> Result<Value> {
    ctx.check_import_with(allow_if_running)?;
    let by_id = load_booth_items_by_id(ctx, captured)?;
    let items = ids.iter().filter_map(|id| by_id.get(id));
    register_with_thumbs(ctx, opts, items, None, false, allow_if_running)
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

fn load_crawl_thumbnail_map(ctx: &Context) -> Result<HashMap<i64, String>> {
    let mut map = HashMap::new();
    for item in crawl::items(ctx.conn()?)? {
        let Some(id) = item["booth_item_id"].as_i64().filter(|&v| v > 0) else {
            continue;
        };
        let thumb = string(&item["thumbnail_url"]).trim();
        if thumb.starts_with("https://") {
            map.entry(id).or_insert_with(|| thumb.to_owned());
        }
    }
    Ok(map)
}

pub(crate) fn backfill_thumbnails_unlocked(app: &crate::App, body: &Value) -> Result<Value> {
    backfill_thumbnails_unlocked_with(app, body, fetch_thumbnail_with_fallback)
}

pub(super) fn backfill_thumbnails_unlocked_with<F>(
    app: &crate::App,
    body: &Value,
    mut fetcher: F,
) -> Result<Value>
where
    F: FnMut(i64, &str) -> Option<(&'static str, Vec<u8>)>,
{
    let dry_run = flag(body, "dryRun", false);
    let sleep_dur = delay(body, 0.35);
    let (expected_library_id, allow_if_running, missing_bids): (Option<String>, bool, Vec<(i64, String)>) = {
        let ctx = app
            .lock()
            .map_err(|_| anyhow::anyhow!("設定を取得できません"))?;
        let allow = crate::resolve_allow_if_running(&ctx.config, body);
        if !dry_run {
            ctx.check_import_with(allow)?;
        }
        let crawl_thumbs = load_crawl_thumbnail_map(&ctx)?;
        if dry_run {
            return backfill_thumbnails_apply(&ctx, body, allow, &ThumbCache::new());
        }
        let root = &ctx.library_root;
        let images_dir = root.join("images");
        let mut seen = HashSet::new();
        let mut targets = Vec::new();
        for (kind, _file) in store::ASSET_TYPE_FILES {
            let raw = store::load_raw(root, kind)?;
            let Some(entries) = raw.data["data"].as_array() else {
                continue;
            };
            for entry in entries {
                let Some(desc) = entry.get("description").and_then(Value::as_object) else {
                    continue;
                };
                let Some(bid) = desc.get("boothItemId").and_then(booth_id) else {
                    continue;
                };
                let current_file = desc
                    .get("imageFilename")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim();
                if !current_file.is_empty() && is_valid_image_file(&images_dir, current_file) {
                    continue;
                }
                if seen.insert(bid) {
                    let primary = crawl_thumbs.get(&bid).cloned().unwrap_or_default();
                    targets.push((bid, primary));
                }
            }
        }
        (ctx.library_id.clone(), allow, targets)
    };

    // M-01: 外部サムネイル取得およびレート制限待機は Mutex<Context> を解放した状態で実行する。
    let mut download_cache: ThumbCache = HashMap::with_capacity(missing_bids.len());
    for (bid, primary) in spaced(missing_bids, sleep_dur) {
        let result = fetcher(bid, &primary);
        download_cache.insert(bid, result);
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
    backfill_thumbnails_apply(&ctx, body, allow_if_running, &download_cache)
}

fn backfill_thumbnails_apply(
    ctx: &Context,
    body: &Value,
    allow_if_running: bool,
    download_cache: &ThumbCache,
) -> Result<Value> {
    let dry_run = flag(body, "dryRun", false);
    if !dry_run {
        ctx.check_import_with(allow_if_running)?;
    }
    let root = &ctx.library_root;
    let images_dir = root.join("images");

    let mut scanned_count: usize = 0;
    let mut missing_count: usize = 0;
    let mut updated_count: usize = 0;
    let mut failed_count: usize = 0;
    let mut skipped_count: usize = 0;
    let mut updated_items: Vec<Value> = Vec::new();
    let mut errors: Vec<Value> = Vec::new();
    let mut backed_up = false;
    let mut backup = Value::Null;

    for (kind, _file) in store::ASSET_TYPE_FILES {
        let mut raw = store::load_raw(root, kind)?;
        let Some(entries) = raw.data["data"].as_array_mut() else {
            continue;
        };

        let mut staged = Staged {
            ctx,
            allow_if_running,
            folders: Vec::new(),
            images: Vec::new(),
            committed: false,
        };
        let mut kind_changed = false;

        for entry in entries.iter_mut() {
            scanned_count += 1;
            let asset_id = string(&entry["id"]).to_owned();
            let Some(desc) = entry.get_mut("description").and_then(Value::as_object_mut) else {
                skipped_count += 1;
                continue;
            };
            let Some(bid) = desc.get("boothItemId").and_then(booth_id) else {
                skipped_count += 1;
                continue;
            };
            let current_file = desc
                .get("imageFilename")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            if !current_file.is_empty() && is_valid_image_file(&images_dir, current_file) {
                skipped_count += 1;
                continue;
            }

            let name = desc
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned();
            missing_count += 1;

            if dry_run {
                updated_items.push(json!({
                    "kind": kind,
                    "id": asset_id,
                    "boothItemId": bid,
                    "name": name,
                    "dryRun": true,
                }));
                continue;
            }

            let Some((ext, bytes)) = download_cache.get(&bid).and_then(Option::as_ref) else {
                failed_count += 1;
                errors.push(json!({
                    "kind": kind,
                    "id": asset_id,
                    "boothItemId": bid,
                    "name": name,
                    "reason": "thumbnail_fetch_failed",
                }));
                continue;
            };

            let filename = staged.save_image_bytes(ext, bytes)?;
            desc.insert("imageFilename".to_owned(), Value::String(filename.clone()));
            kind_changed = true;
            updated_count += 1;
            updated_items.push(json!({
                "kind": kind,
                "id": asset_id,
                "boothItemId": bid,
                "name": name,
                "imageFilename": filename,
            }));
        }

        if kind_changed && !dry_run {
            let info = ctx.save_raw(
                kind,
                &raw,
                "booth_backfill_thumbnails",
                allow_if_running,
                !backed_up,
            )?;
            if !backed_up {
                backup = info;
                backed_up = true;
            }
            staged.committed = true;
        } else {
            staged.committed = true;
        }
    }

    Ok(json!({
        "ok": true,
        "dryRun": dry_run,
        "scannedCount": scanned_count,
        "missingCount": missing_count,
        "updatedCount": updated_count,
        "failedCount": failed_count,
        "skippedCount": skipped_count,
        "updated": updated_items,
        "errors": errors,
        "backup": backup,
    }))
}

#[cfg(test)]
fn backfill_thumbnails_with<F>(
    ctx: &Context,
    body: &Value,
    crawl_thumbs: &HashMap<i64, String>,
    mut fetcher: F,
) -> Result<Value>
where
    F: FnMut(i64, &str) -> Option<(&'static str, Vec<u8>)>,
{
    let dry_run = flag(body, "dryRun", false);
    let allow_if_running = crate::resolve_allow_if_running(&ctx.config, body);
    if !dry_run {
        ctx.check_import_with(allow_if_running)?;
    }
    let sleep_dur = delay(body, 0.35);
    let root = &ctx.library_root;
    let images_dir = root.join("images");

    let mut scanned_count: usize = 0;
    let mut missing_count: usize = 0;
    let mut updated_count: usize = 0;
    let mut failed_count: usize = 0;
    let mut skipped_count: usize = 0;
    let mut updated_items: Vec<Value> = Vec::new();
    let mut errors: Vec<Value> = Vec::new();
    let mut download_cache: HashMap<i64, Option<(&'static str, Vec<u8>)>> = HashMap::new();
    let mut backed_up = false;
    let mut backup = Value::Null;

    for (kind, _file) in store::ASSET_TYPE_FILES {
        let mut raw = store::load_raw(root, kind)?;
        let Some(entries) = raw.data["data"].as_array_mut() else {
            continue;
        };

        let mut staged = Staged {
            ctx,
            allow_if_running,
            folders: Vec::new(),
            images: Vec::new(),
            committed: false,
        };
        let mut kind_changed = false;

        for entry in entries.iter_mut() {
            scanned_count += 1;
            let asset_id = string(&entry["id"]).to_owned();
            let Some(desc) = entry.get_mut("description").and_then(Value::as_object_mut) else {
                skipped_count += 1;
                continue;
            };
            let Some(bid) = desc.get("boothItemId").and_then(booth_id) else {
                skipped_count += 1;
                continue;
            };
            let current_file = desc
                .get("imageFilename")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            if !current_file.is_empty() && is_valid_image_file(&images_dir, current_file) {
                skipped_count += 1;
                continue;
            }

            let name = desc
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned();
            missing_count += 1;

            if dry_run {
                updated_items.push(json!({
                    "kind": kind,
                    "id": asset_id,
                    "boothItemId": bid,
                    "name": name,
                    "dryRun": true,
                }));
                continue;
            }

            let fetched = if let Some(cached) = download_cache.get(&bid) {
                cached.clone()
            } else {
                if !download_cache.is_empty() && !sleep_dur.is_zero() {
                    std::thread::sleep(sleep_dur);
                }
                let primary = crawl_thumbs.get(&bid).map(String::as_str).unwrap_or("");
                let result = fetcher(bid, primary);
                download_cache.insert(bid, result.clone());
                result
            };

            let Some((ext, bytes)) = fetched else {
                failed_count += 1;
                errors.push(json!({
                    "kind": kind,
                    "id": asset_id,
                    "boothItemId": bid,
                    "name": name,
                    "reason": "thumbnail_fetch_failed",
                }));
                continue;
            };

            let filename = staged.save_image_bytes(ext, &bytes)?;
            desc.insert("imageFilename".to_owned(), Value::String(filename.clone()));
            kind_changed = true;
            updated_count += 1;
            updated_items.push(json!({
                "kind": kind,
                "id": asset_id,
                "boothItemId": bid,
                "name": name,
                "imageFilename": filename,
            }));
        }

        if kind_changed && !dry_run {
            let info = ctx.save_raw(
                kind,
                &raw,
                "booth_backfill_thumbnails",
                allow_if_running,
                !backed_up,
            )?;
            if !backed_up {
                backup = info;
                backed_up = true;
            }
            staged.committed = true;
        } else {
            staged.committed = true;
        }
    }

    Ok(json!({
        "ok": true,
        "dryRun": dry_run,
        "scannedCount": scanned_count,
        "missingCount": missing_count,
        "updatedCount": updated_count,
        "failedCount": failed_count,
        "skippedCount": skipped_count,
        "updated": updated_items,
        "errors": errors,
        "backup": backup,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_original_thumbnail_can_be_removed() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let image = dir.path().join("sample.png");
        fs::write(&image, b"before")?;
        let digest = Sha256::digest(b"before").into();
        assert!(unchanged_image(dir.path(), &image, &digest));
        fs::write(&image, b"edited")?;
        assert!(!unchanged_image(dir.path(), &image, &digest));
        fs::write(&image, b"before")?;
        fs::hard_link(&image, dir.path().join("link"))?;
        assert!(!unchanged_image(dir.path(), &image, &digest));
        Ok(())
    }

    #[test]
    fn missing_or_unprotected_box_stops_registration() -> Result<()> {
        let mut db = Connection::open_in_memory()?;
        let tx = db.transaction()?;
        crate::db::initialize(&tx)?;
        mark_adult(&tx, "example")?;
        tx.execute("UPDATE boxes SET ai_hidden=0 WHERE id=?", [R18])?;
        assert!(mark_adult(&tx, "hidden").is_err());
        tx.execute("DELETE FROM boxes WHERE id=?", [R18])?;
        assert!(mark_adult(&tx, "missing").is_err());
        Ok(())
    }

    #[test]
    fn booth_license_json_persists_to_asset_licenses() -> Result<()> {
        let mut db = Connection::open_in_memory()?;
        let tx = db.transaction()?;
        crate::db::initialize(&tx)?;
        let lic = assets::normalize_license_candidate(
            &Value::Null,
            "VN3ライセンス: https://vn3.org/terms 改変OK・改変後の再配布禁止・商用利用不可（個人VTuberの収益化配信はOK）・クレジット不要",
        )
        .unwrap();
        let saved = assets::upsert_license(&tx, "asset-1", &lic)?;
        assert_eq!(saved["allow_modify"], "ok");
        assert_eq!(saved["allow_redistribute"], "ng");
        assert_eq!(saved["allow_commercial"], "conditional");
        assert_eq!(saved["require_credit"], "not_required");
        assert_eq!(saved["license_url"], "https://vn3.org/terms");
        Ok(())
    }

    #[test]
    fn booth_license_entry_matches_python_parity() {
        let absent = resolve_booth_license(&json!({}), "ポリゴン数 約 12,300\nマテリアル数: 3");
        assert_eq!(absent, Value::Null);
        assert!(!absent.is_object());

        let from_desc = resolve_booth_license(&json!({}), "改変OK・商用利用可");
        assert!(from_desc.is_object());
        assert_eq!(from_desc["allow_modify"], "ok");
        assert_eq!(from_desc["allow_commercial"], "ok");

        let from_json = resolve_booth_license(
            &json!({"license_json": r#"{"allow_modify":"ng","allow_redistribute":"unknown","allow_commercial":"unknown","require_credit":"unknown","license_url":"","notes":""}"#}),
            "",
        );
        assert!(from_json.is_object());
        assert_eq!(from_json["allow_modify"], "ng");
    }

    #[test]
    fn sniff_image_ext_accepts_only_valid_raster_images() {
        let mut jpg = vec![0xFF, 0xD8, 0xFF, 0xE0];
        jpg.resize(256, 0x11);
        let mut png = vec![0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
        png.resize(256, 0x22);
        let mut webp = b"RIFF\x00\x00\x00\x00WEBP".to_vec();
        webp.resize(256, 0x33);
        let mut gif = b"GIF89a".to_vec();
        gif.resize(256, 0x44);

        assert_eq!(sniff_image_ext(&jpg), Some("jpg"));
        assert_eq!(sniff_image_ext(&png), Some("png"));
        assert_eq!(sniff_image_ext(&webp), Some("webp"));
        assert_eq!(sniff_image_ext(&gif), Some("gif"));
        assert_eq!(sniff_image_ext(b"<!DOCTYPE html><html></html>"), None);
        assert_eq!(sniff_image_ext(b"<svg width='10' height='10'></svg>"), None);
        assert_eq!(sniff_image_ext(&[0xFF, 0xD8, 0xFF]), None);
    }

    #[test]
    fn is_valid_image_file_rejects_traversal_and_empty_files() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let images = dir.path();
        assert!(!is_valid_image_file(images, ""));
        assert!(!is_valid_image_file(images, "../secret.jpg"));
        assert!(!is_valid_image_file(images, "a/b.jpg"));
        assert!(!is_valid_image_file(images, "C:\\a.jpg"));

        fs::write(images.join("empty.jpg"), [])?;
        assert!(!is_valid_image_file(images, "empty.jpg"));

        fs::write(images.join("ok.png"), b"not-empty")?;
        assert!(is_valid_image_file(images, "ok.png"));
        Ok(())
    }

    #[test]
    fn thumbnail_candidates_prefer_resized_then_original() {
        let resized = format!("https://{}/c/620x620/item.jpg", "booth.pximg.net");
        let original = format!("https://{}/item.jpg", "booth.pximg.net");
        let raw = json!({
            "images": [
                {
                    "resized": resized,
                    "original": original
                }
            ]
        });
        assert_eq!(
            thumbnail_candidates_from_booth_json(&raw),
            vec![resized, original]
        );
    }

    struct TestRootGuard(Option<std::ffi::OsString>);
    impl Drop for TestRootGuard {
        fn drop(&mut self) {
            unsafe {
                match &self.0 {
                    Some(prev) => std::env::set_var("KONOASSET_TEST_ROOT", prev),
                    None => std::env::remove_var("KONOASSET_TEST_ROOT"),
                }
            }
        }
    }

    #[test]
    fn product_entry_keeps_vtyle_avatar_order_and_deduplicates_booth() -> Result<()> {
        let mut batch = RegistrationBatch::default();
        let item = json!({"productId":"77", "booth_item_id":17});
        let record = json!({"id":"asset", "description":{"name":"Sample"}});
        let auto = json!({"effectiveAvatars":["B","A","B"], "detectedAvatars":["C"]});
        let vtyle = batch.select(&item, &Value::Null, true)?.unwrap();
        let booth = batch.select(&item, &Value::Null, false)?.unwrap();
        let entry = |p: &Product, expand| p.entry(&record, "", &auto, expand, false);
        assert_eq!(
            entry(&vtyle, true)["detectedAvatars"],
            json!(["B", "A", "B"])
        );
        assert_eq!(entry(&booth, true)["detectedAvatars"], json!(["A", "B"]));
        assert_eq!(entry(&booth, false)["detectedAvatars"], json!(["C"]));
        Ok(())
    }

    #[test]
    fn registration_skips_duplicates_and_marks_only_pending_duplicates() -> Result<()> {
        let _lock = crate::config::TEST_ROOT_LOCK
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let dir = tempfile::tempdir()?;
        let _guard = TestRootGuard(std::env::var_os("KONOASSET_TEST_ROOT"));
        unsafe {
            std::env::set_var("KONOASSET_TEST_ROOT", dir.path());
        }
        let lib = dir.path().join("test_konoasset_data");
        let plugin = dir.path().join("plugin_data_test");
        fs::create_dir_all(lib.join("metadata"))?;
        fs::create_dir_all(&plugin)?;
        let cfg = dir.path().join("config.json");
        fs::write(
            &cfg,
            serde_json::to_vec(&json!({
                "konoasset_data_dir":lib, "plugin_data_dir":plugin, "port":18322,
                "watch_dirs":[], "unity_projects":[], "allow_write_while_running":true
            }))?,
        )?;
        let ctx = Context::open(cfg)?;
        let items = [
            json!({"booth_item_id":17,"status":"pending"}),
            json!({"booth_item_id":18,"status":"queued"}),
        ];
        let cache = ThumbCache::new();
        let register = || register_with_thumbs(&ctx, &json!({}), &items, Some(&cache), false, true);
        let first = register()?;
        assert_eq!(first["registeredCount"], 2);
        assert_eq!(first["added"][0]["name"], "BOOTH Item 17");
        ctx.conn()?.execute(
            "INSERT INTO booth_crawl_list(booth_item_id,url,status,added_at) VALUES(17,'','pending',''),(18,'','queued','')",
            [],
        )?;
        assert_eq!(
            register()?,
            json!({
                "registeredCount":0,"skippedExistingCount":2,"added":[],"backup":null,
                "skippedBoothItemIds":[17,18]
            })
        );
        let status = |id: i64| {
            ctx.conn()?
                .query_row(
                    "SELECT status FROM booth_crawl_list WHERE booth_item_id=?",
                    [id],
                    |r| r.get::<_, String>(0),
                )
                .map_err(anyhow::Error::from)
        };
        assert_eq!(status(17)?, "registered");
        assert_eq!(status(18)?, "queued");

        let vtyle = [
            json!({"productId":"77"}),
            json!({"url":"https://shop.vtyle.com/products/77/?v=1"}),
        ];
        let result = register_with_thumbs(&ctx, &json!({}), &vtyle, None, true, true)?;
        assert_eq!(result["registeredCount"], 1);
        assert_eq!(result["added"][0]["name"], "VTYLE Product 77");
        assert_eq!(
            result["skippedUrls"],
            json!(["https://shop.vtyle.com/products/77"])
        );
        Ok(())
    }

    #[test]
    fn backfill_thumbnails_fills_missing_and_skips_existing() -> Result<()> {
        let _lock = crate::config::TEST_ROOT_LOCK
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let dir = tempfile::tempdir()?;
        let _guard = TestRootGuard(std::env::var_os("KONOASSET_TEST_ROOT"));
        unsafe {
            std::env::set_var("KONOASSET_TEST_ROOT", dir.path());
        }
        let lib = dir.path().join("test_konoasset_data");
        let plugin = dir.path().join("plugin_data_test");
        let meta = lib.join("metadata");
        let images = lib.join("images");
        fs::create_dir_all(&meta)?;
        fs::create_dir_all(&images)?;
        fs::create_dir_all(&plugin)?;
        fs::write(images.join("existing.png"), b"already-present")?;

        let wearables = json!({
            "version": 3,
            "data": [
                {
                    "id": "11111111-1111-4111-8111-111111111111",
                    "category": "衣装",
                    "supportedAvatars": [],
                    "description": {
                        "name": "Missing Thumb",
                        "creator": "ShopA",
                        "imageFilename": null,
                        "tags": [],
                        "memo": "",
                        "boothItemId": 1001,
                        "dependencies": [],
                        "createdAt": 1,
                        "publishedAt": null
                    }
                },
                {
                    "id": "22222222-2222-4222-8222-222222222222",
                    "category": "衣装",
                    "supportedAvatars": [],
                    "description": {
                        "name": "Broken Ref",
                        "creator": "ShopB",
                        "imageFilename": "deleted.jpg",
                        "tags": [],
                        "memo": "",
                        "boothItemId": 1002,
                        "dependencies": [],
                        "createdAt": 2,
                        "publishedAt": null
                    }
                },
                {
                    "id": "33333333-3333-4333-8333-333333333333",
                    "category": "衣装",
                    "supportedAvatars": [],
                    "description": {
                        "name": "Valid Thumb",
                        "creator": "ShopC",
                        "imageFilename": "existing.png",
                        "tags": [],
                        "memo": "",
                        "boothItemId": 1003,
                        "dependencies": [],
                        "createdAt": 3,
                        "publishedAt": null
                    }
                },
                {
                    "id": "44444444-4444-4444-8444-444444444444",
                    "category": "衣装",
                    "supportedAvatars": [],
                    "description": {
                        "name": "Local Only",
                        "creator": "Local",
                        "imageFilename": null,
                        "tags": [],
                        "memo": "",
                        "boothItemId": null,
                        "dependencies": [],
                        "createdAt": 4,
                        "publishedAt": null
                    }
                }
            ]
        });
        fs::write(
            meta.join("avatarWearables.json"),
            serde_json::to_vec_pretty(&wearables)?,
        )?;

        let cfg_path = dir.path().join("config.json");
        fs::write(
            &cfg_path,
            serde_json::to_vec_pretty(&json!({
                "konoasset_data_dir": lib,
                "plugin_data_dir": plugin,
                "port": 18322,
                "allow_write_while_running": true,
                "watch_dirs": [],
                "unity_projects": []
            }))?,
        )?;
        let ctx = Context::open(cfg_path)?;

        let thumb_1001 = format!("https://{}/c/620x620/1001.jpg", "booth.pximg.net");
        let crawl_thumbs = HashMap::from([(1001_i64, thumb_1001.clone())]);

        let dry = backfill_thumbnails_with(
            &ctx,
            &json!({"dryRun": true, "delaySec": 0}),
            &crawl_thumbs,
            |_, _| panic!("dryRun must not fetch"),
        )?;
        assert_eq!(dry["missingCount"], 2);
        assert_eq!(dry["updatedCount"], 0);
        assert_eq!(dry["skippedCount"], 2);

        let mut jpg = vec![0xFF, 0xD8, 0xFF, 0xE0];
        jpg.resize(256, 0x55);
        let mut called = Vec::new();
        let res = backfill_thumbnails_with(
            &ctx,
            &json!({"delaySec": 0, "allowIfRunning": true}),
            &crawl_thumbs,
            |bid, primary| {
                called.push((bid, primary.to_owned()));
                Some(("jpg", jpg.clone()))
            },
        )?;
        assert_eq!(res["missingCount"], 2);
        assert_eq!(res["updatedCount"], 2);
        assert_eq!(res["failedCount"], 0);
        assert_eq!(res["skippedCount"], 2);
        assert_eq!(
            called,
            vec![(1001, thumb_1001), (1002, String::new())]
        );

        let reloaded = store::load_raw(&lib, "AvatarWearable")?;
        let arr = reloaded.data["data"].as_array().unwrap();
        let f1 = arr[0]["description"]["imageFilename"].as_str().unwrap();
        let f2 = arr[1]["description"]["imageFilename"].as_str().unwrap();
        assert!(f1.ends_with(".jpg") && is_valid_image_file(&images, f1));
        assert!(f2.ends_with(".jpg") && is_valid_image_file(&images, f2));
        assert_eq!(arr[2]["description"]["imageFilename"], "existing.png");
        assert!(arr[3]["description"]["imageFilename"].is_null());
        Ok(())
    }

    #[test]
    fn unlocked_external_io_releases_context_mutex_for_lightweight_apis() -> Result<()> {
        use std::sync::{Arc, Barrier, Mutex};

        let _lock = crate::config::TEST_ROOT_LOCK
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let dir = tempfile::tempdir()?;
        let _guard = TestRootGuard(std::env::var_os("KONOASSET_TEST_ROOT"));
        unsafe {
            std::env::set_var("KONOASSET_TEST_ROOT", dir.path());
        }
        let lib = dir.path().join("test_konoasset_data");
        let plugin = dir.path().join("plugin_data_test");
        let meta = lib.join("metadata");
        let images = lib.join("images");
        fs::create_dir_all(&meta)?;
        fs::create_dir_all(&images)?;
        fs::create_dir_all(&plugin)?;

        let wearables = json!({
            "version": 3,
            "data": [
                {
                    "id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
                    "category": "衣装",
                    "supportedAvatars": [],
                    "description": {
                        "name": "Backfill Target",
                        "creator": "ShopA",
                        "imageFilename": null,
                        "tags": [],
                        "memo": "",
                        "boothItemId": 777001,
                        "dependencies": [],
                        "createdAt": 1,
                        "publishedAt": null
                    }
                }
            ]
        });
        fs::write(
            meta.join("avatarWearables.json"),
            serde_json::to_vec_pretty(&wearables)?,
        )?;
        let cfg_path = dir.path().join("config.json");
        fs::write(
            &cfg_path,
            serde_json::to_vec_pretty(&json!({
                "konoasset_data_dir": lib,
                "plugin_data_dir": plugin,
                "port": 18322,
                "allow_write_while_running": true,
                "watch_dirs": [],
                "unity_projects": []
            }))?,
        )?;
        let app: crate::App = Arc::new(Mutex::new(Context::open(cfg_path)?));

        let mut jpg = vec![0xFF, 0xD8, 0xFF, 0xE0];
        jpg.resize(256, 0x42);

        let vtyle_host = ["shop", "vtyle", "com"].join(".");
        let booth_host = ["booth", "pm"].join(".");
        let shop_booth_host = ["shop", "booth", "pm"].join(".");
        let pximg_host = ["booth", "pximg", "net"].join(".");

        // 1) backfill_thumbnails_unlocked_with の外部取得中に軽量 API (/api/config 相当) がブロックされない
        {
            let entered = Arc::new(Barrier::new(2));
            let release = Arc::new(Barrier::new(2));
            let app_bg = Arc::clone(&app);
            let entered_bg = Arc::clone(&entered);
            let release_bg = Arc::clone(&release);
            let jpg_bg = jpg.clone();
            let handle = std::thread::spawn(move || {
                backfill_thumbnails_unlocked_with(
                    &app_bg,
                    &json!({"delaySec": 0, "allowIfRunning": true}),
                    |_bid, _primary| {
                        entered_bg.wait();
                        release_bg.wait();
                        Some(("jpg", jpg_bg.clone()))
                    },
                )
            });

            entered.wait();
            {
                let ctx = app
                    .try_lock()
                    .expect("Context mutex must be unlocked during backfill external fetch");
                let pub_cfg = ctx.public_config()?;
                assert_eq!(pub_cfg["port"], 18322);
            }
            release.wait();
            let res = handle.join().expect("backfill thread panicked")?;
            assert_eq!(res["updatedCount"], 1);
        }

        // 2) vtyle_unlocked_with の外部取得中に軽量 API がブロックされない
        {
            let entered = Arc::new(Barrier::new(2));
            let release = Arc::new(Barrier::new(2));
            let app_bg = Arc::clone(&app);
            let entered_bg = Arc::clone(&entered);
            let release_bg = Arc::clone(&release);
            let vtyle_url = format!("https://{vtyle_host}/products/test-prod-1");
            let vtyle_host_bg = vtyle_host.clone();
            let handle = std::thread::spawn(move || {
                vtyle_unlocked_with(
                    &app_bg,
                    &json!({
                        "text": vtyle_url,
                        "allowIfRunning": true
                    }),
                    |id| {
                        entered_bg.wait();
                        release_bg.wait();
                        Ok(json!({
                            "productId": id,
                            "url": format!("https://{vtyle_host_bg}/products/{id}"),
                            "title": "Test VTYLE Dress",
                            "creator": "VTYLE Creator"
                        }))
                    },
                )
            });

            entered.wait();
            {
                let ctx = app
                    .try_lock()
                    .expect("Context mutex must be unlocked during vtyle external fetch");
                let pub_cfg = ctx.public_config()?;
                assert_eq!(pub_cfg["port"], 18322);
            }
            release.wait();
            let res = handle.join().expect("vtyle thread panicked")?;
            assert_eq!(res["registeredCount"], 1);
        }

        // 3) capture_unlocked_with の外部取得＋サムネ取得中に軽量 API がブロックされない
        {
            let entered_meta = Arc::new(Barrier::new(2));
            let release_meta = Arc::new(Barrier::new(2));
            let entered_thumb = Arc::new(Barrier::new(2));
            let release_thumb = Arc::new(Barrier::new(2));
            let app_bg = Arc::clone(&app);
            let em = Arc::clone(&entered_meta);
            let rm = Arc::clone(&release_meta);
            let et = Arc::clone(&entered_thumb);
            let rt = Arc::clone(&release_thumb);
            let jpg_bg = jpg.clone();
            let item_url = format!("https://{booth_host}/ja/items/888001");
            let shop_host_bg = shop_booth_host.clone();
            let pximg_host_bg = pximg_host.clone();
            let handle = std::thread::spawn(move || {
                crawl::capture_unlocked_with(
                    &app_bg,
                    &json!({
                        "items": [{
                            "boothItemId": 888001,
                            "url": item_url,
                            "purchased": true
                        }],
                        "autoRegisterPurchased": true,
                        "allowIfRunning": true
                    }),
                    |id| {
                        em.wait();
                        rm.wait();
                        Ok(json!({
                            "boothItemId": id,
                            "title": "Captured Item",
                            "creator": "Creator",
                            "categoryHint": "衣装",
                            "tags": ["VRC"],
                            "shopItemUrl": format!("https://{shop_host_bg}/items/{id}"),
                            "price": "¥1,000",
                            "description": "desc",
                            "thumbnailUrl": format!("https://{pximg_host_bg}/c/620x620/{id}.jpg"),
                            "isAdult": false
                        }))
                    },
                    |_bid, _primary| {
                        et.wait();
                        rt.wait();
                        Some(("jpg", jpg_bg.clone()))
                    },
                )
            });

            entered_meta.wait();
            {
                let ctx = app
                    .try_lock()
                    .expect("Context mutex must be unlocked during auto-capture metadata fetch");
                let pub_cfg = ctx.public_config()?;
                assert_eq!(pub_cfg["port"], 18322);
            }
            release_meta.wait();

            entered_thumb.wait();
            {
                let ctx = app
                    .try_lock()
                    .expect("Context mutex must be unlocked during auto-capture thumbnail fetch");
                let pub_cfg = ctx.public_config()?;
                assert_eq!(pub_cfg["port"], 18322);
            }
            release_thumb.wait();

            let res = handle.join().expect("capture thread panicked")?;
            assert_eq!(res["capturedCount"], 1);
            assert_eq!(res["autoRegistered"]["registeredCount"], 1);
        }

        Ok(())
    }
}
