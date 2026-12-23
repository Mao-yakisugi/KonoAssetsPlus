"""Box API checks against a pair of isolated loopback servers."""
import json
from datetime import datetime


def stable(data):
    if isinstance(data, list):
        return [stable(x) for x in data]
    if not isinstance(data, dict):
        return data
    result = {}
    for key, value in data.items():
        if key in {"addedAt", "updatedAt", "updated_at", "exportedAt"}:
            assert datetime.fromisoformat(value).utcoffset().total_seconds() == 0
        elif key == "boxAssetAddedMap":
            result[key] = {bid: sorted(mapping) for bid, mapping in value.items()}
        else:
            result[key] = stable(value)
    return result


def run(root, path, api):
    boxes = "/api/boxes"
    share = boxes + "/import-share"
    preview = share + "/preview"
    asset = f"/api/assets/{api.avatar}"
    wearable = f"/api/assets/{api.wearable}"

    def same(endpoint, body=None, status=200):
        left = api.py(endpoint, body)
        right = api.rs(endpoint, body)
        assert left[0] == right[0] == status, (endpoint, left, right)
        assert stable(left[1]) == stable(right[1]), (endpoint, left, right)
        return right[1]

    assert same(boxes)["normalBoxCount"] == 9
    created = same(boxes, {"name": " 旅の道具 ", "icon": "🧭"})["box"]
    assert created["id"] == "box-11"
    route = boxes + "/" + created["id"]
    same(boxes + "/create", {"name": "あ" * 45, "aiHidden": True})
    same(route, {"name": " 道具 ", "icon": "🧳"})
    same(boxes + "/missing", {}, 404)
    same(boxes + "/missing/assets/add", {}, 404)
    same(boxes + "/box-10/delete", {}, 400)
    same(boxes + "/box-12/share", {}, 400)
    same(boxes + "/move", {"toBoxId": "missing"}, 404)
    same(route + "/assets/add", {"assetIds": [api.avatar, " ", api.avatar, api.wearable]})
    same(route + "/assets/remove", {"assetIds": [api.avatar, api.avatar]})
    same(asset + "/boxes", {"boxIds": ["missing", "box-11", "box-11", "box-12"]})
    assert same(boxes)["sensitiveAssetIds"] == [api.avatar]
    same(boxes + "/move", {"fromBoxId": "box-12", "toBoxId": "box-11", "assetIds": [api.avatar]})
    same(boxes + "/move", {"toBoxId": "box-11", "assetIds": [api.wearable]})
    assert not same(boxes)["sensitiveAssetIds"]

    body = {"payload": {"box": {"name": "小物", "icon": "🌲"}, "items": [
        10001, 10001, {"name": "wearable", "creator": "creator"},
        {"b": 90901, "n": "道具", "m": r"メモ C:\fixture\source.psd", "g": ["a", "a"]},
        {"name": "参考", "url": "file:///tmp/test"},
    ]}}
    result = same(preview, body)
    assert result["matchedCount"] == result["unmatchedCount"] == 2
    assert "source.psd" not in str(result)
    same(preview, {"shareText": "🌲 小物（1件）\n1. 道具 / 作者 https://booth.pm/ja/items/90901"})
    same(preview, {"shareText": "小物\n[道具](https://shop.booth.pm/items/90901)"})
    same(preview, {"shareJson": json.dumps(body["payload"])})
    same(preview, {"shareText": " "}, 400)
    same(share, {**body, "targetBoxId": "missing"}, 404)
    same(share, {**body, "targetBoxId": "box-11"})
    same(boxes)

    # 圧縮結果には実装差があるため、双方のコードを相手側で復号して比較する。
    exports = []
    for call in (api.py, api.rs):
        status, value = call(route + "/share", {"includeMemo": True})
        assert status == 200 and value["itemCount"] == 4
        assert json.loads(value["shareJson"]) == value["payload"]
        assert value["payload"]["includesAssetFiles"] is False
        for prefix in ("", "compact"):
            def get(key):
                return value[prefix + key if prefix else key[0].lower() + key[1:]]
            assert get("ShareCode").startswith("KAPB:")
            assert get("CodeLength") == len(get("ShareCode"))
            assert get("MessageLength") == len(get("DiscordMessage"))
            assert get("DiscordFits") == (get("MessageLength") <= 2000)
        exports.append(value)
    for key in ("payload", "shareText", "recommendedShareMode", "excludedSensitiveCount"):
        assert stable(exports[0][key]) == stable(exports[1][key]), key
    for key in ("discordMessage", "compactDiscordMessage", "shareJson", "shareText"):
        a = api.py(preview, {"shareText": exports[1][key]})
        b = api.rs(preview, {"shareText": exports[0][key]})
        assert a == b and a[0] == 200, (key, a, b)
    py = api.py(share, {"shareCode": exports[1]["shareCode"]})
    rs = api.rs(share, {"shareCode": exports[0]["shareCode"]})
    assert py[0] == rs[0] == 200 and stable(py[1]) == stable(rs[1]), (py, rs)
    same(route + "/shared-items/1/delete", {})
    same(route + "/shared-items/1/delete", {})
    same(route + "/shared-items/rematch", {})
    same(route + "/clear", {})
    same(route + "/delete", {})
    assert same(boxes)["normalBoxCount"] == 11
    same(wearable + "/sensitive", {"override": "force_hide"})
    protected = same(boxes)
    assert protected["sensitiveAssetIds"] == [api.wearable]
    assert protected["assetMetaMap"][api.wearable]["name"] == "Wearable"
    same(asset + "/sensitive", {"isAdult": True})
    assert api.rs(boxes)[1]["sensitiveAssetIds"] == [api.avatar, api.wearable]
    assert api.rs(asset + "/sensitive", {"isAdult": False})[0] == 400
    assert api.rs(wearable + "/sensitive", {"override": "force_allow"})[0] == 400
    assert api.rs(boxes + "/box-10/share", {"allowR18": True})[0] == 400
    status, value = api.rs(boxes + "/box-13/share", {"allowR18": True})
    assert status == 200 and value["excludedSensitiveCount"] == 2
    assert all(it["boothItemId"] not in {10001, 10002} for it in value["payload"]["items"])

