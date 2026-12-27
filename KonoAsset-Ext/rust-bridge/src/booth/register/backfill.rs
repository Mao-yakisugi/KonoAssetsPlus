use super::super::*;
use super::{Staged, ThumbCache, fetch_thumbnail_with_fallback, is_valid_image_file};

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

pub(crate) fn backfill_thumbnails_unlocked_with<F>(
    app: &crate::App,
    body: &Value,
    mut fetcher: F,
) -> Result<Value>
where
    F: FnMut(i64, &str) -> Option<(&'static str, Vec<u8>)>,
{
    let dry_run = flag(body, "dryRun", false);
    let sleep_dur = delay(body, 0.35);
    let (expected_library_id, allow_if_running, missing_bids): (
        Option<String>,
        bool,
        Vec<(i64, String)>,
    ) = {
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
pub(super) fn backfill_thumbnails_with<F>(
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
