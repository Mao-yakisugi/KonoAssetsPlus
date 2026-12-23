import json
import os
import tempfile
import threading
import unittest
from http.client import HTTPConnection
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

from backend.config import PluginConfig
from backend.server import AppContext, create_server
from backend.konoasset_store import KonoAssetRunningError


class FourthReview(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.dict(os.environ, LOCALAPPDATA=str(self.root)))
        self.a, self.b = self.root / "A", self.root / "B"
        self.local = self.root / "dev.konoassets.plus.app"
        self.local.mkdir()
        self.config = self.root / "config.json"
        for path in [self.a, self.b]:
            (path / "metadata").mkdir(parents=True)
            (path / ".konoasset-plus.uuid").write_text(str(uuid4()))
            (path / "metadata/avatars.json").write_text('{"version":3,"data":[]}')
        self.select(self.a)
        PluginConfig(str(self.a), str(self.root / "plugin"), api_token="dummy").save(self.config)

    def select(self, path, inherit=False):
        uid = lambda p: (p / ".konoasset-plus.uuid").read_text()
        (self.local / "preference.json").write_text(json.dumps({"data": {"dataDirPath": str(path)}}))
        (self.local / "private-library.txt").write_text(str(path), encoding="utf-8")
        (self.local / "library-selection.json").write_text(json.dumps(dict(
            path=str(path), shared=False, uuid=uid(path), ancestors=[uid(self.a)] if inherit else [])))

    def server(self):
        server, ctx = create_server(self.config, self.root, port=0)
        self.addCleanup(server.server_close)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        self.addr = server.server_address
        return ctx

    def request(self, path, data=None, shown=None):
        client = HTTPConnection(*self.addr, timeout=4)
        try:
            headers = {"X-KonoAsset-Token": "dummy", "Content-Type": "application/json"}
            if shown:
                headers["X-KonoAsset-Library-Id"] = shown
            body = None if data is None else json.dumps(data)
            client.request("GET" if data is None else "POST", "/api/" + path, body, headers)
            res = client.getresponse()
            return res.status, json.loads(res.read())
        finally:
            client.close()

    def test_old_dashboard(self):
        ctx = self.server()
        a = ctx.backup_manager
        key = a.create_backup()["id"]
        status, listing = self.request("backups")
        self.assertEqual(status, 200)
        shown = listing["libraryId"]
        self.select(self.b)
        b = ctx.snapshot()
        for _ in range(12):
            last = b.backup_manager.create_backup()["id"]
        b.db.upsert_outfit(outfit_id="x", name="B")
        before = (self.b / "metadata/avatars.json").read_bytes()
        for endpoint in ["backups/prune", "backups/delete", f"backups/{last}/restore",
                         "outfits/x/delete", "assets/bulk-update", "booth/crawl/register",
                         "booth/crawl/12/delete", "watcher/queue/1/status", "licenses/bulk"]:
            status, data = self.request(endpoint, {"keep": 10, "backup_id": last}, shown)
            self.assertEqual((status, data.get("code")), (409, "library_changed"), endpoint)
        self.assertEqual(self.request("backups/prune", {"libraryId": shown, "keep": 10})[0], 409)
        self.assertEqual(self.request("backups/prune", {"keep": 10})[0], 409)
        self.assertEqual(len(b.backup_manager.list_backups()), 12)
        self.assertEqual(a.list_backups()[0]["id"], key)
        self.assertEqual(b.db.list_outfits()[0]["name"], "B")
        self.assertEqual((self.b / "metadata/avatars.json").read_bytes(), before)
        self.assertEqual(self.request("backups/prune", {"keep": 10}, b.library_id)[0], 200)
        self.assertEqual(len(b.backup_manager.list_backups()), 10)

    def test_offline_health_and_reconnect(self):
        initial = AppContext(self.config, self.root)
        self.a.rename(self.root / "offline")
        ctx = self.server()
        with patch.object(ctx, "snapshot", side_effect=AssertionError):
            self.assertEqual(self.request("health")[0], 200)
        self.assertFalse(self.a.exists())
        (self.root / "offline").rename(self.a)
        self.assertEqual(self.request("config")[1]["libraryId"], initial.library_id)

    def test_migration_failures(self):
        ctx = AppContext(self.config, self.root)
        ctx.db.upsert_outfit(outfit_id="x", name="A")
        ctx.db.upsert_license("x", {"notes":"A"})
        ctx.db.add_booth_crawl_item(12,"https://booth.pm/ja/items/12","purchased")
        ctx.backup_manager.create_backup()
        registry = self.root / "plugin/libraries/identities.json"
        before = registry.read_bytes(), self.config.read_bytes()
        old = ctx.library_id
        self.select(self.b, True)
        for failure in ["backend.server.SidecarDB", "backend.config.PluginConfig.save",
                        "backend.library_identity.publish"]:
            with patch(failure, side_effect=OSError), self.assertRaises(OSError):
                ctx.snapshot()
            self.assertEqual((registry.read_bytes(), self.config.read_bytes()), before)
            with ctx.db._connect() as conn:
                self.assertEqual(conn.execute("SELECT destination FROM library_owner").fetchone()[0], str(self.a.resolve()))
            self.assertEqual(ctx.db.list_outfits()[0]["name"], "A")
            self.assertIn("x", ctx.db.list_licenses())
            self.assertEqual(ctx.db.list_booth_crawl_items()[0]["list_type"], "purchased")
            self.assertEqual(len(ctx.backup_manager.list_backups()), 1)
        self.assertEqual(ctx.snapshot().library_id, old)
        self.assertEqual(ctx.library_root, self.b.resolve())

    def test_config_reads_do_not_register_or_rewrite(self):
        cfg = PluginConfig.load_or_default(self.config)
        registry = cfg.plugin_path / "libraries/identities.json"
        self.assertEqual(cfg.library_id, cfg.library_id)
        self.assertFalse(registry.exists())
        ctx = AppContext(self.config, self.root)
        with patch.object(PluginConfig, "save", side_effect=AssertionError), patch(
                "backend.library_identity.publish", side_effect=AssertionError):
            ctx.update_config({"ui_lang":ctx.config.ui_lang,"ui_lang_auto":ctx.config.ui_lang_auto})
            ctx.snapshot()
            AppContext(self.config, self.root)

    def test_full_restore_requires_matching_preview(self):
        ctx = self.server()
        key = ctx.backup_manager.create_backup()["id"]
        extra = self.a / "metadata/otherAssets.json"
        extra.write_text('{"version":3,"data":[]}')
        endpoint = f"backups/{key}/restore"
        preview = self.request("backups")[1]["items"][0]["removedFiles"]
        self.assertEqual(preview, ["otherAssets.json"])
        with patch("backend.konoasset_store.is_konoasset_running", return_value=False):
            for body in [{"mode":"full"}, {"mode":"full","expectedRemoved":[]}]:
                self.assertEqual(self.request(endpoint,body,ctx.library_id)[0],400)
                self.assertTrue(extra.exists())
            result = self.request(endpoint,{"mode":"full","expectedRemoved":preview},ctx.library_id)
            self.assertEqual(result[0],200)
            self.assertEqual(result[1]["removedFiles"],preview)
            self.assertFalse(extra.exists())

    def test_shared_running_cannot_override(self):
        shared = self.root / "original"
        (shared / "metadata").mkdir(parents=True)
        (shared / "metadata/avatars.json").write_text('{"version":3,"data":[]}')
        (self.local / "preference.json").write_text(json.dumps({"data":{"dataDirPath":str(shared)}}))
        stamp = getattr(shared.stat(),"st_birthtime_ns",shared.stat().st_ctime_ns)
        (self.local / "library-selection.json").write_text(json.dumps(dict(
            path=str(shared),shared=True,created=str(stamp))))
        ctx = AppContext(self.config, self.root)
        self.assertTrue(ctx.store.shared)
        self.assertEqual([p.name for p in shared.iterdir()], ["metadata"])
        key = ctx.backup_manager.create_backup()["id"]
        for status in [True, None]:
            with patch("backend.konoasset_store.is_konoasset_running", return_value=status):
                with self.assertRaises(KonoAssetRunningError):
                    ctx.restore(key, True)
                with self.assertRaises(KonoAssetRunningError):
                    ctx.store.check_write(True)
