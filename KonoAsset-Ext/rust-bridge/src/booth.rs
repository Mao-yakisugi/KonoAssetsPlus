//! BOOTH 巡回・購入済み商品の登録、VTYLE 取り込み、更新確認。
use crate::{
    Context,
    assets::{self, clean, flag, string, text, values},
    protection, store, web,
};
use anyhow::{Result, ensure};
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    time::Duration,
};

mod crawl;
pub(crate) use crawl::{capture_unlocked, external_metadata, fetch_unlocked, tags};
mod record;
mod register;
mod updates;
pub(crate) use record::{booth_id, normalize_url, parse_booth, parse_vtyle, preferred_url, record};
pub(crate) use register::{
    backfill_thumbnails_unlocked, booth_unlocked, mark_adult, sniff_image_ext, vtyle_unlocked,
};
pub(crate) use updates::check_unlocked;

fn row(r: &Row<'_>) -> rusqlite::Result<Value> {
    let mut out = json!({});
    for (index, key) in r.as_ref().column_names().iter().enumerate() {
        out[*key] = match *key {
            "id" | "booth_item_id" | "is_adult" => json!(r.get::<_, i64>(index)?),
            "has_update" => json!(r.get::<_, bool>(index)?),
            _ => json!(r.get::<_, Option<String>>(index)?),
        };
    }
    Ok(out)
}

fn list(db: &Connection, sql: &str) -> Result<Vec<Value>> {
    Ok(db
        .prepare(sql)?
        .query_map([], row)?
        .collect::<rusqlite::Result<_>>()?)
}

fn field(v: &Value, k: &str) -> String {
    if flag(v, k, false) {
        text(&v[k]).trim().to_owned()
    } else {
        String::new()
    }
}

pub(crate) fn parse_strict_booth_item_id(raw: &str) -> Result<i64> {
    let trimmed = raw.trim();
    ensure!(
        !trimmed.is_empty() && trimmed.bytes().all(|b| b.is_ascii_digit()),
        "booth_item_id must be a positive numeric string"
    );
    let id = trimmed.parse::<i64>()?;
    ensure!(id > 0, "booth_item_id must be positive");
    Ok(id)
}

fn ids(body: &Value) -> Result<Vec<i64>> {
    values(&body["boothItemIds"])
        .iter()
        .map(|v| parse_strict_booth_item_id(&text(v)))
        .collect()
}

fn selection(body: &Value) -> Result<Option<HashSet<i64>>> {
    if body["boothItemIds"].is_array() {
        Ok(Some(ids(body)?.into_iter().collect()))
    } else {
        Ok(None)
    }
}

fn delay(body: &Value, default: f64) -> Duration {
    let value = text(&body["delaySec"])
        .parse::<f64>()
        .ok()
        .filter(|x| x.is_finite())
        .unwrap_or(default);
    Duration::from_secs_f64(value.clamp(0., 3.))
}

fn spaced<T>(items: impl IntoIterator<Item = T>, delay: Duration) -> impl Iterator<Item = T> {
    items.into_iter().enumerate().map(move |(i, item)| {
        if i > 0 && !delay.is_zero() {
            std::thread::sleep(delay);
        }
        item
    })
}

// Python の json.dumps(..., ensure_ascii=False) と同じ区切り。更新署名でも使用する。
fn json_strings(strings: &[String]) -> String {
    format!(
        "[{}]",
        strings
            .iter()
            .map(|s| json!(s).to_string())
            .collect::<Vec<_>>()
            .join(", ")
    )
}

pub(crate) fn route(
    ctx: &Context,
    path: &str,
    _query: &str,
    body: Option<&Value>,
) -> Result<Option<(u16, Value)>> {
    let Some(body) = body else {
        return Ok(match path {
            "/api/booth/crawl" => Some((200, crawl::enriched(ctx)?)),
            "/api/updates" => Some((200, json!({"items":updates::list_checks(ctx.conn()?)?}))),
            _ => None,
        });
    };
    let result = match path {
        "/api/booth/crawl/add" => return Ok(Some((201, crawl::add(ctx.conn()?, body)?))),
        _ => {
            if let Some(id) = path
                .strip_prefix("/api/booth/crawl/")
                .and_then(|s| s.strip_suffix("/delete"))
            {
                let id = parse_strict_booth_item_id(id.trim_matches('/'))?;
                if ctx
                    .conn()?
                    .execute("DELETE FROM booth_crawl_list WHERE booth_item_id=?", [id])?
                    == 0
                {
                    return Ok(Some((404, json!({"error":"Crawl item not found"}))));
                }
                json!({"deletedBoothItemId":id})
            } else if let Some(id) = path
                .strip_prefix("/api/updates/")
                .and_then(|s| s.strip_suffix("/dismiss"))
            {
                let id = parse_strict_booth_item_id(id.trim_matches('/'))?;
                if ctx.conn()?.execute("UPDATE booth_update_checks SET has_update=0, update_reason='確認済み' WHERE booth_item_id=?",[id])?==0{
                    return Ok(Some((404,json!({"error":"Update check entry not found"}))));
                }
                json!({"dismissedBoothItemId":id})
            } else {
                return Ok(None);
            }
        }
    };
    Ok(Some((200, result)))
}

pub(crate) fn flush_unlocked(app: &crate::App, body: &Value) -> Result<Value> {
    let (allow_if_running, ids): (bool, Vec<i64>) = {
        let ctx = app
            .lock()
            .map_err(|_| anyhow::anyhow!("設定を取得できません"))?;
        let allow = crate::resolve_allow_if_running(&ctx.config, body);
        ctx.check_identity()?;
        let ids = ctx
            .conn()?
            .prepare("SELECT booth_item_id FROM booth_crawl_list WHERE list_type='purchased' AND status='pending' ORDER BY added_at DESC")?
            .query_map([], |r| r.get(0))?
            .collect::<rusqlite::Result<Vec<i64>>>()?;
        (allow, ids)
    };
    if ids.is_empty() {
        return Ok(json!({"registeredCount":0,"skippedExistingCount":0,"pendingCount":0}));
    }
    register::booth_items_unlocked(
        app,
        &json!({"defaultTags":["自動登録"]}),
        &ids,
        &[],
        allow_if_running,
    )
}

fn collect_auto_flush_pending_ids(app: &crate::App) -> Result<Vec<i64>> {
    let ctx = app
        .lock()
        .map_err(|_| anyhow::anyhow!("設定を取得できません"))?;
    if ctx.config["auto_flush_on_exit"] != true
        || ctx.config["booth_auto_register_purchased"] != true
        || ctx.config["share_original"] == true
        || ctx.library_id.is_none()
    {
        return Ok(Vec::new());
    }
    ctx.check_identity()?;
    let ids = ctx
        .conn()?
        .prepare("SELECT booth_item_id FROM booth_crawl_list WHERE list_type='purchased' AND status='pending' ORDER BY added_at DESC")?
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<Vec<i64>>>()?;
    Ok(ids)
}

/// MEDIUM-01: 終了時自動フラッシュでも `Mutex<Context>` を保持したまま外部 HTTP 通信を行わないよう、
/// `flush_unlocked` と同じく 3 フェーズ（短時間ロック抽出 → ロック外サムネイル取得 → 再検証＋書き込み）で実行する。
pub fn auto_flush_on_exit(app: &crate::App) -> Result<()> {
    let ids = collect_auto_flush_pending_ids(app)?;
    if ids.is_empty() {
        return Ok(());
    }
    register::booth_items_unlocked(app, &json!({"defaultTags":["自動登録"]}), &ids, &[], false)?;
    Ok(())
}

#[cfg(test)]
pub(crate) fn auto_flush_on_exit_with<F>(app: &crate::App, thumb_fetcher: F) -> Result<()>
where
    F: FnMut(i64, &str) -> Option<(&'static str, Vec<u8>)>,
{
    let ids = collect_auto_flush_pending_ids(app)?;
    if ids.is_empty() {
        return Ok(());
    }
    register::booth_items_unlocked_with(
        app,
        &json!({"defaultTags":["自動登録"]}),
        &ids,
        &[],
        false,
        thumb_fetcher,
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{auto_flush_on_exit_with, parse_strict_booth_item_id};
    use serde_json::json;
    use std::{
        fs,
        sync::{Arc, Mutex},
    };

    struct TestRootGuard(Option<std::ffi::OsString>);
    impl Drop for TestRootGuard {
        fn drop(&mut self) {
            unsafe {
                match self.0.take() {
                    Some(v) => std::env::set_var("KONOASSET_TEST_ROOT", v),
                    None => std::env::remove_var("KONOASSET_TEST_ROOT"),
                }
            }
        }
    }

    #[test]
    fn booth_item_id_requires_strict_positive_digits() {
        assert_eq!(parse_strict_booth_item_id("123456").unwrap(), 123456);
        assert_eq!(parse_strict_booth_item_id(" 98765 ").unwrap(), 98765);
        for bad in [
            "",
            "0",
            "-123",
            "+123",
            "123\" onclick=alert(1)",
            "123abc",
            "12_34",
        ] {
            assert!(
                parse_strict_booth_item_id(bad).is_err(),
                "expected '{bad}' to be rejected"
            );
        }
    }

    #[test]
    fn medium01_auto_flush_on_exit_releases_context_lock_during_http_fetch() -> anyhow::Result<()> {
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
        for file in [
            "avatars.json",
            "avatarWearables.json",
            "worldObjects.json",
            "otherAssets.json",
        ] {
            fs::write(
                lib.join("metadata").join(file),
                r#"{"version":3,"data":[]}"#,
            )?;
        }
        let cfg_path = plugin.join("config.json");
        fs::write(
            &cfg_path,
            serde_json::to_vec(&json!({
                "konoasset_data_dir": lib.to_string_lossy(),
                "plugin_data_dir": plugin.to_string_lossy(),
                "port": crate::config::TEST_PORT,
                "auto_flush_on_exit": true,
                "booth_auto_register_purchased": true,
                "share_original": false,
                "allow_write_while_running": true,
                "api_token": "tok-auto-flush-test"
            }))?,
        )?;
        let ctx = crate::Context::open(cfg_path)?;
        {
            let db = ctx.conn()?;
            db.execute(
                "INSERT INTO booth_crawl_list (booth_item_id, list_type, title, creator, url, thumbnail_url, status, added_at) VALUES (?1, 'purchased', 'Auto Flush Item', 'Shop A', 'https://booth.pm/ja/items/888001', 'https://booth.pximg.net/test.png', 'pending', '2026-01-01T00:00:00Z')",
                [888001_i64],
            )?;
        }
        let app: crate::App = Arc::new(Mutex::new(ctx));
        let mut saw_unlocked_fetch = false;
        let app_check = app.clone();
        auto_flush_on_exit_with(&app, |bid, _url| {
            assert_eq!(bid, 888001);
            // ロック外で実行されていれば try_lock() が即座に成功する
            assert!(
                app_check.try_lock().is_ok(),
                "Mutex<Context> must NOT be held during external HTTP thumbnail fetch in auto_flush_on_exit"
            );
            saw_unlocked_fetch = true;
            None
        })?;
        assert!(
            saw_unlocked_fetch,
            "pending purchased item should invoke thumbnail fetcher outside the lock"
        );
        Ok(())
    }
}
