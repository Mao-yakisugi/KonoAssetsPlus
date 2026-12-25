"""独立した一時ライブラリで MCP と REST v1 の公開項目・権限・非表示判定を比較する。"""
import json


def run(root, path, api):
    clients = []
    for call, base in ((api.py, api.py_root), (api.rs, api.rs_root)):
        status, config = call("/api/mcp/config", {"enabled": True, "restApiEnabled": True})
        assert status == 200
        if call == api.rs and "token" not in config:
            reveal_status, revealed = call("/api/mcp/token/reveal", {})
            assert reveal_status == 200
            token = revealed["token"]
        else:
            token = config["token"]
        clients.append((call, {"Authorization": "Bearer " + token}))
        plugin = base / "plugin/plugins/wardrobe"
        plugin.mkdir(parents=True)
        manifest = {"id": "wardrobe", "runtime": "sandbox", "name": "Wardrobe", "version": "1.0.0",
                    "permissions": ["assets:read", "mcp:tools"],
                    "mcp": {"tools": [{"name": "search", "description": "Search outfits",
                                       "inputSchema": {"type": "object", "properties": {}}}]}}
        (plugin / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
        assert call(f"/api/assets/{api.avatar}/extra", {"avatar_compat_tags": [api.avatar]})[0] == 200
        assert call(f"/api/assets/{api.wearable}/extra", {
            "manual_fit": True, "spec_notes": "private.psd", "polygon_count": 12})[0] == 200
        assert call("/api/boxes/box-1/assets/add", {"assetIds": [api.avatar, api.wearable]})[0] == 200
        assert call("/api/outfits", {"id": "set", "name": "衣装", "avatarId": api.avatar,
                                    "assetIds": [api.wearable], "notes": "coord.psd"})[0] == 200

    def compare(endpoint, payload=None, code=200):
        results = []
        for call, headers in clients:
            status, data = call(endpoint, payload, headers)
            assert status == code, (endpoint, status)
            if isinstance(data, dict):
                if "content" in data.get("result", {}):
                    result = data["result"]
                    if not result.get("isError"):
                        data["result"] = json.loads(result["content"][0]["text"])
                value = data.get("result", data)
                if "items" in value:
                    for item in value["items"]:
                        item.pop("updated_at", None)
                        if "asset" in item:
                            # Python 版の内部構造は比較せず、公開する情報のみを検証する。
                            nested = item["asset"]
                            if call == api.py:
                                d = nested["description"]
                                item["asset"] = {"id": nested["id"], "name": d["name"],
                                                 "creator": d["creator"], "tags": d["tags"],
                                                 "boothItemId": d["boothItemId"], "boxIds": ["box-1"],
                                                 **{k: nested[k] for k in ("category", "assetType", "supportedAvatars")}}
            if call == api.rs:
                raw = str(data)
                for forbidden in ("private.psd", "coord.psd", "imageFilename", "localPath",
                                  "dataDir", "pluginDataDir", "spec_notes", "meta_json"):
                    assert forbidden not in raw, (endpoint, forbidden)
            results.append(data)
        assert results[0] == results[1], (endpoint, results)
        return results[1]

    def rpc(method, params=None, code=200):
        return compare("/mcp", {"jsonrpc": "2.0", "id": "abc", "method": method,
                                "params": params or {}}, code)

    def tool(name, **args):
        return rpc("tools/call", {"name": name, "arguments": args})["result"]

    assert rpc("initialize")["result"]["protocolVersion"] == "2024-11-05"
    assert rpc("ping")["result"] == {}
    assert rpc("notifications/initialized", code=202) == b""
    assert rpc("invalid")["error"]["code"] == -32601
    assert rpc("tools/call")["error"]["code"] == -32602
    assert rpc("tools/call", {"name": "plugin.bad"})["error"]["code"] == -32602
    assert rpc("tools/call", {"name": "konoasset.missing"})["error"]["code"] == -32601
    assert compare("/mcp", [])["error"]["code"] == -32600
    assert len(rpc("tools/list")["result"]["tools"]) == 7
    assert tool("konoasset.get_asset")["isError"]
    assert tool("konoasset.import_downloads")["isError"]
    assert "error" in compare("/api/v1/downloads/import", {}, 403)
    assert "error" in compare("/api/v1/missing", code=404)
    assets = "/api/v1/assets"
    assert compare(assets) == tool("konoasset.list_assets")
    assert compare(assets + "?q=wear&box=box-1&limit=1") == tool(
        "konoasset.list_assets", query="wear", boxId="box-1", limit=1)
    assert compare(assets + "?avatar=" + api.avatar)["totalMatched"] == 1
    assert compare(assets + "?category=none&tag=none")["totalMatched"] == 0
    assert compare(assets + "/" + api.wearable) == tool("konoasset.get_asset", assetId=api.wearable)
    matching = compare(assets + "/" + api.avatar + "/compatible?includeManualFit=yes")
    assert matching["directCount"] == 1
    assert matching == tool("konoasset.find_compatible_assets", avatarId=api.avatar, includeManualFit=True)
    assert compare("/api/v1/boxes") == tool("konoasset.list_boxes")
    assert compare("/api/v1/outfits") == tool("konoasset.list_outfits")
    assert compare("/api/v1/outfits/set/credits") == tool("konoasset.get_outfit_credits", outfitId="set")
    assert compare("/api/v1/stats") == tool("konoasset.get_statistics")

    for call, _ in clients:
        assert call("/api/plugins/wardrobe/toggle", {"enabled": True})[0] == 200
        assert call("/api/boxes/create", {"name": "非公開", "aiHidden": True})[0] == 200
        assert call("/api/boxes/box-11/assets/add", {"assetIds": [api.wearable]})[0] == 200
    assert rpc("tools/list")["result"]["tools"][-1]["name"] == "plugin.wardrobe.search"
    assert tool("plugin.wardrobe.search")["count"] == 1
    assert compare(assets + "?boxId=box-11")["items"] == []
    assert compare(assets)["totalLibrary"] == 1
    assert compare("/api/v1/boxes")["items"][0]["assetCount"] == 1
    assert compare("/api/v1/stats")["totalAssets"] == 1
    assert compare("/api/v1/outfits")["items"] == []
    assert compare(assets + "/" + api.avatar + "/compatible")["items"] == []
    assert tool("konoasset.get_asset", assetId=api.wearable)["isError"]
    compare(assets + "/" + api.wearable, code=404)
    compare("/api/v1/outfits/set/credits", code=404)

    for call, _ in clients:
        assert call("/api/mcp/config", {"allowWrite": True, "sensitiveKeywords": ["avatar"]})[0] == 200
    assert "konoasset.import_downloads" in {t["name"] for t in api.py("/mcp", {"jsonrpc": "2.0", "id": "abc", "method": "tools/list", "params": {}}, clients[0][1])[1]["result"]["tools"]}
    assert "konoasset.import_downloads" not in {t["name"] for t in api.rs("/mcp", {"jsonrpc": "2.0", "id": "abc", "method": "tools/list", "params": {}}, clients[1][1])[1]["result"]["tools"]}
    from paired import write_signed_approval_ticket
    assert api.rs("/api/mcp/local-token", {"enabled": True, "acknowledgedWarning": True})[0] == 400
    ticket = "mcp-test-approval-ticket"
    write_signed_approval_ticket(api.rs_root / "plugin", ticket)
    assert api.rs("/api/mcp/local-token", {"enabled": True, "acknowledgedWarning": True, "approvalToken": ticket})[0] == 200
    assert "konoasset.import_downloads" in {t["name"] for t in api.rs("/mcp", {"jsonrpc": "2.0", "id": "abc", "method": "tools/list", "params": {}}, {"Authorization": "Bearer private-full"})[1]["result"]["tools"]}
    assert tool("konoasset.list_assets")["totalLibrary"] == 0

    # サンドボックスの宣言だけで assets:read を代替できないことも確認する。
    restricted = dict(manifest, id="no-read", permissions=["mcp:tools"])
    for call, base in ((api.py, api.py_root), (api.rs, api.rs_root)):
        denied = base / "plugin/plugins/no-read"
        denied.mkdir()
        (denied / "manifest.json").write_text(json.dumps(restricted), encoding="utf-8")
        assert call("/api/plugins/no-read/toggle", {"enabled": True})[0] == 200
    assert tool("plugin.no-read.search")["isError"]

    # プラグインの宣言と失敗応答にもローカルの情報を残さない。
    entry = restricted["mcp"]["tools"][0]
    entry.update(description=r"C:\private\secret", inputSchema={
        "type": "object", "properties": {"query": {"type": "string", "default": "secret.psd"}}})
    manifest_path = api.rs_root / "plugin/plugins/no-read/manifest.json"
    manifest_path.write_text(json.dumps(restricted), encoding="utf-8")
    headers = clients[1][1]
    for method in ("tools/list", r"C:\private\secret"):
        status, result = api.rs("/mcp", {"id": 42, "jsonrpc": "2.0", "method": method}, headers)
        assert status == 200 and "secret" not in str(result)
        if method == "tools/list":
            assert "plugin.no-read.search" in {t["name"] for t in result["result"]["tools"]}
    status, result = api.rs("/api/v1/secret.psd", None, headers)
    assert status == 404 and "secret" not in str(result)
