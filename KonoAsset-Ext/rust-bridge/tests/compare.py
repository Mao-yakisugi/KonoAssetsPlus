"""一時フォルダー内だけで Python 版と Rust 実行ファイルを照合する。"""
import json
import os
import re
import socket
import sqlite3
import subprocess
import sys
import threading
import time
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

EXE, CASE = sys.argv[1:3]
MOCK_STOPPED = sys.argv[3:] == ["--mock-stopped"]
if MOCK_STOPPED:
    from backend import konoasset_store, server
    konoasset_store.is_konoasset_running = server.is_konoasset_running = lambda: False
    os.environ["KAP_MOCK_STOPPED"] = "1"
else:
    os.environ.pop("KAP_MOCK_STOPPED", None)
    if CASE in {"assets", "storage", "booth", "downloads"}:
        # 並列実行中の tasklist の一時的な失敗で同一試験内の前提が変動しないようにする。
        # 起動を確認した場合だけ稼働状態を固定。停止・判定不能時は実装の再検査を維持する。
        from backend import konoasset_store
        if konoasset_store.is_konoasset_running() is True:
            konoasset_store.is_konoasset_running = lambda: True
CLIENT = {"Origin": "http://tauri.localhost"}
AUTH = {"X-KonoAsset-Token": "fixture"}
HEADERS = {
    "content-type", "cache-control", "content-security-policy", "referrer-policy",
    "x-frame-options", "x-content-type-options", "access-control-allow-origin",
    "access-control-allow-methods", "access-control-allow-headers",
    "access-control-expose-headers", "vary",
}


def offline(event, args):
    if (event == "socket.connect" and args[1][0] not in ("127.0.0.1", "::1")) or (
        event == "socket.getaddrinfo" and args[0] not in (None, "localhost", "127.0.0.1", "::1")
    ):
        raise AssertionError("テストでは外部通信禁止")


sys.addaudithook(offline)


def request(port, path, headers=None, data=None):
    body = None if data is None else json.dumps(data).encode()
    method = "OPTIONS" if data == "OPTIONS" else "POST" if body is not None else "GET"
    for attempt in range(3):
        conn = HTTPConnection("127.0.0.1", port, timeout=20)
        try:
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
        except ConnectionAbortedError:
            if attempt == 2 or method != "POST":
                raise
            time.sleep(0.05)
        finally:
            conn.close()


def command(path):
    return [EXE, "--config", str(path), "--parent-stdin", "--no-watch",
            "--host", "127.0.0.1", "--port", "0"]


@contextmanager
def running(path, env=None, watch=False):
    args = command(path)
    if watch:
        args.remove("--no-watch")
    if MOCK_STOPPED:
        env = dict(os.environ if env is None else env, KAP_TEST_CONFIG=str(path),
                   KAP_TEST_WATCH="1" if watch else "0")
        args = [EXE, "--exact", "stopped_tests::serve", "--nocapture", "--quiet"]
    with subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, env=env) as proc:
        try:
            lines = Queue()
            def startup():
                for line in proc.stdout:
                    if b"127.0.0.1:" in line:
                        lines.put(line)
                        return
                lines.put(b"")
            threading.Thread(target=startup, daemon=True).start()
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
            ("/api/config", CLIENT, "OPTIONS"),
            ("/api/config", {"Origin": "null"}, "OPTIONS"),
            ("/api/config", {}), ("/api/config", AUTH | CLIENT),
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
            "/dashboard.js", "/dashboard-health.js",
            "/dashboard-storage.js", "/plugin-frame", "/i18n.js", "/locales/xx.json",
            "/locales/../ja.json", *["/locales/" + f.name for f in (EXT / "extension/locales").glob("*.json")]
        ]]
        expected = [request(server.server_port, *case) for case in cases]
        saved = json.loads(path.read_bytes())
        # 反映前に戻し、Python が生成した DB と台帳をそのまま Rust に渡す。
        path.write_bytes(initial)
        with running(path) as port:
            assert request(port, "/api/config", AUTH | {"Origin": "chrome-extension://fixture"})[0] == 403
            for headers in (CLIENT, {}, {"Origin": "http://localhost:1420"}, {"Origin": "chrome-extension://fixture"}):
                assert request(port, "/api/session", headers)[0] == 403
            for page in ("/", "/dashboard.html"):
                status, headers, body = request(port, page, CLIENT)
                assert status == 200 and b"fixture" not in body
                assert "frame-ancestors 'self'" in headers["content-security-policy"]
            for case, reference in zip(cases, expected):
                actual = request(port, *case)
                # M-12: トークン欠落・不一致のみ Rust 側は 401 を返す（Origin/Host 拒否は 403）。
                if (
                    actual[0] == 401
                    and reference[0] == 403
                    and actual[2] == {"error": "Invalid or missing X-KonoAsset-Token"}
                    and reference[2] == {"error": "Invalid or missing X-KonoAsset-Token"}
                ):
                    assert actual[1] == reference[1], (case, actual[1], reference[1])
                elif (
                    case[0] == "/locales/../ja.json"
                    and actual[0] == 400
                    and reference[0] == 400
                    and actual[2] == {"error": "Invalid request path"}
                    and reference[2] == {"error": "Invalid locale path"}
                ):
                    # Rust 側は全ルート共通のパストラバーサル検証で前段拒否するため 400 文言のみ異なる。
                    assert actual[1] == reference[1], (case, actual[1], reference[1])
                else:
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
        assert request(port, "/api/stats")[0] == 401
        assert request(port, "/api/stats", AUTH)[0] == 409
        assert request(port, "/api/session", CLIENT)[0] == 403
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
        assert cfg["require_auth_token"] is True and len(cfg["api_token"]) == 32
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
            assert request(port, "/api/session", CLIENT)[0] == 403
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
        library = request(port, "/api/config", AUTH)[2]["libraryId"]
        scoped = AUTH | {"X-KonoAsset-Library-Id": library}
        assert request(port, "/api/boxes", AUTH, {"projectPath": str(root)})[0] == 409
        assert request(port, "/api/boxes", scoped, {"projectPath": str(root)})[0] == 400
        assert request(port, "/api/config", AUTH, {"plugin_data_dir": str(root)})[0] == 400
        assert request(port, "/api/unity/projects", AUTH, {"projects": [{"path": str(root)}]})[0] == 400
        assert request(port, "/api/unity/send", scoped, {"mode": "open_in_unity"})[0] == 400
        assert request(port, "/api/extension/ping", AUTH, {"browser": "x" * 16384})[0] == 413
        fixture = root / "web/booth-54321.json"
        with fixture.open("wb") as response:
            response.write(b"{}")
            response.truncate(4 * 1024 * 1024 + 1)
        code, _, tags = request(port, "/api/booth/tags/fetch", AUTH, {"boothItemId": 54321})
        assert code == 200 and tags["errorCount"] == 1 and "上限" in tags["errors"][0]["error"]
        assert request(port, "/", {})[1]["content-security-policy"] == (
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
            "img-src 'self' data: blob: https://booth.pximg.net https://avatars.githubusercontent.com https://raw.githubusercontent.com; "
            "font-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'"
        )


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


def auto_flush(root):
    from contextlib import closing
    from paired import Pair

    base = Pair(root, request).rs_root
    config = base / "plugin/config.json"
    env = dict(os.environ, LOCALAPPDATA=str(base / "local"))
    metadata = base / "data/metadata/avatarWearables.json"
    before = metadata.read_bytes()
    with running(config, env) as port:
        cfg = request(port, "/api/config", AUTH, {
            "auto_flush_on_exit": True, "booth_auto_register_purchased": True})[2]
        library = cfg["libraryId"]
    db = base / "plugin/libraries" / library / "sidecar.sqlite3"
    with closing(sqlite3.connect(db)) as conn, conn:
        conn.execute("""INSERT INTO booth_crawl_list
            (booth_item_id, url, title, list_type, status, added_at)
            VALUES (87654, 'https://booth.pm/ja/items/87654', 'Test', 'purchased', 'pending', '2026-01-01')""")

    def pending(watch, **patch):
        with running(config, env, watch=watch) as port:
            status, _, cfg = request(port, "/api/config", AUTH, patch or None)
            assert status == 200 and cfg["libraryId"] == library, cfg
            return cfg["pendingCount"]

    assert pending(False, auto_flush_on_exit=False) == 1
    assert pending(True) == 1
    assert pending(False, auto_flush_on_exit=True) == 1
    assert metadata.read_bytes() == before
    assert pending(True) == 1
    assert pending(False) == 0
    items = json.loads(metadata.read_bytes())["data"]
    assert [a["description"]["boothItemId"] for a in items] == [10002, 87654]

    # 共有保存先でも KonoAsset 停止中や allowIfRunning=True 指定時は BOOTH 登録を許可する。
    shared = root / "plugin_data_test"
    shared_config = shared / "config.json"
    data = root / "test_konoasset_data"
    (data / "metadata").mkdir(parents=True, exist_ok=True)
    (data / "metadata/avatarWearables.json").write_text('{"version":3,"data":[]}', encoding="utf-8")
    PluginConfig(str(data), str(shared), api_token="fixture", share_original=True,
                 booth_auto_register_purchased=True).save(shared_config)
    with running(shared_config, dict(env, KONOASSET_TEST_ROOT=str(root)), watch=True) as port:
        cfg = request(port, "/api/config", AUTH)[2]
        auth = AUTH | {"X-KonoAsset-Library-Id": cfg["libraryId"]}
        body_allowed = {
            "boothItemId": 55555,
            "purchased": True,
            "title": "Shared Forced Item",
            "shopName": "TestShop",
            "allowIfRunning": True,
        }
        response = request(port, "/api/booth/auto-capture", auth, body_allowed)
        assert response[0] == 200 and not response[2].get("deferredBecauseRunning"), response
        assert request(port, "/api/config", AUTH)[2]["pendingCount"] == 0


with TemporaryDirectory() as tmp:
    root = Path(tmp).resolve()
    os.environ.update(LOCALAPPDATA=str(root / "local"), KAP_DEV_SERVER="0",
                      KONOASSET_DATA_DIR=str(root / "data"), KONOASSET_EXT_DATA_DIR=str(root / "plugin"))
    (root / "web").mkdir()
    os.environ.update(KAP_TEST_WEB_FIXTURES=str(root / "web"), KONOASSET_DISABLE_OS_OPEN="1")
    path = root / "plugin/config.json"
    PluginConfig(str(root / "data"), str(path.parent), api_token="fixture",
                 mcp_token="private", mcp_local_full_token="private-full").save(path)
    if CASE == "auto_flush":
        auto_flush(root)
    elif CASE in {"booth", "desktop", "downloads"}:
        from importlib import import_module
        import_module(CASE).compare(root, running, request)
    elif CASE in {"assets", "boxes", "storage", "migration", "guards", "plugins", "native", "mcp", "hub"}:
        from paired import paired
        from importlib import import_module
        with paired(root, running, request) as api:
            import_module(CASE).run(root, path, api)
    else:
        {"http": http, "lifecycle": lifecycle, "managed": managed,
         "isolation": isolation, "settings": settings}[CASE](root, path)
