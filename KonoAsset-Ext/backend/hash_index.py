"""SQLiteサイドカーDB: ハッシュ重複検出・監視キュー・ライセンス・BOOTH巡回リスト."""

from __future__ import annotations

import hashlib
import json
import sqlite3
import uuid
from threading import local
from contextlib import contextmanager, closing
from typing import Iterator
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

from .record_builder import normalize_booth_item_url, pick_preferred_booth_url


CHUNK_SIZE = 1024 * 1024  # 1 MiB

# 新規DB初期化時に投入する既定ボックス定義（migrate_library.py からも初期状態判定に参照）
DEFAULT_BOX_ROWS = tuple(
    (f"box-{idx}", f"ボックス {idx}", "", idx, 0, 0) for idx in range(1, 10)
) + (
    ("box-10", "R-18", "", 9999, 1, 1),
)


def compute_sha256(file_path: Path) -> str:
    h = hashlib.sha256()
    with open(file_path, "rb") as f:
        while chunk := f.read(CHUNK_SIZE):
            h.update(chunk)
    return h.hexdigest()


class SidecarDB:
    """KonoAsset本体とは独立したプラグイン専用SQLiteデータベース."""

    def __init__(self, db_path: Path) -> None:
        self._transaction = local()
        self.db_path = db_path
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._init_schema()

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        active = getattr(self._transaction, "conn", None)
        if active is not None:
            yield active
            return
        conn = sqlite3.connect(self.db_path, timeout=10.0)
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute("PRAGMA busy_timeout=10000;")
        conn.row_factory = sqlite3.Row
        with closing(conn), conn:
            yield conn

    @contextmanager
    def registration_transaction(self):
        with self._connect() as conn:
            self._transaction.conn = conn
            try:
                yield
            finally:
                del self._transaction.conn

    def _init_schema(self) -> None:
        with self._connect() as conn:
            conn.executescript(
                """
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
                """
            )
            # 既存DB向けマイグレーション（列がなければ追加）
            existing_cols = {
                r["name"] for r in conn.execute("PRAGMA table_info(booth_crawl_list)").fetchall()
            }
            for col_name, col_def in (
                ("list_type", "TEXT NOT NULL DEFAULT 'wishlist'"),
                ("source", "TEXT NOT NULL DEFAULT 'manual'"),
                ("booth_tags", "TEXT DEFAULT '[]'"),
                ("is_adult", "INTEGER NOT NULL DEFAULT 0"),
                ("license_json", "TEXT DEFAULT ''"),
            ):
                if col_name not in existing_cols:
                    conn.execute(f"ALTER TABLE booth_crawl_list ADD COLUMN {col_name} {col_def}")

            extra_cols = {
                r["name"] for r in conn.execute("PRAGMA table_info(asset_extras)").fetchall()
            }
            for col_name, col_def in (
                ("polygon_count", "TEXT DEFAULT ''"),
                ("material_count", "TEXT DEFAULT ''"),
                ("spec_notes", "TEXT DEFAULT ''"),
                ("meta_json", "TEXT DEFAULT ''"),
                ("is_adult", "INTEGER NOT NULL DEFAULT 0"),
                ("sensitive_override", "TEXT DEFAULT ''"),
            ):
                if col_name not in extra_cols:
                    conn.execute(f"ALTER TABLE asset_extras ADD COLUMN {col_name} {col_def}")

            # デフォルトボックス 1〜9 ＋ 完全別枠の R-18 ボックス（box-10 / AI非公開・300枠外）を初期化
            now_box = datetime.now(timezone.utc).isoformat()
            for box_id, box_name, box_icon, sort_order, ai_hidden, is_r18_default in DEFAULT_BOX_ROWS:
                conn.execute(
                    """
                    INSERT OR IGNORE INTO boxes (id, name, icon, sort_order, ai_hidden, is_r18_default, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (box_id, box_name, box_icon, sort_order, ai_hidden, is_r18_default, now_box),
                )
            # 既存DB向け: R-18ボックスを常に通常ボックス群(1..300)の後方別枠へ固定
            conn.execute(
                "UPDATE boxes SET sort_order = 9999 WHERE is_r18_default = 1 AND sort_order < 9999"
            )

    # --- ハッシュ索引 ---

    def scan_konoasset_data_dir(self, konoasset_data_dir: Path) -> Dict[str, Any]:
        """KonoAssetの data/<asset_uuid>/ 配下の全ファイルをハッシュ索引化する."""
        data_root = konoasset_data_dir / "data"
        indexed = 0
        skipped = 0
        now = datetime.now(timezone.utc).isoformat()

        if not data_root.exists():
            return {"indexedFiles": 0, "skippedFiles": 0, "uniqueHashes": 0}

        with self._connect() as conn:
            for asset_dir in data_root.iterdir():
                if not asset_dir.is_dir():
                    continue
                asset_id = asset_dir.name
                for file_path in asset_dir.rglob("*"):
                    if not file_path.is_file():
                        continue
                    if file_path.name.endswith(":Zone.Identifier"):
                        skipped += 1
                        continue
                    rel_path = str(file_path.relative_to(asset_dir))
                    size = file_path.stat().st_size
                    sha = compute_sha256(file_path)
                    conn.execute(
                        """
                        INSERT INTO asset_hashes (sha256, asset_id, rel_path, file_size, indexed_at)
                        VALUES (?, ?, ?, ?, ?)
                        ON CONFLICT(asset_id, rel_path) DO UPDATE SET
                            sha256 = excluded.sha256,
                            file_size = excluded.file_size,
                            indexed_at = excluded.indexed_at
                        """,
                        (sha, asset_id, rel_path, size, now),
                    )
                    indexed += 1

            unique_count = conn.execute(
                "SELECT COUNT(DISTINCT sha256) FROM asset_hashes"
            ).fetchone()[0]

        return {
            "indexedFiles": indexed,
            "skippedFiles": skipped,
            "uniqueHashes": unique_count,
        }

    def find_duplicates_by_hash(self, sha256: str) -> List[Dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT sha256, asset_id, rel_path, file_size, indexed_at FROM asset_hashes WHERE sha256 = ?",
                (sha256,),
            ).fetchall()
            return [dict(r) for r in rows]

    def find_internal_duplicates(self) -> List[Dict[str, Any]]:
        with self._connect() as conn:
            dup_hashes = conn.execute(
                """
                SELECT sha256, COUNT(*) AS cnt
                FROM asset_hashes
                GROUP BY sha256
                HAVING cnt > 1
                """
            ).fetchall()
            groups: List[Dict[str, Any]] = []
            for row in dup_hashes:
                items = self.find_duplicates_by_hash(row["sha256"])
                groups.append({"sha256": row["sha256"], "count": row["cnt"], "matches": items})
            return groups

    # --- 監視キュー ---

    def enqueue_watch_file(
        self,
        file_path: Path,
        sha256: str,
        file_size: int,
        duplicate_match: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        now = datetime.now(timezone.utc).isoformat()
        status = "duplicate" if duplicate_match else "pending"
        dup_asset_id = duplicate_match["asset_id"] if duplicate_match else None
        dup_rel_path = duplicate_match["rel_path"] if duplicate_match else None

        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO watch_queue (
                    file_path, file_name, sha256, file_size, status,
                    duplicate_asset_id, duplicate_rel_path, detected_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(file_path) DO UPDATE SET
                    sha256 = excluded.sha256,
                    file_size = excluded.file_size,
                    status = CASE
                        WHEN watch_queue.sha256 = excluded.sha256 AND watch_queue.status IN ('dismissed', 'imported') THEN watch_queue.status
                        ELSE excluded.status
                    END,
                    duplicate_asset_id = excluded.duplicate_asset_id,
                    duplicate_rel_path = excluded.duplicate_rel_path
                WHERE watch_queue.sha256 IS NOT excluded.sha256
                   OR watch_queue.file_size IS NOT excluded.file_size
                   OR watch_queue.duplicate_asset_id IS NOT excluded.duplicate_asset_id
                   OR watch_queue.duplicate_rel_path IS NOT excluded.duplicate_rel_path
                """,
                (
                    str(file_path),
                    file_path.name,
                    sha256,
                    file_size,
                    status,
                    dup_asset_id,
                    dup_rel_path,
                    now,
                ),
            )
            row = conn.execute(
                "SELECT * FROM watch_queue WHERE file_path = ?",
                (str(file_path),),
            ).fetchone()
            return dict(row)

    def list_watch_queue(self, status: Optional[str] = None) -> List[Dict[str, Any]]:
        with self._connect() as conn:
            if status:
                rows = conn.execute(
                    "SELECT * FROM watch_queue WHERE status = ? ORDER BY detected_at DESC",
                    (status,),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT * FROM watch_queue ORDER BY detected_at DESC"
                ).fetchall()
            return [dict(r) for r in rows]

    def update_queue_status(self, item_id: int, status: str) -> bool:
        if status not in ("pending", "duplicate", "dismissed", "imported"):
            raise ValueError(f"Invalid status: {status}")
        with self._connect() as conn:
            cur = conn.execute(
                "UPDATE watch_queue SET status = ? WHERE id = ?",
                (status, item_id),
            )
            return cur.rowcount > 0

    # --- ライセンスサイドカー ---

    def upsert_license(self, asset_id: str, data: Dict[str, Any]) -> Dict[str, Any]:
        now = datetime.now(timezone.utc).isoformat()
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO asset_licenses (
                    asset_id, allow_modify, allow_redistribute, allow_commercial,
                    require_credit, license_url, notes, updated_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(asset_id) DO UPDATE SET
                    allow_modify = excluded.allow_modify,
                    allow_redistribute = excluded.allow_redistribute,
                    allow_commercial = excluded.allow_commercial,
                    require_credit = excluded.require_credit,
                    license_url = excluded.license_url,
                    notes = excluded.notes,
                    updated_at = excluded.updated_at
                """,
                (
                    asset_id,
                    data.get("allow_modify", "unknown"),
                    data.get("allow_redistribute", "unknown"),
                    data.get("allow_commercial", "unknown"),
                    data.get("require_credit", "unknown"),
                    data.get("license_url", ""),
                    data.get("notes", ""),
                    now,
                ),
            )
            row = conn.execute(
                "SELECT * FROM asset_licenses WHERE asset_id = ?",
                (asset_id,),
            ).fetchone()
            return dict(row)

    def get_license(self, asset_id: str) -> Optional[Dict[str, Any]]:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM asset_licenses WHERE asset_id = ?",
                (asset_id,),
            ).fetchone()
            return dict(row) if row else None

    def list_licenses(self) -> Dict[str, Dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute("SELECT * FROM asset_licenses").fetchall()
            return {r["asset_id"]: dict(r) for r in rows}

    # --- BOOTH 巡回リスト ---

    def add_booth_crawl_item(
        self,
        booth_item_id: int,
        url: str,
        list_type: str = "wishlist",
        source: str = "manual",
    ) -> Dict[str, Any]:
        now = datetime.now(timezone.utc).isoformat()
        clean_url = normalize_booth_item_url(url, booth_item_id)
        with self._connect() as conn:
            existing = conn.execute(
                "SELECT url FROM booth_crawl_list WHERE booth_item_id = ?",
                (booth_item_id,),
            ).fetchone()
            best_url = pick_preferred_booth_url(existing["url"] if existing else "", clean_url, booth_item_id)
            conn.execute(
                """
                INSERT INTO booth_crawl_list (booth_item_id, url, status, list_type, source, added_at)
                VALUES (?, ?, 'queued', ?, ?, ?)
                ON CONFLICT(booth_item_id) DO UPDATE SET
                    url = excluded.url,
                    list_type = CASE
                        WHEN excluded.list_type = 'purchased' THEN 'purchased'
                        ELSE booth_crawl_list.list_type
                    END
                """,
                (booth_item_id, best_url, list_type, source, now),
            )
            row = conn.execute(
                "SELECT * FROM booth_crawl_list WHERE booth_item_id = ?",
                (booth_item_id,),
            ).fetchone()
            return dict(row)

    def upsert_booth_auto_capture(
        self,
        *,
        booth_item_id: int,
        url: str,
        title: str = "",
        creator: str = "",
        category_hint: str = "",
        price: str = "",
        thumbnail_url: str = "",
        booth_tags_json: str = "[]",
        list_type: str = "wishlist",
        source: str = "auto_page",
        is_adult: bool = False,
        license_json: str = "",
    ) -> Dict[str, Any]:
        now = datetime.now(timezone.utc).isoformat()
        initial_status = "fetched" if title else "queued"
        clean_url = normalize_booth_item_url(url, booth_item_id)
        with self._connect() as conn:
            existing = conn.execute(
                "SELECT url FROM booth_crawl_list WHERE booth_item_id = ?",
                (booth_item_id,),
            ).fetchone()
            best_url = pick_preferred_booth_url(existing["url"] if existing else "", clean_url, booth_item_id)
            conn.execute(
                """
                INSERT INTO booth_crawl_list (
                    booth_item_id, url, title, creator, category_hint, price,
                    thumbnail_url, status, list_type, source, booth_tags, is_adult, license_json, added_at, fetched_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(booth_item_id) DO UPDATE SET
                    url = excluded.url,
                    title = CASE WHEN excluded.title != '' THEN excluded.title ELSE booth_crawl_list.title END,
                    creator = CASE WHEN excluded.creator != '' THEN excluded.creator ELSE booth_crawl_list.creator END,
                    category_hint = CASE WHEN excluded.category_hint != '' THEN excluded.category_hint ELSE booth_crawl_list.category_hint END,
                    price = CASE WHEN excluded.price != '' THEN excluded.price ELSE booth_crawl_list.price END,
                    thumbnail_url = CASE WHEN excluded.thumbnail_url != '' THEN excluded.thumbnail_url ELSE booth_crawl_list.thumbnail_url END,
                    booth_tags = CASE WHEN excluded.booth_tags != '[]' THEN excluded.booth_tags ELSE booth_crawl_list.booth_tags END,
                    is_adult = CASE WHEN excluded.is_adult = 1 THEN 1 ELSE booth_crawl_list.is_adult END,
                    license_json = CASE WHEN excluded.license_json != '' THEN excluded.license_json ELSE booth_crawl_list.license_json END,
                    list_type = CASE
                        WHEN excluded.list_type = 'purchased' THEN 'purchased'
                        ELSE booth_crawl_list.list_type
                    END,
                    source = excluded.source,
                    status = CASE
                        WHEN booth_crawl_list.status IN ('registered', 'pending') THEN booth_crawl_list.status
                        WHEN excluded.title != '' THEN 'fetched'
                        ELSE booth_crawl_list.status
                    END,
                    fetched_at = excluded.fetched_at
                """,
                (
                    booth_item_id,
                    best_url,
                    title,
                    creator,
                    category_hint,
                    price,
                    thumbnail_url,
                    initial_status,
                    list_type,
                    source,
                    booth_tags_json,
                    1 if is_adult else 0,
                    license_json,
                    now,
                    now if title else "",
                ),
            )
            row = conn.execute(
                "SELECT * FROM booth_crawl_list WHERE booth_item_id = ?",
                (booth_item_id,),
            ).fetchone()
            return dict(row)

    def update_booth_crawl_meta(
        self,
        booth_item_id: int,
        *,
        title: str = "",
        creator: str = "",
        category_hint: str = "",
        price: str = "",
        thumbnail_url: str = "",
        status: str = "fetched",
        error_message: str = "",
        url: Optional[str] = None,
        is_adult: Optional[bool] = None,
    ) -> Optional[Dict[str, Any]]:
        now = datetime.now(timezone.utc).isoformat()
        with self._connect() as conn:
            existing = conn.execute(
                "SELECT url, is_adult FROM booth_crawl_list WHERE booth_item_id = ?",
                (booth_item_id,),
            ).fetchone()
            if not existing:
                return None
            best_url = pick_preferred_booth_url(existing["url"], url or "", booth_item_id) if url else existing["url"]
            adult_val = (1 if is_adult else 0) if is_adult is not None else int(existing["is_adult"] or 0)
            conn.execute(
                """
                UPDATE booth_crawl_list
                SET url = ?, title = ?, creator = ?, category_hint = ?, price = ?,
                    thumbnail_url = ?, status = ?, error_message = ?, is_adult = ?, fetched_at = ?
                WHERE booth_item_id = ?
                """,
                (
                    best_url,
                    title,
                    creator,
                    category_hint,
                    price,
                    thumbnail_url,
                    status,
                    error_message,
                    adult_val,
                    now,
                    booth_item_id,
                ),
            )
            row = conn.execute(
                "SELECT * FROM booth_crawl_list WHERE booth_item_id = ?",
                (booth_item_id,),
            ).fetchone()
            return dict(row) if row else None

    def update_booth_crawl_status(self, booth_item_id: int, status: str) -> bool:
        if status not in ("queued", "fetched", "registered", "error", "skipped", "pending"):
            raise ValueError(f"Invalid booth crawl status: {status}")
        with self._connect() as conn:
            cur = conn.execute(
                "UPDATE booth_crawl_list SET status = ? WHERE booth_item_id = ?",
                (status, booth_item_id),
            )
            return cur.rowcount > 0

    def delete_booth_crawl_item(self, booth_item_id: int) -> bool:
        with self._connect() as conn:
            cur = conn.execute(
                "DELETE FROM booth_crawl_list WHERE booth_item_id = ?",
                (booth_item_id,),
            )
            return cur.rowcount > 0

    def list_booth_crawl_items(self) -> List[Dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM booth_crawl_list ORDER BY added_at DESC"
            ).fetchall()
            return [dict(r) for r in rows]

    # --- Unity 受け渡し履歴 ---

    def log_unity_handoff(
        self,
        *,
        asset_id: str,
        asset_name: str,
        project_name: str,
        project_path: str,
        file_name: str,
        mode: str,
        dest_path: str,
    ) -> Dict[str, Any]:
        now = datetime.now(timezone.utc).isoformat()
        with self._connect() as conn:
            cur = conn.execute(
                """
                INSERT INTO unity_handoff_logs (
                    asset_id, asset_name, project_name, project_path,
                    file_name, mode, dest_path, sent_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (asset_id, asset_name, project_name, project_path, file_name, mode, dest_path, now),
            )
            row = conn.execute(
                "SELECT * FROM unity_handoff_logs WHERE id = ?",
                (cur.lastrowid,),
            ).fetchone()
            return dict(row)

    def list_unity_handoff_logs(self, limit: int = 100) -> List[Dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM unity_handoff_logs ORDER BY sent_at DESC LIMIT ?",
                (limit,),
            ).fetchall()
            return [dict(r) for r in rows]

    # --- アセット拡張メタ情報（発売日・購入日・ショップ付きBOOTH URL・手動フィット・互換参照タグ） ---

    @staticmethod
    def _deserialize_extra(row: sqlite3.Row) -> Dict[str, Any]:
        d = dict(row)
        d["manual_fit"] = bool(d.get("manual_fit"))
        d["is_adult"] = bool(d.get("is_adult"))
        d["sensitive_override"] = str(d.get("sensitive_override") or "")
        try:
            tags = json.loads(d.get("avatar_compat_tags") or "[]")
            d["avatar_compat_tags"] = [str(t).strip() for t in tags if str(t).strip()] if isinstance(tags, list) else []
        except json.JSONDecodeError:
            d["avatar_compat_tags"] = []
        raw_meta_json = d.pop("meta_json", "") or ""
        if raw_meta_json:
            try:
                parsed_meta = json.loads(raw_meta_json)
                d["meta"] = parsed_meta if isinstance(parsed_meta, dict) else None
            except json.JSONDecodeError:
                d["meta"] = None
        else:
            d["meta"] = None
        return d

    def get_asset_extra(self, asset_id: str) -> Optional[Dict[str, Any]]:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM asset_extras WHERE asset_id = ?",
                (asset_id,),
            ).fetchone()
            return self._deserialize_extra(row) if row else None

    def list_asset_extras(self) -> Dict[str, Dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute("SELECT * FROM asset_extras").fetchall()
            return {r["asset_id"]: self._deserialize_extra(r) for r in rows}

    def upsert_asset_extra(self, asset_id: str, patch: Dict[str, Any]) -> Dict[str, Any]:
        """既存値とマージして拡張メタ情報を保存する（部分更新OK）."""
        current = self.get_asset_extra(asset_id) or {
            "release_date": "",
            "purchase_date": "",
            "booth_shop_url": "",
            "manual_fit": False,
            "avatar_compat_tags": [],
            "polygon_count": "",
            "material_count": "",
            "spec_notes": "",
            "meta": None,
            "is_adult": False,
            "sensitive_override": "",
        }
        release_date = str(
            patch["release_date"] if "release_date" in patch else current.get("release_date", "")
        ).strip()
        purchase_date = str(
            patch["purchase_date"] if "purchase_date" in patch else current.get("purchase_date", "")
        ).strip()
        booth_shop_url = str(
            patch["booth_shop_url"] if "booth_shop_url" in patch else current.get("booth_shop_url", "")
        ).strip()
        manual_fit = (
            bool(patch["manual_fit"]) if "manual_fit" in patch else bool(current.get("manual_fit", False))
        )
        is_adult = (
            bool(patch["is_adult"]) if "is_adult" in patch else bool(current.get("is_adult", False))
        )
        raw_override = (
            str(patch["sensitive_override"]).strip().lower()
            if "sensitive_override" in patch
            else str(current.get("sensitive_override", "")).strip().lower()
        )
        sensitive_override = raw_override if raw_override in ("", "force_hide", "force_allow") else ""
        polygon_count = str(
            patch["polygon_count"] if "polygon_count" in patch else current.get("polygon_count", "")
        ).strip()
        material_count = str(
            patch["material_count"] if "material_count" in patch else current.get("material_count", "")
        ).strip()
        spec_notes = str(
            patch["spec_notes"] if "spec_notes" in patch else current.get("spec_notes", "")
        ).strip()
        if "avatar_compat_tags" in patch:
            raw_tags = patch["avatar_compat_tags"]
            if isinstance(raw_tags, str):
                compat_tags = [t.strip() for t in raw_tags.split(",") if t.strip()]
            elif isinstance(raw_tags, list):
                compat_tags = [str(t).strip() for t in raw_tags if str(t).strip()]
            else:
                compat_tags = []
        else:
            compat_tags = list(current.get("avatar_compat_tags") or [])

        if "meta" in patch:
            from .kap_plus_helpers import normalize_item_meta
            meta_obj = normalize_item_meta(patch["meta"]) if patch["meta"] is not None else None
        else:
            meta_obj = current.get("meta")
        meta_json = json.dumps(meta_obj, ensure_ascii=False) if isinstance(meta_obj, dict) else ""

        now = datetime.now(timezone.utc).isoformat()
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO asset_extras (
                    asset_id, release_date, purchase_date, booth_shop_url,
                    manual_fit, avatar_compat_tags, polygon_count, material_count,
                    spec_notes, meta_json, is_adult, sensitive_override, updated_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(asset_id) DO UPDATE SET
                    release_date = excluded.release_date,
                    purchase_date = excluded.purchase_date,
                    booth_shop_url = excluded.booth_shop_url,
                    manual_fit = excluded.manual_fit,
                    avatar_compat_tags = excluded.avatar_compat_tags,
                    polygon_count = excluded.polygon_count,
                    material_count = excluded.material_count,
                    spec_notes = excluded.spec_notes,
                    meta_json = excluded.meta_json,
                    is_adult = excluded.is_adult,
                    sensitive_override = excluded.sensitive_override,
                    updated_at = excluded.updated_at
                """,
                (
                    asset_id,
                    release_date,
                    purchase_date,
                    booth_shop_url,
                    1 if manual_fit else 0,
                    json.dumps(compat_tags, ensure_ascii=False),
                    polygon_count,
                    material_count,
                    spec_notes,
                    meta_json,
                    1 if is_adult else 0,
                    sensitive_override,
                    now,
                ),
            )
            row = conn.execute(
                "SELECT * FROM asset_extras WHERE asset_id = ?",
                (asset_id,),
            ).fetchone()
            return self._deserialize_extra(row)

    # --- コーデ（改変セット）管理 ---

    @staticmethod
    def _deserialize_outfit(row: sqlite3.Row) -> Dict[str, Any]:
        d = dict(row)
        try:
            aids = json.loads(d.get("asset_ids") or "[]")
            d["asset_ids"] = [str(a).strip() for a in aids if str(a).strip()] if isinstance(aids, list) else []
        except json.JSONDecodeError:
            d["asset_ids"] = []
        return d

    def upsert_outfit(
        self,
        *,
        outfit_id: str,
        name: str,
        avatar_id: str = "",
        asset_ids: Optional[List[str]] = None,
        notes: str = "",
    ) -> Dict[str, Any]:
        now = datetime.now(timezone.utc).isoformat()
        clean_ids = [str(a).strip() for a in (asset_ids or []) if str(a).strip()]
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO outfits (id, name, avatar_id, asset_ids, notes, updated_at)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    name = excluded.name,
                    avatar_id = excluded.avatar_id,
                    asset_ids = excluded.asset_ids,
                    notes = excluded.notes,
                    updated_at = excluded.updated_at
                """,
                (outfit_id, name.strip(), avatar_id.strip(), json.dumps(clean_ids, ensure_ascii=False), notes.strip(), now),
            )
            row = conn.execute("SELECT * FROM outfits WHERE id = ?", (outfit_id,)).fetchone()
            return self._deserialize_outfit(row)

    def get_outfit(self, outfit_id: str) -> Optional[Dict[str, Any]]:
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM outfits WHERE id = ?", (outfit_id,)).fetchone()
            return self._deserialize_outfit(row) if row else None

    def list_outfits(self) -> List[Dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute("SELECT * FROM outfits ORDER BY updated_at DESC").fetchall()
            return [self._deserialize_outfit(r) for r in rows]

    def delete_outfit(self, outfit_id: str) -> bool:
        with self._connect() as conn:
            cur = conn.execute("DELETE FROM outfits WHERE id = ?", (outfit_id,))
            return cur.rowcount > 0

    # --- BOOTH アップデートチェッカー ---

    def get_update_check(self, booth_item_id: int) -> Optional[Dict[str, Any]]:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM booth_update_checks WHERE booth_item_id = ?",
                (booth_item_id,),
            ).fetchone()
            if not row:
                return None
            d = dict(row)
            d["has_update"] = bool(d.get("has_update"))
            return d

    def list_update_checks(self) -> List[Dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM booth_update_checks ORDER BY has_update DESC, last_checked_at DESC"
            ).fetchall()
            out = []
            for r in rows:
                d = dict(r)
                d["has_update"] = bool(d.get("has_update"))
                out.append(d)
            return out

    def upsert_update_check(
        self,
        *,
        booth_item_id: int,
        asset_id: str,
        asset_name: str,
        signature: str,
        last_title: str,
        last_price: str,
        variations_summary: str,
        has_update: bool,
        update_reason: str,
    ) -> Dict[str, Any]:
        now = datetime.now(timezone.utc).isoformat()
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO booth_update_checks (
                    booth_item_id, asset_id, asset_name, signature, last_title,
                    last_price, variations_summary, has_update, update_reason, last_checked_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(booth_item_id) DO UPDATE SET
                    asset_id = excluded.asset_id,
                    asset_name = excluded.asset_name,
                    signature = excluded.signature,
                    last_title = excluded.last_title,
                    last_price = excluded.last_price,
                    variations_summary = excluded.variations_summary,
                    has_update = excluded.has_update,
                    update_reason = excluded.update_reason,
                    last_checked_at = excluded.last_checked_at
                """,
                (
                    booth_item_id,
                    asset_id,
                    asset_name,
                    signature,
                    last_title,
                    last_price,
                    variations_summary,
                    1 if has_update else 0,
                    update_reason,
                    now,
                ),
            )
            return self.get_update_check(booth_item_id)  # type: ignore[return-value]

    def dismiss_update_flag(self, booth_item_id: int) -> bool:
        with self._connect() as conn:
            cur = conn.execute(
                "UPDATE booth_update_checks SET has_update = 0, update_reason = '確認済み' WHERE booth_item_id = ?",
                (booth_item_id,),
            )
            return cur.rowcount > 0

    # --- ボックス管理（通常最大300個＋完全別枠R-18ボックス / 複数所属・移動・一括解除・共有） ---

    MAX_NORMAL_BOXES = 300
    R18_BOX_ID = "box-10"

    @staticmethod
    def _deserialize_box(
        row: sqlite3.Row,
        asset_count: int = 0,
        shared_item_count: int = 0,
    ) -> Dict[str, Any]:
        return {
            "id": str(row["id"]),
            "name": str(row["name"]),
            "icon": str(row["icon"] or ""),
            "sortOrder": int(row["sort_order"] or 0),
            "aiHidden": bool(row["ai_hidden"]),
            "isR18Default": bool(row["is_r18_default"]),
            "assetCount": int(asset_count),
            "sharedItemCount": int(shared_item_count),
            "updatedAt": str(row["updated_at"] or ""),
        }

    def count_normal_boxes(self) -> int:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT COUNT(*) AS cnt FROM boxes WHERE is_r18_default = 0"
            ).fetchone()
            return int(row["cnt"] if row else 0)

    def list_boxes(self) -> List[Dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM boxes ORDER BY is_r18_default ASC, sort_order ASC, id ASC"
            ).fetchall()
            counts = {
                str(r["box_id"]): int(r["cnt"])
                for r in conn.execute(
                    "SELECT box_id, COUNT(*) AS cnt FROM asset_boxes GROUP BY box_id"
                ).fetchall()
            }
            shared_counts = {
                str(r["box_id"]): int(r["cnt"])
                for r in conn.execute(
                    "SELECT box_id, COUNT(*) AS cnt FROM shared_box_items GROUP BY box_id"
                ).fetchall()
            }
            return [
                self._deserialize_box(
                    r,
                    counts.get(str(r["id"]), 0),
                    shared_counts.get(str(r["id"]), 0),
                )
                for r in rows
            ]

    def get_box(self, box_id: str) -> Optional[Dict[str, Any]]:
        bid = str(box_id or "").strip()
        if not bid:
            return None
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM boxes WHERE id = ?", (bid,)).fetchone()
            if not row:
                return None
            cnt = conn.execute(
                "SELECT COUNT(*) AS cnt FROM asset_boxes WHERE box_id = ?", (bid,)
            ).fetchone()["cnt"]
            scnt = conn.execute(
                "SELECT COUNT(*) AS cnt FROM shared_box_items WHERE box_id = ?", (bid,)
            ).fetchone()["cnt"]
            return self._deserialize_box(row, int(cnt), int(scnt))

    def create_box(
        self,
        *,
        name: str = "",
        icon: str = "",
        ai_hidden: bool = False,
    ) -> Dict[str, Any]:
        """通常ボックスを新規作成する（上限300個・R-18別枠はカウント外）."""
        with self._connect() as conn:
            normal_count = int(
                conn.execute(
                    "SELECT COUNT(*) AS cnt FROM boxes WHERE is_r18_default = 0"
                ).fetchone()["cnt"]
            )
            if normal_count >= self.MAX_NORMAL_BOXES:
                raise ValueError(
                    f"通常ボックスは最大{self.MAX_NORMAL_BOXES}個まで作成できます（R-18ボックスは別枠）"
                )
            existing_ids = {
                str(r["id"]) for r in conn.execute("SELECT id FROM boxes").fetchall()
            }
            max_order_row = conn.execute(
                "SELECT COALESCE(MAX(sort_order), 0) AS mx FROM boxes WHERE is_r18_default = 0"
            ).fetchone()
            next_order = int(max_order_row["mx"] or 0) + 1

            # 空き番号を採番（box-10はR-18予約IDのためスキップ）
            candidate_num = 1
            new_id = ""
            while candidate_num <= self.MAX_NORMAL_BOXES + 50:
                cid = f"box-{candidate_num}"
                if cid != self.R18_BOX_ID and cid not in existing_ids:
                    new_id = cid
                    break
                candidate_num += 1
            if not new_id:
                new_id = f"box-{uuid.uuid4().hex[:8]}"

            clean_name = str(name or "").strip()[:40] or f"ボックス {normal_count + 1}"
            clean_icon = str(icon or "").strip()[:8]
            now = datetime.now(timezone.utc).isoformat()
            conn.execute(
                """
                INSERT INTO boxes (id, name, icon, sort_order, ai_hidden, is_r18_default, updated_at)
                VALUES (?, ?, ?, ?, ?, 0, ?)
                """,
                (new_id, clean_name, clean_icon, next_order, 1 if ai_hidden else 0, now),
            )
            created = conn.execute("SELECT * FROM boxes WHERE id = ?", (new_id,)).fetchone()
            return self._deserialize_box(created, 0, 0)

    def delete_box(self, box_id: str) -> Dict[str, Any]:
        """通常ボックスを削除する（R-18別枠は削除不可・アセット本体は削除しない）."""
        bid = str(box_id or "").strip()
        if not bid:
            raise KeyError("Box not found")
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM boxes WHERE id = ?", (bid,)).fetchone()
            if not row:
                raise KeyError(f"Box not found: {bid}")
            if bool(row["is_r18_default"]) or bid == self.R18_BOX_ID:
                raise ValueError("R-18ボックスは完全別枠のため削除できません")
            cur_links = conn.execute("DELETE FROM asset_boxes WHERE box_id = ?", (bid,))
            cur_shared = conn.execute("DELETE FROM shared_box_items WHERE box_id = ?", (bid,))
            conn.execute("DELETE FROM boxes WHERE id = ?", (bid,))
            return {
                "boxId": bid,
                "removedLinks": int(cur_links.rowcount),
                "removedSharedItems": int(cur_shared.rowcount),
            }

    def get_box_asset_added_map(self) -> Dict[str, Dict[str, str]]:
        """ボックスごとのアセット追加日時マップ { box_id: { asset_id: added_at } } を返す."""
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT box_id, asset_id, added_at FROM asset_boxes"
            ).fetchall()
            out: Dict[str, Dict[str, str]] = {}
            for r in rows:
                out.setdefault(str(r["box_id"]), {})[str(r["asset_id"])] = str(
                    r["added_at"] or ""
                )
            return out

    @staticmethod
    def _deserialize_shared_box_item(row: sqlite3.Row) -> Dict[str, Any]:
        def _loads_list(raw: Any) -> List[str]:
            try:
                val = json.loads(str(raw or "[]"))
                return [str(x) for x in val] if isinstance(val, list) else []
            except Exception:
                return []

        return {
            "id": int(row["id"]),
            "boxId": str(row["box_id"]),
            "name": str(row["name"] or ""),
            "creator": str(row["creator"] or ""),
            "assetType": str(row["asset_type"] or ""),
            "category": str(row["category"] or ""),
            "boothItemId": int(row["booth_item_id"]) if row["booth_item_id"] is not None else None,
            "boothUrl": str(row["booth_url"] or ""),
            "tags": _loads_list(row["tags_json"]),
            "supportedAvatars": _loads_list(row["supported_avatars_json"]),
            "memo": str(row["memo"] or ""),
            "addedAt": str(row["added_at"] or ""),
        }

    def list_all_shared_box_items(self) -> Dict[str, List[Dict[str, Any]]]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM shared_box_items ORDER BY id ASC"
            ).fetchall()
            out: Dict[str, List[Dict[str, Any]]] = {}
            for r in rows:
                item = self._deserialize_shared_box_item(r)
                out.setdefault(item["boxId"], []).append(item)
            return out

    def get_shared_box_items(self, box_id: str) -> List[Dict[str, Any]]:
        bid = str(box_id or "").strip()
        if not bid:
            return []
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM shared_box_items WHERE box_id = ? ORDER BY id ASC",
                (bid,),
            ).fetchall()
            return [self._deserialize_shared_box_item(r) for r in rows]

    def add_shared_box_items(self, box_id: str, items: Sequence[Dict[str, Any]]) -> int:
        bid = str(box_id or "").strip()
        now = datetime.now(timezone.utc).isoformat()
        inserted = 0
        with self._connect() as conn:
            if not conn.execute("SELECT 1 FROM boxes WHERE id = ?", (bid,)).fetchone():
                raise KeyError(f"Box not found: {bid}")
            for it in items:
                name = str(it.get("name") or "").strip()[:200]
                if not name:
                    continue
                creator = str(it.get("creator") or "").strip()[:120]
                asset_type = str(it.get("assetType") or "").strip()[:40]
                category = str(it.get("category") or "").strip()[:80]
                raw_booth_id = it.get("boothItemId")
                booth_item_id = None
                if raw_booth_id is not None and str(raw_booth_id).strip().isdigit():
                    booth_item_id = int(str(raw_booth_id).strip())
                booth_url = str(it.get("boothUrl") or "").strip()[:300]
                if not booth_url and booth_item_id:
                    booth_url = f"https://booth.pm/ja/items/{booth_item_id}"
                tags = [str(t).strip()[:50] for t in (it.get("tags") or []) if str(t).strip()][:30]
                avs = [
                    str(a).strip()[:80]
                    for a in (it.get("supportedAvatars") or [])
                    if str(a).strip()
                ][:30]
                memo = str(it.get("memo") or "").strip()[:500]
                conn.execute(
                    """
                    INSERT INTO shared_box_items
                        (box_id, name, creator, asset_type, category, booth_item_id, booth_url,
                         tags_json, supported_avatars_json, memo, added_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        bid,
                        name,
                        creator,
                        asset_type,
                        category,
                        booth_item_id,
                        booth_url,
                        json.dumps(tags, ensure_ascii=False),
                        json.dumps(avs, ensure_ascii=False),
                        memo,
                        now,
                    ),
                )
                inserted += 1
        return inserted

    def remove_shared_box_item(self, box_id: str, item_id: int) -> bool:
        with self._connect() as conn:
            cur = conn.execute(
                "DELETE FROM shared_box_items WHERE box_id = ? AND id = ?",
                (str(box_id or "").strip(), int(item_id)),
            )
            return cur.rowcount > 0

    def update_box(
        self,
        box_id: str,
        *,
        name: Optional[str] = None,
        icon: Optional[str] = None,
        ai_hidden: Optional[bool] = None,
    ) -> Optional[Dict[str, Any]]:
        bid = str(box_id or "").strip()
        if not bid:
            return None
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM boxes WHERE id = ?", (bid,)).fetchone()
            if not row:
                return None
            new_name = str(name).strip()[:40] if name is not None and str(name).strip() else str(row["name"])
            new_icon = str(icon).strip()[:8] if icon is not None else str(row["icon"] or "")
            new_ai_hidden = (1 if ai_hidden else 0) if ai_hidden is not None else int(row["ai_hidden"] or 0)
            now = datetime.now(timezone.utc).isoformat()
            conn.execute(
                "UPDATE boxes SET name = ?, icon = ?, ai_hidden = ?, updated_at = ? WHERE id = ?",
                (new_name, new_icon, new_ai_hidden, now, bid),
            )
            updated = conn.execute("SELECT * FROM boxes WHERE id = ?", (bid,)).fetchone()
            cnt = conn.execute(
                "SELECT COUNT(*) AS cnt FROM asset_boxes WHERE box_id = ?", (bid,)
            ).fetchone()["cnt"]
            return self._deserialize_box(updated, int(cnt))

    def get_asset_box_map(self) -> Dict[str, List[str]]:
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT ab.asset_id, ab.box_id
                FROM asset_boxes ab
                JOIN boxes b ON b.id = ab.box_id
                ORDER BY b.sort_order ASC, ab.box_id ASC
                """
            ).fetchall()
            out: Dict[str, List[str]] = {}
            for r in rows:
                aid = str(r["asset_id"])
                out.setdefault(aid, []).append(str(r["box_id"]))
            return out

    def get_box_asset_ids(self, box_id: str) -> List[str]:
        bid = str(box_id or "").strip()
        if not bid:
            return []
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT asset_id FROM asset_boxes WHERE box_id = ? ORDER BY added_at DESC",
                (bid,),
            ).fetchall()
            return [str(r["asset_id"]) for r in rows]

    def add_assets_to_box(self, box_id: str, asset_ids: Sequence[str]) -> Dict[str, Any]:
        bid = str(box_id or "").strip()
        clean_ids = [str(a).strip() for a in asset_ids if str(a).strip()]
        now = datetime.now(timezone.utc).isoformat()
        with self._connect() as conn:
            exists = conn.execute("SELECT 1 FROM boxes WHERE id = ?", (bid,)).fetchone()
            if not exists:
                raise KeyError(f"Box not found: {bid}")
            added = 0
            for aid in clean_ids:
                cur = conn.execute(
                    "INSERT OR IGNORE INTO asset_boxes (box_id, asset_id, added_at) VALUES (?, ?, ?)",
                    (bid, aid, now),
                )
                added += cur.rowcount
        return {"boxId": bid, "addedCount": added, "requestedCount": len(clean_ids)}

    def remove_assets_from_box(self, box_id: str, asset_ids: Sequence[str]) -> Dict[str, Any]:
        bid = str(box_id or "").strip()
        clean_ids = [str(a).strip() for a in asset_ids if str(a).strip()]
        removed = 0
        with self._connect() as conn:
            exists = conn.execute("SELECT 1 FROM boxes WHERE id = ?", (bid,)).fetchone()
            if not exists:
                raise KeyError(f"Box not found: {bid}")
            for aid in clean_ids:
                cur = conn.execute(
                    "DELETE FROM asset_boxes WHERE box_id = ? AND asset_id = ?",
                    (bid, aid),
                )
                removed += cur.rowcount
        return {"boxId": bid, "removedCount": removed, "requestedCount": len(clean_ids)}

    def move_assets_between_boxes(
        self,
        *,
        to_box_id: str,
        asset_ids: Sequence[str],
        from_box_id: str = "",
    ) -> Dict[str, Any]:
        """選択アセットを指定ボックスへ移動する（from_box_id指定時は元ボックスから外して移動、空/all時は他全ボックスから外して移動）."""
        dst = str(to_box_id or "").strip()
        src = str(from_box_id or "").strip()
        clean_ids = [str(a).strip() for a in asset_ids if str(a).strip()]
        now = datetime.now(timezone.utc).isoformat()
        with self._connect() as conn:
            if not conn.execute("SELECT 1 FROM boxes WHERE id = ?", (dst,)).fetchone():
                raise KeyError(f"Destination box not found: {dst}")
            if src and src != "all" and not conn.execute("SELECT 1 FROM boxes WHERE id = ?", (src,)).fetchone():
                raise KeyError(f"Source box not found: {src}")
            moved = 0
            for aid in clean_ids:
                if src and src != "all":
                    if src != dst:
                        conn.execute(
                            "DELETE FROM asset_boxes WHERE box_id = ? AND asset_id = ?",
                            (src, aid),
                        )
                else:
                    conn.execute(
                        "DELETE FROM asset_boxes WHERE asset_id = ? AND box_id != ?",
                        (aid, dst),
                    )
                conn.execute(
                    "INSERT OR IGNORE INTO asset_boxes (box_id, asset_id, added_at) VALUES (?, ?, ?)",
                    (dst, aid, now),
                )
                moved += 1
        return {"fromBoxId": src or "all", "toBoxId": dst, "movedCount": moved}

    def clear_box(self, box_id: str) -> Dict[str, Any]:
        """ボックス内の登録を一括解除する（アセット本体は削除しない）."""
        bid = str(box_id or "").strip()
        with self._connect() as conn:
            if not conn.execute("SELECT 1 FROM boxes WHERE id = ?", (bid,)).fetchone():
                raise KeyError(f"Box not found: {bid}")
            cur = conn.execute("DELETE FROM asset_boxes WHERE box_id = ?", (bid,))
            return {"boxId": bid, "removedCount": int(cur.rowcount)}

    def set_asset_boxes(self, asset_id: str, box_ids: Sequence[str]) -> List[str]:
        """単一アセットの所属ボックス一覧を一括更新する（複数ボックス所属対応）."""
        aid = str(asset_id or "").strip()
        if not aid:
            raise ValueError("asset_id is required")
        clean_boxes = list(dict.fromkeys(str(b).strip() for b in box_ids if str(b).strip()))
        now = datetime.now(timezone.utc).isoformat()
        with self._connect() as conn:
            valid_boxes = {
                str(r["id"]) for r in conn.execute("SELECT id FROM boxes").fetchall()
            }
            kept = [b for b in clean_boxes if b in valid_boxes]
            conn.execute("DELETE FROM asset_boxes WHERE asset_id = ?", (aid,))
            for bid in kept:
                conn.execute(
                    "INSERT OR IGNORE INTO asset_boxes (box_id, asset_id, added_at) VALUES (?, ?, ?)",
                    (bid, aid, now),
                )
        return kept
