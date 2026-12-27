"""一時フォルダー内だけで純 Rust バイナリ KonoAsset-Bridge.exe を検証する。"""
import base64
import hashlib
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
from paired import write_config

EXE, CASE = sys.argv[1:3]
MOCK_MODE = sys.argv[3:]
os.environ.pop("KAP_MOCK_RUNNING", None)
os.environ.pop("KAP_MOCK_STOPPED", None)
if MOCK_MODE == ["--mock-stopped"]:
    os.environ["KAP_MOCK_STOPPED"] = "1"
elif MOCK_MODE == ["--mock-running"]:
    os.environ["KAP_MOCK_RUNNING"] = "1"
else:
    assert not MOCK_MODE, MOCK_MODE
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
def running(path, env=None, watch=False, approval_secret=None):
    args = command(path)
    if watch:
        args.remove("--no-watch")
    if MOCK_MODE:
        env = dict(os.environ if env is None else env, KAP_TEST_CONFIG=str(path),
                   KAP_TEST_WATCH="1" if watch else "0")
        args = [EXE, "--exact", "stopped_tests::serve", "--nocapture", "--quiet"]
    with subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, env=env) as proc:
        try:
            if approval_secret and not MOCK_MODE:
                proc.stdin.write(f"KAP_APPROVAL_SECRET={approval_secret}\n".encode("utf-8"))
                proc.stdin.flush()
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
    with running(path) as init_port:
        init_cfg = request(init_port, "/api/config", AUTH)[2]
        library_id = init_cfg["libraryId"]
    lib_dir = path.parent / "libraries" / library_id
    db_path = lib_dir / "sidecar.sqlite3"
    conn = sqlite3.connect(db_path)
    try:
        with conn:
            conn.executescript("""
                INSERT INTO asset_licenses (asset_id, updated_at) VALUES ('existing', 't');
                INSERT INTO booth_crawl_list (booth_item_id, url, added_at, status, list_type)
                    VALUES (1, 'fixture', 't', 'pending', 'purchased');
                INSERT INTO watch_queue(file_path,file_name,sha256,file_size,status,detected_at)
                    VALUES ('p','p','a',1,'duplicate','t'),('q','q','b',2,'pending','t');
                INSERT INTO booth_update_checks(booth_item_id,signature,last_checked_at,has_update)
                    VALUES (1,'s','t',1);
                INSERT INTO outfits(id,name,updated_at) VALUES ('o','name','t');
            """)
    finally:
        conn.close()
    backup = lib_dir / "backups" / "one"
    backup.mkdir(parents=True, exist_ok=True)
    (backup / "manifest.json").write_text(json.dumps({"id": "one", "libraryId": library_id}), encoding="utf-8")
    with running(path) as port:
        assert request(port, "/api/health")[0] == 200
        assert request(port, "/api/health", {"Host": "invalid.test"})[0] == 403
        assert request(port, "/api/health", {"Origin": "https://invalid.test"})[0] == 403
        assert request(port, "/api/config", CLIENT, "OPTIONS")[0] == 204
        assert request(port, "/api/config", {"Origin": "null"}, "OPTIONS")[0] == 403
        assert request(port, "/api/config", {})[0] == 401
        assert request(port, "/api/config", AUTH | CLIENT)[0] == 200
        assert request(port, "/api/config?view=connection", AUTH)[0] == 200
        assert request(port, "/api/stats", {"X-KonoAsset-Token": "wrong"})[0] == 401
        stats_code, _, stats_body = request(port, "/api/stats", AUTH)
        assert stats_code == 200 and stats_body["counts"]["assets"] == 2, stats_body
        assert request(port, "/api/config", {}, {})[0] == 401
        assert request(port, "/api/config", AUTH, {"libraryId": "stale"})[0] == 409
        assert request(port, "/api/config", AUTH | {"X-KonoAsset-Library-Id": "stale"})[0] == 409
        assert request(port, "/api/config", AUTH, {"ui_lang": "fr"})[0] == 400
        assert request(port, "/api/config", AUTH, {"ui_lang": ""})[0] == 400
        assert request(port, "/api/config", AUTH, {"ui_lang": "zh_Hant", "api_token": "ignored"})[0] == 200
        assert request(port, "/api/config", AUTH, {"ui_theme": "dark", "max_backups": 6})[0] == 200
        cfg_after = request(port, "/api/config", AUTH)[2]
        assert cfg_after["ui_lang"] == "zh-TW" and cfg_after["ui_theme"] == "dark" and cfg_after["max_backups"] == 6, cfg_after
        assert request(port, "/api/config", AUTH | {"Origin": "chrome-extension://fixture"})[0] == 403
        for headers in (CLIENT, {}, {"Origin": "http://localhost:1420"}, {"Origin": "chrome-extension://fixture"}):
            assert request(port, "/api/session", headers)[0] == 403
        for page in ("/", "/dashboard.html"):
            status, headers, body = request(port, page, CLIENT)
            assert status == 200 and b"fixture" not in body
            assert "frame-ancestors 'self'" in headers["content-security-policy"]
        for static_path in ("/dashboard.js", "/dashboard-health.js", "/dashboard-storage.js", "/plugin-frame", "/i18n.js"):
            assert request(port, static_path, CLIENT)[0] == 200, static_path
        assert request(port, "/locales/xx.json", CLIENT)[0] == 404
        assert request(port, "/locales/../ja.json", CLIENT)[0] == 400
        for loc in (EXT / "extension/locales").glob("*.json"):
            assert request(port, "/locales/" + loc.name, CLIENT)[0] == 200, loc.name
    saved = json.loads(path.read_bytes())
    assert saved["api_token"] == "fixture" and saved["ui_theme"] == "dark" and saved["max_backups"] == 6
    assert (meta / "avatars.json").read_bytes() == original
    conn = sqlite3.connect(db_path)
    try:
        rows = conn.execute("SELECT asset_id FROM asset_licenses WHERE asset_id = 'existing'").fetchall()
        assert rows == [("existing",)], rows
    finally:
        conn.close()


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
            # 設定パス単位の Mutex により二重起動が即終了することを確認する。
            # --parent-stdin 指定時（Tauri 管理下）は EXIT_ALREADY_RUNNING (99) とエラー出力を返す。
            with subprocess.Popen(
                command(path), stdin=subprocess.PIPE, stderr=subprocess.PIPE
            ) as other:
                try:
                    assert other.wait(timeout=5) == 99
                    assert b"BRIDGE_ERROR:ALREADY_RUNNING" in other.stderr.read()
                finally:
                    if other.poll() is None:
                        other.kill()
            # 開いたパイプのまま終了することを確認し、EOF 終了と区別する（大文字小文字違いの同一パスも対象）。
            with subprocess.Popen(
                command(str(path).upper()), stdin=subprocess.PIPE, stderr=subprocess.PIPE
            ) as duplicate:
                try:
                    assert duplicate.wait(timeout=4) == 99
                    assert b"BRIDGE_ERROR:ALREADY_RUNNING" in duplicate.stderr.read()
                finally:
                    if duplicate.poll() is None:
                        duplicate.kill()
            # 単体起動（--parent-stdin なし）は従来通り終了コード 0 で静かに終了する。
            standalone_cmd = [arg for arg in command(path) if arg != "--parent-stdin"]
            with subprocess.Popen(standalone_cmd, stdin=subprocess.PIPE) as standalone:
                try:
                    assert standalone.wait(timeout=4) == 0
                finally:
                    if standalone.poll() is None:
                        standalone.kill()
        assert request(port, "/api/health")[0] == 200
    with socket.socket() as slow:
        with running(path) as port:
            assert request(port, "/api/session", CLIENT)[0] == 403
            slow.connect(("127.0.0.1", port))
            slow.sendall(("POST /api/config HTTP/1.1\r\nHost: localhost\r\nX-KonoAsset-Token: "
                          + cfg["api_token"] + "\r\nContent-Length: 42\r\n\r\n{").encode())
            assert request(port, "/api/health")[0] == 200
    # 新規の Rust DB に必要なテーブル群が作成されていることを確認する。
    db_files = list((path.parent / "libraries").glob("*/sidecar.sqlite3"))
    if not db_files:
        db_files = [path.parent / "sidecar.sqlite3"]
    conn = sqlite3.connect(db_files[0])
    try:
        names = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        for required in (
            "asset_hashes", "asset_licenses", "asset_extras",
            "boxes", "asset_boxes", "booth_crawl_list",
            "watch_queue", "booth_update_checks", "outfits",
        ):
            assert required in names, (required, names)
        assert conn.execute("SELECT COUNT(*) FROM asset_licenses").fetchone()[0] == 0
    finally:
        conn.close()


def running_edits(root):
    os.environ["KONOASSET_TEST_ROOT"] = str(root)
    data = root / "test_konoasset_data"
    plugin = root / "plugin_data_test"
    config = plugin / "config.json"
    meta = data / "metadata/avatarWearables.json"
    meta.parent.mkdir(parents=True)
    aid = "11111111-1111-4111-8111-111111111111"
    asset = {"id": aid, "category": "", "supportedAvatars": [], "description": {
        "name": "Wear", "creator": "Test", "tags": [], "dependencies": [], "createdAt": 123,
        "boothItemId": 1, "memo": "", "imageFilename": None}}
    original = json.dumps({"version": 3, "data": [asset]}).encode()
    meta.write_bytes(original)
    edits = [
        ("/api/assets/bulk-update", {"assetIds": [aid], "addTags": ["bulk"]}),
        ("/api/categorize/apply", {"assignments": [{"assetId": aid, "category": "Wear"}]}),
        ("/api/licenses/bulk", {"assetIds": [aid], "license": {"allow_modify": "ok"},
                                "syncToKonoAssetTags": True}),
    ]
    for enabled in (False, True):
        write_config(config, data, plugin, api_token="fixture", allow_write_while_running=enabled)
        with running(config) as port:
            assert request(port, "/api/stats", AUTH)[2]["konoassetRunning"] is True
            library = request(port, "/api/config", AUTH)[2]["libraryId"]
            auth = AUTH | {"X-KonoAsset-Library-Id": library}
            blocked = [{}, *({"allowIfRunning": v} for v in (False, None, "true", "false", 1))]
            if not enabled:
                blocked.insert(0, {"allowIfRunning": True})
            for path, body in edits:
                for flags in blocked:
                    status, _, result = request(port, path, auth, body | flags)
                    assert status == 409 and "本体の停止" in result["error"], (path, flags, status, result)
                    assert meta.read_bytes() == original
                    assert not list((plugin / "libraries" / library / "backups").glob("*"))
                    assert request(port, "/api/licenses", AUTH)[2]["items"] == {}
            status, _, preview = request(port, edits[0][0], auth, edits[0][1] | {"dryRun": True})
            assert status == 200 and preview["updatedCount"] == 1 and meta.read_bytes() == original
            if enabled:
                # タグ同期中にメタデータを読み込めない場合も、SQLite に部分保存しない。
                meta.write_bytes(b'{"version":3,"data":null}')
                status, _, result = request(port, edits[2][0], auth, edits[2][1] | {"allowIfRunning": True})
                assert status == 400 and "Unsupported metadata" in result["error"], (status, result)
                assert request(port, "/api/licenses", AUTH)[2]["items"] == {}
                meta.write_bytes(original)
                for path, body in edits:
                    status, _, result = request(port, path, auth, body | {"allowIfRunning": True})
                    assert status == 200 and result["backup"], (path, status, result)
                assert request(port, "/api/licenses", AUTH)[2]["items"][aid]["allow_modify"] == "ok"
                item = json.loads(meta.read_bytes())["data"][0]
                assert item["category"] == "Wear" and item["description"]["tags"] == ["bulk", "lic:改変OK"]


def isolation(root, path):
    os.environ["KONOASSET_TEST_ROOT"] = str(root)
    folder = root / "plugin_data_test"
    folder.mkdir()
    path = folder / "config.json"
    write_config(path, str(root / "test_konoasset_data"), str(folder), api_token="fixture")
    with running(path) as port:
        assert request(port, "/api/session", CLIENT)[0] == 403
        assert request(port, "/api/config", AUTH | CLIENT)[0] == 403
        assert request(port, "/api/config", AUTH)[2]["environment"] == "TEST"
        install = "/api/plugins/install/folder"
        source = folder / "source" / "sample-theme"
        source.mkdir(parents=True)
        manifest = json.dumps({"id": "sample-theme", "name": "Sample", "version": "1"})
        (source / "manifest.json").write_text(manifest, encoding="utf-8")
        outside = root / "outside"
        outside.mkdir()
        (outside / "manifest.json").write_text(manifest, encoding="utf-8")
        assert request(port, install, AUTH, {"folderPath": str(outside)})[0] == 403
        assert not (folder / "plugins/sample-theme").exists()
        assert request(port, install, AUTH, {"folderPath": str(source.parent)})[0] == 201
        assert (folder / "plugins/sample-theme/manifest.json").is_file()
        assert request(port, install, AUTH, {"folderPath": str(source), "overwrite": True})[2]["overwritten"]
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
            "default-src 'self'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; "
            "img-src 'self' data: blob: https://booth.pximg.net https://avatars.githubusercontent.com https://raw.githubusercontent.com; "
            "font-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'"
        )
        css_code, css_headers, _ = request(port, "/dashboard.css", {})
        assert css_code == 200 and "text/css" in css_headers.get("content-type", "")


def settings(root, path):
    with running(path) as port:
        fixture = EXT.parent / "shared/bridge_security/fixtures/user_settings.json"
        exported = json.loads(fixture.read_bytes())
        assert request(port, "/api/config", AUTH, exported)[0] == 200
        cfg = request(port, "/api/config", AUTH)[2]
        saved = json.loads(path.read_bytes())
        assert all(saved[k] == cfg[k] == v for k, v in exported.items())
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
    write_config(shared_config, str(data), str(shared), api_token="fixture", share_original=True,
                 booth_auto_register_purchased=True)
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
    write_config(path, str(root / "data"), str(path.parent), api_token="fixture",
                 mcp_token="private", mcp_local_full_token="private-full")
    if CASE == "running_edits":
        running_edits(root)
    elif CASE == "auto_flush":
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
