"""お引っ越し丸ごとバックアップ（設定・ボックス・コーデ・ライセンス・プラグイン設定一式）のエクスポート＆復元.

安全原則:
- api_token / mcp_token / mcp_local_full_token などの認証トークンは一切エクスポートしない。
- ローカル固有パス（konoasset_data_dir / watch_dirs / unity_projects）は含めない。
- インポート時もセキュリティ重要フラグ（mcp_enabled / rest_api_enabled / allow_native_plugins /
  mcp_r18_allow_persistent / native plugin trust）はバンドルから自動有効化しない。
"""

from __future__ import annotations

import json
import sqlite3
from dataclasses import replace
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple

from . import plugin_loader as _plugin_loader
from . import sensitive_filter as _sensitive_filter

MIGRATION_FORMAT = "konoasset-plus-migration-v1"
MIGRATION_VERSION = 1

SAFE_CONFIG_KEYS = (
    "ui_theme",
    "ui_lang",
    "ui_lang_auto",
    "watch_extensions",
    "booth_auto_mode",
    "booth_auto_register_purchased",
    "booth_capture_unpurchased",
    "r18_import_enabled",
    "sensitive_keywords",
    "unity_toggle_hotkey_enabled",
    "unity_toggle_hotkey",
    "app_shortcuts_enabled",
    "allowed_origins",
)


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _build_asset_lookup(all_assets: List[Dict[str, Any]]) -> Tuple[Dict[str, Dict[str, Any]], Dict[int, str], Dict[Tuple[str, str], str]]:
    by_id: Dict[str, Dict[str, Any]] = {}
    by_booth: Dict[int, str] = {}
    by_name_creator: Dict[Tuple[str, str], str] = {}
    for a in all_assets:
        aid = str(a.get("id") or "").strip()
        if not aid:
            continue
        by_id[aid] = a
        desc = a.get("description") or {}
        bid = desc.get("boothItemId")
        if bid is not None and str(bid).strip().isdigit():
            by_booth.setdefault(int(str(bid).strip()), aid)
        nm = str(desc.get("name") or "").strip().lower()
        cr = str(desc.get("creator") or "").strip().lower()
        if nm:
            by_name_creator.setdefault((nm, cr), aid)
    return by_id, by_booth, by_name_creator


def _make_asset_ref(aid: str, by_id: Dict[str, Dict[str, Any]]) -> Dict[str, Any]:
    a = by_id.get(aid) or {}
    desc = a.get("description") or {}
    bid = desc.get("boothItemId")
    return {
        "assetId": aid,
        "boothItemId": int(bid) if bid is not None and str(bid).strip().isdigit() else None,
        "name": str(desc.get("name") or ""),
        "creator": str(desc.get("creator") or ""),
    }


def _resolve_asset_ref(
    ref: Dict[str, Any],
    by_id: Dict[str, Dict[str, Any]],
    by_booth: Dict[int, str],
    by_name_creator: Dict[Tuple[str, str], str],
) -> Optional[str]:
    raw_id = str(ref.get("assetId") or "").strip()
    if raw_id and raw_id in by_id:
        return raw_id
    bid = ref.get("boothItemId")
    if bid is not None and str(bid).strip().isdigit():
        found = by_booth.get(int(str(bid).strip()))
        if found:
            return found
    nm = str(ref.get("name") or "").strip().lower()
    cr = str(ref.get("creator") or "").strip().lower()
    if nm:
        return by_name_creator.get((nm, cr))
    return None


def export_migration_bundle(
    ctx: Any,
    *,
    app_version: str = "0.1.0-beta.2",
    client_prefs: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Export non-secret KonoAsset+Plus settings, boxes, outfits, extras, licenses, and plugin KV."""
    all_assets = ctx.list_enriched_assets()
    by_id, _, _ = _build_asset_lookup(all_assets)

    safe_cfg: Dict[str, Any] = {}
    for k in SAFE_CONFIG_KEYS:
        if hasattr(ctx.config, k):
            val = getattr(ctx.config, k)
            safe_cfg[k] = list(val) if isinstance(val, list) else val

    boxes = ctx.db.list_boxes()
    added_map = ctx.db.get_box_asset_added_map()
    asset_boxes_export: List[Dict[str, Any]] = []
    for box in boxes:
        bid = box["id"]
        box_added = added_map.get(bid, {})
        for aid in ctx.db.get_box_asset_ids(bid):
            ref = _make_asset_ref(aid, by_id)
            ref["boxId"] = bid
            ref["boxName"] = box["name"]
            ref["addedAt"] = box_added.get(aid, "")
            asset_boxes_export.append(ref)

    shared_items_by_box = ctx.db.list_all_shared_box_items()
    shared_items_export: List[Dict[str, Any]] = []
    for bid, items in shared_items_by_box.items():
        for it in items:
            shared_items_export.append(
                {
                    "boxId": bid,
                    "name": it["name"],
                    "creator": it["creator"],
                    "assetType": it["assetType"],
                    "category": it["category"],
                    "boothItemId": it["boothItemId"],
                    "boothUrl": it["boothUrl"],
                    "tags": list(it.get("tags") or []),
                    "supportedAvatars": list(it.get("supportedAvatars") or []),
                    "memo": _sensitive_filter.scrub_text_of_local_files(str(it.get("memo") or "")),
                    "addedAt": it.get("addedAt") or "",
                }
            )

    outfits_raw = ctx.db.list_outfits() if hasattr(ctx.db, "list_outfits") else []
    outfits_export: List[Dict[str, Any]] = []
    for o in outfits_raw:
        av_id = str(o.get("avatar_id") or "").strip()
        aids = [str(x).strip() for x in (o.get("asset_ids") or []) if str(x).strip()]
        outfits_export.append(
            {
                "id": str(o.get("id") or ""),
                "name": str(o.get("name") or ""),
                "avatarRef": _make_asset_ref(av_id, by_id) if av_id else None,
                "assetRefs": [_make_asset_ref(aid, by_id) for aid in aids],
                "notes": _sensitive_filter.scrub_text_of_local_files(str(o.get("notes") or "")),
            }
        )

    extras_export: List[Dict[str, Any]] = []
    licenses_export: List[Dict[str, Any]] = []
    with ctx.db._connect() as conn:
        for row in conn.execute("SELECT * FROM asset_extras").fetchall():
            aid = str(row["asset_id"] or "")
            ref = _make_asset_ref(aid, by_id)
            try:
                compat = json.loads(row["avatar_compat_tags"] or "[]")
            except Exception:
                compat = []
            try:
                meta = json.loads(row["meta_json"] or "{}") if row["meta_json"] else {}
            except Exception:
                meta = {}
            if not isinstance(meta, dict):
                meta = {}
            # Strip any accidental local paths from meta
            safe_meta = {
                k: v
                for k, v in meta.items()
                if not any(tok in str(k).lower() for tok in ("path", "token", "secret", "password"))
            }
            extras_export.append(
                {
                    "assetRef": ref,
                    "release_date": str(row["release_date"] or ""),
                    "purchase_date": str(row["purchase_date"] or ""),
                    "booth_shop_url": str(row["booth_shop_url"] or ""),
                    "manual_fit": bool(row["manual_fit"]),
                    "avatar_compat_tags": compat if isinstance(compat, list) else [],
                    "polygon_count": str(row["polygon_count"] or ""),
                    "material_count": str(row["material_count"] or ""),
                    "spec_notes": _sensitive_filter.scrub_text_of_local_files(str(row["spec_notes"] or "")),
                    "meta": safe_meta,
                }
            )

        for row in conn.execute("SELECT * FROM asset_licenses").fetchall():
            aid = str(row["asset_id"] or "")
            licenses_export.append(
                {
                    "assetRef": _make_asset_ref(aid, by_id),
                    "allow_modify": str(row["allow_modify"] or "unknown"),
                    "allow_redistribute": str(row["allow_redistribute"] or "unknown"),
                    "allow_commercial": str(row["allow_commercial"] or "unknown"),
                    "require_credit": str(row["require_credit"] or "unknown"),
                    "license_url": str(row["license_url"] or ""),
                    "notes": _sensitive_filter.scrub_text_of_local_files(str(row["notes"] or "")),
                }
            )

    plugins_dir = ctx.config.plugin_path / "plugins"
    raw_plugin_state = _plugin_loader.load_plugins_state(plugins_dir)
    plugins_export: Dict[str, Dict[str, Any]] = {}
    for pid, entry in raw_plugin_state.items():
        if not isinstance(entry, dict):
            continue
        # Never carry over native plugin trust approval across machines
        plugins_export[str(pid)] = {
            "enabled": bool(entry.get("enabled", False)),
            "storage": dict(entry.get("storage") or {}) if isinstance(entry.get("storage"), dict) else {},
        }

    bundle: Dict[str, Any] = {
        "format": MIGRATION_FORMAT,
        "version": MIGRATION_VERSION,
        "appVersion": app_version,
        "exportedAt": _now_iso(),
        "includesSecrets": False,
        "includesAssetFiles": False,
        "config": safe_cfg,
        "boxes": [
            {
                "id": b["id"],
                "name": b["name"],
                "icon": b["icon"],
                "sortOrder": b["sortOrder"],
                "aiHidden": bool(b["aiHidden"]),
                "isR18Default": bool(b["isR18Default"]),
            }
            for b in boxes
        ],
        "assetBoxes": asset_boxes_export,
        "sharedBoxItems": shared_items_export,
        "outfits": outfits_export,
        "assetExtras": extras_export,
        "assetLicenses": licenses_export,
        "plugins": plugins_export,
        "clientPrefs": dict(client_prefs) if isinstance(client_prefs, dict) else {},
    }
    return bundle


def validate_migration_bundle(bundle: Any) -> Dict[str, Any]:
    if not isinstance(bundle, dict):
        raise ValueError("バックアップJSONの形式が正しくありません（オブジェクトである必要があります）")
    if bundle.get("format") != MIGRATION_FORMAT:
        raise ValueError(
            f"未対応のバックアップ形式です（期待: {MIGRATION_FORMAT}）"
        )
    return bundle


def preview_migration_bundle(ctx: Any, bundle: Any) -> Dict[str, Any]:
    """Dry-run summary before restoring a migration bundle."""
    b = validate_migration_bundle(bundle)
    all_assets = ctx.list_enriched_assets()
    by_id, by_booth, by_name_creator = _build_asset_lookup(all_assets)

    boxes = b.get("boxes") if isinstance(b.get("boxes"), list) else []
    asset_boxes = b.get("assetBoxes") if isinstance(b.get("assetBoxes"), list) else []
    matched_links = 0
    unmatched_links = 0
    for ref in asset_boxes:
        if not isinstance(ref, dict):
            continue
        if _resolve_asset_ref(ref, by_id, by_booth, by_name_creator):
            matched_links += 1
        else:
            unmatched_links += 1

    cfg = b.get("config") if isinstance(b.get("config"), dict) else {}
    safe_cfg_keys = [k for k in SAFE_CONFIG_KEYS if k in cfg]
    plugins = b.get("plugins") if isinstance(b.get("plugins"), dict) else {}

    return {
        "ok": True,
        "format": MIGRATION_FORMAT,
        "exportedAt": str(b.get("exportedAt") or ""),
        "appVersion": str(b.get("appVersion") or ""),
        "counts": {
            "configKeys": len(safe_cfg_keys),
            "boxes": len(boxes),
            "assetBoxLinksTotal": matched_links + unmatched_links,
            "assetBoxLinksMatched": matched_links,
            "assetBoxLinksUnmatched": unmatched_links,
            "sharedBoxItems": len(b.get("sharedBoxItems") or []) if isinstance(b.get("sharedBoxItems"), list) else 0,
            "outfits": len(b.get("outfits") or []) if isinstance(b.get("outfits"), list) else 0,
            "assetExtras": len(b.get("assetExtras") or []) if isinstance(b.get("assetExtras"), list) else 0,
            "assetLicenses": len(b.get("assetLicenses") or []) if isinstance(b.get("assetLicenses"), list) else 0,
            "plugins": len(plugins),
            "hasClientPrefs": bool(isinstance(b.get("clientPrefs"), dict) and b.get("clientPrefs")),
        },
        "configKeys": safe_cfg_keys,
        "securityNote": "認証トークン・MCP/API有効化状態・ネイティブプラグイン許可は安全のため自動復元されません。",
    }


def import_migration_bundle(
    ctx: Any,
    bundle: Any,
    *,
    mode: str = "merge",
) -> Dict[str, Any]:
    """Restore a migration bundle in 'merge' (non-destructive) or 'replace' mode."""
    b = validate_migration_bundle(bundle)
    clean_mode = str(mode or "merge").strip().lower()
    if clean_mode not in ("merge", "replace"):
        raise ValueError("mode must be 'merge' or 'replace'")

    # Always snapshot metadata before applying migration restore
    safety_backup = None
    try:
        safety_backup = ctx.backup_manager.create_backup(reason="pre_migration_import")
    except Exception:
        safety_backup = None

    all_assets = ctx.list_enriched_assets()
    by_id, by_booth, by_name_creator = _build_asset_lookup(all_assets)

    # 1. Restore safe config keys only (never touch tokens or dangerous flags)
    cfg_patch = b.get("config") if isinstance(b.get("config"), dict) else {}
    candidate = replace(ctx.config)
    restored_cfg_keys: List[str] = []
    for k in SAFE_CONFIG_KEYS:
        if k not in cfg_patch:
            continue
        val = cfg_patch[k]
        if k == "sensitive_keywords" and isinstance(val, list):
            candidate.sensitive_keywords = _sensitive_filter.normalize_keywords(val)
            restored_cfg_keys.append(k)
        elif k in ("watch_extensions", "allowed_origins") and isinstance(val, list):
            setattr(candidate, k, [str(x).strip() for x in val if str(x).strip()])
            restored_cfg_keys.append(k)
        elif k in (
            "ui_lang_auto",
            "booth_auto_mode",
            "booth_auto_register_purchased",
            "booth_capture_unpurchased",
            "r18_import_enabled",
            "unity_toggle_hotkey_enabled",
            "app_shortcuts_enabled",
        ) and isinstance(val, bool):
            setattr(candidate, k, val)
            restored_cfg_keys.append(k)
        elif k in ("ui_theme", "ui_lang", "unity_toggle_hotkey") and isinstance(val, str) and val.strip():
            setattr(candidate, k, val.strip())
            restored_cfg_keys.append(k)
    candidate.save(ctx.config_file)
    ctx.config = candidate

    # 2. Restore boxes + asset links + shared items
    boxes_in = b.get("boxes") if isinstance(b.get("boxes"), list) else []
    id_map: Dict[str, str] = {}
    boxes_restored = 0
    now = _now_iso()

    if clean_mode == "replace":
        with ctx.db._connect() as conn:
            conn.execute("DELETE FROM asset_boxes")
            conn.execute("DELETE FROM shared_box_items")
            conn.execute("DELETE FROM boxes WHERE is_r18_default = 0")

    existing_boxes = {bx["id"]: bx for bx in ctx.db.list_boxes()}
    existing_by_name = {bx["name"].strip().lower(): bx["id"] for bx in existing_boxes.values() if not bx["isR18Default"]}

    for bx in boxes_in:
        if not isinstance(bx, dict):
            continue
        orig_id = str(bx.get("id") or "").strip()
        name = str(bx.get("name") or "").strip()[:40]
        icon = str(bx.get("icon") or "").strip()[:8]
        is_r18 = bool(bx.get("isR18Default", False)) or orig_id == _sensitive_filter.R18_BOX_ID
        ai_hidden = True if is_r18 else bool(bx.get("aiHidden", False))
        if not name:
            continue

        if is_r18:
            ctx.db.update_box(_sensitive_filter.R18_BOX_ID, name=name, icon=icon, ai_hidden=True)
            id_map[orig_id or _sensitive_filter.R18_BOX_ID] = _sensitive_filter.R18_BOX_ID
            boxes_restored += 1
            continue

        if orig_id and orig_id in existing_boxes and not existing_boxes[orig_id]["isR18Default"]:
            ctx.db.update_box(orig_id, name=name, icon=icon, ai_hidden=ai_hidden)
            id_map[orig_id] = orig_id
            boxes_restored += 1
        elif name.lower() in existing_by_name and clean_mode == "merge":
            mapped_id = existing_by_name[name.lower()]
            id_map[orig_id or name] = mapped_id
        else:
            if ctx.db.count_normal_boxes() >= ctx.db.MAX_NORMAL_BOXES:
                continue
            created = ctx.db.create_box(name=name, icon=icon, ai_hidden=ai_hidden)
            id_map[orig_id or name] = created["id"]
            existing_boxes[created["id"]] = created
            existing_by_name[name.lower()] = created["id"]
            boxes_restored += 1

    asset_boxes_in = b.get("assetBoxes") if isinstance(b.get("assetBoxes"), list) else []
    links_restored = 0
    links_unmatched = 0
    grouped_links: Dict[str, List[str]] = {}
    for ref in asset_boxes_in:
        if not isinstance(ref, dict):
            continue
        raw_bid = str(ref.get("boxId") or "").strip()
        target_bid = id_map.get(raw_bid) or (raw_bid if raw_bid in existing_boxes else "")
        if not target_bid:
            continue
        resolved_aid = _resolve_asset_ref(ref, by_id, by_booth, by_name_creator)
        if resolved_aid:
            grouped_links.setdefault(target_bid, []).append(resolved_aid)
        else:
            links_unmatched += 1
    for bid, aids in grouped_links.items():
        res = ctx.db.add_assets_to_box(bid, aids)
        links_restored += int(res.get("addedCount", 0))

    shared_in = b.get("sharedBoxItems") if isinstance(b.get("sharedBoxItems"), list) else []
    shared_restored = 0
    grouped_shared: Dict[str, List[Dict[str, Any]]] = {}
    for it in shared_in:
        if not isinstance(it, dict):
            continue
        raw_bid = str(it.get("boxId") or "").strip()
        target_bid = id_map.get(raw_bid) or (raw_bid if raw_bid in existing_boxes else "")
        if not target_bid:
            continue
        grouped_shared.setdefault(target_bid, []).append(it)
    for bid, items in grouped_shared.items():
        shared_restored += ctx.db.add_shared_box_items(bid, items)

    # 3. Restore outfits
    outfits_in = b.get("outfits") if isinstance(b.get("outfits"), list) else []
    outfits_restored = 0
    with ctx.db._connect() as conn:
        if clean_mode == "replace":
            conn.execute("DELETE FROM outfits")
        for o in outfits_in:
            if not isinstance(o, dict):
                continue
            oid = str(o.get("id") or "").strip()
            oname = str(o.get("name") or "").strip()
            if not oid or not oname:
                continue
            av_ref = o.get("avatarRef")
            av_id = _resolve_asset_ref(av_ref, by_id, by_booth, by_name_creator) if isinstance(av_ref, dict) else ""
            a_refs = o.get("assetRefs") if isinstance(o.get("assetRefs"), list) else []
            resolved_aids: List[str] = []
            for r in a_refs:
                if isinstance(r, dict):
                    ra = _resolve_asset_ref(r, by_id, by_booth, by_name_creator)
                    if ra and ra not in resolved_aids:
                        resolved_aids.append(ra)
            notes = _sensitive_filter.scrub_text_of_local_files(str(o.get("notes") or ""))
            conn.execute(
                """
                INSERT INTO outfits (id, name, avatar_id, asset_ids, notes, updated_at)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    name = excluded.name,
                    avatar_id = excluded.avatar_id,
                    asset_ids = excluded.asset_ids,
                    notes = excluded.notes,
                    updated_at = excluded.updated_at
                """,
                (oid, oname, av_id or "", json.dumps(resolved_aids, ensure_ascii=False), notes, now),
            )
            outfits_restored += 1

    # 4. Restore asset_extras & asset_licenses
    extras_in = b.get("assetExtras") if isinstance(b.get("assetExtras"), list) else []
    extras_restored = 0
    for ex in extras_in:
        if not isinstance(ex, dict) or not isinstance(ex.get("assetRef"), dict):
            continue
        aid = _resolve_asset_ref(ex["assetRef"], by_id, by_booth, by_name_creator)
        if not aid:
            continue
        patch: Dict[str, Any] = {
            "release_date": str(ex.get("release_date") or ""),
            "purchase_date": str(ex.get("purchase_date") or ""),
            "booth_shop_url": str(ex.get("booth_shop_url") or ""),
            "manual_fit": bool(ex.get("manual_fit", False)),
            "avatar_compat_tags": ex.get("avatar_compat_tags") if isinstance(ex.get("avatar_compat_tags"), list) else [],
            "polygon_count": str(ex.get("polygon_count") or ""),
            "material_count": str(ex.get("material_count") or ""),
            "spec_notes": _sensitive_filter.scrub_text_of_local_files(str(ex.get("spec_notes") or "")),
        }
        if isinstance(ex.get("meta"), dict):
            for mk, mv in ex["meta"].items():
                if not any(tok in str(mk).lower() for tok in ("path", "token", "secret", "password")):
                    patch[mk] = mv
        ctx.db.upsert_asset_extra(aid, patch)
        extras_restored += 1

    licenses_in = b.get("assetLicenses") if isinstance(b.get("assetLicenses"), list) else []
    licenses_restored = 0
    with ctx.db._connect() as conn:
        for lic in licenses_in:
            if not isinstance(lic, dict) or not isinstance(lic.get("assetRef"), dict):
                continue
            aid = _resolve_asset_ref(lic["assetRef"], by_id, by_booth, by_name_creator)
            if not aid:
                continue
            conn.execute(
                """
                INSERT INTO asset_licenses (
                    asset_id, allow_modify, allow_redistribute, allow_commercial,
                    require_credit, license_url, notes, updated_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(asset_id) DO UPDATE SET
                    allow_modify = excluded.allow_modify,
                    allow_redistribute = excluded.allow_redistribute,
                    allow_commercial = excluded.allow_commercial,
                    require_credit = excluded.require_credit,
                    license_url = excluded.license_url,
                    notes = excluded.notes,
                    updated_at = excluded.updated_at
                """,
                (
                    aid,
                    str(lic.get("allow_modify") or "unknown"),
                    str(lic.get("allow_redistribute") or "unknown"),
                    str(lic.get("allow_commercial") or "unknown"),
                    str(lic.get("require_credit") or "unknown"),
                    str(lic.get("license_url") or ""),
                    _sensitive_filter.scrub_text_of_local_files(str(lic.get("notes") or "")),
                    now,
                ),
            )
            licenses_restored += 1

    # 5. Restore plugin KV storage (never grant native trust automatically)
    plugins_in = b.get("plugins") if isinstance(b.get("plugins"), dict) else {}
    plugins_dir = ctx.config.plugin_path / "plugins"
    cur_state = _plugin_loader.load_plugins_state(plugins_dir)
    if clean_mode == "replace":
        # Preserve native trust entries only if cleared, reset storage to bundle
        cur_state = {}
    plugins_restored = 0
    for pid, pentry in plugins_in.items():
        if not isinstance(pentry, dict):
            continue
        spid = str(pid).strip()
        if not spid:
            continue
        prev = dict(cur_state.get(spid) or {})
        storage = pentry.get("storage") if isinstance(pentry.get("storage"), dict) else {}
        if len(json.dumps(storage, ensure_ascii=False).encode("utf-8")) > _plugin_loader.MAX_PLUGIN_STORAGE_BYTES:
            continue
        prev_storage = dict(prev.get("storage") or {}) if clean_mode == "merge" else {}
        prev_storage.update(storage)
        prev["storage"] = prev_storage
        # Only enable non-native or already-present entry safely (native stays unapproved until user confirms)
        if "enabled" not in prev:
            prev["enabled"] = bool(pentry.get("enabled", False))
        cur_state[spid] = prev
        plugins_restored += 1
    _plugin_loader.save_plugins_state(plugins_dir, cur_state)

    client_prefs = b.get("clientPrefs") if isinstance(b.get("clientPrefs"), dict) else {}

    return {
        "ok": True,
        "mode": clean_mode,
        "safetyBackupId": safety_backup["id"] if isinstance(safety_backup, dict) else None,
        "restored": {
            "configKeys": restored_cfg_keys,
            "boxes": boxes_restored,
            "assetBoxLinks": links_restored,
            "assetBoxLinksUnmatched": links_unmatched,
            "sharedBoxItems": shared_restored,
            "outfits": outfits_restored,
            "assetExtras": extras_restored,
            "assetLicenses": licenses_restored,
            "plugins": plugins_restored,
        },
        "clientPrefs": client_prefs,
    }
