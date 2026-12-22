"""Phase 2 tests: ZIP/folder/files safe install, Zip Slip/Bomb defense, uninstall, HTTP API."""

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

from backend import plugin_loader
from backend.config import PluginConfig
from backend.server import create_server


def _make_zip_bytes(entries: dict[str, bytes]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for name, data in entries.items():
            zf.writestr(name, data)
    return buf.getvalue()


class PluginPhase2Tests(unittest.TestCase):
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
        self.cfg_path = self.plugin_data_dir / "config.json"
        PluginConfig(
            konoasset_data_dir=str(self.data_dir),
            plugin_data_dir=str(self.plugin_data_dir),
        ).save(self.cfg_path)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def _sample_entries(self, prefix: str = "") -> dict[str, bytes]:
        out: dict[str, bytes] = {}
        for fn in ("manifest.json", "renderer.js", "style.css"):
            out[f"{prefix}{fn}"] = (self.sample_dir / fn).read_bytes()
        return out

    def test_zip_install_root_and_single_folder_and_conflict(self) -> None:
        # 1) Root manifest ZIP -> installs disabled
        z_root = _make_zip_bytes(self._sample_entries())
        r1 = plugin_loader.install_plugin_from_zip(self.plugins_dir, z_root)
        self.assertTrue(r1["ok"])
        self.assertEqual(r1["id"], "hello-plugin")
        self.assertFalse(r1["enabled"])
        self.assertFalse(r1["overwritten"])

        listed = plugin_loader.list_plugins(self.plugins_dir)["plugins"][0]
        p_details = {d["id"]: d for d in listed["permissionDetails"]}
        self.assertEqual(p_details["assets:read"]["risk"], "medium")
        self.assertEqual(p_details["toast"]["risk"], "low")
        self.assertEqual(p_details["assets:read"]["descKey"], "plugin.permDesc.assets:read")

        # 2) theme-sample (JS-free CSS-only plugin) validates & installs cleanly
        theme_dir = self.sample_dir.parent / "theme-sample"
        t_res = plugin_loader.install_plugin_from_folder(self.plugins_dir, theme_dir)
        self.assertTrue(t_res["ok"])
        self.assertEqual(t_res["id"], "theme-sample")
        self.assertFalse(t_res["enabled"])
        self.assertEqual(plugin_loader.MAX_UNPACKED_BYTES, 25 * 1024 * 1024)
        self.assertEqual(plugin_loader.MAX_PLUGIN_FILES, 200)

        # 2) Duplicate install without overwrite -> PluginConflictError
        with self.assertRaises(plugin_loader.PluginConflictError):
            plugin_loader.install_plugin_from_zip(self.plugins_dir, z_root, overwrite=False)

        # 3) Enable, then overwrite via single-top-level-folder ZIP -> preserves enabled
        plugin_loader.set_plugin_enabled(self.plugins_dir, "hello-plugin", True)
        z_sub = _make_zip_bytes(self._sample_entries("hello-plugin-v1/"))
        r2 = plugin_loader.install_plugin_from_zip(self.plugins_dir, z_sub, overwrite=True)
        self.assertTrue(r2["overwritten"])
        self.assertTrue(r2["enabled"])

    def test_zip_slip_and_executable_rejection(self) -> None:
        z_slip = _make_zip_bytes({
            **self._sample_entries(),
            "../evil.txt": b"boom",
        })
        with self.assertRaises(plugin_loader.PluginPathError):
            plugin_loader.install_plugin_from_zip(self.plugins_dir, z_slip)

        z_abs = _make_zip_bytes({
            **self._sample_entries(),
            "/etc/evil.txt": b"boom",
        })
        with self.assertRaises(plugin_loader.PluginPathError):
            plugin_loader.install_plugin_from_zip(self.plugins_dir, z_abs)

        for bad_ext in ("main.py", "drop.exe", "run.ps1", "bad.bat", "lib.dll"):
            z_exec = _make_zip_bytes({
                **self._sample_entries(),
                bad_ext: b"x",
            })
            with self.assertRaises(plugin_loader.PluginPathError):
                plugin_loader.install_plugin_from_zip(self.plugins_dir, z_exec)

    def test_zip_file_count_limit(self) -> None:
        entries = self._sample_entries()
        for i in range(plugin_loader.MAX_PLUGIN_FILES + 5):
            entries[f"extra_{i}.txt"] = b"a"
        z_bomb = _make_zip_bytes(entries)
        with self.assertRaises(plugin_loader.PluginError):
            plugin_loader.install_plugin_from_zip(self.plugins_dir, z_bomb)

    def test_zip_bomb_cumulative_stream_size_rejected(self) -> None:
        # Each file is 1500 bytes (< 2048 limit individually), combined 3000 bytes (> 2048 limit),
        # and ZipInfo.file_size headers are spoofed to 1 byte so only cumulative stream counting catches it.
        entries = {
            **self._sample_entries(),
            "part1.txt": b"A" * 1500,
            "part2.txt": b"B" * 1500,
        }
        z_spoofed = _make_zip_bytes(entries)
        orig_infolist = zipfile.ZipFile.infolist

        def spoofed_infolist(zf_self):
            infos = orig_infolist(zf_self)
            for info in infos:
                info.file_size = 1
            return infos

        def fake_open(_zf_self, info, _mode="r"):
            return io.BytesIO(entries[info.filename])

        with (
            patch.object(plugin_loader, "MAX_UNPACKED_BYTES", 2048),
            patch.object(zipfile.ZipFile, "infolist", spoofed_infolist),
            patch.object(zipfile.ZipFile, "open", fake_open),
        ):
            with self.assertRaisesRegex(plugin_loader.PluginError, "ZIP stream exceeded max unpacked size"):
                plugin_loader.install_plugin_from_zip(self.plugins_dir, z_spoofed)

    def test_folder_install_is_independent_copy(self) -> None:
        src = self.root / "external_hello"
        shutil.copytree(self.sample_dir, src)
        res = plugin_loader.install_plugin_from_folder(self.plugins_dir, src)
        self.assertTrue(res["ok"])
        self.assertFalse(res["enabled"])

        # Delete source folder -> installed plugin must remain intact
        shutil.rmtree(src)
        installed_manifest = self.plugins_dir / "hello-plugin" / "manifest.json"
        self.assertTrue(installed_manifest.is_file())
        self.assertEqual(plugin_loader.list_plugins(self.plugins_dir)["plugins"][0]["id"], "hello-plugin")

    def test_files_upload_and_uninstall_storage_modes(self) -> None:
        files = [
            {
                "path": f"hello-plugin/{name}",
                "contentBase64": base64.b64encode(data).decode("ascii"),
            }
            for name, data in self._sample_entries().items()
        ]
        res = plugin_loader.install_plugin_from_files(self.plugins_dir, files)
        self.assertTrue(res["ok"])
        self.assertFalse(res["enabled"])

        plugin_loader.set_plugin_storage(self.plugins_dir, "hello-plugin", "k", "v")
        plugin_loader.uninstall_plugin(self.plugins_dir, "hello-plugin", delete_storage=False)
        self.assertFalse((self.plugins_dir / "hello-plugin").exists())
        self.assertEqual(plugin_loader.get_plugin_storage(self.plugins_dir, "hello-plugin")["k"], "v")

        # Reinstall & uninstall with delete_storage=True
        plugin_loader.install_plugin_from_files(self.plugins_dir, files)
        plugin_loader.uninstall_plugin(self.plugins_dir, "hello-plugin", delete_storage=True)
        self.assertEqual(plugin_loader.get_plugin_storage(self.plugins_dir, "hello-plugin"), {})

    def test_http_install_conflict_uninstall_and_origin_403(self) -> None:
        ext_dir = Path(__file__).resolve().parent.parent / "extension"
        server, _ctx = create_server(self.cfg_path, ext_dir, port=0)
        port = server.server_address[1]
        t = threading.Thread(target=server.serve_forever, daemon=True)
        t.start()
        try:
            z_b64 = base64.b64encode(_make_zip_bytes(self._sample_entries())).decode("ascii")
            req1 = Request(
                f"http://127.0.0.1:{port}/api/plugins/install/zip",
                data=json.dumps({"zipBase64": z_b64, "overwrite": False}).encode("utf-8"),
                headers={"X-KonoAsset-Token": _ctx.config.api_token, "Content-Type": "application/json"},
                method="POST",
            )
            with urlopen(req1) as r:
                self.assertEqual(r.status, 201)

            # Duplicate -> 409 Conflict
            req2 = Request(
                f"http://127.0.0.1:{port}/api/plugins/install/zip",
                data=json.dumps({"zipBase64": z_b64, "overwrite": False}).encode("utf-8"),
                headers={"X-KonoAsset-Token": _ctx.config.api_token, "Content-Type": "application/json"},
                method="POST",
            )
            with self.assertRaises(HTTPError) as cm:
                urlopen(req2)
            self.assertEqual(cm.exception.code, 409)

            # Bad origin -> 403
            req_bad = Request(
                f"http://127.0.0.1:{port}/api/plugins/hello-plugin/uninstall",
                data=json.dumps({"deleteStorage": True}).encode("utf-8"),
                headers={"X-KonoAsset-Token": _ctx.config.api_token, "Content-Type": "application/json", "Origin": "https://evil.example"},
                method="POST",
            )
            with self.assertRaises(HTTPError) as cm2:
                urlopen(req_bad)
            self.assertEqual(cm2.exception.code, 403)

            # Valid uninstall -> 200
            req_rm = Request(
                f"http://127.0.0.1:{port}/api/plugins/hello-plugin/uninstall",
                data=json.dumps({"deleteStorage": True}).encode("utf-8"),
                headers={"X-KonoAsset-Token": _ctx.config.api_token, "Content-Type": "application/json"},
                method="POST",
            )
            with urlopen(req_rm) as r:
                self.assertEqual(r.status, 200)
                self.assertTrue(json.loads(r.read().decode("utf-8"))["ok"])
        finally:
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    unittest.main()
