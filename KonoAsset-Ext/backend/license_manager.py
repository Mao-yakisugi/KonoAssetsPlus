"""ライセンス条件サイドカー管理（任意でKonoAsset純正タグへの同期にも対応）."""

from __future__ import annotations
from .protection import synchronized

from typing import Any, Dict, List, Sequence

from .hash_index import SidecarDB
from .konoasset_store import ASSET_TYPE_FILES, KonoAssetStore


VALID_TRI = ("unknown", "ok", "ng", "conditional")
VALID_CREDIT = ("unknown", "required", "optional", "not_required")

LICENSE_TAG_PREFIX = "lic:"

TAG_LABELS = {
    "allow_modify": {"ok": "改変OK", "ng": "改変NG", "conditional": "改変条件付"},
    "allow_redistribute": {"ok": "再配布OK", "ng": "再配布NG", "conditional": "再配布条件付"},
    "allow_commercial": {"ok": "商用OK", "ng": "商用NG", "conditional": "商用条件付"},
    "require_credit": {
        "required": "クレジット必須",
        "optional": "クレジット任意",
        "not_required": "クレジット不要",
    },
}


def validate_license_payload(raw: Dict[str, Any]) -> Dict[str, Any]:
    allow_modify = str(raw.get("allow_modify", "unknown"))
    allow_redistribute = str(raw.get("allow_redistribute", "unknown"))
    allow_commercial = str(raw.get("allow_commercial", "unknown"))
    require_credit = str(raw.get("require_credit", "unknown"))

    if allow_modify not in VALID_TRI:
        raise ValueError(f"Invalid allow_modify: {allow_modify}")
    if allow_redistribute not in VALID_TRI:
        raise ValueError(f"Invalid allow_redistribute: {allow_redistribute}")
    if allow_commercial not in VALID_TRI:
        raise ValueError(f"Invalid allow_commercial: {allow_commercial}")
    if require_credit not in VALID_CREDIT:
        raise ValueError(f"Invalid require_credit: {require_credit}")

    return {
        "allow_modify": allow_modify,
        "allow_redistribute": allow_redistribute,
        "allow_commercial": allow_commercial,
        "require_credit": require_credit,
        "license_url": str(raw.get("license_url", "")).strip(),
        "notes": str(raw.get("notes", "")).strip(),
    }


def build_license_tags(lic: Dict[str, Any]) -> List[str]:
    tags: List[str] = []
    for field, mapping in TAG_LABELS.items():
        val = lic.get(field)
        if val in mapping:
            tags.append(f"{LICENSE_TAG_PREFIX}{mapping[val]}")
    return tags


@synchronized
def save_licenses_bulk(
    db: SidecarDB,
    store: KonoAssetStore,
    asset_ids: Sequence[str],
    license_payload: Dict[str, Any],
    sync_to_konoasset_tags: bool = False,
    allow_if_running: bool = False,
) -> Dict[str, Any]:
    """複数アセットへライセンス条件を一括保存する（任意でKonoAssetタグ同期）."""
    clean = validate_license_payload(license_payload)
    saved: List[Dict[str, Any]] = []
    for aid in asset_ids:
        saved.append(db.upsert_license(aid, clean))

    backup_info = None
    synced_count = 0
    if sync_to_konoasset_tags and asset_ids:
        target_ids = set(asset_ids)
        lic_tags = build_license_tags(clean)
        modified_by_type: Dict[str, Dict[str, Any]] = {}

        for asset_type in ASSET_TYPE_FILES:
            raw = store.load_raw(asset_type)
            changed = False
            for asset in raw.get("data", []):
                if asset.get("id") not in target_ids:
                    continue
                desc = asset.setdefault("description", {})
                existing = [
                    t for t in desc.get("tags", []) if not str(t).startswith(LICENSE_TAG_PREFIX)
                ]
                merged = existing + [t for t in lic_tags if t not in existing]
                if merged != desc.get("tags", []):
                    desc["tags"] = merged
                    changed = True
                    synced_count += 1
            if changed:
                modified_by_type[asset_type] = raw

        if modified_by_type:
            first = True
            for asset_type, payload in modified_by_type.items():
                info = store.save_raw_atomic(
                    asset_type=asset_type,
                    payload=payload,
                    reason="license_tag_sync",
                    allow_if_running=allow_if_running,
                    create_backup=first,
                )
                if first:
                    backup_info = info
                    first = False

    return {
        "savedCount": len(saved),
        "syncedTagCount": synced_count,
        "backup": backup_info,
        "items": saved,
    }
