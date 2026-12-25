"""外部へ接続せず、両ブリッジの巡回・登録・更新検知を照合する。"""
import io
import json
import os
import re
from contextlib import ExitStack
from datetime import datetime
from pathlib import Path
from unittest.mock import patch
from urllib.parse import urlsplit
from uuid import UUID

from paired import paired


def compare(root, running, request):
    fixtures = root / "web"
    assert Path(os.environ["KAP_TEST_WEB_FIXTURES"]) == fixtures
    product = {
        "name": "Avatar用 ワンピース", "price": "¥1,200", "is_adult": True,
        "shop": {"name": "ショップ", "url": "https://sample.booth.pm/"},
        "category": {"name": "衣装"}, "tags": [{"name": " 衣装 "}, "ドレス", ""],
        "images": [{"resized": "https://booth.pm/image.png"}],
        "description": "ポリゴン数 約 12,300\nマテリアル数: 3",
        "variations": [{"name": "標準", "price": 1200}, {"name": "単品", "status": "sale"}],
    }

    def publish():
        for bid in (12345, 10001):
            (fixtures / f"booth-{bid}.json").write_text(json.dumps(product), encoding="utf-8")

    publish()
    (fixtures / "image.png").write_bytes(b"\x89PNG\r\n\x1a\n" + b"0" * 184)
    (fixtures / "vtyle-a_1.html").write_text(
        '<meta property="og:title" content="帽子 &amp; 靴 - VTYLE Shop">'
        '<meta name="description" content="Avatar用">', encoding="utf-8")

    def fake_open(req, timeout):
        url = urlsplit(req.full_url)
        if url.path == "/image.png":
            name = "image.png"
        elif url.hostname == "booth.pm":
            name = "booth-" + url.path.split("/")[-1]
        else:
            name = "vtyle-" + url.path.split("/")[-1] + ".html"
        assert (fixtures / name).is_file(), name
        response = io.BytesIO((fixtures / name).read_bytes())
        response.headers = {"Content-Type": "image/png"}
        return response

    with ExitStack() as stack:
        for name in ("booth_importer", "vtyle_importer", "update_checker"):
            stack.enter_context(patch(f"backend.{name}.urlopen", fake_open))
        api = stack.enter_context(paired(root, running, request))
        run(api, product, publish)


def normalize(value, base, mapping):
    if isinstance(value, list):
        return [normalize(v, base, mapping) for v in value]
    if isinstance(value, dict):
        result = {}
        for k, v in value.items():
            if k == "id" and "reason" in value:
                assert v
                v = "backup"
            if k in ("last_checked_at", "added_at", "updated_at", "fetched_at", "capturedAt",
                     "createdAt") and v:
                if isinstance(v, str):
                    assert datetime.fromisoformat(v.replace("Z", "+00:00")).utcoffset().total_seconds() == 0
                else:
                    assert v == 123 or v > 1_000_000_000_000
                v = "time"
            if k == "imageFilename" and v:
                assert v.endswith(".png") and (base / "data/images" / v).stat().st_size == 192
                v = "thumb.png"
            result[k] = normalize(v, base, mapping)
        return result
    if isinstance(value, str):
        return mapping.get(value, value.replace(str(base), "<root>"))
    return value


def run(api, product, publish):
    pairs = [(api.py, api.py_root, {}), (api.rs, api.rs_root, {})]

    def compare(path, data=None, status=200):
        results = []
        for call, base, mapping in pairs:
            code, result = call(path, data)
            assert code == status, (path, base.name, code, str(result)[:240])
            for item in (result.get("autoRegistered") or result).get("added", []):
                asset_id = item["id"]
                assert UUID(asset_id).version == 4 and asset_id not in mapping
                assert (base / "data/data" / asset_id).is_dir()
                mapping[asset_id] = f"asset-{len(mapping)}"
            results.append(normalize(result, base, mapping))
        if results[0] != results[1]:
            for k in set(results[0]) | set(results[1]):
                a, b = results[0].get(k), results[1].get(k)
                if a != b:
                    offset = next((i for i, (x, y) in enumerate(zip(str(a), str(b))) if x != y), 0)
                    window = slice(max(0, offset - 60), offset + 160)
                    raise AssertionError((path, k, str(a)[window], str(b)[window]))
            raise AssertionError(path)
        return results[0]

    crawl = "/api/booth/crawl"
    tags = "/api/booth/tags/fetch"
    capture = "/api/booth/auto-capture"
    compare(tags, {"boothItemIds": []}, 400)
    compare(tags, {"boothItemId": 0}, 400)
    compare(tags, {"boothItemIds": list(range(1, 22))}, 400)
    assert compare(tags, {"boothItemIds": ["12345", 12345]})["fetchedCount"] == 1
    assert compare(crawl + "/add", {"text": "10001\n12345\n12345\ninvalid",
                                     "urls": ["https://booth.pm/ja/items/23456/?x=1"]}, 201)["addedCount"] == 3
    compare(crawl + "/23456/delete", {})
    compare(crawl + "/23456/delete", {}, 404)
    compare(crawl + "/fetch", {"boothItemIds": [12345]})
    compare(crawl + "/fetch", {"boothItemIds": []})
    compare(crawl)
    compare(capture, {"items": [{"boothItemId": 12345}, {"purchased": True, "boothItemId": False}]})
    compare(capture, {"url": "https://booth.pm/ja/items/12345", "captureUnpurchased": True})
    auto = compare(capture, {"boothItemId": 12345, "purchased": True, "autoRegisterPurchased": True,
                             "meta": {"price": "¥800", "capturedAt": "2025-10-11T12:13:14Z"}})
    if auto["deferredBecauseRunning"]:
        assert os.environ.get("KAP_MOCK_STOPPED") != "1"
        assert auto["autoRegistered"] is None and auto["items"][0]["status"] == "pending"
        compare(crawl + "/register", {"boothItemIds": [12345]}, 409)
        compare("/api/booth/flush-purchased", {}, 409)
        compare("/api/vtyle/register", {"items": [{"productId": "a"}]}, 409)
        assert compare(crawl)["items"][0]["status"] == "pending"
        for _, base, _ in pairs:
            assert not (base / "data/images").exists() and not (base / "data/data").exists()
        # 保留中も登録済み商品の更新検知はサイドカーのみで動作する。
        compare("/api/updates/check", {"boothItemIds": [10001]})
        product.update(name="新版", price="¥2,000", variations=[])
        publish()
        assert compare("/api/updates/check", {"boothItemIds": [10001]})["updatesFoundCount"] == 1
        compare("/api/updates/10001/dismiss", {})
        compare("/api/updates")
        return
    assert auto["autoRegistered"]["added"][0]["isAdult"]
    compare(crawl + "/register", {"boothItemIds": [10001, 12345, 99999]})
    compare(crawl + "/register", {"boothItemIds": [10001], "assetType": "OtherAsset",
                                  "skipExisting": False, "autoCategorize": False, "defaultTags": ["a", " a "]})
    compare(crawl)
    compare("/api/booth/flush-purchased", {})
    for call, _, mapping in pairs:
        _, boxes = call("/api/boxes")
        asset = next(iter(mapping))
        assert asset in boxes["sensitiveAssetIds"] and "box-10" in boxes["assetBoxMap"][asset]

    urls = {"text": "https://shop.vtyle.com/products/a_1?hl=ja\nhttps://shop.vtyle.com/en/products/a_1"}
    compare("/api/vtyle/register", urls)
    assert compare("/api/vtyle/register", urls)["skippedExistingCount"] == 1
    compare("/api/vtyle/register", {"assetType": "Avatar", "items": [
        {"productId": "b", "title": "小物", "price": "無料"}]})
    check = "/api/updates/check"
    selection = {"boothItemIds": [12345]}
    assert compare(check, selection)["specsExtractedCount"] == 1
    assert compare(check, selection)["updatesFoundCount"] == 0
    product.update(name="新版", price="¥2,000", variations=[])
    publish()
    assert compare(check, selection)["updatesFoundCount"] == 1
    compare("/api/updates")
    compare("/api/updates/12345/dismiss", {})
    compare("/api/updates/99999/dismiss", {}, 404)
    compare("/api/updates")
    compare("/api/assets")
    for call, _, _ in pairs:
        _, assets = call("/api/assets")
        extra = next(a["extra"] for a in assets["items"] if a["description"]["boothItemId"] == 12345)
        assert extra["polygon_count"] == "12,300" and extra["material_count"] == "3"
