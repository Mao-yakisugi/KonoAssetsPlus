"""同じ初期状態を独立した二つの保存先に作り、純 Rust バイナリを実際の HTTP で検証する。"""
import json
import os
from contextlib import contextmanager
from pathlib import Path


def write_config(path: Path, data_dir: str, plugin_dir: str, **extra):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    cfg = {
        "konoasset_data_dir": str(data_dir),
        "plugin_data_dir": str(plugin_dir),
        "watch_dirs": [],
        "unity_projects": [],
        "port": 18321,
        "require_auth_token": True,
    }
    cfg.update(extra)
    path.write_text(json.dumps(cfg, ensure_ascii=False, indent=2), encoding="utf-8")


class Pair:
    avatar = "22222222-2222-4222-8222-222222222221"
    wearable = "22222222-2222-4222-8222-222222222222"
    marker = "55555555-5555-4555-8555-555555555555"

    def __init__(self, root, request):
        self.py_root = root / "python"
        self.rs_root = root / "rust"
        self.request = request
        self.library_id = ""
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
            write_config(
                base / "plugin/config.json",
                str(data),
                str(base / "plugin"),
                api_token="fixture",
                watch_dirs=[str(base / "watch")],
                mcp_token="nonexportable",
                mcp_local_full_token="private-full",
            )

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
    env_a = dict(os.environ, LOCALAPPDATA=str(pair.py_root / "local"))
    env_a.pop("KAP_APPROVAL_SECRET", None)
    env_b = dict(os.environ, LOCALAPPDATA=str(pair.rs_root / "local"))
    env_b.pop("KAP_APPROVAL_SECRET", None)
    with running(
        pair.py_root / "plugin/config.json",
        env_a,
        approval_secret=TEST_APPROVAL_SECRET,
    ) as pair.py_port, running(
        pair.rs_root / "plugin/config.json",
        env_b,
        approval_secret=TEST_APPROVAL_SECRET,
    ) as pair.rs_port:
        status_a, config_a = pair.call(pair.py_port, "/api/config?view=connection", None, {"X-KonoAsset-Token": "fixture"})
        status_b, config_b = pair.call(pair.rs_port, "/api/config?view=connection", None, {"X-KonoAsset-Token": "fixture"})
        assert status_a == 200 and config_a["targetMatch"], config_a
        assert status_b == 200 and config_b["targetMatch"], config_b
        assert config_a["libraryId"] and config_a["libraryId"] == config_b["libraryId"], (config_a, config_b)
        pair.library_id = config_b["libraryId"]
        yield pair
