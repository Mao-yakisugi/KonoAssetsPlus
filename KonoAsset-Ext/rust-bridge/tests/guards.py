"""認証・ライブラリ識別・保存失敗の回帰確認。一時ディレクトリの外は使用しない。"""
import json
import sqlite3
from contextlib import closing


def run(root, path, api):
    auth = {"X-KonoAsset-Token": "fixture"}
    valid = auth | {"X-KonoAsset-Library-Id": api.library_id}
    for endpoint, body in [
        ("/api/boxes", None), ("/api/boxes", {"name": "unused"}),
        ("/api/assets", None), ("/api/assets/bulk-update", {}),
        ("/api/migration/export", None), ("/api/migration/import", {}),
        ("/api/booth/crawl", None), ("/api/booth/crawl/add", {}),
        ("/api/vtyle/register", {}), ("/api/updates/check", {}),
        ("/api/watcher/scan", {}), ("/api/downloads/import", {}),
        ("/api/unity/send", {}), ("/api/outfits/missing/send-unity", {}),
        ("/api/shortcuts/config", {}), ("/api/booth/tags/fetch", {}),
        ("/api/outfits", {}), ("/api/backups", {}), ("/api/hashes/scan", {}),
    ]:
        for header in ({}, valid | {"Origin": "https://outside.test"},
                       valid | {"X-KonoAsset-Library-Id": "stale"}):
            py = api.py(endpoint, body, header)
            rs = api.rs(endpoint, body, header)
            if header == {}:
                assert py[0] == 401 and rs[0] == 401 and py[1] == rs[1], (endpoint, py, rs)
            elif "Origin" in header:
                assert py[0] == 403 and rs[0] == 403, (endpoint, py, rs)
                assert py[1]["error"].startswith("Origin not allowed") and rs[1]["error"].startswith("Origin not allowed"), (endpoint, py, rs)
            else:
                assert py == rs and rs[0] == 409, (endpoint, py, rs)
    for call in (api.py, api.rs):
        assert call("/api/outfits", {"name": "none"}, auth)[0] == 409
        assert call("/api/outfits", {"libraryId": "wrong", "name": "none"}, valid)[0] == 409
        assert call("/api/outfits", {"libraryId": api.library_id, "name": "ok", "id": "ok"}, auth)[0] == 200
        if call == api.rs:
            assert call("/api/boxes", {"name": "global"}, auth)[0] == 409
            assert call("/api/boxes", {"name": "global"}, valid)[0] == 200
        else:
            assert call("/api/boxes", {"name": "global"}, auth)[0] == 200
        assert call("/api/migration/preview", {"bundle": {"format": "konoasset-plus-migration-v1"}}, auth)[0] == 200
        assert call("/api/backups/../restore", {"allowIfRunning": True})[0] == 400

    # SQLite 側が復元処理を中断しても、既存のコーデ・設定・台帳は残る。
    plugin = api.rs_root / "plugin"
    db_path = plugin / "libraries" / api.library_id / "sidecar.sqlite3"
    config = plugin / "config.json"
    before = config.read_bytes()
    app = api.rs
    bundle = app("/api/migration/export")[1]["bundle"]
    bundle["config"]["ui_lang"] = "ko"
    restore = {"bundle": bundle, "mode": "replace"}
    with closing(sqlite3.connect(db_path)) as db:
        db.execute("""CREATE TRIGGER fail_restore BEFORE INSERT ON outfits
                      BEGIN SELECT RAISE(ABORT, 'test rollback'); END""")
        db.commit()
        assert app("/api/migration/import", restore)[0] == 500
        db.execute("DROP TRIGGER fail_restore")
        db.commit()
    assert app("/api/outfits")[1]["items"][0]["id"] == "ok"
    assert config.read_bytes() == before
    assert app("/api/config")[1]["ui_lang"] == "ja"
    assert app("/api/boxes")[1]["normalBoxCount"] == 10

    # DB 書き換えの後、設定ファイルを置き換えられないケース。
    config.rename(plugin / "previous.json")
    config.mkdir()
    try:
        assert app("/api/migration/import", restore)[0] == 500
        assert app("/api/config")[1]["ui_lang"] == "ja"
        assert app("/api/outfits")[1]["items"][0]["id"] == "ok"
    finally:
        config.rmdir()
        (plugin / "previous.json").rename(config)
    assert config.read_bytes() == before

    # 既存のローカル承認を失った状態での変更は拒否する。
    for call, folder in ((api.py, api.py_root), (api.rs, api.rs_root)):
        selection = folder / "local/dev.konoassets.plus.app/library-selection.json"
        raw = json.loads(selection.read_bytes())
        raw["updating"] = True
        selection.write_text(json.dumps(raw), encoding="utf-8")
        result = call("/api/assets/bulk-update", {"assetIds": [api.avatar], "addTags": ["no"]})
        assert result[0] == 409 and result[1]["code"] == "target_mismatch"
        assert not call("/api/config?view=connection")[1]["targetMatch"]
        assert not json.loads((folder / "data/metadata/avatars.json").read_bytes())["data"][0]["description"]["tags"]
