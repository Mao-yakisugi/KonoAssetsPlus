from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import Mock, patch

from backend import server


class Context(server.AppContext):
    def __init__(self):
        self.config = SimpleNamespace(environment="test", port=18322, verify_target=Mock(),
                                      mcp_token="", mcp_local_full_token="")
        self.library_id = "test"
        self.library_root = "root"
        self.check_identity = Mock()
        self.pending_count = Mock(return_value=3)
        self.db = Mock()
        self.store = Mock()
        self.shared_bodies_store = Mock()

    managed = True


class TestLightReads(TestCase):
    def setUp(self):
        self.ctx = Context()
        handler = server.make_handler(self.ctx)
        self.handler = handler.__new__(handler)
        self.handler.headers = {}
        self.handler._send_json = Mock()

    def read(self, path):
        self.handler.path = path
        self.handler._send_json.reset_mock()
        self.handler._get_snapshot(self.ctx)
        self.handler._send_json.assert_called_once()
        status, data = self.handler._send_json.call_args.args
        self.assertEqual(status, 200)
        return data

    def test_connection(self):
        url = "/api/config?view=connection"
        with patch.object(server, "asdict", return_value={"api_token": "secret"}) as serialize:
            self.assertEqual(self.read(url), {"environment": "test", "targetMatch": True, "libraryId": "test"})
            self.ctx.config.verify_target.side_effect = ValueError()
            self.assertFalse(self.read(url)["targetMatch"])
            self.assertEqual(self.ctx.check_identity.call_count, 2)
            self.ctx.library_id = None
            self.assertFalse(self.read(url)["targetMatch"])
            self.ctx.pending_count.assert_not_called()
            serialize.assert_not_called()
            self.ctx.library_id = "test"
            full = self.read("/api/config")
            self.assertEqual(full["pendingCount"], 3)
            self.assertNotIn("api_token", full)
            serialize.assert_called_once()

    def test_boxes(self):
        ctx = self.ctx
        ctx.db.list_boxes.return_value = []
        ctx.db.get_asset_box_map.return_value = {}
        ctx.db.list_asset_extras.return_value = {"a": {"booth_url": "https://example.org"}}
        ctx.db.list_licenses.return_value = {}
        ctx.shared_bodies_store.load.return_value = []
        ctx.store.list_all_assets.return_value = [
            {"id": "a", "assetType": "Avatar", "description": {"name": "A"}},
            {"id": "b", "assetType": "Avatar", "description": {"boothItemId": 123}},
        ]
        with patch.object(ctx, "list_box_assets", ctx.list_enriched_assets):
            expected = self.read("/api/boxes")
        ctx.db.reset_mock()
        ctx.shared_bodies_store.reset_mock()
        with patch.object(server, "classify_missing_fields") as missing, patch.object(
            server, "suggest_avatar_compat_tags"
        ) as tags:
            self.assertEqual(self.read("/api/boxes"), expected)
            missing.assert_not_called()
            tags.assert_not_called()
            ctx.db.list_licenses.assert_not_called()
            ctx.shared_bodies_store.load.assert_not_called()

