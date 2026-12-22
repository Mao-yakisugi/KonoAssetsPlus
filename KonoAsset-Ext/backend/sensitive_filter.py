"""R-18 / Sensitive content detection, box privacy, and external AI/API sanitization.

Core guarantees:
- Manual usage (MCP OFF): R-18 import is enabled by default (`config.r18_import_enabled = True`).
- When MCP is turned ON: AI/API R-18 access defaults to OFF (fail-safe) unless explicitly
  enabled for the current session (auto-resets on restart / MCP toggle) or saved persistently
  after strong warning confirmation, or via an explicitly enabled Local-LLM Full Token.
- Local file paths, file names, and archive/folder contents (such as .psd, .fbx, .unitypackage)
  are NEVER exposed in MCP or external REST API (`/api/v1/*`) responses.
"""

from __future__ import annotations

import re
from typing import Any, Dict, Iterable, List, Optional, Sequence, Set

R18_BOX_ID = "box-10"

DEFAULT_SENSITIVE_KEYWORDS: List[str] = [
    "r-18",
    "r18",
    "r-18g",
    "r18g",
    "18禁",
    "nsfw",
    "成人向け",
    "成年向け",
    "erotic",
    "hentai",
    "センシティブ",
]

# Regexes to strip any accidental local file paths or raw filenames (.psd/.fbx/.unitypackage/.zip etc.)
_WIN_PATH_RE = re.compile(r"[A-Za-z]:\\[^\s\"'<>|]+")
_UNIX_PATH_RE = re.compile(r"(?:^|\s)/(?:Users|home|mnt|var|tmp|opt)/[^\s\"'<>|]+")
_ASSET_FILE_EXT_RE = re.compile(
    r"\b[^\s/\\:\"']*?\.(?:psd|psb|clip|fbx|blend|unitypackage|zip|7z|rar|png|jpg|jpeg|webp|tga|wav|mp3|ogg)\b",
    re.IGNORECASE,
)


def normalize_keywords(keywords: Optional[Sequence[str]]) -> List[str]:
    if not keywords:
        return list(DEFAULT_SENSITIVE_KEYWORDS)
    out: List[str] = []
    seen: Set[str] = set()
    for raw in keywords:
        kw = str(raw or "").strip().lower()
        if kw and kw not in seen:
            seen.add(kw)
            out.append(kw)
    return out or list(DEFAULT_SENSITIVE_KEYWORDS)


def is_text_sensitive(texts: Iterable[str], keywords: Optional[Sequence[str]] = None) -> bool:
    kws = normalize_keywords(keywords)
    joined = " ".join(str(t or "") for t in texts).lower()
    if not joined.strip():
        return False
    for kw in kws:
        if not kw:
            continue
        if kw.isascii() and kw.isalnum():
            # Word-boundary-like check for short ASCII tokens such as r18 / nsfw
            if re.search(rf"(?<![a-z0-9]){re.escape(kw)}(?![a-z0-9])", joined):
                return True
        else:
            if kw in joined:
                return True
    return False


def is_asset_sensitive(
    asset: Dict[str, Any],
    *,
    extra: Optional[Dict[str, Any]] = None,
    box_ids: Optional[Iterable[str]] = None,
    ai_hidden_box_ids: Optional[Set[str]] = None,
    keywords: Optional[Sequence[str]] = None,
) -> bool:
    """Determine whether an asset must be treated as sensitive / R-18 for AI & external APIs."""
    ex = extra if extra is not None else (asset.get("extra") or {})
    override = str(ex.get("sensitive_override") or "").strip().lower()
    if override == "force_hide":
        return True
    if override == "force_allow":
        return False

    hidden_boxes = ai_hidden_box_ids if ai_hidden_box_ids is not None else {R18_BOX_ID}
    if box_ids:
        for bid in box_ids:
            if bid in hidden_boxes:
                return True

    if bool(ex.get("is_adult")):
        return True

    desc = asset.get("description") or {}
    tags = [str(t) for t in (desc.get("tags") or [])]
    texts = [
        str(desc.get("name") or ""),
        str(asset.get("category") or ""),
        " ".join(tags),
        str(desc.get("memo") or ""),
    ]
    return is_text_sensitive(texts, keywords=keywords)


def build_sensitive_context(
    db: Any,
    config: Any,
    assets: Optional[Sequence[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    """Build reusable box & sensitive lookup maps for a single request."""
    boxes = db.list_boxes() if hasattr(db, "list_boxes") else []
    ai_hidden_box_ids: Set[str] = {
        str(b["id"]) for b in boxes if bool(b.get("aiHidden") or b.get("ai_hidden"))
    }
    if not ai_hidden_box_ids:
        ai_hidden_box_ids = {R18_BOX_ID}
    asset_box_map: Dict[str, List[str]] = db.get_asset_box_map() if hasattr(db, "get_asset_box_map") else {}
    keywords = normalize_keywords(getattr(config, "sensitive_keywords", None))

    sensitive_ids: Set[str] = set()
    if assets is not None:
        for a in assets:
            aid = str(a.get("id") or "")
            if not aid:
                continue
            if is_asset_sensitive(
                a,
                box_ids=asset_box_map.get(aid, []),
                ai_hidden_box_ids=ai_hidden_box_ids,
                keywords=keywords,
            ):
                sensitive_ids.add(aid)

    return {
        "boxes": boxes,
        "aiHiddenBoxIds": ai_hidden_box_ids,
        "assetBoxMap": asset_box_map,
        "keywords": keywords,
        "sensitiveIds": sensitive_ids,
    }


def resolve_r18_access_policy(
    config: Any,
    *,
    session_override: bool = False,
    token_scope: str = "standard",
) -> bool:
    """Resolve whether an external MCP / REST API request may view/process R-18 items."""
    if token_scope == "local_full":
        return bool(getattr(config, "mcp_local_full_token_enabled", False))
    if bool(getattr(config, "mcp_r18_allow_persistent", False)):
        return True
    if bool(session_override):
        return True
    return False


def get_mcp_r18_mode(config: Any, *, session_override: bool = False) -> str:
    if bool(getattr(config, "mcp_r18_allow_persistent", False)):
        return "persistent"
    if bool(session_override):
        return "session"
    return "off"


def scrub_text_of_local_files(text: str) -> str:
    """Redact local filesystem paths and raw asset file names (e.g. .psd, .fbx, .unitypackage)."""
    if not text:
        return ""
    cleaned = _WIN_PATH_RE.sub("[local-path-redacted]", text)
    cleaned = _UNIX_PATH_RE.sub(" [local-path-redacted]", cleaned)
    cleaned = _ASSET_FILE_EXT_RE.sub("[file-redacted]", cleaned)
    return cleaned


def sanitize_asset_for_external(
    asset: Dict[str, Any],
    *,
    detailed: bool = False,
    box_ids: Optional[Sequence[str]] = None,
    ai_hidden_box_ids: Optional[Set[str]] = None,
    allow_sensitive: bool = False,
) -> Dict[str, Any]:
    """Return external AI/API-safe metadata only (never exposes local paths, filenames, or PSD contents)."""
    desc = asset.get("description") or {}
    extra = asset.get("extra") or {}
    hidden_boxes = ai_hidden_box_ids or {R18_BOX_ID}
    visible_boxes = [
        str(bid) for bid in (box_ids or [])
        if allow_sensitive or str(bid) not in hidden_boxes
    ]
    base: Dict[str, Any] = {
        "id": asset.get("id"),
        "assetType": asset.get("assetType") or "",
        "name": str(desc.get("name") or ""),
        "creator": str(desc.get("creator") or ""),
        "category": str(asset.get("category") or ""),
        "tags": [str(t) for t in (desc.get("tags") or [])],
        "supportedAvatars": [str(sv) for sv in (asset.get("supportedAvatars") or [])],
        "boothItemId": desc.get("boothItemId"),
        "boxIds": visible_boxes,
    }
    if not detailed:
        return base

    # Detailed view: still strictly strips imageFilename, file lists, local paths, PSD/archive contents
    booth_shop_url = str(extra.get("booth_shop_url") or "").strip()
    memo_clean = scrub_text_of_local_files(str(desc.get("memo") or ""))
    spec_notes_clean = scrub_text_of_local_files(str(extra.get("spec_notes") or ""))
    base.update(
        {
            "createdAt": desc.get("createdAt"),
            "boothShopUrl": booth_shop_url,
            "memo": memo_clean,
            "releaseDate": str(extra.get("release_date") or ""),
            "purchaseDate": str(extra.get("purchase_date") or ""),
            "manualFit": bool(extra.get("manual_fit", False)),
            "avatarCompatTags": [str(t) for t in (extra.get("avatar_compat_tags") or [])],
            "polygonCount": str(extra.get("polygon_count") or ""),
            "materialCount": str(extra.get("material_count") or ""),
            "specNotes": spec_notes_clean,
        }
    )
    return base


def sanitize_outfit_for_external(
    outfit: Dict[str, Any],
    *,
    sensitive_ids: Set[str],
    allow_sensitive: bool = False,
) -> Optional[Dict[str, Any]]:
    """Filter sensitive asset references out of outfits when in Safe mode."""
    if allow_sensitive:
        return dict(outfit)
    avatar_id = str(outfit.get("avatar_id") or "").strip()
    if avatar_id and avatar_id in sensitive_ids:
        return None
    raw_ids = [str(a).strip() for a in (outfit.get("asset_ids") or []) if str(a).strip()]
    visible_ids = [aid for aid in raw_ids if aid not in sensitive_ids]
    hidden_count = len(raw_ids) - len(visible_ids)
    # If outfit only contained sensitive items, hide the outfit completely
    if raw_ids and not visible_ids:
        return None
    out = dict(outfit)
    out["asset_ids"] = visible_ids
    out["notes"] = scrub_text_of_local_files(str(outfit.get("notes") or ""))
    if hidden_count > 0:
        out["hiddenSensitiveCount"] = hidden_count
    return out


def sanitize_credits_for_external(
    credits: Dict[str, Any],
    *,
    sensitive_ids: Set[str],
    allow_sensitive: bool = False,
) -> Dict[str, Any]:
    """Strip sensitive assets from generated outfit credits when in Safe mode."""
    if allow_sensitive:
        return dict(credits)
    out = dict(credits)
    if isinstance(out.get("items"), list):
        filtered_items = [
            it for it in out["items"]
            if str(it.get("assetId") or it.get("id") or "") not in sensitive_ids
        ]
        out["items"] = filtered_items
        out["count"] = len(filtered_items)
        # Rebuild plain text / markdown lines from filtered items to prevent leaking sensitive names
        lines: List[str] = []
        md_lines: List[str] = []
        for it in filtered_items:
            name = str(it.get("name") or "")
            creator = str(it.get("creator") or "")
            url = str(it.get("url") or "")
            line = f"{name} / {creator}" + (f" ({url})" if url else "")
            lines.append(line)
            md_lines.append(f"- [{name}]({url}) by {creator}" if url else f"- {name} by {creator}")
        if "text" in out:
            out["text"] = "\n".join(lines)
        if "markdown" in out:
            out["markdown"] = "\n".join(md_lines)
    return out
