"""MCP ハブ・ネイティブプラグイン許可モーダル・プロセス管理の UI E2E 検証＆任意スクショ出力"""
from pathlib import Path
import os
import subprocess
import sys
import tempfile
import threading

EXT_ROOT = Path(__file__).resolve().parents[1]
PLUS_ROOT = EXT_ROOT.parent / "KonoAsset-Plus"
SCRIPT_JS = Path(__file__).with_name("verify_mcp_ui.cjs")

sys.path.insert(0, str(EXT_ROOT))
from backend.config import PluginConfig
from backend.plugin_loader import install_plugin_from_folder, set_plugin_enabled
from backend.server import create_server


if __name__ == "__main__":
    shot_dir = os.environ.get("SHOT_DIR", "")
    if shot_dir:
        Path(shot_dir).mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp)
        os.environ["LOCALAPPDATA"] = tmp
        config = path / "config.json"
        (path / "assets").mkdir()
        PluginConfig(str(path / "assets"), tmp, port=0).save(config)
        plugins_dir = path / "plugins"
        for name in ["hello-plugin", "mcp-hello-native"]:
            install_plugin_from_folder(
                plugins_dir,
                EXT_ROOT / "sample_plugins" / name,
                allow_native=(name == "mcp-hello-native"),
            )
        set_plugin_enabled(plugins_dir, "hello-plugin", True)

        server, ctx = create_server(config, EXT_ROOT / "extension", port=0)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            subprocess.run(
                ["node", "-"],
                cwd=str(PLUS_ROOT),
                env=dict(
                    os.environ,
                    REVIEW_PORT=str(server.server_port),
                    SHOT_DIR=shot_dir,
                ),
                input=SCRIPT_JS.read_bytes(),
                check=True,
                timeout=60,
            )
        finally:
            if getattr(ctx, "process_manager", None):
                ctx.process_manager.stop_all()
            server.shutdown()
            server.server_close()
