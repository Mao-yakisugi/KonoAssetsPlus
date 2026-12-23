"""一時フォルダー内だけで Python 版と Rust 実行ファイルを照合する。"""
import json
import os
import re
import socket
import sqlite3
import subprocess
import sys
import threading
from contextlib import contextmanager
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPConnection
from pathlib import Path
from queue import Queue
from tempfile import TemporaryDirectory

EXT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(EXT))
from backend.config import PluginConfig
from backend.hash_index import SidecarDB
from backend.server import create_server

EXE, CASE = sys.argv[1:]
CLIENT = {"Origin": "http://tauri.localhost"}
AUTH = {"X-KonoAsset-Token": "fixture"}
HEADERS = {
    "content-type", "cache-control", "content-security-policy", "referrer-policy",
    "x-frame-options", "x-content-type-options", "access-control-allow-origin",
    "access-control-allow-methods", "access-control-allow-headers",
    "access-control-expose-headers", "vary",
}


def request(port, path, headers=None, data=None):
    conn = HTTPConnection("127.0.0.1", port, timeout=5)
    try:
        body = None if data is None else json.dumps(data).encode()
        method = "OPTIONS" if data == "OPTIONS" else "POST" if body is not None else "GET"
        conn.request(method, path, None if method == "OPTIONS" else body, headers or {})
        response = conn.getresponse()
        content = response.read()
        if response.status != 204:
            assert int(response.getheader("Content-Length")) == len(content), path
        fields = {k.lower(): v for k, v in response.getheaders() if k.lower() in HEADERS}
        if fields.get("content-type", "").startswith("application/json"):
            content = json.loads(content)
        if path == "/plugin-frame":
            nonce = re.search(rb'nonce="([a-zA-Z0-9_-]{32})"', content)[1]
            policy = fields["content-security-policy"]
            assert "'nonce-" + nonce.decode() + "'" in policy
            fields["content-security-policy"] = policy.replace(nonce.decode(), "nonce")
            content = content.replace(nonce, b"nonce")
        return response.status, fields, content
    finally:
        conn.close()


def command(path):
    return [EXE, "--config", str(path), "--parent-stdin", "--no-watch",
            "--host", "127.0.0.1", "--port", "0"]


@contextmanager
def running(path, env=None):
    with subprocess.Popen(command(path), stdin=subprocess.PIPE, stdout=subprocess.PIPE, env=env) as proc:
        try:
            lines = Queue()
            threading.Thread(target=lambda: lines.put(proc.stdout.readline()), daemon=True).start()
            line = lines.get(timeout=10)
            port = re.search(rb'127\.0\.0\.1:(\d+)/', line)
            assert port, line
            yield int(port[1])
            proc.stdin.close()
            assert proc.wait(timeout=6) == 0
        finally:
            if proc.poll() is None:
                proc.kill()


def http(root, path):
    os.environ["KAP_DEV_SERVER"] = "1"
    data = root / "data"
    meta = data / "metadata"
    meta.mkdir(parents=True)
    original = json.dumps({"version": 3, "data": [
        {"description": {"tags": ["tag"]}, "extra": 42},
        {"description": {"tags": []}}
    ]}).encode()
    (meta / "avatars.json").write_bytes(original)
    server, ctx = create_server(path, EXT / "extension", port=0)
    initial = path.read_bytes()
    with ctx.db._connect() as db:
        db.executescript("""
            INSERT INTO asset_licenses (asset_id, updated_at) VALUES ('existing', 't');
            INSERT INTO booth_crawl_list (booth_item_id, url, added_at, status, list_type)
                VALUES (1, 'fixture', 't', 'pending', 'purchased');
            INSERT INTO watch_queue(file_path,file_name,sha256,file_size,status,detected_at)
                VALUES ('p','p','a',1,'duplicate','t'),('q','q','b',2,'pending','t');
            INSERT INTO booth_update_checks(booth_item_id,signature,last_checked_at,has_update)
                VALUES (1,'s','t',1);
            INSERT INTO outfits(id,name,updated_at) VALUES ('o','name','t');
        """)
    backup = ctx.config.backups_path / "one"
    backup.mkdir(parents=True)
    (backup / "manifest.json").write_text(json.dumps({"id": "one", "libraryId": ctx.library_id}))
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        cases = [
            ("/api/health",), ("/api/health", {"Host": "invalid.test"}),
            ("/api/health", {"Origin": "https://invalid.test"}),
            ("/api/session", CLIENT), ("/api/session", {}),
            ("/api/session", {"Origin": "http://localhost:1420"}),
            ("/api/session", {"Origin": "chrome-extension://fixture"}),
            ("/api/config", CLIENT, "OPTIONS"),
            ("/api/config", {"Origin": "null"}, "OPTIONS"),
            ("/api/config", {}), ("/api/config", AUTH | CLIENT),
            ("/api/config", AUTH | {"Origin": "chrome-extension://fixture"}),
            ("/api/config?view=connection", AUTH),
            ("/api/stats", {"X-KonoAsset-Token": "wrong"}),
            ("/api/stats", AUTH), ("/api/config", {}, {}),
            ("/api/config", AUTH, {"libraryId": "stale"}),
            ("/api/config", AUTH | {"X-KonoAsset-Library-Id": "stale"}),
            ("/api/config", AUTH, {"ui_lang": "fr"}),
            ("/api/config", AUTH, {"ui_lang": ""}),
            ("/api/config", AUTH, {"ui_lang": "zh_Hant", "api_token": "ignored"}),
            ("/api/config", AUTH, {"ui_theme": "dark", "max_backups": 6}),
            ("/api/config", AUTH),
        ]
        cases += [(p, CLIENT) for p in [
            "/", "/dashboard.html", "/dashboard.js", "/dashboard-health.js",
            "/dashboard-storage.js", "/plugin-frame", "/i18n.js", "/locales/xx.json",
            "/locales/../ja.json", *["/locales/" + f.name for f in (EXT / "extension/locales").glob("*.json")]
        ]]
        expected = [request(server.server_port, *case) for case in cases]
        saved = json.loads(path.read_bytes())
        # 反映前に戻し、Python が生成した DB と台帳をそのまま Rust に渡す。
        path.write_bytes(initial)
        with running(path) as port:
            for case, reference in zip(cases, expected):
                actual = request(port, *case)
                assert actual[:2] == reference[:2], (case, actual[:2], reference[:2])
                assert actual[2] == reference[2], (case, str(actual[2])[:450], str(reference[2])[:450])
        assert json.loads(path.read_bytes()) == saved
        assert (meta / "avatars.json").read_bytes() == original
        assert "existing" in ctx.db.list_licenses()
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)


def managed(root, path):
    local = Path(os.environ["LOCALAPPDATA"]) / "dev.konoassets.plus.app"
    local.mkdir(parents=True)
    target = root / "専用"
    target.mkdir()
    (local / "preference.json").write_text(json.dumps({"dataDirPath": str(target)}))
    with running(path) as port:
        assert request(port, "/api/stats")[0] == 403
        assert request(port, "/api/stats", AUTH)[0] == 409
        assert request(port, "/api/session", CLIENT)[0] == 200
        assert request(port, "/api/session", {"Origin": "http://localhost:1420"})[0] == 403
        assert request(port, "/api/config", AUTH)[2]["libraryId"] is None
        marker = "11111111-1111-4111-8111-111111111199"
        (target / ".konoasset-plus.uuid").write_text(marker)
        (local / "private-library.txt").write_text(str(target), encoding="utf-8")
        (local / "library-selection.json").write_text(json.dumps(
            {"path": str(target), "uuid": marker, "shared": False}))
        cfg = request(port, "/api/config", AUTH)[2]
        assert cfg["targetMatch"] and cfg["libraryManaged"]
        assert cfg["konoasset_data_dir"] == str(target)
        assert request(port, "/api/config", AUTH, {"share_original": True})[0] == 400
        assert request(port, "/api/stats", AUTH)[0] == 200
        (local / "library-selection.json").unlink()
        assert not request(port, "/api/config", AUTH)[2]["targetMatch"]


def lifecycle(root, path):
    path.unlink()
    with running(path) as port:
        cfg = json.loads(path.read_bytes())
        assert cfg["require_auth_token"] and len(cfg["api_token"]) == 32
        if os.name == "nt":
            # Python 版とも設定パス単位の Mutex を共有する。
            with subprocess.Popen([sys.executable, "-B", "-m", "backend.server", *command(path)[1:]],
                                  cwd=EXT, stdin=subprocess.PIPE) as other:
                try:
                    assert other.wait(timeout=5) == 0
                finally:
                    if other.poll() is None:
                        other.kill()
            # 開いたパイプのまま終了することを確認し、EOF 終了と区別する。
            with subprocess.Popen(command(str(path).upper()), stdin=subprocess.PIPE) as duplicate:
                try:
                    assert duplicate.wait(timeout=4) == 0
                finally:
                    if duplicate.poll() is None:
                        duplicate.kill()
        assert request(port, "/api/health")[0] == 200
    with socket.socket() as slow:
        with running(path) as port:
            assert request(port, "/api/session", CLIENT)[2]["token"] == cfg["api_token"]
            slow.connect(("127.0.0.1", port))
            slow.sendall(("POST /api/config HTTP/1.1\r\nHost: localhost\r\nX-KonoAsset-Token: "
                          + cfg["api_token"] + "\r\nContent-Length: 42\r\n\r\n{").encode())
            assert request(port, "/api/health")[0] == 200
    # 新規の Rust DB に Python 版の列・インデックスが揃っていることも確認する。
    def schema(file):
        conn = sqlite3.connect(file)
        try:
            return {(kind, name): conn.execute(
                f"PRAGMA {'table_info' if kind == 'table' else 'index_info'}('{name}')"
            ).fetchall() for kind, name in conn.execute(
                "SELECT type, name FROM sqlite_master WHERE type IN ('table','index')"
            )}
        finally:
            conn.close()

    native = PluginConfig.load_or_default(path).db_path
    reference = root / "python.sqlite3"
    SidecarDB(reference)
    tables = schema(native)
    for key, definition in schema(reference).items():
        assert tables.get(key) == definition, (key, tables.get(key), definition)
    assert SidecarDB(native).list_licenses() == {}


def isolation(root, path):
    os.environ["KONOASSET_TEST_ROOT"] = str(root)
    folder = root / "plugin_data_test"
    folder.mkdir()
    path = folder / "config.json"
    PluginConfig(str(root / "test_konoasset_data"), str(folder), api_token="fixture").save(path)
    with running(path) as port:
        assert request(port, "/api/session", CLIENT)[0] == 403
        assert request(port, "/api/config", AUTH | CLIENT)[0] == 403
        assert request(port, "/api/config", AUTH)[2]["environment"] == "TEST"
        assert request(port, "/api/config", AUTH, {"watch_dirs": [str(root)]})[0] == 400
        assert request(port, "/api/config", AUTH, {"projectPath": str(root)})[0] == 400
        assert request(port, "/api/boxes", AUTH, {"projectPath": str(root)})[0] == 400
        assert request(port, "/api/config", AUTH, {"plugin_data_dir": str(root)})[0] == 400
        assert request(port, "/", {})[1]["content-security-policy"] == "frame-ancestors 'self'"


def settings(root, path):
    with running(path) as port:
        with ThreadPoolExecutor(max_workers=4) as threads:
            changes = {"ui_lang": "ko", "ui_theme": "dark", "max_backups": 3, "auto_flush_on_exit": False}
            tasks = [threads.submit(request, port, "/api/config", AUTH, {k: v})
                     for k, v in changes.items()]
            for task in tasks:
                assert task.result()[0] == 200
        cfg = request(port, "/api/config", AUTH)[2]
        saved = json.loads(path.read_bytes())
        assert all(saved[k] == cfg[k] == v for k, v in changes.items())
        # 置換に失敗してもメモリ上の言語を先に変更しない。
        path.rename(root / "before.json")
        path.mkdir()
        assert request(port, "/api/config", AUTH, {"ui_lang": "en"})[0] == 500
        assert request(port, "/api/config", AUTH)[2]["ui_lang"] == "ko"


with TemporaryDirectory() as tmp:
    root = Path(tmp).resolve()
    os.environ.update(LOCALAPPDATA=str(root / "local"), KAP_DEV_SERVER="0",
                      KONOASSET_DATA_DIR=str(root / "data"), KONOASSET_EXT_DATA_DIR=str(root / "plugin"))
    path = root / "plugin/config.json"
    PluginConfig(str(root / "data"), str(path.parent), api_token="fixture",
                 mcp_token="private", mcp_local_full_token="private-full").save(path)
    if CASE in {"assets", "boxes", "storage", "migration", "guards"}:
        from paired import paired
        from importlib import import_module
        with paired(root, running, request) as api:
            import_module(CASE).run(root, path, api)
    else:
        {"http": http, "lifecycle": lifecycle, "managed": managed,
         "isolation": isolation, "settings": settings}[CASE](root, path)
