"""管理・外部認証の契約と、実行中の EXE を使った標準入出力を検証する。"""
import json
import os
from pathlib import Path
import subprocess
import sys


def normalize(data, port, rust):
    # 比較用のポートと、Python スクリプトから実行ファイルに変わった起動指定だけを揃える。
    document = json.loads(json.dumps(data).replace(f"127.0.0.1:{port}", "127.0.0.1:18321"))
    if "clientSnippets" in document:
        bridge = document["clientSnippets"]["stdioBridge"]["mcpServers"]["konoasset-plus"]
        command, args = bridge.pop("command"), bridge.pop("args")
        if rust:
            assert Path(command).samefile(sys.argv[1]) and args == ["--mcp-stdio"]
        else:
            assert Path(command).samefile(sys.executable)
            assert len(args) == 1 and Path(args[0]).name == "mcp_stdio_bridge.py"
    return document


def run_stdio(port, token):
    env = dict(os.environ, KAP_MCP_URL=f"http://127.0.0.1:{port}/mcp", KAP_MCP_TOKEN=token)
    lines = [
        "", "{",
        json.dumps({"jsonrpc": "2.0", "method": "notifications/initialized"}),
        json.dumps({"jsonrpc": "2.0", "id": "接続", "method": "ping"}, ensure_ascii=False),
        json.dumps({"jsonrpc": "2.0", "id": 3, "method": "initialize"}),
    ]
    result = subprocess.run([sys.argv[1], "--mcp-stdio", "--open", "--config", "NUL"],
                            input="\n".join(lines) + "\n", capture_output=True, env=env,
                            encoding="utf-8", timeout=12, check=True)
    parse, ping, init = [json.loads(line) for line in result.stdout.splitlines()]
    assert parse["error"]["code"] == -32700
    assert ping == {"jsonrpc": "2.0", "id": "接続", "result": {}}
    assert init["result"]["serverInfo"]["name"] == "konoasset-plus-mcp"


def run(root, path, api):
    for call in (api.py, api.rs):
        assert call("/api/mcp/status", headers={})[0] == 403
        assert call("/mcp", {}, headers={})[0] == 503
        assert call("/api/v1/assets", headers={})[0] == 503
        assert call("/api/mcp/audit/clear", {})[1] == {"ok": True, "cleared": 2}

    def compare(route, body=None, headers=None, code=200):
        results = []
        for call, port in ((api.py, api.py_port), (api.rs, api.rs_port)):
            status, data = call(route, body, headers=headers)
            assert status == code, (route, status)
            results.append(normalize(data, port, call == api.rs))
        assert results[0] == results[1], (route, [k for k in results[0] if results[0][k] != results[1].get(k)])
        return results[1]

    status = compare("/api/mcp/status")
    assert not any(status[k] for k in ("enabled", "restApiEnabled", "allowWrite", "localFullTokenEnabled"))
    spec = compare("/api/mcp/openapi")
    assert spec == status["clientSnippets"]["openapiSpec"]
    assert len(spec["paths"]) == 9
    compare("/api/mcp/config", {"enabled": "yes"}, code=400)
    compare("/api/mcp/config", {"allowedOrigins": ["https://example.org/bad"]}, code=400)
    compare("/api/mcp/r18", {"mode": "off"})
    compare("/api/mcp/local-token", {"enabled": True}, code=400)
    cfg = compare("/api/mcp/config", {"enabled": True, "allowedOrigins": ["https://example.org/", "https://example.org"],
                                      "sensitiveKeywords": ["Private", "private", ""]})
    assert cfg["restApiEnabled"] and cfg["allowedOrigins"] == ["https://example.org"]
    token = cfg["token"]
    auth = {"Authorization": "Bearer " + token}
    compare("/api/v1/status", headers={**auth, "Origin": "https://untrusted.invalid"}, code=403)
    compare("/api/v1/status", headers={**auth, "Origin": "https://example.org"})
    compare("/api/v1/status", headers={"X-KonoAsset-Token": "fixture"}, code=401)
    compare("/api/v1/status", headers={"Authorization": "Bearer bad"}, code=401)
    assert compare("/api/v1/status", headers=auth)["tokenScope"] == "standard"
    for call in (api.py, api.rs):
        logs = call("/api/mcp/audit?limit=4")[1]["logs"]
        assert [item["status"] for item in logs] == [200, 401, 401, 200]
        assert all(token not in json.dumps(item) for item in logs)
    if os.name == "nt":
        run_stdio(api.rs_port, token)
    for call in (api.py, api.rs):
        assert call("/api/mcp/local-token", {"enabled": True, "acknowledgedWarning": True})[0] == 200
        local = {"Authorization": "Bearer private-full"}
        assert call("/api/v1/status", headers=local)[1]["tokenScope"] == "local_full"
        if call == api.rs:
            assert call("/api/v1/status", headers=local)[1]["allowSensitive"] is False
        assert call("/api/mcp/local-token", {"rotate": True})[0] == 200
        assert call("/api/v1/status", headers=local)[0] == 401
        new = call("/api/mcp/token/rotate", {})[1]["token"]
        assert new != token and len(new) == 32
        assert call("/api/v1/status", headers=auth)[0] == 401
        assert call("/api/v1/status", headers={"Authorization": "Bearer " + new})[0] == 200
        public = json.dumps(call("/api/config")[1])
        assert new not in public and "private-full" not in public
    compare("/api/mcp/kill-switch", {"rotateTokens": True})
    compare("/api/v1/status", headers=auth, code=503)
    compare("/mcp", {}, auth, 503)
