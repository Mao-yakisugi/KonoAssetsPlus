use super::*;
use rusqlite::{OptionalExtension, params};
use std::time::{Duration, Instant, SystemTime};
use tokio::sync::watch::Receiver;

pub(crate) type Cache = HashMap<PathBuf, (u64, SystemTime, String)>;

fn queue_item(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    Ok(json!({
        "id": row.get::<_,i64>("id")?, "file_path": row.get::<_,String>("file_path")?,
        "file_name":row.get::<_,String>("file_name")?, "file_size":row.get::<_,i64>("file_size")?,
        "sha256":row.get::<_,String>("sha256")?, "status":row.get::<_,String>("status")?,
        "duplicate_asset_id":row.get::<_,Option<String>>("duplicate_asset_id")?,
        "duplicate_rel_path":row.get::<_,Option<String>>("duplicate_rel_path")?,
        "detected_at":row.get::<_,String>("detected_at")?
    }))
}

pub(super) fn list(ctx: &Context, query: &str) -> Result<Value> {
    let filter = form_urlencoded::parse(query.as_bytes())
        .find(|(k, v)| k == "status" && !v.is_empty())
        .map(|(_, v)| v.into_owned());
    let mut stmt = ctx.conn()?.prepare(
        "SELECT * FROM watch_queue WHERE ?1 IS NULL OR status=?1 ORDER BY detected_at DESC",
    )?;
    let rows = stmt
        .query_map([filter], queue_item)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(json!({"items":rows}))
}

pub(super) fn status(ctx: &Context, id: &str, next: &str) -> Result<(u16, Value)> {
    let id = id
        .parse::<i64>()
        .with_context(|| format!("invalid literal for int() with base 10: '{id}'"))?;
    ensure!(
        matches!(next, "pending" | "duplicate" | "dismissed" | "imported"),
        "Invalid status: {next}"
    );
    ctx.check_identity()?;
    if ctx.conn()?.execute(
        "UPDATE watch_queue SET status=? WHERE id=?",
        params![next, id],
    )? == 0
    {
        return Ok((404, json!({"error":"Queue item not found"})));
    }
    Ok((200, json!({"id":id,"status":next})))
}

#[derive(PartialEq)]
struct Settings {
    library: Option<String>,
    library_root: PathBuf,
    plugin: PathBuf,
    dirs: Vec<PathBuf>,
    test_roots: Option<[PathBuf; 2]>,
    extensions: HashSet<String>,
    interval: Duration,
}

impl Settings {
    fn read(ctx: &Context) -> Self {
        Self {
            library: ctx.library_id.clone(),
            library_root: ctx.library_root.clone(),
            plugin: config::plugin(&ctx.config),
            test_roots: config::is_test_port(&ctx.config)
                .then(|| [config::plugin(&ctx.config), ctx.library_root.clone()]),
            dirs: values(&ctx.config["watch_dirs"])
                .iter()
                .map(string)
                .filter(|p| !p.trim().is_empty())
                .map(local)
                .filter(|p| p.is_absolute())
                .collect(),
            extensions: values(&ctx.config["watch_extensions"])
                .iter()
                .map(|v| string(v).to_lowercase())
                .collect(),
            interval: Duration::try_from_secs_f64(
                ctx.config["watch_interval_sec"].as_f64().unwrap_or(5.0),
            )
            .unwrap_or(Duration::from_secs(5))
            .max(Duration::from_millis(50)),
        }
    }
}

struct Scan {
    files: Vec<PathBuf>,
    cache: Cache,
    hits: usize,
}

// 大容量のパッケージでも終了通知が来たら読み込みを中断する。
fn digest(path: &Path, stopped: &impl Fn() -> bool) -> Result<String> {
    use sha2::{Digest, Sha256};
    use std::io::Read;
    let mut reader = fs::File::open(path)?;
    let mut hash = Sha256::new();
    let mut buffer = [0; 64 * 1024];
    loop {
        ensure!(!stopped(), "監視終了");
        let n = reader.read(&mut buffer)?;
        if n == 0 {
            return Ok(format!("{:x}", hash.finalize()));
        }
        hash.update(&buffer[..n]);
    }
}

fn collect(settings: &Settings, mut cache: Cache, stopped: impl Fn() -> bool) -> Result<Scan> {
    let mut files = vec![];
    let mut hits = 0;
    for watch in &settings.dirs {
        // テスト環境では監視先自体より上位のジャンクションも毎回検証する。
        let base = if let Some(roots) = &settings.test_roots {
            let Some(root) = roots.iter().find(|root| watch.starts_with(root)) else {
                continue;
            };
            root
        } else {
            watch
        };
        let mut dirs = vec![watch.clone()];
        while let Some(dir) = dirs.pop() {
            ensure!(!stopped(), "監視終了");
            if check_path(base, &dir).is_err() {
                continue;
            }
            let Ok(list) = dir.read_dir() else { continue };
            let mut children = vec![];
            for item in list.flatten() {
                ensure!(!stopped(), "監視終了");
                let file = item.path();
                if check_path(base, &file).is_err() {
                    continue;
                }
                if file.is_dir() {
                    children.push(file);
                    continue;
                }
                let ext = extension(&file);
                if matches!(ext.as_str(), ".crdownload" | ".part" | ".tmp" | ".download")
                    || (!settings.extensions.is_empty() && !settings.extensions.contains(&ext))
                {
                    continue;
                }
                let Ok(meta) = file.metadata() else { continue };
                if !meta.is_file() {
                    continue;
                }
                let (len, modified) = (meta.len(), meta.modified()?);
                if cache
                    .get(&file)
                    .is_some_and(|(l, m, _)| (*l, *m) == (len, modified))
                {
                    hits += 1;
                } else {
                    let Ok(sha) = digest(&file, &stopped) else {
                        continue;
                    };
                    if check_path(base, &file).is_err()
                        || !file
                            .metadata()
                            .is_ok_and(|m| m.len() == len && m.modified().ok() == Some(modified))
                    {
                        continue;
                    }
                    cache.insert(file.clone(), (len, modified, sha));
                }
                files.push(file);
            }
            dirs.extend(children.into_iter().rev());
        }
    }
    let seen: HashSet<_> = files.iter().collect();
    cache.retain(|path, _| seen.contains(path));
    Ok(Scan { files, cache, hits })
}

fn enqueue(ctx: &mut Context, scan: Scan, stop: Option<&Receiver<bool>>) -> Result<Value> {
    ctx.check_identity()?;
    let tx = ctx.conn()?.unchecked_transaction()?;
    let mut items = vec![];
    let mut duplicates = 0;
    let mut pending = 0;
    {
        let mut matches =
            tx.prepare("SELECT asset_id,rel_path FROM asset_hashes WHERE sha256=? LIMIT 1")?;
        let mut unchanged=tx.prepare("SELECT sha256 IS ?2 AND file_size IS ?3 AND duplicate_asset_id IS ?4 AND duplicate_rel_path IS ?5 FROM watch_queue WHERE file_path=?1")?;
        let mut save=tx.prepare("INSERT INTO watch_queue (file_path,file_name,sha256,file_size,status,duplicate_asset_id,duplicate_rel_path,detected_at)
            VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(file_path) DO UPDATE SET
                sha256=excluded.sha256,file_size=excluded.file_size,
                status=CASE WHEN watch_queue.sha256=excluded.sha256 AND watch_queue.status IN ('dismissed','imported')
                    THEN watch_queue.status ELSE excluded.status END,
                duplicate_asset_id=excluded.duplicate_asset_id, duplicate_rel_path=excluded.duplicate_rel_path
            WHERE watch_queue.sha256 IS NOT excluded.sha256 OR watch_queue.file_size IS NOT excluded.file_size
                OR watch_queue.duplicate_asset_id IS NOT excluded.duplicate_asset_id
                OR watch_queue.duplicate_rel_path IS NOT excluded.duplicate_rel_path")?;
        let mut read = tx.prepare("SELECT * FROM watch_queue WHERE file_path=?")?;
        for path in &scan.files {
            let (size, _, sha) = &scan.cache[path];
            let dupe = matches
                .query_row([sha], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })
                .optional()?;
            let status = if dupe.is_some() {
                "duplicate"
            } else {
                "pending"
            };
            let (asset, rel) = dupe.unzip();
            let key = path.to_string_lossy();
            if let Some(stop) = stop {
                ensure!(!*stop.borrow(), "監視終了");
                // ハッシュ索引の変更は検出しながら、同一行の UPSERT と採番を省く。
                if unchanged
                    .query_row(params![key, sha, size, asset, rel], |row| {
                        row.get::<_, bool>(0)
                    })
                    .optional()?
                    .unwrap_or(false)
                {
                    continue;
                }
            }
            save.execute(params![
                key,
                path.file_name()
                    .context("監視ファイル名が不正です")?
                    .to_string_lossy(),
                sha,
                size,
                status,
                asset,
                rel,
                crate::now()
            ])?;
            if stop.is_some() {
                continue;
            }
            let item = read.query_row([key], queue_item)?;
            duplicates += usize::from(item["status"] == "duplicate");
            pending += usize::from(item["status"] == "pending");
            items.push(item);
        }
    }
    ctx.check_identity()?;
    tx.commit()?;
    ctx.watch_cache = scan.cache;
    if stop.is_some() {
        return Ok(Value::Null);
    }
    Ok(
        json!({"scannedFiles":items.len(),"pendingCount":pending,"duplicateCount":duplicates,"cacheHits":scan.hits,"items":items}),
    )
}

pub(super) fn scan(app: &crate::App, ctx: MutexGuard<'_, Context>) -> Result<Value> {
    ctx.check_identity()?;
    let settings = Settings::read(&ctx);
    let cache = ctx.watch_cache.clone();
    drop(ctx);

    let scan = collect(&settings, cache, || false)?;
    let mut ctx = app
        .lock()
        .map_err(|_| anyhow::anyhow!("設定を取得できません"))?;
    ensure!(
        Settings::read(&ctx) == settings,
        "ライブラリまたは監視設定が変更されました。再実行してください"
    );
    enqueue(&mut ctx, scan, None)
}

// サイズの大きいファイルのハッシュ計算中も HTTP を受け付ける。
// 保存先、監視設定のいずれかが変わった時は前のスキャン結果を破棄する。
fn background(
    app: &crate::App,
    stop: &Receiver<bool>,
    previous: Option<&Settings>,
    last: Instant,
) -> Result<(Settings, bool)> {
    let lock = || {
        app.lock()
            .map_err(|_| anyhow::anyhow!("設定を取得できません"))
    };
    let (settings, cache) = {
        let ctx = lock()?;
        let settings = Settings::read(&ctx);
        if settings.dirs.is_empty()
            || (previous == Some(&settings) && last.elapsed() < settings.interval)
        {
            return Ok((settings, false));
        }
        ctx.check_identity()?;
        (settings, ctx.watch_cache.clone())
    };
    let files = collect(&settings, cache, || *stop.borrow())?;
    let mut ctx = lock()?;
    if !*stop.borrow() && Settings::read(&ctx) == settings {
        enqueue(&mut ctx, files, Some(stop))?;
    }
    Ok((settings, true))
}

pub async fn watch(app: crate::App, mut stop: Receiver<bool>, mut changed: Receiver<()>) {
    let mut previous = None;
    let mut last = Instant::now();
    while !*stop.borrow() {
        let app = app.clone();
        let signal = stop.clone();
        let Ok(result) =
            tokio::task::spawn_blocking(move || background(&app, &signal, previous.as_ref(), last))
                .await
        else {
            break;
        };
        let delay = match result {
            Ok((settings, did_scan)) => {
                if did_scan {
                    last = Instant::now()
                }
                let delay = if settings.dirs.is_empty() {
                    Duration::MAX
                } else {
                    settings.interval.saturating_sub(last.elapsed())
                };
                previous = Some(settings);
                delay
            }
            Err(_) => {
                previous = None;
                Duration::from_secs(1)
            }
        };
        tokio::select! {
            _=tokio::time::sleep(delay), if delay!=Duration::MAX=>{},
            update=changed.changed()=>{if update.is_err(){break}} ,
            update=stop.changed()=>{if update.is_err() || *stop.borrow(){break}}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filtered_files_and_cache() -> Result<()> {
        let root = tempfile::tempdir()?;
        let dir = root.path();
        let settings = Settings {
            library: None,
            library_root: dir.to_owned(),
            plugin: dir.to_owned(),
            dirs: vec![dir.to_owned()],
            test_roots: None,
            extensions: HashSet::new(),
            interval: Duration::from_secs(1),
        };
        let path = dir.join("one.zip");
        fs::write(&path, b"asset")?;
        fs::write(dir.join("partial.crdownload"), b"unfinished")?;
        fs::write(dir.join("two.zip"), b"hardlink")?;
        fs::hard_link(dir.join("two.zip"), dir.join("link.zip"))?;
        let first = collect(&settings, Cache::new(), || false)?;
        assert_eq!(first.files, vec![path.clone()]);
        assert_eq!(first.cache[&path].2, hash(&path)?);
        let second = collect(&settings, first.cache, || false)?;
        assert_eq!(second.hits, 1);
        assert!(digest(&path, &|| true).is_err());
        fs::remove_file(path)?;
        assert!(collect(&settings, second.cache, || false)?.cache.is_empty());
        Ok(())
    }
}
