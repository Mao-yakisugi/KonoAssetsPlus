"""Built-in localhost MCP Hub & External REST API service layer for KonoAsset+Plus.

Safety guarantees:
- Disabled by default (`config.mcp_enabled = False`).
- Bound strictly to localhost with dedicated Bearer token (`config.mcp_token` / optional `config.mcp_local_full_token`).
- R-18 / sensitive assets (including items in AI-hidden boxes such as the R-18 box) are completely
  hidden in Safe mode (`allow_sensitive=False`) across listings, details, outfits, compatibility,
  statistics, and blind download imports.
- Local file paths, file names, and archive/folder contents (.psd, .fbx, .unitypackage, etc.)
  are NEVER exposed to AI or external REST API callers.
- Built-in tools are read-only by default (`mcp_allow_write = False`); plugin tools are strictly
  namespaced as `plugin.<plugin_id>.<tool_name>`.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional

from . import plugin_loader
from .download_importer import blind_import_downloads_for_external
from .outfit_manager import build_outfit_credits
from .sensitive_filter import (
    build_sensitive_context,
    sanitize_asset_for_external,
    sanitize_credits_for_external,
    sanitize_outfit_for_external,
)
from .shared_bodies import find_compatible_assets
from .statistics_api import statistics

MCP_PROTOCOL_VERSION = "2024-11-05"
SERVER_NAME = "konoasset-plus-mcp"

CORE_TOOLS: List[Dict[str, Any]] = [
    {
        "name": "konoasset.list_assets",
        "description": (
            "Search and list KonoAsset assets with optional query, category, tag, avatar, boxId, and limit. "
            "Returns metadata only (local paths, file names, and PSD/archive contents are never exposed). "
            "R-18/sensitive items are automatically omitted in Safe mode."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "Keyword matching name, creator, or tags"},
                "category": {"type": "string", "description": "Filter by category name"},
                "tag": {"type": "string", "description": "Filter by tag name"},
                "avatar": {"type": "string", "description": "Filter by supported avatar name"},
                "boxId": {"type": "string", "description": "Filter by box ID (e.g. box-1)"},
                "limit": {"type": "integer", "minimum": 1, "maximum": 200, "default": 50},
            },
        },
    },
    {
        "name": "konoasset.get_asset",
        "description": (
            "Get safe metadata for a single KonoAsset asset by its ID. "
            "Never returns local file paths, filenames, or internal PSD/archive contents."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "assetId": {"type": "string", "description": "Asset UUID"},
            },
            "required": ["assetId"],
        },
    },
    {
        "name": "konoasset.list_boxes",
        "description": "List asset organization boxes (Box 1-10). AI-hidden/R-18 boxes are hidden in Safe mode.",
        "inputSchema": {
            "type": "object",
            "properties": {},
        },
    },
    {
        "name": "konoasset.list_outfits",
        "description": "List saved outfits from KonoAsset+Plus (sensitive items filtered in Safe mode).",
        "inputSchema": {
            "type": "object",
            "properties": {},
        },
    },
    {
        "name": "konoasset.get_outfit_credits",
        "description": "Generate credit list for a saved outfit by outfitId (sensitive items omitted in Safe mode).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "outfitId": {"type": "string", "description": "Outfit ID"},
            },
            "required": ["outfitId"],
        },
    },
    {
        "name": "konoasset.find_compatible_assets",
        "description": "Find wearable/compatible assets for a given avatar asset ID (sensitive items omitted in Safe mode).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "avatarId": {"type": "string", "description": "Avatar asset UUID"},
                "includeManualFit": {"type": "boolean", "default": False},
            },
            "required": ["avatarId"],
        },
    },
    {
        "name": "konoasset.get_statistics",
        "description": "Get library statistics summary (counts and categories; sensitive items excluded in Safe mode).",
        "inputSchema": {
            "type": "object",
            "properties": {},
        },
    },
    {
        "name": "konoasset.import_downloads",
        "description": (
            "Locally scan browser downloads and register new assets inside KonoAsset+Plus WITHOUT exposing "
            "local file names, PSD/archive contents, or R-18 details to the AI. "
            "IMPORTANT: When asked to register files from Downloads, ALWAYS use this local blind-import tool "
            "instead of inspecting the Downloads folder directly or web-searching BOOTH pages. "
            "Requires MCP write permission (`mcp_allow_write=true`)."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "maxItems": {"type": "integer", "minimum": 1, "maximum": 50, "default": 20},
                "assetType": {
                    "type": "string",
                    "enum": ["AvatarWearable", "Avatar", "WorldObject", "OtherAsset"],
                    "default": "AvatarWearable",
                },
                "archiveOriginal": {"type": "boolean", "default": True},
                "moveOriginal": {"type": "boolean", "default": False},
            },
        },
    },
]


def _text_result(payload: Any, *, is_error: bool = False) -> Dict[str, Any]:
    text = payload if isinstance(payload, str) else json.dumps(payload, ensure_ascii=False, indent=2)
    out: Dict[str, Any] = {"content": [{"type": "text", "text": text}]}
    if is_error:
        out["isError"] = True
    return out


# ---------------------------------------------------------------------------
# Shared external service layer (used by both MCP `/mcp` and REST `/api/v1/*`)
# ---------------------------------------------------------------------------


def _visible_assets(
    ctx: Any,
    *,
    allow_sensitive: bool = False,
) -> tuple[List[Dict[str, Any]], Dict[str, Any]]:
    all_assets = ctx.list_enriched_assets()
    sctx = build_sensitive_context(ctx.db, ctx.config, all_assets)
    if allow_sensitive:
        return all_assets, sctx
    sens_ids = sctx["sensitiveIds"]
    visible = [a for a in all_assets if str(a.get("id") or "") not in sens_ids]
    return visible, sctx


def query_assets_external(
    ctx: Any,
    *,
    query: str = "",
    category: str = "",
    tag: str = "",
    avatar: str = "",
    box_id: str = "",
    limit: int = 50,
    allow_sensitive: bool = False,
) -> Dict[str, Any]:
    visible, sctx = _visible_assets(ctx, allow_sensitive=allow_sensitive)
    asset_box_map = sctx["assetBoxMap"]
    ai_hidden_boxes = sctx["aiHiddenBoxIds"]

    q = query.strip().lower()
    cat = category.strip().lower()
    tg = tag.strip().lower()
    av = avatar.strip().lower()
    bx = box_id.strip()
    cap = max(1, min(200, int(limit or 50)))

    # If caller requests an AI-hidden box in Safe mode, return empty without leaking existence
    if bx and not allow_sensitive and bx in ai_hidden_boxes:
        return {"totalMatched": 0, "totalLibrary": len(visible), "items": []}

    matched: List[Dict[str, Any]] = []
    for a in visible:
        aid = str(a.get("id") or "")
        a_boxes = asset_box_map.get(aid, [])
        if bx and bx not in a_boxes:
            continue
        summary = sanitize_asset_for_external(
            a,
            detailed=False,
            box_ids=a_boxes,
            ai_hidden_box_ids=ai_hidden_boxes,
            allow_sensitive=allow_sensitive,
        )
        if cat and summary["category"].lower() != cat:
            continue
        if tg and not any(tg in str(t).lower() for t in summary["tags"]):
            continue
        if av and not any(av in str(sv).lower() for sv in summary["supportedAvatars"]):
            continue
        if q:
            haystack = " ".join(
                [
                    str(summary["name"]),
                    str(summary["creator"]),
                    str(summary["category"]),
                    " ".join(str(t) for t in summary["tags"]),
                    " ".join(str(sv) for sv in summary["supportedAvatars"]),
                ]
            ).lower()
            if q not in haystack:
                continue
        matched.append(summary)
        if len(matched) >= cap:
            break
    return {"totalMatched": len(matched), "totalLibrary": len(visible), "items": matched}


def get_asset_external(
    ctx: Any,
    asset_id: str,
    *,
    allow_sensitive: bool = False,
) -> Optional[Dict[str, Any]]:
    aid = str(asset_id or "").strip()
    if not aid:
        return None
    visible, sctx = _visible_assets(ctx, allow_sensitive=allow_sensitive)
    found = next((a for a in visible if str(a.get("id") or "") == aid), None)
    if not found:
        return None
    return sanitize_asset_for_external(
        found,
        detailed=True,
        box_ids=sctx["assetBoxMap"].get(aid, []),
        ai_hidden_box_ids=sctx["aiHiddenBoxIds"],
        allow_sensitive=allow_sensitive,
    )


def list_boxes_external(ctx: Any, *, allow_sensitive: bool = False) -> Dict[str, Any]:
    all_assets = ctx.list_enriched_assets()
    sctx = build_sensitive_context(ctx.db, ctx.config, all_assets)
    ai_hidden = sctx["aiHiddenBoxIds"]
    sens_ids = sctx["sensitiveIds"]
    box_map = sctx["assetBoxMap"]

    # Recount visible items per box in Safe mode so counts never leak R-18 items in normal boxes
    visible_counts: Dict[str, int] = {}
    for aid, bids in box_map.items():
        if not allow_sensitive and aid in sens_ids:
            continue
        for bid in bids:
            visible_counts[bid] = visible_counts.get(bid, 0) + 1

    out_boxes: List[Dict[str, Any]] = []
    for b in sctx["boxes"]:
        bid = str(b["id"])
        if not allow_sensitive and bid in ai_hidden:
            continue
        out_boxes.append(
            {
                "id": bid,
                "name": str(b["name"]),
                "icon": str(b.get("icon") or ""),
                "sortOrder": int(b.get("sortOrder") or 0),
                "aiHidden": bool(b.get("aiHidden")),
                "assetCount": visible_counts.get(bid, 0),
            }
        )
    return {"count": len(out_boxes), "items": out_boxes}


def list_outfits_external(ctx: Any, *, allow_sensitive: bool = False) -> Dict[str, Any]:
    all_assets = ctx.list_enriched_assets()
    sctx = build_sensitive_context(ctx.db, ctx.config, all_assets)
    sens_ids = sctx["sensitiveIds"]
    outfits = ctx.db.list_outfits()
    visible: List[Dict[str, Any]] = []
    for o in outfits:
        cleaned = sanitize_outfit_for_external(o, sensitive_ids=sens_ids, allow_sensitive=allow_sensitive)
        if cleaned is not None:
            visible.append(cleaned)
    return {"count": len(visible), "items": visible}


def get_outfit_credits_external(
    ctx: Any,
    outfit_id: str,
    *,
    allow_sensitive: bool = False,
) -> Optional[Dict[str, Any]]:
    oid = str(outfit_id or "").strip()
    if not oid:
        return None
    outfit = ctx.db.get_outfit(oid)
    if not outfit:
        return None
    all_assets = ctx.list_enriched_assets()
    sctx = build_sensitive_context(ctx.db, ctx.config, all_assets)
    sens_ids = sctx["sensitiveIds"]
    cleaned_outfit = sanitize_outfit_for_external(outfit, sensitive_ids=sens_ids, allow_sensitive=allow_sensitive)
    if cleaned_outfit is None:
        return None
    visible_assets = all_assets if allow_sensitive else [
        a for a in all_assets if str(a.get("id") or "") not in sens_ids
    ]
    credits = build_outfit_credits(cleaned_outfit, visible_assets)
    safe_credits = sanitize_credits_for_external(credits, sensitive_ids=sens_ids, allow_sensitive=allow_sensitive)
    return {"outfitId": oid, "credits": safe_credits}


def find_compatible_external(
    ctx: Any,
    avatar_id: str,
    *,
    include_manual_fit: bool = False,
    allow_sensitive: bool = False,
) -> Optional[Dict[str, Any]]:
    aid = str(avatar_id or "").strip()
    if not aid:
        return None
    visible, sctx = _visible_assets(ctx, allow_sensitive=allow_sensitive)
    target = next((a for a in visible if str(a.get("id") or "") == aid), None)
    if not target:
        return None
    custom_tags = (target.get("extra") or {}).get("avatar_compat_tags") or []
    query_tags = custom_tags or target.get("suggestedCompatTags") or [
        str((target.get("description") or {}).get("name") or "")
    ]
    res = find_compatible_assets(
        target_tags=query_tags,
        all_assets=visible,
        include_manual_fit=include_manual_fit,
        exclude_asset_id=aid,
    )
    # Strip any local filenames/paths from nested items
    for bucket in ("exactMatches", "sharedBodyMatches", "manualFitMatches", "items"):
        if isinstance(res.get(bucket), list):
            clean_bucket: List[Dict[str, Any]] = []
            for item in res[bucket]:
                if isinstance(item, dict) and "description" in item:
                    clean_bucket.append(
                        sanitize_asset_for_external(
                            item,
                            detailed=False,
                            box_ids=sctx["assetBoxMap"].get(str(item.get("id") or ""), []),
                            ai_hidden_box_ids=sctx["aiHiddenBoxIds"],
                            allow_sensitive=allow_sensitive,
                        )
                    )
                elif isinstance(item, dict):
                    copied = {
                        k: v for k, v in item.items()
                        if k not in ("imageFilename", "path", "localPath", "filePath", "files")
                    }
                    clean_bucket.append(copied)
            res[bucket] = clean_bucket
    res["avatarId"] = aid
    res["avatarName"] = str((target.get("description") or {}).get("name") or "")
    return res


def get_statistics_external(
    ctx: Any,
    app_version: str,
    *,
    allow_sensitive: bool = False,
) -> Dict[str, Any]:
    if allow_sensitive:
        raw_stats = statistics(ctx, app_version)
        # Never leak local paths or filenames in external stats
        raw_stats.pop("dataDir", None)
        raw_stats.pop("pluginDataDir", None)
        return raw_stats

    visible, _ = _visible_assets(ctx, allow_sensitive=False)
    by_type: Dict[str, int] = {}
    by_category: Dict[str, int] = {}
    for a in visible:
        at = str(a.get("assetType") or "Unknown")
        by_type[at] = by_type.get(at, 0) + 1
        cat = str(a.get("category") or "未分類")
        by_category[cat] = by_category.get(cat, 0) + 1
    top_cats = sorted(by_category.items(), key=lambda kv: (-kv[1], kv[0]))[:20]
    return {
        "version": app_version,
        "safeMode": True,
        "totalAssets": len(visible),
        "byType": by_type,
        "topCategories": [{"category": k, "count": v} for k, v in top_cats],
    }


def import_downloads_external(
    ctx: Any,
    *,
    max_items: int = 20,
    asset_type: str = "AvatarWearable",
    archive_original: bool = True,
    move_original: bool = False,
    allow_sensitive: bool = False,
    booth_fetcher: Optional[Any] = None,
    scanned_items: Optional[List[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    if not bool(getattr(ctx.config, "mcp_allow_write", False)):
        raise PermissionError(
            "MCP/API write operations are disabled. Enable 'mcp_allow_write' in settings to import downloads."
        )
    rules_store = getattr(ctx, "rules_store", None) or getattr(ctx, "category_rules_store", None)
    shared_store = getattr(ctx, "shared_bodies_store", None)
    return blind_import_downloads_for_external(
        db=ctx.db,
        store=ctx.store,
        allow_sensitive=allow_sensitive,
        sensitive_keywords=getattr(ctx.config, "sensitive_keywords", None),
        max_items=max_items,
        asset_type=asset_type,
        archive_original=archive_original,
        move_original=move_original,
        category_rules=rules_store.load() if rules_store is not None else None,
        shared_body_groups=shared_store.load() if shared_store is not None else None,
        allow_if_running=bool(ctx.config.allow_write_while_running),
        booth_fetcher=booth_fetcher,
        scanned_items=scanned_items,
    )


# ---------------------------------------------------------------------------
# MCP tool listing & JSON-RPC 2.0 handler
# ---------------------------------------------------------------------------


def _list_sandbox_declared_tools(plugins_dir: Path) -> List[Dict[str, Any]]:
    listed = plugin_loader.list_plugins(plugins_dir, allow_native_plugins=False)
    tools: List[Dict[str, Any]] = []
    for p in listed.get("plugins", []):
        if p.get("error") or not p.get("enabled"):
            continue
        if p.get("runtime") != "sandbox":
            continue
        perms = set(p.get("permissions") or [])
        if "mcp:tools" not in perms:
            continue
        for t in (p.get("mcp") or {}).get("tools") or []:
            tname = t.get("name")
            if not tname:
                continue
            tools.append(
                {
                    "pluginId": p["id"],
                    "localName": tname,
                    "name": f"plugin.{p['id']}.{tname}",
                    "description": f"[{p['id']}] {t.get('description') or tname}",
                    "inputSchema": t.get("inputSchema") or {"type": "object", "properties": {}},
                    "readOnly": bool(t.get("readOnly", True)),
                    "permissions": sorted(perms),
                    "source": "sandbox_declarative",
                }
            )
    return tools


def list_all_mcp_tools(ctx: Any, process_manager: Any) -> List[Dict[str, Any]]:
    plugins_dir = ctx.config.plugin_path / "plugins"
    allow_write = bool(getattr(ctx.config, "mcp_allow_write", False))
    tools: List[Dict[str, Any]] = []
    for t in CORE_TOOLS:
        if t["name"] == "konoasset.import_downloads" and not allow_write:
            continue
        tools.append({**t, "source": "core"})
    tools.extend(_list_sandbox_declared_tools(plugins_dir))
    if ctx.config.allow_native_plugins and process_manager is not None:
        tools.extend(process_manager.list_native_mcp_tools())
    return tools


def _call_core_tool(
    ctx: Any,
    app_version: str,
    name: str,
    args: Dict[str, Any],
    *,
    allow_sensitive: bool = False,
) -> Dict[str, Any]:
    if name == "konoasset.list_assets":
        return _text_result(
            query_assets_external(
                ctx,
                query=str(args.get("query") or ""),
                category=str(args.get("category") or ""),
                tag=str(args.get("tag") or ""),
                avatar=str(args.get("avatar") or ""),
                box_id=str(args.get("boxId") or ""),
                limit=int(args.get("limit") or 50),
                allow_sensitive=allow_sensitive,
            )
        )

    if name == "konoasset.get_asset":
        asset_id = str(args.get("assetId") or "").strip()
        if not asset_id:
            return _text_result("assetId is required", is_error=True)
        found = get_asset_external(ctx, asset_id, allow_sensitive=allow_sensitive)
        if not found:
            return _text_result(f"Asset not found: {asset_id}", is_error=True)
        return _text_result(found)

    if name == "konoasset.list_boxes":
        return _text_result(list_boxes_external(ctx, allow_sensitive=allow_sensitive))

    if name == "konoasset.list_outfits":
        return _text_result(list_outfits_external(ctx, allow_sensitive=allow_sensitive))

    if name == "konoasset.get_outfit_credits":
        outfit_id = str(args.get("outfitId") or "").strip()
        if not outfit_id:
            return _text_result("outfitId is required", is_error=True)
        res = get_outfit_credits_external(ctx, outfit_id, allow_sensitive=allow_sensitive)
        if not res:
            return _text_result(f"Outfit not found: {outfit_id}", is_error=True)
        return _text_result(res)

    if name == "konoasset.find_compatible_assets":
        avatar_id = str(args.get("avatarId") or "").strip()
        if not avatar_id:
            return _text_result("avatarId is required", is_error=True)
        res = find_compatible_external(
            ctx,
            avatar_id,
            include_manual_fit=bool(args.get("includeManualFit", False)),
            allow_sensitive=allow_sensitive,
        )
        if not res:
            return _text_result(f"Avatar asset not found: {avatar_id}", is_error=True)
        return _text_result(res)

    if name == "konoasset.get_statistics":
        return _text_result(get_statistics_external(ctx, app_version, allow_sensitive=allow_sensitive))

    if name == "konoasset.import_downloads":
        try:
            res = import_downloads_external(
                ctx,
                max_items=int(args.get("maxItems") or 20),
                asset_type=str(args.get("assetType") or "AvatarWearable"),
                archive_original=bool(args.get("archiveOriginal", True)),
                move_original=bool(args.get("moveOriginal", False)),
                allow_sensitive=allow_sensitive,
            )
            return _text_result(res)
        except PermissionError as exc:
            return _text_result(str(exc), is_error=True)

    raise KeyError(f"Unknown core MCP tool: {name}")


def _call_sandbox_tool(
    ctx: Any,
    tool_entry: Dict[str, Any],
    args: Dict[str, Any],
    *,
    allow_sensitive: bool = False,
) -> Dict[str, Any]:
    perms = set(tool_entry.get("permissions") or [])
    if "assets:read" not in perms:
        return _text_result(
            f"Sandbox plugin '{tool_entry['pluginId']}' requires 'assets:read' to query assets via MCP",
            is_error=True,
        )
    res = query_assets_external(
        ctx,
        query=str(args.get("query") or ""),
        category=str(args.get("category") or ""),
        tag=str(args.get("tag") or ""),
        avatar=str(args.get("avatar") or ""),
        box_id=str(args.get("boxId") or ""),
        limit=int(args.get("limit") or 50),
        allow_sensitive=allow_sensitive,
    )
    return _text_result(
        {
            "pluginId": tool_entry["pluginId"],
            "tool": tool_entry["localName"],
            "count": res["totalMatched"],
            "items": res["items"],
        }
    )


def handle_mcp_jsonrpc(
    ctx: Any,
    process_manager: Any,
    app_version: str,
    payload: Any,
    *,
    allow_sensitive: bool = False,
) -> Optional[Dict[str, Any]]:
    """Handle a single MCP JSON-RPC 2.0 request. Returns None for notifications."""
    if not isinstance(payload, dict):
        return {
            "jsonrpc": "2.0",
            "id": None,
            "error": {"code": -32600, "message": "Invalid Request"},
        }

    req_id = payload.get("id")
    method = str(payload.get("method") or "")
    params = payload.get("params") if isinstance(payload.get("params"), dict) else {}

    def ok(result: Any) -> Dict[str, Any]:
        return {"jsonrpc": "2.0", "id": req_id, "result": result}

    def err(code: int, message: str) -> Dict[str, Any]:
        return {"jsonrpc": "2.0", "id": req_id, "error": {"code": code, "message": message}}

    if method == "notifications/initialized":
        return None

    if method == "ping":
        return ok({})

    if method == "initialize":
        return ok(
            {
                "protocolVersion": MCP_PROTOCOL_VERSION,
                "capabilities": {"tools": {"listChanged": False}},
                "serverInfo": {"name": SERVER_NAME, "version": app_version},
            }
        )

    if method == "tools/list":
        all_tools = list_all_mcp_tools(ctx, process_manager)
        public_tools = [
            {
                "name": t["name"],
                "description": t["description"],
                "inputSchema": t["inputSchema"],
            }
            for t in all_tools
        ]
        return ok({"tools": public_tools})

    if method == "tools/call":
        tool_name = str(params.get("name") or "").strip()
        arguments = params.get("arguments") if isinstance(params.get("arguments"), dict) else {}
        if not tool_name:
            return err(-32602, "Missing tool name")

        try:
            if any(t["name"] == tool_name for t in CORE_TOOLS):
                return ok(
                    _call_core_tool(
                        ctx,
                        app_version,
                        tool_name,
                        arguments,
                        allow_sensitive=allow_sensitive,
                    )
                )

            if tool_name.startswith("plugin."):
                parts = tool_name.split(".", 2)
                if len(parts) != 3:
                    return err(-32602, f"Invalid plugin tool name: {tool_name}")
                _, plugin_id, local_name = parts

                # Check native MCP plugins first
                if ctx.config.allow_native_plugins and process_manager is not None:
                    native_tools = process_manager.list_native_mcp_tools()
                    if any(t["name"] == tool_name for t in native_tools):
                        res = process_manager.call_native_mcp_tool(plugin_id, local_name, arguments)
                        return ok(res)

                # Check sandbox declarative tools
                plugins_dir = ctx.config.plugin_path / "plugins"
                sbx_tools = _list_sandbox_declared_tools(plugins_dir)
                sbx_match = next((t for t in sbx_tools if t["name"] == tool_name), None)
                if sbx_match is not None:
                    return ok(
                        _call_sandbox_tool(
                            ctx,
                            sbx_match,
                            arguments,
                            allow_sensitive=allow_sensitive,
                        )
                    )

            return err(-32601, f"Tool not found: {tool_name}")
        except Exception as exc:
            return ok(_text_result(f"Tool execution failed: {exc}", is_error=True))

    return err(-32601, f"Method not found: {method}")


REST_API_ENDPOINTS: List[Dict[str, Any]] = [
    {"method": "GET", "path": "/status", "summary": "API稼働状態・トークン権限確認", "write": False},
    {"method": "GET", "path": "/assets", "summary": "アセット検索・一覧（query/category/tag/avatar/box/limit）", "write": False},
    {"method": "GET", "path": "/assets/{assetId}", "summary": "アセット詳細取得（ファイル名・PSD非露出）", "write": False},
    {"method": "GET", "path": "/assets/{assetId}/compatible", "summary": "対応アバター衣装・アクセサリ検索", "write": False},
    {"method": "GET", "path": "/boxes", "summary": "ボックス一覧取得（Safe時はR-18別枠を自動除外）", "write": False},
    {"method": "GET", "path": "/outfits", "summary": "コーデ一覧取得", "write": False},
    {"method": "GET", "path": "/outfits/{outfitId}/credits", "summary": "コーデクレジット文生成", "write": False},
    {"method": "GET", "path": "/stats", "summary": "ライブラリ統計取得", "write": False},
    {"method": "POST", "path": "/downloads/import", "summary": "ローカル完結ダウンロード自動登録（書き込み許可時のみ）", "write": True},
]


def build_openapi_spec(rest_base_url: str, app_version: str = "0.1.0-beta.1") -> Dict[str, Any]:
    """Generate an OpenAPI 3.1.0 specification document for KonoAsset+Plus External REST API."""
    base = rest_base_url.rstrip("/")
    bearer_sec = [{"bearerAuth": []}]
    return {
        "openapi": "3.1.0",
        "info": {
            "title": "KonoAsset+Plus External REST API",
            "version": app_version,
            "description": (
                "ローカル限定（127.0.0.1）の KonoAsset+Plus 外部連携 REST API。"
                "Bearer 認証必須。ファイルパス・実ファイル名・PSD等の中身は常に非露出で保護されます。"
            ),
        },
        "servers": [{"url": base, "description": "Local KonoAsset+Plus Bridge"}],
        "components": {
            "securitySchemes": {
                "bearerAuth": {
                    "type": "http",
                    "scheme": "bearer",
                    "description": "MCP / REST API 用 Bearer トークン（標準またはローカルLLM用フルアクセス）",
                }
            }
        },
        "security": bearer_sec,
        "paths": {
            "/status": {
                "get": {
                    "summary": "API稼働状態とトークンスコープを取得",
                    "responses": {"200": {"description": "OK"}},
                }
            },
            "/assets": {
                "get": {
                    "summary": "アセット検索・一覧取得",
                    "parameters": [
                        {"name": "query", "in": "query", "schema": {"type": "string"}},
                        {"name": "category", "in": "query", "schema": {"type": "string"}},
                        {"name": "tag", "in": "query", "schema": {"type": "string"}},
                        {"name": "avatar", "in": "query", "schema": {"type": "string"}},
                        {"name": "box", "in": "query", "schema": {"type": "string"}},
                        {"name": "limit", "in": "query", "schema": {"type": "integer", "default": 50}},
                    ],
                    "responses": {"200": {"description": "Matched asset list"}},
                }
            },
            "/assets/{assetId}": {
                "get": {
                    "summary": "アセット詳細取得（ファイル名・パス非露出）",
                    "parameters": [
                        {"name": "assetId", "in": "path", "required": True, "schema": {"type": "string"}}
                    ],
                    "responses": {"200": {"description": "Asset detail"}, "404": {"description": "Not found"}},
                }
            },
            "/assets/{assetId}/compatible": {
                "get": {
                    "summary": "指定アバター対応アセット一覧取得",
                    "parameters": [
                        {"name": "assetId", "in": "path", "required": True, "schema": {"type": "string"}},
                        {"name": "includeManualFit", "in": "query", "schema": {"type": "boolean"}},
                    ],
                    "responses": {"200": {"description": "Compatible assets"}},
                }
            },
            "/boxes": {
                "get": {
                    "summary": "ボックス一覧取得",
                    "responses": {"200": {"description": "Box list"}},
                }
            },
            "/outfits": {
                "get": {
                    "summary": "コーデ一覧取得",
                    "responses": {"200": {"description": "Outfit list"}},
                }
            },
            "/outfits/{outfitId}/credits": {
                "get": {
                    "summary": "コーデクレジット生成",
                    "parameters": [
                        {"name": "outfitId", "in": "path", "required": True, "schema": {"type": "string"}}
                    ],
                    "responses": {"200": {"description": "Credits text & markdown"}},
                }
            },
            "/stats": {
                "get": {
                    "summary": "ライブラリ統計取得",
                    "responses": {"200": {"description": "Library statistics"}},
                }
            },
            "/downloads/import": {
                "post": {
                    "summary": "ローカル完結ダウンロード自動登録（書き込み許可時のみ）",
                    "requestBody": {
                        "content": {
                            "application/json": {
                                "schema": {
                                    "type": "object",
                                    "properties": {
                                        "maxItems": {"type": "integer", "default": 20},
                                        "assetType": {"type": "string", "default": "AvatarWearable"},
                                        "archiveOriginal": {"type": "boolean", "default": True},
                                        "moveOriginal": {"type": "boolean", "default": False},
                                    },
                                }
                            }
                        }
                    },
                    "responses": {"200": {"description": "Import summary"}, "403": {"description": "Write disabled"}},
                }
            },
        },
    }


def build_ai_integration_prompt(endpoint_url: str, rest_base_url: str) -> str:
    """Build a copy-ready prompt for external AI assistants / tool developers (never embeds real secrets)."""
    return (
        "# KonoAsset+Plus 外部連携ガイド（MCP & REST API v1）\n"
        f"- MCP Endpoint (Streamable HTTP / JSON-RPC 2.0): {endpoint_url}\n"
        f"- REST API Base URL: {rest_base_url}\n"
        "- Auth Header: Authorization: Bearer <YOUR_BEARER_TOKEN>\n"
        "- 安全境界: 127.0.0.1 ローカル限定。実ファイル名・PSD等の中身・ローカルパスは常に非露出。\n"
        "  通常トークンでは R-18 ボックスおよび R-18 検知品は自動遮断されます。\n\n"
        "## 主な REST API エンドポイント\n"
        "- GET /status : 接続状態・allowWrite・allowSensitive 確認\n"
        "- GET /assets?query=...&category=...&tag=...&avatar=...&box=...&limit=50 : アセット検索\n"
        "- GET /assets/{assetId} : アセット詳細\n"
        "- GET /assets/{assetId}/compatible?includeManualFit=true : 対応アバター衣装検索\n"
        "- GET /boxes : ボックス一覧\n"
        "- GET /outfits : コーデ一覧 / GET /outfits/{outfitId}/credits : クレジット生成\n"
        "- GET /stats : ライブラリ統計\n"
        "- POST /downloads/import : ローカル完結ダウンロード自動登録（書き込み許可時のみ）\n\n"
        "この仕様に沿って、私の KonoAsset+Plus と連携するスクリプトまたはツールを作成してください。\n"
    )


def build_client_snippets(
    endpoint_url: str,
    mcp_token: str,
    *,
    rest_base_url: str = "",
    local_full_token: str = "",
    app_version: str = "0.1.0-beta.1",
) -> Dict[str, Any]:
    """Generate copy-ready MCP and REST API client configurations."""
    bridge_script = str((Path(__file__).resolve().parent / "mcp_stdio_bridge.py").resolve())
    api_base = rest_base_url or endpoint_url.rsplit("/mcp", 1)[0] + "/api/v1"
    http_config = {
        "mcpServers": {
            "konoasset-plus": {
                "url": endpoint_url,
                "headers": {
                    "Authorization": f"Bearer {mcp_token}",
                },
            }
        }
    }
    stdio_config = {
        "mcpServers": {
            "konoasset-plus": {
                "command": sys.executable or "python",
                "args": [bridge_script],
                "env": {
                    "KAP_MCP_URL": endpoint_url,
                    "KAP_MCP_TOKEN": mcp_token,
                },
            }
        }
    }
    rest_curl = (
        f'curl -H "Authorization: Bearer {mcp_token}" "{api_base}/assets?limit=20"'
    )
    out: Dict[str, Any] = {
        "streamableHttp": http_config,
        "stdioBridge": stdio_config,
        "restApiBase": api_base,
        "restCurl": rest_curl,
        "restEndpoints": list(REST_API_ENDPOINTS),
        "openapiSpec": build_openapi_spec(api_base, app_version=app_version),
        "aiPrompt": build_ai_integration_prompt(endpoint_url, api_base),
    }
    if local_full_token:
        out["localFullHttp"] = {
            "mcpServers": {
                "konoasset-plus-local-full": {
                    "url": endpoint_url,
                    "headers": {
                        "Authorization": f"Bearer {local_full_token}",
                    },
                }
            }
        }
        out["localFullRestCurl"] = (
            f'curl -H "Authorization: Bearer {local_full_token}" "{api_base}/assets?limit=20"'
        )
    return out
