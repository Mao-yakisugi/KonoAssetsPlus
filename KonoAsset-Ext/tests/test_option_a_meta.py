"""Option A 静的JSONメタ情報 (meta: { source, price, currency, capturedAt }) の単体テスト."""

from __future__ import annotations

import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from backend.backup_manager import BackupManager
from backend.booth_importer import handle_booth_auto_capture
from backend.config import PluginConfig
from backend.hash_index import SidecarDB
from backend.kap_plus_helpers import normalize_item_meta, parse_price_and_currency
from backend.konoasset_store import KonoAssetStore
from backend.server import AppContext
from backend.vtyle_importer import register_vtyle_items_to_konoasset


def _create_empty_konoasset_dir(root: Path) -> Path:
    meta_dir = root / "metadata"
    meta_dir.mkdir(parents=True, exist_ok=True)
    for fname in ("avatars.json", "avatarWearables.json", "worldObjects.json", "otherAssets.json"):
        (meta_dir / fname).write_text(
            json.dumps({"version": 3, "data": []}, ensure_ascii=False),
            encoding="utf-8",
        )
    (root / "data").mkdir(parents=True, exist_ok=True)
    return root


class TestOptionAMeta(unittest.TestCase):
    def setUp(self) -> None:
        self._env_tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._env_tmp.cleanup)
        self.enterContext(
            patch.dict(os.environ, {"LOCALAPPDATA": str(Path(self._env_tmp.name) / "localappdata")})
        )

    def test_parse_price_and_currency(self) -> None:
        self.assertEqual(parse_price_and_currency("¥ 1,500"), (1500, "JPY"))
        self.assertEqual(parse_price_and_currency("$12.50"), (12.5, "USD"))
        self.assertEqual(parse_price_and_currency("無料"), (0, "JPY"))
        self.assertEqual(parse_price_and_currency("Free"), (0, "JPY"))
        self.assertEqual(parse_price_and_currency(""), (None, None))
        self.assertEqual(parse_price_and_currency(-100), (None, None))

    def test_normalize_item_meta(self) -> None:
        res = normalize_item_meta(
            {"source": "BOOTH", "price": 1500, "currency": "jpy", "capturedAt": "2026-12-21T01:00:00Z"}
        )
        self.assertEqual(
            res,
            {
                "source": "booth",
                "price": 1500,
                "currency": "JPY",
                "capturedAt": "2026-12-21T01:00:00Z",
            },
        )
        # Fallback price parsing
        fb = normalize_item_meta(None, fallback_source="booth", fallback_price="¥2,000")
        self.assertIsNotNone(fb)
        assert fb is not None
        self.assertEqual(fb["source"], "booth")
        self.assertEqual(fb["price"], 2000)
        self.assertEqual(fb["currency"], "JPY")
        self.assertTrue(fb["capturedAt"].endswith("Z"))
        # Completely empty -> None
        self.assertIsNone(normalize_item_meta(None))

    def test_booth_vtyle_and_enriched_assets_meta(self) -> None:
        # 自動登録成功時のメタデータを検証するため、実機の起動状態から切り離す。
        self.enterContext(patch("backend.konoasset_store.is_konoasset_running", return_value=False))
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            data_dir = _create_empty_konoasset_dir(root / "konoasset")
            plugin_dir = root / "plugin"
            plugin_dir.mkdir(parents=True, exist_ok=True)
            plus_local = Path(os.environ["LOCALAPPDATA"]) / "dev.konoassets.plus.app"
            plus_local.mkdir(parents=True, exist_ok=True)
            lib_uuid = "11111111-1111-4111-8111-111111111199"
            (data_dir / ".konoasset-plus.uuid").write_text(lib_uuid, encoding="utf-8")
            (plus_local / "preference.json").write_text(
                json.dumps({"data": {"dataDirPath": str(data_dir)}}),
                encoding="utf-8",
            )
            (plus_local / "private-library.txt").write_text(str(data_dir), encoding="utf-8")
            (plus_local / "library-selection.json").write_text(
                json.dumps({"path": str(data_dir), "shared": False, "uuid": lib_uuid, "ancestors": []}),
                encoding="utf-8",
            )
            cfg = PluginConfig(
                konoasset_data_dir=str(data_dir),
                plugin_data_dir=str(plugin_dir),
                watch_dirs=[],
            )
            config_file = plugin_dir / "config.json"
            cfg.save(config_file)
            ext_dir = Path(__file__).resolve().parent.parent / "extension"
            ctx = AppContext(config_file, ext_dir)
            db = ctx.db
            store = ctx.store

            # 1) BOOTH auto-capture with explicit Option A meta
            cap = handle_booth_auto_capture(
                db=db,
                store=store,
                items=[
                    {
                        "boothItemId": 123456,
                        "url": "https://testshop.booth.pm/items/123456",
                        "title": "Sample Outfit",
                        "creator": "TestCreator",
                        "price": "¥ 1,500",
                        "purchased": True,
                        "meta": {
                            "source": "booth",
                            "price": 1500,
                            "currency": "JPY",
                            "capturedAt": "2026-12-21T01:00:00Z",
                        },
                    }
                ],
                auto_register_purchased=True,
                fetch_missing_meta=False,
            )
            self.assertEqual(cap["autoRegistered"]["registeredCount"], 1)
            booth_asset_id = cap["autoRegistered"]["added"][0]["id"]
            booth_extra = db.get_asset_extra(booth_asset_id)
            assert booth_extra is not None
            self.assertEqual(booth_extra["meta"]["price"], 1500)
            self.assertEqual(booth_extra["meta"]["currency"], "JPY")
            self.assertEqual(booth_extra["meta"]["source"], "booth")

            # 2) VTYLE registration with Option A meta
            vtyle_res = register_vtyle_items_to_konoasset(
                db=db,
                store=store,
                items=[
                    {
                        "productId": "abc123",
                        "url": "https://shop.vtyle.com/products/abc123",
                        "title": "VTYLE Jacket",
                        "creator": "VTYLE Creator",
                        "meta": {
                            "source": "vtyle",
                            "price": 24.5,
                            "currency": "USD",
                            "capturedAt": "2026-12-21T02:00:00Z",
                        },
                    }
                ],
            )
            self.assertEqual(vtyle_res["registeredCount"], 1)
            vtyle_asset_id = vtyle_res["added"][0]["id"]

            # 3) BridgeContext.list_enriched_assets exposes top-level asset["meta"]
            enriched = {a["id"]: a for a in ctx.list_enriched_assets()}
            self.assertEqual(
                enriched[booth_asset_id]["meta"],
                {
                    "source": "booth",
                    "price": 1500,
                    "currency": "JPY",
                    "capturedAt": "2026-12-21T01:00:00Z",
                },
            )
            self.assertEqual(
                enriched[vtyle_asset_id]["meta"],
                {
                    "source": "vtyle",
                    "price": 24.5,
                    "currency": "USD",
                    "capturedAt": "2026-12-21T02:00:00Z",
                },
            )


if __name__ == "__main__":
    unittest.main()
