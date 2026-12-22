"""右側ペイン統合・サイドバープラグイン一覧（スクロール/並び替え/個別画面）のE2E検証＆任意スクショ出力"""
from pathlib import Path
import json
import os
import subprocess
import sys
import tempfile
import threading

EXT_ROOT = Path(__file__).resolve().parents[1]
PLUS_ROOT = EXT_ROOT.parent / "KonoAsset-Plus"
SCRIPT_JS = Path(__file__).with_name("verify_preference_ui.cjs")

sys.path.insert(0, str(EXT_ROOT))
from backend.config import PluginConfig
from backend.plugin_loader import install_plugin_from_folder, set_plugin_enabled
from backend.server import create_server


EXTRA_DEMO_PLUGINS = [
    ("booth-quick-tag", "BOOTH クイックタグ", "BOOTH購入品のタグを自動整理するデモプラグイン"),
    ("avatar-memo", "アバター改変メモ", "アバターごとの改変手順や使用シェーダーを記録します"),
    ("unity-preset-sync", "Unity プリセット同期", "送信先プロジェクトごとの設定プリセットを管理します"),
    ("backup-notifier", "バックアップ通知", "定期バックアップの状態をお知らせします"),
    ("shader-catalog", "シェーダー辞書", "lilToon等の導入バージョンをメモ管理します"),
    ("texture-inspector", "テクスチャ容量確認", "大きすぎるテクスチャを一覧チェックします"),
]


def create_extra_demo_plugin(plugins_dir: Path, pid: str, name: str, desc: str) -> None:
    pdir = plugins_dir / pid
    pdir.mkdir(parents=True, exist_ok=True)
    manifest = {
        "id": pid,
        "name": name,
        "version": "1.0.0",
        "author": "Demo Author",
        "description": desc,
        "minAppVersion": "1.0.0",
        "injects": {"renderer": "renderer.js"},
        "permissions": ["ui:settings", "toast"],
    }
    (pdir / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    renderer = (
        "(function(api){\n"
        "  api.ui.registerSettingsPanel({\n"
        f"    id: '{pid}-panel',\n"
        f"    title: '{name}',\n"
        "    render(el){\n"
        "      const box = document.createElement('div');\n"
        "      box.style.cssText = 'padding:14px;border-radius:10px;border:1px solid var(--border,#e4e4e7);';\n"
        "      const h = document.createElement('h4');\n"
        "      h.style.margin = '0 0 8px 0';\n"
        f"      h.textContent = '{name} の個別設定画面';\n"
        "      const p = document.createElement('p');\n"
        "      p.style.cssText = 'margin:0 0 12px 0;opacity:0.8;';\n"
        f"      p.textContent = '{desc}';\n"
        "      const btn = document.createElement('button');\n"
        "      btn.className = 'kp-btn primary';\n"
        "      btn.textContent = 'テスト実行';\n"
        "      btn.onclick = () => api.toast('OK', 'ok');\n"
        "      box.append(h, p, btn);\n"
        "      el.append(box);\n"
        "    }\n"
        "  });\n"
        "})(api);\n"
    )
    (pdir / "renderer.js").write_text(renderer, encoding="utf-8")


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
        for name in ["hello-plugin", "theme-sample"]:
            install_plugin_from_folder(plugins_dir, EXT_ROOT / "sample_plugins" / name)
            # theme-sample は意図的に配色を変えるデモなので初期オフにし、本家デフォルト配色を検証
            set_plugin_enabled(plugins_dir, name, name != "theme-sample")
        for pid, pname, pdesc in EXTRA_DEMO_PLUGINS:
            create_extra_demo_plugin(plugins_dir, pid, pname, pdesc)
            set_plugin_enabled(plugins_dir, pid, True)

        server, ctx = create_server(config, EXT_ROOT / "extension", port=0)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            subprocess.run(
                ["node", "-"],
                cwd=PLUS_ROOT,
                env=dict(
                    os.environ,
                    REVIEW_PORT=str(server.server_port),
                    SHOT_DIR=shot_dir,
                ),
                input=SCRIPT_JS.read_bytes(),
                check=True,
                timeout=45,
            )
        finally:
            server.shutdown()
            server.server_close()
