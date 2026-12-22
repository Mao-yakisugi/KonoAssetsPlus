"""Tests for Unity 1-key switcher, plugin uninstall data-choice/purge, and official bundled pack."""

from __future__ import annotations

import json
import os
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend import plugin_loader as pl
from backend.server import create_server
from backend.window_switcher import (
    HotkeyError,
    UnityWindowSwitcher,
    WindowInfo,
    classify_window,
    parse_hotkey,
)


def _http_json(url: str, *, method: str = "GET", payload: dict | None = None, headers: dict | None = None):
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    req_headers = {"Content-Type": "application/json", **(headers or {})}
    req = urllib.request.Request(url, data=data, headers=req_headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=5) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        try:
            parsed = json.loads(body)
        except Exception:
            parsed = {"raw": body}
        return exc.code, parsed


class TestUnityWindowSwitcher(unittest.TestCase):
    def test_parse_hotkey_valid_and_invalid(self):
        self.assertEqual(parse_hotkey("f9").canonical, "F9")
        self.assertEqual(parse_hotkey("alt + q").canonical, "Alt+Q")
        self.assertEqual(parse_hotkey("shift+ctrl+u").canonical, "Ctrl+Shift+U")
        self.assertEqual(parse_hotkey("ins").canonical, "Insert")

        for bad in ("", "A", "space", "Ctrl", "F9+F10", "UnknownKey"):
            with self.assertRaises(HotkeyError, msg=f"Should reject {bad!r}"):
                parse_hotkey(bad)

    def test_classify_window(self):
        self.assertEqual(
            classify_window(WindowInfo(1, "KonoAsset+Plus", "konoasset.exe", 100)),
            "konoasset",
        )
        self.assertEqual(
            classify_window(WindowInfo(2, "MyProject - Unity 2022.3.22f1", "Unity.exe", 200)),
            "unity",
        )
        # Unity Hub is not Unity Editor
        self.assertIsNone(
            classify_window(WindowInfo(3, "Unity Hub 3.8", "Unity Hub.exe", 300))
        )
        # Shell running KonoAsset bridge must not be misclassified as GUI app
        self.assertIsNone(
            classify_window(WindowInfo(4, "KonoAsset-Ext Bridge", "cmd.exe", 400))
        )

    def test_toggle_between_konoasset_and_unity(self):
        state = {
            "fg": 10,
            "focused": [],
            "windows": [
                WindowInfo(10, "KonoAsset+Plus", "konoasset.exe", 100, minimized=False),
                WindowInfo(20, "AvatarA - Unity", "Unity.exe", 200, minimized=True),
                WindowInfo(21, "AvatarB - Unity", "Unity.exe", 201, minimized=False),
                WindowInfo(30, "Chrome", "chrome.exe", 300, minimized=False),
            ],
        }

        def focus_fn(hwnd: int, minimized: bool) -> bool:
            state["focused"].append((hwnd, minimized))
            state["fg"] = hwnd
            return True

        sw = UnityWindowSwitcher(
            enabled=True,
            hotkey="F9",
            enum_windows_fn=lambda: state["windows"],
            get_foreground_fn=lambda: state["fg"],
            focus_window_fn=focus_fn,
        )

        # KonoAsset foreground -> focuses Unity (non-minimized preferred first)
        r1 = sw.toggle()
        self.assertTrue(r1["ok"])
        self.assertEqual(r1["action"], "to_unity")
        self.assertEqual(state["fg"], 21)

        # Unity foreground -> focuses KonoAsset
        r2 = sw.toggle()
        self.assertTrue(r2["ok"])
        self.assertEqual(r2["action"], "to_konoasset")
        self.assertEqual(state["fg"], 10)

        # Other app foreground -> focuses KonoAsset
        state["fg"] = 30
        r3 = sw.toggle()
        self.assertTrue(r3["ok"])
        self.assertEqual(r3["action"], "to_konoasset")
        self.assertEqual(state["fg"], 10)

        # Remember last Unity window (20) when switching back from KonoAsset
        state["fg"] = 20
        sw.toggle()  # remembers 20 and moves to KonoAsset (10)
        r4 = sw.toggle()  # moves back to 20
        self.assertTrue(r4["ok"])
        self.assertEqual(state["fg"], 20)

    def test_toggle_when_unity_not_running(self):
        sw = UnityWindowSwitcher(
            enabled=True,
            hotkey="F9",
            enum_windows_fn=lambda: [WindowInfo(10, "KonoAsset+Plus", "konoasset.exe", 100)],
            get_foreground_fn=lambda: 10,
            focus_window_fn=lambda _h, _m: True,
        )
        res = sw.toggle()
        self.assertFalse(res["ok"])
        self.assertEqual(res["reason"], "unity_not_running")


class TestUninstallChoiceAndBundledPackAPI(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root_dir = Path(self.tmp.name)
        self.enterContext(patch.dict(os.environ, {"LOCALAPPDATA": str(self.root_dir / "localappdata")}))
        self.kono_dir = self.root_dir / "konoasset_data"
        (self.kono_dir / "metadata").mkdir(parents=True)
        (self.kono_dir / "data").mkdir(parents=True)
        self.plugin_data = self.root_dir / "plugin_data"
        self.plugin_data.mkdir(parents=True)
        self.cfg_file = self.plugin_data / "config.json"
        self.cfg_file.write_text(
            json.dumps(
                {
                    "konoasset_data_dir": str(self.kono_dir),
                    "plugin_data_dir": str(self.plugin_data),
                    "port": 0,
                }
            ),
            encoding="utf-8",
        )
        self.server, self.ctx = create_server(
            config_file=self.cfg_file,
            extension_dir=ROOT / "extension",
            host="127.0.0.1",
            port=0,
        )
        self.port = self.server.server_address[1]
        self.base_url = f"http://127.0.0.1:{self.port}"
        self.headers = {"X-KonoAsset-Token": self.ctx.config.api_token}
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.ctx.hotkey_manager.stop()
        self.ctx.stop_all_native_plugins()
        self.server.shutdown()
        self.server.server_close()
        self.tmp.cleanup()

    def test_bundled_pack_validation_and_install(self):
        st, pack = _http_json(f"{self.base_url}/api/plugins/bundled", headers=self.headers)
        self.assertEqual(st, 200)
        self.assertEqual(pack["totalCount"], 5)
        self.assertEqual(pack["installedCount"], 0)
        ids = {i["id"] for i in pack["items"]}
        self.assertEqual(
            ids,
            {
                "official-asset-notes",
                "official-booth-tag-dictionary",
                "official-theme-pack",
                "official-library-insights",
                "official-outfit-checklist",
            },
        )

        # Install all bundled plugins
        st2, res = _http_json(
            f"{self.base_url}/api/plugins/bundled/install",
            method="POST",
            payload={"overwrite": True},
            headers=self.headers,
        )
        self.assertEqual(st2, 200)
        self.assertTrue(res["ok"])
        self.assertEqual(res["installedCount"], 5)

        # Verify plugins listed and theme pack stays OFF by default while others are ON
        st3, listed = _http_json(f"{self.base_url}/api/plugins", headers=self.headers)
        self.assertEqual(st3, 200)
        by_id = {p["id"]: p for p in listed["plugins"]}
        self.assertTrue(by_id["official-asset-notes"]["enabled"])
        self.assertTrue(by_id["official-booth-tag-dictionary"]["enabled"])
        self.assertFalse(by_id["official-theme-pack"]["enabled"])

    def test_uninstall_keep_data_vs_purge_data_and_reinstall(self):
        # Install official-asset-notes
        _http_json(
            f"{self.base_url}/api/plugins/bundled/install",
            method="POST",
            payload={"pluginIds": ["official-asset-notes"], "overwrite": True},
            headers=self.headers,
        )
        # Save dictionary/numeric note data into plugin storage
        st_s, _ = _http_json(
            f"{self.base_url}/api/plugins/official-asset-notes/storage",
            method="POST",
            payload={"key": "entries_v1", "value": [{"title": "lilToon", "body": "Shadow 0.35"}]},
            headers=self.headers,
        )
        self.assertEqual(st_s, 200)

        # Confirm storageInfo is reported in /api/plugins
        _, listed = _http_json(f"{self.base_url}/api/plugins", headers=self.headers)
        notes = next(p for p in listed["plugins"] if p["id"] == "official-asset-notes")
        self.assertTrue(notes["storageInfo"]["hasData"])
        self.assertEqual(notes["storageInfo"]["keyCount"], 1)

        # 1) Uninstall keeping data (deleteStorage=False)
        st_u1, u1 = _http_json(
            f"{self.base_url}/api/plugins/official-asset-notes/uninstall",
            method="POST",
            payload={"deleteStorage": False},
            headers=self.headers,
        )
        self.assertEqual(st_u1, 200)
        self.assertTrue(u1["keptStorage"])
        self.assertFalse(u1["deletedStorage"])

        # Orphaned storage should be visible
        st_o, orphaned = _http_json(f"{self.base_url}/api/plugins/orphaned-storage", headers=self.headers)
        self.assertEqual(st_o, 200)
        self.assertEqual(orphaned["count"], 1)
        self.assertEqual(orphaned["items"][0]["id"], "official-asset-notes")

        # Reinstall from bundled pack -> saved data must still be intact!
        _http_json(
            f"{self.base_url}/api/plugins/bundled/install",
            method="POST",
            payload={"pluginIds": ["official-asset-notes"], "overwrite": True},
            headers=self.headers,
        )
        st_g, got = _http_json(
            f"{self.base_url}/api/plugins/official-asset-notes/storage",
            headers=self.headers,
        )
        self.assertEqual(st_g, 200)
        self.assertEqual(got["storage"]["entries_v1"][0]["body"], "Shadow 0.35")

        # 2) Uninstall keeping data, then explicitly purge orphaned storage
        _http_json(
            f"{self.base_url}/api/plugins/official-asset-notes/uninstall",
            method="POST",
            payload={"deleteStorage": False},
            headers=self.headers,
        )
        st_p, purged = _http_json(
            f"{self.base_url}/api/plugins/official-asset-notes/purge-storage",
            method="POST",
            payload={},
            headers=self.headers,
        )
        self.assertEqual(st_p, 200)
        self.assertTrue(purged["purged"])
        _, orphaned2 = _http_json(f"{self.base_url}/api/plugins/orphaned-storage", headers=self.headers)
        self.assertEqual(orphaned2["count"], 0)

        # 3) Install again, write data, then uninstall with deleteStorage=True -> everything gone
        _http_json(
            f"{self.base_url}/api/plugins/bundled/install",
            method="POST",
            payload={"pluginIds": ["official-asset-notes"], "overwrite": True},
            headers=self.headers,
        )
        _http_json(
            f"{self.base_url}/api/plugins/official-asset-notes/storage",
            method="POST",
            payload={"key": "entries_v1", "value": [{"title": "Temp", "body": "Delete me"}]},
            headers=self.headers,
        )
        st_u2, u2 = _http_json(
            f"{self.base_url}/api/plugins/official-asset-notes/uninstall",
            method="POST",
            payload={"deleteStorage": True},
            headers=self.headers,
        )
        self.assertEqual(st_u2, 200)
        self.assertTrue(u2["deletedStorage"])
        self.assertFalse(u2["keptStorage"])
        _, orphaned3 = _http_json(f"{self.base_url}/api/plugins/orphaned-storage", headers=self.headers)
        self.assertEqual(orphaned3["count"], 0)

    def test_initial_bundled_plugins_runs_only_once(self):
        r1 = self.ctx.ensure_initial_bundled_plugins()
        self.assertTrue(r1["ok"])
        self.assertEqual(r1["installedCount"], 5)
        self.assertTrue(self.ctx.config.bundled_plugins_initialized)

        # User deletes a bundled plugin; calling ensure_initial_bundled_plugins again must not resurrect it
        plugins_dir = self.plugin_data / "plugins"
        pl.uninstall_plugin(plugins_dir, "official-theme-pack", delete_storage=True)
        r2 = self.ctx.ensure_initial_bundled_plugins()
        self.assertTrue(r2["skipped"])
        listed = pl.list_plugins(plugins_dir)
        self.assertNotIn("official-theme-pack", {p["id"] for p in listed["plugins"]})

    def test_shortcuts_http_api(self):
        st, data = _http_json(f"{self.base_url}/api/shortcuts/status", headers=self.headers)
        self.assertEqual(st, 200)
        self.assertTrue(data["appShortcutsEnabled"])
        self.assertEqual(data["unityToggle"]["hotkey"], "F9")
        self.assertEqual(data["appShortcutBindings"]["search"], "Ctrl+K")
        self.assertEqual(data["appShortcutBindings"]["openPlugins"], "Alt+L")

        st2, updated = _http_json(
            f"{self.base_url}/api/shortcuts/config",
            method="POST",
            payload={
                "unityToggleHotkey": "alt+q",
                "unityToggleEnabled": True,
                "appShortcutsEnabled": False,
                "appShortcutBindings": {
                    "search": "ctrl+shift+f",
                    "openPlugins": "",
                    "openHelp": "f1",
                },
            },
            headers=self.headers,
        )
        self.assertEqual(st2, 200)
        self.assertEqual(updated["unityToggle"]["hotkey"], "Alt+Q")
        self.assertFalse(updated["appShortcutsEnabled"])
        self.assertEqual(updated["appShortcutBindings"]["search"], "Ctrl+Shift+F")
        self.assertEqual(updated["appShortcutBindings"]["openPlugins"], "")
        self.assertEqual(updated["appShortcutBindings"]["openHelp"], "F1")
        self.assertEqual(updated["appShortcutBindings"]["openSettings"], "Alt+P")

        # Reset custom app shortcuts back to defaults
        st_rst, reset_res = _http_json(
            f"{self.base_url}/api/shortcuts/config",
            method="POST",
            payload={"resetAppShortcuts": True},
            headers=self.headers,
        )
        self.assertEqual(st_rst, 200)
        self.assertEqual(reset_res["appShortcutBindings"]["search"], "Ctrl+K")
        self.assertEqual(reset_res["appShortcutBindings"]["openPlugins"], "Alt+L")

        # Reject invalid app shortcut binding
        st_bad_app, bad_app = _http_json(
            f"{self.base_url}/api/shortcuts/config",
            method="POST",
            payload={"appShortcutBindings": {"search": "Ctrl+Alt"}},
            headers=self.headers,
        )
        self.assertEqual(st_bad_app, 400)
        self.assertIn("error", bad_app)

        # Reject dangerous bare letter key
        st3, bad = _http_json(
            f"{self.base_url}/api/shortcuts/config",
            method="POST",
            payload={"unityToggleHotkey": "A"},
            headers=self.headers,
        )
        self.assertEqual(st3, 400)
        self.assertIn("error", bad)

    def test_booth_tags_fetch_api_and_validation(self):
        mock_data = {
            5550001: {
                "title": "Gothic Dress",
                "creator": "ShopA",
                "category_hint": "3D衣装",
                "tags": ["VRChat", "マヌカ対応", "ゴシック衣装"],
                "shop_item_url": "https://shopa.booth.pm/items/5550001",
            }
        }

        def fake_fetcher(bid: int):
            if bid in mock_data:
                return mock_data[bid]
            raise RuntimeError("HTTP 404")

        self.ctx.booth_item_fetcher = fake_fetcher

        # Fetch deduplicated valid + missing item (partial error + non-zero delay handled gracefully)
        st, res = _http_json(
            f"{self.base_url}/api/booth/tags/fetch",
            method="POST",
            payload={"boothItemIds": [5550001, 5550001, 9999999], "delaySec": 0.01},
            headers=self.headers,
        )
        self.assertEqual(st, 200)
        self.assertTrue(res["ok"])
        self.assertEqual(res["fetchedCount"], 1)
        self.assertEqual(res["errorCount"], 1)
        self.assertEqual(res["items"][0]["boothItemId"], 5550001)
        self.assertEqual(res["items"][0]["tags"], ["VRChat", "マヌカ対応", "ゴシック衣装"])
        self.assertEqual(res["errors"][0]["boothItemId"], 9999999)

        # Reject empty list, negative ID, and >20 items
        for bad_payload in (
            {"boothItemIds": []},
            {"boothItemIds": [-5]},
            {"boothItemIds": list(range(1, 22))},
        ):
            st_bad, err_body = _http_json(
                f"{self.base_url}/api/booth/tags/fetch",
                method="POST",
                payload=bad_payload,
                headers=self.headers,
            )
            self.assertEqual(st_bad, 400)
            self.assertIn("error", err_body)

    def test_booth_tag_dictionary_uninstall_keep_and_reinstall(self):
        _http_json(
            f"{self.base_url}/api/plugins/bundled/install",
            method="POST",
            payload={"pluginIds": ["official-booth-tag-dictionary"], "overwrite": True},
            headers=self.headers,
        )
        sample_dict = [
            {
                "id": "e1",
                "tag": "マヌカ",
                "category": "アバター",
                "aliases": ["Manuka対応", "マヌカ対応"],
                "autoTags": ["対応衣装"],
                "note": "素体互換メモ",
            }
        ]
        st_w, _ = _http_json(
            f"{self.base_url}/api/plugins/official-booth-tag-dictionary/storage",
            method="POST",
            payload={"key": "booth_tag_dict_v1", "value": sample_dict},
            headers=self.headers,
        )
        self.assertEqual(st_w, 200)

        # Uninstall body only -> reinstall -> dictionary survives
        st_u, u_res = _http_json(
            f"{self.base_url}/api/plugins/official-booth-tag-dictionary/uninstall",
            method="POST",
            payload={"deleteStorage": False},
            headers=self.headers,
        )
        self.assertEqual(st_u, 200)
        self.assertTrue(u_res["keptStorage"])

        _http_json(
            f"{self.base_url}/api/plugins/bundled/install",
            method="POST",
            payload={"pluginIds": ["official-booth-tag-dictionary"], "overwrite": True},
            headers=self.headers,
        )
        st_r, got = _http_json(
            f"{self.base_url}/api/plugins/official-booth-tag-dictionary/storage",
            headers=self.headers,
        )
        self.assertEqual(st_r, 200)
        self.assertEqual(got["storage"]["booth_tag_dict_v1"][0]["tag"], "マヌカ")


if __name__ == "__main__":
    unittest.main()
