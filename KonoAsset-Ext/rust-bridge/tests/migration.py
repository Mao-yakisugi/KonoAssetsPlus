"""書き出しと復元を交差させ、実際の SQLite と設定を検査する。"""
import json
import sqlite3
from copy import deepcopy
from datetime import datetime


def stable(value):
    if isinstance(value, dict):
        result = {}
        for key, item in value.items():
            if key in {"addedAt", "exportedAt"} and item:
                assert datetime.fromisoformat(item).utcoffset().total_seconds() == 0
                item = "<utc>"
            if key == "safetyBackupId":
                assert item.endswith("_pre_migration_import")
                item = "<backup>"
            result[key] = stable(item)
        return result
    if isinstance(value, list):
        return [stable(item) for item in value]
    return value


def run(root, path, api):
    export = "/api/migration/export"
    preview = "/api/migration/preview"
    restore = "/api/migration/import"

    def compare(endpoint, body=None, code=200):
        results = [call(endpoint, body) for call in (api.py, api.rs)]
        for status, result in results:
            assert status == code, (endpoint, status, str(result)[:200])
        py, rs = [stable(r[1]) for r in results]
        for key in py.keys() | rs.keys():
            if key == "bundle":
                for field in py[key].keys() | rs[key].keys():
                    assert py[key].get(field) == rs[key].get(field), (field, str(py[key].get(field))[:250],
                                                                     str(rs[key].get(field))[:250])
            elif key == "securityNoteCode":
                assert py.get(key) == rs.get(key) == "migration_security_note_excluded"
            elif key == "preview":
                assert py.get(key) == rs.get(key), (key, py.get(key), rs.get(key))
            else:
                assert py.get(key) == rs.get(key), (key, py.get(key), rs.get(key))
        return [r[1] for r in results]

    for base, call in ((api.py_root, api.py), (api.rs_root, api.rs)):
        state = base / "plugin/plugins/plugins_state.json"
        state.parent.mkdir(exist_ok=True)
        state.write_text(json.dumps({"theme": {"enabled": False, "trust": {"approved": True},
                                                "storage": {"accent": "blue"}}}), encoding="utf-8")
        for endpoint, payload in [
            ("/api/boxes", {"name": "お気に入り", "icon": "A"}),
            ("/api/boxes/box-11/assets/add", {"assetIds": [api.wearable]}),
            ("/api/boxes/import-share", {"targetBoxId": "box-11", "payload": {
                "box": {"name": "サンプル"}, "items": [{"name": "未登録", "boothItemId": 60000}]}}),
            ("/api/outfits", {"id": "sample", "name": "一式", "avatarId": api.avatar,
                              "assetIds": [api.wearable], "notes": "data.psd"}),
            (f"/api/assets/{api.wearable}/extra", {"manual_fit": True, "polygon_count": "180",
                "spec_notes": r"C:\local\sample.blend", "avatar_compat_tags": ["a", "b"]}),
            ("/api/licenses/bulk", {"assetIds": [api.avatar], "license": {"require_credit": "required"}}),
        ]:
            status, result = call(endpoint, payload)
            assert status == 200, (endpoint, result)

    compare(export)
    py, rs = compare(export, {"clientPrefs": {"preset": "blue"}})
    for data in (py, rs):
        bundle = data["bundle"]
        raw = json.dumps(bundle)
        assert not any(k in raw for k in ["nonexportable", "private-full", "fixture", "trust", "sample.blend"])
        assert not bundle["includesSecrets"] and not bundle["includesAssetFiles"]
        assert data["preview"]["counts"]["assetBoxLinksMatched"] == 1
        assert data["preview"]["counts"]["sharedBoxItems"] == 1
        assert "file-redacted" in bundle["outfits"][0]["notes"]
    compare(preview, {"bundleJson": json.dumps(rs["bundle"])})
    compare(preview, {"bundle": []}, 400)
    compare(preview, {"bundle": {"format": "unknown"}}, 400)
    compare(restore, {"bundle": rs["bundle"], "mode": "invalid"}, 400)
    for call in (api.py, api.rs):
        assert call("/api/boxes/box-11/delete", {})[0] == 200
        assert call("/api/outfits/sample/delete", {})[0] == 200

    for mode in ("merge", "replace"):
        restored = []
        for call, other, base in [(api.rs, py, api.rs_root), (api.py, rs, api.py_root)]:
            bundle = deepcopy(other["bundle"])
            bundle["config"].update(ui_lang="ko", api_token="ignored", mcp_enabled=True,
                                    allow_native_plugins=True, allowed_origins=["https://example.test"])
            bundle["assetBoxes"][0]["assetId"] = "old-id"
            bundle["assetBoxes"].append({"assetId": "missing", "boxId": "box-11"})
            bundle["outfits"][0]["assetRefs"] = [{"name": "wearable", "creator": "CREATOR"}]
            bundle["plugins"]["theme"]["trust"] = {"injected": True}
            status, result = call(restore, {"bundle": bundle, "mode": mode})
            assert status == 200, (status, str(result)[:240])
            assert result["restored"]["assetBoxLinks"] == 1
            assert result["restored"]["assetBoxLinksUnmatched"] == 1
            assert result["clientPrefs"] == {"preset": "blue"}
            restored.append(stable(result))
            state = json.loads((base / "plugin/plugins/plugins_state.json").read_bytes())
            assert "injected" not in str(state)
            assert state["theme"]["storage"] == {"accent": "blue"}
            cfg = json.loads((base / "plugin/config.json").read_bytes())
            assert cfg["ui_lang"] == "ko" and cfg["api_token"] == "fixture"
            assert not cfg["allow_native_plugins"] and not cfg["mcp_enabled"]
            assert "https://example.test" not in cfg.get("allowed_origins", [])
            assert call("/api/health", headers={"Origin": "https://example.test"})[0] == 403
            assert call("/api/outfits")[1]["items"][0]["asset_ids"] == [api.wearable]
        assert restored[0]["restored"]["skippedBoxes"] == 0
        assert restored[0] == restored[1], restored
        compare(export)

    # Rust が書いた SQLite DB を直接開き、同じファイルへの変更が API 経由でも整合することを検証する。
    db_path = api.rs_root / "plugin/libraries" / api.library_id / "sidecar.sqlite3"
    conn = sqlite3.connect(db_path)
    try:
        box11 = [r[0] for r in conn.execute("SELECT asset_id FROM asset_boxes WHERE box_id = ?", ("box-11",))]
        assert box11 == [api.wearable], box11
        manual_fit = conn.execute("SELECT manual_fit FROM asset_extras WHERE asset_id = ?", (api.wearable,)).fetchone()
        assert manual_fit and manual_fit[0], manual_fit
        req_credit = conn.execute("SELECT require_credit FROM asset_licenses WHERE asset_id = ?", (api.avatar,)).fetchone()
        assert req_credit and req_credit[0] == "required", req_credit
        outfit_name = conn.execute("SELECT name FROM outfits ORDER BY updated_at DESC LIMIT 1").fetchone()
        assert outfit_name and outfit_name[0] == "一式", outfit_name
        with conn:
            conn.execute(
                "INSERT OR IGNORE INTO asset_boxes (box_id, asset_id, added_at) VALUES (?, ?, '2026-01-01T00:00:00Z')",
                ("box-1", api.avatar),
            )
        assert "box-1" in api.rs("/api/boxes")[1]["assetBoxMap"][api.avatar]
        assert api.rs("/api/boxes/box-1/assets/remove", {"assetIds": [api.avatar]})[0] == 200
        box1_after = conn.execute("SELECT asset_id FROM asset_boxes WHERE box_id = ?", ("box-1",)).fetchall()
        assert not box1_after, box1_after
    finally:
        conn.close()
