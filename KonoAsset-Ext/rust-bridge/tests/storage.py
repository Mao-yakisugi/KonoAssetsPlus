"""同一の一時データでストレージ関連の HTTP 応答と復元結果を照合する。"""
import json
from datetime import datetime
from pathlib import Path


def stable(value):
    if isinstance(value, list):
        return [stable(item) for item in value]
    if not isinstance(value, dict):
        return value
    out = {}
    for key, item in value.items():
        if key in ("updated_at", "indexed_at"):
            assert datetime.fromisoformat(item).utcoffset().total_seconds() == 0
            item = "<UTC>"
        out[key] = stable(item)
    return out


def run(root, path, api):
    def compare(endpoint, body=None, status=200):
        py = stable(list(api.py(endpoint, body)))
        rs = stable(list(api.rs(endpoint, body)))
        assert py == rs and py[0] == status, (endpoint, py, rs)
        return rs[1]

    for base in (api.py_root, api.rs_root):
        avatar = base / "data/data" / api.avatar
        wearable = base / "data/data" / api.wearable
        (avatar / "_originals").mkdir(parents=True)
        wearable.mkdir()
        (avatar / "_originals" / "元.zip").write_bytes(b"same")
        (avatar / "layer.PSD").write_bytes(b"12345")
        (wearable / "duplicate").write_bytes(b"same")
        (wearable / "layer.clip").write_bytes(b"123")
    compare("/api/hashes/duplicates")
    assert compare("/api/hashes/scan", {}) == {"indexedFiles": 4, "skippedFiles": 0, "uniqueHashes": 3}
    assert compare("/api/hashes/duplicates")["groups"][0]["count"] == 2
    for call in (api.py, api.rs):
        assert call(f"/api/assets/{api.avatar}/extra", {
            "polygon_count": "200", "material_count": "2", "spec_notes": "確認",
            "booth_shop_url": "https://sample.booth.pm/items/10001",
        })[0] == 200
        assert call("/api/licenses/bulk", {
            "assetIds": [api.wearable],
            "license": {"require_credit": "required", "allow_commercial": "ng", "allow_modify": "ng"},
        })[0] == 200
    sizes = compare("/api/storage/analyze?topN=0")
    assert len(sizes["topAssets"]) == 1 and sizes["topAssets"][0]["polygonCount"] == "200"
    assert (sizes["totalBytes"], sizes["psdBytes"], sizes["originalsBytes"]) == (16, 8, 4)
    assert sizes["duplicateSavingsBytes"] == 4
    compare("/api/storage/analyze?topN=999")
    compare("/api/storage/analyze?topN=oops", status=500)
    for base in (api.py_root, api.rs_root):
        (base / "data/data" / api.wearable / "duplicate").write_bytes(b"changed")
    assert compare("/api/hashes/scan", {})["uniqueHashes"] == 4
    assert not compare("/api/hashes/duplicates")["groups"]

    compare("/api/outfits", {"name": " "}, 400)
    compare("/api/outfits", {"id": "test", "name": " 初期 ", "asset_ids": [api.avatar]})
    compare("/api/outfits", {"id": "test", "name": " コーデ ", "avatarId": api.avatar,
                              "assetIds": ["", api.wearable, api.avatar, "unknown", api.wearable],
                              "notes": " メモ "})
    assert len(compare("/api/outfits")["items"]) == 1
    credits = compare("/api/outfits/test/credits")
    assert credits["itemCount"] == 2 and "商用NG" in credits["markdown"]
    compare("/api/outfits/test/delete", {})
    compare("/api/outfits/test/delete", {}, 404)
    compare("/api/outfits/test/credits", status=404)

    compare("/api/backups")
    for call in (api.py, api.rs):
        assert call("/api/config", {"allow_write_while_running": True})[0] == 200
    compare("/api/backups/missing/restore", {"allowIfRunning": True}, 404)
    compare("/api/backups/missing/restore", {"mode": "full"}, 400)
    compare("/api/backups/delete", {"backup_id": "../escape"}, 404)
    py = backups(api.py, api.py_root, api.library_id)
    rs = backups(api.rs, api.rs_root, api.library_id)
    assert len(py) == len(rs)
    for index, (expected, actual) in enumerate(zip(py, rs)):
        assert expected == actual, (index, expected, actual)

    # Rust ではハードリンクを通じた一時ライブラリ外の読み取りも拒否する。
    other = api.rs_root / "external"
    other.write_bytes(b"untouched")
    linked = api.rs_root / "data/metadata/otherAssets.json"
    linked.hardlink_to(other)
    assert api.rs("/api/backups", {})[0] == 400
    assert other.read_bytes() == b"untouched"


def backups(call, base, library_id):
    meta = base / "data/metadata"
    avatar = meta / "avatars.json"
    original = avatar.read_bytes()
    extra = meta / "worldObjects.json"
    results = []
    identifiers = {}

    def manifest(item):
        stamp = datetime.fromisoformat(item["createdAt"])
        assert item["id"].startswith(stamp.strftime("%Y%m%dT%H%M%S_%fZ_"))
        assert item["libraryId"] == library_id and Path(item["sourceMetadataDir"]) == meta
        identifiers.setdefault(item["id"], len(identifiers))
        reason = item["reason"]
        if reason.startswith("pre_restore_"):
            assert reason == "pre_restore_" + first[:15]
            reason = "safety"
        return {**item, "id": identifiers[item["id"]], "createdAt": "<UTC>",
                "sourceMetadataDir": "<metadata>", "reason": reason}

    status, saved = call("/api/backups", {"reason": "../manual?"})
    assert status == 201 and saved["id"].endswith("____manual_"), saved
    first = saved["id"]
    results.append(manifest(saved))
    changed = json.dumps({"version": 3, "data": [], "unknown": True}).encode()
    avatar.write_bytes(changed)
    extra.write_bytes(changed)
    status, listed = call("/api/backups")
    assert status == 200 and listed["libraryId"] == library_id
    assert listed["items"][0]["removedFiles"] == [extra.name]
    results.append([manifest(i) for i in listed["items"]])
    restore = f"/api/backups/{first}/restore"
    backup_dir = base / "plugin/libraries" / library_id / "backups" / first
    index = backup_dir / "manifest.json"
    for corrupt in ({**saved, "libraryId": "other"}, {**saved, "files": ["avatars.json"]}):
        index.write_text(json.dumps(corrupt), encoding="utf-8")
        error = call(restore, {"allowIfRunning": True})
        assert error[0] == 400 and avatar.read_bytes() == changed
        results.append(error)
    index.write_text(json.dumps(saved), encoding="utf-8")
    (backup_dir / "avatars.json").write_bytes(b'{"version":4,"data":[]}')
    error = call(restore, {"allowIfRunning": True})
    assert error[0] == 400 and avatar.read_bytes() == changed
    results.append(error)
    (backup_dir / "avatars.json").write_bytes(original)
    for options in ({"mode": "invalid"}, {"mode": "full", "expectedRemoved": []}):
        error = call(restore, {"allowIfRunning": True, **options})
        assert error[0] == 400 and avatar.read_bytes() == changed
        results.append(error)

    for mode in ("partial", "full"):
        status, result = call(restore, {"allowIfRunning": True, "mode": mode, "expectedRemoved": [extra.name]})
        assert status == 200 and result["restoredBackupId"] == first, result
        result["restoredBackupId"] = identifiers[first]
        result["safetyBackup"] = manifest(result["safetyBackup"])
        results.append(result)
        assert avatar.read_bytes() == original
        assert extra.exists() == (mode == "partial")
    status, listed = call("/api/backups")
    assert status == 200 and len(listed["items"]) == 3
    results.append([manifest(i) for i in listed["items"]])
    safety = base / "plugin/libraries" / library_id / "backups" / listed["items"][1]["id"]
    assert (safety / avatar.name).read_bytes() == changed
    assert (safety / extra.name).read_bytes() == changed
    status, deleted = call("/api/backups/delete", {"backup_id": first})
    assert status == 200 and deleted == {"ok": True, "deleted": first}
    status, pruned = call("/api/backups/prune", {"keep": 0})
    assert status == 200 and pruned["kept"] == 1
    results.append({**pruned, "deleted": [identifiers[i] for i in pruned["deleted"]]})
    return results
