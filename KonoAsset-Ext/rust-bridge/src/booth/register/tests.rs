use super::super::*;
use super::backfill::backfill_thumbnails_with;
use super::media::{
    is_low_res_booth_thumbnail, thumbnail_candidates_from_booth_json, unchanged_image,
};
use super::*;
use crate::boxes::R18;
use sha2::{Digest, Sha256};
use std::fs;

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
fn thumbnail_candidates_prefer_original_then_resized() {
    let resized = format!("https://{}/c/72x72/item.jpg", "booth.pximg.net");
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
        vec![original, resized]
    );
    assert!(is_low_res_booth_thumbnail(
        "https://booth.pximg.net/c/72x72/base/i/1/a.jpg"
    ));
    assert!(is_low_res_booth_thumbnail(
        "https://booth.pximg.net/c/128x128_a2/base/i/1/a.jpg"
    ));
    assert!(!is_low_res_booth_thumbnail(
        "https://booth.pximg.net/c/620x620/base/i/1/a.jpg"
    ));
    assert!(!is_low_res_booth_thumbnail(
        "https://booth.pximg.net/base/i/1/a.jpg"
    ));
}

#[test]
fn auto_capture_prefers_official_metadata_over_bad_extension_values() -> Result<()> {
    use std::sync::{Arc, Mutex};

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
    fs::create_dir_all(lib.join("images"))?;
    fs::create_dir_all(&plugin)?;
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
    jpg.resize(256, 0x77);
    let mut fetched_thumb_urls = Vec::new();
    let orig_url = "https://booth.pximg.net/base/i/991001/original.jpg".to_string();
    let orig_url_meta = orig_url.clone();

    let res = crawl::capture_unlocked_with(
        &app,
        &json!({
            "items": [{
                "boothItemId": 991001,
                "url": "https://shop.booth.pm/items/991001",
                "title": "¥ 3,000",
                "creator": "ポストする",
                "thumbnailUrl": "https://booth.pximg.net/c/72x72/base/i/991001/tiny.jpg",
                "source": "orders_scan",
                "purchased": true
            }],
            "autoRegisterPurchased": true,
            "allowIfRunning": true
        }),
        move |id| {
            Ok(json!({
                "boothItemId": id,
                "title": "公式タイトル商品",
                "creator": "公式ショップ名",
                "categoryHint": "衣装",
                "tags": ["VRChat", "衣装"],
                "shopItemUrl": format!("https://official.booth.pm/items/{id}"),
                "price": "¥ 3,000",
                "description": "公式説明",
                "thumbnailUrl": orig_url_meta,
                "isAdult": false
            }))
        },
        |_bid, primary| {
            fetched_thumb_urls.push(primary.to_string());
            Some(("jpg", jpg.clone()))
        },
    )?;

    assert_eq!(res["capturedCount"], 1);
    assert_eq!(res["items"][0]["title"], "公式タイトル商品");
    assert_eq!(res["items"][0]["creator"], "公式ショップ名");
    assert_eq!(res["items"][0]["thumbnail_url"], orig_url);
    assert_eq!(res["autoRegistered"]["registeredCount"], 1);
    assert_eq!(res["autoRegistered"]["added"][0]["name"], "公式タイトル商品");
    assert_eq!(fetched_thumb_urls, vec![orig_url]);
    Ok(())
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
    assert_eq!(called, vec![(1001, thumb_1001), (1002, String::new())]);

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
