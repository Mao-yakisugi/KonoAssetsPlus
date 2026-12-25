//! Python 版と共有する sidecar.sqlite3。既存の列や利用者が変更したボックスは保持する。
use anyhow::Result;
use rusqlite::{Connection, TransactionBehavior, params};
use std::{collections::HashSet, fs, path::Path, time::Duration};

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS asset_hashes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sha256 TEXT NOT NULL,
    asset_id TEXT NOT NULL,
    rel_path TEXT NOT NULL,
    file_size INTEGER NOT NULL,
    indexed_at TEXT NOT NULL,
    UNIQUE(asset_id, rel_path)
);
CREATE INDEX IF NOT EXISTS idx_asset_hashes_sha256 ON asset_hashes(sha256);

CREATE TABLE IF NOT EXISTS watch_queue (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    file_path TEXT NOT NULL UNIQUE,
    file_name TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    file_size INTEGER NOT NULL,
    status TEXT NOT NULL,
    duplicate_asset_id TEXT,
    duplicate_rel_path TEXT,
    detected_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_watch_queue_status ON watch_queue(status);

CREATE TABLE IF NOT EXISTS asset_licenses (
    asset_id TEXT PRIMARY KEY,
    allow_modify TEXT NOT NULL DEFAULT 'unknown',
    allow_redistribute TEXT NOT NULL DEFAULT 'unknown',
    allow_commercial TEXT NOT NULL DEFAULT 'unknown',
    require_credit TEXT NOT NULL DEFAULT 'unknown',
    license_url TEXT DEFAULT '',
    notes TEXT DEFAULT '',
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS booth_crawl_list (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    booth_item_id INTEGER NOT NULL UNIQUE,
    url TEXT NOT NULL,
    title TEXT DEFAULT '',
    creator TEXT DEFAULT '',
    category_hint TEXT DEFAULT '',
    price TEXT DEFAULT '',
    thumbnail_url TEXT DEFAULT '',
    status TEXT NOT NULL DEFAULT 'queued',
    list_type TEXT NOT NULL DEFAULT 'wishlist',
    source TEXT NOT NULL DEFAULT 'manual',
    booth_tags TEXT DEFAULT '[]',
    error_message TEXT DEFAULT '',
    added_at TEXT NOT NULL,
    fetched_at TEXT DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_booth_crawl_status ON booth_crawl_list(status);

CREATE TABLE IF NOT EXISTS unity_handoff_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    asset_id TEXT NOT NULL,
    asset_name TEXT NOT NULL,
    project_name TEXT NOT NULL,
    project_path TEXT NOT NULL,
    file_name TEXT NOT NULL,
    mode TEXT NOT NULL,
    dest_path TEXT NOT NULL,
    sent_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_unity_handoff_sent ON unity_handoff_logs(sent_at);

CREATE TABLE IF NOT EXISTS asset_extras (
    asset_id TEXT PRIMARY KEY,
    release_date TEXT DEFAULT '',
    purchase_date TEXT DEFAULT '',
    booth_shop_url TEXT DEFAULT '',
    manual_fit INTEGER NOT NULL DEFAULT 0,
    avatar_compat_tags TEXT DEFAULT '[]',
    polygon_count TEXT DEFAULT '',
    material_count TEXT DEFAULT '',
    spec_notes TEXT DEFAULT '',
    meta_json TEXT DEFAULT '',
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS outfits (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    avatar_id TEXT DEFAULT '',
    asset_ids TEXT DEFAULT '[]',
    notes TEXT DEFAULT '',
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS booth_update_checks (
    booth_item_id INTEGER PRIMARY KEY,
    asset_id TEXT DEFAULT '',
    asset_name TEXT DEFAULT '',
    signature TEXT NOT NULL,
    last_title TEXT DEFAULT '',
    last_price TEXT DEFAULT '',
    variations_summary TEXT DEFAULT '',
    has_update INTEGER NOT NULL DEFAULT 0,
    update_reason TEXT DEFAULT '',
    last_checked_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS boxes (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    icon TEXT DEFAULT '',
    sort_order INTEGER NOT NULL DEFAULT 0,
    ai_hidden INTEGER NOT NULL DEFAULT 0,
    is_r18_default INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS asset_boxes (
    box_id TEXT NOT NULL,
    asset_id TEXT NOT NULL,
    added_at TEXT NOT NULL,
    PRIMARY KEY (box_id, asset_id)
);
CREATE INDEX IF NOT EXISTS idx_asset_boxes_asset ON asset_boxes(asset_id);

CREATE TABLE IF NOT EXISTS shared_box_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    box_id TEXT NOT NULL,
    name TEXT NOT NULL,
    creator TEXT DEFAULT '',
    asset_type TEXT DEFAULT '',
    category TEXT DEFAULT '',
    booth_item_id INTEGER,
    booth_url TEXT DEFAULT '',
    tags_json TEXT DEFAULT '[]',
    supported_avatars_json TEXT DEFAULT '[]',
    memo TEXT DEFAULT '',
    added_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_shared_box_items_box ON shared_box_items(box_id);

CREATE TABLE IF NOT EXISTS library_owner (id TEXT PRIMARY KEY, destination TEXT);
";

pub(crate) fn connect(path: &Path) -> Result<Connection> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let db = Connection::open(path)?;
    db.busy_timeout(Duration::from_secs(10))?;
    db.pragma_update(None, "journal_mode", "WAL")?;
    db.pragma_update(None, "synchronous", "NORMAL")?;
    db.pragma_update(None, "temp_store", "MEMORY")?;
    db.pragma_update(None, "cache_size", -8000_i64)?;
    Ok(db)
}

pub fn open(path: &Path) -> Result<Connection> {
    let mut db = connect(path)?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    initialize(&tx)?;
    tx.commit()?;
    Ok(db)
}

// 呼び出し元のトランザクションで所有者確認とスキーマ更新をまとめて行う。
pub(crate) fn initialize(tx: &rusqlite::Transaction<'_>) -> Result<()> {
    tx.execute_batch(SCHEMA)?;
    add_columns(
        tx,
        "booth_crawl_list",
        &[
            ("list_type", "TEXT NOT NULL DEFAULT 'wishlist'"),
            ("source", "TEXT NOT NULL DEFAULT 'manual'"),
            ("booth_tags", "TEXT DEFAULT '[]'"),
            ("is_adult", "INTEGER NOT NULL DEFAULT 0"),
            ("license_json", "TEXT DEFAULT ''"),
        ],
    )?;
    add_columns(
        tx,
        "asset_extras",
        &[
            ("polygon_count", "TEXT DEFAULT ''"),
            ("material_count", "TEXT DEFAULT ''"),
            ("spec_notes", "TEXT DEFAULT ''"),
            ("meta_json", "TEXT DEFAULT ''"),
            ("is_adult", "INTEGER NOT NULL DEFAULT 0"),
            ("sensitive_override", "TEXT DEFAULT ''"),
        ],
    )?;
    let now: String = tx.query_row(
        "SELECT strftime('%Y-%m-%dT%H:%M:%f000+00:00', 'now')",
        [],
        |row| row.get(0),
    )?;
    let mut insert = tx.prepare(
        "INSERT OR IGNORE INTO boxes (id, name, icon, sort_order, ai_hidden, is_r18_default, updated_at)
         VALUES (?1, ?2, '', ?3, ?4, ?4, ?5)"
    )?;
    for i in 1..=10 {
        let (name, order) = if i == 10 {
            ("R-18".to_string(), 9999)
        } else {
            (format!("ボックス {i}"), i)
        };
        insert.execute(params![format!("box-{i}"), name, order, i == 10, now])?;
    }
    tx.execute(
        "UPDATE boxes SET sort_order = 9999 WHERE is_r18_default = 1 AND sort_order < 9999",
        [],
    )?;
    Ok(())
}

fn add_columns(db: &Connection, table: &str, changes: &[(&str, &str)]) -> Result<()> {
    let existing = db
        .prepare("SELECT name FROM pragma_table_info(?1)")?
        .query_map([table], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<HashSet<_>>>()?;
    for &(column, definition) in changes {
        if !existing.contains(column) {
            // テーブル名・列定義は上記の固定リストのみ。
            db.execute(
                &format!("ALTER TABLE {table} ADD COLUMN {column} {definition}"),
                [],
            )?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_schema_is_upgraded_once_without_resetting_data() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let path = tmp.path().join("sidecar.sqlite3");
        {
            let old = Connection::open(&path)?;
            old.execute_batch(
                "
                CREATE TABLE asset_extras(asset_id TEXT PRIMARY KEY, release_date TEXT);
                INSERT INTO asset_extras VALUES ('a', '2025');
                CREATE TABLE booth_crawl_list(id INTEGER PRIMARY KEY, status TEXT);
                INSERT INTO booth_crawl_list VALUES (1, 'queued');",
            )?;
        }
        {
            let db = open(&path)?;
            db.execute("UPDATE boxes SET name='変更済み' WHERE id='box-1'", [])?;
            db.execute("UPDATE boxes SET sort_order=3 WHERE id='box-10'", [])?;
        }
        let db = open(&path)?;
        for query in [
            "SELECT count(*)=12 FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
            "SELECT count(*)=10 FROM boxes",
            "SELECT name='変更済み' FROM boxes WHERE id='box-1'",
            "SELECT sort_order=9999 AND ai_hidden=1 AND is_r18_default=1 FROM boxes WHERE id='box-10'",
            "SELECT release_date='2025' AND meta_json='' AND polygon_count='' AND material_count=''
                AND spec_notes='' AND is_adult=0 AND sensitive_override='' FROM asset_extras WHERE asset_id='a'",
            "SELECT list_type='wishlist' AND source='manual' AND booth_tags='[]' AND is_adult=0
                FROM booth_crawl_list WHERE id=1",
        ] {
            assert!(db.query_row(query, [], |r| r.get::<_,bool>(0))?, "{query}");
        }
        Ok(())
    }
}
