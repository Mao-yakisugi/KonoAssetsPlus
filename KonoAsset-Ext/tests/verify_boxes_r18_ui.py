"""MCP R-18 2段階保護・REST API v1・トップ画面ボックス1〜10 UI の実画面 E2E 検証"""
from pathlib import Path
import json
import os
import subprocess
import sys
import tempfile
import threading

EXT_ROOT = Path(__file__).resolve().parents[1]
PLUS_ROOT = EXT_ROOT.parent / "KonoAsset-Plus"
SCRIPT_JS = Path(__file__).with_name("verify_boxes_r18_ui.cjs")

sys.path.insert(0, str(EXT_ROOT))
from backend.config import PluginConfig
from backend.server import create_server


if __name__ == "__main__":
    orig_localappdata = os.environ.get("LOCALAPPDATA", "")
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp)
        os.environ["LOCALAPPDATA"] = tmp
        kono_dir = path / "assets"
        (kono_dir / "metadata").mkdir(parents=True, exist_ok=True)
        (kono_dir / "data").mkdir(parents=True, exist_ok=True)
        (kono_dir / "images").mkdir(parents=True, exist_ok=True)

        avatars = {
            "version": 3,
            "data": [
                {
                    "id": "av-e2e-1",
                    "description": {
                        "name": "Sesenola Avatar",
                        "creator": "StudioTest",
                        "imageFilename": None,
                        "tags": ["Avatar"],
                        "memo": "",
                        "boothItemId": 11101,
                        "dependencies": [],
                        "createdAt": 1700000000000,
                        "publishedAt": None,
                    },
                }
            ],
        }
        wearables = {
            "version": 3,
            "data": [
                {
                    "id": "wear-e2e-1",
                    "category": "衣装",
                    "supportedAvatars": ["Sesenola Avatar"],
                    "description": {
                        "name": "Sky Hoodie",
                        "creator": "ShopA",
                        "imageFilename": None,
                        "tags": ["Casual"],
                        "memo": "",
                        "boothItemId": 22201,
                        "dependencies": [],
                        "createdAt": 1700000001000,
                        "publishedAt": None,
                    },
                },
                {
                    "id": "wear-e2e-r18",
                    "category": "衣装",
                    "supportedAvatars": ["Sesenola Avatar"],
                    "description": {
                        "name": "Secret Adult Set",
                        "creator": "ShopAdult",
                        "imageFilename": None,
                        "tags": ["R-18"],
                        "memo": "",
                        "boothItemId": 33301,
                        "dependencies": [],
                        "createdAt": 1700000002000,
                        "publishedAt": None,
                    },
                },
            ],
        }
        (kono_dir / "metadata" / "avatars.json").write_text(json.dumps(avatars), encoding="utf-8")
        (kono_dir / "metadata" / "avatarWearables.json").write_text(json.dumps(wearables), encoding="utf-8")
        for empty_file in ("worldObjects.json", "otherAssets.json"):
            (kono_dir / "metadata" / empty_file).write_text(json.dumps({"version": 3, "data": []}), encoding="utf-8")

        config = path / "config.json"
        PluginConfig(str(kono_dir), tmp, port=0).save(config)
        server, ctx = create_server(config, EXT_ROOT / "extension", port=0)
        # Put the R-18 asset into box-10 initially
        ctx.db.add_assets_to_box("box-10", ["wear-e2e-r18"])
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            node_env = dict(os.environ, REVIEW_PORT=str(server.server_port))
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
            if getattr(ctx, "process_manager", None):
                ctx.process_manager.stop_all()
            server.shutdown()
            server.server_close()
