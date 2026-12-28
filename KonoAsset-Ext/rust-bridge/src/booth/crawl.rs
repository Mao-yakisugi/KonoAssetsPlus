use super::*;

pub(super) fn items(db: &Connection) -> Result<Vec<Value>> {
    list(db, "SELECT * FROM booth_crawl_list ORDER BY added_at DESC")
}

pub(super) fn enriched(ctx: &Context) -> Result<Value> {
    let mut existing = HashMap::new();
    store::visit_assets_ref(&ctx.library_root, |_, a| {
        if let Some(id) = a["description"]["boothItemId"].as_i64() {
            existing.insert(id, (a["id"].clone(), a["description"]["name"].clone()));
        }
    })?;
    let mut rows = items(ctx.conn()?)?;
    for it in &mut rows {
        let found = it["booth_item_id"]
            .as_i64()
            .and_then(|id| existing.get(&id));
        it["alreadyInKonoAsset"] = json!(found.is_some());
        it["existingAssetId"] = json!(found.map(|(id, _)| id));
        it["existingAssetName"] = json!(found.map(|(_, name)| name));
    }
    Ok(json!({"items":rows}))
}

fn parsed(raw: &str) -> impl Iterator<Item = (i64, String)> + '_ {
    let mut seen = HashSet::new();
    raw.lines().map(str::trim).filter_map(move |line| {
        let id = parse_booth(line)?;
        seen.insert(id).then(|| {
            (
                id,
                normalize_url(if line.starts_with("http") { line } else { "" }, Some(id)),
            )
        })
    })
}
fn best_url(db: &Connection, id: i64, url: &str) -> Result<String> {
    let existing: Option<String> = db
        .query_row(
            "SELECT url FROM booth_crawl_list WHERE booth_item_id=?",
            [id],
            |r| r.get(0),
        )
        .optional()?;
    Ok(preferred_url(
        existing.as_deref().unwrap_or(""),
        url,
        Some(id),
    ))
}

pub(super) fn add(db: &Connection, body: &Value) -> Result<Value> {
    let mut raw = field(body, "text");
    for url in values(&body["urls"]) {
        raw.push('\n');
        raw.push_str(&text(url))
    }
    let tx = db.unchecked_transaction()?;
    let mut rows = vec![];
    for (id, url) in parsed(&raw) {
        let url = best_url(&tx, id, &url)?;
        rows.push(tx.query_row(
            "INSERT INTO booth_crawl_list(booth_item_id,url,status,list_type,source,added_at)
            VALUES (?,?,'queued','wishlist','manual',?)
            ON CONFLICT(booth_item_id) DO UPDATE SET url=excluded.url RETURNING *",
            params![id, url, crate::now()],
            row,
        )?);
    }
    tx.commit()?;
    Ok(json!({"addedCount":rows.len(),"items":rows}))
}

// Web API の生データを拡張機能の入力と同じ形式にする。
fn metadata(id: i64) -> Result<Value> {
    parse_metadata(id, web::booth(id)?)
}

pub(crate) fn external_metadata(id: i64) -> Result<Value> {
    let raw = web::booth(id)?;
    ensure!(raw["is_adult"] == false, "公開区分を確認できません");
    parse_metadata(id, raw)
}

fn parse_metadata(id: i64, raw: Value) -> Result<Value> {
    ensure!(raw.is_object(), "BOOTHの商品情報が不正です");
    let image = &raw["images"][0];
    let shop = &raw["shop"];
    let base = string(&shop["url"]).trim_end_matches('/');
    let url = if base.starts_with("http") {
        format!("{base}/items/{id}")
    } else {
        normalize_url("", Some(id))
    };
    let tags: Vec<_> = values(&raw["tags"])
        .iter()
        .map(|v| v.as_str().unwrap_or_else(|| string(&v["name"])).trim())
        .filter(|s| !s.is_empty())
        .collect();
    Ok(
        json!({"boothItemId":id,"title":field(&raw,"name"),"creator":field(shop,"name"),
        "categoryHint":field(&raw["category"],"name"),"tags":tags,"shopItemUrl":url,
        "price":field(&raw,"price"),"description":field(&raw,"description"),
        "thumbnailUrl":if flag(image,"original",false){string(&image["original"])}else{string(&image["resized"])},
        "isAdult":flag(&raw,"is_adult",false)}),
    )
}

pub(crate) fn tags(body: &Value) -> Result<Value> {
    let input = if body["boothItemIds"].is_null() && !body["boothItemId"].is_null() {
        std::slice::from_ref(&body["boothItemId"])
    } else {
        values(&body["boothItemIds"])
    };
    ensure!(
        !input.is_empty(),
        "boothItemIds must be a non-empty list of positive integers"
    );
    let mut ids = vec![];
    for item in input {
        let id = text(item).trim().parse::<i64>().map_err(|_| {
            let value = if item.is_string() {
                format!("'{}'", string(item))
            } else {
                text(item)
            };
            anyhow::anyhow!("Invalid boothItemId: {value}")
        })?;
        ensure!(id > 0, "boothItemId must be positive: {id}");
        if !ids.contains(&id) {
            ids.push(id)
        }
        ensure!(
            ids.len() <= 20,
            "boothItemIds cannot exceed 20 items per request"
        );
    }
    let mut items = vec![];
    let mut errors = vec![];
    for id in spaced(ids, delay(body, 0.35)) {
        match metadata(id) {
            Ok(mut item) => {
                if let Some(obj) = item.as_object_mut() {
                    obj.retain(|k, _| {
                        matches!(
                            k.as_str(),
                            "boothItemId"
                                | "title"
                                | "creator"
                                | "categoryHint"
                                | "shopItemUrl"
                                | "tags"
                        )
                    });
                }
                items.push(item);
            }
            Err(e) => errors.push(json!({"boothItemId":id,"error":e.to_string()})),
        }
    }
    Ok(
        json!({"ok":true,"items":items,"errors":errors,"fetchedCount":items.len(),"errorCount":errors.len()}),
    )
}

pub(crate) fn fetch_unlocked(app: &crate::App, body: &Value) -> Result<Value> {
    let filter = selection(body)?;
    let wait = delay(body, 0.6);
    let targets: Vec<(i64, String)> = {
        let ctx = app
            .lock()
            .map_err(|_| anyhow::anyhow!("設定を取得できません"))?;
        let db = ctx.conn()?;
        items(db)?
            .into_iter()
            .filter_map(|item| {
                let id = item["booth_item_id"].as_i64()?;
                let keep = match &filter {
                    Some(f) => f.contains(&id),
                    None => matches!(string(&item["status"]), "queued" | "error"),
                };
                keep.then(|| (id, string(&item["url"]).to_owned()))
            })
            .collect()
    };
    // C-2: 外部 HTTP 取得およびレート制限待機は Mutex<Context> を解放した状態で実行する。
    let mut fetched = Vec::with_capacity(targets.len());
    for (id, orig_url) in spaced(targets, wait) {
        fetched.push((id, orig_url, metadata(id)));
    }
    let mut rows = vec![];
    let mut errors = 0;
    for (id, orig_url, meta) in fetched {
        let ctx = app
            .lock()
            .map_err(|_| anyhow::anyhow!("設定を取得できません"))?;
        let db = ctx.conn()?;
        ctx.check_identity()?;
        let saved = match meta {
            Ok(m) => {
                let url = preferred_url(&orig_url, string(&m["shopItemUrl"]), Some(id));
                let lic_json =
                    assets::normalize_license_candidate(&Value::Null, string(&m["description"]))
                        .and_then(|v| serde_json::to_string(&v).ok())
                        .unwrap_or_default();
                db.query_row(
                    "UPDATE booth_crawl_list SET url=?,title=?,creator=?,category_hint=?,price=?,
                    thumbnail_url=?,status='fetched',error_message='',is_adult=MAX(is_adult,?),
                    license_json=COALESCE(NULLIF(?, ''), license_json),fetched_at=?
                    WHERE booth_item_id=? RETURNING *",
                    params![
                        url,
                        string(&m["title"]),
                        string(&m["creator"]),
                        string(&m["categoryHint"]),
                        string(&m["price"]),
                        string(&m["thumbnailUrl"]),
                        m["isAdult"] == true,
                        lic_json,
                        crate::now(),
                        id
                    ],
                    row,
                )?
            }
            Err(e) => {
                errors += 1;
                db.query_row("UPDATE booth_crawl_list SET status='error',error_message=?,fetched_at=? WHERE booth_item_id=? RETURNING *",
                    params![e.to_string(),crate::now(),id],row)?
            }
        };
        rows.push(saved);
    }
    Ok(
        json!({"processedCount":rows.len(),"fetchedCount":rows.len()-errors,"errorCount":errors,"items":rows}),
    )
}

fn capture_item_with_meta(
    ctx: &Context,
    raw: &Value,
    id: i64,
    mut url: String,
    purchased: bool,
    prefetched_meta: Option<&Value>,
) -> Result<Value> {
    let db = ctx.conn()?;
    let mut fields = [
        "title",
        "creator",
        "categoryHint",
        "price",
        "thumbnailUrl",
        "description",
    ]
    .map(|k| field(raw, k));
    let mut tags = clean(&raw["tags"]);
    let mut adult = flag(raw, "isAdult", false) || flag(raw, "is_adult", false);
    if let Some(m) = prefetched_meta {
        // BOOTH 公式 API の正確な商品名・ショップ名・高画質サムネ（original）を優先採用する。
        for (value, key) in fields.iter_mut().zip([
            "title",
            "creator",
            "categoryHint",
            "price",
            "thumbnailUrl",
            "description",
        ]) {
            let official = field(m, key);
            if !official.is_empty() {
                *value = official;
            }
        }
        let official_tags = clean(&m["tags"]);
        if !official_tags.is_empty() {
            tags = official_tags;
        }
        adult |= m["isAdult"] == true;
        url = preferred_url(&url, string(&m["shopItemUrl"]), Some(id));
    }
    ctx.check_identity()?;
    let url = best_url(db, id, &url)?;
    let [title, creator, category, price, image, description] = fields;
    let status = if title.is_empty() {
        "queued"
    } else {
        "fetched"
    };
    let source = if flag(raw, "source", false) {
        string(&raw["source"])
    } else {
        "auto_page"
    };
    let kind = if purchased { "purchased" } else { "wishlist" };
    let now = crate::now();
    let norm_license = assets::normalize_license_candidate(&raw["license"], &description);
    let license_json = norm_license
        .as_ref()
        .and_then(|v| serde_json::to_string(v).ok())
        .unwrap_or_default();
    let mut saved=db.query_row(
        "INSERT INTO booth_crawl_list(booth_item_id,url,title,creator,category_hint,price,thumbnail_url,
            status,list_type,source,booth_tags,is_adult,license_json,added_at,fetched_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(booth_item_id) DO UPDATE SET
            url=excluded.url, title=COALESCE(NULLIF(excluded.title,''),title),
            creator=COALESCE(NULLIF(excluded.creator,''),creator),
            category_hint=COALESCE(NULLIF(excluded.category_hint,''),category_hint),
            price=COALESCE(NULLIF(excluded.price,''),price),
            thumbnail_url=COALESCE(NULLIF(excluded.thumbnail_url,''),thumbnail_url),
            booth_tags=COALESCE(NULLIF(excluded.booth_tags,'[]'),booth_tags),
            is_adult=MAX(is_adult,excluded.is_adult),
            license_json=COALESCE(NULLIF(excluded.license_json,''),license_json),
            list_type=CASE WHEN excluded.list_type='purchased' THEN 'purchased' ELSE list_type END,
            source=excluded.source,
            status=CASE WHEN status IN ('registered','pending') OR excluded.title='' THEN status ELSE 'fetched' END,
            fetched_at=excluded.fetched_at RETURNING *",
        params![id,url,title,creator,category,price,image,status,kind,source,json_strings(&tags),adult,license_json,now,
            if title.is_empty(){""}else{now.as_str()}],row)?;
    if !description.is_empty() {
        saved["description"] = json!(description)
    }
    if let Some(lic) = norm_license {
        saved["license"] = lic;
    }
    saved["meta"] = record::meta(&raw["meta"], "booth", &json!(price));
    Ok(saved)
}

pub(crate) fn capture_unlocked(app: &crate::App, body: &Value) -> Result<Value> {
    capture_unlocked_with(app, body, metadata, register::fetch_thumbnail_with_fallback)
}

pub(super) fn capture_unlocked_with<Fm, Ft>(
    app: &crate::App,
    body: &Value,
    mut meta_fetcher: Fm,
    thumb_fetcher: Ft,
) -> Result<Value>
where
    Fm: FnMut(i64) -> Result<Value>,
    Ft: FnMut(i64, &str) -> Option<(&'static str, Vec<u8>)>,
{
    let input = if body["items"].is_null()
        && (body.get("url").is_some() || body.get("boothItemId").is_some())
    {
        std::slice::from_ref(body)
    } else {
        ensure!(body["items"].is_array(), "items must be a list");
        values(&body["items"])
    };
    let (expected_library_id, capture_all, auto_register_purchased, allow_if_running) = {
        let ctx = app
            .lock()
            .map_err(|_| anyhow::anyhow!("設定を取得できません"))?;
        let option = |key: &str, cfg: &str| {
            if body[key].is_null() {
                ctx.config[cfg] == true
            } else {
                flag(body, key, false)
            }
        };
        (
            ctx.library_id.clone(),
            option("captureUnpurchased", "booth_capture_unpurchased"),
            option("autoRegisterPurchased", "booth_auto_register_purchased"),
            crate::resolve_allow_if_running(&ctx.config, body),
        )
    };

    // M-01: 外部 BOOTH メタデータ取得は Mutex<Context> を解放した状態で実行する。
    let mut prepared: Vec<(&Value, i64, String, bool, Option<Value>)> = Vec::new();
    let mut skipped = 0;
    for raw in input {
        let purchased = flag(raw, "purchased", false);
        if !purchased && !capture_all {
            skipped += 1;
            continue;
        }
        let url = string(&raw["url"]).trim();
        let pair = if raw["boothItemId"].is_null() {
            parsed(url).next()
        } else {
            booth_id(&raw["boothItemId"]).map(|id| (id, normalize_url(url, Some(id))))
        };
        let Some((id, url)) = pair else { continue };
        let source = string(&raw["source"]);
        let needs_meta = ["title", "creator", "thumbnailUrl", "description"]
            .iter()
            .any(|k| field(raw, k).is_empty())
            || matches!(source, "orders_scan" | "library_scan")
            || register::is_low_res_booth_thumbnail(&field(raw, "thumbnailUrl"))
            || !record::shop_url(&url);
        let prefetched = if needs_meta {
            meta_fetcher(id).ok()
        } else {
            None
        };
        prepared.push((raw, id, url, purchased, prefetched));
    }

    let (mut captured, purchased_ids) = {
        let ctx = app
            .lock()
            .map_err(|_| anyhow::anyhow!("設定を取得できません"))?;
        ensure!(
            ctx.library_id == expected_library_id,
            "ライブラリが変更されました。画面を再読み込みしてください"
        );
        ctx.check_identity()?;
        let mut captured = Vec::with_capacity(prepared.len());
        let mut purchased_ids = Vec::new();
        for (raw, id, url, purchased, prefetched) in prepared {
            captured.push(capture_item_with_meta(
                &ctx,
                raw,
                id,
                url,
                purchased,
                prefetched.as_ref(),
            )?);
            if purchased {
                purchased_ids.push(id);
            }
        }
        (captured, purchased_ids)
    };

    let mut result = Value::Null;
    let mut deferred = false;
    if !purchased_ids.is_empty() && auto_register_purchased {
        match register::booth_items_unlocked_with(
            app,
            &json!({"defaultTags":["自動登録"]}),
            &purchased_ids,
            &captured,
            allow_if_running,
            thumb_fetcher,
        ) {
            Ok(v) => result = v,
            Err(e) if e.is::<protection::Running>() => {
                let ctx = app
                    .lock()
                    .map_err(|_| anyhow::anyhow!("設定を取得できません"))?;
                ensure!(
                    ctx.library_id == expected_library_id,
                    "ライブラリが変更されました。画面を再読み込みしてください"
                );
                ctx.check_identity()?;
                let tx = ctx.conn()?.unchecked_transaction()?;
                for item in &mut captured {
                    if item["list_type"] == "purchased"
                        && item["status"] != "registered"
                        && let Some(bid) = item["booth_item_id"].as_i64()
                    {
                        tx.execute(
                            "UPDATE booth_crawl_list SET status='pending' WHERE booth_item_id=?",
                            [bid],
                        )?;
                        item["status"] = json!("pending");
                    }
                }
                tx.commit()?;
                deferred = true;
            }
            Err(e) => return Err(e),
        }
    }
    Ok(
        json!({"capturedCount":captured.len(),"purchasedCount":purchased_ids.len(),"wishlistCount":captured.len()-purchased_ids.len(),
        "skippedUnpurchasedCount":skipped,"autoRegistered":result,"deferredBecauseRunning":deferred,"items":captured}),
    )
}
