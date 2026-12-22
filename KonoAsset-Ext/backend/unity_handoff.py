"""Unityプロジェクトへのアセット受け渡し（コピー導線 / Windows関連付け起動 / 履歴記録）."""

from __future__ import annotations

import os
import re
from .protection import copy_unique, memo_unique
import subprocess
from pathlib import Path
from typing import Any, Dict, List, Optional

from .hash_index import SidecarDB
from .konoasset_store import KonoAssetStore


UNITY_RELEVANT_EXTS = (".unitypackage", ".fbx", ".prefab", ".vrm", ".zip")
OPEN_IN_UNITY_ALLOWED_EXTS = (".unitypackage", ".prefab", ".unity")
_WINDOWS_RESERVED_NAMES = frozenset(
    {"CON", "PRN", "AUX", "NUL"}
    | {f"COM{i}" for i in range(1, 10)}
    | {f"LPT{i}" for i in range(1, 10)}
)
_CMD_UNSAFE_CHARS_RE = re.compile(r'[&|^<>%!"\r\n]')


def _normalize_path(raw_path: str) -> Path:
    """WindowsパスをWSL環境では /mnt/<drive>/... に正規化する."""
    s = (raw_path or "").strip()
    if os.name == "nt":
        return Path(s)
    m = re.match(r"^([A-Za-z]):[\\/](.*)$", s)
    if m:
        drive = m.group(1).lower()
        rest = m.group(2).replace("\\", "/")
        return Path(f"/mnt/{drive}/{rest}")
    return Path(s)


def to_windows_path(path: Path) -> str:
    """WSLパス (/mnt/c/...) またはLinuxパスをWindowsパスに変換する."""
    raw = str(path)
    # すでにWindows形式ならそのまま
    if re.match(r"^[a-zA-Z]:\\", raw) or raw.startswith("\\\\"):
        return raw

    # /mnt/<drive>/... は直接 <DRIVE>:\... に変換（未マウント・未作成パスでも確実）
    m = re.match(r"^[/\\]mnt[/\\]([a-zA-Z])[/\\](.*)$", raw)
    if m:
        drive = m.group(1).upper()
        rest = m.group(2).replace("/", "\\")
        return f"{drive}:\\{rest}"

    # それ以外のWSL内パス（/tmp/... 等）は wslpath -w で \\wsl.localhost\... に変換
    try:
        proc = subprocess.run(
            ["wslpath", "-w", raw],
            capture_output=True,
            text=True,
            timeout=3,
            check=False,
        )
        if proc.returncode == 0 and proc.stdout.strip():
            return proc.stdout.strip()
    except (FileNotFoundError, subprocess.TimeoutExpired, OSError):
        pass

    return raw


def inspect_unity_projects(projects: List[Dict[str, str]]) -> List[Dict[str, Any]]:
    """登録済みUnityプロジェクト一覧の存在・有効性（Assets/ProjectSettings有無）を判定する."""
    results: List[Dict[str, Any]] = []
    for proj in projects:
        name = str(proj.get("name") or "").strip()
        raw_path = str(proj.get("path") or "").strip()
        p = _normalize_path(raw_path)
        exists = p.exists() and p.is_dir()
        is_unity = exists and (p / "Assets").is_dir() and (p / "ProjectSettings").is_dir()
        results.append(
            {
                "name": name or p.name or "(名称未設定)",
                "path": raw_path,
                "exists": exists,
                "isValidUnityProject": is_unity,
            }
        )
    return results


def list_asset_unity_files(
    store: KonoAssetStore,
    db: SidecarDB,
    asset_id: str,
) -> Dict[str, Any]:
    """指定アセット配下の受け渡し可能ファイル一覧とライセンス情報を返す."""
    found = store.find_asset(asset_id)
    if not found:
        raise FileNotFoundError(f"Asset not found: {asset_id}")
    asset_type, asset = found
    asset_dir = store.data_dir / "data" / asset_id

    files: List[Dict[str, Any]] = []
    if asset_dir.exists() and asset_dir.is_dir():
        for fp in sorted(asset_dir.rglob("*")):
            if not fp.is_file() or fp.name.endswith(":Zone.Identifier"):
                continue
            ext = fp.suffix.lower()
            files.append(
                {
                    "relPath": str(fp.relative_to(asset_dir)),
                    "fileName": fp.name,
                    "ext": ext,
                    "isUnityPackage": ext == ".unitypackage",
                    "isRecommended": ext in UNITY_RELEVANT_EXTS,
                    "sizeBytes": fp.stat().st_size,
                }
            )

    # .unitypackage を先頭に並べる
    files.sort(key=lambda f: (not f["isUnityPackage"], not f["isRecommended"], f["relPath"]))

    return {
        "assetId": asset_id,
        "assetType": asset_type,
        "name": asset.get("description", {}).get("name", ""),
        "creator": asset.get("description", {}).get("creator", ""),
        "license": db.get_license(asset_id),
        "files": files,
    }


def _safe_folder_name(name: str, fallback: str = "Asset") -> str:
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name).strip(" .")
    base = cleaned[:60] or fallback
    stem = base.split(".")[0].upper()
    if stem in _WINDOWS_RESERVED_NAMES:
        base = f"_{base}"
    return base


def _format_license_memo(asset_name: str, creator: str, lic: Dict[str, Any]) -> str:
    lines = [
        f"Asset   : {asset_name}",
        f"Creator : {creator}",
        f"Modify       : {lic.get('allow_modify', 'unknown')}",
        f"Redistribute : {lic.get('allow_redistribute', 'unknown')}",
        f"Commercial   : {lic.get('allow_commercial', 'unknown')}",
        f"Credit       : {lic.get('require_credit', 'unknown')}",
    ]
    if lic.get("license_url"):
        lines.append(f"License URL  : {lic['license_url']}")
    if lic.get("notes"):
        lines.append(f"Notes        : {lic['notes']}")
    return "\n".join(lines) + "\n"


def send_asset_file_to_unity(
    store: KonoAssetStore,
    db: SidecarDB,
    *,
    asset_id: str,
    rel_path: str,
    mode: str = "copy_to_inbox",
    project_name: str = "",
    project_path: str = "",
    write_license_memo: bool = True,
) -> Dict[str, Any]:
    """アセット内のファイルをUnityプロジェクトへ受け渡す."""
    if mode not in ("copy_to_inbox", "open_in_unity"):
        raise ValueError(f"Unknown mode: {mode}")

    found = store.find_asset(asset_id)
    if not found:
        raise FileNotFoundError(f"Asset not found: {asset_id}")
    _, asset = found
    asset_name = asset.get("description", {}).get("name", asset_id)
    creator = asset.get("description", {}).get("creator", "")

    asset_root = (store.data_dir / "data" / asset_id).resolve()
    src_file = (asset_root / rel_path).resolve()
    # パストラバーサル防止
    if asset_root not in src_file.parents or not src_file.is_file():
        raise FileNotFoundError(f"Asset file not found: {rel_path}")

    lic = db.get_license(asset_id)

    if mode == "copy_to_inbox":
        if not project_path.strip():
            raise ValueError("projectPath is required for copy_to_inbox mode")
        proj_dir = _normalize_path(project_path)
        if not proj_dir.exists() or not proj_dir.is_dir():
            raise FileNotFoundError(f"Unity project directory not found: {project_path}")

        folder = _safe_folder_name(asset_name, asset_id[:8])
        dest_dir = proj_dir / "KonoAsset_Inbox" / folder
        dest_dir.mkdir(parents=True, exist_ok=True)
        dest_file = dest_dir / src_file.name
        dest_file = copy_unique(src_file, dest_file)

        memo_path: Optional[str] = None
        if write_license_memo and lic:
            memo_file = dest_dir / "LICENSE_MEMO.txt"
            memo_file = memo_unique(memo_file, _format_license_memo(asset_name, creator, lic))
            memo_path = str(memo_file)

        log_entry = db.log_unity_handoff(
            asset_id=asset_id,
            asset_name=asset_name,
            project_name=project_name or proj_dir.name,
            project_path=str(proj_dir),
            file_name=src_file.name,
            mode=mode,
            dest_path=str(dest_file),
        )
        return {
            "ok": True,
            "mode": mode,
            "destPath": str(dest_file),
            "destWindowsPath": to_windows_path(dest_file),
            "licenseMemoPath": memo_path,
            "log": log_entry,
        }

    # mode == "open_in_unity": 許可拡張子のみ安全に起動
    if src_file.suffix.lower() not in OPEN_IN_UNITY_ALLOWED_EXTS:
        raise ValueError(
            f"Unsupported file extension for open_in_unity: {src_file.suffix or '(none)'} "
            f"(allowed: {', '.join(OPEN_IN_UNITY_ALLOWED_EXTS)})"
        )
    win_path = to_windows_path(src_file)
    if os.name == "nt":
        os.startfile(win_path)  # type: ignore[attr-defined]
    else:
        if _CMD_UNSAFE_CHARS_RE.search(win_path):
            raise ValueError("Path contains characters unsafe for WSL cmd.exe launch")
        try:
            subprocess.Popen(
                ["cmd.exe", "/c", "start", "", win_path],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
        except FileNotFoundError as exc:
            raise RuntimeError(
                f"cmd.exe が見つかりませんでした（WSL/Windows環境以外では関連付け起動できません）: {exc}"
            ) from exc

    log_entry = db.log_unity_handoff(
        asset_id=asset_id,
        asset_name=asset_name,
        project_name=project_name or "(起動中のUnity Editor)",
        project_path=project_path or "",
        file_name=src_file.name,
        mode=mode,
        dest_path=win_path,
    )
    return {
        "ok": True,
        "mode": mode,
        "launchedWindowsPath": win_path,
        "log": log_entry,
    }
