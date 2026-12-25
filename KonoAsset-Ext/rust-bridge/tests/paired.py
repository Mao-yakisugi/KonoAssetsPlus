"""同じ初期状態を独立した二つの保存先に作り、両実装を実際の HTTP で呼ぶ。"""
import json
import os
import threading
from contextlib import contextmanager
from pathlib import Path

from backend.config import PluginConfig
from backend.server import create_server


class Pair:
    avatar = "22222222-2222-4222-8222-222222222221"
    wearable = "22222222-2222-4222-8222-222222222222"
    marker = "55555555-5555-4555-8555-555555555555"

    def __init__(self, root, request):
        self.py_root = root / "python"
        self.rs_root = root / "rust"
        self.request = request
        for base in (self.py_root, self.rs_root):
            local = base / "local/dev.konoassets.plus.app"
            local.mkdir(parents=True)
            data = base / "data"
            meta = data / "metadata"
            meta.mkdir(parents=True)
            (data / ".konoasset-plus.uuid").write_text(self.marker, encoding="ascii")
            (local / "private-library.txt").write_text(str(data), encoding="utf-8")
            (local / "preference.json").write_text(json.dumps({"dataDirPath": str(data)}))
            (local / "library-selection.json").write_text(json.dumps(
                {"path": str(data), "shared": False, "uuid": self.marker}))
            for index, (name, item_id, filename) in enumerate([
                    ("Avatar", self.avatar, "avatars.json"),
                    ("Wearable", self.wearable, "avatarWearables.json")]):
                item = {"id": item_id, "description": {"name": name, "creator": "Creator",
                        "dependencies": [], "tags": [], "boothItemId": 10001 + index,
                        "createdAt": 123, "memo": "", "imageFilename": None}}
                if index:
                    item.update(category="", supportedAvatars=[self.avatar])
                (meta / filename).write_text(json.dumps({"version": 3, "data": [item]}), encoding="utf-8")
            (base / "watch").mkdir()
            PluginConfig(str(data), str(base / "plugin"), api_token="fixture",
                         watch_dirs=[str(base / "watch")], mcp_token="nonexportable",
                         mcp_local_full_token="private-full").save(base / "plugin/config.json")

    def call(self, port, path, body, headers):
        auth = {"X-KonoAsset-Token": "fixture", "X-KonoAsset-Library-Id": self.library_id}
        status, _, value = self.request(port, path, auth if headers is None else headers, body)
        return status, value

    def py(self, path, body=None, headers=None):
        return self.call(self.py_port, path, body, headers)

    def rs(self, path, body=None, headers=None):
        return self.call(self.rs_port, path, body, headers)


TEST_APPROVAL_SECRET = "test-parent-approval-secret-0123456789"


def write_signed_approval_ticket(plugin_dir: Path, token: str, secret: str = TEST_APPROVAL_SECRET):
    import hashlib
    import hmac
    import time

    now = int(time.time())
    expires = now + 60
    canonical = f"v1:{token}:{now}:{expires}".encode("utf-8")
    mac = hmac.new(secret.encode("utf-8"), canonical, hashlib.sha256).hexdigest()
    (plugin_dir / ".local_full_approval.json").write_text(
        json.dumps({"token": token, "issuedAt": now, "expiresAt": expires, "mac": mac}),
        encoding="utf-8",
    )


@contextmanager
def paired(root, running, request):
    pair = Pair(root, request)
    os.environ["LOCALAPPDATA"] = str(pair.py_root / "local")
    ext = Path(__file__).resolve().parents[2] / "extension"
    server, pair.py_ctx = create_server(pair.py_root / "plugin/config.json", ext, port=0)
    pair.py_port = server.server_port
    pair.library_id = pair.py_ctx.library_id
    thread = threading.Thread(target=server.serve_forever, args=(0.05,), daemon=True)
    thread.start()
    try:
        env = dict(
            os.environ,
            LOCALAPPDATA=str(pair.rs_root / "local"),
            KAP_APPROVAL_SECRET=TEST_APPROVAL_SECRET,
        )
        with running(pair.rs_root / "plugin/config.json", env) as pair.rs_port:
            for call in (pair.py, pair.rs):
                status, config = call("/api/config?view=connection")
                assert status == 200 and config["targetMatch"], config
            yield pair
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)
