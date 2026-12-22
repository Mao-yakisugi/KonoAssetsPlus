import json
import os
from unittest.mock import patch
from urllib.request import Request, urlopen


def isolated_settings(root):
    return patch.dict(os.environ, LOCALAPPDATA=str(root))


def client(ctx):
    headers = {"Content-Type": "application/json", "X-KonoAsset-Token": ctx.config.api_token,
               "X-KonoAsset-Library-Id": ctx.library_id}

    def request(url, method="GET", body=None):
        data = None if body is None else json.dumps(body).encode()
        with urlopen(Request(url, data=data, method=method, headers=headers), timeout=5) as resp:
            return resp.status, json.load(resp)
    return request
