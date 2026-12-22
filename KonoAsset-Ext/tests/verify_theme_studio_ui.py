"""Real KonoAsset+Plus (dist/ + Tauri CSP) E2E test for Custom Theme Studio plugin.

Verifies:
- Enabling official-theme-pack (v2.0.0) and opening its settings panel inside sandboxed iframe
- Uploading an animated GIF background -> #kap-plugin-bg-layer img rendered
- Applying frosted-glass transparency & radius -> backdrop-filter & color-mix CSS applied
- Uploading a real user font (.woff2/.ttf) -> FontFace loaded into document.fonts & CSS applied
- Uploading an MP4 background -> #kap-plugin-bg-layer video (muted/loop/autoplay) rendered
- Reload persistence & Reset to default cleanup
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import threading
import urllib.request
from pathlib import Path

EXT_ROOT = Path(__file__).resolve().parents[1]
PLUS_ROOT = EXT_ROOT.parent / "KonoAsset-Plus"
SCRIPT = Path(__file__).resolve().with_name("verify_theme_studio_ui.cjs")

sys.path.insert(0, str(EXT_ROOT))
from backend.config import PluginConfig
from backend.server import create_server


def _api(base: str, path: str, token: str, payload: dict | None = None) -> dict:
    headers = {
        "Origin": "http://tauri.localhost",
        "X-KonoAsset-Token": token,
    }
    data = None
    method = "GET"
    if payload is not None:
        method = "POST"
        headers["Content-Type"] = "application/json"
        data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(f"{base}{path}", data=data, method=method, headers=headers)
    with urllib.request.urlopen(req, timeout=10) as r:
        return json.loads(r.read().decode("utf-8"))


def _setup_theme_plugin(port: int) -> None:
    base = f"http://127.0.0.1:{port}"
    sess_req = urllib.request.Request(
        f"{base}/api/session",
        headers={"Origin": "http://tauri.localhost"},
    )
    with urllib.request.urlopen(sess_req, timeout=5) as r:
        token = json.loads(r.read().decode("utf-8"))["token"]
    res = _api(base, "/api/plugins/bundled/install", token, {"pluginIds": ["official-theme-pack"], "enable": True})
    if not res.get("ok"):
        raise RuntimeError(f"Install official-theme-pack failed: {res}")


def _find_sample_font() -> str:
    for ext in ("*.woff2", "*.ttf"):
        for p in (PLUS_ROOT / "node_modules").rglob(ext):
            if p.is_file() and 1024 <= p.stat().st_size <= 5 * 1024 * 1024:
                return str(p)
    return ""


def main() -> int:
    shot_dir = os.environ.get("SHOT_DIR", "")
    if shot_dir:
        Path(shot_dir).mkdir(parents=True, exist_ok=True)
    orig_localappdata = os.environ.get("LOCALAPPDATA", "")
    sample_font = _find_sample_font()
    if not sample_font:
        print("No sample .woff2/.ttf font found in node_modules", file=sys.stderr)
        return 1

    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp)
        os.environ["LOCALAPPDATA"] = tmp
        config = path / "config.json"
        (path / "assets").mkdir()
        PluginConfig(str(path / "assets"), tmp, port=0).save(config)

        server, ctx = create_server(config, EXT_ROOT / "extension", port=0)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            _setup_theme_plugin(server.server_port)
            node_env = dict(
                os.environ,
                REVIEW_PORT=str(server.server_port),
                SHOT_DIR=shot_dir,
                SAMPLE_FONT_PATH=sample_font,
            )
            if orig_localappdata:
                node_env["LOCALAPPDATA"] = orig_localappdata
            res = subprocess.run(
                ["node", "-"],
                cwd=str(PLUS_ROOT),
                env=node_env,
                input=SCRIPT.read_bytes(),
                capture_output=True,
                timeout=90,
            )
            if res.stdout:
                print(res.stdout.decode("utf-8", errors="replace").strip())
            if res.stderr:
                print(res.stderr.decode("utf-8", errors="replace").strip(), file=sys.stderr)
            return res.returncode
        finally:
            if getattr(ctx, "hotkey_manager", None):
                ctx.hotkey_manager.stop()
            if getattr(ctx, "process_manager", None):
                ctx.process_manager.stop_all()
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    raise SystemExit(main())
