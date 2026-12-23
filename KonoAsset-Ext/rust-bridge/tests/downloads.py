"""一時ライブラリ、擬似ブラウザー履歴、監視用ファイルのみを使う比較試験。"""
import hashlib
import json
import os
import sqlite3
import time
from contextlib import closing
from pathlib import Path
from uuid import UUID

from assets import normalize
from backend.config import PluginConfig
from backend.konoasset_store import is_konoasset_running
from paired import paired


def history(base):
    folder = base / "watch"
    path = folder / "History"
    with closing(sqlite3.connect(path)) as db, db:
        db.executescript("""
            CREATE TABLE downloads (id INTEGER, target_path TEXT, tab_url TEXT,
                tab_referrer_url TEXT, start_time INTEGER, total_bytes INTEGER);
            CREATE TABLE downloads_url_chains (id INTEGER, chain_index INTEGER, url TEXT);
        """)
        for index, (name, url) in enumerate([
            ("sample.ZIP", "https://booth.pm/ja/items/10002?private"),
            ("new.7z", "https://shop.vtyle.com/ja/products/shop_item-2?secret"),
            ("new.7z", "https://shop.vtyle.com/products/shop_item-2"),
            ("misc.fbx", ""), ("other.txt", "")
        ]):
            db.execute("INSERT INTO downloads VALUES(?,?,?,?,?,?)",
                       (index, str(folder / name), url, "", 13390531200000000 - index, 12))
        db.execute("INSERT INTO downloads_url_chains VALUES(0,0,?)",
                   ("https://sample.booth.pm/items/10002#test",))
    return path


def run(call, base, api, stopped):
    folder = base / "watch"
    library = base / "plugin/libraries" / api.library_id
    responses = []

    def save(path, body=None, status=200):
        code, value = call(path, body)
        assert code == status, (path, code, value)
        responses.append(value)
        return value

    sample = folder / "sample.ZIP"
    sample.write_bytes(b"download")
    (folder / "nested").mkdir()
    (folder / "nested/second.fbx").write_bytes(b"duplicate")
    (folder / "incomplete.zip.part").write_bytes(b"partial")
    with closing(sqlite3.connect(library / "sidecar.sqlite3")) as db, db:
        db.execute("""INSERT INTO asset_hashes(sha256,asset_id,rel_path,file_size,indexed_at)
                      VALUES(?,?,?,?,?)""",
                   (hashlib.sha256(b"duplicate").hexdigest(), api.avatar, "mesh.fbx", 9, "2026"))
    scan = "/api/watcher/scan"
    queue = "/api/watcher/queue"
    assert save(queue)["items"] == []
    result = save(scan, {})
    assert result["duplicateCount"] == result["pendingCount"] == 1
    assert result["cacheHits"] == 0
    first = save(queue + "?status=pending")["items"][0]
    update = f"{queue}/{first['id']}/status"
    save(update, {"status": "dismissed"})
    assert save(scan, {})["cacheHits"] == 2
    assert save(queue + "?status=dismissed")["items"][0]["id"] == first["id"]
    sample.write_bytes(b"version2-new")
    assert save(scan, {})["pendingCount"] == 1
    save(update, {"status": "unknown"}, 400)
    save(queue + "/999/status", {"status": "pending"}, 404)
    save(queue)

    path = history(base)
    before = path.read_bytes()
    source = {"historyPaths": [str(path), str(folder / "absent/History")]}
    assert save("/api/downloads/scan", source | {"limit": 1})["totalFound"] == 1
    found = save("/api/downloads/scan", source)
    assert path.read_bytes() == before
    assert found["totalFound"] == 2 and found["errors"] == ["History not found"]
    booth, vtyle = found["items"]
    assert booth["existingAssetId"] == api.wearable
    assert "secret" not in str(found) and "private" not in str(found)
    assert save("/api/downloads/scan", source | {"onlyKnownShops": False})["totalFound"] == 3

    link = "/api/downloads/auto-link"
    save(link, {}, 400)
    save(link, {"filename": str(sample), "mode": "invalid"}, 400)
    payload = {"filename": str(sample), "referrer": booth["sourceUrl"]}
    if not stopped:
        save("/api/downloads/import", {"entries": [booth]}, 409)
        assert sample.exists()
        return stable(responses, base)
    entry = save(link, payload)["entry"]
    assert Path(entry["stored_path"]).read_bytes() == sample.read_bytes()
    assert save(link, payload)["duplicate"]
    for mode in ("move", "move_backup"):
        file = folder / (mode + ".zip")
        file.write_bytes(mode.encode())
        save(link, {"filename": str(file), "mode": mode})
        assert not file.exists()
    assert (folder / "_KonoAssets_originals/move_backup.zip").read_bytes() == b"move_backup"

    register = "/api/downloads/import"
    save(register, {"entries": "invalid"}, 400)
    save(register, {"entries": [], "assetType": "bad"}, 400)
    (folder / "new.7z").write_bytes(b"fixture")
    body = {"entries": [booth, vtyle | {"title": "帽子", "isAdult": True}], "moveOriginal": True}
    imported = save(register, body)
    assert imported["archivedFilesCount"] == 2 and imported["createdNewCount"] == 1
    assert not sample.exists() and not (folder / "new.7z").exists()
    uid = imported["items"][1]["assetId"]
    UUID(uid)
    file = base / "data/metadata/avatarWearables.json"
    record = json.loads(file.read_bytes())["data"][-1]
    assert record["id"] == uid and record["description"].pop("createdAt") > 0
    responses.append(record)
    with closing(sqlite3.connect(library / "sidecar.sqlite3")) as db:
        assert db.execute("SELECT is_adult FROM asset_extras WHERE asset_id=?", (uid,)).fetchone()[0]
        assert db.execute("SELECT 1 FROM asset_boxes WHERE box_id='box-10' AND asset_id=?", (uid,)).fetchone()
    assert save("/api/downloads/scan", source)["items"][1]["existingAssetId"] == uid
    return stable(responses, base, uid)


def stable(responses, base, uid=None):
    raw = json.dumps(normalize(responses, base))
    return json.loads(raw.replace(uid, "<new-id>") if uid else raw,
                      object_hook=lambda obj: {k: v for k, v in obj.items()
                                               if k not in {"detected_at", "timestamp"}})


def compare(root, running, request):
    mock = os.environ.get("KAP_MOCK_STOPPED") == "1"
    stopped = mock or is_konoasset_running() is False
    with paired(root, running, request) as api:
        py = run(api.py, api.py_root, api, stopped)
        rs = run(api.rs, api.rs_root, api, stopped)
        assert len(py) == len(rs)
        for i, (left, right) in enumerate(zip(py, rs)):
            assert left == right, (i, left, right)
        base = api.rs_root
        config = base / "plugin/config.json"
        original = config.read_bytes()
        assert api.rs("/api/downloads/auto-link", {"filename": str(config), "mode": "move"})[0] == 400
        assert config.read_bytes() == original
        assert api.rs("/api/downloads/scan", {"historyPaths": [str(base / "History")]})[0] == 400
        for db in (base / "plugin/private.db", base / "watch/Cookies.sqlite", base / "plugin/History"):
            assert api.rs("/api/downloads/scan", {"historyPaths": [str(db)]})[0] == 400

        assert api.rs("/api/watcher/scan", {}, {"X-KonoAsset-Token": "fixture"})[0] == 409
        if stopped:
            rollback(api, base)
        else:
            entry = {"localPath": str(base / "watch/sample.ZIP")}
            assert api.rs("/api/downloads/import", {"entries": [entry], "allowIfRunning": True})[0] == 409
            assert api.rs("/api/downloads/auto-link", {"filename": entry["localPath"]})[0] == 409
    if not mock:
        background(root, running, request, base)


def rollback(api, base):
    assert api.rs("/api/downloads/import", {"entries": [{"localPath": str(base / "outside.zip")}]})[0] == 400
    # SQLite 側の失敗後も元のファイルと v3 メタデータを保持する。
    library = base / "plugin/libraries" / api.library_id
    with closing(sqlite3.connect(library / "sidecar.sqlite3")) as db, db:
        db.execute("CREATE TRIGGER stop BEFORE INSERT ON asset_extras BEGIN SELECT RAISE(ABORT,'stop'); END")
    metadata = base / "data/metadata/avatarWearables.json"
    before = metadata.read_bytes()
    src = base / "watch/rollback.zip"
    src.write_bytes(b"original")
    items = [{"localPath": str(src)}, {"downloadDate": "2026-01-01"}]
    assert api.rs("/api/downloads/import", {"entries": items, "moveOriginal": True})[0] == 500
    assert src.read_bytes() == b"original" and metadata.read_bytes() == before


def background(root, running, request, base):
    # 実際の監視ループの再スキャンと終了、およびテスト環境の隔離。
    folder = root / "plugin_data_test"
    watch = folder / "parent/watch"
    watch.mkdir(parents=True)
    path = folder / "config.json"
    PluginConfig(str(root / "test_konoasset_data"), str(folder), api_token="fixture",
                 watch_interval_sec=0.1, watch_dirs=[str(watch)], watch_extensions=[".zip"]).save(path)
    env = dict(os.environ, KONOASSET_TEST_ROOT=str(root))
    auth = {"X-KonoAsset-Token": "fixture"}
    with running(path, env, watch=True) as port:
        cfg = request(port, "/api/config", auth)[2]
        auth["X-KonoAsset-Library-Id"] = cfg["libraryId"]
        assert request(port, "/api/downloads/history-dbs", auth)[2] == {"items": []}
        assert request(port, "/api/downloads/scan", auth, {})[2]["items"] == []
        assert request(port, "/api/downloads/scan", auth, {"historyPaths": [str(base / "watch/History")]})[0] == 400
        assert request(port, "/api/downloads/scan", auth, {"historyPaths": [str(folder / "other.sqlite")]})[0] == 400
        assert request(port, "/api/downloads/scan", auth, {"limit": -1})[0] == 400
        # 監視先なしで待機中にも設定の変更で監視を再開する。
        assert request(port, "/api/config", auth, {"watch_dirs": []})[0] == 200
        (watch / "excluded.fbx").write_bytes(b"skip")
        assert request(port, "/api/config", auth, {"watch_dirs": [str(watch)]})[0] == 200
        for count in (1, 2):
            (watch / f"{count}.zip").write_bytes(b"include")
            end = time.monotonic() + 4
            while time.monotonic() < end:
                rows = request(port, "/api/watcher/queue", auth)[2]["items"]
                if len(rows) == count:
                    break
                time.sleep(0.05)
            assert len(rows) == count and all(item["file_name"].endswith(".zip") for item in rows)

        # 同じファイルの監視継続中にハッシュ索引だけが変更された場合。
        sidecar = folder / "libraries" / cfg["libraryId"] / "sidecar.sqlite3"
        with closing(sqlite3.connect(sidecar)) as db:
            assert db.execute("SELECT seq FROM sqlite_sequence WHERE name='watch_queue'").fetchone() == (2,)
            with db:
                db.execute("""INSERT INTO asset_hashes(sha256,asset_id,rel_path,file_size,indexed_at)
                           VALUES(?,?,?,?,?)""",
                           (hashlib.sha256(b"include").hexdigest(), "asset", "mesh", 7, "2026"))
            end = time.monotonic() + 4
            while time.monotonic() < end:
                rows = request(port, "/api/watcher/queue?status=duplicate", auth)[2]["items"]
                if len(rows) == 2:
                    break
                time.sleep(0.05)
            assert len(rows) == 2
            time.sleep(0.35)
            assert db.execute("SELECT seq FROM sqlite_sequence WHERE name='watch_queue'").fetchone() == (4,)

        # 監視先の祖先がテスト環境外を指すリンクへ差し替わった場合。
        outside = root / "outside"
        (outside / "watch").mkdir(parents=True)
        (outside / "watch/not-allowed.zip").write_bytes(b"outside")
        parent = watch.parent
        parent.rename(folder / "previous")
        if os.name == "nt":
            import _winapi
            _winapi.CreateJunction(str(outside), str(parent))
            assert os.path.samefile(parent, outside)
        else:
            parent.symlink_to(outside, target_is_directory=True)
        time.sleep(0.35)
        with closing(sqlite3.connect(sidecar)) as db:
            assert db.execute("SELECT COUNT(*) FROM watch_queue").fetchone() == (2,)