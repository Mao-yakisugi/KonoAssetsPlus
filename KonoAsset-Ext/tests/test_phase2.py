"""Phase 2 自動テスト: BOOTH一括取り込み・ライセンス管理・全アセット一覧."""

from __future__ import annotations

import json
import shutil
import tempfile
import unittest
from pathlib import Path

from backend.backup_manager import BackupManager
from backend.booth_importer import (
    enrich_crawl_list_with_konoasset,
    fetch_crawl_items_meta,
    parse_booth_urls,
    register_booth_items_to_konoasset,
)
from backend.hash_index import SidecarDB
from backend.konoasset_store import KonoAssetStore
from backend.license_manager import save_licenses_bulk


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


class Phase2Tests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp(prefix="konoasset_ext_p2_"))
        self.kono_dir = self.tmp / "kono_data"
        self.plugin_dir = self.tmp / "plugin_data"
        shutil.copytree(SAMPLE1_DIR, self.kono_dir)
        self.backup_mgr = BackupManager(self.kono_dir, self.plugin_dir / "backups")
        self.store = KonoAssetStore(self.kono_dir, self.backup_mgr)
        self.db = SidecarDB(self.plugin_dir / "sidecar.sqlite3")

    def tearDown(self) -> None:
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_parse_booth_urls(self) -> None:
        raw = """
        https://booth.pm/ja/items/6641548
        https://silolab.booth.pm/items/6641548?ref=test
        https://example.booth.pm/items/1234567
        9876543
        not a booth url
        """
        parsed = parse_booth_urls(raw)
        self.assertEqual([p[0] for p in parsed], [6641548, 1234567, 9876543])

    def test_booth_crawl_fetch_and_register(self) -> None:
        # 6641548 は sample1 に既に登録済み、7777777 は未登録
        self.db.add_booth_crawl_item(6641548, "https://booth.pm/ja/items/6641548")
        self.db.add_booth_crawl_item(7777777, "https://booth.pm/ja/items/7777777")

        def mock_fetcher(bid: int):
            return {
                "booth_item_id": bid,
                "title": f"モック衣装 {bid}",
                "creator": "テストショップ",
                "category_hint": "衣装",
                "price": "¥ 1,500",
                "thumbnail_url": "",
            }

        fetch_res = fetch_crawl_items_meta(self.db, delay_sec=0.0, fetcher=mock_fetcher)
        self.assertEqual(fetch_res["fetchedCount"], 2)
        self.assertEqual(fetch_res["errorCount"], 0)

        enriched = enrich_crawl_list_with_konoasset(self.db.list_booth_crawl_items(), self.store)
        by_id = {e["booth_item_id"]: e for e in enriched}
        self.assertTrue(by_id[6641548]["alreadyInKonoAsset"])
        self.assertFalse(by_id[7777777]["alreadyInKonoAsset"])

        # 一括登録（既登録の6641548はスキップされ、7777777だけ新規登録されること）
        reg_res = register_booth_items_to_konoasset(
            db=self.db,
            store=self.store,
            booth_item_ids=[6641548, 7777777],
            asset_type="AvatarWearable",
            default_category="",
            default_tags=["巡回登録"],
            skip_existing=True,
            allow_if_running=True,
        )
        self.assertEqual(reg_res["registeredCount"], 1)
        self.assertEqual(reg_res["skippedExistingCount"], 1)
        self.assertIsNotNone(reg_res["backup"])

        new_uuid = reg_res["added"][0]["id"]
        self.assertTrue((self.kono_dir / "data" / new_uuid).is_dir())

        saved = json.loads((self.kono_dir / "metadata" / "avatarWearables.json").read_text(encoding="utf-8"))
        self.assertEqual(len(saved["data"]), 2)
        new_item = [a for a in saved["data"] if a["id"] == new_uuid][0]
        self.assertEqual(new_item["description"]["name"], "モック衣装 7777777")
        self.assertEqual(new_item["description"]["boothItemId"], 7777777)
        self.assertEqual(new_item["category"], "衣装")
        self.assertEqual(set(new_item.keys()), {"id", "description", "category", "supportedAvatars"})

    def test_license_sidecar_and_optional_tag_sync(self) -> None:
        asset_id = "2bde4d66-1843-4250-b929-157f947f5751"

        # まずはサイドカーのみ保存（KonoAsset JSONは触らない）
        res1 = save_licenses_bulk(
            db=self.db,
            store=self.store,
            asset_ids=[asset_id],
            license_payload={
                "allow_modify": "ok",
                "allow_redistribute": "ng",
                "allow_commercial": "ng",
                "require_credit": "optional",
                "license_url": "https://www.vn3.org/",
                "notes": "個人改変OK",
            },
            sync_to_konoasset_tags=False,
            allow_if_running=True,
        )
        self.assertEqual(res1["savedCount"], 1)
        self.assertEqual(res1["syncedTagCount"], 0)
        self.assertIsNone(res1["backup"])

        # 次にタグ同期ONで再保存
        res2 = save_licenses_bulk(
            db=self.db,
            store=self.store,
            asset_ids=[asset_id],
            license_payload={
                "allow_modify": "ok",
                "allow_redistribute": "ng",
                "allow_commercial": "ok",
                "require_credit": "required",
            },
            sync_to_konoasset_tags=True,
            allow_if_running=True,
        )
        self.assertEqual(res2["syncedTagCount"], 1)
        self.assertIsNotNone(res2["backup"])

        saved = json.loads((self.kono_dir / "metadata" / "avatarWearables.json").read_text(encoding="utf-8"))
        tags = saved["data"][0]["description"]["tags"]
        self.assertIn("lic:改変OK", tags)
        self.assertIn("lic:再配布NG", tags)
        self.assertIn("lic:商用OK", tags)
        self.assertIn("lic:クレジット必須", tags)


if __name__ == "__main__":
    unittest.main()
