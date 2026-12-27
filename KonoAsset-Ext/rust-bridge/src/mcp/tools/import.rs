#[cfg(test)]
use super::Context;
use super::{Result, Value, json, limit, privacy, string, values};
use crate::{booth, boxes::Filter, downloads};
use anyhow::{Context as _, ensure};

pub(super) const DENIED: &str = "MCP/API write operations are disabled. Enable 'mcp_allow_write' in settings to import downloads.";

fn candidates(
    scan: &Value,
    filter: &Filter,
    fetch: impl Fn(i64) -> Result<Value>,
) -> (Vec<Value>, usize) {
    let mut entries = vec![];
    let mut skipped = 0;
    for item in values(&scan["items"]) {
        if item["fileExists"] != true
            || item["alreadyInKonoAsset"] == true
            || item["alreadyRegistered"] == true
        {
            continue;
        }
        let mut entry = item.clone();
        if item["isAdult"] == true
            || item["is_adult"] == true
            || privacy::check_text(
                filter,
                &format!(
                    "{} {} {}",
                    string(&item["fileName"]),
                    string(&item["title"]),
                    string(&item["sourceUrl"])
                ),
            )
        {
            skipped += 1;
            continue;
        }
        if let Some(id) = booth::booth_id(&item["boothItemId"]) {
            // 区分を確認できなかった商品は登録を保留する。
            let Ok(meta) = fetch(id) else {
                skipped += 1;
                continue;
            };
            let probe = json!({"name":meta["title"],"tags":meta["tags"],"memo":meta["creator"],"category":meta["categoryHint"]});
            if meta["isAdult"] != false
                || privacy::DEFAULT.sensitive(&probe)
                || filter.sensitive(&probe)
            {
                skipped += 1;
                continue;
            }
            entry["title"] = meta["title"].clone();
            entry["creator"] = meta["creator"].clone();
            entry["sourceUrl"] = meta["shopItemUrl"].clone();
        }
        // ファイル名がタイトルに自動転記されるのを避ける。
        if string(&entry["title"]).trim().is_empty() {
            entry["title"] = json!("Imported Asset");
        }
        entries.push(entry);
    }
    (entries, skipped)
}

pub(super) fn run_unlocked(app: &crate::App, args: &Value, scope: &str) -> Result<Value> {
    let max = limit(&args["maxItems"], 20, 50)?;
    let kind = args["assetType"].as_str().unwrap_or("AvatarWearable");
    ensure!(
        matches!(
            kind,
            "AvatarWearable" | "Avatar" | "WorldObject" | "OtherAsset"
        ),
        "Invalid asset type"
    );
    // Phase 1: 権限と保存先を確認し、履歴の走査中は downloads 側でロックを解放する。
    let (scan, filter, target) = {
        let ctx = app
            .lock()
            .map_err(|_| anyhow::anyhow!("設定を取得できません"))?;
        ensure!(super::writable(&ctx, scope), DENIED);
        let target = downloads::DownloadTarget::read(&ctx);
        let filter = Filter::new(&ctx.config);
        // 外部入力から履歴 DB やファイル、登録対象を指定させない。
        let (_, scan) = downloads::route(
            app,
            ctx,
            "/api/downloads/scan",
            "",
            Some(&json!({"limit":max})),
        )?
        .context("scan")?;
        (scan, filter, target)
    };
    // Phase 2: BOOTH 外部 HTTP 通信を含むセンシティブ判定はロック外で実行する。
    let (entries, skipped) = candidates(&scan, &filter, booth::external_metadata);
    let mut items = vec![];
    if !entries.is_empty() {
        let request = json!({"entries":entries,"assetType":kind,
            "archiveOriginal":args["archiveOriginal"].as_bool().unwrap_or(true),
            "moveOriginal":args["moveOriginal"] == true});
        // Phase 3: 登録実行時のみ短時間ロックを再取得し、権限を再確認する。
        let (status, output) = {
            let ctx = app
                .lock()
                .map_err(|_| anyhow::anyhow!("設定を取得できません"))?;
            ensure!(super::writable(&ctx, scope), DENIED);
            target.verify(&ctx)?;
            downloads::route(app, ctx, "/api/downloads/import", "", Some(&request))?
                .context("import")?
        };
        ensure!(status == 200, "Registration failed");
        for item in values(&output["items"]) {
            if item["isAdult"] == true {
                continue;
            }
            items.push(json!({"assetId":privacy::clean(&item["assetId"]),"name":privacy::clean(&item["name"]),
                "createdNew":item["createdNew"]==true,"shopType":privacy::clean(&item["shopType"])}));
        }
    }
    let note = if skipped > 0 {
        format!(
            "R-18/センシティブ候補が {skipped} 件見つかったため、安全のため自動登録を保留しました（商品名・ファイル名は非表示）。KonoAsset+Plus の画面から手動でご確認ください。"
        )
    } else {
        String::new()
    };
    Ok(
        json!({"importedCount":items.len(),"createdNewCount":items.iter().filter(|i|i["createdNew"]==true).count(),
        "skippedSensitiveCount":skipped,"items":items,"privacyNote":note}),
    )
}

#[cfg(test)]
fn run(ctx: &mut Context, args: &Value, scope: &str) -> Result<Value> {
    let app = std::sync::Arc::new(std::sync::Mutex::new(std::mem::replace(
        ctx,
        Context {
            config: Value::Null,
            library_id: None,
            managed: false,
            path: std::path::PathBuf::new(),
            db: None,
            library_root: std::path::PathBuf::new(),
            desktop: Default::default(),
            watch_cache: Default::default(),
            settings_changed: tokio::sync::watch::channel(()).0,
            read_snapshot: Default::default(),
        },
    )));
    let res = run_unlocked(&app, args, scope);
    *ctx = std::sync::Arc::try_unwrap(app)
        .ok()
        .expect("single owner")
        .into_inner()
        .unwrap();
    res
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn external_import_ignores_caller_paths() -> Result<()> {
        // テストポートでは実際のブラウザ履歴を探索しない。
        let root = tempfile::tempdir()?;
        let mut db = rusqlite::Connection::open_in_memory()?;
        let tx = db.transaction()?;
        crate::db::initialize(&tx)?;
        tx.commit()?;
        let mut ctx = Context {
            config: json!({"port":18322,"mcp_allow_write":true}),
            library_id: None,
            managed: false,
            path: root.path().join("config.json"),
            db: Some(db),
            library_root: root.path().to_owned(),
            desktop: Default::default(),
            watch_cache: Default::default(),
            settings_changed: tokio::sync::watch::channel(()).0,
            read_snapshot: Default::default(),
        };
        let input = json!({"historyPaths":["outside"],"entries":[{"localPath":"outside"}]});
        assert!(run(&mut ctx, &input, "standard").is_err());
        ctx.config["mcp_local_full_token_enabled"] = json!(true);
        assert!(run(&mut ctx, &input, "standard").is_err());
        let data = run(&mut ctx, &input, "local_full")?;
        assert_eq!(
            data,
            json!({"importedCount":0,"createdNewCount":0,"skippedSensitiveCount":0,
            "items":[],"privacyNote":""})
        );
        Ok(())
    }

    #[test]
    fn blind_scan_rejects_hidden_and_unknown_metadata() {
        let filter = Filter::new(&json!({"sensitive_keywords":["非公開"]}));
        let scan = json!({"items":[
            {"fileExists":true,"fileName":"nsfw.zip"},
            {"fileExists":true,"fileName":"非公開.zip"},
            {"fileExists":true,"boothItemId":1234},
            {"fileExists":true,"boothItemId":1235},
            {"fileExists":true,"fileName":"private.zip"},
            {"fileExists":true,"alreadyInKonoAsset":true}
        ]});
        let (entries, skipped) = candidates(&scan, &filter, |id| {
            ensure!(id == 1234, "offline");
            Ok(json!({"isAdult":true}))
        });
        assert_eq!(skipped, 4);
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0]["title"], "Imported Asset");
    }
}
