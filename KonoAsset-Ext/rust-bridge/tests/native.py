"""Compare native MCP plugins in the two isolated bridge fixtures."""
import base64
import io
import json
import shutil
from pathlib import Path
from zipfile import ZipFile


PLUGIN = "native-fixture"
ROUTE = "/api/plugins/" + PLUGIN
TOOL = "plugin." + PLUGIN + ".echo"
ARG = "引数 with spaces & %PATH%"
SERVER = r'''
import json, os, sys
assert len(os.environ["KAP_PLUGIN_TOKEN"]) == 32
assert "LOCALAPPDATA" not in os.environ
assert os.environ["PYTHONIOENCODING"] == "utf-8"
assert os.environ["PYTHONUNBUFFERED"] == "1"
assert os.path.isfile("manifest.json")
for n in range(205):
    print("log", n)
initialized = False
for line in sys.stdin:
    msg = json.loads(line)
    method = msg["method"]
    if method == "initialize":
        assert msg["params"]["protocolVersion"] == "2024-11-05"
        result = {}
    elif method == "notifications/initialized":
        assert "id" not in msg
        initialized = True
        continue
    elif method == "tools/list":
        assert initialized
        result = {"tools": [{"name": "echo", "description": " 挨拶 "}, {"name": "bad.name"}]}
    elif method == "tools/call":
        assert msg["params"]["name"] == "echo"
        data = [os.environ["KAP_PLUGIN_ID"], os.environ["KAP_BRIDGE_URL"],
                sys.argv[1:], msg["params"]["arguments"]]
        result = {"content": [{"type": "text", "text": json.dumps(data, ensure_ascii=False)}]}
    else:
        raise AssertionError(method)
    print(json.dumps({"jsonrpc": "2.0", "id": msg["id"], "result": result}, ensure_ascii=False))
'''


def package():
    sample = Path(__file__).resolve().parents[2] / "sample_plugins/mcp-hello-native/manifest.json"
    manifest = json.loads(sample.read_text(encoding="utf-8"))
    manifest["id"] = PLUGIN
    manifest["backend"].update(args=[ARG], startupTimeoutSec=2)
    manifest["mcp"] = {"tools": [{"name": "echo", "readOnly": True}]}
    data = io.BytesIO()
    with ZipFile(data, "w") as archive:
        archive.writestr("manifest.json", json.dumps(manifest))
        archive.writestr("renderer.js", "// fixture")
        archive.writestr("backend/mcp_entry.py", SERVER)
    return {"zipBase64": base64.b64encode(data.getvalue()).decode("ascii")}


def exercise(call, root, port, archive, use_native_ticket=False):
    def request(path, body=None, expected=200, headers=None):
        status, value = call(path, body, headers)
        assert status == expected, (path, status, value)
        return value

    request("/api/mcp/config", {"enabled": True, "allowWrite": True})
    if use_native_ticket:
        from paired import write_signed_approval_ticket
        # 承認チケットなしでは有効化できないことを確認
        request("/api/mcp/local-token", {"enabled": True, "acknowledgedWarning": True}, 400)
        ticket_token = "test-native-approval-ticket"
        write_signed_approval_ticket(root / "plugin", ticket_token)
        request("/api/mcp/local-token", {
            "enabled": True,
            "acknowledgedWarning": True,
            "approvalToken": ticket_token,
        })
        token = request("/api/mcp/local-token/reveal", {})["localFullToken"]
    else:
        token = request("/api/mcp/local-token", {"enabled": True, "acknowledgedWarning": True})["localFullToken"]

    def mcp(method, params=None):
        msg = {"jsonrpc": "2.0", "id": 37, "method": method, "params": params or {}}
        return request("/mcp", msg, headers={"Authorization": "Bearer " + token})["result"]

    request("/api/plugins/install/zip", archive, 400)
    request("/api/plugins/native-policy", {"allowNativePlugins": True})
    installed = request("/api/plugins/install/zip", archive, 201)
    assert not installed["enabled"]
    request(ROUTE + "/toggle", {"enabled": True}, 400)
    request(ROUTE + "/approve", {"expectedHash": "sha256:0000", "enable": True}, 400)
    approval = {"expectedHash": installed["contentHash"], "enable": True}
    state = request(ROUTE + "/approve", approval)["process"]
    assert state["running"] and state["mcpInitialized"] and state["mcpToolCount"] == 1
    tool = next(item for item in mcp("tools/list")["tools"] if item["name"] == TOOL)
    args = {"name": "こんにちは"}
    echo = mcp("tools/call", {"name": TOOL, "arguments": args})
    assert json.loads(echo["content"][0]["text"]) == [PLUGIN, f"http://127.0.0.1:{port}", [ARG], args]
    logs = request(ROUTE + "/logs")
    assert logs["running"] and logs["pid"] == state["pid"]
    assert len(logs["logs"]) == 200 and any("log 204" in line for line in logs["logs"])

    entry = root / "plugin/plugins" / PLUGIN / "backend/mcp_entry.py"
    entry.write_text(SERVER + "\n# tamper\n", encoding="utf-8")
    listed = request("/api/plugins")["plugins"]
    changed = next(p for p in listed if p["id"] == PLUGIN)
    assert changed["trustStatus"] == "tampered" and not changed["enabled"]
    assert not request(ROUTE + "/logs")["running"]
    approval.update(expectedHash=changed["contentHash"])
    assert request(ROUTE + "/approve", approval)["process"]["running"]
    assert not request(ROUTE + "/stop", {})["running"]
    assert request(ROUTE + "/toggle", {"enabled": True})["process"]["running"]
    request("/api/plugins/native-policy", {"allowNativePlugins": False})
    assert not request(ROUTE + "/logs")["running"]
    return installed["contentHash"], tool, {k: v for k, v in state.items() if k not in ("startedAt", "pid")}


def run(root, path, api):
    archive = package()
    try:
        expected = exercise(api.py, api.py_root, api.py_port, archive, use_native_ticket=False)
        actual = exercise(api.rs, api.rs_root, api.rs_port, archive, use_native_ticket=True)
        assert expected == actual, (expected, actual)
    finally:
        api.py_ctx.stop_all_native_plugins()
    if shutil.which("node"):
        exercise_node(api)


def exercise_node(api):
    # Node.js もコマンド文字列にせず、引数と環境を独立させる。
    manifest = {"id": "node-echo", "runtime": "native", "name": "Node", "version": "1.0.0",
                "permissions": ["backend:process", "mcp:server"],
                "backend": {"runner": "node", "entry": "echo.js", "transport": "stdio", "args": [ARG]}}
    script = """
const lines = require("readline").createInterface({input:process.stdin});
lines.on("line", line => {
  const msg = JSON.parse(line);
  if (msg.id == null) return;
  let result = {};
  if (msg.method === "tools/list") result = {tools:[{name:"echo"}]};
  if (msg.method === "tools/call")
    result = {content:[{type:"text",text:process.argv[2] + process.env.KAP_PLUGIN_ID}]};
  console.log(JSON.stringify({jsonrpc:"2.0", id:msg.id, result}));
});
"""
    assert api.rs("/api/plugins/native-policy", {"allowNativePlugins": True})[0] == 200
    code, installed = api.rs("/api/plugins/install/files", {"files": [
        {"path": "manifest.json", "text": json.dumps(manifest)}, {"path": "echo.js", "text": script}]})
    assert code == 201, installed
    route = "/api/plugins/node-echo"
    try:
        code, approved = api.rs(route + "/approve", {"expectedHash": installed["contentHash"],
                                "expectedPermissions": manifest["permissions"], "enable": True})
        assert code == 200 and approved["process"]["mcpInitialized"], approved
        token = api.rs("/api/mcp/local-token/reveal", {})[1]["localFullToken"]
        code, response = api.rs("/mcp", {"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                                "params": {"name": "plugin.node-echo.echo"}},
                                headers={"Authorization": "Bearer " + token})
        assert code == 200 and response["result"]["content"][0]["text"] == ARG + "node-echo", response
    finally:
        assert api.rs(route + "/revoke", {})[0] == 200
    assert not api.rs(route + "/logs")[1]["running"]
