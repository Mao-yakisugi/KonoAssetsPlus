"""Unit and HTTP integration tests for LiteLoaderQQNT-style Plugin Foundation (Phase 1)."""

from __future__ import annotations

import json
import os
import shutil
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from backend import plugin_loader
from backend.config import PluginConfig
from backend.server import create_server


class PluginLoaderTests(unittest.TestCase):
    def test_pack_at_fixed_nested_location(self) -> None:
        root = self.root / "bundled_plugins"
        nested = root / "bundled_plugins"
        shutil.copytree(Path(__file__).resolve().parents[1] / "bundled_plugins", nested)
        pack = plugin_loader.list_bundled_plugins(root, self.plugins_dir)
        self.assertEqual(pack["totalCount"], 5)
        installed = plugin_loader.install_bundled_plugins(root, self.plugins_dir)
        self.assertEqual(installed["installedCount"], 5)
        self.assertEqual(len(plugin_loader._collect_bundled_official_hashes(root)), 5)
        shutil.copytree(nested / "official-asset-notes", nested / "duplicate")
        with self.assertRaises(plugin_loader.PluginError):
            plugin_loader.install_bundled_plugins(root, self.plugins_dir)

    def test_linked_pack_is_not_trusted(self) -> None:
        root = self.root / "bundled_plugins"
        root.mkdir()
        with patch.object(plugin_loader, "_is_link", side_effect=lambda path: path == root):
            self.assertEqual(plugin_loader._collect_bundled_official_hashes(root), {})
            with self.assertRaises(plugin_loader.PluginPathError):
                plugin_loader.install_bundled_plugins(root, self.plugins_dir)

    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.enterContext(patch.dict(os.environ, {"LOCALAPPDATA": str(self.root / "localappdata")}))
        self.data_dir = self.root / "konoasset_data"
        self.plugin_data_dir = self.root / "plugin_data"
        self.plugins_dir = self.plugin_data_dir / "plugins"
        (self.data_dir / "metadata").mkdir(parents=True)
        (self.data_dir / "data").mkdir(parents=True)
        self.plugins_dir.mkdir(parents=True)

        self.sample_dir = Path(__file__).resolve().parent.parent / "sample_plugins" / "hello-plugin"
        shutil.copytree(self.sample_dir, self.plugins_dir / "hello-plugin")

        self.cfg_path = self.plugin_data_dir / "config.json"
        PluginConfig(
            konoasset_data_dir=str(self.data_dir),
            plugin_data_dir=str(self.plugin_data_dir),
        ).save(self.cfg_path)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_1_sample_plugin_detected_and_default_disabled(self) -> None:
        res = plugin_loader.list_plugins(self.plugins_dir)
        self.assertEqual(res["errorCount"], 0)
        self.assertEqual(res["enabledCount"], 0)
        self.assertEqual(len(res["plugins"]), 1)
        p = res["plugins"][0]
        self.assertEqual(p["id"], "hello-plugin")
        self.assertFalse(p["enabled"])
        self.assertEqual(p["injects"]["renderer"], "renderer.js")
        self.assertEqual(p["injects"]["css"], "style.css")

    def test_2_toggle_persists_enabled_state(self) -> None:
        plugin_loader.set_plugin_enabled(self.plugins_dir, "hello-plugin", True)
        res_on = plugin_loader.list_plugins(self.plugins_dir)
        self.assertEqual(res_on["enabledCount"], 1)
        self.assertTrue(res_on["plugins"][0]["enabled"])

        plugin_loader.set_plugin_enabled(self.plugins_dir, "hello-plugin", False)
        res_off = plugin_loader.list_plugins(self.plugins_dir)
        self.assertEqual(res_off["enabledCount"], 0)
        self.assertFalse(res_off["plugins"][0]["enabled"])

    def test_3_invalid_manifest_isolated_without_crashing(self) -> None:
        bad_missing = self.plugins_dir / "bad-missing"
        bad_missing.mkdir()
        (bad_missing / "manifest.json").write_text(json.dumps({"name": "NoID"}), encoding="utf-8")

        bad_id = self.plugins_dir / "bad-id"
        bad_id.mkdir()
        (bad_id / "manifest.json").write_text(
            json.dumps({"id": "INVALID ID!!", "name": "Bad", "version": "1.0.0"}),
            encoding="utf-8",
        )

        res = plugin_loader.list_plugins(self.plugins_dir)
        by_dir = {p["dirName"]: p for p in res["plugins"]}
        self.assertIsNone(by_dir["hello-plugin"]["error"])
        self.assertIsNotNone(by_dir["bad-missing"]["error"])
        self.assertIn("Missing required manifest fields", by_dir["bad-missing"]["error"])
        self.assertIsNotNone(by_dir["bad-id"]["error"])
        self.assertIn("Invalid plugin id", by_dir["bad-id"]["error"])
        self.assertEqual(res["errorCount"], 2)

    def test_4_traversal_and_disallowed_extensions_rejected(self) -> None:
        evil = self.plugins_dir / "evil-plugin"
        evil.mkdir()
        (evil / "main.py").write_text("print('nope')", encoding="utf-8")
        (evil / "run.exe").write_bytes(b"MZ")
        (evil / "manifest.json").write_text(
            json.dumps({
                "id": "evil-plugin",
                "name": "Evil",
                "version": "1.0.0",
                "injects": {"renderer": "../hello-plugin/renderer.js"},
            }),
            encoding="utf-8",
        )
        res = plugin_loader.list_plugins(self.plugins_dir)
        by_dir = {p["dirName"]: p for p in res["plugins"]}
        self.assertIsNotNone(by_dir["evil-plugin"]["error"])

        for bad_rel in ("../hello-plugin/renderer.js", "..%2fhello-plugin%2frenderer.js", "main.py", "run.exe"):
            with self.assertRaises(plugin_loader.PluginPathError):
                plugin_loader.resolve_plugin_asset(self.plugins_dir, "evil-plugin", bad_rel)

    def test_5_plugin_storage_isolated(self) -> None:
        other = self.plugins_dir / "other-plugin"
        other.mkdir()
        (other / "manifest.json").write_text(
            json.dumps({"id": "other-plugin", "name": "Other", "version": "1.0.0"}),
            encoding="utf-8",
        )

        with self.assertRaises(plugin_loader.PluginError):
            plugin_loader.require_permission(self.plugins_dir, "other-plugin", "storage")
        plugin_loader.require_permission(self.plugins_dir, "hello-plugin", "storage")
        plugin_loader.set_plugin_storage(self.plugins_dir, "hello-plugin", "greeting", "hello")
        plugin_loader.set_plugin_storage(self.plugins_dir, "other-plugin", "greeting", "other")

        self.assertEqual(plugin_loader.get_plugin_storage(self.plugins_dir, "hello-plugin")["greeting"], "hello")
        self.assertEqual(plugin_loader.get_plugin_storage(self.plugins_dir, "other-plugin")["greeting"], "other")

    def test_6_http_endpoints_and_origin_403(self) -> None:
        ext_dir = Path(__file__).resolve().parent.parent / "extension"
        server, ctx = create_server(self.cfg_path, ext_dir, port=0)
        port = server.server_address[1]
        headers = {"X-KonoAsset-Token":ctx.config.api_token}
        t = threading.Thread(target=server.serve_forever, daemon=True)
        t.start()
        try:
            with self.assertRaises(HTTPError) as denied:
                urlopen(f"http://127.0.0.1:{port}/api/plugins")
            self.assertEqual(denied.exception.code, 403)
            # GET /api/plugins
            with urlopen(Request(f"http://127.0.0.1:{port}/api/plugins", headers=headers)) as r:
                self.assertEqual(r.status, 200)
                data = json.loads(r.read().decode("utf-8"))
                self.assertEqual(len(data["plugins"]), 1)

            # GET valid plugin asset with nosniff header
            with urlopen(Request(f"http://127.0.0.1:{port}/api/plugins/hello-plugin/files/renderer.js", headers=headers)) as r:
                self.assertEqual(r.status, 200)
                self.assertEqual(r.headers.get("X-Content-Type-Options"), "nosniff")
                self.assertIn("application/javascript", r.headers.get("Content-Type", ""))

            # GET traversal / disallowed extension rejected with 400
            for bad in ("..%2fhello-plugin%2fmanifest.json", "main.py"):
                req = Request(f"http://127.0.0.1:{port}/api/plugins/hello-plugin/files/{bad}",headers=headers)
                with self.assertRaises(HTTPError) as cm:
                    urlopen(req)
                self.assertEqual(cm.exception.code, 400)

            # POST with disallowed Origin returns HTTP 403
            req_bad_origin = Request(
                f"http://127.0.0.1:{port}/api/plugins/hello-plugin/toggle",
                data=json.dumps({"enabled": True}).encode("utf-8"),
                headers={
                    "Content-Type": "application/json",
                    "Origin": "https://evil.example.com",
                },
                method="POST",
            )
            with self.assertRaises(HTTPError) as cm:
                urlopen(req_bad_origin)
            self.assertEqual(cm.exception.code, 403)
        finally:
            server.shutdown()
            server.server_close()

    def test_7_provenance_homepage_and_official_verification(self) -> None:
        # 1) Author + GitHub link -> standard
        gh_dir = self.plugins_dir / "gh-plugin"
        gh_dir.mkdir()
        (gh_dir / "manifest.json").write_text(
            json.dumps({
                "id": "gh-plugin",
                "name": "GitHub Plugin",
                "version": "1.0.0",
                "author": "Alice",
                "homepage": "https://github.com/alice/konoasset-plugin",
            }),
            encoding="utf-8",
        )

        # 2) Author + BOOTH link -> standard
        booth_dir = self.plugins_dir / "booth-plugin"
        booth_dir.mkdir()
        (booth_dir / "manifest.json").write_text(
            json.dumps({
                "id": "booth-plugin",
                "name": "BOOTH Plugin",
                "version": "1.0.0",
                "author": "Bob",
                "repository": "https://bob.booth.pm/items/123456",
            }),
            encoding="utf-8",
        )

        # 3) Missing author & homepage -> still loads, marked low_trust
        anon_dir = self.plugins_dir / "anon-plugin"
        anon_dir.mkdir()
        (anon_dir / "manifest.json").write_text(
            json.dumps({
                "id": "anon-plugin",
                "name": "Anonymous Plugin",
                "version": "1.0.0",
            }),
            encoding="utf-8",
        )

        # 4) Non-GitHub/BOOTH https URL -> low_trust with github_or_booth reason
        web_dir = self.plugins_dir / "web-plugin"
        web_dir.mkdir()
        (web_dir / "manifest.json").write_text(
            json.dumps({
                "id": "web-plugin",
                "name": "Personal Site Plugin",
                "version": "1.0.0",
                "author": "Carol",
                "homepage": "https://example.com/my-plugin",
            }),
            encoding="utf-8",
        )

        # 5) Dangerous URL scheme (javascript:) -> stripped with warning, marked low_trust
        bad_url_dir = self.plugins_dir / "bad-url-plugin"
        bad_url_dir.mkdir()
        (bad_url_dir / "manifest.json").write_text(
            json.dumps({
                "id": "bad-url-plugin",
                "name": "Bad URL Plugin",
                "version": "1.0.0",
                "author": "Dave",
                "homepage": "javascript:alert(1)",
            }),
            encoding="utf-8",
        )

        # 6) Official bundled plugin vs spoofed official ID
        bundled_dir = Path(__file__).resolve().parent.parent / "bundled_plugins"
        plugin_loader.install_bundled_plugins(
            bundled_dir,
            self.plugins_dir,
            plugin_ids=["official-asset-notes"],
            overwrite=True,
        )
        spoof_dir = self.plugins_dir / "official-theme-pack"
        spoof_dir.mkdir()
        (spoof_dir / "manifest.json").write_text(
            json.dumps({
                "id": "official-theme-pack",
                "name": "Fake Official",
                "version": "9.9.9",
                "author": "KonoAsset+Plus Official",
            }),
            encoding="utf-8",
        )

        listed = plugin_loader.list_plugins(self.plugins_dir, bundled_dir=bundled_dir)
        by_id = {p["id"]: p for p in listed["plugins"]}

        self.assertEqual(by_id["gh-plugin"]["sourceKind"], "github")
        self.assertEqual(by_id["gh-plugin"]["provenance"]["level"], "standard")
        self.assertEqual(by_id["gh-plugin"]["provenance"]["missing"], [])

        self.assertEqual(by_id["booth-plugin"]["sourceKind"], "booth")
        self.assertEqual(by_id["booth-plugin"]["provenance"]["level"], "standard")
        self.assertEqual(by_id["booth-plugin"]["provenance"]["missing"], [])

        self.assertIsNone(by_id["anon-plugin"]["error"])
        self.assertEqual(by_id["anon-plugin"]["provenance"]["level"], "low_trust")
        self.assertEqual(by_id["anon-plugin"]["provenance"]["missing"], ["author", "homepage"])

        self.assertEqual(by_id["web-plugin"]["sourceKind"], "web")
        self.assertEqual(by_id["web-plugin"]["provenance"]["level"], "low_trust")
        self.assertEqual(by_id["web-plugin"]["provenance"]["missing"], ["github_or_booth"])

        self.assertEqual(by_id["bad-url-plugin"]["homepage"], "")
        self.assertEqual(by_id["bad-url-plugin"]["provenance"]["level"], "low_trust")
        self.assertIn("homepage", by_id["bad-url-plugin"]["provenance"]["missing"])
        self.assertTrue(any("homepage" in w for w in by_id["bad-url-plugin"]["warnings"]))

        self.assertEqual(by_id["official-asset-notes"]["provenance"]["level"], "official")
        self.assertTrue(by_id["official-asset-notes"]["provenance"]["official"])

        self.assertFalse(by_id["official-theme-pack"]["provenance"]["official"])
        self.assertEqual(by_id["official-theme-pack"]["provenance"]["level"], "low_trust")

    def test_8_theme_media_upload_range_magic_and_cleanup(self) -> None:
        theme_dir = self.plugins_dir / "theme-studio-test"
        theme_dir.mkdir()
        (theme_dir / "manifest.json").write_text(
            json.dumps({
                "id": "theme-studio-test",
                "name": "Theme Studio Test",
                "version": "1.0.0",
                "permissions": ["theme", "storage"],
            }),
            encoding="utf-8",
        )
        no_theme_dir = self.plugins_dir / "no-theme-plugin"
        no_theme_dir.mkdir()
        (no_theme_dir / "manifest.json").write_text(
            json.dumps({
                "id": "no-theme-plugin",
                "name": "No Theme",
                "version": "1.0.0",
                "permissions": ["storage"],
            }),
            encoding="utf-8",
        )

        # Valid GIF, MP4, TTF/WOFF2 magic headers
        gif_bytes = b"GIF89a\x01\x00\x01\x00\x80\x00\x00\x00\x00\x00\xff\xff\xff!\xf9\x04\x01\x00\x00\x00\x00,\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;"
        mp4_bytes = b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom" + (b"\x00" * 64)
        woff2_bytes = b"wOF2\x00\x01\x00\x00" + (b"\x00" * 32)
        fake_gif = b"<script>alert(1)</script>"

        with self.assertRaises(plugin_loader.PluginError):
            plugin_loader.save_plugin_media(self.plugins_dir, "theme-studio-test", "bg_media", "evil.gif", fake_gif)

        with self.assertRaises(plugin_loader.PluginError):
            plugin_loader.save_plugin_media(self.plugins_dir, "theme-studio-test", "../escape", "ok.gif", gif_bytes)

        saved_gif = plugin_loader.save_plugin_media(
            self.plugins_dir, "theme-studio-test", "bg_media", "my bg.gif", gif_bytes
        )
        self.assertEqual(saved_gif["kind"], "image")
        self.assertEqual(saved_gif["ext"], ".gif")

        saved_font = plugin_loader.save_plugin_media(
            self.plugins_dir, "theme-studio-test", "custom_font", "MyFont.woff2", woff2_bytes
        )
        self.assertEqual(saved_font["kind"], "font")

        # HTTP endpoint test (binary upload, Range 206 streaming, permission check, delete)
        ext_dir = Path(__file__).resolve().parent.parent / "extension"
        server, ctx = create_server(self.cfg_path, ext_dir, port=0)
        port = server.server_address[1]
        t = threading.Thread(target=server.serve_forever, daemon=True)
        t.start()
        try:
            base = f"http://127.0.0.1:{port}"
            headers = {"Origin": "http://tauri.localhost", "X-KonoAsset-Token": ctx.config.api_token}

            # Missing theme permission -> 400
            req_denied = Request(
                f"{base}/api/plugins/no-theme-plugin/media",
                headers=headers,
            )
            with self.assertRaises(HTTPError) as cm:
                urlopen(req_denied)
            self.assertEqual(cm.exception.code, 400)

            # Upload MP4 directly as binary octet-stream (overwrites bg_media slot)
            req_up = Request(
                f"{base}/api/plugins/theme-studio-test/media/bg_media",
                data=mp4_bytes,
                method="POST",
                headers={
                    **headers,
                    "Content-Type": "application/octet-stream",
                    "X-Filename": "loop_bg.mp4",
                },
            )
            with urlopen(req_up) as resp:
                self.assertEqual(resp.status, 200)
                up_data = json.loads(resp.read().decode("utf-8"))
            self.assertEqual(up_data["kind"], "video")
            self.assertEqual(up_data["mime"], "video/mp4")

            # List media
            req_list = Request(f"{base}/api/plugins/theme-studio-test/media", headers=headers)
            with urlopen(req_list) as resp:
                listed = json.loads(resp.read().decode("utf-8"))
            self.assertIn("bg_media", listed["media"])
            self.assertIn("custom_font", listed["media"])
            self.assertEqual(listed["media"]["bg_media"]["ext"], ".mp4")

            # Range request (206 Partial Content)
            req_range = Request(
                f"{base}/api/plugins/theme-studio-test/media/bg_media",
                headers={**headers, "Range": "bytes=0-15"},
            )
            with urlopen(req_range) as resp:
                self.assertEqual(resp.status, 206)
                self.assertEqual(resp.headers.get("Accept-Ranges"), "bytes")
                self.assertEqual(resp.headers.get("Content-Range"), f"bytes 0-15/{len(mp4_bytes)}")
                self.assertEqual(resp.read(), mp4_bytes[:16])

            # Delete one slot
            req_del = Request(
                f"{base}/api/plugins/theme-studio-test/media/bg_media/delete",
                data=b"{}",
                method="POST",
                headers={**headers, "Content-Type": "application/json"},
            )
            with urlopen(req_del) as resp:
                self.assertEqual(resp.status, 200)
            self.assertNotIn("bg_media", plugin_loader.list_plugin_media(self.plugins_dir, "theme-studio-test"))

            # Uninstall with delete_storage=True cleans up remaining media folder
            plugin_loader.uninstall_plugin(self.plugins_dir, "theme-studio-test", delete_storage=True)
            media_folder = self.plugins_dir / plugin_loader.PLUGIN_MEDIA_DIRNAME / "theme-studio-test"
            self.assertFalse(media_folder.exists())
        finally:
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    unittest.main()
