use crate::{Context, assets, protection::check_path, store};
use anyhow::{Result, bail, ensure};
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};

pub(super) enum Inspection {
    Hashes {
        root: PathBuf,
        library_id: Option<String>,
    },
    Analyze {
        root: PathBuf,
        top: usize,
        extras: Value,
        groups: i64,
        savings: i64,
    },
}

pub(super) fn prepare_inspection(
    ctx: &Context,
    path: &str,
    query: &str,
    post: bool,
) -> Result<Option<Inspection>> {
    match (path, post) {
        ("/api/hashes/scan", true) => Ok(Some(Inspection::Hashes {
            root: ctx.library_root.clone(),
            library_id: ctx.library_id.clone(),
        })),
        ("/api/storage/analyze", false) => {
            let mut top = 30;
            if let Some((_, s)) =
                form_urlencoded::parse(query.as_bytes()).find(|(k, v)| k == "topN" && !v.is_empty())
            {
                let Ok(n) = s.trim().parse::<i64>() else {
                    bail!("invalid literal for int() with base 10: '{s}'")
                };
                top = n.clamp(1, 200) as usize;
            }
            let db = ctx.conn()?;
            let extras = assets::list_extras(db)?;
            // 各グループの先頭は残し、重複ファイルの一覧をメモリに取り込まない。
            let (groups, savings) = db.query_row(
                "SELECT COUNT(DISTINCT sha256), COALESCE(SUM(file_size),0)
                 FROM asset_hashes WHERE id NOT IN (SELECT MIN(id) FROM asset_hashes GROUP BY sha256)",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            Ok(Some(Inspection::Analyze {
                root: ctx.library_root.clone(),
                top,
                extras,
                groups,
                savings,
            }))
        }
        _ => Ok(None),
    }
}

impl Inspection {
    pub(super) fn run(self, app: &crate::App) -> Result<(u16, Value)> {
        #[cfg(test)]
        crate::stopped_tests::on_inspection();
        match self {
            Self::Analyze {
                root,
                top,
                extras,
                groups,
                savings,
            } => Ok((200, analyze(&root, top, &extras, groups, savings)?)),
            Self::Hashes { root, library_id } => {
                // 並行する走査の完了順が逆転して古い結果で上書きされないようにする。
                // このロックを待つ間も Context は保持しない。
                static SCAN: Mutex<()> = Mutex::new(());
                let _scan = SCAN.lock().unwrap_or_else(|e| e.into_inner());
                let files = collect_hashes(&root)?;
                let ctx = app
                    .lock()
                    .map_err(|_| anyhow::anyhow!("設定を取得できません"))?;
                if ctx.library_root != root || ctx.library_id != library_id {
                    return Ok((
                        409,
                        json!({
                            "code":"library_changed", "error":"ライブラリが変更されました。画面を再読み込みしてください"
                        }),
                    ));
                }
                if ctx.check_identity().is_err() {
                    return Ok((
                        409,
                        json!({
                            "code":"target_mismatch","error":"Plus本体で保存先と共有承認を確認し、画面を再読み込みしてください"
                        }),
                    ));
                }
                Ok((200, persist_hashes(ctx.conn()?, files)?))
            }
        }
    }
}

/// Python の rglob と同様、各ディレクトリのファイルを先に処理する。
fn walk(root: &Path, dir: &Path, mut visit: impl FnMut(&Path, u64) -> Result<()>) -> Result<usize> {
    let mut skipped = 0;
    let mut pending = vec![dir.to_path_buf()];
    while let Some(current) = pending.pop() {
        check_path(root, &current)?;
        let mut children = Vec::new();
        for entry in fs::read_dir(current)? {
            let entry = entry?;
            if entry.file_type()?.is_file()
                && entry
                    .file_name()
                    .to_string_lossy()
                    .ends_with(":Zone.Identifier")
            {
                skipped += 1;
                continue;
            }
            let path = entry.path();
            check_path(root, &path)?;
            let meta = entry.metadata()?;
            if meta.is_dir() {
                children.push(path);
            } else if meta.is_file() {
                visit(&path, meta.len())?;
            }
        }
        pending.extend(children.into_iter().rev());
    }
    Ok(skipped)
}

struct HashScan {
    indexed_at: String,
    skipped: usize,
    files: Vec<HashedFile>,
}

struct HashedFile {
    asset_id: std::sync::Arc<str>,
    relative: String,
    sha256: String,
    size: u64,
}

fn collect_hashes(root: &Path) -> Result<Option<HashScan>> {
    let data = root.join("data");
    check_path(root, &data)?;
    if !data.try_exists()? {
        return Ok(None);
    }
    let mut scan = HashScan {
        indexed_at: crate::now(),
        skipped: 0,
        files: Vec::new(),
    };
    for entry in fs::read_dir(&data)? {
        let dir = entry?.path();
        check_path(root, &dir)?;
        if !dir.is_dir() {
            continue;
        }
        let Some(name) = dir.file_name() else {
            continue;
        };
        let asset_id = std::sync::Arc::<str>::from(name.to_string_lossy());
        scan.skipped += walk(root, &dir, |path, size| {
            scan.files.push(HashedFile {
                asset_id: asset_id.clone(),
                relative: path.strip_prefix(&dir)?.to_string_lossy().into_owned(),
                sha256: assets::hash(path)?,
                size,
            });
            Ok(())
        })?;
    }
    Ok(Some(scan))
}

fn persist_hashes(db: &Connection, scan: Option<HashScan>) -> Result<Value> {
    let Some(scan) = scan else {
        return Ok(json!({"indexedFiles":0,"skippedFiles":0,"uniqueHashes":0}));
    };
    let tx = db.unchecked_transaction()?;
    {
        let mut insert = tx.prepare(
            "INSERT INTO asset_hashes (sha256, asset_id, rel_path, file_size, indexed_at)
             VALUES (?, ?, ?, ?, ?) ON CONFLICT(asset_id, rel_path) DO UPDATE SET
             sha256 = excluded.sha256, file_size = excluded.file_size, indexed_at = excluded.indexed_at"
        )?;
        for file in &scan.files {
            insert.execute(params![
                file.sha256,
                file.asset_id.as_ref(),
                file.relative,
                file.size,
                scan.indexed_at
            ])?;
        }
    }
    tx.execute(
        "DELETE FROM asset_hashes WHERE indexed_at != ?",
        params![scan.indexed_at],
    )?;
    let unique: i64 = tx.query_row("SELECT COUNT(DISTINCT sha256) FROM asset_hashes", [], |r| {
        r.get(0)
    })?;
    tx.commit()?;
    Ok(json!({"indexedFiles":scan.files.len(),"skippedFiles":scan.skipped,"uniqueHashes":unique}))
}

pub(super) fn duplicates(db: &Connection) -> Result<Vec<Value>> {
    let mut query = db.prepare(
        "SELECT sha256,asset_id,rel_path,file_size,indexed_at FROM asset_hashes
        WHERE sha256 IN (SELECT sha256 FROM asset_hashes GROUP BY sha256 HAVING COUNT(*)>1)
        ORDER BY sha256,id",
    )?;
    let mut rows = query.query([])?;
    let mut groups: Vec<Value> = Vec::new();
    while let Some(row) = rows.next()? {
        let hash: String = row.get(0)?;
        if groups.last().is_none_or(|g| g["sha256"] != hash) {
            groups.push(json!({"sha256":hash,"matches":[]}));
        }
        let group = groups
            .last_mut()
            .expect("groups is guaranteed non-empty after push");
        let items = group["matches"]
            .as_array_mut()
            .expect("matches field initialized as JSON array");
        items.push(json!({"sha256":hash,"asset_id":row.get::<_,String>(1)?,
            "rel_path":row.get::<_,String>(2)?,"file_size":row.get::<_,i64>(3)?,
            "indexed_at":row.get::<_,String>(4)?}));
        group["count"] = json!(items.len());
    }
    Ok(groups)
}

#[derive(Default)]
struct Sizes {
    files: u64,
    total: u64,
    originals: u64,
    psd: u64,
}

impl Sizes {
    fn measure(&mut self, path: &Path, size: u64) {
        self.files += 1;
        self.total += size;
        if path.iter().any(|s| s == "_originals") {
            self.originals += size;
        }
        if path.extension().is_some_and(|ext| {
            ["psd", "clip", "psb"]
                .iter()
                .any(|x| ext.eq_ignore_ascii_case(x))
        }) {
            self.psd += size;
        }
    }
}

fn analyze(root: &Path, top: usize, extras: &Value, groups: i64, savings: i64) -> Result<Value> {
    let mut totals = Sizes::default();
    let mut rows = Vec::new();
    for asset in store::list_all_assets(root)? {
        let id = asset["id"].as_str().unwrap_or_default();
        ensure!(super::safe_name(id), "Invalid asset_id: {id}");
        let desc = &asset["description"];
        let extra = &extras[id];
        let dir = root.join("data").join(id);
        check_path(root, &dir)?;
        let mut sizes = Sizes::default();
        if dir.is_dir() {
            walk(root, &dir, |path, size| {
                sizes.measure(path, size);
                Ok(())
            })?;
        }
        totals.total += sizes.total;
        totals.originals += sizes.originals;
        totals.psd += sizes.psd;
        rows.push(json!({
            "assetId":id,"assetType":asset["assetType"],
            "name":desc["name"].as_str().filter(|s|!s.is_empty()).unwrap_or("(無題)"),
            "creator":super::text(&desc["creator"]), "category":super::text(&asset["category"]),
            "totalBytes":sizes.total, "extractedBytes":sizes.total-sizes.originals,
            "originalsBytes":sizes.originals, "psdBytes":sizes.psd, "fileCount":sizes.files,
            "polygonCount":super::text(&extra["polygon_count"]),
            "materialCount":super::text(&extra["material_count"]),
            "specNotes":super::text(&extra["spec_notes"]),
        }));
    }
    rows.sort_by_key(|row| std::cmp::Reverse(row["totalBytes"].as_u64()));
    let count = rows.len();
    rows.truncate(top);
    Ok(
        json!({"assetCount":count,"totalBytes":totals.total,"extractedBytes":totals.total-totals.originals,
        "originalsBytes":totals.originals,"psdBytes":totals.psd,"duplicateGroupCount":groups,
        "duplicateSavingsBytes":savings,"topAssets":rows}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scan(db: &Connection, root: &Path) -> Result<Value> {
        persist_hashes(db, collect_hashes(root)?)
    }

    #[test]
    fn scan_upserts_and_rejects_linked_content() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path();
        let db = crate::db::open(&root.join("test.db"))?;
        assert_eq!(scan(&db, root)?["indexedFiles"], 0);
        let dir = root.join("data/avatar/_originals");
        fs::create_dir_all(&dir)?;
        fs::write(dir.join("a.CLIP"), "abc")?;
        fs::write(dir.join("b"), "abc")?;
        assert_eq!(scan(&db, root)?["uniqueHashes"], 1);
        let groups = duplicates(&db)?;
        assert_eq!(
            groups[0]["sha256"],
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(groups[0]["count"], 2);
        fs::write(dir.join("a.CLIP"), "different")?;
        fs::hard_link(dir.join("b"), root.join("external"))?;
        assert!(scan(&db, root).is_err());
        assert_eq!(duplicates(&db)?, groups);
        fs::remove_file(root.join("external"))?;
        assert_eq!(scan(&db, root)?["uniqueHashes"], 2);
        assert!(duplicates(&db)?.is_empty());
        Ok(())
    }
}
