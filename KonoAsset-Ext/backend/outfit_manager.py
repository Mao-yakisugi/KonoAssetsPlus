"""コーデ（改変プリセット）管理: クレジット一括出力 ＆ Unityプロジェクト一括送り."""

from __future__ import annotations

import re
from .protection import copy_unique, memo_unique
from pathlib import Path
from typing import Any, Dict, List

from .hash_index import SidecarDB
from .konoasset_store import KonoAssetStore
from .unity_handoff import _safe_folder_name as _unity_safe_folder_name, to_windows_path


def _safe_folder_name(name: str) -> str:
    return _unity_safe_folder_name(name, fallback="Outfit")


def build_outfit_credits(
    outfit: Dict[str, Any],
    all_assets: List[Dict[str, Any]],
) -> Dict[str, Any]:
    """コーデに含まれる全アセットのクレジット＆URL一覧（Markdown）とライセンス注意点を生成する."""
    by_id = {a["id"]: a for a in all_assets}
    avatar = by_id.get(outfit.get("avatar_id") or "")
    ordered_ids: List[str] = []
    if avatar:
        ordered_ids.append(avatar["id"])
    for aid in outfit.get("asset_ids") or []:
        if aid not in ordered_ids and aid in by_id:
            ordered_ids.append(aid)

    lines: List[str] = [f"# {outfit.get('name') or 'コーデ'} 使用アセット一覧", ""]
    if outfit.get("notes"):
        lines.append(f"メモ: {outfit['notes']}")
        lines.append("")

    warnings: List[str] = []
    items_summary: List[Dict[str, Any]] = []

    for aid in ordered_ids:
        a = by_id[aid]
        desc = a.get("description") or {}
        extra = a.get("extra") or {}
        lic = a.get("license") or {}
        name = str(desc.get("name") or aid)
        creator = str(desc.get("creator") or "")
        url = str(extra.get("booth_shop_url") or "")
        if not url and isinstance(desc.get("boothItemId"), int):
            url = f"https://booth.pm/ja/items/{desc['boothItemId']}"

        role = "素体アバター" if a.get("assetType") == "Avatar" else (a.get("category") or a.get("assetType"))
        if url:
            line = f"- [{name}]({url}) / {creator} （{role}）"
        else:
            line = f"- {name} / {creator} （{role}）"

        item_warns: List[str] = []
        if lic.get("require_credit") == "required":
            item_warns.append("クレジット必須")
        if lic.get("allow_commercial") == "ng":
            item_warns.append("商用NG")
        if lic.get("allow_modify") == "ng":
            item_warns.append("改変NG")
        if item_warns:
            line += f"  ※{', '.join(item_warns)}"
            warnings.append(f"{name}: {', '.join(item_warns)}")

        lines.append(line)
        items_summary.append(
            {
                "id": aid,
                "name": name,
                "creator": creator,
                "role": role,
                "url": url,
                "warnings": item_warns,
            }
        )

    return {
        "outfitId": outfit["id"],
        "outfitName": outfit.get("name", ""),
        "itemCount": len(items_summary),
        "warnings": warnings,
        "markdown": "\n".join(lines) + "\n",
        "items": items_summary,
    }


def send_outfit_to_unity(
    *,
    outfit: Dict[str, Any],
    all_assets: List[Dict[str, Any]],
    store: KonoAssetStore,
    db: SidecarDB,
    project_name: str,
    project_path: str,
) -> Dict[str, Any]:
    """コーデ内の全アセットの .unitypackage（無ければ全ファイル）をUnityプロジェクトのInboxへ一括コピーする."""
    proj_root = Path(project_path)
    if not proj_root.exists():
        raise FileNotFoundError(f"Unity project path not found: {project_path}")

    credits = build_outfit_credits(outfit, all_assets)
    dest_root = proj_root / "KonoAsset_Inbox" / f"Outfit_{_safe_folder_name(outfit.get('name') or 'Outfit')}"
    dest_root.mkdir(parents=True, exist_ok=True)

    copied_files: List[Dict[str, str]] = []
    skipped_assets: List[str] = []

    for item in credits["items"]:
        aid = item["id"]
        asset_dir = store.data_dir / "data" / aid
        if not asset_dir.exists():
            skipped_assets.append(item["name"])
            continue

        all_files = [
            f
            for f in asset_dir.rglob("*")
            if f.is_file() and not f.name.endswith(":Zone.Identifier") and "_originals" not in f.parts
        ]
        unity_pkgs = [f for f in all_files if f.suffix.lower() == ".unitypackage"]
        targets = unity_pkgs if unity_pkgs else all_files

        if not targets:
            skipped_assets.append(item["name"])
            continue

        sub_dir = dest_root / _safe_folder_name(item["name"])
        sub_dir.mkdir(parents=True, exist_ok=True)
        for fp in targets:
            dest_file = sub_dir / fp.name
            dest_file = copy_unique(fp, dest_file)
            copied_files.append(
                {
                    "assetName": item["name"],
                    "fileName": dest_file.name,
                    "destPath": str(dest_file),
                }
            )
            db.log_unity_handoff(
                asset_id=aid,
                asset_name=item["name"],
                project_name=project_name or proj_root.name,
                project_path=str(proj_root),
                file_name=fp.name,
                mode="outfit_batch_copy",
                dest_path=str(dest_file),
            )

    memo_path = dest_root / "OUTFIT_CREDITS_AND_LICENSES.txt"
    memo_path = memo_unique(memo_path, credits["markdown"])

    return {
        "outfitName": outfit.get("name", ""),
        "destDir": str(dest_root),
        "destWindowsDir": to_windows_path(dest_root),
        "copiedFilesCount": len(copied_files),
        "skippedAssets": skipped_assets,
        "memoPath": str(memo_path),
        "copiedFiles": copied_files,
    }
