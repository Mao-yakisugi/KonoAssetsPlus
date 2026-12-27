"""一時ディレクトリだけを使い、導入、再検証、保存領域とメディア配信を両実装で比較する。"""
import base64
import io
import json
import stat
import struct
import zipfile
from http.client import HTTPConnection

API = "/api/plugins"
PLUGIN = "/sample-theme"
AUTH = {"X-KonoAsset-Token": "fixture"}
JSON = {**AUTH, "Content-Type": "application/json"}


def archive(files):
    data = io.BytesIO()
    with zipfile.ZipFile(data, "w", zipfile.ZIP_DEFLATED) as zf:
        for name, content in files:
            zf.writestr(name, content)
    return data.getvalue()


def package(data):
    return {"zipBase64": base64.b64encode(data).decode()}


def invalid_archives(check, files, rust):
    link = zipfile.ZipInfo("link.js")
    link.create_system = 3
    link.external_attr = (stat.S_IFLNK | 0o777) << 16
    entries = list(files.items())
    for name in ("../escape.txt", "/escape.txt", "C:/escape.txt", "forbidden.exe", link):
        check("/install/zip", package(archive(entries + [(name, "target")])), 400)
    check("/install/zip", package(archive(entries + [(f"p{i}.txt", "x") for i in range(199)])), 400)
    check("/install/zip", package(archive(entries)[:-20]), 400)
    large = bytearray(archive(entries + [("large.txt", b"A" * (25 * 1024 * 1024))]))
    check("/install/zip", package(large), 400)
    if rust:
        # 中央ディレクトリの申告サイズを縮めても、実際の展開量で拒否する。
        struct.pack_into("<I", large, large.rindex(b"PK\x01\x02") + 24, 16)
        check("/install/zip", package(large), 400)
        corrupt = bytearray(archive(entries))
        struct.pack_into("<I", corrupt, corrupt.rindex(b"PK\x01\x02") + 16, 1)
        check("/install/zip", package(corrupt), 400)
        check("/install/zip", package(archive(entries + [("../escape/", "")])), 400)
    assert check("")["plugins"] == []


def exercise(call, base, port):
    results = []

    def check(path, body=None, status=200, headers=None):
        code, value = call(API + path, body, headers)
        assert code == status, (path, code, str(value)[:300])
        if status < 400 or status == 409:
            if isinstance(value, dict):
                for key in ("updatedAt", "pluginsDir", "bundledDir"):
                    value.pop(key, None)
                for item in value.get("media", {}).values():
                    item.pop("updatedAt", None)
            results.append((path, code, value))
        return value

    def binary(path, data=None, **headers):
        conn = HTTPConnection("127.0.0.1", port, timeout=5)
        try:
            conn.request("POST" if data else "GET", API + PLUGIN + path, data, {**AUTH, **headers})
            res = conn.getresponse()
            payload = res.read()
            if data:
                assert res.status == 200, payload
                value = json.loads(payload)
                value.pop("updatedAt")
                results.append((path, res.status, value))
            else:
                results.append((path, res.status, payload, res.getheader("Content-Type"),
                                res.getheader("Accept-Ranges"), res.getheader("Content-Range")))
            return res.status, payload
        finally:
            conn.close()

    pack = check("/bundled")
    assert pack["totalCount"] > 0
    first = pack["items"][0]["id"]
    bundled = {"pluginIds": [first], "overwrite": False, "enable": True}
    assert check("/bundled/install", bundled)["installedCount"] == 1
    assert check("/bundled/install", bundled)["skipped"] == [first]
    assert check("")["plugins"][0]["provenance"]["official"]
    check("/" + first + "/uninstall", {})
    manifest = {"id": "sample-theme", "name": "配色", "version": "1",
                "permissions": ["storage", "theme", "storage", "unknown"],
                "injects": {"css": "ui/main.css"}, "author": "作者",
                "homepage": "https://shop.booth.pm/example"}
    files = {"manifest.json": json.dumps(manifest), "ui/main.css": "body{color:#135;}"}
    invalid_archives(check, files, base.name == "rust")
    payload = package(archive([("sample-theme/" + k, v) for k, v in files.items()]))
    installed = check("/install/zip", payload, 201)
    assert not installed["enabled"]
    assert check("/install/zip", payload, 409)["conflict"]
    assert check(PLUGIN + "/toggle", {"enabled": True})["enabled"]
    assert check("/rescan", {})["enabledCount"] == 1
    assert check(PLUGIN + "/files/ui/main.css") == files["ui/main.css"].encode()
    check(PLUGIN + "/files/%2e%2e/manifest.json", status=400)
    check(PLUGIN + "/files/ui/unknown.js", status=404)
    check(PLUGIN + "/storage", {"key": "保存", "value": ["日本語", 2, True]})
    check(PLUGIN + "/storage", {"key": "empty", "value": None})
    check(PLUGIN + "/storage", {"key": "large", "value": "x" * 262144}, 400)
    check(PLUGIN + "/storage")
    check(PLUGIN + "/media/bg", {"filename": "bad.gif", "dataBase64": "AAAAAA=="}, 400, JSON)
    check(PLUGIN + "/media/font", {"filename": "type.woff", "dataBase64": "d09GRg=="}, headers=JSON)
    movie = b"\x00\x00\x00\x18ftypisom" + bytes(range(16))
    binary("/media/bg", movie, **{"X-Filename": "video.mp4", "Content-Type": "video/mp4"})
    assert len(check(PLUGIN + "/media")["media"]) == 2
    for spec, status, expected in [("bytes=1-8", 206, movie[1:9]), ("bytes=-3", 206, movie[-3:]),
                                   ("bytes=100-", 416, b""), ("bytes=4-", 206, movie[4:])]:
        assert binary("/media/bg", Range=spec) == (status, expected)
    check(PLUGIN + "/media/bg/delete", {})
    check(PLUGIN + "/media/bg", status=404)
    folder = base / "source/sample-theme"
    (folder / "ui").mkdir(parents=True)
    for name, content in files.items():
        (folder / name).write_text(content, encoding="utf-8")
    check("/install/folder", {"folderPath": str(folder.parent), "overwrite": True}, 403)
    result = check("/install/zip", {**payload, "overwrite": True}, 201)
    assert result["overwritten"] and result["enabled"]
    assert check(PLUGIN + "/uninstall", {})["keptStorage"]
    assert check("/orphaned-storage")["count"] == 1
    rows = [{"path": "sample-theme/" + k, "text": v} for k, v in files.items()]
    check("/install/files", {"files": rows + [{"path": "../evil.js", "text": ""}]}, 400)
    check("/install/files", {"files": rows + [{"path": "run.cmd", "text": ""}]}, 400)
    check("/install/files", {"files": rows}, 201)
    assert check(PLUGIN + "/storage")["storage"]["保存"][0] == "日本語"
    assert check(PLUGIN + "/purge-storage", {})["pluginInstalled"]
    assert not check(PLUGIN + "/media")["media"]
    check(PLUGIN + "/uninstall", {"deleteStorage": True})
    assert not check("/orphaned-storage")["count"]
    return results


def run(root, path, api):
    expected = exercise(api.py, api.py_root, api.py_port)
    actual = exercise(api.rs, api.rs_root, api.rs_port)
    assert len(expected) == len(actual)
    for left, right in zip(expected, actual):
        assert left == right, (left[0], str(left)[-400:], str(right)[-400:])
