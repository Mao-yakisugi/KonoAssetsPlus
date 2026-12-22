"""カテゴリ自動分別エンジンの自動テスト."""

from __future__ import annotations

import json
import shutil
import tempfile
import unittest
from pathlib import Path

from backend.auto_categorizer import (
    CategoryRulesStore,
    apply_category_assignments,
    preview_auto_categorize,
)
from backend.backup_manager import BackupManager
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


ID_CLOTH = "11111111-1111-4111-8111-111111111101"
ID_TOOL = "11111111-1111-4111-8111-111111111102"
ID_SYS = "11111111-1111-4111-8111-111111111103"
ID_MAT = "11111111-1111-4111-8111-111111111104"
ID_TEX = "11111111-1111-4111-8111-111111111105"
ID_3D = "11111111-1111-4111-8111-111111111106"


class AutoCategorizerTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp(prefix="konoasset_ext_cat_"))
        self.kono_dir = self.tmp / "kono_data"
        self.plugin_dir = self.tmp / "plugin_data"
        shutil.copytree(SAMPLE1_DIR, self.kono_dir)

        # 6カテゴリそれぞれのテスト用アセットを otherAssets / avatarWearables に仕込む
        other_path = self.kono_dir / "metadata" / "otherAssets.json"
        other_data = {
            "version": 3,
            "data": [
                self._mk_asset(ID_CLOTH, "夏服パーカー対応衣装", []),
                self._mk_asset(ID_TOOL, "アバター軽量化ツール Editor拡張", []),
                self._mk_asset(ID_SYS, "VRChat OSC ペンギミックシステム", []),
                self._mk_asset(ID_MAT, "lilToon 金属マテリアルプリセット", []),
                self._mk_asset(ID_TEX, "瞳アイテクスチャ＆メイクPSDセット", []),
                self._mk_asset(ID_3D, "ファンタジー剣 3Dモデル小物", []),
            ],
        }
        other_path.write_text(json.dumps(other_data, ensure_ascii=False, indent=2), encoding="utf-8")

        # 拡張子ヒントの確認用ファイルも1つ置く
        (self.kono_dir / "data" / ID_3D).mkdir(parents=True, exist_ok=True)
        (self.kono_dir / "data" / ID_3D / "sword.fbx").write_bytes(b"fbx")

        self.backup_mgr = BackupManager(self.kono_dir, self.plugin_dir / "backups")
        self.store = KonoAssetStore(self.kono_dir, self.backup_mgr)
        self.rules_store = CategoryRulesStore(self.plugin_dir / "category_rules.json")

    def tearDown(self) -> None:
        shutil.rmtree(self.tmp, ignore_errors=True)

    @staticmethod
    def _mk_asset(aid: str, name: str, tags: list[str]) -> dict:
        return {
            "id": aid,
            "description": {
                "name": name,
                "creator": "TestCreator",
                "imageFilename": None,
                "tags": tags,
                "memo": None,
                "boothItemId": None,
                "dependencies": [],
                "createdAt": 1743606000000,
                "publishedAt": None,
            },
            "category": "",
        }

    def test_preview_classifies_six_core_categories(self) -> None:
        rules = self.rules_store.load()
        preview = preview_auto_categorize(self.store, rules, only_unclassified=True)
        by_id = {item["assetId"]: item for item in preview["items"]}

        self.assertEqual(by_id[ID_CLOTH]["suggestedCategory"], "衣装")
        self.assertEqual(by_id[ID_TOOL]["suggestedCategory"], "ツール")
        self.assertEqual(by_id[ID_SYS]["suggestedCategory"], "システム")
        self.assertEqual(by_id[ID_MAT]["suggestedCategory"], "マテリアル")
        self.assertEqual(by_id[ID_TEX]["suggestedCategory"], "テクスチャ・メイク")
        self.assertEqual(by_id[ID_3D]["suggestedCategory"], "3Dモデル")
        self.assertTrue(len(by_id[ID_3D]["matchedReasons"]) >= 1)

    def test_apply_assignments_with_backup_and_custom_rules(self) -> None:
        # カスタムルール保存・読込テスト
        custom = self.rules_store.save(
            [{"category": "カスタム枠", "keywords": ["パーカー"], "extensions": []}]
        )
        self.assertEqual(custom[0]["category"], "カスタム枠")

        preview = preview_auto_categorize(self.store, self.rules_store.load(), only_unclassified=True)
        cloth = [i for i in preview["items"] if i["assetId"] == ID_CLOTH][0]
        self.assertEqual(cloth["suggestedCategory"], "カスタム枠")

        # 一括適用
        res = apply_category_assignments(
            self.store,
            [{"assetId": ID_CLOTH, "category": "衣装"}, {"assetId": ID_TOOL, "category": "ツール"}],
            allow_if_running=True,
        )
        self.assertEqual(res["updatedCount"], 2)
        self.assertIsNotNone(res["backup"])

        saved = json.loads((self.kono_dir / "metadata" / "otherAssets.json").read_text(encoding="utf-8"))
        saved_map = {a["id"]: a["category"] for a in saved["data"]}
        self.assertEqual(saved_map[ID_CLOTH], "衣装")
        self.assertEqual(saved_map[ID_TOOL], "ツール")


if __name__ == "__main__":
    unittest.main()
