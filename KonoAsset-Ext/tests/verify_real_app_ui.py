"""Real KonoAsset+Plus (built dist/ React UI) Playwright verification & screenshot capture.

Uses the actual built `KonoAsset-Plus/dist` frontend (never a hand-written mock HTML)
with a live temporary KonoAsset-Ext backend server containing the official bundled plugins.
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
SCRIPT = Path(__file__).resolve().with_name("verify_real_app_ui.cjs")

sys.path.insert(0, str(EXT_ROOT))
from backend.config import PluginConfig
from backend.server import create_server


def _preinstall_bundled(port: int) -> None:
    base = f"http://127.0.0.1:{port}"
    sess_req = urllib.request.Request(
        f"{base}/api/session",
        headers={"Origin": "http://tauri.localhost"},
    )
    with urllib.request.urlopen(sess_req, timeout=5) as r:
        token = json.loads(r.read().decode("utf-8"))["token"]
    req = urllib.request.Request(
        f"{base}/api/plugins/bundled/install",
        data=b"{}",
        method="POST",
        headers={
            "Content-Type": "application/json",
            "Origin": "http://tauri.localhost",
            "X-KonoAsset-Token": token,
        },
    )
    with urllib.request.urlopen(req, timeout=10) as r:
        res = json.loads(r.read().decode("utf-8"))
        if not res.get("ok"):
            raise RuntimeError(f"Bundled install failed: {res}")


def main() -> int:
    shot_dir = os.environ.get(
        "SHOT_DIR",
        r"D:\001_LifeOS\002_agent_workspace\main\inbox",
    )
    if shot_dir:
        Path(shot_dir).mkdir(parents=True, exist_ok=True)
    orig_localappdata = os.environ.get("LOCALAPPDATA", "")

    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp)
        os.environ["LOCALAPPDATA"] = tmp
        config = path / "config.json"
        (path / "assets").mkdir()
        PluginConfig(str(path / "assets"), tmp, port=0).save(config)

        server, ctx = create_server(config, EXT_ROOT / "extension", port=0)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            _preinstall_bundled(server.server_port)
            node_env = dict(
                os.environ,
                REVIEW_PORT=str(server.server_port),
                SHOT_DIR=shot_dir,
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
