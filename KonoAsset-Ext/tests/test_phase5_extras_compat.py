"""Phase 5 テスト: 発売日/購入日・ショップ付きBOOTH URL・情報カード・アバター互換検索・手動フィット優先ルール."""

from __future__ import annotations

import json
import tempfile
import threading
import unittest
from pathlib import Path
if __package__:
    from .review_http import client, isolated_settings
else:
    from review_http import client, isolated_settings

from backend.config import PluginConfig
from backend.hash_index import SidecarDB
from backend.server import create_server
from backend.shared_bodies import find_compatible_assets, suggest_avatar_compat_tags


class Phase5ExtrasCompatTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.kono_dir = self.root / "konoasset"
        self.meta_dir = self.kono_dir / "metadata"
        self.meta_dir.mkdir(parents=True)
        (self.kono_dir / "data").mkdir(parents=True)

        avatars = {
            "version": 3,
            "data": [
                {
                    "id": "av-milltina",
                    "description": {
                        "name": "Milltina",
                        "creator": "ShopM",
                        "imageFilename": None,
                        "tags": [],
                        "memo": "",
                        "boothItemId": 10001,
                        "dependencies": [],
                        "createdAt": 1700000000000,
                        "publishedAt": None,
                    },
                },
                {
                    "id": "av-lucifer",
                    "description": {
                        "name": "ルキフェル",
                        "creator": "なっふな堂",
                        "imageFilename": None,
                        "tags": [],
                        "memo": "",
                        "boothItemId": 10002,
                        "dependencies": [],
                        "createdAt": 1700000000000,
                        "publishedAt": None,
                    },
                },
            ],
        }
        wearables = {
            "version": 3,
            "data": [
                {
                    "id": "w-mill-dress",
                    "description": {
                        "name": "Milltina専用ドレス",
                        "creator": "ShopA",
                        "imageFilename": None,
                        "tags": ["衣装"],
                        "memo": "BOOTH: https://shopa.booth.pm/items/555001",
                        "boothItemId": 555001,
                        "dependencies": [],
                        "createdAt": 1700000000000,
                        "publishedAt": None,
                    },
                    "category": "衣装・ドレス",
                    "supportedAvatars": ["Milltina"],
                },
                {
                    "id": "w-mill-hair",
                    "description": {
                        "name": "汎用ロングヘア（Milltina対応あり）",
                        "creator": "ShopB",
                        "imageFilename": None,
                        "tags": ["髪型"],
                        "memo": "",
                        "boothItemId": 555002,
                        "dependencies": [],
                        "createdAt": 1700000000000,
                        "publishedAt": None,
                    },
                    "category": "髪型",
                    "supportedAvatars": ["Milltina"],
                },
                {
                    "id": "w-earring",
                    "description": {
                        "name": "汎用シルバーイヤリング",
                        "creator": "ShopC",
                        "imageFilename": None,
                        "tags": ["アクセ"],
                        "memo": "",
                        "boothItemId": 555003,
                        "dependencies": [],
                        "createdAt": 1700000000000,
                        "publishedAt": None,
                    },
                    "category": "アクセサリー",
                    "supportedAvatars": [],
                },
                {
                    "id": "w-maru-outfit",
                    "description": {
                        "name": "MARUBODY対応カジュアル服",
                        "creator": "ShopD",
                        "imageFilename": None,
                        "tags": ["素体:まるぼでぃ(MARUBODY)"],
                        "memo": "",
                        "boothItemId": 555004,
                        "dependencies": [],
                        "createdAt": 1700000000000,
                        "publishedAt": None,
                    },
                    "category": "衣装",
                    "supportedAvatars": ["イェーナ"],
                },
            ],
        }
        (self.meta_dir / "avatars.json").write_text(
            json.dumps(avatars, ensure_ascii=False), encoding="utf-8"
        )
        (self.meta_dir / "avatarWearables.json").write_text(
            json.dumps(wearables, ensure_ascii=False), encoding="utf-8"
        )
        for fname in ("worldObjects.json", "otherAssets.json"):
            (self.meta_dir / fname).write_text(
                json.dumps({"version": 3, "data": []}, ensure_ascii=False), encoding="utf-8"
            )

        self.plugin_dir = self.root / "plugin_data"
        self.cfg_path = self.plugin_dir / "config.json"
        cfg = PluginConfig(
            konoasset_data_dir=str(self.kono_dir),
            plugin_data_dir=str(self.plugin_dir),
        )
        cfg.save(self.cfg_path)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_asset_extras_partial_update_and_shop_url(self) -> None:
        db = SidecarDB(self.plugin_dir / "sidecar.db")
        first = db.upsert_asset_extra(
            "w-mill-dress",
            {
                "release_date": "2025-03-01",
                "purchase_date": "2025-03-10",
                "booth_shop_url": "https://shopa.booth.pm/items/555001",
                "manual_fit": False,
            },
        )
        self.assertEqual(first["release_date"], "2025-03-01")
        self.assertEqual(first["booth_shop_url"], "https://shopa.booth.pm/items/555001")

        # 部分更新しても日付やURLが消えないこと
        second = db.upsert_asset_extra("w-mill-dress", {"manual_fit": True})
        self.assertTrue(second["manual_fit"])
        self.assertEqual(second["purchase_date"], "2025-03-10")
        self.assertEqual(second["booth_shop_url"], "https://shopa.booth.pm/items/555001")

    def test_manual_fit_precedence_and_cross_ref_tags(self) -> None:
        self.enterContext(isolated_settings(self.root))
        server, ctx = create_server(
            config_file=self.cfg_path,
            extension_dir=Path(__file__).resolve().parent.parent / "extension",
            host="127.0.0.1",
            port=0,
        )
        port = server.server_address[1]
        th = threading.Thread(target=server.serve_forever, daemon=True)
        th.start()
        try:
            request = client(ctx)

            def _post(path, payload):
                return request(f"http://127.0.0.1:{port}{path}", "POST", payload)[1]

            def _get(path):
                return request(f"http://127.0.0.1:{port}{path}")[1]

            # w-mill-hair は Milltina対応かつ手動フィット、w-earring は手動フィットのみ
            _post("/api/assets/w-mill-hair/extra", {"manual_fit": True})
            _post("/api/assets/w-earring/extra", {"manual_fit": True})

            # includeManualFit=true → ドレス + ヘア + イヤリングの3件
            res_on = _get("/api/assets/av-milltina/compatible?includeManualFit=true")
            ids_on = {i["asset"]["id"] for i in res_on["items"]}
            self.assertEqual(ids_on, {"w-mill-dress", "w-mill-hair", "w-earring"})

            # includeManualFit=false → 互換性優先で w-mill-hair は残る！ w-earring だけ除外
            res_off = _get("/api/assets/av-milltina/compatible?includeManualFit=false")
            ids_off = {i["asset"]["id"] for i in res_off["items"]}
            self.assertEqual(ids_off, {"w-mill-dress", "w-mill-hair"})

            # ルキフェルに相互参照タグ ["Lucifer", "MARUBODY"] を保存 → MARUBODY衣装がヒット
            _post("/api/assets/av-lucifer/extra", {"avatar_compat_tags": ["Lucifer", "MARUBODY"]})
            res_lucifer = _get("/api/assets/av-lucifer/compatible?includeManualFit=false")
            ids_lucifer = {i["asset"]["id"] for i in res_lucifer["items"]}
            self.assertIn("w-maru-outfit", ids_lucifer)

            # ショップ名付きBOOTH URLがmemoから自動抽出されることも確認
            assets_all = _get("/api/assets")["items"]
            dress = next(a for a in assets_all if a["id"] == "w-mill-dress")
            self.assertEqual(dress["extra"]["booth_shop_url"], "https://shopa.booth.pm/items/555001")
        finally:
            server.shutdown()
            server.server_close()

    def test_suggest_avatar_compat_tags_for_shared_body(self) -> None:
        tags = suggest_avatar_compat_tags("ルキフェル")
        self.assertIn("ルキフェル", tags)
        self.assertIn("MARUBODY", tags)
        self.assertIn("イェーナ", tags)


if __name__ == "__main__":
    unittest.main()
