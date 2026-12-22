import unittest
from unittest.mock import patch
import json
from uuid import uuid4
if __package__:
    from . import test_review_four as previous
else:
    import test_review_four as previous


class FifthReview(unittest.TestCase):
    setUp = previous.FourthReview.setUp
    select = previous.FourthReview.select
    server = previous.FourthReview.server
    request = previous.FourthReview.request

    def test_mismatch_blocks_current_id_until_repaired(self):
        ctx = self.server()
        for _ in range(12):
            last = ctx.backup_manager.create_backup()["id"]
        ctx.db.upsert_outfit(outfit_id="x", name="A")
        prefs = self.local / "preference.json"
        prefs.write_text(json.dumps({"data": {"dataDirPath": str(self.b)}}))
        data = self.request("config")[1]
        self.assertTrue(data["libraryManaged"])
        self.assertFalse(data["targetMatch"])
        for endpoint in ["backups/prune", "backups/delete", f"backups/{last}/restore",
                         "outfits/x/delete", "downloads/auto-link", "outfits", "assets/bulk-update", "booth/crawl/register",
                         "booth/crawl/12/delete", "watcher/queue/1/status", "licenses/bulk"]:
            status, data = self.request(endpoint, {"keep": 10, "backup_id": last}, ctx.library_id)
            self.assertEqual((status, data.get("code")), (409, "target_mismatch"), endpoint)
        self.select(self.a)
        self.assertTrue(self.request("config")[1]["targetMatch"])
        self.assertEqual(len(ctx.backup_manager.list_backups()), 12)
        self.assertEqual(ctx.db.list_outfits()[0]["name"], "A")
        self.assertEqual(self.request("backups/prune", {"keep": 10}, ctx.library_id)[0], 200)
        self.assertEqual(len(ctx.backup_manager.list_backups()), 10)

    def test_marker_changed(self):
        ctx = self.server()
        old = ctx.library_id
        (self.a / ".konoasset-plus.uuid").write_text(str(uuid4()))
        self.assertEqual(self.request("outfits/x/delete", {}, old)[0], 409)
        self.assertEqual(ctx.library_id, old)

    def test_restart_with_invalid_approval(self):
        state = self.local / "library-selection.json"
        original = state.read_bytes()
        state.write_text(json.dumps(dict(json.loads(original), shared=True)))
        ctx = self.server()
        status, cfg = self.request("config")
        self.assertEqual(status, 200)
        self.assertTrue(cfg["libraryManaged"])
        self.assertFalse(cfg["targetMatch"])
        self.assertIsNone(ctx.library_id)
        self.assertEqual(self.request("backups/prune", {"keep": 10}, "dummy")[0], 409)
        state.write_bytes(original)
        self.assertTrue(self.request("config")[1]["targetMatch"])

    def test_independent_sidecar(self):
        for name in ("library-selection.json", "private-library.txt", "preference.json"):
            (self.local / name).unlink()
        ctx = self.server()
        self.assertFalse(self.request("config")[1]["libraryManaged"])
        ctx.db.upsert_outfit(outfit_id="x", name="A")
        self.assertEqual(self.request("outfits/x/delete", {}, ctx.library_id)[0], 200)
        self.assertFalse(ctx.db.list_outfits())

    def test_transition_stops_background_writes_without_replay(self):
        ctx = self.server()
        ctx.config.auto_flush_on_exit = True
        ctx.config.booth_auto_register_purchased = True
        state = self.local / "library-selection.json"
        original = state.read_bytes()
        ctx.on_process_state(True)
        state.write_text(json.dumps(dict(json.loads(original), updating=True)))
        with patch.object(ctx, "flush_pending_purchased") as flush:
            ctx.on_process_state(False)
            with self.assertRaises(ValueError):
                ctx.watcher.scan_once()
            with self.assertRaises(ValueError):
                ctx.backup_manager.create_backup()
            state.write_bytes(original)
            ctx.on_process_state(False)
            flush.assert_not_called()
            ctx.on_process_state(True)
            ctx.on_process_state(False)
            flush.assert_called_once()
