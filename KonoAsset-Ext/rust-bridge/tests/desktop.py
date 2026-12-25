"""OS のショートカット登録、フォーカス変更、外部アプリ起動なしで両実装を照合。"""
from datetime import datetime
from pathlib import Path

from paired import paired


def stable(value, root, port):
    if isinstance(value, list):
        return [stable(item, root, port) for item in value]
    if isinstance(value, str):
        return value.replace(str(root), "<root>").replace(f"127.0.0.1:{port}/", "127.0.0.1:0/")
    if not isinstance(value, dict):
        return value
    result = {}
    for key, item in value.items():
        if key in {"sent_at", "updated_at", "lastSeenAt"} and item:
            assert datetime.fromisoformat(item).utcoffset().total_seconds() == 0
            item = "<UTC>"
        if key == "timestamp":
            assert isinstance(item, float) and item > 0
            item = "<epoch>"
        result[key] = stable(item, root, port)
    return result


def compare(root, running, request):
    with paired(root, running, request) as api:
        manager = api.py_ctx.hotkey_manager
        manager._enum_windows = lambda: []
        manager._get_foreground = lambda: 0
        manager._focus_window = lambda *_: False

        def strip_rust_ext_fields(value):
            if isinstance(value, dict) and isinstance(value.get("browserExtension"), dict):
                value = dict(value)
                ext = dict(value["browserExtension"])
                ext.pop("onlineWindowSec", None)
                ext.pop("recentlySeen", None)
                value["browserExtension"] = ext
            return value

        def check(endpoint, body=None, status=200, headers=None, rs_status=None):
            results = []
            for base, port, call in [(api.py_root, api.py_port, api.py),
                                     (api.rs_root, api.rs_port, api.rs)]:
                data = body(base) if callable(body) else body
                code, value = call(endpoint, data, headers)
                st = stable(value, base, port)
                if call == api.rs:
                    st = strip_rust_ext_fields(st)
                results.append((code, st))
            expected_rs = status if rs_status is None else rs_status
            assert results[0][0] == status and results[1][0] == expected_rs, (endpoint, results)
            assert results[0][1] == results[1][1], (endpoint, results)
            return results[1][1]

        # 配布時の実行ファイル横と同じパスで有無を判定する。
        setup = "/api/extension/setup-info"
        api.py_ctx.extension_dir = Path(api.rs(setup)[1]["extensionDir"])
        info = check(setup)
        check(setup, status=401, headers={})
        check("/api/extension/ping", {"version": " 1.0+foo<", "browser": "Fire!fox"})
        state = check(setup)["browserExtension"]
        assert state["connected"] and state["version"] == "1.0+foo" and state["browser"] == "Firefox"
        rs_ext = api.rs(setup)[1]["browserExtension"]
        assert rs_ext["recentlySeen"] is True and rs_ext["onlineWindowSec"] == 300
        check("/api/extension/open-folder", {}, 200 if info["manifestExists"] else 404)
        check("/api/extension/open-guide", {"lang": "zh-CN"}, 200 if info["guideAvailable"] else 404)
        ext_headers = {"Origin": "chrome-extension://fixture", "X-KonoAsset-Token": "fixture"}
        for call in (api.py, api.rs):
            code, value = call("/api/extension/open-guide", {}, ext_headers)
            assert code == 403 and value["error"].startswith("Origin not allowed"), (code, value)

        shortcut = "/api/shortcuts/config"
        check("/api/shortcuts/status")
        result = check(shortcut, {"unityToggleHotkey": "meta + ctrl + ~", "unityToggleEnabled": False,
                                  "appShortcutsEnabled": False,
                                  "appShortcutBindings": {"openSettings": "option+del", "search": ""}})
        assert result["unityToggle"]["hotkey"] == "Ctrl+Win+Backquote"
        assert result["appShortcutBindings"]["openSettings"] == "Alt+Delete"
        check(shortcut, {"unityToggleHotkey": "a"}, 400)
        check(shortcut, {"appShortcutBindings": {"openPlugins": "Alt+A+B"}}, 400)
        check(shortcut, {"appShortcutBindings": {"openSettings": None}, "unityToggleHotkey": "F12"})
        check(shortcut, {"resetAppShortcuts": True, "unityToggleEnabled": True})
        check("/api/shortcuts/toggle-unity", {})
        check("/api/shortcuts/status")

        for base in (api.py_root, api.rs_root):
            project = base / "Project"
            (project / "Assets").mkdir(parents=True)
            (project / "ProjectSettings").mkdir()
            avatar = base / "data/data" / api.avatar
            (avatar / "sub").mkdir(parents=True)
            (avatar / "sub" / "model.UnityPackage").write_bytes(b"package")
            (avatar / "a.zip").write_bytes(b"zip")
            (avatar / "readme.txt").write_bytes(b"text")
            wearable = base / "data/data" / api.wearable
            (wearable / "_originals").mkdir(parents=True)
            (wearable / "_originals" / "source.zip").write_bytes(b"ignored")
            (wearable / "jacket.fbx").write_bytes(b"jacket")

        check("/api/unity/projects", {"projects": "bad"}, 400)
        check("/api/unity/projects", lambda base: {"projects": [
            {"name": "", "path": str(base / "Project")}, {}, {"path": str(base / "Missing")}]})
        assert check("/api/unity/projects")["items"][0]["isValidUnityProject"]
        check("/api/licenses/bulk", {"assetIds": [api.avatar], "license": {
            "allow_modify": "ok", "require_credit": "required", "notes": "出典"}})
        listing = check(f"/api/unity/assets/{api.avatar}/files")
        assert listing["files"][0]["isUnityPackage"] and listing["files"][1]["isRecommended"]
        send = "/api/unity/send"
        check(send, {"mode": "invalid"}, 400)
        check(send, {"assetId": "missing"}, 404)
        check(send, {"assetId": api.avatar, "relPath": "../bad.zip"}, 404)
        check(send, {"assetId": api.avatar, "relPath": "a.zip", "mode": "open_in_unity"}, 400)
        check(send, {"assetId": api.avatar, "relPath": "a.zip"}, 400)
        for _ in range(2):
            check(send, lambda base: {"assetId": api.avatar, "relPath": listing["files"][0]["relPath"],
                                      "projectPath": str(base / "Project")})
        check("/api/outfits", {"id": "test", "name": "服装", "avatarId": api.avatar,
                               "assetIds": [api.avatar, api.wearable]})
        check("/api/outfits/missing/send-unity", {}, 404)
        check("/api/outfits/test/send-unity", {}, 400)
        outfit = check("/api/outfits/test/send-unity", lambda base: {"projectPath": str(base / "Project")})
        assert outfit["copiedFilesCount"] == 2
        assert len(check("/api/unity/history")["items"]) == 4

        def output(base):
            inbox = base / "Project/KonoAsset_Inbox"
            return {path.relative_to(inbox): path.read_bytes() for path in inbox.rglob("*") if path.is_file()}

        assert output(api.py_root) == output(api.rs_root)
        assert Path("Avatar/LICENSE_MEMO (1).txt") in output(api.rs_root)
        assert api.rs(send, {"assetId": api.avatar, "relPath": "a.zip:stream",
                             "projectPath": str(api.rs_root / "Project")})[0] == 404
        assert api.rs(send, {"assetId": api.avatar, "relPath": "a.zip",
                             "projectPath": str(api.rs_root / "Project"), "libraryId": "wrong"})[0] == 409
        assert api.rs(f"/api/assets/{api.avatar}/sensitive", {"isAdult": True})[0] == 200
        assert api.rs(send, {"assetId": api.avatar, "relPath": "a.zip",
                             "projectPath": str(api.rs_root / "Project")})[0] == 404
        assert "files" not in api.rs(f"/api/unity/assets/{api.avatar}/files")[1]
        assert all(item["asset_id"] != api.avatar for item in api.rs("/api/unity/history")[1]["items"])
        status, filtered = api.rs("/api/outfits/test/send-unity", {"projectPath": str(api.rs_root / "Project")})
        assert status == 200 and filtered["copiedFilesCount"] == 1
        assert filtered["copiedFiles"][0]["assetName"] == "Wearable"
        credits = Path(filtered["memoPath"]).read_text(encoding="utf-8")
        assert "[Wearable]" in credits and "[Avatar]" not in credits and "/items/10001" not in credits
