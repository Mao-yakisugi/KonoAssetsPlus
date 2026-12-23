import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from unittest import TestCase
from unittest.mock import Mock, patch

from backend import server


class BridgeLifecycleTest(TestCase):
    def test_nsis_bundle_layout(self):
        root = Path(__file__).resolve().parents[2]
        tauri = root / "KonoAsset-Plus/src-backend/tauri"
        config = json.loads((tauri / "tauri.conf.json").read_text(encoding="utf-8"))
        bundle = config["bundle"]
        for icon in bundle["icon"]:
            self.assertTrue((tauri / icon).is_file(), icon)
        self.assertIn("icons/icon.ico", bundle["icon"])
        resources = bundle["resources"]
        for folder in ("bundled_plugins", "extension"):
            self.assertEqual(resources[f"../../../KonoAsset-Ext/{folder}"], f"KonoAsset-Ext/{folder}")
        self.assertEqual(
            resources["../../../KonoAsset-Ext/KonoAsset-Bridge.exe"],
            "KonoAsset-Ext/KonoAsset-Bridge.exe",
        )
        self.assertNotIn("../../../KonoAsset-Ext/backend/*.py", resources)
        for file in ("backend/server.py", "backend/__init__.py", "backend/mcp_server.py",
                     "backend/mcp_stdio_bridge.py", "extension/dashboard.html", "bundled_plugins/pack.json"):
            self.assertTrue((root / "KonoAsset-Ext" / file).is_file(), file)

    def test_manual_start_does_not_monitor_stdin(self):
        httpd, ctx = Mock(), Mock()
        httpd.server_address = ("127.0.0.1", 18322)
        ctx.config.allow_native_plugins = False
        with (
            tempfile.TemporaryDirectory() as temp,
            patch.object(sys, "argv", ["bridge", "--config", temp + "/config.json", "--no-watch"]),
            patch.object(server, "create_server", return_value=(httpd, ctx)),
            patch.object(server.threading, "Thread") as thread,
            patch("builtins.print"),
        ):
            server.main()
        thread.assert_not_called()
        httpd.serve_forever.assert_called_once()
        httpd.server_close.assert_called_once()

    def test_parent_pipe_eof_stops_server_and_plugins(self):
        # 実際にパイプを渡す。設定・DB・プラグインには触れない。
        script = """
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from unittest.mock import Mock
from backend import server

ctx = Mock(watcher=None)
ctx.config.allow_native_plugins = False
ctx.config.auto_flush_on_exit = True
ctx.config.booth_auto_register_purchased = True
httpd = ThreadingHTTPServer(("127.0.0.1", 0), BaseHTTPRequestHandler)
server.create_server = Mock(return_value=(httpd, ctx))
server.is_konoasset_running = Mock(return_value=False)
read = server.os.read
received = []
def observed_read(fd, count):
    data = read(fd, count)
    received.append(data)
    return data
server.os.read = observed_read
server.main()
assert received == [b"x", b""], received
ctx.stop_all_native_plugins.assert_called_once()
ctx.stop_exit_watcher.assert_called_once()
ctx.on_process_state.assert_called_once_with(False)
assert httpd.fileno() == -1
"""
        launcher = ["py", "-3"] if os.name == "nt" and shutil.which("py") else [sys.executable]
        with tempfile.TemporaryDirectory() as temp:
            result = subprocess.run(
                [*launcher, "-B", "-c", script, "--config", temp + "/config.json", "--parent-stdin"],
                cwd=Path(__file__).resolve().parents[1],
                input=b"x", capture_output=True, timeout=12,
            )
        self.assertEqual(result.returncode, 0, result.stderr)
