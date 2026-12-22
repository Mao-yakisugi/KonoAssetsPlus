"""ストレージ容量の見える化 ＆ ポリゴン数/スペック一覧集計."""

from __future__ import annotations

from typing import Any, Dict, List

from .hash_index import SidecarDB
from .konoasset_store import KonoAssetStore


PSD_EXTS = {".psd", ".clip", ".psb"}


def analyze_storage(
    store: KonoAssetStore,
    db: SidecarDB,
    top_n: int = 30,
) -> Dict[str, Any]:
    """全アセットのディスク使用量（展開済み / _originals zip / PSDソース）とスペック情報を集計する."""
    extras = db.list_asset_extras()
    total_bytes = 0
    extracted_bytes = 0
    originals_bytes = 0
    psd_bytes = 0
    rows: List[Dict[str, Any]] = []

    for asset in store.list_all_assets():
        aid = str(asset.get("id") or "")
        desc = asset.get("description") or {}
        extra = extras.get(aid) or {}
        asset_dir = store.data_dir / "data" / aid

        a_total = 0
        a_extracted = 0
        a_originals = 0
        a_psd = 0
        file_count = 0

        if asset_dir.exists() and asset_dir.is_dir():
            for fp in asset_dir.rglob("*"):
                if not fp.is_file() or fp.name.endswith(":Zone.Identifier"):
                    continue
                try:
                    sz = fp.stat().st_size
                except OSError:
                    continue
                file_count += 1
                a_total += sz
                if "_originals" in fp.parts:
                    a_originals += sz
                else:
                    a_extracted += sz
                if fp.suffix.lower() in PSD_EXTS:
                    a_psd += sz

        total_bytes += a_total
        extracted_bytes += a_extracted
        originals_bytes += a_originals
        psd_bytes += a_psd

        rows.append(
            {
                "assetId": aid,
                "assetType": asset.get("assetType", ""),
                "name": str(desc.get("name") or "(無題)"),
                "creator": str(desc.get("creator") or ""),
                "category": str(asset.get("category") or ""),
                "totalBytes": a_total,
                "extractedBytes": a_extracted,
                "originalsBytes": a_originals,
                "psdBytes": a_psd,
                "fileCount": file_count,
                "polygonCount": str(extra.get("polygon_count") or ""),
                "materialCount": str(extra.get("material_count") or ""),
                "specNotes": str(extra.get("spec_notes") or ""),
            }
        )

    rows.sort(key=lambda r: r["totalBytes"], reverse=True)

    # ハッシュ重複による削減可能容量（同一ハッシュの2件目以降の合計）
    dup_groups = db.find_internal_duplicates()
    dup_savings = 0
    for g in dup_groups:
        matches = g.get("matches") or []
        if len(matches) > 1:
            dup_savings += sum(int(m.get("file_size") or 0) for m in matches[1:])

    return {
        "assetCount": len(rows),
        "totalBytes": total_bytes,
        "extractedBytes": extracted_bytes,
        "originalsBytes": originals_bytes,
        "psdBytes": psd_bytes,
        "duplicateGroupCount": len(dup_groups),
        "duplicateSavingsBytes": dup_savings,
        "topAssets": rows[:top_n],
    }
