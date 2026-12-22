"""未分類アセットの抽出と一括整理（カテゴリ・対応アバター・タグ）."""

from __future__ import annotations
from .protection import synchronized

from typing import Any, Dict, List, Optional, Sequence

from .konoasset_store import ASSET_TYPE_FILES, KonoAssetStore


def classify_missing_fields(asset: Dict[str, Any], asset_type: str) -> List[str]:
    """未分類とみなす不足項目を返す."""
    missing: List[str] = []
    desc = asset.get("description", {})

    if not desc.get("tags"):
        missing.append("tags")

    if asset_type in ("AvatarWearable", "WorldObject", "OtherAsset"):
        if not str(asset.get("category", "")).strip():
            missing.append("category")

    if asset_type == "AvatarWearable":
        if not asset.get("supportedAvatars"):
            missing.append("supportedAvatars")

    return missing


def find_unclassified_assets(store: KonoAssetStore) -> List[Dict[str, Any]]:
    """カテゴリ・タグ・対応アバターのいずれかが未設定のアセットを抽出する."""
    results: List[Dict[str, Any]] = []
    for asset in store.list_all_assets():
        asset_type = asset["assetType"]
        missing = classify_missing_fields(asset, asset_type)
        if missing:
            entry = dict(asset)
            entry["missingFields"] = missing
            results.append(entry)
    return results


@synchronized
def bulk_update_assets(
    store: KonoAssetStore,
    asset_ids: Sequence[str],
    category: Optional[str] = None,
    add_tags: Optional[Sequence[str]] = None,
    remove_tags: Optional[Sequence[str]] = None,
    add_supported_avatars: Optional[Sequence[str]] = None,
    remove_supported_avatars: Optional[Sequence[str]] = None,
    clear_category: bool = False,
    dry_run: bool = False,
    allow_if_running: bool = False,
) -> Dict[str, Any]:
    """複数アセットにカテゴリ変更・タグ追加/削除・対応アバター追加/削除を一括適用する（純正スキーマ厳守）."""
    target_ids = set(asset_ids)
    clean_category = category.strip() if isinstance(category, str) and category.strip() else None
    clean_tags = [t.strip() for t in (add_tags or []) if isinstance(t, str) and t.strip()]
    clean_remove_tags = {t.strip() for t in (remove_tags or []) if isinstance(t, str) and t.strip()}
    clean_avatars = [
        a.strip() for a in (add_supported_avatars or []) if isinstance(a, str) and a.strip()
    ]
    clean_remove_avatars = {
        a.strip() for a in (remove_supported_avatars or []) if isinstance(a, str) and a.strip()
    }

    modified_by_type: Dict[str, Dict[str, Any]] = {}
    changes: List[Dict[str, Any]] = []

    for asset_type in ASSET_TYPE_FILES:
        raw = store.load_raw(asset_type)
        type_changed = False

        for asset in raw.get("data", []):
            aid = asset.get("id")
            if aid not in target_ids:
                continue

            item_diff: Dict[str, Any] = {
                "id": aid,
                "assetType": asset_type,
                "name": asset.get("description", {}).get("name", ""),
                "updates": {},
            }

            if asset_type in ("AvatarWearable", "WorldObject", "OtherAsset"):
                if clear_category and asset.get("category"):
                    item_diff["updates"]["category"] = {
                        "before": asset.get("category", ""),
                        "after": "",
                    }
                    asset["category"] = ""
                    type_changed = True
                elif clean_category and asset.get("category") != clean_category:
                    item_diff["updates"]["category"] = {
                        "before": asset.get("category", ""),
                        "after": clean_category,
                    }
                    asset["category"] = clean_category
                    type_changed = True

            if clean_tags or clean_remove_tags:
                desc = asset.setdefault("description", {})
                existing_tags: List[str] = list(desc.get("tags", []))
                removed = [t for t in existing_tags if t in clean_remove_tags]
                if removed:
                    existing_tags = [t for t in existing_tags if t not in clean_remove_tags]
                    desc["tags"] = existing_tags
                    item_diff["updates"]["removedTags"] = removed
                    type_changed = True
                new_tags = [t for t in clean_tags if t not in existing_tags]
                if new_tags:
                    existing_tags.extend(new_tags)
                    desc["tags"] = existing_tags
                    item_diff["updates"]["addedTags"] = new_tags
                    type_changed = True

            if (clean_avatars or clean_remove_avatars) and asset_type == "AvatarWearable":
                existing_avatars: List[str] = list(asset.get("supportedAvatars", []))
                removed_av = [a for a in existing_avatars if a in clean_remove_avatars]
                if removed_av:
                    existing_avatars = [a for a in existing_avatars if a not in clean_remove_avatars]
                    asset["supportedAvatars"] = existing_avatars
                    item_diff["updates"]["removedSupportedAvatars"] = removed_av
                    type_changed = True
                new_avatars = [a for a in clean_avatars if a not in existing_avatars]
                if new_avatars:
                    merged = sorted(set(existing_avatars).union(new_avatars))
                    asset["supportedAvatars"] = merged
                    item_diff["updates"]["addedSupportedAvatars"] = new_avatars
                    type_changed = True

            if item_diff["updates"]:
                changes.append(item_diff)

        if type_changed:
            modified_by_type[asset_type] = raw

    backup_info = None
    if not dry_run and modified_by_type:
        # 1バッチにつきバックアップは1回だけ作成してから各JSONをatomic保存
        first = True
        for asset_type, payload in modified_by_type.items():
            info = store.save_raw_atomic(
                asset_type=asset_type,
                payload=payload,
                reason="bulk_organize",
                allow_if_running=allow_if_running,
                create_backup=first,
            )
            if first:
                backup_info = info
                first = False

    return {
        "dryRun": dry_run,
        "updatedCount": len(changes),
        "changes": changes,
        "backup": backup_info,
    }
