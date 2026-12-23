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
                && self.ctx.check_import().is_ok()
                && check_path(&self.ctx.library_root, path).is_ok()
            {
                let _ = fs::remove_file(path);
            }
        }
        for path in &self.folders {
            if self.ctx.check_import().is_ok() && check_path(&self.ctx.library_root, path).is_ok() {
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
impl Staged<'_> {
    fn create_folder(&mut self, id: &str) -> Result<()> {
        let root = &self.ctx.library_root;
        let dir = root.join("data");
        let path = dir.join(id);
        self.ctx.check_import()?;
        check_path(root, &path)?;
        fs::create_dir_all(dir)?;
        self.ctx.check_import()?;
        check_path(root, &path)?;
        fs::create_dir(&path)?;
        self.folders.push(path);
        Ok(())
    }

    fn thumbnail(&mut self, url: &str) -> Result<Option<String>> {
        if !url.starts_with("https://") {
            return Ok(None);
        }
        let Ok((mime, bytes)) = web::image(url) else {
            return Ok(None);
        };
        if !(128..=10 * 1024 * 1024).contains(&bytes.len()) {
            return Ok(None);
        }
        let url_path = url.split(['?', '#']).next().unwrap_or_default();
        let suffix = Path::new(url_path)
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase();
        let mime = mime.to_ascii_lowercase();
        let ext = match suffix.as_str() {
            "png" | "jpeg" | "jpg" | "gif" | "webp" => suffix.as_str(),
            _ if mime.contains("png") => "png",
            _ if mime.contains("webp") => "webp",
            _ if mime.contains("gif") => "gif",
            _ => "jpg",
        };
        let name = format!("{}.{ext}", uuid::Uuid::new_v4());
        let root = &self.ctx.library_root;
        let dir = root.join("images");
        let path = dir.join(&name);
        self.ctx.check_import()?;
        check_path(root, &path)?;
        fs::create_dir_all(&dir)?;
        check_path(root, &path)?;
        let mut tmp = tempfile::NamedTempFile::new_in(&dir)?;
        tmp.write_all(&bytes)?;
        tmp.as_file().sync_all()?;
        self.ctx.check_import()?;
        check_path(root, &path)?;
        tmp.persist_noclobber(&path)?;
        self.images.push((path, Sha256::digest(&bytes).into()));
        Ok(Some(name))
    }
}

pub(super) fn booth(ctx: &Context, opts: &Value, ids: &[i64], captured: &[Value]) -> Result<Value> {
    ctx.check_import()?;
    let mut by_id: HashMap<_, _> = crawl::items(ctx.conn()?)?
        .into_iter()
        .map(|v| (v["booth_item_id"].as_i64().unwrap(), v))
        .collect();
    for it in captured {
        if let Some(row) = by_id.get_mut(&it["booth_item_id"].as_i64().unwrap()) {
            for key in ["description", "meta"] {
                if !it[key].is_null() {
                    row[key] = it[key].clone()
                }
            }
        }
    }
    let items = ids.iter().filter_map(|id| by_id.get(id));
    register(ctx, opts, items, false)
}

pub(super) fn vtyle(ctx: &Context, body: &Value) -> Result<Value> {
    ctx.check_import()?;
    let mut items = values(&body["items"]).to_vec();
    if items.is_empty() {
        let mut seen = HashSet::new();
        for id in string(&body["text"])
            .lines()
            .filter_map(parse_vtyle)
            .filter(|s| seen.insert(*s))
        {
            items.push(web::vtyle(id).unwrap_or_else(|_| {
                json!({
                    "productId":id,"url":format!("https://shop.vtyle.com/products/{id}"),
                    "title":format!("VTYLE Product {id}"),"creator":"VTYLE Shop"
                })
            }))
        }
    }
    register(ctx, body, &items, true)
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

fn register<'a>(
    ctx: &Context,
    opts: &Value,
    items: impl IntoIterator<Item = &'a Value>,
    vtyle: bool,
) -> Result<Value> {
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
    let mut existing_ids: HashSet<_> = all
        .iter()
        .filter_map(|a| a["description"]["boothItemId"].as_i64())
        .collect();
    let mut existing_urls = HashSet::new();
    if vtyle {
        let extra = assets::list_extras(ctx.conn()?)?;
        for a in &all {
            existing_urls.insert(
                string(&extra[string(&a["id"])]["booth_shop_url"])
                    .trim_end_matches('/')
                    .to_owned(),
            );
        }
    }
    let expand = vtyle || flag(opts, "expandSharedBodies", true);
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
    let mut raw = store::load_raw(root, kind)?;
    let now = chrono::Utc::now().timestamp_millis();
    let mut files = Staged {
        ctx,
        folders: vec![],
        images: vec![],
        committed: false,
    };
    let mut added = vec![];
    let mut skipped = vec![];
    let mut registered = vec![];
    let mut restricted = HashSet::new();
    let filter = Filter::new(&Value::Null);
    let custom = Filter::new(&ctx.config);
    for item in items {
        let id = item["booth_item_id"].as_i64().filter(|_| !vtyle);
        let (url, fallback, creator_default, hint, raw_tags) = if vtyle {
            let url = vtyle_url(item);
            if !url.is_empty() && !existing_urls.insert(url.clone()) {
                skipped.push(json!(url));
                continue;
            }
            (
                url,
                format!("VTYLE Product {}", field(item, "productId")),
                "VTYLE Shop",
                string(&item["categoryHint"]),
                item["tags"].clone(),
            )
        } else {
            let bid = id.unwrap();
            if !existing_ids.insert(bid) && flag(opts, "skipExisting", true) {
                skipped.push(json!(bid));
                if item["status"] == "pending" {
                    registered.push(bid)
                }
                continue;
            }
            registered.push(bid);
            let tags =
                serde_json::from_str(string(&item["booth_tags"])).unwrap_or_else(|_| json!([]));
            (
                normalize_url(string(&item["url"]), id),
                format!("BOOTH Item {bid}"),
                "Unknown",
                string(&item["category_hint"]),
                tags,
            )
        };
        let name = if flag(item, "title", false) {
            string(&item["title"])
        } else {
            &fallback
        }
        .trim();
        let creator = if flag(item, "creator", false) {
            string(&item["creator"])
        } else {
            creator_default
        }
        .trim();
        let desc = string(&item["description"]);
        let auto = if vtyle || flag(opts, "autoCategorize", true) {
            let pseudo = json!({"id":"","assetType":kind,"category":hint,"description":{
                "name":name,"creator":creator,"tags":raw_tags,"memo":if vtyle&&!desc.is_empty(){desc}else{url.as_str()}
            }});
            assets::suggest_import(&pseudo, &rules, &known, &groups)
        } else {
            Value::Null
        };
        let category = [
            string(&opts["defaultCategory"]),
            string(&auto["suggestedCategory"]),
            if vtyle { "" } else { hint },
        ]
        .into_iter()
        .find(|v| !v.is_empty())
        .unwrap_or_default()
        .trim();
        let mut tags = defaults.clone();
        if !vtyle {
            tags.extend(clean(&raw_tags))
        }
        let image = if vtyle {
            None
        } else {
            files.thumbnail(string(&item["thumbnail_url"]).trim())?
        };
        let record = record(
            kind,
            json!({"name":name,"creator":creator,"tags":tags,"memo":memo(item,&url,vtyle),
            "createdAt":now,"imageFilename":image,"boothItemId":id}),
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
            restricted.insert(aid.to_owned());
        }
        let mut entry = json!({"id":aid,"url":url,"name":name,"category":category,
            "genreChain":values(&auto["genreChain"]),"detectedAvatars":record::avatars(&auto,expand),
            "meta":record::meta(&item["meta"],if vtyle{"vtyle"}else{"booth"},&item["price"])});
        if vtyle {
            entry["detectedAvatars"] = json!(values(&auto["effectiveAvatars"]))
        } else {
            entry["boothItemId"] = json!(id);
            entry["isAdult"] = json!(adult);
        }
        raw.data["data"].as_array_mut().unwrap().push(record);
        added.push(entry);
    }

    ctx.check_import()?;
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
        if adult {
            mark_adult(&tx, aid)?;
        }
    }
    let backup = if !added.is_empty() {
        ctx.save_raw(
            kind,
            &raw,
            if vtyle {
                "vtyle_register"
            } else {
                "booth_bulk_register"
            },
            false,
            true,
        )?
    } else {
        Value::Null
    };
    if let Err(e) = tx.commit() {
        if !added.is_empty() {
            files.committed = true;
            ctx.rollback_raw(kind, &raw)?;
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
}
