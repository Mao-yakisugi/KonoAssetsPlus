import json
import os
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event, Thread
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
from unittest import TestCase
from unittest.mock import patch
from uuid import uuid4

from backend.backup_manager import BackupManager
from backend.config import PluginConfig
from backend.migrate_library import migrate
from backend.library_identity import digest
from backend.hash_index import SidecarDB
from backend.server import AppContext, make_handler


class ThirdReview(TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.enterContext(patch.dict(os.environ, LOCALAPPDATA=str(self.root)))
        self.enterContext(patch("backend.konoasset_store.is_konoasset_running", return_value=False))
        self.a = self.root / "A"
        self.meta = self.a / "metadata"
        self.meta.mkdir(parents=True)
        self.uuid = str(uuid4())
        (self.a / ".konoasset-plus.uuid").write_text(self.uuid)
        self.pref = self.root / "dev.konoassets.plus.app"
        self.pref.mkdir()
        self.select(self.a)
        self.file = self.root / "cfg.json"
        PluginConfig(str(self.a), str(self.root / "plugin"), max_backups=1,
                     booth_auto_register_purchased=True).save(self.file)
        self.ctx = AppContext(self.file, self.root)
        self.first = self.meta / "avatars.json"
        self.second = self.meta / "otherAssets.json"
        self.raw = '{"version":3,"data":[]}'
        self.first.write_text(self.raw)

    def select(self, path):
        (self.pref / "preference.json").write_text(json.dumps({"data": {"dataDirPath": str(path)}}))
        (self.pref / "private-library.txt").write_text(str(path), encoding="utf-8")
        (self.pref / "library-selection.json").write_text(json.dumps(
            dict(path=str(path), shared=False, uuid=self.uuid)))

    def test_replace_restart_exit_and_move(self):
        old = self.ctx
        old.db.add_booth_crawl_item(12, "https://booth.pm/ja/items/12", "purchased")
        old.db.update_booth_crawl_status(12, "pending")
        key = old.backup_manager.create_backup()["id"]
        moved = self.root / "moved"
        self.a.rename(moved)
        self.meta.mkdir(parents=True)
        self.uuid = str(uuid4())
        (self.a / ".konoasset-plus.uuid").write_text(self.uuid)
        self.select(self.a)
        with self.assertRaises(ValueError):
            old.store.check_write()
        fresh = AppContext(self.file, self.root)
        fresh.on_process_state(True)
        fresh.on_process_state(False)
        self.assertEqual(fresh.pending_count(), 0)
        self.assertEqual(list(self.meta.iterdir()), [])
        self.assertNotEqual(old.library_id, fresh.library_id)
        fresh.backup_manager.create_backup()
        self.uuid = (moved / ".konoasset-plus.uuid").read_text()
        self.select(moved)
        fresh.snapshot()
        again = AppContext(self.file, self.root)
        self.assertEqual(again.library_id, old.library_id)
        self.assertEqual(again.pending_count(), 1)
        self.assertEqual(again.backup_manager.list_backups()[0]["id"], key)

    def test_duplicate_uuid_does_not_share_live_database(self):
        duplicate = self.root / "duplicate"
        duplicate.mkdir()
        (duplicate / ".konoasset-plus.uuid").write_text(self.uuid)
        self.select(duplicate)
        old = self.ctx.db
        with self.assertRaisesRegex(ValueError, "UUID"):
            self.ctx.snapshot()
        self.assertIs(old, self.ctx.db)
        self.assertEqual(PluginConfig.load_or_default(self.file).konoasset_path, self.a)

    def test_migration_handoff(self):
        self.ctx.db.upsert_outfit(outfit_id="1", name="outfit")
        moved = self.root / "B"
        moved.mkdir()
        old = self.uuid
        self.uuid = str(uuid4())
        (moved / ".konoasset-plus.uuid").write_text(self.uuid)
        self.select(moved)
        state = self.pref / "library-selection.json"
        state.write_text(json.dumps(dict(json.loads(state.read_text()), ancestors=[old])))
        new = self.ctx.snapshot()
        self.assertEqual(new.library_root, moved.resolve())
        self.assertEqual(new.db.list_outfits()[0]["name"], "outfit")
        self.assertEqual(AppContext(self.file, self.root).library_id, new.library_id)
        self.uuid = old
        self.select(self.a)
        self.assertFalse(self.ctx.snapshot().db.list_outfits())

    def test_shared_folder_replacement(self):
        path = self.root / "shared"
        path.mkdir()
        cfg = PluginConfig(str(path), str(self.root / "ext"), share_original=True)
        old = cfg.library_id
        path.rename(self.root / "prior")
        path.mkdir()
        self.assertNotEqual(old, cfg.library_id)
        self.assertFalse(list(path.iterdir()))

    def test_restore_preserves_external_change(self):
        self.second.write_text(self.raw)
        bm = self.ctx.backup_manager
        key = bm.create_backup()["id"]
        self.first.write_text(self.raw + " ")
        replace = os.replace

        def conflict(source, dest):
            if Path(dest).resolve() == self.second.resolve():
                self.first.write_text("external")
                raise OSError("second")
            replace(source, dest)

        with patch("os.replace", conflict), self.assertRaisesRegex(ValueError, "avatars.json"):
            bm.restore_backup(key)
        self.assertEqual(self.first.read_text(), "external")
        self.assertEqual(len(bm.list_backups()), 2)
        safety = bm.backups_dir / bm.list_backups()[0]["id"]
        self.assertEqual((safety / self.first.name).read_text(), self.raw + " ")

    def test_registration_rollback_conflict(self):
        backup = self.root / "safe.json"
        backup.write_text("previous")
        self.first.write_text("external")
        with self.assertRaisesRegex(ValueError, "avatars.json"):
            self.ctx.store.rollback_metadata(self.first, backup, b"written")
        self.assertEqual(self.first.read_text(), "external")
        self.assertEqual(backup.read_text(), "previous")

    def test_full_preview_changes(self):
        bm = self.ctx.backup_manager
        key = bm.create_backup()["id"]
        preview = bm.preview()[0]["removedFiles"]
        self.second.write_text(self.raw)
        with self.assertRaises(ValueError):
            bm.restore_backup(key, mode="full", expected_removed=preview)
        self.assertEqual(bm.preview()[0]["removedFiles"], [self.second.name])

    def test_previous_path_migration_retry(self):
        cfg = self.ctx.config
        previous = self.root / "previous"
        previous.mkdir()
        old_id = digest("PLUS:" + os.path.normcase(str(previous.resolve())))
        legacy = cfg.plugin_path / "libraries" / old_id
        old = SidecarDB(legacy / "sidecar.sqlite3")
        old.upsert_outfit(outfit_id="1", name="old")
        self.assertFalse(self.ctx.db.list_outfits())
        (previous / "metadata").mkdir()
        (previous / "metadata/avatars.json").write_text(self.raw)
        backup = BackupManager(previous, legacy / "backups")
        key = backup.create_backup()["id"]
        with patch("backend.migrate_library.shutil.copy2", side_effect=OSError):
            with self.assertRaises(OSError):
                migrate(cfg, self.a, "PLUS", True, previous)
        self.assertFalse((cfg.backups_path / key).exists())
        self.assertFalse(self.ctx.db.list_outfits())
        self.assertEqual(migrate(cfg, self.a, "PLUS", True, previous), 1)
        self.assertEqual(self.ctx.db.list_outfits()[0]["name"], "old")
        self.assertTrue((backup.backups_dir / key).is_dir())

    def test_repair_partial_migration(self):
        cfg = self.ctx.config
        old = BackupManager(self.a, cfg.plugin_path / "backups")
        key = old.create_backup()["id"]
        incomplete = cfg.backups_path / key
        incomplete.mkdir()
        (incomplete / self.first.name).write_text(self.raw)
        self.assertEqual(migrate(cfg, self.a, "PLUS"), 1)
        self.assertEqual(migrate(cfg, self.a, "PLUS"), 0)
        self.assertTrue((incomplete / "manifest.json").is_file())

    def test_switch_during_http_body(self):
        handler = make_handler(self.ctx)
        reading = Event()
        read = handler._read_json_body

        def signal(handler, **kwargs):
            reading.set()
            return read(handler, **kwargs)

        self.ctx.config.api_token = "test-token"
        with patch.object(handler, "_read_json_body", signal), ThreadingHTTPServer(
                ("127.0.0.1", 0), handler) as server:
            Thread(target=server.serve_forever, daemon=True).start()
            client = HTTPConnection(*server.server_address, timeout=4)
            try:
                client.putrequest("POST", "/api/backups")
                client.putheader("Content-Length", "2")
                client.putheader("X-KonoAsset-Token", "test-token")
                client.putheader("X-KonoAsset-Library-Id", self.ctx.library_id)
                client.endheaders()
                self.assertTrue(reading.wait(2))
                b = self.root / "B"
                b.mkdir()
                self.uuid = str(uuid4())
                (b / ".konoasset-plus.uuid").write_text(self.uuid)
                self.select(b)
                with ThreadPoolExecutor(1) as pool:
                    switch = pool.submit(self.ctx.snapshot)
                    try:
                        self.assertEqual(switch.result(timeout=2).library_root, b.resolve())
                    finally:
                        client.send(b"{}")
                self.assertEqual(client.getresponse().status, 409)
                self.assertFalse(self.ctx.backup_manager.list_backups())
            finally:
                client.close()
                server.shutdown()

    def test_switch_during_write(self):
        started, release = Event(), Event()
        original = self.ctx.backup_manager.create_backup

        def pause(*args, **kwargs):
            started.set()
            if not release.wait(4):
                raise TimeoutError()
            return original(*args, **kwargs)

        store = self.ctx.store
        raw = store.load_raw("Avatar")
        raw["marker"] = 1
        with patch.object(self.ctx.backup_manager, "create_backup", pause), ThreadPoolExecutor(3) as pool:
            saving = pool.submit(store.save_raw_atomic, "Avatar", raw)
            self.assertTrue(started.wait(2))
            try:
                settings = pool.submit(self.ctx.update_config, {"ui_lang": "ko"})
                self.assertEqual(settings.result(timeout=2)["ui_lang"], "ko")
                rebuild = pool.submit(self.ctx.update_config, {"max_backups": 2})
                self.assertFalse(rebuild.done())
            finally:
                release.set()
            saving.result(timeout=2)
            rebuild.result(timeout=2)
        self.assertEqual(json.loads(self.first.read_text())["marker"], 1)
        self.assertEqual(self.ctx.config.max_backups, 2)
        with self.assertRaises(ValueError):
            store.check_write()
