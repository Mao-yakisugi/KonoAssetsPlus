import json
import os
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch, Mock

from backend.backup_manager import BackupManager
from backend.config import PluginConfig
from backend.download_importer import import_downloads_to_konoasset
from backend.konoasset_store import KonoAssetStore, KonoAssetRunningError
from backend.protection import copy_unique

class Protection(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.enterContext(patch.dict(os.environ, {"LOCALAPPDATA": str(self.root / "localappdata")}))
        self.manager = BackupManager(self.root, self.root / "backups")
        self.store = KonoAssetStore(self.root, self.manager)
        self.store.metadata_dir.mkdir()
        self.a = self.store.metadata_dir / "avatars.json"
        self.b = self.store.metadata_dir / "otherAssets.json"
        self.raw = {"version": 3, "data": []}
        self.running = self.enterContext(patch("backend.konoasset_store.is_konoasset_running", return_value=False))

    def oldest(self, count):
        self.manager.max_backups = count
        self.a.write_text(json.dumps(self.raw))
        first = self.manager.create_backup()["id"]
        self.a.write_text(json.dumps(dict(self.raw, marker=True)))
        for _ in range(count - 1):
            self.manager.create_backup()
        result = self.manager.restore_backup(first)
        self.assertEqual(json.loads(self.a.read_text()), self.raw)
        for key in (first, result["safetyBackup"]["id"]):
            self.assertTrue((self.manager.backups_dir / key / self.a.name).exists())

    def test_one(self):
        self.oldest(1)

    def test_thirty(self):
        self.oldest(30)

    def test_invalid(self):
        with self.assertRaises(ValueError):
            self.manager.restore_backup(self.manager.create_backup()["id"])
        self.a.write_text(json.dumps(self.raw))
        self.b.write_text("{")
        key = self.manager.create_backup()["id"]
        self.a.write_text("before")
        with self.assertRaises(ValueError):
            self.manager.restore_backup(key)
        self.assertEqual(self.a.read_text(), "before")
        for raw in (dict(self.raw, version=4), dict(self.raw, data=[{}])):
            with self.assertRaises(ValueError):
                self.store.save_raw_atomic("Avatar", raw)

    def test_rollback(self):
        for path in [self.a, self.b]:
            path.write_text(json.dumps(self.raw))
        key = self.manager.create_backup()["id"]
        self.a.write_text("before")
        replace = os.replace
        def fail(src, dest):
            if dest == self.b:
                raise OSError()
            replace(src, dest)
        with patch("os.replace", fail), self.assertRaises(OSError):
            self.manager.restore_backup(key)
        self.assertEqual(self.a.read_text(), "before")

    def test_concurrent(self):
        def register(i):
            import_downloads_to_konoasset(Mock(), self.store, [{"title": str(i)}])
        with ThreadPoolExecutor(4) as pool:
            list(pool.map(register, range(12)))
        self.assertEqual(len(self.store.list_all_assets()), 12)

    def test_copy(self):
        self.a.write_text("source")
        self.b.write_text("original")
        self.assertEqual(copy_unique(self.a, self.b).read_text(), "source")
        self.assertEqual(self.b.read_text(), "original")

    def test_unknown(self):
        self.running.return_value = None
        with self.assertRaises(KonoAssetRunningError):
            self.store.save_raw_atomic("Avatar", self.raw, allow_if_running=True)

    def test_target(self):
        with patch.dict(os.environ, LOCALAPPDATA=str(self.root)):
            pref = self.root / "dev.konoassets.plus.app" / "preference.json"
            pref.parent.mkdir()
            pref.write_text(json.dumps({"data":{"dataDirPath": str(self.root)}}))
            cfg = PluginConfig(str(self.root), str(self.root))
            with self.assertRaises(ValueError):
                cfg.verify_target(self.root)
            cfg.share_original = True
            cfg.verify_target(self.root)
            with self.assertRaises(ValueError):
                cfg.verify_target(self.root / "different")

    def test_files_rollback(self):
        src = self.root / "dummy.zip"
        src.write_text("dummy")
        db = Mock()
        db.upsert_asset_extra.side_effect = OSError()
        with self.assertRaises(OSError):
            import_downloads_to_konoasset(db, self.store, [{"localPath": str(src)}, {"downloadDate":"2025-01-01"}], move_original=True)
        self.assertEqual(src.read_text(), "dummy")
        self.assertEqual(self.store.list_all_assets(), [])
        self.assertFalse(list((self.root / "data").iterdir()))

    def test_queue_change(self):
        from backend.hash_index import SidecarDB
        db = SidecarDB(self.root / "side.db")
        row = db.enqueue_watch_file(self.a, "one", 4)
        db.update_queue_status(row["id"], "dismissed")
        self.assertEqual(db.enqueue_watch_file(self.a, "one", 4)["status"], "dismissed")
        self.assertEqual(db.enqueue_watch_file(self.a, "two", 4)["status"], "pending")

    def test_pending_only(self):
        from backend.server import AppContext
        ctx = Mock()
        ctx.db.list_booth_crawl_items.return_value = [
            dict(booth_item_id=i, list_type="purchased", status=status)
            for i, status in enumerate(["registered", "pending", "fetched", "error"])]
        with patch("backend.server.register_booth_items_to_konoasset") as register:
            AppContext.flush_pending_purchased(ctx)
            self.assertEqual(register.call_args.kwargs["booth_item_ids"], [1])

    def test_config_failure(self):
        from backend.server import AppContext
        cfg = PluginConfig(str(self.root), str(self.root))
        path = self.root / "cfg.json"
        cfg.save(path)
        ctx = AppContext(path, self.root)
        with patch.object(PluginConfig, "save", side_effect=OSError()), self.assertRaises(OSError):
            ctx.update_config({"booth_auto_mode": True})
        self.assertFalse(ctx.config.booth_auto_mode)

    def test_api_version(self):
        from backend.plugin_loader import parse_manifest, PluginError
        (self.root / "manifest.json").write_text(json.dumps(dict(id="demo",name="Demo",version="1",apiVersion="2")))
        with self.assertRaises(PluginError):
            parse_manifest(self.root)

    def test_large_stats(self):
        import time
        import threading
        from urllib.request import Request, urlopen
        from uuid import UUID
        from backend.server import create_server
        from backend.record_builder import build_v3_asset_record
        path = self.root / "config.json"
        PluginConfig(str(self.root), str(self.root)).save(path)
        server, ctx = create_server(path, self.root, port=0)
        self.addCleanup(server.server_close)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        records = [build_v3_asset_record(asset_id=str(UUID(int=i+1)), asset_type="Avatar", name=str(i),
                    creator="dummy", category="", tags=[], memo="", now_ms=0) for i in range(10000)]
        self.a.write_text(json.dumps(dict(version=3,data=records)))
        with patch("backend.statistics_api.is_konoasset_running", return_value=False):
            for api in ("health","stats"):
                start = time.perf_counter()
                url = f"http://127.0.0.1:{server.server_port}/api/{api}"
                with urlopen(Request(url,headers={"X-KonoAsset-Token":ctx.config.api_token})) as res:
                    data=json.load(res)
                print(api,round(1000*(time.perf_counter()-start),1),"ms")
                if api=="stats":
                    self.assertEqual(data["counts"]["assets"],10000)
                else:
                    self.assertEqual(set(data),{"ok","version"})

    def test_unity_and_outfit(self):
        from backend.unity_handoff import send_asset_file_to_unity
        from backend.outfit_manager import send_outfit_to_unity
        db = Mock()
        db.get_license.return_value = {}
        import_downloads_to_konoasset(db, self.store, [{"title":"same"},{"title":"same"}])
        assets = self.store.list_all_assets()
        ids = [a["id"] for a in assets]
        for aid in ids:
            (self.root / "data" / aid / "file.unitypackage").write_text(aid)
            send_asset_file_to_unity(self.store, db, asset_id=aid, rel_path="file.unitypackage", project_path=str(self.root))
        send_outfit_to_unity(outfit={"id":"o","name":"dummy","asset_ids":ids}, all_assets=assets, store=self.store,
                             db=db,project_name="test",project_path=str(self.root))
        files = list((self.root / "KonoAsset_Inbox").rglob("*.unitypackage"))
        self.assertCountEqual([f.read_text() for f in files],ids*2)

    def test_thumbnail_rollback(self):
        from backend.booth_importer import register_booth_items_to_konoasset
        db = Mock()
        db.list_booth_crawl_items.return_value = [dict(booth_item_id=100,title="dummy")]
        def thumbnail(url, root):
            (root / "images").mkdir()
            (root / "images" / "dummy.png").write_text("dummy")
            return "dummy.png"
        with patch("backend.booth_importer.download_thumbnail_to_images", thumbnail), patch.object(
                self.store, "save_raw_atomic", side_effect=OSError()), self.assertRaises(OSError):
            register_booth_items_to_konoasset(db, self.store, booth_item_ids=[100])
        self.assertFalse((self.root / "images" / "dummy.png").exists())

    def test_exit(self):
        from backend.server import AppContext
        ctx = Mock()
        ctx._was_konoasset_running = True
        ctx.config.auto_flush_on_exit = True
        ctx.config.booth_auto_register_purchased = False
        AppContext.on_process_state(ctx, False)
        ctx.flush_pending_purchased.assert_not_called()
        ctx.config.booth_auto_register_purchased = True
        for state in [True, None, False, False]:
            AppContext.on_process_state(ctx,state)
        ctx.flush_pending_purchased.assert_called_once_with(allow_if_running=False)

    def test_test_environment(self):
        with patch.dict(os.environ, KONOASSET_TEST_ROOT=str(self.root)):
            cfg = PluginConfig(str(self.root/"test_konoasset_data"),str(self.root/"plugin_data_test"),port=18322)
            cfg.verify_target(cfg.konoasset_path)
            with self.assertRaises(ValueError):
                cfg.check_test_path(self.root/"outside")
            with self.assertRaises(ValueError):
                cfg.verify_target(self.root/"KonoAssetPlus")

    def test_capture_then_exit(self):
        from backend.booth_importer import handle_booth_auto_capture
        from backend.hash_index import SidecarDB
        db = SidecarDB(self.root / "queue.db")
        self.running.return_value = True
        for bid, enabled in [(11, False), (22, True)]:
            item = dict(boothItemId=bid, title="dummy", purchased=True, url=f"https://booth.pm/ja/items/{bid}")
            handle_booth_auto_capture(db, self.store, [item], auto_register_purchased=enabled,fetch_missing_meta=False)
        statuses = {r["booth_item_id"]: r["status"] for r in db.list_booth_crawl_items()}
        self.assertEqual(statuses, {11:"fetched",22:"pending"})

    def test_rollback_sidecar(self):
        from backend.hash_index import SidecarDB
        db = SidecarDB(self.root / "extras.db")
        with self.assertRaises(OSError):
            with db.registration_transaction():
                db.upsert_asset_extra("example", {"purchase_date":"2026-01-01"})
                raise OSError()
        self.assertFalse(db.list_asset_extras())

    def test_bad_version_on_disk(self):
        self.a.write_text('{"version": 4, "data":[]}')
        with self.assertRaises(ValueError):
            self.store.save_raw_atomic("Avatar", self.raw)
        self.assertEqual(json.loads(self.a.read_text())["version"],4)
