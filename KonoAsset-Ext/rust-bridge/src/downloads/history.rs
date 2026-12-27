use super::*;
use rusqlite::{Connection, OpenFlags};

fn profiles(home: &Path) -> Vec<Value> {
    let mut found = vec![];
    for (browser, base) in [("Chrome", "Google/Chrome"), ("Edge", "Microsoft/Edge")] {
        let dir = home.join("AppData/Local").join(base).join("User Data");
        if check_path(home, &dir).is_err() {
            continue;
        }
        let Ok(list) = dir.read_dir() else { continue };
        let mut profiles: Vec<_> = list.flatten().map(|e| e.path()).collect();
        profiles.sort();
        for profile in profiles {
            let Some(name) = profile.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if name != "Default" && !name.starts_with("Profile ") {
                continue;
            }
            let path = profile.join("History");
            if check_path(home, &path).is_ok() && path.is_file() {
                found.push(json!({"browser":browser,"user":home.file_name().and_then(|n|n.to_str()),"profile":name,"path":path}));
            }
        }
    }
    found
}

pub(super) fn discover(config: &Value) -> Vec<Value> {
    if crate::config::is_test_port(config) {
        return vec![];
    }
    std::env::home_dir()
        .map(|home| profiles(&home))
        .unwrap_or_default()
}

fn webkit_date(value: i64) -> String {
    if value <= 0 {
        return String::new();
    }
    chrono::DateTime::from_timestamp_micros(value - 11_644_473_600_000_000)
        .filter(|dt| chrono::Datelike::year(dt) <= 9999)
        .map(|dt| dt.format("%Y-%m-%d").to_string())
        .unwrap_or_default()
}

fn shop(urls: &[String]) -> Value {
    let mut id = None;
    let mut url = String::new();
    let mut vtyle = None;
    for raw in urls {
        if let Some(bid) = booth::parse_booth(raw.trim()) {
            id.get_or_insert(bid);
            url = booth::preferred_url(&url, &booth::normalize_url(raw, Some(bid)), Some(bid));
        }
        vtyle = vtyle.or_else(|| booth::parse_vtyle(raw));
    }
    if id.is_some() {
        json!({"shopType":"booth","boothItemId":id,"vtyleProductId":"","sourceUrl":url})
    } else if let Some(pid) = vtyle {
        json!({"shopType":"vtyle","boothItemId":null,"vtyleProductId":pid,"sourceUrl":format!("https://shop.vtyle.com/products/{pid}")})
    } else {
        json!({"shopType":"unknown","boothItemId":null,"vtyleProductId":"","sourceUrl":""})
    }
}

fn chains(db: &Connection, limit: i64) -> rusqlite::Result<HashMap<i64, Vec<String>>> {
    let mut map = HashMap::<i64, Vec<String>>::new();
    let mut stmt =
        db.prepare("SELECT id,coalesce(url,'') FROM downloads_url_chains WHERE id IN (SELECT id FROM downloads ORDER BY start_time DESC LIMIT ?) ORDER BY id,chain_index")?;
    let mut rows = stmt.query([limit])?;
    while let Some(row) = rows.next()? {
        map.entry(row.get(0)?).or_default().push(row.get(1)?);
    }
    Ok(map)
}

fn check_source(config: &Value, allowed_dirs: &[PathBuf], path: &Path) -> Result<()> {
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default();
    let history = matches!(
        name.to_ascii_lowercase().as_str(),
        "history" | "history.sqlite" | "history.sqlite3" | "history.db" | "history_copy.sqlite"
    );
    ensure!(history, "Chrome または Edge の History を指定してください");
    // 監視先と Downloads に置いた履歴のコピー、または本人の Chrome/Edge 履歴のみ。
    let test = crate::config::is_test_port(config);
    let mut dirs: Vec<_> = values(&config["watch_dirs"])
        .iter()
        .map(string)
        .filter(|p| !p.trim().is_empty())
        .map(local)
        .collect();
    if !test && let Some(home) = std::env::home_dir() {
        dirs.push(home.join("Downloads"))
    }
    let copy = dirs
        .iter()
        .any(|dir| dir.is_absolute() && check_path(dir, path).is_ok());
    let browser = !copy
        && !test
        && name == "History"
        && discover(config)
            .iter()
            .any(|item| Path::new(string(&item["path"])) == path);
    ensure!(copy || browser, "許可された保存先の範囲外です");
    if test {
        ensure!(
            assets::allowed_in(allowed_dirs, path),
            "テスト環境外のパスは使用できません"
        );
    }
    Ok(())
}

pub(super) fn scan(app: &crate::App, ctx: MutexGuard<'_, Context>, body: &Value) -> Result<Value> {
    let snapshot = DownloadTarget::read(&ctx);
    let allowed_dirs = assets::allowed_dirs(&ctx);
    drop(ctx);

    let lock = || {
        app.lock()
            .map_err(|_| anyhow::anyhow!("設定を取得できません"))
    };
    let requested = values(&body["historyPaths"]);
    let paths: Vec<_> = if requested.is_empty() {
        discover(&snapshot.config)
            .iter()
            .map(|p| local(string(&p["path"])))
            .collect()
    } else {
        requested
            .iter()
            .map(string)
            .filter(|s| !s.trim().is_empty())
            .map(local)
            .collect()
    };
    for path in &paths {
        check_source(&snapshot.config, &allowed_dirs, path)?;
    }
    let known = flag(body, "onlyKnownShops", true);
    let limit = body
        .get("limit")
        .map(|v| assets::text(v).parse::<i64>())
        .transpose()?
        .unwrap_or(200);
    ensure!(
        (0..=10_000).contains(&limit),
        "limit は 0 から 10000 の範囲で指定してください"
    );
    if paths.is_empty() {
        return Ok(json!({"scannedDbs":[],"errors":[],"totalFound":0,"items":[]}));
    }
    let extras = {
        let ctx = lock()?;
        snapshot.verify(&ctx)?;
        let mut stmt = ctx.conn()?.prepare(
            "SELECT asset_id, booth_shop_url FROM asset_extras WHERE booth_shop_url IS NOT NULL",
        )?;
        stmt.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<HashMap<_, _>>>()?
    };
    let mut ids = HashMap::new();
    let mut urls = HashMap::new();
    for asset in store::list_all_assets(&snapshot.library_root)? {
        let aid = string(&asset["id"]);
        if let Some(id) = asset["description"]["boothItemId"].as_i64() {
            ids.insert(id, aid.to_owned());
        }
        if let Some(url) = extras.get(aid).filter(|url| !url.is_empty()) {
            urls.insert(url.trim_end_matches('/'), aid.to_owned());
        }
    }
    let mut items = vec![];
    let mut seen = HashSet::new();
    let mut scanned = vec![];
    let mut errors = vec![];
    for path in paths {
        if !path.is_file() {
            errors.push("History not found");
            continue;
        }
        let dir = tempfile::tempdir()?;
        let copy = dir.path().join("History.sqlite");
        snapshot.verify(&*lock()?)?;
        check_source(&snapshot.config, &allowed_dirs, &path)?;
        if let Err(err) = fs::copy(&path, &copy) {
            errors.push(if err.kind() == std::io::ErrorKind::PermissionDenied {
                "Copy failed: PermissionError"
            } else {
                "Copy failed: OSError"
            });
            continue;
        }
        scanned.push(
            path.file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default(),
        );
        let db = Connection::open_with_flags(copy, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        db.execute_batch(
            "PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA temp_store=MEMORY;",
        )?;
        let mut map = chains(&db, limit.saturating_mul(3)).unwrap_or_default();
        let mut stmt=db.prepare("SELECT id,coalesce(target_path,''),coalesce(tab_url,''),coalesce(tab_referrer_url,''),coalesce(start_time,0),coalesce(total_bytes,0) FROM downloads ORDER BY start_time DESC LIMIT ?")?;
        let mut rows = stmt.query([limit.saturating_mul(3)])?;
        while let Some(row) = rows.next()? {
            let raw: String = row.get(1)?;
            if raw.trim().is_empty() {
                continue;
            }
            let target = local(&raw);
            let ext = extension(&target);
            let mut chain = vec![row.get(2)?, row.get(3)?];
            chain.extend(map.remove(&row.get::<_, i64>(0)?).unwrap_or_default());
            let mut entry = shop(&chain);
            if entry["shopType"] == "unknown"
                && (known
                    || !matches!(
                        ext.as_str(),
                        ".zip" | ".rar" | ".7z" | ".unitypackage" | ".fbx" | ".vrm"
                    ))
            {
                continue;
            }
            let source = string(&entry["sourceUrl"]);
            if !seen.insert((target.clone(), source.to_owned())) {
                continue;
            }
            let existing = entry["boothItemId"]
                .as_i64()
                .and_then(|id| ids.get(&id))
                .or_else(|| urls.get(source.trim_end_matches('/')));
            entry["fileName"] = json!(target.file_name().unwrap_or_default().to_string_lossy());
            entry["localPath"] = json!(target);
            entry["fileExists"] =
                json!(assets::allowed_in(&allowed_dirs, &target) && target.exists());
            entry["extension"] = json!(ext);
            entry["sizeBytes"] = json!(row.get::<_, i64>(5)?);
            entry["downloadDate"] = json!(webkit_date(row.get(4)?));
            entry["alreadyInKonoAsset"] = json!(existing.is_some());
            entry["existingAssetId"] = json!(existing);
            items.push(entry);
            if items.len() as i64 >= limit {
                break;
            }
        }
    }
    snapshot.verify(&*lock()?)?;
    Ok(json!({"scannedDbs":scanned,"errors":errors,"totalFound":items.len(),"items":items}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn dates_and_shop_priority() {
        assert_eq!(webkit_date(11_644_473_600_000_000), "1970-01-01");
        assert_eq!(webkit_date(i64::MAX), "");
        assert_eq!(webkit_date(0), "");
        let found = shop(&[
            "https://shop.vtyle.com/products/abcd".into(),
            "https://booth.pm/ja/items/10001".into(),
            "https://demo.booth.pm/items/10001?secret".into(),
        ]);
        assert_eq!(found["sourceUrl"], "https://demo.booth.pm/items/10001");
    }
    #[test]
    fn profile_scope() -> Result<()> {
        let root = tempfile::tempdir()?;
        for profile in ["Default", "Profile 1", "Guest Profile"] {
            let dir = root
                .path()
                .join("AppData/Local/Google/Chrome/User Data")
                .join(profile);
            fs::create_dir_all(&dir)?;
            fs::write(dir.join("History"), [])?;
        }
        assert_eq!(profiles(root.path()).len(), 2);
        Ok(())
    }
}
