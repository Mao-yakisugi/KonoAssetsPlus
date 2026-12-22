"""ショートカット/Unity 1キー切替・プラグイン削除2択・公式プラグインまとめセットの UI E2E 検証"""
from pathlib import Path
import os
import subprocess
import sys
import tempfile
import threading

EXT_ROOT = Path(__file__).resolve().parents[1]
PLUS_ROOT = EXT_ROOT.parent / "KonoAsset-Plus"
SCRIPT_JS = Path(__file__).with_name("verify_shortcuts_bundled_ui.cjs")

sys.path.insert(0, str(EXT_ROOT))
from backend.config import PluginConfig
from backend.server import create_server


if __name__ == "__main__":
    shot_dir = os.environ.get("SHOT_DIR", "")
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
            node_env = dict(
                os.environ,
                REVIEW_PORT=str(server.server_port),
                SHOT_DIR=shot_dir,
            )
            if orig_localappdata:
                node_env["LOCALAPPDATA"] = orig_localappdata
            subprocess.run(
                ["node", "-"],
                cwd=str(PLUS_ROOT),
                env=node_env,
                input=SCRIPT_JS.read_bytes(),
                check=True,
                timeout=60,
            )
        finally:
            if getattr(ctx, "hotkey_manager", None):
                ctx.hotkey_manager.stop()
            if getattr(ctx, "process_manager", None):
                ctx.process_manager.stop_all()
            server.shutdown()
            server.server_close()
