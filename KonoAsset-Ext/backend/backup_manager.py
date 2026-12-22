"""KonoAsset メタデータのスナップショットバックアップと復元."""

from __future__ import annotations

import json
import tempfile
from .protection import library_lock, synchronized, validate
import os
import shutil
from datetime import datetime, timezone, timedelta
from pathlib import Path
from typing import Any, Dict, List


METADATA_FILES = (
    "avatars.json",
    "avatarWearables.json",
    "worldObjects.json",
    "otherAssets.json",
)


class BackupManager:
    """プラグイン専用フォルダ内にKonoAsset metadataの世代バックアップを管理する."""

    def __init__(self, konoasset_data_dir: Path, backups_dir: Path, max_backups: int = 30) -> None:
        self.konoasset_data_dir = konoasset_data_dir
        self.backups_dir = backups_dir
        self.max_backups = max_backups
        self.last_stamp = None
        self.library_id = None
        self.identity_check = None
        self._library_lock = library_lock(konoasset_data_dir)
        self.backups_dir.mkdir(parents=True, exist_ok=True)

    @property
    def metadata_dir(self) -> Path:
        return self.konoasset_data_dir / "metadata"

    @synchronized
    def create_backup(self, reason: str = "manual", *, prune=True) -> Dict[str, Any]:
        if self.identity_check:
            self.identity_check()
        now = datetime.now(timezone.utc)

        if self.last_stamp and now <= self.last_stamp:
            now = self.last_stamp + timedelta(microseconds=1)
        safe_reason = "".join(c if c.isalnum() or c in ("-", "_") else "_" for c in reason)[:40]
        while True:
            stamp = now.strftime("%Y%m%dT%H%M%S_%fZ")
            backup_id = f"{stamp}_{safe_reason}"
            dest = self.backups_dir / backup_id
            try:
                dest.mkdir(parents=True, exist_ok=False)
                self.last_stamp = now
                break
            except FileExistsError:
                now += timedelta(microseconds=1)

        copied_files: List[str] = []
        for filename in METADATA_FILES:
            src = self.metadata_dir / filename
            if src.exists():
                shutil.copy2(src, dest / filename)
                copied_files.append(filename)

        manifest = {
            "id": backup_id,
            "createdAt": now.isoformat(),
            "reason": reason,
            "files": copied_files,
            "sourceMetadataDir": str(self.metadata_dir.resolve()),
        }
        if self.library_id:
            manifest["libraryId"] = self.library_id
        (dest / "manifest.json").write_text(
            json.dumps(manifest, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        if prune:
            self._prune_old_backups()
        return manifest

    def belongs(self, item):
        if "libraryId" in item:
            return bool(self.library_id) and item["libraryId"] == self.library_id
        return Path(item["sourceMetadataDir"]).resolve() == self.metadata_dir.resolve()

    def list_backups(self) -> List[Dict[str, Any]]:
        results: List[Dict[str, Any]] = []
        if not self.backups_dir.exists():
            return results
        for entry in sorted(self.backups_dir.iterdir(), reverse=True):
            manifest_path = entry / "manifest.json"
            if entry.is_dir() and manifest_path.exists():
                try:
                    item = json.loads(manifest_path.read_text(encoding="utf-8"))
                    if (isinstance(item, dict) and item.get("id") == entry.name
                            and entry.resolve() == self.backups_dir.resolve() / entry.name
                            and self.belongs(item)):
                        results.append(item)
                except (ValueError, OSError, KeyError, TypeError):
                    continue
        return results

    @synchronized
    def preview(self):
        existing = [n for n in METADATA_FILES if (self.metadata_dir / n).is_file()]
        return [dict(item, removedFiles=[n for n in existing if n not in item["files"]])
                for item in self.list_backups()]

    @synchronized
    def restore_backup(self, backup_id: str, *, mode="partial", expected_removed=None) -> Dict[str, Any]:
        if mode not in ("partial", "full"):
            raise ValueError("Invalid restore mode")
        if (
            not backup_id
            or "/" in backup_id
            or "\\" in backup_id
            or ".." in backup_id
            or "\x00" in backup_id
        ):
            raise ValueError(f"Invalid backup_id: {backup_id}")
        resolved_root = self.backups_dir.resolve()
        backup_dir = (self.backups_dir / backup_id).resolve()
        if backup_dir.parent != resolved_root:
            raise ValueError(f"Invalid backup_id: {backup_id}")
        manifest_path = backup_dir / "manifest.json"
        if not backup_dir.is_dir() or not manifest_path.exists():
            raise FileNotFoundError(f"Backup not found: {backup_id}")

        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        files = [name for name in METADATA_FILES if (backup_dir / name).is_file()]
        if (not files or manifest.get("id") != backup_id
                or sorted(manifest.get("files", [])) != sorted(files)):
            raise ValueError("Empty or incomplete backup")
        if not self.belongs(manifest):
            raise ValueError("Backup belongs to another data directory")
        snapshots = {}
        for name in files:
            snapshots[name] = (backup_dir / name).read_bytes()
            validate(json.loads(snapshots[name].decode("utf-8")), name)

        if mode == "full" and expected_removed is not None:
            preview = [n for n in METADATA_FILES if n not in files and (self.metadata_dir / n).is_file()]
            if preview != expected_removed:
                raise ValueError("除去対象が変わりました。バックアップ一覧を再読み込みしてください")
        self.metadata_dir.mkdir(parents=True, exist_ok=True)
        restored: List[str] = []
        with tempfile.TemporaryDirectory(dir=self.metadata_dir) as tmp:
            stage = Path(tmp)
            for name in files:
                (stage / name).write_bytes(snapshots[name])
            safety_backup = self.create_backup(reason=f"pre_restore_{backup_id[:15]}", prune=False)
            safety = self.backups_dir / safety_backup["id"]
            removed = [n for n in safety_backup["files"] if mode == "full" and n not in files]
            if mode == "full" and expected_removed is not None and expected_removed != removed:
                raise ValueError("除去対象が変わりました。バックアップ一覧を再読み込みしてください")
            try:
                for name in files + removed:
                    target = self.metadata_dir / name
                    expected = (safety / name).read_bytes() if name in safety_backup["files"] else None
                    if (target.read_bytes() if target.exists() else None) != expected:
                        raise ValueError(f"復元中に外部で変更されました {name}")
                    if name in removed:
                        target.unlink()
                    else:
                        os.replace(stage / name, target)
                    restored.append(name)
            except BaseException as cause:
                conflicts = []
                for name in reversed(restored):
                    target = self.metadata_dir / name
                    try:
                        if name in safety_backup["files"]:
                            shutil.copy2(safety / name, stage / name)
                        if (target.read_bytes() if target.exists() else None) != snapshots.get(name):
                            conflicts.append(name)
                            continue
                        if name in safety_backup["files"]:
                            os.replace(stage / name, target)
                        else:
                            target.unlink(missing_ok=True)
                    except OSError:
                        conflicts.append(name)
                if conflicts:
                    raise ValueError(f"復元の巻き戻しを保留しました {', '.join(conflicts)} "
                                     f"安全用バックアップ {safety.name}") from cause
                raise

        return {
            "restoredBackupId": backup_id,
            "mode": mode,
            "removedFiles": removed,
            "restoredFiles": files,
            "safetyBackup": safety_backup,
        }

    def _prune_old_backups(self) -> None:
        if self.max_backups <= 0:
            return
        self.prune(self.max_backups)

    @synchronized
    def prune(self, keep):
        if self.identity_check:
            self.identity_check()
        entries = self.list_backups()
        deleted = []
        for item in entries[max(1, keep):]:
            directory = self.backups_dir / item["id"]
            shutil.rmtree(directory)
            deleted.append(directory.name)
        return {"ok": True, "deleted": deleted, "kept": len(entries) - len(deleted)}
