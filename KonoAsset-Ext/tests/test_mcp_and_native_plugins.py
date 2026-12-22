"""Comprehensive tests for Phase 3 Hybrid Plugin & Built-in MCP Hub (Step 1 + Step 2)."""

from __future__ import annotations

import base64
import io
import json
import os
import shutil
import tempfile
import threading
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from backend.config import PluginConfig
from backend.server import create_server


def _zip_directory(src_dir: Path) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for p in sorted(src_dir.rglob("*")):
            if p.is_file() and "__pycache__" not in p.parts:
                zf.write(p, p.relative_to(src_dir).as_posix())
    return buf.getvalue()


class McpAndNativePluginsTests(unittest.TestCase):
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

        # Seed a minimal avatar & wearable asset in KonoAsset metadata
        (self.data_dir / "metadata" / "avatars.json").write_text(
            json.dumps({
                "version": 3,
                "data": [
                    {
                        "id": "av-001",
                        "description": {
                            "name": "Sesenola",
                            "creator": "TestCreator",
                            "imageFilename": None,
                            "tags": ["Original"],
                            "memo": "",
                            "boothItemId": 1001,
                            "dependencies": [],
                            "createdAt": 1700000000000,
                            "publishedAt": 1700000000000,
                        },
                    }
                ],
            }),
            encoding="utf-8",
        )
        (self.data_dir / "metadata" / "avatarWearables.json").write_text(
            json.dumps({
                "version": 3,
                "data": [
                    {
                        "id": "wr-001",
                        "description": {
                            "name": "SkyBlue Dress",
                            "creator": "DressMaker",
                            "imageFilename": None,
                            "tags": ["Dress", "SkyBlue"],
                            "memo": "",
                            "boothItemId": 2002,
                            "dependencies": [],
                            "createdAt": 1700000000000,
                            "publishedAt": 1700000000000,
                        },
                        "category": "Dress",
                        "supportedAvatars": ["Sesenola"],
                    }
                ],
            }),
            encoding="utf-8",
        )

        self.cfg_path = self.plugin_data_dir / "config.json"
        PluginConfig(
            konoasset_data_dir=str(self.data_dir),
            plugin_data_dir=str(self.plugin_data_dir),
        ).save(self.cfg_path)

        ext_dir = Path(__file__).resolve().parent.parent / "extension"
        self.server, self.ctx = create_server(self.cfg_path, ext_dir, port=0)
        self.port = self.server.server_address[1]
        self.base_url = f"http://127.0.0.1:{self.port}"
        self.api_headers = {"X-KonoAsset-Token": self.ctx.config.api_token}
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self) -> None:
        self.ctx.stop_all_native_plugins()
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2.0)
        self.tmp.cleanup()

    def _api(self, method: str, path: str, body: dict | None = None) -> tuple[int, dict]:
        headers = dict(self.api_headers)
        data = None
        if body is not None:
            headers["Content-Type"] = "application/json"
            data = json.dumps(body).encode("utf-8")
        req = Request(f"{self.base_url}{path}", data=data, headers=headers, method=method)
        try:
            with urlopen(req, timeout=10) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))
        except HTTPError as exc:
            raw = exc.read().decode("utf-8", errors="replace")
            try:
                return exc.code, json.loads(raw)
            except Exception:
                return exc.code, {"raw": raw}

    def _mcp(self, payload: dict, token: str | None = None, origin: str | None = None) -> tuple[int, dict]:
        headers = {"Content-Type": "application/json"}
        if token:
            headers["Authorization"] = f"Bearer {token}"
        if origin:
            headers["Origin"] = origin
        req = Request(
            f"{self.base_url}/mcp",
            data=json.dumps(payload).encode("utf-8"),
            headers=headers,
            method="POST",
        )
        try:
            with urlopen(req, timeout=15) as resp:
                raw = resp.read().decode("utf-8").strip()
                return resp.status, json.loads(raw) if raw else {}
        except HTTPError as exc:
            raw = exc.read().decode("utf-8", errors="replace")
            try:
                return exc.code, json.loads(raw)
            except Exception:
                return exc.code, {"raw": raw}

    def test_1_builtin_mcp_auth_core_tools_and_token_rotation(self) -> None:
        # Disabled by default -> 503
        code, _ = self._mcp({"jsonrpc": "2.0", "id": 1, "method": "initialize"})
        self.assertEqual(code, 503)

        # Enable MCP -> auto-generates dedicated Bearer token
        code, cfg_res = self._api("POST", "/api/mcp/config", {"enabled": True})
        self.assertEqual(code, 200)
        token = cfg_res["token"]
        self.assertTrue(len(token) >= 20)

        # Public config must NOT leak mcp_token
        code, pub_cfg = self._api("GET", "/api/config")
        self.assertEqual(code, 200)
        self.assertNotIn("mcp_token", pub_cfg)
        self.assertTrue(pub_cfg["mcp_token_configured"])

        # Missing / wrong token -> 401; disallowed Origin -> 403
        self.assertEqual(self._mcp({"jsonrpc": "2.0", "id": 1, "method": "ping"})[0], 401)
        self.assertEqual(self._mcp({"jsonrpc": "2.0", "id": 1, "method": "ping"}, token="wrong")[0], 401)
        self.assertEqual(
            self._mcp({"jsonrpc": "2.0", "id": 1, "method": "ping"}, token=token, origin="https://evil.example")[0],
            403,
        )

        # Initialize & list core tools
        code, init_res = self._mcp({"jsonrpc": "2.0", "id": 1, "method": "initialize"}, token=token)
        self.assertEqual(code, 200)
        self.assertEqual(init_res["result"]["serverInfo"]["name"], "konoasset-plus-mcp")

        code, list_res = self._mcp({"jsonrpc": "2.0", "id": 2, "method": "tools/list"}, token=token)
        self.assertEqual(code, 200)
        tool_names = {t["name"] for t in list_res["result"]["tools"]}
        self.assertIn("konoasset.list_assets", tool_names)
        self.assertIn("konoasset.get_statistics", tool_names)
        self.assertGreaterEqual(len(tool_names), 6)

        # Call konoasset.list_assets with avatar filter
        code, call_res = self._mcp(
            {
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": {"name": "konoasset.list_assets", "arguments": {"avatar": "Sesenola"}},
            },
            token=token,
        )
        self.assertEqual(code, 200)
        parsed = json.loads(call_res["result"]["content"][0]["text"])
        self.assertEqual(parsed["totalMatched"], 1)
        self.assertEqual(parsed["items"][0]["name"], "SkyBlue Dress")

        # Rotate token -> old token rejected, new token works
        code, rot = self._api("POST", "/api/mcp/token/rotate", {})
        self.assertEqual(code, 200)
        new_token = rot["token"]
        self.assertNotEqual(new_token, token)
        self.assertEqual(self._mcp({"jsonrpc": "2.0", "id": 4, "method": "ping"}, token=token)[0], 401)
        self.assertEqual(self._mcp({"jsonrpc": "2.0", "id": 5, "method": "ping"}, token=new_token)[0], 200)

    def test_2_sandbox_declarative_mcp_tools_namespaced(self) -> None:
        _, cfg_res = self._api("POST", "/api/mcp/config", {"enabled": True})
        token = cfg_res["token"]

        # Create a safe sandbox plugin declaring mcp:tools
        sbx_dir = self.plugins_dir / "avatar-mcp-sbx"
        sbx_dir.mkdir()
        (sbx_dir / "manifest.json").write_text(
            json.dumps({
                "id": "avatar-mcp-sbx",
                "runtime": "sandbox",
                "name": "Avatar MCP Sandbox",
                "version": "1.0.0",
                "permissions": ["assets:read", "mcp:tools"],
                "mcp": {
                    "tools": [
                        {
                            "name": "search_dress",
                            "description": "Search dresses",
                            "readOnly": True,
                            "inputSchema": {"type": "object", "properties": {"query": {"type": "string"}}},
                        }
                    ]
                },
            }),
            encoding="utf-8",
        )

        # Disabled plugin tools must not appear yet
        _, list_before = self._mcp({"jsonrpc": "2.0", "id": 1, "method": "tools/list"}, token=token)
        self.assertNotIn(
            "plugin.avatar-mcp-sbx.search_dress",
            [t["name"] for t in list_before["result"]["tools"]],
        )

        # Enable sandbox plugin -> tool appears with strict plugin.<id>.<tool> prefix
        code, _ = self._api("POST", "/api/plugins/avatar-mcp-sbx/toggle", {"enabled": True})
        self.assertEqual(code, 200)

        _, list_after = self._mcp({"jsonrpc": "2.0", "id": 2, "method": "tools/list"}, token=token)
        self.assertIn(
            "plugin.avatar-mcp-sbx.search_dress",
            [t["name"] for t in list_after["result"]["tools"]],
        )

        code, call_res = self._mcp(
            {
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": {"name": "plugin.avatar-mcp-sbx.search_dress", "arguments": {"query": "SkyBlue"}},
            },
            token=token,
        )
        self.assertEqual(code, 200)
        body = json.loads(call_res["result"]["content"][0]["text"])
        self.assertEqual(body["pluginId"], "avatar-mcp-sbx")
        self.assertEqual(body["count"], 1)

    def test_3_native_mcp_plugin_three_layer_guard_tamper_and_killswitch(self) -> None:
        _, cfg_res = self._api("POST", "/api/mcp/config", {"enabled": True})
        token = cfg_res["token"]
        sample_native = Path(__file__).resolve().parent.parent / "sample_plugins" / "mcp-hello-native"
        native_zip_b64 = base64.b64encode(_zip_directory(sample_native)).decode("ascii")

        # 1) Master policy OFF -> ZIP install rejected
        code, err = self._api("POST", "/api/plugins/install/zip", {"zipBase64": native_zip_b64})
        self.assertEqual(code, 400)
        self.assertIn("not allowed", err["error"].lower())

        # 2) Enable master policy -> ZIP install succeeds (starts disabled & unapproved)
        code, pol = self._api("POST", "/api/plugins/native-policy", {"allowNativePlugins": True})
        self.assertEqual(code, 200)
        self.assertTrue(pol["allowNativePlugins"])

        code, inst = self._api("POST", "/api/plugins/install/zip", {"zipBase64": native_zip_b64})
        self.assertEqual(code, 201)
        self.assertEqual(inst["id"], "mcp-hello-native")
        self.assertEqual(inst["runtime"], "native")
        self.assertFalse(inst["enabled"])
        content_hash = inst["contentHash"]
        self.assertTrue(content_hash.startswith("sha256:"))

        # 3) Enabling without explicit approval -> rejected (400)
        code, _ = self._api("POST", "/api/plugins/mcp-hello-native/toggle", {"enabled": True})
        self.assertEqual(code, 400)

        # 4) Approving with wrong hash -> rejected (400)
        code, _ = self._api(
            "POST",
            "/api/plugins/mcp-hello-native/approve",
            {"expectedHash": "sha256:0000", "enable": True},
        )
        self.assertEqual(code, 400)

        # 5) Explicit approval with matching hash + enable -> starts real Python stdio MCP subprocess
        code, appr = self._api(
            "POST",
            "/api/plugins/mcp-hello-native/approve",
            {
                "expectedHash": content_hash,
                "expectedPermissions": ["ui:settings", "toast", "backend:process", "mcp:server"],
                "enable": True,
            },
        )
        self.assertEqual(code, 200)
        self.assertTrue(appr["ok"])
        self.assertTrue(appr["enabled"])
        self.assertTrue(appr["process"]["running"])
        self.assertTrue(appr["process"]["mcpInitialized"])
        self.assertEqual(appr["process"]["mcpToolCount"], 1)

        # 6) Built-in MCP Hub exposes native tool under plugin.mcp-hello-native.* and routes call
        code, list_res = self._mcp({"jsonrpc": "2.0", "id": 10, "method": "tools/list"}, token=token)
        self.assertEqual(code, 200)
        self.assertIn(
            "plugin.mcp-hello-native.echo_greeting",
            [t["name"] for t in list_res["result"]["tools"]],
        )

        code, call_res = self._mcp(
            {
                "jsonrpc": "2.0",
                "id": 11,
                "method": "tools/call",
                "params": {
                    "name": "plugin.mcp-hello-native.echo_greeting",
                    "arguments": {"name": "Sesenola"},
                },
            },
            token=token,
        )
        self.assertEqual(code, 200)
        self.assertIn("Hello, Sesenola!", call_res["result"]["content"][0]["text"])

        # Logs endpoint returns startup log
        code, logs_res = self._api("GET", "/api/plugins/mcp-hello-native/logs")
        self.assertEqual(code, 200)
        self.assertTrue(logs_res["running"])
        self.assertTrue(any("stdio MCP server started" in line for line in logs_res["logs"]))

        # 7) Tamper detection: modify 1 file -> rescan auto-disables & kills subprocess
        entry_py = self.plugins_dir / "mcp-hello-native" / "backend" / "mcp_entry.py"
        entry_py.write_text(entry_py.read_text(encoding="utf-8") + "\n# tampered\n", encoding="utf-8")

        code, listed = self._api("GET", "/api/plugins")
        self.assertEqual(code, 200)
        p_entry = next(p for p in listed["plugins"] if p["id"] == "mcp-hello-native")
        self.assertEqual(p_entry["trustStatus"], "tampered")
        self.assertFalse(p_entry["enabled"])
        new_hash = p_entry["contentHash"]
        self.assertNotEqual(new_hash, content_hash)

        code, logs_after_tamper = self._api("GET", "/api/plugins/mcp-hello-native/logs")
        self.assertEqual(code, 200)
        self.assertFalse(logs_after_tamper["running"])

        # 8) Re-approve updated hash, then test kill switch & master policy OFF
        code, appr2 = self._api(
            "POST",
            "/api/plugins/mcp-hello-native/approve",
            {"expectedHash": new_hash, "enable": True},
        )
        self.assertEqual(code, 200)
        self.assertTrue(appr2["process"]["running"])

        code, stop_res = self._api("POST", "/api/plugins/mcp-hello-native/stop", {})
        self.assertEqual(code, 200)
        self.assertFalse(stop_res["running"])

        # Restart via toggle (already approved), then disable master policy -> stops all processes
        code, tog = self._api("POST", "/api/plugins/mcp-hello-native/toggle", {"enabled": True})
        self.assertEqual(code, 200)
        self.assertTrue(tog["process"]["running"])

        code, pol_off = self._api("POST", "/api/plugins/native-policy", {"allowNativePlugins": False})
        self.assertEqual(code, 200)
        self.assertFalse(pol_off["allowNativePlugins"])

        code, logs_final = self._api("GET", "/api/plugins/mcp-hello-native/logs")
        self.assertEqual(code, 200)
        self.assertFalse(logs_final["running"])


if __name__ == "__main__":
    unittest.main()
