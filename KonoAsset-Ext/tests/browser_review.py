"""Edge でダミーのブリッジとサンプルだけを使用する。"""
from pathlib import Path
import os
import subprocess
import sys
import tempfile
import threading

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root))
from backend.config import PluginConfig
from backend.plugin_loader import install_plugin_from_folder, set_plugin_enabled
from backend.server import create_server


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp)
        os.environ["LOCALAPPDATA"] = tmp
        config = path / "config.json"
        (path / "assets").mkdir()
        (path / "second").mkdir()
        PluginConfig(str(path / "assets"), tmp, port=0).save(config)
        for name in ["hello-plugin", "theme-sample"]:
            install_plugin_from_folder(path / "plugins", root / "sample_plugins" / name)
            set_plugin_enabled(path / "plugins", name, True)
        server, ctx = create_server(config, root / "extension", port=0)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            subprocess.run(["node", "-"], cwd=root.parent / "KonoAsset-Plus",
                           env=dict(os.environ, REVIEW_PORT=str(server.server_port), REVIEW_TARGET=str(path / "second")),
                           input=(root / "tests/plugin_browser.cjs").read_bytes(), check=True, timeout=40)
        finally:
            server.shutdown()
            server.server_close()
