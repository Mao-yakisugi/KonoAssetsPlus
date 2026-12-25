"""Regression & security tests for KonoAsset-Ext / KonoAsset+Plus fixes (P0-P3)."""

from __future__ import annotations

import json
import os
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from backend import kap_plus_helpers
from backend.backup_manager import BackupManager
from backend.booth_importer import download_thumbnail_to_images
from backend.config import PluginConfig
from backend.folder_watcher import FolderWatcher
from backend.hash_index import SidecarDB
from backend.konoasset_store import KonoAssetStore
from backend.outfit_manager import send_outfit_to_unity
from backend.server import APP_VERSION, create_server
from backend.unity_handoff import _safe_folder_name, send_asset_file_to_unity


class SecurityAndFixesTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.enterContext(patch.dict(os.environ, {"LOCALAPPDATA": str(self.root / "localappdata")}))
        self.data_dir = self.root / "konoasset_data"
        self.plugin_dir = self.root / "plugin_data"
        self.ext_dir = Path(__file__).resolve().parent.parent / "extension"
        (self.data_dir / "metadata").mkdir(parents=True)
        (self.data_dir / "data").mkdir(parents=True)
        (self.plugin_dir).mkdir(parents=True)
        self.cfg_path = self.plugin_dir / "config.json"
        cfg = PluginConfig(
            konoasset_data_dir=str(self.data_dir),
            plugin_data_dir=str(self.plugin_dir),
            api_token="test-secret-token",
            require_auth_token=True,
        )
        cfg.save(self.cfg_path)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def _start_server(self):
        server, ctx = create_server(self.cfg_path, self.ext_dir, host="127.0.0.1", port=0)
        port = server.server_address[1]
        t = threading.Thread(target=server.serve_forever, daemon=True)
        t.start()
        return server, ctx, f"http://127.0.0.1:{port}", t

    def test_p0_kap_endpoints_and_p1_cors_auth_limits(self) -> None:
        server, ctx, base, _ = self._start_server()
        try:
            # Create 2 backups
            b1 = ctx.backup_manager.create_backup(reason="first")
            b2 = ctx.backup_manager.create_backup(reason="second")

            # Missing token rejected on POST when require_auth_token=True
            req_no_tok = Request(
                f"{base}/api/backups/prune",
                data=json.dumps({"keep": 1}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with self.assertRaises(HTTPError) as cm:
                urlopen(req_no_tok)
            self.assertEqual(cm.exception.code, 401)

            # Disallowed Origin rejected
            req_bad_origin = Request(
                f"{base}/api/backups/prune",
                data=json.dumps({"keep": 1}).encode("utf-8"),
                headers={
                    "Content-Type": "application/json",
                    "Origin": "https://evil.example.com",
                    "X-KonoAsset-Token": "test-secret-token",
                },
                method="POST",
            )
            with self.assertRaises(HTTPError) as cm:
                urlopen(req_bad_origin)
            self.assertEqual(cm.exception.code, 403)

            # Disallowed Host header rejected
            req_bad_host = Request(
                f"{base}/api/health",
                headers={"Host": "evil.example.com"},
            )
            with self.assertRaises(HTTPError) as cm:
                urlopen(req_bad_host)
            self.assertEqual(cm.exception.code, 403)

            # Valid Host + Origin echoes exact origin (not *)
            req_ok_get = Request(
                f"{base}/api/health",
                headers={"Origin": "tauri://localhost"},
            )
            with urlopen(req_ok_get) as resp:
                self.assertEqual(resp.headers.get("Access-Control-Allow-Origin"), "tauri://localhost")
                body = json.loads(resp.read().decode("utf-8"))
                self.assertEqual(body["version"], APP_VERSION)

            # api_token is not leaked by /api/config
            with urlopen(Request(f"{base}/api/config", headers={"X-KonoAsset-Token": ctx.config.api_token})) as resp:
                cfg_data = json.loads(resp.read().decode("utf-8"))
                self.assertNotIn("api_token", cfg_data)

            # /api/backups/prune works without AttributeError
            req_prune = Request(
                f"{base}/api/backups/prune",
                data=json.dumps({"keep": 1}).encode("utf-8"),
                headers={
                    "Content-Type": "application/json",
                    "X-KonoAsset-Token": "test-secret-token",
                    "X-KonoAsset-Library-Id": ctx.library_id,
                },
                method="POST",
            )
            with urlopen(req_prune) as resp:
                self.assertEqual(resp.status, 200)
                prune_res = json.loads(resp.read().decode("utf-8"))
                self.assertTrue(prune_res["ok"])
                self.assertEqual(prune_res["kept"], 1)
                self.assertEqual(len(prune_res["deleted"]), 1)

            # /api/backups/delete rejects prefix match (only exact match)
            prefix = b2["id"][:6]
            req_prefix = Request(
                f"{base}/api/backups/delete",
                data=json.dumps({"backup_id": prefix}).encode("utf-8"),
                headers={
                    "Content-Type": "application/json",
                    "X-KonoAsset-Token": "test-secret-token",
                    "X-KonoAsset-Library-Id": ctx.library_id,
                },
                method="POST",
            )
            with self.assertRaises(HTTPError) as cm:
                urlopen(req_prefix)
            self.assertEqual(cm.exception.code, 404)

            # /api/downloads/auto-link rejects outside allowed directories
            outside_file = self.root / "outside.zip"
            outside_file.write_bytes(b"zipdata")
            req_autolink_bad = Request(
                f"{base}/api/downloads/auto-link",
                data=json.dumps({"filename": str(outside_file)}).encode("utf-8"),
                headers={
                    "Content-Type": "application/json",
                    "X-KonoAsset-Token": "test-secret-token",
                    "X-KonoAsset-Library-Id": ctx.library_id,
                },
                method="POST",
            )
            with self.assertRaises(HTTPError) as cm:
                urlopen(req_autolink_bad)
            self.assertEqual(cm.exception.code, 400)

            # /api/downloads/auto-link allows file inside plugin_dir
            inside_file = self.plugin_dir / "item_12345.zip"
            inside_file.write_bytes(b"zipdata-ok")
            req_autolink_ok = Request(
                f"{base}/api/downloads/auto-link",
                data=json.dumps({
                    "filename": str(inside_file),
                    "referrer": "https://example.booth.pm/items/12345",
                    "mode": "copy",
                }).encode("utf-8"),
                headers={
                    "Content-Type": "application/json",
                    "X-KonoAsset-Token": "test-secret-token",
                    "X-KonoAsset-Library-Id": ctx.library_id,
                },
                method="POST",
            )
            with urlopen(req_autolink_ok) as resp:
                self.assertEqual(resp.status, 200)
                al_res = json.loads(resp.read().decode("utf-8"))
                self.assertTrue(al_res["ok"])
                self.assertEqual(al_res["entry"]["booth_id"], "12345")

            # Content-Length > 10MB rejected with 413
            req_big = Request(
                f"{base}/api/config",
                data=b"{}",
                headers={
                    "Content-Type": "application/json",
                    "Content-Length": str(11 * 1024 * 1024),
                    "X-KonoAsset-Token": "test-secret-token",
                },
                method="POST",
            )
            with self.assertRaises(HTTPError) as cm:
                urlopen(req_big)
            self.assertEqual(cm.exception.code, 413)

            # update_config with ui_theme does not rebuild watcher
            watcher_before = ctx.watcher
            ctx.update_config({"ui_theme": "discord"})
            self.assertIs(ctx.watcher, watcher_before)
        finally:
            server.shutdown()
            server.server_close()

    def test_p1_backup_traversal_and_unity_exe_block(self) -> None:
        bm = BackupManager(self.data_dir, self.plugin_dir / "backups")
        with self.assertRaises(ValueError):
            bm.restore_backup("../escape")
        with self.assertRaises(ValueError):
            bm.restore_backup("a/b")

        res = kap_plus_helpers.delete_backup(self.plugin_dir / "backups", "../escape")
        self.assertFalse(res["ok"])

        store = KonoAssetStore(self.data_dir, bm)
        db = SidecarDB(self.plugin_dir / "sidecar.sqlite3")
        asset_id = "00000000-0000-4000-8000-000000000001"
        raw = {"version": 3, "data": [{"id": asset_id, "description": {"name": "Test", "creator": "", "tags": [], "dependencies": [], "createdAt": 1}, "supportedAvatars": [], "category": "Hat"}]}
        store.save_raw_atomic("AvatarWearable", raw, allow_if_running=True)
        asset_dir = self.data_dir / "data" / asset_id
        asset_dir.mkdir(parents=True, exist_ok=True)
        (asset_dir / "bad.exe").write_bytes(b"MZ")

        with self.assertRaises(ValueError):
            send_asset_file_to_unity(
                store, db, asset_id=asset_id, rel_path="bad.exe", mode="open_in_unity"
            )

        # HTTPS-only thumbnail check
        self.assertIsNone(download_thumbnail_to_images("http://example.com/a.png", self.data_dir))
        self.assertIsNone(download_thumbnail_to_images("file:///etc/passwd", self.data_dir))

    def test_p2_inbox_reserved_names_watcher_cache_and_sqlite_wal(self) -> None:
        self.assertEqual(_safe_folder_name("CON"), "_CON")
        self.assertEqual(_safe_folder_name("nul.txt"), "_nul.txt")
        self.assertEqual(_safe_folder_name("LPT1"), "_LPT1")

        # SQLite WAL enabled
        db = SidecarDB(self.plugin_dir / "sidecar.sqlite3")
        with db._connect() as conn:
            mode = conn.execute("PRAGMA journal_mode;").fetchone()[0]
        self.assertEqual(str(mode).lower(), "wal")

        # FolderWatcher cache hits on second scan
        wdir = self.root / "watch"
        wdir.mkdir()
        (wdir / "a.zip").write_bytes(b"abc123")
        watcher = FolderWatcher(db, [str(wdir)], [".zip"])
        r1 = watcher.scan_once()
        r2 = watcher.scan_once()
        self.assertEqual(r1["cacheHits"], 0)
        self.assertEqual(r2["cacheHits"], 1)

        # Outfit Unity Inbox is outside Assets/
        bm = BackupManager(self.data_dir, self.plugin_dir / "backups")
        store = KonoAssetStore(self.data_dir, bm)
        asset_id = "00000000-0000-4000-8000-000000000002"
        raw = {"version": 3, "data": [{"id": asset_id, "description": {"name": "Coat", "creator": "", "tags": [], "dependencies": [], "createdAt": 1}, "supportedAvatars": [], "category": "Top"}]}
        store.save_raw_atomic("AvatarWearable", raw, allow_if_running=True)
        adir = self.data_dir / "data" / asset_id
        adir.mkdir(parents=True, exist_ok=True)
        (adir / "coat.unitypackage").write_bytes(b"pkg")

        proj = self.root / "UnityProj"
        (proj / "Assets").mkdir(parents=True)
        (proj / "ProjectSettings").mkdir(parents=True)

        out = send_outfit_to_unity(
            outfit={"id": "o1", "name": "Winter", "avatar_id": "", "asset_ids": [asset_id], "notes": ""},
            all_assets=store.list_all_assets(),
            store=store,
            db=db,
            project_name="UnityProj",
            project_path=str(proj),
        )
        self.assertIn("KonoAsset_Inbox", out["destDir"])
        self.assertNotIn("Assets/_KonoAssetInbox", out["destDir"].replace("\\", "/"))
        self.assertTrue(Path(out["destDir"]).exists())

    def test_p0_p3_static_checks(self) -> None:
        manifest = json.loads((self.ext_dir / "manifest.json").read_text(encoding="utf-8"))
        self.assertEqual(manifest["background"]["service_worker"], "background.js")
        self.assertIn("https://accounts.booth.pm/gifts*", manifest["content_scripts"][0]["matches"])
        self.assertEqual(manifest["version"], APP_VERSION.split("-", 1)[0])
        self.assertEqual(manifest.get("version_name"), APP_VERSION)

        dash_html = (self.ext_dir / "dashboard.html").read_text(encoding="utf-8")
        self.assertNotIn('<script id="konoassets-plus-accent-sync">', dash_html)
        self.assertNotIn('<script id="kap-backup-manager">', dash_html)

        tauri_path = self.ext_dir.parent.parent / "KonoAsset-Plus" / "src-backend" / "tauri" / "tauri.conf.json"
        tauri = json.loads(tauri_path.read_text(encoding="utf-8"))
        self.assertEqual(tauri["identifier"], "dev.konoassets.plus.app")
        self.assertEqual(tauri["version"], APP_VERSION)
        self.assertFalse(tauri.get("bundle", {}).get("createUpdaterArtifacts", False))
        updater = tauri.get("plugins", {}).get("updater", {})
        for ep in updater.get("endpoints", []):
            self.assertNotIn("siloneco/konoasset", ep.lower())
            self.assertNotIn("konoasset.dev", ep.lower())
        self.assertEqual(tauri["plugins"]["deep-link"]["desktop"]["schemes"], ["konoassets-plus"])
        self.assertIn("127.0.0.1:", tauri["app"]["security"]["csp"])

        # Default privacy opt-in
        self.assertFalse(PluginConfig(str(self.data_dir), str(self.plugin_dir)).booth_auto_mode)

    def test_i18n_ui_lang_and_static_locales(self) -> None:
        server, ctx, base, _ = self._start_server()
        try:
            # Default ui_lang is ja
            with urlopen(Request(f"{base}/api/config", headers={"X-KonoAsset-Token": ctx.config.api_token})) as resp:
                cfg_data = json.loads(resp.read().decode("utf-8"))
                self.assertEqual(cfg_data.get("ui_lang"), "ja")

            # Valid languages save cleanly without rebuilding FolderWatcher
            watcher_before = ctx.watcher
            for lang in ("en", "ko", "zh-CN", "zh-TW", "ja"):
                req = Request(
                    f"{base}/api/config",
                    data=json.dumps({"ui_lang": lang}).encode("utf-8"),
                    headers={
                        "Content-Type": "application/json",
                        "X-KonoAsset-Token": "test-secret-token",
                    },
                    method="POST",
                )
                with urlopen(req) as resp:
                    self.assertEqual(resp.status, 200)
                    updated = json.loads(resp.read().decode("utf-8"))
                    self.assertEqual(updated.get("ui_lang"), lang)
                self.assertIs(ctx.watcher, watcher_before)

            # Invalid ui_lang rejected with HTTP 400
            req_bad = Request(
                f"{base}/api/config",
                data=json.dumps({"ui_lang": "fr-INVALID"}).encode("utf-8"),
                headers={
                    "Content-Type": "application/json",
                    "X-KonoAsset-Token": "test-secret-token",
                },
                method="POST",
            )
            with self.assertRaises(HTTPError) as cm:
                urlopen(req_bad)
            self.assertEqual(cm.exception.code, 400)

            # Static /i18n.js and /locales/<lang>.json served safely
            with urlopen(f"{base}/i18n.js") as resp:
                self.assertEqual(resp.status, 200)
                self.assertIn("KapI18n", resp.read().decode("utf-8"))

            with urlopen(f"{base}/locales/ja.json") as resp:
                self.assertEqual(resp.status, 200)
                ja_json = json.loads(resp.read().decode("utf-8"))
                self.assertIsInstance(ja_json, dict)

            # Traversal attempts on /locales/ rejected
            for bad_path in ("/locales/../manifest.json", "/locales/..%2fmanifest.json", "/locales/../../etc/passwd"):
                with self.assertRaises(HTTPError) as cm:
                    urlopen(f"{base}{bad_path}")
                self.assertIn(cm.exception.code, (400, 404))
        finally:
            server.shutdown()
            server.server_close()

        # Locale JSON key-set equality across all 5 languages
        locales_dir = self.ext_dir / "locales"
        key_sets = {}
        for lang in ("ja", "en", "ko", "zh-CN", "zh-TW"):
            data = json.loads((locales_dir / f"{lang}.json").read_text(encoding="utf-8"))
            key_sets[lang] = set(data.keys())
        base_keys = key_sets["ja"]
        self.assertGreater(len(base_keys), 50)
        for lang, keys in key_sets.items():
            self.assertEqual(keys, base_keys, f"Locale key mismatch in {lang}.json")

        # Chrome/Edge _locales messages.json valid + manifest default_locale
        manifest = json.loads((self.ext_dir / "manifest.json").read_text(encoding="utf-8"))
        self.assertEqual(manifest.get("default_locale"), "ja")
        self.assertEqual(manifest.get("name"), "__MSG_extName__")
        self.assertEqual(manifest.get("description"), "__MSG_extDesc__")
        for loc in ("ja", "en", "ko", "zh_CN", "zh_TW"):
            msgs = json.loads((self.ext_dir / "_locales" / loc / "messages.json").read_text(encoding="utf-8"))
            self.assertIn("extName", msgs)
            self.assertIn("extDesc", msgs)

    def test_booth_url_normalization_and_preservation(self) -> None:
        from backend.booth_importer import fetch_crawl_items_meta, handle_booth_auto_capture
        from backend.record_builder import (
            build_v3_asset_record,
            is_shop_subdomain_booth_url,
            normalize_booth_item_url,
        )

        # Query and hash fragment stripped
        self.assertEqual(
            normalize_booth_item_url("https://silolab.booth.pm/items/123456?from=list#top", 123456),
            "https://silolab.booth.pm/items/123456",
        )
        self.assertEqual(
            normalize_booth_item_url("https://booth.pm/ja/items/123456?ref=abc#details", 123456),
            "https://booth.pm/ja/items/123456",
        )
        self.assertTrue(is_shop_subdomain_booth_url("https://silolab.booth.pm/items/123456"))
        self.assertFalse(is_shop_subdomain_booth_url("https://booth.pm/ja/items/123456"))

        # boothItemId strictly int or None
        rec_str = build_v3_asset_record(
            asset_id="a1",
            asset_type="AvatarWearable",
            name="Item",
            creator="Shop",
            category="Hat",
            tags=[],
            memo="",
            now_ms=1,
            booth_item_id="987654",
        )
        self.assertIs(type(rec_str["description"]["boothItemId"]), int)
        self.assertEqual(rec_str["description"]["boothItemId"], 987654)
        rec_bad = build_v3_asset_record(
            asset_id="a2",
            asset_type="AvatarWearable",
            name="Item2",
            creator="Shop",
            category="Hat",
            tags=[],
            memo="",
            now_ms=1,
            booth_item_id="invalid",
        )
        self.assertIsNone(rec_bad["description"]["boothItemId"])

        db = SidecarDB(self.plugin_dir / "sidecar_booth_url.sqlite3")
        bm = BackupManager(self.data_dir, self.plugin_dir / "backups")
        store = KonoAssetStore(self.data_dir, bm)

        # 1) Save shop subdomain URL, then upsert with generic URL -> shop URL MUST be preserved
        db.upsert_booth_auto_capture(
            booth_item_id=123456,
            url="https://silolab.booth.pm/items/123456?from=shop#top",
            title="Shop Item",
            creator="SiloLab",
        )
        row_after_generic = db.upsert_booth_auto_capture(
            booth_item_id=123456,
            url="https://booth.pm/ja/items/123456?from=generic#hash",
            title="Shop Item",
            creator="SiloLab",
        )
        self.assertEqual(row_after_generic["url"], "https://silolab.booth.pm/items/123456")

        # 2) Save generic URL, then fetch_crawl_items_meta returns shop URL -> MUST upgrade to shop URL
        db.upsert_booth_auto_capture(
            booth_item_id=222333,
            url="https://booth.pm/ja/items/222333?from=home#top",
            title="",
        )
        fetch_crawl_items_meta(
            db,
            booth_item_ids=[222333],
            delay_sec=0.0,
            fetcher=lambda bid: {
                "booth_item_id": bid,
                "title": "Jacket",
                "creator": "CoolShop",
                "category_hint": "3D衣装",
                "price": "1000 JPY",
                "thumbnail_url": "",
                "shop_item_url": f"https://coolshop.booth.pm/items/{bid}?q=1#x",
            },
        )
        items_by_id = {r["booth_item_id"]: r for r in db.list_booth_crawl_items()}
        self.assertEqual(items_by_id[222333]["url"], "https://coolshop.booth.pm/items/222333")

        # 3) handle_booth_auto_capture still resolves shop URL even when all metadata fields are present
        called = []
        def fake_fetcher(bid: int):
            called.append(bid)
            return {
                "booth_item_id": bid,
                "title": "Full Meta",
                "creator": "ShopX",
                "category_hint": "3D衣装",
                "price": "500 JPY",
                "thumbnail_url": "https://example.com/t.png",
                "description": "desc",
                "shop_item_url": f"https://shopx.booth.pm/items/{bid}",
            }
        cap = handle_booth_auto_capture(
            db,
            store,
            [{
                "url": "https://booth.pm/ja/items/555666?from=lib#top",
                "boothItemId": 555666,
                "title": "Full Meta",
                "creator": "ShopX",
                "thumbnailUrl": "https://example.com/t.png",
                "description": "desc",
                "purchased": True,
            }],
            fetch_missing_meta=True,
            fetcher=fake_fetcher,
        )
        self.assertEqual(called, [555666])
        self.assertEqual(cap["items"][0]["url"], "https://shopx.booth.pm/items/555666")

        # Static dashboard checks: 5 group tabs, toast container, no inline script/handlers
        dash_html = (self.ext_dir / "dashboard.html").read_text(encoding="utf-8")
        self.assertEqual(dash_html.count('<button class="group-tab'), 5)
        self.assertIn('id="kap-toast-container"', dash_html)
        self.assertNotIn("onclick=", dash_html.lower())

    def test_booth_capture_unpurchased_guard(self) -> None:
        from backend.booth_importer import handle_booth_auto_capture

        db = SidecarDB(self.plugin_dir / "sidecar_unp.db")
        bm = BackupManager(self.data_dir, self.plugin_dir / "backups_unp")
        store = KonoAssetStore(self.data_dir, bm)

        # Default (False): purchased=False is skipped, purchased=True is captured
        res_skip = handle_booth_auto_capture(
            db,
            store,
            [
                {"url": "https://shop1.booth.pm/items/900001", "boothItemId": 900001, "title": "Just Browsed", "purchased": False},
                {"url": "https://shop2.booth.pm/items/900002", "boothItemId": 900002, "title": "Owned Item", "purchased": True},
            ],
            capture_unpurchased=False,
            fetch_missing_meta=False,
        )
        self.assertEqual(res_skip["skippedUnpurchasedCount"], 1)
        self.assertEqual(res_skip["purchasedCount"], 1)
        self.assertEqual(res_skip["wishlistCount"], 0)
        ids_after_skip = {r["booth_item_id"] for r in db.list_booth_crawl_items()}
        self.assertEqual(ids_after_skip, {900002})

        # Enabled (True): purchased=False is captured as wishlist
        res_allow = handle_booth_auto_capture(
            db,
            store,
            [
                {"url": "https://shop1.booth.pm/items/900001", "boothItemId": 900001, "title": "Just Browsed", "purchased": False},
            ],
            capture_unpurchased=True,
            fetch_missing_meta=False,
        )
        self.assertEqual(res_allow["skippedUnpurchasedCount"], 0)
        self.assertEqual(res_allow["wishlistCount"], 1)
        ids_after_allow = {r["booth_item_id"] for r in db.list_booth_crawl_items()}
        self.assertIn(900001, ids_after_allow)

    def test_offline_target_mismatch_still_returns_403_for_unauth_and_bad_origin(self) -> None:
        # Simulate managed mode with missing approval -> offline / target_mismatch state
        local_dir = self.root / "localappdata" / "dev.konoassets.plus.app"
        local_dir.mkdir(parents=True, exist_ok=True)
        (local_dir / "library-selection.json").write_text(
            json.dumps({"dataDirPath": str(self.data_dir), "shared": False}),
            encoding="utf-8",
        )
        (local_dir / "preference.json").write_text(
            json.dumps({"data": {"dataDirPath": str(self.root / "other_dir")}}),
            encoding="utf-8",
        )
        server, ctx, base, _ = self._start_server()
        try:
            self.assertTrue(ctx.managed)
            self.assertIsNone(ctx.library_id)

            # Unauthenticated GET /api/* must return 401 (not 409)
            for ep in ("/api/plugins", "/api/stats", "/api/config"):
                with self.assertRaises(HTTPError, msg=ep) as cm:
                    urlopen(f"{base}{ep}")
                self.assertEqual(cm.exception.code, 401, ep)

            # Disallowed Origin with valid token on GET /api/* must return 403 (not 409)
            for ep in ("/api/health", "/api/session", "/api/plugins", "/api/config"):
                req = Request(
                    f"{base}{ep}",
                    headers={
                        "Origin": "https://evil.example.com",
                        "X-KonoAsset-Token": ctx.config.api_token,
                    },
                )
                with self.assertRaises(HTTPError, msg=ep) as cm:
                    urlopen(req)
                self.assertEqual(cm.exception.code, 403, ep)

            # Authenticated GET /api/config still works offline (200, targetMatch=False)
            req_cfg = Request(
                f"{base}/api/config",
                headers={"X-KonoAsset-Token": ctx.config.api_token},
            )
            with urlopen(req_cfg) as resp:
                self.assertEqual(resp.status, 200)
                data = json.loads(resp.read().decode("utf-8"))
                self.assertTrue(data["libraryManaged"])
                self.assertFalse(data["targetMatch"])

            # Authenticated GET /api/plugins returns 409 target_mismatch when offline
            req_pl = Request(
                f"{base}/api/plugins",
                headers={"X-KonoAsset-Token": ctx.config.api_token},
            )
            with self.assertRaises(HTTPError) as cm:
                urlopen(req_pl)
            self.assertEqual(cm.exception.code, 409)
            body = json.loads(cm.exception.read().decode("utf-8"))
            self.assertEqual(body.get("code"), "target_mismatch")
        finally:
            server.shutdown()
            server.server_close()

    def test_security_headers_nosniff_and_referrer_policy(self) -> None:
        server, ctx, base, _ = self._start_server()
        try:
            with urlopen(f"{base}/api/health") as resp:
                self.assertEqual(resp.headers.get("X-Content-Type-Options"), "nosniff")

            with urlopen(
                Request(f"{base}/api/config", headers={"X-KonoAsset-Token": ctx.config.api_token})
            ) as resp:
                self.assertEqual(resp.headers.get("X-Content-Type-Options"), "nosniff")

            with urlopen(f"{base}/dashboard.html") as resp:
                self.assertEqual(resp.headers.get("X-Content-Type-Options"), "nosniff")
                self.assertEqual(resp.headers.get("Referrer-Policy"), "no-referrer")

            with urlopen(f"{base}/locales/ja.json") as resp:
                self.assertEqual(resp.headers.get("X-Content-Type-Options"), "nosniff")

            with urlopen(f"{base}/plugin-frame") as resp:
                self.assertEqual(resp.headers.get("X-Content-Type-Options"), "nosniff")
        finally:
            server.shutdown()
            server.server_close()

    def test_dashboard_and_session_share_dev_origin_policy(self) -> None:
        dev = "http://localhost:1420"
        for enabled in (False, True):
            with self.subTest(enabled=enabled), patch.dict(os.environ, {"KAP_DEV_SERVER": "1" if enabled else "0"}):
                server, ctx, base, _ = self._start_server()
                try:
                    with urlopen(f"{base}/dashboard.html") as resp:
                        policy = resp.headers["Content-Security-Policy"].split()
                        self.assertEqual(dev in policy, enabled)
                        self.assertNotIn("https://example.org", policy)
                    for origin in ("http://tauri.localhost", dev, "https://example.org"):
                        req = Request(f"{base}/api/session", headers={"Origin": origin})
                        with self.assertRaises(HTTPError) as failure:
                            urlopen(req)
                        self.assertEqual(failure.exception.code, 403)
                finally:
                    server.shutdown()
                    server.server_close()

    def test_dashboard_clickjacking_and_plugin_file_no_store_headers(self) -> None:
        plugin_dir = self.plugin_dir / "plugins" / "hdr-plugin"
        plugin_dir.mkdir(parents=True)
        (plugin_dir / "manifest.json").write_text(
            json.dumps(
                {
                    "id": "hdr-plugin",
                    "name": "Header Test Plugin",
                    "version": "1.0.0",
                    "apiVersion": "1.0.0",
                    "injects": {"css": "style.css"},
                }
            ),
            encoding="utf-8",
        )
        (plugin_dir / "style.css").write_text("body { color: inherit; }\n", encoding="utf-8")

        server, ctx, base, _ = self._start_server()
        try:
            with urlopen(f"{base}/dashboard.html") as resp:
                self.assertIsNone(resp.headers.get("X-Frame-Options"))
                csp = resp.headers.get("Content-Security-Policy") or ""
                self.assertIn("frame-ancestors 'self'", csp)
                self.assertIn("http://tauri.localhost", csp)
                self.assertIn("tauri://localhost", csp)
                self.assertNotIn("*", csp)

            req = Request(
                f"{base}/api/plugins/hdr-plugin/files/style.css",
                headers={"X-KonoAsset-Token": ctx.config.api_token},
            )
            with urlopen(req) as resp:
                self.assertEqual(resp.headers.get("Cache-Control"), "no-store")
                self.assertEqual(resp.headers.get("X-Content-Type-Options"), "nosniff")
        finally:
            server.shutdown()
            server.server_close()

    def test_port_18322_rejects_outside_plugin_install_folder(self) -> None:
        test_root = self.root / "isolated_test_root"
        test_data_dir = test_root / "test_konoasset_data"
        test_plugin_dir = test_root / "plugin_data_test"
        (test_data_dir / "metadata").mkdir(parents=True)
        (test_data_dir / "data").mkdir(parents=True)
        test_plugin_dir.mkdir(parents=True)

        outside_plugin = self.root / "outside_plugin"
        outside_plugin.mkdir(parents=True)
        (outside_plugin / "manifest.json").write_text(
            json.dumps(
                {
                    "id": "outside-plugin",
                    "name": "Outside Plugin",
                    "version": "1.0.0",
                    "apiVersion": "1.0.0",
                }
            ),
            encoding="utf-8",
        )

        cfg_path = test_plugin_dir / "config.json"
        cfg = PluginConfig(
            konoasset_data_dir=str(test_data_dir),
            plugin_data_dir=str(test_plugin_dir),
            api_token="test-env-token",
            require_auth_token=True,
            port=18322,
        )
        cfg.save(cfg_path)

        with patch.dict(os.environ, {"KONOASSET_TEST_ROOT": str(test_root)}):
            server, ctx = create_server(cfg_path, self.ext_dir, host="127.0.0.1", port=0)
            self.assertEqual(ctx.config.port, 18322)
            base = f"http://127.0.0.1:{server.server_address[1]}"
            t = threading.Thread(target=server.serve_forever, daemon=True)
            t.start()
            try:
                req = Request(
                    f"{base}/api/plugins/install/folder",
                    data=json.dumps({"folderPath": str(outside_plugin)}).encode("utf-8"),
                    headers={
                        "Content-Type": "application/json",
                        "X-KonoAsset-Token": ctx.config.api_token,
                    },
                    method="POST",
                )
                with self.assertRaises(HTTPError) as cm:
                    urlopen(req)
                self.assertEqual(cm.exception.code, 400)
                payload = json.loads(cm.exception.read().decode("utf-8"))
                self.assertIn("テスト環境外のパスは使用できません", payload.get("error", ""))
                self.assertFalse((test_plugin_dir / "plugins" / "outside-plugin").exists())

                req_padded = Request(
                    f"{base}/api/plugins/install/folder",
                    data=json.dumps({"folderPath": f"  {outside_plugin}  "}).encode("utf-8"),
                    headers={
                        "Content-Type": "application/json",
                        "X-KonoAsset-Token": ctx.config.api_token,
                    },
                    method="POST",
                )
                with self.assertRaises(HTTPError) as cm2:
                    urlopen(req_padded)
                self.assertEqual(cm2.exception.code, 400)
                payload2 = json.loads(cm2.exception.read().decode("utf-8"))
                self.assertIn("テスト環境外のパスは使用できません", payload2.get("error", ""))
            finally:
                server.shutdown()
                server.server_close()

    def test_offline_init_does_not_crash_on_cp1252_stdout(self) -> None:
        import io
        import sys
        from backend.server import AppContext, _safe_print

        local_dir = self.root / "localappdata" / "dev.konoassets.plus.app"
        local_dir.mkdir(parents=True, exist_ok=True)
        (local_dir / "library-selection.json").write_text(
            json.dumps({"dataDirPath": str(self.data_dir), "shared": False}),
            encoding="utf-8",
        )
        (local_dir / "preference.json").write_text(
            json.dumps({"data": {"dataDirPath": str(self.root / "other_dir")}}),
            encoding="utf-8",
        )
        cfg_path = self.plugin_dir / "config_cp1252.json"
        cfg = PluginConfig(
            konoasset_data_dir=str(self.data_dir),
            plugin_data_dir=str(self.plugin_dir),
            api_token="cp1252-token",
            require_auth_token=True,
        )
        cfg.save(cfg_path)

        raw_buf = io.BytesIO()
        cp1252_out = io.TextIOWrapper(raw_buf, encoding="cp1252", errors="strict")
        with patch.object(sys, "stdout", cp1252_out):
            _safe_print("[konoasset-ext] テスト日本語ログ")
            ctx = AppContext(cfg_path, self.ext_dir, allow_offline=True)
            cp1252_out.flush()
        self.assertIsNone(ctx.library_id)
        output = raw_buf.getvalue().decode("cp1252", errors="replace")
        self.assertIn("[konoasset-ext] library unavailable:", output)

    def test_h02_start_windows_bat_fail_closed_no_python_fallback(self) -> None:
        bat_path = self.ext_dir.parent / "Start_Windows.bat"
        bat = bat_path.read_text(encoding="utf-8")
        self.assertNotIn("backend.server", bat)
        self.assertNotIn("backend\\server.py", bat)
        self.assertNotIn(":USE_PY", bat)
        self.assertIn("goto NO_BRIDGE", bat)
        self.assertIn('set "EXIT_CODE=1"', bat)

    def test_h02_rust_bridge_security_regression_live(self) -> None:
        import socket
        import subprocess
        import time

        ext_root = self.ext_dir.parent
        candidates = [
            ext_root / "rust-bridge" / "target" / "debug" / "KonoAsset-Bridge.exe",
            ext_root / "rust-bridge" / "target" / "x86_64-pc-windows-msvc" / "release" / "KonoAsset-Bridge.exe",
            ext_root / "KonoAsset-Bridge.exe",
        ]
        exe = next((p for p in candidates if p.is_file()), None)
        if exe is None:
            self.skipTest("KonoAsset-Bridge.exe not built yet")

        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.bind(("127.0.0.1", 0))
            port = s.getsockname()[1]

        extra_origin = "http" + "://localhost:3000"
        ext_origin = "chrome-extension" + "://abcdef"
        cfg_path = self.plugin_dir / "rust_sec_config.json"
        cfg_data = {
            "konoasset_data_dir": str(self.data_dir),
            "plugin_data_dir": str(self.plugin_dir),
            "port": port,
            "watch_dirs": [],
            "unity_projects": [],
            "api_token": "rust-sec-token",
            "require_auth_token": True,
            "allowed_origins": [extra_origin],
            "allowed_extension_ids": ["abcdef"],
        }
        cfg_path.write_text(json.dumps(cfg_data), encoding="utf-8")
        base = f"http://127.0.0.1:{port}"

        proc = subprocess.Popen(
            [str(exe), "--config", str(cfg_path)],
            cwd=str(ext_root),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        try:
            ready = False
            for _ in range(40):
                try:
                    with urlopen(f"{base}/api/health", timeout=1) as resp:
                        if resp.status == 200:
                            body = json.loads(resp.read().decode("utf-8"))
                            self.assertEqual(body.get("service"), "konoasset-bridge")
                            ready = True
                            break
                except Exception:
                    time.sleep(0.15)
            self.assertTrue(ready, "rust-bridge failed to start for security regression test")

            # 1) 401 vs 403 separation: missing token -> 401, bad origin -> 403
            with self.assertRaises(HTTPError) as cm:
                urlopen(f"{base}/api/stats")
            self.assertEqual(cm.exception.code, 401)

            with self.assertRaises(HTTPError) as cm:
                urlopen(
                    Request(
                        f"{base}/api/stats",
                        headers={
                            "Origin": "https" + "://evil.example",
                            "X-KonoAsset-Token": "rust-sec-token",
                        },
                    )
                )
            self.assertEqual(cm.exception.code, 403)

            # 2) /api/session disabled with 403 even from Tauri origin
            with self.assertRaises(HTTPError) as cm:
                urlopen(
                    Request(
                        f"{base}/api/session",
                        headers={"Origin": "tauri" + "://localhost"},
                    )
                )
            self.assertEqual(cm.exception.code, 403)

            # 3) H-01 privilege separation: extension & allowed_origins get 403 on admin endpoints
            for bad_origin in (ext_origin, extra_origin):
                for method, ep, payload in (
                    ("POST", "/api/plugins/native-policy", {"allowNativePlugins": True}),
                    ("POST", "/api/mcp/token/reveal", {}),
                    ("POST", "/api/mcp/kill-switch", {}),
                    ("GET", "/api/migration/export", None),
                    ("POST", "/api/unity/send", {}),
                    ("POST", "/api/config", {"allow_write_while_running": True}),
                ):
                    req = Request(
                        f"{base}{ep}",
                        data=json.dumps(payload).encode("utf-8") if payload is not None else None,
                        headers={
                            "Content-Type": "application/json",
                            "Origin": bad_origin,
                            "X-KonoAsset-Token": "rust-sec-token",
                        },
                        method=method,
                    )
                    with self.assertRaises(HTTPError, msg=f"{method} {ep} from {bad_origin}") as cm:
                        urlopen(req)
                    self.assertEqual(cm.exception.code, 403, f"{method} {ep} from {bad_origin}")
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=5)
            if proc.stdout is not None:
                proc.stdout.close()
            if proc.stderr is not None:
                proc.stderr.close()


if __name__ == "__main__":
    unittest.main()
