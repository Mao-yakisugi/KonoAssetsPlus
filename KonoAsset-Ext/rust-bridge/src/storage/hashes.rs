use crate::{Context, assets, protection::check_path, store};
use anyhow::{Result, ensure};
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{fs, io, path::Path};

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

pub(super) fn scan(db: &Connection, root: &Path) -> Result<Value> {
    let data = root.join("data");
    check_path(root, &data)?;
    if !data.try_exists()? {
        return Ok(json!({"indexedFiles":0,"skippedFiles":0,"uniqueHashes":0}));
    }
    let mut indexed = 0usize;
    let mut skipped = 0;
    let now = crate::now();
    let tx = db.unchecked_transaction()?;
    {
        let mut insert = tx.prepare(
            "INSERT INTO asset_hashes (sha256, asset_id, rel_path, file_size, indexed_at)
             VALUES (?, ?, ?, ?, ?) ON CONFLICT(asset_id, rel_path) DO UPDATE SET
             sha256 = excluded.sha256, file_size = excluded.file_size, indexed_at = excluded.indexed_at"
        )?;
        for entry in fs::read_dir(&data)? {
            let dir = entry?.path();
            check_path(root, &dir)?;
            if !dir.is_dir() {
                continue;
            }
            let Some(name) = dir.file_name() else {
                continue;
            };
            let id = name.to_string_lossy();
            skipped += walk(root, &dir, |path, size| {
                let mut digest = Sha256::new();
                io::copy(&mut fs::File::open(path)?, &mut digest)?;
                let hash = format!("{:x}", digest.finalize());
                let rel = path.strip_prefix(&dir)?.to_string_lossy();
                insert.execute(params![hash, id, rel, size, now])?;
                indexed += 1;
                Ok(())
            })?;
        }
    }
    let unique: i64 = tx.query_row("SELECT COUNT(DISTINCT sha256) FROM asset_hashes", [], |r| {
        r.get(0)
    })?;
    tx.commit()?;
    Ok(json!({"indexedFiles":indexed,"skippedFiles":skipped,"uniqueHashes":unique}))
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

pub(super) fn analyze(ctx: &Context, top: usize) -> Result<Value> {
    let db = ctx.conn()?;
    let extras = assets::list_extras(db)?;
    let mut totals = Sizes::default();
    let mut rows = Vec::new();
    let root = &ctx.library_root;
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
    // 各グループの先頭は残す。重複ファイル情報全体をメモリに取り込まない。
    let (groups, savings): (i64, i64) = db.query_row(
        "SELECT COUNT(DISTINCT sha256), COALESCE(SUM(file_size),0)
         FROM asset_hashes WHERE id NOT IN (SELECT MIN(id) FROM asset_hashes GROUP BY sha256)",
        [],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    Ok(
        json!({"assetCount":count,"totalBytes":totals.total,"extractedBytes":totals.total-totals.originals,
        "originalsBytes":totals.originals,"psdBytes":totals.psd,"duplicateGroupCount":groups,
        "duplicateSavingsBytes":savings,"topAssets":rows}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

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
