"""Minimal stdio MCP server sample plugin for KonoAsset+Plus Phase 3."""

from __future__ import annotations

import json
import os
import sys


TOOLS = [
    {
        "name": "echo_greeting",
        "description": "Return a greeting message from the native MCP sample plugin.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "name": {"type": "string", "description": "Name to greet"},
            },
        },
    }
]


def _reply(req_id, result=None, error=None) -> None:
    payload = {"jsonrpc": "2.0", "id": req_id}
    if error is not None:
        payload["error"] = error
    else:
        payload["result"] = result
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def main() -> None:
    plugin_id = os.environ.get("KAP_PLUGIN_ID", "mcp-hello-native")
    sys.stderr.write(f"[{plugin_id}] stdio MCP server started\n")
    sys.stderr.flush()

    for raw in sys.stdin:
        line = raw.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except json.JSONDecodeError as exc:
            _reply(None, error={"code": -32700, "message": str(exc)})
            continue

        req_id = msg.get("id")
        method = msg.get("method")
        params = msg.get("params") or {}

        if method == "notifications/initialized":
            continue
        if method == "initialize":
            _reply(
                req_id,
                result={
                    "protocolVersion": "2024-11-05",
                    "capabilities": {"tools": {}},
                    "serverInfo": {"name": plugin_id, "version": "1.0.0"},
                },
            )
        elif method == "tools/list":
            _reply(req_id, result={"tools": TOOLS})
        elif method == "tools/call":
            tname = params.get("name")
            args = params.get("arguments") or {}
            if tname == "echo_greeting":
                who = str(args.get("name") or "VRChat Creator")
                _reply(
                    req_id,
                    result={
                        "content": [
                            {
                                "type": "text",
                                "text": f"Hello, {who}! (from native MCP plugin '{plugin_id}')",
                            }
                        ]
                    },
                )
            else:
                _reply(req_id, error={"code": -32601, "message": f"Unknown tool: {tname}"})
        else:
            if req_id is not None:
                _reply(req_id, error={"code": -32601, "message": f"Unknown method: {method}"})


if __name__ == "__main__":
    main()
