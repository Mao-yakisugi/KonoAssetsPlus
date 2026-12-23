"""同じアセットに対する HTTP 応答と保存内容を独立した一時ライブラリで照合する。"""
import json
from datetime import datetime


def normalize(value, base):
    if isinstance(value, dict):
        result = {}
        for key, item in value.items():
            if key == "updated_at" or (key == "createdAt" and "reason" in value):
                assert datetime.fromisoformat(item).utcoffset().total_seconds() == 0
                item = "<timestamp>"
            if key == "id" and "reason" in value:
                assert item
                item = "<backup-id>"
            result[key] = normalize(item, base)
        return result
    if isinstance(value, list):
        return [normalize(item, base) for item in value]
    if isinstance(value, str):
        return value.replace(str(base), "<root>")
    return value


def run(root, path, api):
    bases = api.py_root, api.rs_root
    avatar, wear = api.avatar, api.wearable
    assets = "/api/assets"
    compat = f"{assets}/{avatar}/compatible"
    rules = "/api/categorize/rules"
    groups = "/api/shared-bodies"
    preview = "/api/categorize/preview"
    apply = "/api/categorize/apply"
    licenses = "/api/licenses"
    archive = f"{assets}/{wear}/archive-original"
    bulk = assets + "/bulk-update"

    def check(endpoint, body=None, status=200):
        results = []
        for base, call in zip(bases, (api.py, api.rs)):
            payload = body(base) if callable(body) else body
            code, result = call(endpoint, payload)
            assert code == status, (endpoint, base.name, code, str(result)[:260])
            results.append(normalize(result, base))
        assert results[0] == results[1], (endpoint, str(results[0])[:300], str(results[1])[:300])
        return results[0]

    for base in bases:
        folder = base / "data/data" / wear / "nested"
        folder.mkdir(parents=True)
        (folder / "boots.FBX").write_bytes(b"test")
        (base / "watch/source.zip").write_bytes(b"test")
        file = base / "data/metadata/avatarWearables.json"
        record = json.loads(file.read_bytes())
        record["data"][0]["description"]["memo"] = "Foo https://shop-1.booth.pm/ja/items/999"
        file.write_text(json.dumps(record), encoding="utf-8")

    assert len(check(assets)["items"]) == 2
    check(assets + "/unclassified")
    check(assets + "/missing/compatible", status=404)
    check(compat)
    check(licenses)
    check(groups)
    check(rules)
    check(preview, {})
    check(groups, {"groups": {}}, 400)
    check(rules, {}, 400)
    check(apply, {"assignments": None}, 400)
    check(groups, {"groups": [None, {}, {"name": " Sample ", "members": [
        "Avatar", {"name": "Friend", "aliases": [" Foo "]}], "caution": " 注意 "}]})
    check(rules, {"rules": [{"category": " 衣装 ", "keywords": ["Foo"]},
                           {"category": "衣装・靴", "keywords": ["boots"], "extensions": [".FBX"]}]})
    check(groups)
    check(rules)
    assert check(preview, {})["items"][0]["suggestedCategory"] == "衣装・靴"
    check(f"{assets}/{wear}/extra", {"manual_fit": True, "polygon_count": 123,
          "meta": {"source": " BOOTH ", "price": "¥1,200", "capturedAt": "2026-01-01"}})
    check(f"{assets}/{wear}/extra", {"spec_notes": " A ", "purchase_date": "2026-11-01"})
    assert check(compat)["manualFitOnlyCount"] == 1
    check(compat + "?includeManualFit=OFF")
    check(f"{assets}/{avatar}/extra", {"avatar_compat_tags": " abc, , DEF "})
    check(f"{assets}/{avatar}/extra", {"avatar_compat_tags": [avatar, " DEF "]})
    assert check(compat + "?includeManualFit=no")["directCount"] == 1
    check(licenses + "/bulk", {"assetIds": [wear], "license": {"require_credit": "wrong"}}, 400)
    patch = {"assetIds": [wear, avatar], "category": " 衣装 ", "addTags": ["a", "a", "b"],
             "addSupportedAvatars": ["test"], "allowIfRunning": True}
    assert check(bulk, dict(patch, dryRun=True))["backup"] is None
    assert check(bulk, patch)["updatedCount"] == 2
    check(bulk, {"assetIds": [wear], "clearCategory": True, "removeTags": ["a"],
                 "removeSupportedAvatars": ["test"], "allowIfRunning": True})
    check(licenses + "/bulk", {"assetIds": [wear, avatar], "syncToKonoAssetTags": True,
          "allowIfRunning": True, "license": {"allow_modify": "ok", "require_credit": "optional",
                                            "allow_commercial": "conditional", "notes": " test "}})
    check(licenses)
    check(apply, {"assignments": [{"assetId": wear, "category": "衣装・靴",
          "addTags": ["靴", "b"], "addSupportedAvatars": ["Foo"]}], "allowIfRunning": True})
    assert check(preview, {})["totalEvaluated"] == 0
    check(preview, {"onlyUnclassified": False})
    check(assets + "/unclassified")
    check(assets)
    check(groups, {"reset": True})
    check(rules, {"reset": True})
    check(archive, lambda b: {"srcPath": str(b / "outside.zip")}, 403)
    check(archive, lambda b: {"srcPath": str(b / "watch/missing.zip")}, 404)
    source = lambda b: {"srcPath": str(b / "watch/source.zip")}
    check(assets + "/missing/archive-original", source, 404)
    if api.py(archive, {"srcPath": str(api.py_root / "watch/source.zip")})[0] == 409:
        assert api.rs(archive, source(api.rs_root))[0] == 409
    else:
        assert api.rs(archive, source(api.rs_root))[0] == 200
        result = check(archive, lambda b: dict(source(b), move=True))
        assert result["fileName"] == "source (1).zip"
        for base in bases:
            assert not (base / "watch/source.zip").exists()
            archived = base / "data/data" / wear / "_originals"
            assert (archived / result["fileName"]).read_bytes() == b"test"
    for filename in ["data/metadata/avatars.json", "data/metadata/avatarWearables.json",
                     "plugin/category_rules.json", "plugin/shared_bodies.json"]:
        assert json.loads((api.py_root / filename).read_bytes()) == json.loads((api.rs_root / filename).read_bytes())
