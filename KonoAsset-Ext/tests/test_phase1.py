"""Phase 1 自動テスト: 公式 sample1 を一時コピーして全機能を検証する."""

from __future__ import annotations

import json
import shutil
import tempfile
import threading
import unittest
from pathlib import Path
if __package__:
    from .review_http import client, isolated_settings
else:
    from review_http import client, isolated_settings

from backend.backup_manager import BackupManager
from backend.folder_watcher import FolderWatcher
from backend.hash_index import SidecarDB
from backend.konoasset_store import KonoAssetStore
from backend.organizer import bulk_update_assets, find_unclassified_assets
from backend.server import create_server


SAMPLE1_DIR = Path(__file__).resolve().parents[2] / "KonoAsset-Plus/src-backend/test/example_root_dir/sample1"


class Phase1Tests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp(prefix="konoasset_ext_test_"))
        self.kono_dir = self.tmp / "kono_data"
        self.plugin_dir = self.tmp / "plugin_data"
        self.watch_dir = self.tmp / "sandbox_drop"
        shutil.copytree(SAMPLE1_DIR, self.kono_dir)
        self.watch_dir.mkdir(parents=True, exist_ok=True)

        # 未分類テスト用に1件だけカテゴリ・タグ・対応アバターを空にした状態を作る
        wearables_path = self.kono_dir / "metadata" / "avatarWearables.json"
        wearables = json.loads(wearables_path.read_text(encoding="utf-8"))
        wearables["data"][0]["category"] = ""
        wearables["data"][0]["supportedAvatars"] = []
        wearables["data"][0]["description"]["tags"] = []
        wearables_path.write_text(json.dumps(wearables, ensure_ascii=False, indent=2), encoding="utf-8")

        self.backup_mgr = BackupManager(self.kono_dir, self.plugin_dir / "backups")
        self.store = KonoAssetStore(self.kono_dir, self.backup_mgr)
        self.db = SidecarDB(self.plugin_dir / "sidecar.sqlite3")

    def tearDown(self) -> None:
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_backup_and_restore(self) -> None:
        manifest = self.backup_mgr.create_backup(reason="initial_test")
        self.assertEqual(len(manifest["files"]), 4)

        # メタデータを破壊的に書き換えてみる
        avatars_path = self.kono_dir / "metadata" / "avatars.json"
        original_text = avatars_path.read_text(encoding="utf-8")
        avatars_path.write_text('{"version": 3, "data": []}', encoding="utf-8")

        # 復元
        res = self.backup_mgr.restore_backup(manifest["id"])
        self.assertIn("avatars.json", res["restoredFiles"])
        self.assertEqual(avatars_path.read_text(encoding="utf-8"), original_text)
        # 復元直前にも安全バックアップが自動作成されていること
        self.assertGreaterEqual(len(self.backup_mgr.list_backups()), 2)

    def test_hash_duplicate_and_folder_watcher(self) -> None:
        scan_res = self.db.scan_konoasset_data_dir(self.kono_dir)
        self.assertEqual(scan_res["indexedFiles"], 4)

        # 既存ファイルと同じ中身のファイル（別名）を監視フォルダに置く → 重複検出されるはず
        existing_file = self.kono_dir / "data" / "72e89e43-2d29-4910-b24e-9550a6ea7152" / "dummy.txt"
        dup_drop = self.watch_dir / "renamed_copy.zip"
        shutil.copy2(existing_file, dup_drop)

        # 完全新規のファイルを監視フォルダに置く → pending になるはず
        new_drop = self.watch_dir / "brand_new_outfit.unitypackage"
        new_drop.write_bytes(b"unique-new-asset-payload-12345")

        # ダウンロード途中の一時ファイルは無視されるはず
        temp_drop = self.watch_dir / "downloading.zip.crdownload"
        temp_drop.write_bytes(b"partial")

        watcher = FolderWatcher(
            db=self.db,
            watch_dirs=[str(self.watch_dir)],
            extensions=[".zip", ".unitypackage"],
        )
        res = watcher.scan_once()
        self.assertEqual(res["scannedFiles"], 2)
        self.assertEqual(res["duplicateCount"], 1)
        self.assertEqual(res["pendingCount"], 1)

        queue = self.db.list_watch_queue()
        by_name = {q["file_name"]: q for q in queue}
        self.assertEqual(by_name["renamed_copy.zip"]["status"], "duplicate")
        self.assertIsNotNone(by_name["renamed_copy.zip"]["duplicate_asset_id"])
        self.assertEqual(by_name["brand_new_outfit.unitypackage"]["status"], "pending")

    def test_unclassified_and_bulk_organize(self) -> None:
        unclassified = find_unclassified_assets(self.store)
        self.assertEqual(len(unclassified), 1)
        target = unclassified[0]
        self.assertEqual(target["assetType"], "AvatarWearable")
        self.assertCountEqual(target["missingFields"], ["category", "tags", "supportedAvatars"])

        # ドライランでは書き換わらないこと
        dry = bulk_update_assets(
            store=self.store,
            asset_ids=[target["id"]],
            category="衣装",
            add_tags=["夏服", "お気に入り"],
            add_supported_avatars=["マヌカ", "キプフェル"],
            dry_run=True,
            allow_if_running=True,
        )
        self.assertEqual(dry["updatedCount"], 1)
        self.assertIsNone(dry["backup"])
        self.assertEqual(len(find_unclassified_assets(self.store)), 1)

        # 本番適用
        applied = bulk_update_assets(
            store=self.store,
            asset_ids=[target["id"]],
            category="衣装",
            add_tags=["夏服", "お気に入り"],
            add_supported_avatars=["マヌカ", "キプフェル"],
            dry_run=False,
            allow_if_running=True,
        )
        self.assertEqual(applied["updatedCount"], 1)
        self.assertIsNotNone(applied["backup"])
        self.assertEqual(len(find_unclassified_assets(self.store)), 0)

        # 純正スキーマのキー以外が混入していないこと
        saved = json.loads((self.kono_dir / "metadata" / "avatarWearables.json").read_text(encoding="utf-8"))
        self.assertEqual(saved["version"], 3)
        asset_keys = set(saved["data"][0].keys())
        self.assertEqual(asset_keys, {"id", "description", "category", "supportedAvatars"})

    def test_http_api_roundtrip(self) -> None:
        cfg_file = self.plugin_dir / "config.json"
        cfg_file.parent.mkdir(parents=True, exist_ok=True)
        cfg_file.write_text(
            json.dumps(
                {
                    "konoasset_data_dir": str(self.kono_dir),
                    "plugin_data_dir": str(self.plugin_dir),
                    "watch_dirs": [str(self.watch_dir)],
                    "watch_extensions": [".zip", ".unitypackage"],
                    "host": "127.0.0.1",
                    "port": 0,
                    "max_backups": 10,
                    "watch_interval_sec": 60.0,
                }
            ),
            encoding="utf-8",
        )
        self.enterContext(isolated_settings(self.tmp))
        server, ctx = create_server(
            config_file=cfg_file,
            extension_dir=Path(__file__).resolve().parents[1] / "extension",
            host="127.0.0.1",
            port=0,
        )
        port = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            request = client(ctx)
            base = f"http://127.0.0.1:{port}/api"
            _, health = request(base + "/health")
            self.assertTrue(health["ok"])
            self.assertNotIn("counts", health)
            _, stats = request(base + "/stats")
            self.assertEqual(stats["counts"]["assets"], 4)
            self.assertEqual(stats["counts"]["unclassified"], 1)
            _, created = request(base + "/backups", "POST", {"reason": "api_test"})
            self.assertEqual(created["reason"], "api_test")
        finally:
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    unittest.main()
