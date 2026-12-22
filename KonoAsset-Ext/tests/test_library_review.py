import os
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from backend.config import PluginConfig
from backend.server import AppContext
from backend.hash_index import SidecarDB
from backend.backup_manager import BackupManager
from backend.migrate_library import migrate


class LibraryReview(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.dict(os.environ, LOCALAPPDATA=str(self.root)))
        self.file = self.root / "config.json"
        self.a, self.b = self.root / "A", self.root / "B"
        self.cfg = PluginConfig(str(self.a), str(self.root), max_backups=1,
                                booth_auto_register_purchased=True)
        self.cfg.save(self.file)
        self.ctx = AppContext(self.file, self.root)
        self.meta = self.a / "metadata"
        self.meta.mkdir(parents=True)
        self.raw = '{"version":3,"data":[]}'
        (self.meta / "avatars.json").write_text(self.raw)
        self.enterContext(patch("backend.konoasset_store.is_konoasset_running", return_value=False))

    def pending(self, db):
        db.add_booth_crawl_item(123, "https://booth.pm/ja/items/123", "purchased")
        db.update_booth_crawl_status(123, "pending")

    def test_exit_and_library_switch(self):
        c = self.ctx
        self.pending(c.db)
        c.db.upsert_outfit(outfit_id="1", name="A")
        c.db.upsert_license("1", {"notes": "A"})
        c.db.upsert_update_check(booth_item_id=123, asset_id="1", asset_name="a",
                                 signature="x", last_title="a", last_price="1",
                                 variations_summary="", has_update=True, update_reason="x")
        c.on_process_state(True)
        c.update_config({"konoasset_data_dir": str(self.b)})
        c.on_process_state(False)
        self.assertFalse(self.b.exists())
        for change in [{}, {"konoasset_data_dir": str(self.a), "share_original": True}]:
            c.update_config(change)
            self.assertEqual(c.pending_count(), 0)
            self.assertFalse(c.db.list_outfits())
            self.assertFalse(c.db.list_licenses())
            self.assertFalse(c.db.list_update_checks())
        c.update_config({"share_original": False})
        self.assertEqual(c.pending_count(), 1)
        self.assertEqual(c.db.list_outfits()[0]["name"], "A")
        self.assertIn("1", c.db.list_licenses())
        self.assertTrue(c.db.list_update_checks())

    def test_retention(self):
        c = self.ctx
        first = c.config.backups_path / c.backup_manager.create_backup()["id"]
        c.update_config({"konoasset_data_dir": str(self.b)})
        c.backup_manager.create_backup()
        c.backup_manager.create_backup()
        self.assertTrue(first.is_dir())
        c.backup_manager.create_backup(prune=False)
        self.assertEqual(len(c.backup_manager.prune(1)["deleted"]), 1)
        self.assertTrue(first.is_dir())

    def test_restore_modes(self):
        m = self.ctx.backup_manager
        key = m.create_backup()["id"]
        other = self.meta / "otherAssets.json"
        other.write_text(self.raw)
        m.restore_backup(key)
        self.assertTrue(other.exists())
        safety = m.restore_backup(key, mode="full")["safetyBackup"]
        self.assertFalse(other.exists())
        self.assertEqual((m.backups_dir / safety["id"] / other.name).read_text(), self.raw)
        m.create_backup()
        self.assertEqual(len(m.list_backups()), 1)

    def test_rebuild_failure(self):
        original = self.file.read_bytes()
        db = self.ctx.db
        with patch("backend.server.SidecarDB", side_effect=OSError), self.assertRaises(OSError):
            self.ctx.update_config({"konoasset_data_dir": str(self.b)})
        self.assertEqual(self.file.read_bytes(), original)
        self.assertIs(self.ctx.db, db)

    def test_stale_write(self):
        store = self.ctx.store
        store.verify_target = None
        raw = store.load_raw("Avatar")
        path = self.meta / "avatars.json"
        path.write_text(self.raw + " ")
        with self.assertRaises(ValueError):
            store.save_raw_atomic("Avatar", raw)
        self.assertEqual(path.read_text(), self.raw + " ")

    def test_change_after_backup(self):
        store = self.ctx.store
        store.verify_target = None
        raw = store.load_raw("Avatar")
        path = self.meta / "avatars.json"
        create = store.backup_manager.create_backup

        def replace_after_backup(**kwargs):
            result = create(**kwargs)
            path.write_text(self.raw + " ")
            return result

        with patch.object(store.backup_manager, "create_backup", replace_after_backup):
            with self.assertRaises(ValueError):
                store.save_raw_atomic("Avatar", raw)
        self.assertEqual(path.read_text(), self.raw + " ")

    def test_marker_and_shared_origin(self):
        prefs = self.root / "dev.konoassets.plus.app"
        prefs.mkdir()
        source = self.root / "dev.konoasset.app"
        source.mkdir()
        data = self.root / "another" / "KonoAssetPlus"
        raw = json.dumps({"data": {"dataDirPath": str(data)}})
        (prefs / "preference.json").write_text(raw)
        with self.assertRaises(ValueError):
            self.cfg.verify_target(data)
        (prefs / "private-library.txt").write_text(str(data), encoding="utf-8")
        self.cfg.verify_target(data)
        (source / "preference.json").write_text(raw)
        with self.assertRaises(ValueError):
            self.cfg.verify_target(data)

    def test_old_auth(self):
        self.cfg.require_auth_token = False
        self.cfg.save(self.file)
        self.assertTrue(PluginConfig.load_or_default(self.file).require_auth_token)
        self.assertTrue(json.loads(self.file.read_text(encoding="utf-8"))["require_auth_token"])

    def test_migration(self):
        old = SidecarDB(self.root / "sidecar.sqlite3")
        old.update_box("box-1", name="お気に入り旧名")
        self.pending(old)
        for source in [self.a, self.b]:
            BackupManager(source, self.root / "backups").create_backup()
        self.assertEqual(migrate(self.cfg, self.a, "PLUS", True), 1)
        self.assertEqual(old.list_booth_crawl_items()[0]["status"], "pending")
        self.assertEqual(self.ctx.db.list_booth_crawl_items()[0]["status"], "queued")
        migrated_box1 = next(b for b in self.ctx.db.list_boxes() if b["id"] == "box-1")
        self.assertEqual(migrated_box1["name"], "お気に入り旧名")
        self.assertEqual(len(list((self.root / "backups").iterdir())), 2)
        with self.assertRaises(ValueError):
            migrate(self.cfg, self.a, "PLUS", True)

    def test_migration_rejects_customized_destination_boxes(self):
        old = SidecarDB(self.root / "sidecar.sqlite3")
        self.pending(old)
        self.ctx.db.update_box("box-1", name="移行先で編集済み")
        with self.assertRaises(ValueError):
            migrate(self.cfg, self.a, "PLUS", True)
