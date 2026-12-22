"""Regression & security tests for browser extension easy setup endpoints."""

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

from backend.config import PluginConfig
from backend.server import create_server


class ExtensionSetupTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.enterContext(
            patch.dict(
                os.environ,
                {
                    "LOCALAPPDATA": str(self.root / "localappdata"),
                    "KONOASSET_DISABLE_OS_OPEN": "1",
                },
            )
        )
        self.data_dir = self.root / "konoasset_data"
        self.plugin_dir = self.root / "plugin_data"
        self.ext_dir = Path(__file__).resolve().parent.parent / "extension"
        (self.data_dir / "metadata").mkdir(parents=True)
        (self.data_dir / "data").mkdir(parents=True)
        self.plugin_dir.mkdir(parents=True)
        self.cfg_path = self.plugin_dir / "config.json"
        cfg = PluginConfig(
            konoasset_data_dir=str(self.data_dir),
            plugin_data_dir=str(self.plugin_dir),
            api_token="ext-setup-token",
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
        return server, ctx, f"http://127.0.0.1:{port}"

    def _req(self, url: str, *, method: str = "GET", body=None, headers=None):
        hdrs = {"X-KonoAsset-Token": "ext-setup-token"}
        if headers:
            hdrs.update(headers)
        data = None
        if body is not None:
            data = json.dumps(body).encode("utf-8")
            hdrs.setdefault("Content-Type", "application/json")
        return Request(url, data=data, headers=hdrs, method=method)

    def test_setup_info_ping_and_guide_delivery(self) -> None:
        server, ctx, base = self._start_server()
        try:
            with urlopen(self._req(f"{base}/api/extension/setup-info")) as res:
                self.assertEqual(res.status, 200)
                info = json.loads(res.read().decode("utf-8"))
            self.assertTrue(info["ok"])
            self.assertEqual(Path(info["extensionDir"]).resolve(), self.ext_dir.resolve())
            self.assertTrue(info["manifestExists"])
            self.assertTrue(info["guideAvailable"])
            self.assertFalse(info["browserExtension"]["connected"])

            # Guide HTML is served with security headers
            with urlopen(f"{base}/extension-setup-guide.html?lang=en") as res:
                self.assertEqual(res.status, 200)
                self.assertIn("text/html", res.headers.get("Content-Type", ""))
                self.assertEqual(res.headers.get("X-Content-Type-Options"), "nosniff")
                self.assertIn("default-src", res.headers.get("Content-Security-Policy", ""))
                body = res.read().decode("utf-8")
                self.assertIn("KonoAsset+Plus", body)

            # Extension ping marks browser extension as connected
            req_ping = self._req(
                f"{base}/api/extension/ping",
                method="POST",
                body={"version": "0.1.0-beta.1", "browser": "Edge"},
                headers={"Origin": "chrome-extension://abcdefghijklmnop"},
            )
            with urlopen(req_ping) as res:
                self.assertEqual(res.status, 200)
                pong = json.loads(res.read().decode("utf-8"))
            self.assertTrue(pong["ok"])
            self.assertTrue(pong["browserExtension"]["connected"])
            self.assertEqual(pong["browserExtension"]["version"], "0.1.0-beta.1")
            self.assertEqual(pong["browserExtension"]["browser"], "Edge")

            # setup-info reflects connected status
            with urlopen(self._req(f"{base}/api/extension/setup-info")) as res:
                info2 = json.loads(res.read().decode("utf-8"))
            self.assertTrue(info2["browserExtension"]["connected"])
            self.assertEqual(info2["browserExtension"]["version"], "0.1.0-beta.1")
        finally:
            server.shutdown()
            server.server_close()

    def test_open_folder_and_guide_security_boundaries(self) -> None:
        server, ctx, base = self._start_server()
        try:
            # Allowed local app origin succeeds (simulated via KONOASSET_DISABLE_OS_OPEN=1)
            with urlopen(
                self._req(
                    f"{base}/api/extension/open-folder",
                    method="POST",
                    body={},
                    headers={"Origin": "http://tauri.localhost"},
                )
            ) as res:
                self.assertEqual(res.status, 200)
                data = json.loads(res.read().decode("utf-8"))
            self.assertTrue(data["ok"])
            self.assertTrue(data["simulated"])
            self.assertEqual(Path(data["path"]).resolve(), self.ext_dir.resolve())

            # open-guide sanitizes invalid language back to ja
            with urlopen(
                self._req(
                    f"{base}/api/extension/open-guide",
                    method="POST",
                    body={"lang": "../evil"},
                    headers={"Origin": "http://tauri.localhost"},
                )
            ) as res:
                self.assertEqual(res.status, 200)
                gdata = json.loads(res.read().decode("utf-8"))
            self.assertTrue(gdata["ok"])
            self.assertTrue(gdata["simulated"])
            self.assertTrue(gdata["url"].endswith("/extension-setup-guide.html?lang=ja"))

            # chrome-extension origin cannot trigger OS open-folder or open-guide
            for ep in ("/api/extension/open-folder", "/api/extension/open-guide"):
                with self.assertRaises(HTTPError) as cm:
                    urlopen(
                        self._req(
                            f"{base}{ep}",
                            method="POST",
                            body={},
                            headers={"Origin": "chrome-extension://abcdefghijklmnop"},
                        )
                    )
                self.assertEqual(cm.exception.code, 403)

            # External evil origin rejected
            with self.assertRaises(HTTPError) as cm:
                urlopen(
                    self._req(
                        f"{base}/api/extension/open-folder",
                        method="POST",
                        body={},
                        headers={"Origin": "https://evil.example"},
                    )
                )
            self.assertEqual(cm.exception.code, 403)
        finally:
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    unittest.main()
