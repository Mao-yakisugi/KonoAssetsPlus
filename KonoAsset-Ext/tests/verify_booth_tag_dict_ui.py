"""BOOTHタグ連動辞書プラグインの UI E2E 検証（辞書登録・BOOTHタグ取得＆取込・ルールDry-Run＆一括反映）"""
from pathlib import Path
import json
import os
import subprocess
import sys
import tempfile
import threading

EXT_ROOT = Path(__file__).resolve().parents[1]
PLUS_ROOT = EXT_ROOT.parent / "KonoAsset-Plus"
SCRIPT_JS = Path(__file__).with_name("verify_booth_tag_dict_ui.cjs")

sys.path.insert(0, str(EXT_ROOT))
from backend.config import PluginConfig
from backend.record_builder import build_v3_asset_record
from backend.server import create_server


def _seed_sample_assets(kono_dir: Path) -> None:
    meta_dir = kono_dir / "metadata"
    meta_dir.mkdir(parents=True, exist_ok=True)
    rec1 = build_v3_asset_record(
        asset_id="11111111-1111-4111-8111-111111111111",
        asset_type="AvatarWearable",
        name="ゴシックフリルワンピース",
        creator="AtelierDemo",
        tags=["Manuka対応", "liltoon"],
        category="衣装・ドレス",
        memo="",
        now_ms=1700000000000,
        booth_item_id=6123456,
    )
    rec2 = build_v3_asset_record(
        asset_id="22222222-2222-4222-8222-222222222222",
        asset_type="AvatarWearable",
        name="ツインテールヘアー",
        creator="HairLab",
        tags=["PB対応", "VRChat"],
        category="髪型",
        memo="",
        now_ms=1700000001000,
        booth_item_id=6987654,
    )
    (meta_dir / "avatarWearables.json").write_text(
        json.dumps({"version": 3, "data": [rec1, rec2]}, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )


if __name__ == "__main__":
    shot_dir = os.environ.get("SHOT_DIR", "")
    if shot_dir:
        Path(shot_dir).mkdir(parents=True, exist_ok=True)
    orig_localappdata = os.environ.get("LOCALAPPDATA", "")
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp)
        os.environ["LOCALAPPDATA"] = tmp
        config = path / "config.json"
        assets_dir = path / "assets"
        (assets_dir / "data").mkdir(parents=True)
        _seed_sample_assets(assets_dir)
        lib_uuid = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
        (assets_dir / ".konoasset-plus.uuid").write_text(lib_uuid, encoding="ascii")
        prefs_dir = path / "dev.konoassets.plus.app"
        prefs_dir.mkdir(parents=True, exist_ok=True)
        (prefs_dir / "preference.json").write_text(
            json.dumps({"data": {"dataDirPath": str(assets_dir)}}, ensure_ascii=False),
            encoding="utf-8",
        )
        (prefs_dir / "private-library.txt").write_text(str(assets_dir), encoding="utf-8")
        (prefs_dir / "library-selection.json").write_text(
            json.dumps(
                {"path": str(assets_dir), "shared": False, "uuid": lib_uuid},
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        PluginConfig(str(assets_dir), tmp, port=0).save(config)

        server, ctx = create_server(config, EXT_ROOT / "extension", port=0)

        # Deterministic offline BOOTH JSON mock for E2E verification
        mock_booth = {
            6123456: {
                "title": "ゴシックフリルワンピース",
                "creator": "AtelierDemo",
                "category_hint": "3D衣装",
                "tags": ["Manuka対応", "liltoon", "ゴシック衣装", "VRChat"],
                "shop_item_url": "https://atelierdemo.booth.pm/items/6123456",
            },
            6987654: {
                "title": "ツインテールヘアー",
                "creator": "HairLab",
                "category_hint": "3Dモデル（その他）",
                "tags": ["PB対応", "VRChat", "ツインテール"],
                "shop_item_url": "https://hairlab.booth.pm/items/6987654",
            },
        }
        ctx.booth_item_fetcher = lambda bid: mock_booth[bid]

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
