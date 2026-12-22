"""Comprehensive tests for Box 1-10, R-18 fail-safe, file/PSD redaction, MCP, and REST API /api/v1/*."""

from __future__ import annotations

import json
import os
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.booth_importer import register_booth_items_to_konoasset
from backend.config import PluginConfig
from backend.download_importer import blind_import_downloads_for_external
from backend.server import create_server


def _http_json(url: str, *, method: str = "GET", headers: dict | None = None, body=None):
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req_headers = dict(headers or {})
    if data is not None:
        req_headers.setdefault("Content-Type", "application/json")
    req = Request(url, data=data, headers=req_headers, method=method)
    try:
        with urlopen(req, timeout=10) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except HTTPError as err:
        raw = err.read().decode("utf-8", errors="replace")
        try:
            parsed = json.loads(raw)
        except Exception:
            parsed = {"raw": raw}
        return err.code, parsed


AV_ID = "00000000-0000-4000-8000-000000000001"
CLOTH_NORMAL_ID = "00000000-0000-4000-8000-000000000002"
CLOTH_R18_ID = "00000000-0000-4000-8000-000000000003"
CLOTH_BOXHIDDEN_ID = "00000000-0000-4000-8000-000000000004"


class BoxesR18AndApiV1Tests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        base = Path(self.tmp.name)
        self.kono_dir = base / "konoasset_data"
        self.plugin_dir = base / "plugin_data"
        (self.kono_dir / "metadata").mkdir(parents=True, exist_ok=True)
        (self.kono_dir / "data").mkdir(parents=True, exist_ok=True)
        (self.kono_dir / "images").mkdir(parents=True, exist_ok=True)

        # Seed sample metadata (normal avatar + normal outfit + R-18 outfit + memo with PSD path)
        avatars = {
            "version": 3,
            "data": [
                {
                    "id": AV_ID,
                    "description": {
                        "name": "Shino Avatar",
                        "creator": "StudioA",
                        "imageFilename": "secret_thumb_001.png",
                        "tags": ["Avatar", "Kawaii"],
                        "memo": r"Texture at C:\Users\demo\secret_body.psd and model.fbx",
                        "boothItemId": 10001,
                        "dependencies": [],
                        "createdAt": 1700000000000,
                        "publishedAt": None,
                    },
                }
            ],
        }
        wearables = {
            "version": 3,
            "data": [
                {
                    "id": CLOTH_NORMAL_ID,
                    "category": "衣装",
                    "supportedAvatars": ["Shino Avatar"],
                    "description": {
                        "name": "Casual Hoodie",
                        "creator": "ShopNormal",
                        "imageFilename": "hoodie_cover.png",
                        "tags": ["Casual"],
                        "memo": "Includes hoodie_master.psd",
                        "boothItemId": 20001,
                        "dependencies": [],
                        "createdAt": 1700000001000,
                        "publishedAt": None,
                    },
                },
                {
                    "id": CLOTH_R18_ID,
                    "category": "衣装",
                    "supportedAvatars": ["Shino Avatar"],
                    "description": {
                        "name": "Secret Lingerie Set",
                        "creator": "ShopAdult",
                        "imageFilename": "lingerie_r18.png",
                        "tags": ["R-18", "Underwear"],
                        "memo": "Adult item with texture_r18.psd",
                        "boothItemId": 30001,
                        "dependencies": [],
                        "createdAt": 1700000002000,
                        "publishedAt": None,
                    },
                },
                {
                    "id": CLOTH_BOXHIDDEN_ID,
                    "category": "衣装",
                    "supportedAvatars": ["Shino Avatar"],
                    "description": {
                        "name": "Swimsuit Private",
                        "creator": "ShopSwim",
                        "imageFilename": "swim.png",
                        "tags": ["Summer"],
                        "memo": "Normal title but placed in R-18 box",
                        "boothItemId": 40001,
                        "dependencies": [],
                        "createdAt": 1700000003000,
                        "publishedAt": None,
                    },
                },
            ],
        }
        (self.kono_dir / "metadata" / "avatars.json").write_text(
            json.dumps(avatars, ensure_ascii=False), encoding="utf-8"
        )
        (self.kono_dir / "metadata" / "avatarWearables.json").write_text(
            json.dumps(wearables, ensure_ascii=False), encoding="utf-8"
        )
        for empty_file in ("worldObjects.json", "otherAssets.json"):
            (self.kono_dir / "metadata" / empty_file).write_text(
                json.dumps({"version": 3, "data": []}), encoding="utf-8"
            )

        self._orig_localappdata = os.environ.get("LOCALAPPDATA")
        os.environ["LOCALAPPDATA"] = str(base)
        # Provide KonoAsset preference.json pointing to the temporary test library
        pref_dir = base / "KonoAsset"
        pref_dir.mkdir(parents=True, exist_ok=True)
        (pref_dir / "preference.json").write_text(
            json.dumps({"dataDirPath": str(self.kono_dir)}, ensure_ascii=False),
            encoding="utf-8",
        )

        self.config_file = self.plugin_dir / "config.json"
        cfg = PluginConfig(
            konoasset_data_dir=str(self.kono_dir),
            plugin_data_dir=str(self.plugin_dir),
            port=0,
            api_token="test-internal-token",
            require_auth_token=True,
        )
        cfg.save(self.config_file)
        self.server, self.ctx = create_server(self.config_file, ROOT / "extension", port=0)
        self.ctx.store.verify_target = lambda _target: None
        self.port = self.server.server_port
        self.base_url = f"http://127.0.0.1:{self.port}"
        self.internal_headers = {"X-KonoAsset-Token": self.ctx.config.api_token}
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.ctx.stop_all_native_plugins()
        if self._orig_localappdata is None:
            os.environ.pop("LOCALAPPDATA", None)
        else:
            os.environ["LOCALAPPDATA"] = self._orig_localappdata
        self.tmp.cleanup()

    def test_1_boxes_crud_multi_assign_move_and_bulk_remove(self) -> None:
        st, data = _http_json(f"{self.base_url}/api/boxes", headers=self.internal_headers)
        self.assertEqual(st, 200)
        self.assertEqual(len(data["boxes"]), 10)
        box10 = next(b for b in data["boxes"] if b["id"] == "box-10")
        self.assertEqual(box10["name"], "R-18")
        self.assertTrue(box10["aiHidden"])
        self.assertTrue(box10["isR18Default"])

        # Rename box-1
        st, upd = _http_json(
            f"{self.base_url}/api/boxes/box-1",
            method="POST",
            headers=self.internal_headers,
            body={"name": "メイン衣装", "icon": "✨"},
        )
        self.assertEqual(st, 200)
        self.assertEqual(upd["box"]["name"], "メイン衣装")
        self.assertEqual(upd["box"]["icon"], "✨")

        # Multi-box assignment for the same asset
        st, res = _http_json(
            f"{self.base_url}/api/assets/{CLOTH_NORMAL_ID}/boxes",
            method="POST",
            headers=self.internal_headers,
            body={"boxIds": ["box-1", "box-2"]},
        )
        self.assertEqual(st, 200)
        self.assertEqual(res["boxIds"], ["box-1", "box-2"])

        # Move CLOTH_NORMAL_ID from box-1 to box-3 (keeps box-2, removes box-1, adds box-3)
        st, mv = _http_json(
            f"{self.base_url}/api/boxes/move",
            method="POST",
            headers=self.internal_headers,
            body={"fromBoxId": "box-1", "toBoxId": "box-3", "assetIds": [CLOTH_NORMAL_ID]},
        )
        self.assertEqual(st, 200)
        self.assertEqual(mv["movedCount"], 1)

        st, snap = _http_json(f"{self.base_url}/api/boxes", headers=self.internal_headers)
        self.assertEqual(st, 200)
        self.assertEqual(sorted(snap["assetBoxMap"][CLOTH_NORMAL_ID]), ["box-2", "box-3"])

        # Bulk add & bulk remove & clear
        _http_json(
            f"{self.base_url}/api/boxes/box-2/assets/add",
            method="POST",
            headers=self.internal_headers,
            body={"assetIds": [AV_ID, CLOTH_NORMAL_ID]},
        )
        st, rm = _http_json(
            f"{self.base_url}/api/boxes/box-2/assets/remove",
            method="POST",
            headers=self.internal_headers,
            body={"assetIds": [AV_ID]},
        )
        self.assertEqual(st, 200)
        self.assertEqual(rm["removedCount"], 1)

        st, clr = _http_json(
            f"{self.base_url}/api/boxes/box-2/clear",
            method="POST",
            headers=self.internal_headers,
            body={},
        )
        self.assertEqual(st, 200)
        self.assertEqual(clr["removedCount"], 1)

    def test_2_r18_failsafe_two_stage_toggle_local_token_and_rest_api_v1(self) -> None:
        # Place Swimsuit Private into R-18 box (box-10)
        _http_json(
            f"{self.base_url}/api/boxes/box-10/assets/add",
            method="POST",
            headers=self.internal_headers,
            body={"assetIds": [CLOTH_BOXHIDDEN_ID]},
        )
        # Create an outfit containing both normal and R-18 wearable
        self.ctx.db.upsert_outfit(
            outfit_id="outfit-mix",
            name="Mixed Coord",
            avatar_id=AV_ID,
            asset_ids=[CLOTH_NORMAL_ID, CLOTH_R18_ID],
            notes=r"See D:\secret\coord.psd",
        )

        # Before enabling MCP: manual r18_import_enabled defaults to True
        st, mcp_st = _http_json(f"{self.base_url}/api/mcp/status", headers=self.internal_headers)
        self.assertEqual(st, 200)
        self.assertTrue(mcp_st["r18ImportEnabled"])
        self.assertEqual(mcp_st["mcpR18Mode"], "off")

        # Turn MCP ON -> R-18 access stays OFF (safe fail-safe)
        st, cfg_res = _http_json(
            f"{self.base_url}/api/mcp/config",
            method="POST",
            headers=self.internal_headers,
            body={"enabled": True},
        )
        self.assertEqual(st, 200)
        std_token = cfg_res["token"]
        std_headers = {"Authorization": f"Bearer {std_token}"}

        # REST API v1 in Safe mode: hides both R-18 tagged and box-10 items
        st, v1_assets = _http_json(f"{self.base_url}/api/v1/assets", headers=std_headers)
        self.assertEqual(st, 200)
        ids = {it["id"] for it in v1_assets["items"]}
        self.assertEqual(ids, {AV_ID, CLOTH_NORMAL_ID})
        self.assertNotIn(CLOTH_R18_ID, ids)
        self.assertNotIn(CLOTH_BOXHIDDEN_ID, ids)

        # Direct get_asset on R-18 returns 404 (existence hidden)
        st, _ = _http_json(f"{self.base_url}/api/v1/assets/{CLOTH_R18_ID}", headers=std_headers)
        self.assertEqual(st, 404)
        st, _ = _http_json(f"{self.base_url}/api/v1/assets/{CLOTH_BOXHIDDEN_ID}", headers=std_headers)
        self.assertEqual(st, 404)

        # File path & PSD redaction check on normal asset detail
        st, av_detail = _http_json(f"{self.base_url}/api/v1/assets/{AV_ID}", headers=std_headers)
        self.assertEqual(st, 200)
        dumped = json.dumps(av_detail, ensure_ascii=False)
        self.assertNotIn("secret_thumb_001.png", dumped)
        self.assertNotIn("secret_body.psd", dumped)
        self.assertNotIn("model.fbx", dumped)
        self.assertNotIn(r"C:\Users", dumped)
        self.assertNotIn("imageFilename", av_detail)

        # Boxes in Safe mode hide box-10
        st, v1_boxes = _http_json(f"{self.base_url}/api/v1/boxes", headers=std_headers)
        self.assertEqual(st, 200)
        self.assertEqual(len(v1_boxes["items"]), 9)
        self.assertNotIn("box-10", {b["id"] for b in v1_boxes["items"]})

        # Outfits & credits strip R-18 asset and scrub PSD path
        st, v1_outfits = _http_json(f"{self.base_url}/api/v1/outfits", headers=std_headers)
        self.assertEqual(st, 200)
        self.assertEqual(v1_outfits["items"][0]["asset_ids"], [CLOTH_NORMAL_ID])
        self.assertNotIn("coord.psd", v1_outfits["items"][0]["notes"])

        # MCP JSON-RPC call also respects Safe mode
        st, mcp_resp = _http_json(
            f"{self.base_url}/mcp",
            method="POST",
            headers=std_headers,
            body={
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": {"name": "konoasset.list_assets", "arguments": {}},
            },
        )
        self.assertEqual(st, 200)
        parsed_mcp = json.loads(mcp_resp["result"]["content"][0]["text"])
        self.assertEqual({it["id"] for it in parsed_mcp["items"]}, {AV_ID, CLOTH_NORMAL_ID})

        # Stage 1: Session R-18 override requires warning ack
        st, bad = _http_json(
            f"{self.base_url}/api/mcp/r18",
            method="POST",
            headers=self.internal_headers,
            body={"mode": "session", "acknowledgedWarning": False},
        )
        self.assertEqual(st, 400)

        st, ok_sess = _http_json(
            f"{self.base_url}/api/mcp/r18",
            method="POST",
            headers=self.internal_headers,
            body={"mode": "session", "acknowledgedWarning": True},
        )
        self.assertEqual(st, 200)
        self.assertEqual(ok_sess["mode"], "session")

        # Now R-18 items are visible via standard token during this session
        st, v1_full = _http_json(f"{self.base_url}/api/v1/assets", headers=std_headers)
        self.assertEqual(len(v1_full["items"]), 4)

        # Toggle MCP OFF -> ON: session override MUST auto-reset to OFF!
        _http_json(
            f"{self.base_url}/api/mcp/config",
            method="POST",
            headers=self.internal_headers,
            body={"enabled": False},
        )
        _http_json(
            f"{self.base_url}/api/mcp/config",
            method="POST",
            headers=self.internal_headers,
            body={"enabled": True},
        )
        st, v1_after_reset = _http_json(f"{self.base_url}/api/v1/assets", headers=std_headers)
        self.assertEqual(len(v1_after_reset["items"]), 2)

        # Stage 2: Persistent R-18 save survives MCP toggle
        st, ok_persist = _http_json(
            f"{self.base_url}/api/mcp/r18",
            method="POST",
            headers=self.internal_headers,
            body={"mode": "persistent", "acknowledgedWarning": True},
        )
        self.assertEqual(st, 200)
        self.assertEqual(ok_persist["mode"], "persistent")
        _http_json(
            f"{self.base_url}/api/mcp/config",
            method="POST",
            headers=self.internal_headers,
            body={"enabled": False},
        )
        _http_json(
            f"{self.base_url}/api/mcp/config",
            method="POST",
            headers=self.internal_headers,
            body={"enabled": True},
        )
        st, v1_persist = _http_json(f"{self.base_url}/api/v1/assets", headers=std_headers)
        self.assertEqual(len(v1_persist["items"]), 4)

        # Reset R-18 mode back to OFF and test 2-token separation (Local-LLM Full Token)
        _http_json(
            f"{self.base_url}/api/mcp/r18",
            method="POST",
            headers=self.internal_headers,
            body={"mode": "off"},
        )
        st, lt_res = _http_json(
            f"{self.base_url}/api/mcp/local-token",
            method="POST",
            headers=self.internal_headers,
            body={"enabled": True, "acknowledgedWarning": True},
        )
        self.assertEqual(st, 200)
        local_headers = {"Authorization": f"Bearer {lt_res['localFullToken']}"}

        # Standard token stays Safe (2 items), while Local-LLM token gets all 4 items
        _, std_check = _http_json(f"{self.base_url}/api/v1/assets", headers=std_headers)
        _, loc_check = _http_json(f"{self.base_url}/api/v1/assets", headers=local_headers)
        self.assertEqual(len(std_check["items"]), 2)
        self.assertEqual(len(loc_check["items"]), 4)

    def test_3_booth_adult_auto_box_and_blind_download_import(self) -> None:
        # 1) BOOTH registration with is_adult=True auto-assigns to box-10 (R-18)
        self.ctx.db.upsert_booth_auto_capture(
            booth_item_id=999001,
            url="https://demo.booth.pm/items/999001",
            title="Innocent Title Adult Item",
            creator="CreatorX",
            list_type="purchased",
            is_adult=True,
        )
        reg = register_booth_items_to_konoasset(
            db=self.ctx.db,
            store=self.ctx.store,
            booth_item_ids=[999001],
            allow_if_running=True,
        )
        self.assertEqual(reg["registeredCount"], 1)
        new_id = reg["added"][0]["id"]
        box_map = self.ctx.db.get_asset_box_map()
        self.assertIn("box-10", box_map.get(new_id, []))

        # 2) Blind download import in Safe mode skips R-18 and leaks NO filename/title/PSD
        fake_meta = {
            888001: {"title": "Nice Hat", "creator": "HatShop", "is_adult": False, "tags": ["Hat"]},
            888002: {"title": "Super Secret Adult Pack", "creator": "NSFWShop", "is_adult": True, "tags": ["R-18"]},
        }
        scanned = [
            {
                "fileName": "nice_hat_with_texture.psd.zip",
                "title": "",
                "shopType": "booth",
                "boothItemId": 888001,
                "sourceUrl": "https://booth.pm/ja/items/888001",
                "localPath": "",
                "fileExists": True,
                "alreadyRegistered": False,
            },
            {
                "fileName": "super_secret_r18_pack.zip",
                "title": "",
                "shopType": "booth",
                "boothItemId": 888002,
                "sourceUrl": "https://booth.pm/ja/items/888002",
                "localPath": "",
                "fileExists": True,
                "alreadyRegistered": False,
            },
        ]
        res = blind_import_downloads_for_external(
            db=self.ctx.db,
            store=self.ctx.store,
            allow_sensitive=False,
            allow_if_running=True,
            booth_fetcher=lambda bid: fake_meta[bid],
            scanned_items=scanned,
        )
        self.assertEqual(res["importedCount"], 1)
        self.assertEqual(res["skippedSensitiveCount"], 1)
        dumped = json.dumps(res, ensure_ascii=False)
        self.assertNotIn("Super Secret Adult Pack", dumped)
        self.assertNotIn("super_secret_r18_pack", dumped)
        self.assertNotIn("888002", dumped)
        self.assertNotIn("nice_hat_with_texture.psd.zip", dumped)

    def test_4_dynamic_boxes_max_300_r18_separate_and_share_import(self) -> None:
        # 1) Create & delete normal boxes; R-18 box (box-10) is separate and cannot be deleted
        st, created = _http_json(
            f"{self.base_url}/api/boxes/create",
            method="POST",
            headers=self.internal_headers,
            body={"name": "夏コーデ", "icon": "🌻"},
        )
        self.assertEqual(st, 200)
        summer_id = created["box"]["id"]
        self.assertNotEqual(summer_id, "box-10")
        self.assertFalse(created["box"]["isR18Default"])
        self.assertEqual(created["normalBoxCount"], 10)  # 9 default + 1 created (R-18 not counted)

        # R-18 box deletion must be rejected
        st, r18_del = _http_json(
            f"{self.base_url}/api/boxes/box-10/delete",
            method="POST",
            headers=self.internal_headers,
            body={},
        )
        self.assertEqual(st, 400)
        self.assertIn("削除できません", r18_del["error"])

        # Add multiple assets (normal + R-18) to summer box
        st, added = _http_json(
            f"{self.base_url}/api/boxes/{summer_id}/assets/add",
            method="POST",
            headers=self.internal_headers,
            body={"assetIds": [AV_ID, CLOTH_NORMAL_ID, CLOTH_R18_ID]},
        )
        self.assertEqual(st, 200)
        self.assertEqual(added["addedCount"], 3)

        # Snapshot includes boxAssetAddedMap, assetMetaMap (no imageFilename/paths), maxNormalBoxes=300
        st, snap = _http_json(f"{self.base_url}/api/boxes", headers=self.internal_headers)
        self.assertEqual(st, 200)
        self.assertEqual(snap["maxNormalBoxes"], 300)
        self.assertEqual(snap["normalBoxCount"], 10)
        self.assertIn(AV_ID, snap["boxAssetAddedMap"][summer_id])
        self.assertIn(CLOTH_NORMAL_ID, snap["boxAssetAddedMap"][summer_id])
        self.assertIn(AV_ID, snap["assetMetaMap"])
        self.assertNotIn("imageFilename", snap["assetMetaMap"][AV_ID])

        # 2) Share normal box: excludes R-18 by default, includes URL & metadata, NEVER includes asset files/paths/PSD
        st, shared = _http_json(
            f"{self.base_url}/api/boxes/{summer_id}/share",
            method="POST",
            headers=self.internal_headers,
            body={"includeMemo": True, "allowR18": False},
        )
        self.assertEqual(st, 200)
        self.assertEqual(shared["itemCount"], 2)
        self.assertEqual(shared["excludedSensitiveCount"], 1)
        self.assertFalse(shared["payload"]["includesAssetFiles"])
        share_dump = shared["shareJson"]
        self.assertIn("https://booth.pm/ja/items/10001", share_dump)
        self.assertIn("https://booth.pm/ja/items/20001", share_dump)
        self.assertNotIn("Secret Lingerie Set", share_dump)
        self.assertNotIn("secret_thumb_001.png", share_dump)
        self.assertNotIn("secret_body.psd", share_dump)
        self.assertNotIn(r"C:\Users", share_dump)
        self.assertIn("https://booth.pm/ja/items/10001", shared["shareText"])

        # Sharing R-18 box without allowR18 requires confirmation
        st, r18_blocked = _http_json(
            f"{self.base_url}/api/boxes/box-10/share",
            method="POST",
            headers=self.internal_headers,
            body={"allowR18": False},
        )
        self.assertEqual(st, 400)
        self.assertTrue(r18_blocked.get("requiresR18Confirm"))

        # 3) Import shared box (1 owned item + 1 unowned item -> auto-links owned & stores unowned URL)
        import_payload = {
            "format": "konoasset-plus-box-share-v1",
            "version": 1,
            "includesAssetFiles": False,
            "box": {"name": "フレンド共有コーデ", "icon": "🎁"},
            "items": [
                {
                    "name": "Casual Hoodie",
                    "creator": "ShopNormal",
                    "assetType": "AvatarWearable",
                    "boothItemId": 20001,
                    "boothUrl": "https://booth.pm/ja/items/20001",
                    "tags": ["Casual"],
                },
                {
                    "name": "Future Cool Jacket",
                    "creator": "NewShop",
                    "assetType": "AvatarWearable",
                    "boothItemId": 777001,
                    "boothUrl": "https://booth.pm/ja/items/777001",
                    "tags": ["Cyber"],
                },
            ],
        }
        st, imp = _http_json(
            f"{self.base_url}/api/boxes/import-share",
            method="POST",
            headers=self.internal_headers,
            body={"payload": import_payload},
        )
        self.assertEqual(st, 200)
        self.assertEqual(imp["matchedCount"], 1)
        self.assertEqual(imp["unmatchedCount"], 1)
        imp_box_id = imp["box"]["id"]
        self.assertEqual(imp["unmatchedItems"][0]["boothUrl"], "https://booth.pm/ja/items/777001")

        # Delete unowned shared item & delete normal box
        item_id = imp["unmatchedItems"][0]["id"]
        st, rm_it = _http_json(
            f"{self.base_url}/api/boxes/{imp_box_id}/shared-items/{item_id}/delete",
            method="POST",
            headers=self.internal_headers,
            body={},
        )
        self.assertEqual(st, 200)
        self.assertTrue(rm_it["ok"])

        st, del_box = _http_json(
            f"{self.base_url}/api/boxes/{imp_box_id}/delete",
            method="POST",
            headers=self.internal_headers,
            body={},
        )
        self.assertEqual(st, 200)
        self.assertEqual(del_box["boxId"], imp_box_id)

        # 4) Verify max 300 normal boxes limit (while R-18 box-10 stays separate)
        current_normal = self.ctx.db.count_normal_boxes()
        for i in range(300 - current_normal):
            self.ctx.db.create_box(name=f"AutoBox {i + 1}")
        self.assertEqual(self.ctx.db.count_normal_boxes(), 300)
        # Total boxes = 300 normal + 1 R-18 separate = 301
        self.assertEqual(len(self.ctx.db.list_boxes()), 301)
        # 301st normal box via HTTP must fail with 400
        st, over = _http_json(
            f"{self.base_url}/api/boxes/create",
            method="POST",
            headers=self.internal_headers,
            body={"name": "Over Limit Box"},
        )
        self.assertEqual(st, 400)
        self.assertIn("300", over["error"])

    def test_rest_api_independent_toggle_cors_keywords_audit_kill_switch_and_openapi(self) -> None:
        # Enable REST API independently while keeping MCP OFF
        st, cfg = _http_json(
            f"{self.base_url}/api/mcp/config",
            method="POST",
            headers=self.internal_headers,
            body={
                "enabled": False,
                "restApiEnabled": True,
                "allowedOrigins": ["http://localhost:3000"],
                "sensitiveKeywords": ["r-18", "r18", "18禁", "nsfw", "custom_secret_tag"],
            },
        )
        self.assertEqual(st, 200)
        self.assertFalse(cfg["enabled"])
        self.assertTrue(cfg["restApiEnabled"])
        self.assertEqual(cfg["allowedOrigins"], ["http://localhost:3000"])
        self.assertIn("custom_secret_tag", cfg["sensitiveKeywords"])
        tok = cfg["token"]
        self.assertTrue(tok)
        std_headers = {"Authorization": f"Bearer {tok}"}

        # REST API /api/v1/status succeeds while MCP /mcp returns 503
        st, v1_st = _http_json(f"{self.base_url}/api/v1/status", headers=std_headers)
        self.assertEqual(st, 200)
        self.assertTrue(v1_st["ok"])
        self.assertFalse(v1_st["mcpEnabled"])
        self.assertTrue(v1_st["restApiEnabled"])
        self.assertFalse(v1_st["allowSensitive"])

        st, _ = _http_json(
            f"{self.base_url}/mcp",
            method="POST",
            headers=std_headers,
            body={"jsonrpc": "2.0", "id": 1, "method": "tools/list"},
        )
        self.assertEqual(st, 503)

        # OpenAPI 3.1 JSON & AI integration prompt must not embed real token
        st, oas = _http_json(f"{self.base_url}/api/mcp/openapi", headers=self.internal_headers)
        self.assertEqual(st, 200)
        self.assertEqual(oas["openapi"], "3.1.0")
        self.assertIn("/assets", oas["paths"])
        self.assertNotIn(tok, json.dumps(oas))
        self.assertNotIn(tok, cfg["clientSnippets"]["aiPrompt"])

        # Audit logs recorded REST 200 and MCP 503
        st, audit = _http_json(f"{self.base_url}/api/mcp/audit", headers=self.internal_headers)
        self.assertEqual(st, 200)
        self.assertGreaterEqual(audit["total"], 2)
        actions = [x["action"] for x in audit["logs"]]
        self.assertIn("GET /api/v1/status", actions)

        # Emergency kill-switch disables both MCP & REST API and rotates token
        st, ks = _http_json(
            f"{self.base_url}/api/mcp/kill-switch",
            method="POST",
            headers=self.internal_headers,
            body={"rotateTokens": True},
        )
        self.assertEqual(st, 200)
        self.assertFalse(ks["enabled"])
        self.assertFalse(ks["restApiEnabled"])
        self.assertTrue(ks["rotatedTokens"])

        st, _ = _http_json(f"{self.base_url}/api/v1/status", headers=std_headers)
        self.assertEqual(st, 503)

        # Clear audit logs
        st, clr = _http_json(
            f"{self.base_url}/api/mcp/audit/clear",
            method="POST",
            headers=self.internal_headers,
            body={},
        )
        self.assertEqual(st, 200)
        self.assertGreaterEqual(clr["cleared"], 1)

    def test_migration_bundle_export_preview_and_import_security(self) -> None:
        # Seed a box, asset link, outfit, and plugin config
        st, created = _http_json(
            f"{self.base_url}/api/boxes/create",
            method="POST",
            headers=self.internal_headers,
            body={"name": "お気に入り衣装", "icon": "✨"},
        )
        self.assertEqual(st, 200)
        box_id = created["box"]["id"]
        _http_json(
            f"{self.base_url}/api/boxes/{box_id}/assets/add",
            method="POST",
            headers=self.internal_headers,
            body={"assetIds": [CLOTH_NORMAL_ID]},
        )

        # Export bundle with clientPrefs
        st, exp = _http_json(
            f"{self.base_url}/api/migration/export",
            method="POST",
            headers=self.internal_headers,
            body={"clientPrefs": {"preset": "discord-dark", "enabled": True}},
        )
        self.assertEqual(st, 200)
        bundle = exp["bundle"]
        self.assertEqual(bundle["format"], "konoasset-plus-migration-v1")
        self.assertFalse(bundle["includesSecrets"])
        # Ensure no secret token ever leaked into exported bundle
        dumped = json.dumps(bundle, ensure_ascii=False)
        self.assertNotIn(self.ctx.config.api_token, dumped)
        self.assertNotIn("api_token", bundle["config"])
        self.assertNotIn("mcp_token", bundle["config"])

        # Delete the box locally, then preview & restore via merge
        _http_json(
            f"{self.base_url}/api/boxes/{box_id}/delete",
            method="POST",
            headers=self.internal_headers,
            body={},
        )
        # Inject dangerous keys into bundle config to ensure they are ignored on import
        tampered = json.loads(dumped)
        tampered["config"]["mcp_enabled"] = True
        tampered["config"]["allow_native_plugins"] = True
        tampered["config"]["mcp_r18_allow_persistent"] = True

        st, prev = _http_json(
            f"{self.base_url}/api/migration/preview",
            method="POST",
            headers=self.internal_headers,
            body={"bundle": tampered},
        )
        self.assertEqual(st, 200)
        self.assertGreaterEqual(prev["counts"]["assetBoxLinksMatched"], 1)

        st, imp = _http_json(
            f"{self.base_url}/api/migration/import",
            method="POST",
            headers=self.internal_headers,
            body={"bundle": tampered, "mode": "merge"},
        )
        self.assertEqual(st, 200)
        self.assertTrue(imp["ok"])
        self.assertGreaterEqual(imp["restored"]["assetBoxLinks"], 1)
        self.assertEqual(imp["clientPrefs"]["preset"], "discord-dark")
        # Security flags must remain untouched (False)
        self.assertFalse(self.ctx.config.mcp_enabled)
        self.assertFalse(self.ctx.config.allow_native_plugins)
        self.assertFalse(self.ctx.config.mcp_r18_allow_persistent)

    def test_shared_box_text_import_preview_merge_and_rematch(self) -> None:
        share_text = (
            "🎀 友達の推しコーデ（2件・アセット本体データなし）\n"
            "1. Casual Hoodie / ShopNormal https://booth.pm/ja/items/20001\n"
            "2. New Jacket / CoolShop https://booth.pm/ja/items/888002\n"
        )
        # 1) Preview from plain shared text
        st, prev = _http_json(
            f"{self.base_url}/api/boxes/import-share/preview",
            method="POST",
            headers=self.internal_headers,
            body={"shareText": share_text},
        )
        self.assertEqual(st, 200)
        self.assertEqual(prev["sourceKind"], "text")
        self.assertEqual(prev["suggestedName"], "友達の推しコーデ")
        self.assertEqual(prev["matchedCount"], 1)
        self.assertEqual(prev["unmatchedCount"], 1)

        # 2) Import into existing box via merge (targetBoxId)
        st, imp = _http_json(
            f"{self.base_url}/api/boxes/import-share",
            method="POST",
            headers=self.internal_headers,
            body={"shareText": share_text, "targetBoxId": "box-1"},
        )
        self.assertEqual(st, 200)
        self.assertTrue(imp["mergedIntoExisting"])
        self.assertEqual(imp["box"]["id"], "box-1")
        self.assertEqual(imp["matchedCount"], 1)
        self.assertEqual(imp["unmatchedCount"], 1)

        # 3) Later user purchases BOOTH #888002 and registers it -> rematch promotes it!
        wearables_path = self.kono_dir / "metadata" / "avatarWearables.json"
        wdata = json.loads(wearables_path.read_text(encoding="utf-8"))
        wdata["data"].append(
            {
                "id": "00000000-0000-4000-8000-000000000099",
                "category": "衣装",
                "supportedAvatars": ["Shino Avatar"],
                "description": {
                    "name": "New Jacket",
                    "creator": "CoolShop",
                    "imageFilename": "",
                    "tags": ["Outer"],
                    "memo": "",
                    "boothItemId": 888002,
                    "dependencies": [],
                    "createdAt": 1700000099000,
                    "publishedAt": None,
                },
            }
        )
        wearables_path.write_text(json.dumps(wdata, ensure_ascii=False, indent=2), encoding="utf-8")

        st, rem = _http_json(
            f"{self.base_url}/api/boxes/box-1/shared-items/rematch",
            method="POST",
            headers=self.internal_headers,
            body={},
        )
        self.assertEqual(st, 200)
        self.assertEqual(rem["promotedCount"], 1)
        self.assertEqual(rem["remainingCount"], 0)
        self.assertIn("00000000-0000-4000-8000-000000000099", self.ctx.db.get_box_asset_ids("box-1"))

    def test_compact_discord_share_code_version_independence_and_security(self) -> None:
        import base64
        import zlib
        from backend import box_share_codec

        # Seed box-1 with local asset + extra shared reference item
        _http_json(
            f"{self.base_url}/api/boxes/box-1/assets/add",
            method="POST",
            headers=self.internal_headers,
            body={"assetIds": [CLOTH_NORMAL_ID]},
        )
        self.ctx.db.add_shared_box_items(
            "box-1",
            [
                {
                    "name": "Friend Dress",
                    "creator": "ShopB",
                    "boothItemId": 777001,
                    "boothUrl": "https://booth.pm/ja/items/777001",
                    "tags": ["Dress", "Cute"],
                }
            ],
        )

        # 1) Generate share payload -> returns both standard & ultra-compact Discord codes
        st, shared = _http_json(
            f"{self.base_url}/api/boxes/box-1/share",
            method="POST",
            headers=self.internal_headers,
            body={},
        )
        self.assertEqual(st, 200)
        self.assertEqual(shared["payload"]["schema"], "konoasset-box")
        self.assertTrue(shared["shareCode"].startswith("KAPB:"))
        self.assertTrue(shared["compactShareCode"].startswith("KAPB:"))
        self.assertTrue(shared["discordFits"])
        self.assertTrue(shared["compactDiscordFits"])
        self.assertLessEqual(shared["compactCodeLength"], shared["codeLength"])
        self.assertIn(shared["shareCode"], shared["discordMessage"])

        # 2) Import pasted Discord message (with surrounding chatter) via preview + import
        pasted = f"これおすすめだよ！\n{shared['compactDiscordMessage']}\nよかったら見てみて"
        st, prev = _http_json(
            f"{self.base_url}/api/boxes/import-share/preview",
            method="POST",
            headers=self.internal_headers,
            body={"shareText": pasted},
        )
        self.assertEqual(st, 200)
        self.assertEqual(prev["sourceKind"], "code")
        self.assertEqual(prev["matchedCount"], 1)
        self.assertEqual(prev["unmatchedCount"], 1)

        st, imp = _http_json(
            f"{self.base_url}/api/boxes/import-share",
            method="POST",
            headers=self.internal_headers,
            body={"shareText": pasted, "name": "コード取込テスト"},
        )
        self.assertEqual(st, 200)
        self.assertEqual(imp["sourceKind"], "code")
        self.assertEqual(imp["box"]["name"], "コード取込テスト")
        self.assertEqual(imp["matchedCount"], 1)
        self.assertEqual(imp["unmatchedCount"], 1)

        # 3) 50-item ultra-compact code easily fits inside a single Discord message (<= 2000 chars)
        many_items = [
            {"name": f"Item {i}", "boothItemId": 500000 + i, "boothUrl": f"https://booth.pm/ja/items/{500000 + i}"}
            for i in range(50)
        ]
        many_code = box_share_codec.encode_compact_share_code(
            box_name="50件まとめ",
            box_icon="🎁",
            items=many_items,
            compact_ids_only=True,
        )
        many_msg = box_share_codec.build_discord_share_message(
            box_name="50件まとめ",
            box_icon="🎁",
            item_count=50,
            share_code=many_code,
            compact_ids_only=True,
        )
        self.assertTrue(many_msg["discordFits"])
        self.assertLess(many_msg["messageLength"], 800)

        # 4) Forward/backward compatibility: future v99 JSON with unknown fields & dangerous URL stripped
        future_json = json.dumps(
            {
                "schema": "konoasset-box",
                "format": "konoasset-plus-box-share-v99",
                "version": 99,
                "futureTopField": {"nested": [1, 2, 3]},
                "box": {"name": "未来バージョン箱", "icon": "🚀", "futureFlag": True},
                "items": [
                    {
                        "name": "Casual Hoodie",
                        "boothItemId": 20001,
                        "unknownItemKey": "ignored-safely",
                    },
                    {
                        "title": "Alias Key Item",
                        "author": "FutureAuthor",
                        "url": "javascript:alert(1)",
                        "b": 990001,
                    },
                ],
            },
            ensure_ascii=False,
        )
        st, fprev = _http_json(
            f"{self.base_url}/api/boxes/import-share/preview",
            method="POST",
            headers=self.internal_headers,
            body={"shareJson": future_json},
        )
        self.assertEqual(st, 200)
        self.assertEqual(fprev["sourceKind"], "json")
        self.assertEqual(fprev["suggestedName"], "未来バージョン箱")
        self.assertEqual(fprev["matchedCount"], 1)
        self.assertEqual(fprev["unmatchedCount"], 1)
        self.assertEqual(fprev["unmatchedItems"][0]["boothUrl"], "https://booth.pm/ja/items/990001")

        # 5) Minimal shorthand & Markdown list compatibility
        md_text = "✨ フレンド共有\n- [Casual Hoodie](https://booth.pm/ja/items/20001)\n- [Mystery Hat](https://booth.pm/ja/items/990002)"
        st, mprev = _http_json(
            f"{self.base_url}/api/boxes/import-share/preview",
            method="POST",
            headers=self.internal_headers,
            body={"shareText": md_text},
        )
        self.assertEqual(st, 200)
        self.assertEqual(mprev["matchedCount"], 1)
        self.assertEqual(mprev["unmatchedCount"], 1)

        # 6) Anti-decompression-bomb guard rejects oversized inflated payload with 400
        comp = zlib.compressobj(level=9, wbits=-15)
        bomb_raw = comp.compress(b"A" * (3 * 1024 * 1024)) + comp.flush()
        bomb_code = "KAPB:" + base64.urlsafe_b64encode(bomb_raw).decode("ascii").rstrip("=")
        st, berr = _http_json(
            f"{self.base_url}/api/boxes/import-share/preview",
            method="POST",
            headers=self.internal_headers,
            body={"shareCode": bomb_code},
        )
        self.assertEqual(st, 400)
        self.assertIn("上限", berr.get("error", ""))


if __name__ == "__main__":
    unittest.main()
