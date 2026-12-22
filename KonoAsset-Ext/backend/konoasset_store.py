"""KonoAsset純正 metadata/*.json の非破壊読み書きレイヤー."""

from __future__ import annotations

import json
import os
import re
import tempfile
import subprocess
from .protection import library_lock, validate
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from .backup_manager import BackupManager


ASSET_TYPE_FILES: Dict[str, str] = {
    "Avatar": "avatars.json",
    "AvatarWearable": "avatarWearables.json",
    "WorldObject": "worldObjects.json",
    "OtherAsset": "otherAssets.json",
}

KONOASSET_PROCESS_NAMES = (
    "konoasset.exe",
    "konoasset+plus.exe",
    "konoassets+plus.exe",
    "konoassets-plus.exe",
    "konoasset-plus.exe",
)
_PROCESS_NAMES_ASCII = frozenset(name.encode("ascii") for name in KONOASSET_PROCESS_NAMES)
_TASKLIST_ROW = re.compile(rb'"([^"]+)","([0-9]+)","[^"]*","[0-9]+","[^"]+"')


class KonoAssetRunningError(RuntimeError):
    """KonoAsset本体が起動中のためメタデータ書き込みをブロックした例外."""


def is_konoasset_running() -> Optional[bool]:
    """Windows / WSL 環境で KonoAsset / KonoAsset+Plus が起動中かチェックする."""
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
    try:
        proc = subprocess.run(
            ["tasklist.exe", "/FO", "CSV", "/NH"],
            capture_output=True, timeout=3, check=False, creationflags=flags,
        )
    except (OSError, subprocess.SubprocessError):
        return None

    # Windows と WSL の文字コードの違いを避けるため、ASCII の候補名をバイト列で照合する。
    out = proc.stdout
    if proc.returncode or proc.stderr or not out or not out.endswith(b"\n") or b"\0" in out:
        return None
    found = False
    has_system = False
    for line in out.splitlines():
        match = _TASKLIST_ROW.fullmatch(line)
        if not match:
            return None
        found |= match[1].lower() in _PROCESS_NAMES_ASCII
        has_system |= match[2] == b"4"
    # 常駐する System (PID 4) が欠けた一覧では停止を確定しない。
    # PID 4 が含まれていても、他の行の欠落までは検出できない。
    if found:
        return True
    return False if has_system else None


class MetadataSnapshot(dict):
    """読み込んだ内容を保存直前に照合する。"""
    def __init__(self, source):
        self.source = source
        raw = json.loads(source.decode("utf-8")) if source is not None else {"version": 3, "data": []}
        if not isinstance(raw, dict):
            raise ValueError("メタデータ形式が不正です")
        super().__init__(raw)


class KonoAssetStore:
    """KonoAssetの純正JSON形式(v3)を壊さずに読み書きするスレッドセーフなストア."""

    def __init__(self, data_dir: Path, backup_manager: BackupManager) -> None:
        self.data_dir = data_dir
        self.backup_manager = backup_manager
        self.lock = self._library_lock = library_lock(data_dir)
        self.undo = None
        self.verify_target = None
        self.shared = False

    def check_write(self, allow_if_running=False):
        if self.verify_target:
            self.verify_target(self.data_dir)
        running = is_konoasset_running()
        if running is None or (running and (self.shared or not allow_if_running)):
            raise KonoAssetRunningError("本体の停止を確認できないため書き込みを保留しました")

    def prepare_directory(self, asset_id):
        folder = self.data_dir / "data" / asset_id
        folder.mkdir(parents=True, exist_ok=False)
        self.undo.callback(folder.rmdir)

    @staticmethod
    def rollback_metadata(path, backup, written):
        with tempfile.TemporaryDirectory(dir=path.parent) as folder:
            tmp = Path(folder) / path.name
            if backup.is_file():
                tmp.write_bytes(backup.read_bytes())
            if not path.is_file() or path.read_bytes() != written:
                raise ValueError(f"外部変更のため巻き戻しを保留しました {path.name} "
                                 f"安全用バックアップ {backup.parent.name}")
            if tmp.exists():
                os.replace(tmp, path)
            else:
                path.unlink()

    @property
    def metadata_dir(self) -> Path:
        return self.data_dir / "metadata"

    def _file_for_type(self, asset_type: str) -> Path:
        if asset_type not in ASSET_TYPE_FILES:
            raise ValueError(f"Unknown asset_type: {asset_type}")
        return self.metadata_dir / ASSET_TYPE_FILES[asset_type]

    def load_raw(self, asset_type: str) -> Dict[str, Any]:
        with self.lock:
            path = self._file_for_type(asset_type)
            return MetadataSnapshot(path.read_bytes() if path.exists() else None)

    def list_all_assets(self) -> List[Dict[str, Any]]:
        """全4種のアセットを assetType 付きで一覧返却する（元JSONは改変しない）."""
        with self.lock:
            items: List[Dict[str, Any]] = []
            for asset_type in ASSET_TYPE_FILES:
                raw = self.load_raw(asset_type)
                for asset in raw.get("data", []):
                    entry = dict(asset)
                    entry["assetType"] = asset_type
                    items.append(entry)
            return items

    def find_asset(self, asset_id: str) -> Optional[Tuple[str, Dict[str, Any]]]:
        with self.lock:
            for asset_type in ASSET_TYPE_FILES:
                raw = self.load_raw(asset_type)
                for asset in raw.get("data", []):
                    if asset.get("id") == asset_id:
                        return asset_type, asset
            return None

    def save_raw_atomic(
        self,
        asset_type: str,
        payload: Dict[str, Any],
        reason: str = "plugin_update",
        allow_if_running: bool = False,
        create_backup: bool = True,
    ) -> Optional[Dict[str, Any]]:
        """未起動確認 → 自動バックアップ → atomic write で安全に保存する."""
        with self.lock:
            self.check_write(allow_if_running)
            path = self._file_for_type(asset_type)
            current = self.load_raw(asset_type)
            validate(current, path.name)
            expected = getattr(payload, "source", current.source)
            if current.source != expected:
                raise ValueError("外部で変更されました。再読み込みしてください")
            validate(payload, path.name)
            backup_info = self.backup_manager.create_backup(reason=reason) if create_backup else None

            path = self._file_for_type(asset_type)
            path.parent.mkdir(parents=True, exist_ok=True)
            encoded = json.dumps(payload, ensure_ascii=False, indent=2) + "\n"
            fd, filename = tempfile.mkstemp(dir=path.parent, suffix=".tmp")
            tmp = Path(filename)
            try:
                with os.fdopen(fd, "w", encoding="utf-8") as f:
                    f.write(encoded)
                    f.flush()
                    os.fsync(f.fileno())
                self.check_write(allow_if_running)
                if (path.read_bytes() if path.exists() else None) != expected:
                    raise ValueError("保存中に外部で変更されました")
                written = tmp.read_bytes()
                os.replace(tmp, path)
            finally:
                tmp.unlink(missing_ok=True)
            if self.undo is not None and backup_info:
                backup = self.backup_manager.backups_dir / backup_info["id"] / path.name
                self.undo.callback(self.rollback_metadata, path, backup, written)
            return backup_info
