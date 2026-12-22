"""Lightweight stdio-to-Streamable-HTTP bridge for MCP clients (e.g., Claude Desktop).

Reads newline-delimited JSON-RPC 2.0 messages from stdin, forwards them to
KonoAsset+Plus local MCP endpoint (`http://127.0.0.1:18321/mcp`), and writes
JSON-RPC responses to stdout. Uses Python standard library only.
"""

from __future__ import annotations

import json
import os
import sys
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen


def main() -> None:
    url = os.environ.get("KAP_MCP_URL", "http://127.0.0.1:18321/mcp").strip()
    token = os.environ.get("KAP_MCP_TOKEN", "").strip()

    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        try:
            req_obj = json.loads(line)
        except json.JSONDecodeError as exc:
            sys.stdout.write(
                json.dumps({
                    "jsonrpc": "2.0",
                    "id": None,
                    "error": {"code": -32700, "message": f"Parse error: {exc}"},
                }) + "\n"
            )
            sys.stdout.flush()
            continue

        req_id = req_obj.get("id") if isinstance(req_obj, dict) else None
        headers = {"Content-Type": "application/json"}
        if token:
            headers["Authorization"] = f"Bearer {token}"

        try:
            req = Request(url, data=line.encode("utf-8"), headers=headers, method="POST")
            with urlopen(req, timeout=20) as resp:
                body = resp.read().decode("utf-8").strip()
                if body:
                    sys.stdout.write(body + "\n")
                    sys.stdout.flush()
        except HTTPError as exc:
            if req_id is not None:
                detail = exc.read().decode("utf-8", errors="replace")[:300]
                sys.stdout.write(
                    json.dumps({
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "error": {"code": -32000, "message": f"HTTP {exc.code}: {detail}"},
                    }) + "\n"
                )
                sys.stdout.flush()
        except (URLError, OSError) as exc:
            if req_id is not None:
                sys.stdout.write(
                    json.dumps({
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "error": {"code": -32000, "message": f"Connection error: {exc}"},
                    }) + "\n"
                )
                sys.stdout.flush()


if __name__ == "__main__":
    main()
