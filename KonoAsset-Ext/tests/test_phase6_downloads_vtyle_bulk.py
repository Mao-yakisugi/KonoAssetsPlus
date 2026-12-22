"""Phase 6 テスト: オリジナルzip移動・Chrome/Edge DL履歴一括インポート・VTYLE Shop対応・一括タグ削除."""

from __future__ import annotations

import json
import sqlite3
import tempfile
import unittest
from pathlib import Path

from backend.backup_manager import BackupManager
from backend.download_importer import (
    archive_original_file_to_asset,
    import_downloads_to_konoasset,
    scan_browser_downloads,
)
from backend.hash_index import SidecarDB
from backend.konoasset_store import KonoAssetStore
from backend.organizer import bulk_update_assets
from backend.vtyle_importer import parse_vtyle_urls, register_vtyle_items_to_konoasset


class Phase6DownloadsVtyleBulkTests(unittest.TestCase):
    def setUp(self) -> None:
        from unittest.mock import patch
        self.enterContext(patch("backend.konoasset_store.is_konoasset_running", return_value=False))
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.kono_dir = self.root / "konoasset"
        self.meta_dir = self.kono_dir / "metadata"
        self.meta_dir.mkdir(parents=True)
        (self.kono_dir / "data").mkdir(parents=True)

        wearables = {
            "version": 3,
            "data": [
                {
                    "id": "00000000-0000-4000-8000-000000000006",
                    "description": {
                        "name": "テスト衣装1",
                        "creator": "ShopA",
                        "imageFilename": None,
                        "tags": ["旧タグ", "残すタグ"],
                        "memo": "",
                        "boothItemId": None,
                        "dependencies": [],
                        "createdAt": 1700000000000,
                        "publishedAt": None,
                    },
                    "category": "旧カテゴリ",
                    "supportedAvatars": ["キプフェル", "不要アバター"],
                }
            ],
        }
        (self.meta_dir / "avatarWearables.json").write_text(
            json.dumps(wearables, ensure_ascii=False), encoding="utf-8"
        )
        for fname in ("avatars.json", "worldObjects.json", "otherAssets.json"):
            (self.meta_dir / fname).write_text(
                json.dumps({"version": 3, "data": []}, ensure_ascii=False), encoding="utf-8"
            )

        self.plugin_dir = self.root / "plugin_data"
        self.backup = BackupManager(self.kono_dir, self.plugin_dir / "backups")
        self.store = KonoAssetStore(self.kono_dir, self.backup)
        self.db = SidecarDB(self.plugin_dir / "sidecar.db")

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_bulk_category_change_tag_add_and_remove(self) -> None:
        res = bulk_update_assets(
            store=self.store,
            asset_ids=["00000000-0000-4000-8000-000000000006"],
            category="衣装・ドレス",
            add_tags=["新タグ"],
            remove_tags=["旧タグ"],
            remove_supported_avatars=["不要アバター"],
            allow_if_running=True,
        )
        self.assertEqual(res["updatedCount"], 1)
        w = self.store.load_raw("AvatarWearable")["data"][0]
        self.assertEqual(w["category"], "衣装・ドレス")
        self.assertEqual(w["description"]["tags"], ["残すタグ", "新タグ"])
        self.assertEqual(w["supportedAvatars"], ["キプフェル"])

    def test_chrome_history_scan_and_batch_import_with_zip_move(self) -> None:
        # 疑似ダウンロードファイルを作成
        dl_dir = self.root / "Downloads"
        dl_dir.mkdir()
        zip_booth = dl_dir / "kipfel_shoes_v1.zip"
        zip_booth.write_bytes(b"PK\x03\x04dummy-booth-zip-content")
        zip_vtyle = dl_dir / "vtyle_mellow_days.zip"
        zip_vtyle.write_bytes(b"PK\x03\x04dummy-vtyle-zip-content")

        # 疑似 Chrome History SQLite DB を構築
        hist_db = self.root / "History"
        conn = sqlite3.connect(hist_db)
        conn.executescript(
            """
            CREATE TABLE downloads (
                id INTEGER PRIMARY KEY,
                target_path TEXT,
                tab_url TEXT,
                tab_referrer_url TEXT,
                start_time INTEGER,
                total_bytes INTEGER
            );
            CREATE TABLE downloads_url_chains (
                id INTEGER,
                chain_index INTEGER,
                url TEXT
            );
            """
        )
        # 2025-05-01 相当の WebKit タイムスタンプ
        webkit_ts = 13390531200000000
        conn.execute(
            "INSERT INTO downloads VALUES (?, ?, ?, ?, ?, ?)",
            (
                1,
                str(zip_booth),
                "https://mukumi.booth.pm/items/9123456",
                "",
                webkit_ts,
                zip_booth.stat().st_size,
            ),
        )
        conn.execute(
            "INSERT INTO downloads VALUES (?, ?, ?, ?, ?, ?)",
            (
                2,
                str(zip_vtyle),
                "https://shop.vtyle.com/products/prod_01KSSHR6RHDPAWRPMZHB40XMV6?hl=ja",
                "",
                webkit_ts,
                zip_vtyle.stat().st_size,
            ),
        )
        conn.commit()
        conn.close()

        scan = scan_browser_downloads([hist_db], self.store, self.db, only_known_shops=True)
        self.assertEqual(scan["totalFound"], 2)
        for entry in scan["items"]:
            self.assertNotIn("historySource",entry)
            self.assertNotIn("originalTargetPath",entry)
        by_shop = {i["shopType"]: i for i in scan["items"]}
        self.assertIn("booth", by_shop)
        self.assertIn("vtyle", by_shop)
        self.assertEqual(by_shop["booth"]["boothItemId"], 9123456)
        self.assertEqual(by_shop["booth"]["sourceUrl"], "https://mukumi.booth.pm/items/9123456")
        self.assertEqual(
            by_shop["vtyle"]["sourceUrl"],
            "https://shop.vtyle.com/products/prod_01KSSHR6RHDPAWRPMZHB40XMV6",
        )

        # 一括インポート＋オリジナルzipを移動（move_original=True）
        imp = import_downloads_to_konoasset(
            db=self.db,
            store=self.store,
            entries=scan["items"],
            archive_original=True,
            move_original=True,
            allow_if_running=True,
        )
        self.assertEqual(imp["createdNewCount"], 2)
        self.assertEqual(imp["archivedFilesCount"], 2)
        # 元フォルダから移動済みで、管理フォルダ _originals 配下に存在すること
        self.assertFalse(zip_booth.exists())
        self.assertFalse(zip_vtyle.exists())
        for af in imp["archivedFiles"]:
            self.assertTrue(Path(af["destPath"]).exists())
            self.assertIn("_originals", af["destPath"])

    def test_vtyle_parse_and_register(self) -> None:
        raw = """
        https://shop.vtyle.com/products/10456?hl=ja
        https://shop.vtyle.com/products/prod_01KSSHR6RHDPAWRPMZHB40XMV6
        """
        parsed = parse_vtyle_urls(raw)
        self.assertEqual(len(parsed), 2)
        self.assertEqual(parsed[0][0], "10456")

        res = register_vtyle_items_to_konoasset(
            db=self.db,
            store=self.store,
            items=[
                {
                    "productId": "10456",
                    "url": "https://shop.vtyle.com/products/10456",
                    "title": "キプフェル対応 Mellow Days ドレス",
                    "creator": "OVERAY",
                }
            ],
            allow_if_running=True,
        )
        self.assertEqual(res["registeredCount"], 1)
        added = res["added"][0]
        self.assertEqual(added["category"], "衣装・ドレス")
        self.assertIn("まめひなた", added["detectedAvatars"])
        extra = self.db.get_asset_extra(added["id"])
        self.assertEqual(extra["booth_shop_url"], "https://shop.vtyle.com/products/10456")

    def test_archive_single_original_zip_copy(self) -> None:
        src = self.root / "manual_orig.zip"
        src.write_bytes(b"PK\x03\x04single-zip")
        res = archive_original_file_to_asset(self.store, asset_id="00000000-0000-4000-8000-000000000006", src_path=src, move=False)
        self.assertTrue(src.exists())
        self.assertTrue(Path(res["destPath"]).exists())


if __name__ == "__main__":
    unittest.main()
