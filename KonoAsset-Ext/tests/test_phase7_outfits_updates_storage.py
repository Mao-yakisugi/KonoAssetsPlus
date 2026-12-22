"""Phase 7 テスト: コーデ管理・BOOTHアップデートチェッカー・容量見える化＆ポリゴン数抽出."""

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

from backend.backup_manager import BackupManager
from backend.config import PluginConfig
from backend.hash_index import SidecarDB
from backend.konoasset_store import KonoAssetStore
from backend.outfit_manager import build_outfit_credits, send_outfit_to_unity
from backend.server import create_server
from backend.storage_analyzer import analyze_storage
from backend.update_checker import check_booth_updates, extract_specs_from_text


def _seed_konoasset_data(root: Path) -> None:
    meta = root / "metadata"
    meta.mkdir(parents=True, exist_ok=True)
    (meta / "avatars.json").write_text(
        json.dumps(
            {
                "version": 3,
                "data": [
                    {
                        "id": "av-kipfel",
                        "description": {
                            "name": "キプフェル",
                            "creator": "むかご",
                            "imageFilename": None,
                            "tags": [],
                            "memo": "https://mukago.booth.pm/items/5813187",
                            "boothItemId": 5813187,
                            "dependencies": [],
                            "createdAt": 1700000000000,
                            "publishedAt": None,
                        },
                    }
                ],
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    (meta / "avatarWearables.json").write_text(
        json.dumps(
            {
                "version": 3,
                "data": [
                    {
                        "id": "wear-coat",
                        "description": {
                            "name": "冬用コートセット",
                            "creator": "ShopWinter",
                            "imageFilename": None,
                            "tags": ["衣装"],
                            "memo": "https://shopwinter.booth.pm/items/7000001",
                            "boothItemId": 7000001,
                            "dependencies": [],
                            "createdAt": 1700000000000,
                            "publishedAt": None,
                        },
                        "category": "衣装・アウター",
                        "supportedAvatars": ["キプフェル", "まめひなた"],
                    },
                    {
                        "id": "wear-shoes",
                        "description": {
                            "name": "ブーツ",
                            "creator": "ShopShoes",
                            "imageFilename": None,
                            "tags": ["靴"],
                            "memo": "",
                            "boothItemId": 7000002,
                            "dependencies": [],
                            "createdAt": 1700000000000,
                            "publishedAt": None,
                        },
                        "category": "衣装・靴",
                        "supportedAvatars": ["キプフェル"],
                    },
                ],
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    for fname in ("worldObjects.json", "otherAssets.json"):
        (meta / fname).write_text(json.dumps({"version": 3, "data": []}), encoding="utf-8")

    # アセット実体ファイル（展開済み / _originals / PSD / 重複テスト用）
    d1 = root / "data" / "wear-coat"
    (d1 / "_originals").mkdir(parents=True, exist_ok=True)
    (d1 / "coat.unitypackage").write_bytes(b"U" * 4096)
    (d1 / "texture.psd").write_bytes(b"P" * 2048)
    (d1 / "_originals" / "coat_orig.zip").write_bytes(b"Z" * 8192)

    d2 = root / "data" / "wear-shoes"
    d2.mkdir(parents=True, exist_ok=True)
    (d2 / "boots.unitypackage").write_bytes(b"U" * 4096)  # coat.unitypackage と同一内容で重複検知テスト


class TestPhase7(unittest.TestCase):
    def test_extract_specs_from_text(self) -> None:
        s1 = extract_specs_from_text("【商品詳細】ポリゴン数：24,800 / マテリアル数: 3 / lilToon対応")
        self.assertEqual(s1["polygon_count"], "24,800")
        self.assertEqual(s1["material_count"], "3")

        s2 = extract_specs_from_text("Triangles: 12345 / 2 materials")
        self.assertEqual(s2["polygon_count"], "12,345")
        self.assertEqual(s2["material_count"], "2")

        s3 = extract_specs_from_text("ポリゴン数の記載なしショップ")
        self.assertEqual(s3["polygon_count"], "")
        self.assertEqual(s3["material_count"], "")

    def test_outfit_credits_and_unity_batch_send(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            ka_dir = tmp_path / "konoasset"
            _seed_konoasset_data(ka_dir)
            unity_proj = tmp_path / "MyUnityProj"
            (unity_proj / "Assets").mkdir(parents=True, exist_ok=True)

            db = SidecarDB(tmp_path / "sidecar.sqlite3")
            bm = BackupManager(konoasset_data_dir=ka_dir, backups_dir=tmp_path / "backups")
            store = KonoAssetStore(data_dir=ka_dir, backup_manager=bm)
            db.upsert_license(
                "wear-coat",
                {"allow_modify": "ok", "allow_commercial": "ng", "require_credit": "required"},
            )
            outfit = db.upsert_outfit(
                outfit_id="outfit-winter",
                name="冬コーデ",
                avatar_id="av-kipfel",
                asset_ids=["wear-coat", "wear-shoes"],
                notes="寒い日用",
            )

            all_assets = store.list_all_assets()
            licenses = db.list_licenses()
            for a in all_assets:
                a["license"] = licenses.get(a["id"])
                a["extra"] = {}

            credits = build_outfit_credits(outfit, all_assets)
            self.assertEqual(credits["itemCount"], 3)
            self.assertIn("クレジット必須", credits["markdown"])
            self.assertIn("商用NG", credits["markdown"])
            self.assertEqual(len(credits["warnings"]), 1)

            sent = send_outfit_to_unity(
                outfit=outfit,
                all_assets=all_assets,
                store=store,
                db=db,
                project_name="MyUnityProj",
                project_path=str(unity_proj),
            )
            self.assertEqual(sent["copiedFilesCount"], 2)
            self.assertTrue(Path(sent["memoPath"]).exists())
            self.assertIn("冬用コートセット", Path(sent["memoPath"]).read_text(encoding="utf-8"))

    def test_update_checker_detects_change_and_extracts_specs(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            ka_dir = tmp_path / "konoasset"
            _seed_konoasset_data(ka_dir)
            db = SidecarDB(tmp_path / "sidecar.sqlite3")
            bm = BackupManager(konoasset_data_dir=ka_dir, backups_dir=tmp_path / "backups")
            store = KonoAssetStore(data_dir=ka_dir, backup_manager=bm)

            snap_v1 = {
                "booth_item_id": 7000001,
                "title": "冬用コートセット v1.0",
                "price": "¥1,500",
                "description": "ポリゴン数: 18,500 / マテリアル数: 2",
                "variations_summary": "通常版:1500:available",
                "signature": "sig-v1",
                "specs": extract_specs_from_text("ポリゴン数: 18,500 / マテリアル数: 2"),
            }
            r1 = check_booth_updates(store, db, booth_item_ids=[7000001], delay_sec=0, fetcher=lambda _: snap_v1)
            self.assertEqual(r1["checkedCount"], 1)
            self.assertEqual(r1["updatesFoundCount"], 0)
            self.assertEqual(r1["specsExtractedCount"], 1)

            ext = db.get_asset_extra("wear-coat")
            self.assertIsNotNone(ext)
            self.assertEqual(ext["polygon_count"], "18,500")
            self.assertEqual(ext["material_count"], "2")

            snap_v2 = dict(snap_v1, title="冬用コートセット v1.2", signature="sig-v2")
            r2 = check_booth_updates(store, db, booth_item_ids=[7000001], delay_sec=0, fetcher=lambda _: snap_v2)
            self.assertEqual(r2["updatesFoundCount"], 1)
            self.assertTrue(db.get_update_check(7000001)["has_update"])

            self.assertTrue(db.dismiss_update_flag(7000001))
            self.assertFalse(db.get_update_check(7000001)["has_update"])

    def test_storage_analyzer_and_http_endpoints(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            ka_dir = tmp_path / "konoasset"
            _seed_konoasset_data(ka_dir)

            cfg_file = tmp_path / "plugin_data" / "config.json"
            cfg = PluginConfig(
                konoasset_data_dir=str(ka_dir),
                plugin_data_dir=str(tmp_path / "plugin_data"),
                port=0,
            )
            cfg.save(cfg_file)

            ext_dir = Path(__file__).resolve().parent.parent / "extension"
            self.enterContext(isolated_settings(tmp_path))
            server, ctx = create_server(config_file=cfg_file, extension_dir=ext_dir, host="127.0.0.1", port=0)
            port = server.server_address[1]
            t = threading.Thread(target=server.serve_forever, daemon=True)
            t.start()
            base = f"http://127.0.0.1:{port}"
            try:
                ctx.db.scan_konoasset_data_dir(ka_dir)
                ctx.db.upsert_asset_extra("wear-coat", {"polygon_count": "18,500", "spec_notes": "lilToon"})

                _http_json = client(ctx)
                st, storage = _http_json(f"{base}/api/storage/analyze")
                self.assertEqual(st, 200)
                self.assertEqual(storage["extractedBytes"], 4096 + 2048 + 4096)
                self.assertEqual(storage["originalsBytes"], 8192)
                self.assertEqual(storage["psdBytes"], 2048)
                self.assertEqual(storage["duplicateSavingsBytes"], 4096)
                self.assertEqual(storage["topAssets"][0]["assetId"], "wear-coat")
                self.assertEqual(storage["topAssets"][0]["polygonCount"], "18,500")

                # Outfits HTTP CRUD + credits
                st, created = _http_json(
                    f"{base}/api/outfits",
                    method="POST",
                    body={"name": "テストコーデ", "avatarId": "av-kipfel", "assetIds": ["wear-coat"]},
                )
                self.assertEqual(st, 200)
                oid = created["id"]

                st, cr = _http_json(f"{base}/api/outfits/{oid}/credits")
                self.assertEqual(st, 200)
                self.assertIn("冬用コートセット", cr["markdown"])

                st, deleted = _http_json(f"{base}/api/outfits/{oid}/delete", method="POST", body={})
                self.assertEqual(st, 200)
                self.assertEqual(deleted["deletedOutfitId"], oid)
            finally:
                server.shutdown()
                server.server_close()


if __name__ == "__main__":
    unittest.main()
