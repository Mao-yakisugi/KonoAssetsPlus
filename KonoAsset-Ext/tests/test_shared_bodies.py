"""共通素体エンジン（案A）と部位別展開制御のテスト."""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

from backend.auto_categorizer import DEFAULT_CATEGORY_RULES, suggest_category_for_asset
from backend.backup_manager import BackupManager
from backend.booth_importer import handle_booth_auto_capture
from backend.hash_index import SidecarDB
from backend.konoasset_store import KonoAssetStore
from backend.shared_bodies import DEFAULT_SHARED_BODY_GROUPS, SharedBodiesStore


class SharedBodiesTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.kono_dir = self.root / "konoasset"
        self.meta_dir = self.kono_dir / "metadata"
        self.meta_dir.mkdir(parents=True)
        (self.kono_dir / "data").mkdir(parents=True)
        for fname in (
            "avatars.json",
            "avatarWearables.json",
            "worldObjects.json",
            "otherAssets.json",
        ):
            (self.meta_dir / fname).write_text(
                json.dumps({"version": 3, "data": []}, ensure_ascii=False),
                encoding="utf-8",
            )
        self.plugin_dir = self.root / "plugin_data"
        self.backup = BackupManager(self.kono_dir, self.plugin_dir / "backups")
        self.store = KonoAssetStore(self.kono_dir, self.backup)
        self.db = SidecarDB(self.plugin_dir / "sidecar.db")

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_35_shared_body_groups_loaded(self) -> None:
        auto_expand_groups = [g for g in DEFAULT_SHARED_BODY_GROUPS if g.get("autoExpand")]
        self.assertGreaterEqual(len(auto_expand_groups), 35)

    def test_kipfel_shoes_expands_mamefriends_plan_a(self) -> None:
        asset = {
            "id": "a1",
            "assetType": "AvatarWearable",
            "category": "",
            "description": {
                "name": "キプフェル対応 スニーカー靴（色変え・動くテクスチャ・走ると音が鳴る）",
                "creator": "ShopA",
                "tags": [],
                "memo": "",
            },
        }
        res = suggest_category_for_asset(asset, self.kono_dir, DEFAULT_CATEGORY_RULES)
        self.assertEqual(res["suggestedCategory"], "衣装・靴")
        self.assertEqual(res["compatibilityScope"], "body_shared")
        self.assertIn("キプフェル", res["detectedAvatars"])
        self.assertIn("まめひなた", res["sharedBodyAvatars"])
        self.assertIn("クロンカ", res["sharedBodyAvatars"])
        self.assertIn("まめひなた", res["effectiveAvatars"])
        self.assertIn("素体:まめふれんず", res["sharedBodyTags"])
        self.assertIn("元対応:キプフェル", res["sharedBodyTags"])

    def test_kipfel_expression_set_does_not_expand(self) -> None:
        asset = {
            "id": "a2",
            "assetType": "AvatarWearable",
            "category": "",
            "description": {
                "name": "キプフェル専用 表情セット 20種（FaceEmo対応）",
                "creator": "ShopB",
                "tags": ["表情"],
                "memo": "",
            },
        }
        res = suggest_category_for_asset(asset, self.kono_dir, DEFAULT_CATEGORY_RULES)
        self.assertEqual(res["suggestedCategory"], "表情・フェイストラッキング")
        self.assertEqual(res["compatibilityScope"], "head_only")
        self.assertEqual(res["detectedAvatars"], ["キプフェル"])
        self.assertEqual(res["sharedBodyAvatars"], [])
        self.assertEqual(res["effectiveAvatars"], ["キプフェル"])
        self.assertEqual(res["sharedBodyTags"], [])

    def test_hat_flags_head_adjust_without_auto_expand(self) -> None:
        asset = {
            "id": "a3",
            "assetType": "AvatarWearable",
            "category": "",
            "description": {
                "name": "キプフェル対応 ベレー帽（帽子アクセ）",
                "creator": "ShopC",
                "tags": [],
                "memo": "",
            },
        }
        res = suggest_category_for_asset(asset, self.kono_dir, DEFAULT_CATEGORY_RULES)
        self.assertEqual(res["compatibilityScope"], "head_adjust")
        self.assertEqual(res["sharedBodyAvatars"], [])

    def test_marubody_expands_with_version_caution(self) -> None:
        asset = {
            "id": "a4",
            "assetType": "AvatarWearable",
            "category": "",
            "description": {
                "name": "イェーナ対応 メイドドレス衣装",
                "creator": "ShopD",
                "tags": [],
                "memo": "",
            },
        }
        res = suggest_category_for_asset(asset, self.kono_dir, DEFAULT_CATEGORY_RULES)
        self.assertEqual(res["compatibilityScope"], "body_shared")
        self.assertIn("ネミア", res["sharedBodyAvatars"])
        self.assertIn("リセ", res["sharedBodyAvatars"])
        self.assertIn("素体:まるぼでぃ(MARUBODY)", res["sharedBodyTags"])
        self.assertTrue(any("v1.0/v2.0" in c for c in res["cautions"]))

    def test_komado_similar_proportion_not_auto_expanded(self) -> None:
        asset = {
            "id": "a5",
            "assetType": "AvatarWearable",
            "category": "",
            "description": {
                "name": "カリン対応 ビキニ水着",
                "creator": "ShopE",
                "tags": [],
                "memo": "",
            },
        }
        res = suggest_category_for_asset(asset, self.kono_dir, DEFAULT_CATEGORY_RULES)
        self.assertEqual(res["detectedAvatars"], ["カリン"])
        self.assertEqual(res["sharedBodyAvatars"], [])
        self.assertTrue(any("近似体型" in c for c in res["cautions"]))

    def test_booth_auto_register_writes_plan_a_shared_bodies(self) -> None:
        res = handle_booth_auto_capture(
            db=self.db,
            store=self.store,
            items=[
                {
                    "boothItemId": 888001,
                    "url": "https://booth.pm/ja/items/888001",
                    "title": "キプフェル対応 レースアップブーツ",
                    "creator": "ShoeShop",
                    "purchased": True,
                }
            ],
            auto_register_purchased=True,
            allow_if_running=True,
        )
        self.assertEqual(res["autoRegistered"]["registeredCount"], 1)
        wearables = self.store.load_raw("AvatarWearable")["data"]
        self.assertEqual(len(wearables), 1)
        item = wearables[0]
        self.assertEqual(item["category"], "衣装・靴")
        self.assertIn("キプフェル", item["supportedAvatars"])
        self.assertIn("まめひなた", item["supportedAvatars"])
        self.assertIn("素体:まめふれんず", item["description"]["tags"])
        self.assertIn("元対応:キプフェル", item["description"]["tags"])

    def test_shared_bodies_store_roundtrip(self) -> None:
        sb_store = SharedBodiesStore(self.plugin_dir / "shared_bodies.json")
        custom = [
            {
                "name": "オリジナル共通素体",
                "autoExpand": True,
                "members": ["子A", "子B"],
            }
        ]
        saved = sb_store.save(custom)
        self.assertEqual(len(saved), 1)
        loaded = sb_store.load()
        self.assertEqual(loaded[0]["members"][0]["name"], "子A")
        reset = sb_store.reset()
        self.assertGreaterEqual(len(reset), 36)


if __name__ == "__main__":
    unittest.main()
