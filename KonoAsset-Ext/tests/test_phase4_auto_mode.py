"""Phase 4 自動テスト: BOOTH自動モード（購入済/未購入・ライブラリ一括）＋細かい階層ジャンル."""

from __future__ import annotations

import json
import shutil
import tempfile
import unittest
from pathlib import Path

from backend.auto_categorizer import DEFAULT_CATEGORY_RULES, suggest_category_for_asset
from backend.backup_manager import BackupManager
from backend.booth_importer import handle_booth_auto_capture
from backend.hash_index import SidecarDB
from backend.konoasset_store import KonoAssetStore


SAMPLE1_DIR = (
    Path(__file__).resolve().parents[2]
    / "KonoAsset-Plus"
    / "src-backend"
    / "test"
    / "example_root_dir"
    / "sample1"
)
if not SAMPLE1_DIR.is_dir():
    raise FileNotFoundError(f"sample1 directory not found: {SAMPLE1_DIR}")


class Phase4AutoModeTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp(prefix="konoasset_ext_p4_"))
        self.kono_dir = self.tmp / "kono_data"
        self.plugin_dir = self.tmp / "plugin_data"
        shutil.copytree(SAMPLE1_DIR, self.kono_dir)
        self.backup_mgr = BackupManager(self.kono_dir, self.plugin_dir / "backups")
        self.store = KonoAssetStore(self.kono_dir, self.backup_mgr)
        self.db = SidecarDB(self.plugin_dir / "sidecar.sqlite3")

    def tearDown(self) -> None:
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_fine_grained_genre_chain_and_avatar_detection(self) -> None:
        asset = {
            "id": "test-kipfel-shoes",
            "assetType": "AvatarWearable",
            "category": "",
            "description": {
                "name": "キプフェル対応の靴 色変えテクスチャ・動くテクスチャ・走ると音が鳴るギミック付き",
                "creator": "ShoesShop",
                "tags": ["VRChat", "足音"],
                "memo": "",
            },
        }
        res = suggest_category_for_asset(asset, self.kono_dir, DEFAULT_CATEGORY_RULES)
        self.assertEqual(res["suggestedCategory"], "衣装・靴")
        self.assertIn("衣装・靴", res["genreChain"])
        self.assertIn("テクスチャ・色変え", res["genreChain"])
        self.assertIn("アニメーション・動くテクスチャ", res["genreChain"])
        self.assertIn("ギミック・音", res["genreChain"])
        self.assertIn("キプフェル", res["detectedAvatars"])

    def test_booth_auto_capture_purchased_vs_wishlist_and_library(self) -> None:
        # 1. 購入済み商品ページを自動モードで開いたケース（即自動登録ON）
        res_purchased = handle_booth_auto_capture(
            db=self.db,
            store=self.store,
            items=[
                {
                    "boothItemId": 8888881,
                    "url": "https://booth.pm/ja/items/8888881",
                    "title": "キプフェル対応の靴 色変え・動くテクスチャ・音が鳴るギミック",
                    "creator": "DemoShop",
                    "purchased": True,
                    "source": "auto_page",
                    "tags": ["キプフェル", "靴"],
                }
            ],
            auto_register_purchased=True,
            allow_if_running=True,
        )
        self.assertEqual(res_purchased["purchasedCount"], 1)
        self.assertEqual(res_purchased["autoRegistered"]["registeredCount"], 1)

        added_info = res_purchased["autoRegistered"]["added"][0]
        self.assertEqual(added_info["category"], "衣装・靴")
        self.assertIn("キプフェル", added_info["detectedAvatars"])

        # KonoAsset純正JSONに正しく書き込まれていること
        saved = json.loads((self.kono_dir / "metadata" / "avatarWearables.json").read_text(encoding="utf-8"))
        new_rec = [a for a in saved["data"] if a["description"].get("boothItemId") == 8888881][0]
        self.assertEqual(new_rec["category"], "衣装・靴")
        self.assertIn("キプフェル", new_rec["supportedAvatars"])
        self.assertIn("genre:ギミック・音", new_rec["description"]["tags"])

        # 2. 未購入商品ページを開いたケース → wishlistに入り、KonoAssetには登録されない
        res_wish = handle_booth_auto_capture(
            db=self.db,
            store=self.store,
            items=[
                {
                    "boothItemId": 8888882,
                    "url": "https://booth.pm/ja/items/8888882",
                    "title": "気になる新作ドレス",
                    "creator": "WishShop",
                    "purchased": False,
                    "source": "auto_page",
                }
            ],
            auto_register_purchased=True,
            capture_unpurchased=True,
            allow_if_running=True,
        )
        self.assertEqual(res_wish["wishlistCount"], 1)
        self.assertIsNone(res_wish["autoRegistered"])

        crawl_items = {i["booth_item_id"]: i for i in self.db.list_booth_crawl_items()}
        self.assertEqual(crawl_items[8888881]["list_type"], "purchased")
        self.assertEqual(crawl_items[8888881]["status"], "registered")
        self.assertEqual(crawl_items[8888882]["list_type"], "wishlist")
        self.assertEqual(crawl_items[8888882]["status"], "fetched")


if __name__ == "__main__":
    unittest.main()
