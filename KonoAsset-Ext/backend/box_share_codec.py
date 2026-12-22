"""Version-independent, offline-first box sharing codec (Discord-friendly).

Design goals:
- Zero external servers required: self-contained compressed codes (`KAPB:...`)
  and portable JSON files work forever without link rot.
- Forward & backward compatibility across KonoAssets+ versions:
  - Unknown fields are ignored instead of rejected.
  - Missing fields fall back to safe defaults.
  - Supports compact codes (`KAPB:...`), legacy/future JSON payloads,
    plain shared text, and raw BOOTH URL lists transparently.
- Security:
  - Never includes asset binary files or local file paths.
  - Guards against decompression bombs (bounded compressed & inflated sizes).
  - Strips non-HTTP(S) URL schemes.
"""

from __future__ import annotations

import base64
import json
import re
import zlib
from typing import Any, Dict, List, Optional, Tuple


SHARE_SCHEMA_ID = "konoasset-box"
LEGACY_FORMAT_ID = "konoasset-plus-box-share-v1"
SHARE_CODE_PREFIX = "KAPB:"
DISCORD_MESSAGE_LIMIT = 2000

MAX_CODE_ENCODED_CHARS = 256 * 1024  # 256 KB encoded cap
MAX_DECOMPRESSED_BYTES = 2 * 1024 * 1024  # 2 MB inflated cap (anti-zip-bomb)
MAX_SHARED_ITEMS = 500

_BOOTH_URL_RE = re.compile(
    r"https?://(?:[a-zA-Z0-9-]+\.)?booth\.pm/(?:[a-zA-Z-]+/)?items/(\d+)(?:[^\s)\]】」>\"']*)?",
    re.IGNORECASE,
)
_SHARE_CODE_RE = re.compile(r"KAPB\d*:([A-Za-z0-9_-]{8,})")
_MD_LINK_RE = re.compile(r"\[([^\]]+)\]\((https?://[^)\s]+)\)")


def _safe_http_url(url: Any) -> str:
    raw = str(url or "").strip()
    if not raw:
        return ""
    low = raw.lower()
    if low.startswith("https://") or low.startswith("http://"):
        return raw[:512]
    return ""


def _parse_booth_id(value: Any, booth_url: str = "") -> Optional[int]:
    if value is not None and not isinstance(value, bool):
        s = str(value).strip()
        if s.isdigit():
            val = int(s)
            if val > 0:
                return val
    if booth_url:
        m = _BOOTH_URL_RE.search(booth_url)
        if m:
            return int(m.group(1))
    return None


def _clean_str_list(raw: Any, *, max_items: int = 40, max_len: int = 64) -> List[str]:
    if not isinstance(raw, list):
        return []
    out: List[str] = []
    seen = set()
    for x in raw:
        s = str(x or "").strip()[:max_len]
        if not s or s in seen:
            continue
        seen.add(s)
        out.append(s)
        if len(out) >= max_items:
            break
    return out


def normalize_shared_item(raw: Any) -> Optional[Dict[str, Any]]:
    """Normalize a single shared item from full JSON, compact keys, or integer BOOTH ID."""
    if isinstance(raw, int) and not isinstance(raw, bool) and raw > 0:
        return {
            "name": f"BOOTH #{raw}",
            "creator": "",
            "assetType": "",
            "category": "",
            "boothItemId": raw,
            "boothUrl": f"https://booth.pm/ja/items/{raw}",
            "boothShopUrl": "",
            "tags": [],
            "supportedAvatars": [],
            "memo": "",
        }
    if isinstance(raw, str):
        s = raw.strip()
        if s.isdigit():
            bid = int(s)
            return normalize_shared_item(bid)
        m = _BOOTH_URL_RE.search(s)
        if m:
            bid = int(m.group(1))
            return {
                "name": f"BOOTH #{bid}",
                "creator": "",
                "assetType": "",
                "category": "",
                "boothItemId": bid,
                "boothUrl": _safe_http_url(m.group(0)) or f"https://booth.pm/ja/items/{bid}",
                "boothShopUrl": "",
                "tags": [],
                "supportedAvatars": [],
                "memo": "",
            }
        return None
    if not isinstance(raw, dict):
        return None

    # Support both full field names and compact/alias keys for version independence
    booth_url = _safe_http_url(
        raw.get("boothUrl") or raw.get("booth_url") or raw.get("url") or raw.get("u")
    )
    booth_id = _parse_booth_id(
        raw.get("boothItemId")
        if raw.get("boothItemId") is not None
        else (raw.get("booth_id") if raw.get("booth_id") is not None else raw.get("b")),
        booth_url=booth_url,
    )
    if not booth_url and booth_id is not None:
        booth_url = f"https://booth.pm/ja/items/{booth_id}"

    name = str(raw.get("name") or raw.get("title") or raw.get("n") or "").strip()[:120]
    if not name and booth_id is not None:
        name = f"BOOTH #{booth_id}"
    if not name and not booth_url:
        return None
    if not name:
        name = booth_url[:80]

    creator = str(raw.get("creator") or raw.get("author") or raw.get("c") or "").strip()[:80]
    asset_type = str(raw.get("assetType") or raw.get("type") or raw.get("t") or "").strip()[:40]
    category = str(raw.get("category") or raw.get("k") or "").strip()[:60]
    shop_url = _safe_http_url(
        raw.get("boothShopUrl") or raw.get("shopUrl") or raw.get("s")
    )
    tags = _clean_str_list(raw.get("tags") if "tags" in raw else raw.get("g"))
    supported_avatars = _clean_str_list(
        raw.get("supportedAvatars")
        if "supportedAvatars" in raw
        else (raw.get("avatars") if "avatars" in raw else raw.get("v"))
    )
    memo = str(raw.get("memo") or raw.get("m") or "").strip()[:500]

    return {
        "name": name,
        "creator": creator,
        "assetType": asset_type,
        "category": category,
        "boothItemId": booth_id,
        "boothUrl": booth_url,
        "boothShopUrl": shop_url,
        "tags": tags,
        "supportedAvatars": supported_avatars,
        "memo": memo,
    }


def _dedup_items(raw_items: List[Any]) -> List[Dict[str, Any]]:
    items: List[Dict[str, Any]] = []
    seen = set()
    for raw in raw_items:
        norm = normalize_shared_item(raw)
        if not norm:
            continue
        key = (
            norm["boothItemId"],
            norm["name"].lower() if norm["boothItemId"] is None else "",
            norm["creator"].lower() if norm["boothItemId"] is None else "",
            norm["boothUrl"].lower() if norm["boothItemId"] is None else "",
        )
        if key in seen:
            continue
        seen.add(key)
        items.append(norm)
        if len(items) >= MAX_SHARED_ITEMS:
            break
    return items


def _deflate_raw(data: bytes) -> bytes:
    comp = zlib.compressobj(level=9, method=zlib.DEFLATED, wbits=-15)
    return comp.compress(data) + comp.flush()


def _inflate_bounded(data: bytes) -> bytes:
    """Decompress raw-deflate, zlib, or gzip payload safely with an upper byte limit."""
    last_err: Optional[Exception] = None
    for wbits in (-15, 15, 31):
        try:
            decomp = zlib.decompressobj(wbits)
            out = decomp.decompress(data, MAX_DECOMPRESSED_BYTES + 1)
            if len(out) > MAX_DECOMPRESSED_BYTES or decomp.unconsumed_tail:
                raise ValueError("共有コードの展開サイズが上限を超えています")
            tail = decomp.flush()
            if len(out) + len(tail) > MAX_DECOMPRESSED_BYTES:
                raise ValueError("共有コードの展開サイズが上限を超えています")
            return out + tail
        except zlib.error as exc:
            last_err = exc
    raise ValueError(f"共有コードの復号に失敗しました: {last_err}")


def encode_compact_share_code(
    *,
    box_name: str,
    box_icon: str = "",
    items: List[Dict[str, Any]],
    is_r18: bool = False,
    compact_ids_only: bool = False,
) -> str:
    """Encode box share metadata into an offline, version-independent `KAPB:` code.

    - Standard mode (`compact_ids_only=False`): omits empty fields and canonical
      BOOTH URLs (reconstructed from integer `b`), keeping names/creators/tags.
    - Ultra-short mode (`compact_ids_only=True`): packs BOOTH-backed items as a
      plain integer list `ids`, shrinking dozens of items into a short 1-line
      Discord code while keeping non-BOOTH items in `a`.
    """
    wire: Dict[str, Any] = {
        "n": str(box_name or "共有ボックス").strip()[:40] or "共有ボックス",
    }
    icon = str(box_icon or "").strip()[:8]
    if icon:
        wire["i"] = icon
    if is_r18:
        wire["r"] = 1

    booth_only_ids: List[int] = []
    compact_entries: List[Dict[str, Any]] = []

    for raw_it in items[:MAX_SHARED_ITEMS]:
        it = normalize_shared_item(raw_it)
        if not it:
            continue
        bid = it["boothItemId"]
        if compact_ids_only and bid is not None:
            if bid not in booth_only_ids:
                booth_only_ids.append(bid)
            continue

        entry: Dict[str, Any] = {}
        if bid is not None:
            entry["b"] = bid
        # Omit placeholder name if it was auto-generated from BOOTH ID
        if it["name"] and it["name"] != (f"BOOTH #{bid}" if bid is not None else ""):
            entry["n"] = it["name"]
        if it["creator"]:
            entry["c"] = it["creator"]
        if not compact_ids_only:
            if it["assetType"]:
                entry["t"] = it["assetType"]
            if it["category"]:
                entry["k"] = it["category"]
            if it["tags"]:
                entry["g"] = it["tags"]
            if it["supportedAvatars"]:
                entry["v"] = it["supportedAvatars"]
            if it["memo"]:
                entry["m"] = it["memo"]
        # Store URL only when it is not derivable from canonical BOOTH item ID
        canonical_booth = f"https://booth.pm/ja/items/{bid}" if bid is not None else ""
        if it["boothUrl"] and it["boothUrl"] != canonical_booth:
            entry["u"] = it["boothUrl"]
        if entry:
            compact_entries.append(entry)

    if booth_only_ids:
        wire["ids"] = booth_only_ids
    if compact_entries:
        wire["a"] = compact_entries

    raw_bytes = json.dumps(wire, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    compressed = _deflate_raw(raw_bytes)
    token = base64.urlsafe_b64encode(compressed).decode("ascii").rstrip("=")
    return f"{SHARE_CODE_PREFIX}{token}"


def decode_compact_share_code(text: str) -> Dict[str, Any]:
    """Extract and decode a `KAPB:...` code from arbitrary pasted text (e.g. Discord)."""
    m = _SHARE_CODE_RE.search(str(text or ""))
    if not m:
        raise ValueError("KAPB共有コードが見つかりませんでした")
    b64 = m.group(1)
    if len(b64) > MAX_CODE_ENCODED_CHARS:
        raise ValueError("共有コードが長すぎます")
    pad = "=" * (-len(b64) % 4)
    try:
        compressed = base64.urlsafe_b64decode(b64 + pad)
    except Exception as exc:
        raise ValueError(f"共有コードのBase64形式が不正です: {exc}") from exc

    inflated = _inflate_bounded(compressed)
    try:
        obj = json.loads(inflated.decode("utf-8"))
    except Exception as exc:
        raise ValueError(f"共有コード内のJSON解析に失敗しました: {exc}") from exc
    if not isinstance(obj, dict):
        raise ValueError("共有コードのデータ形式が不正です")
    return normalize_box_share_payload(obj)


def normalize_box_share_payload(obj: Any) -> Dict[str, Any]:
    """Normalize any version/variant of a box-share object into canonical structure.

    Accepts:
    - Standard v1/future JSON (`{"box": {...}, "items": [...]}`)
    - Compact wire object (`{"n": "...", "i": "...", "ids": [...], "a": [...]}`)
    - Plain list of items / BOOTH IDs (`[...]`)
    Ignores any unknown future fields safely.
    """
    box_name = "共有ボックス"
    box_icon = ""
    is_r18 = False
    ai_hidden = False
    raw_items: List[Any] = []

    if isinstance(obj, list):
        raw_items = obj
    elif isinstance(obj, dict):
        box_meta = obj.get("box") if isinstance(obj.get("box"), dict) else {}
        box_name = (
            str(
                box_meta.get("name")
                or obj.get("boxName")
                or obj.get("name")
                or obj.get("n")
                or box_name
            ).strip()[:40]
            or "共有ボックス"
        )
        box_icon = (
            str(
                box_meta.get("icon")
                or obj.get("boxIcon")
                or obj.get("icon")
                or obj.get("i")
                or ""
            ).strip()[:8]
        )
        is_r18 = bool(box_meta.get("isR18") or obj.get("isR18") or obj.get("r"))
        ai_hidden = bool(box_meta.get("aiHidden") or obj.get("aiHidden") or is_r18)

        # Combine BOOTH ID shorthand array (`ids`) and object array (`items` / `assets` / `a`)
        if isinstance(obj.get("ids"), list):
            raw_items.extend(obj["ids"])
        for key in ("items", "assets", "a"):
            if isinstance(obj.get(key), list):
                raw_items.extend(obj[key])
    else:
        raise ValueError("共有データの形式が正しくありません")

    items = _dedup_items(raw_items)
    return {
        "schema": SHARE_SCHEMA_ID,
        "format": LEGACY_FORMAT_ID,
        "version": 1,
        "includesAssetFiles": False,
        "box": {
            "name": box_name,
            "icon": box_icon,
            "isR18": is_r18,
            "aiHidden": ai_hidden,
        },
        "itemCount": len(items),
        "items": items,
    }


def build_discord_share_message(
    *,
    box_name: str,
    box_icon: str,
    item_count: int,
    share_code: str,
    compact_ids_only: bool = False,
) -> Dict[str, Any]:
    """Build a ready-to-paste Discord message containing the compact share code."""
    mode_label = "超短縮・BOOTH ID" if compact_ids_only else "標準・詳細入り"
    prefix = f"{box_icon} " if box_icon else ""
    header = f"{prefix}{box_name}（{item_count}件・{mode_label}・本体データなし）"
    msg = f"{header}\n{share_code}"
    return {
        "discordMessage": msg,
        "codeLength": len(share_code),
        "messageLength": len(msg),
        "discordFits": len(msg) <= DISCORD_MESSAGE_LIMIT,
        "discordLimit": DISCORD_MESSAGE_LIMIT,
    }


def parse_shared_box_input(
    raw_payload: Any = None,
    raw_text: str = "",
) -> Tuple[Dict[str, Any], str]:
    """Auto-detect and parse any supported shared-box input.

    Returns `(normalized_payload, source_kind)` where `source_kind` is one of:
    - `"code"`: compact `KAPB:...` code (standalone or inside a Discord message)
    - `"json"`: JSON payload (v1, future versions, compact JSON, or item array)
    - `"text"`: human-readable shareText / Discord list / Markdown / BOOTH URLs
    """
    if isinstance(raw_payload, (dict, list)):
        normalized = normalize_box_share_payload(raw_payload)
        if normalized["items"]:
            return normalized, "json"
        if isinstance(raw_payload, dict) and isinstance(
            raw_payload.get("items") or raw_payload.get("a") or raw_payload.get("ids"),
            list,
        ):
            return normalized, "json"

    text = str(raw_text or "").strip()
    if not text:
        raise ValueError(
            "共有コード（KAPB:...）、共有JSON、または共有テキスト（BOOTH URL一覧）を入力してください"
        )

    # 1) Compact KAPB:... code anywhere inside pasted text (e.g. Discord message)
    if _SHARE_CODE_RE.search(text):
        normalized = decode_compact_share_code(text)
        return normalized, "code"

    # 2) JSON object or JSON array (strip optional markdown ```json fences)
    json_candidate = text
    if json_candidate.startswith("```"):
        fenced = re.sub(r"^```[a-zA-Z0-9_-]*\s*", "", json_candidate)
        fenced = re.sub(r"\s*```$", "", fenced).strip()
        if fenced:
            json_candidate = fenced
    if json_candidate.startswith("{") or json_candidate.startswith("["):
        try:
            parsed = json.loads(json_candidate)
        except json.JSONDecodeError as exc:
            raise ValueError(f"共有JSONの形式が正しくありません: {exc}") from exc
        if isinstance(parsed, (dict, list)):
            normalized = normalize_box_share_payload(parsed)
            if normalized["items"] or (
                isinstance(parsed, dict)
                and any(isinstance(parsed.get(k), list) for k in ("items", "assets", "a", "ids"))
            ):
                return normalized, "json"

    # 3) Fallback: human-readable shared text / Discord list / Markdown / BOOTH URLs
    lines = [ln.strip() for ln in text.splitlines() if ln.strip()]
    box_name = "共有ボックス"
    box_icon = ""
    items: List[Dict[str, Any]] = []
    seen_keys = set()

    if lines:
        first = lines[0]
        if not _BOOTH_URL_RE.search(first) and not re.match(
            r"^(?:\d+[\.\)\:]|[-*・•])\s+", first
        ):
            header = re.sub(r"[（(]\s*\d+\s*件.*$", "", first).strip()
            if header:
                parts = header.split(None, 1)
                if len(parts) == 2 and len(parts[0]) <= 4 and not parts[0].isascii():
                    box_icon = parts[0]
                    box_name = parts[1].strip()[:40] or box_name
                else:
                    box_name = header[:40]
            lines = lines[1:]

    for ln in lines:
        # Support Markdown links like [Item Name](https://booth.pm/ja/items/12345)
        md_matches = list(_MD_LINK_RE.finditer(ln))
        if md_matches:
            for mm in md_matches:
                md_title = mm.group(1).strip()
                md_url = _safe_http_url(mm.group(2))
                bid = _parse_booth_id(None, md_url)
                if bid is None and not md_url:
                    continue
                dedup_key = (bid, md_title.lower(), "")
                if dedup_key in seen_keys:
                    continue
                seen_keys.add(dedup_key)
                items.append(
                    {
                        "name": (md_title or f"BOOTH #{bid}")[:120],
                        "creator": "",
                        "assetType": "",
                        "category": "",
                        "boothItemId": bid,
                        "boothUrl": md_url or (f"https://booth.pm/ja/items/{bid}" if bid else ""),
                        "boothShopUrl": "",
                        "tags": [],
                        "supportedAvatars": [],
                        "memo": "",
                    }
                )
            continue

        url_matches = list(_BOOTH_URL_RE.finditer(ln))
        if len(url_matches) > 1:
            for um in url_matches:
                bid = int(um.group(1))
                burl = _safe_http_url(um.group(0).rstrip(".,;)]】」>"))
                dedup_key = (bid, "", "")
                if dedup_key in seen_keys:
                    continue
                seen_keys.add(dedup_key)
                items.append(
                    {
                        "name": f"BOOTH #{bid}",
                        "creator": "",
                        "assetType": "",
                        "category": "",
                        "boothItemId": bid,
                        "boothUrl": burl or f"https://booth.pm/ja/items/{bid}",
                        "boothShopUrl": "",
                        "tags": [],
                        "supportedAvatars": [],
                        "memo": "",
                    }
                )
            continue

        m_url = url_matches[0] if url_matches else None
        booth_url = _safe_http_url(m_url.group(0).rstrip(".,;)]】」>")) if m_url else ""
        booth_id = int(m_url.group(1)) if m_url else None
        body = _BOOTH_URL_RE.sub("", ln).strip()
        body = re.sub(r"^(?:\d+[\.\)\:]|[-*・•])\s*", "", body).strip()
        body = body.strip("[]()（）-ー:： ")
        name = ""
        creator = ""
        if " / " in body:
            n_part, c_part = body.rsplit(" / ", 1)
            name = n_part.strip()
            creator = c_part.strip()
        elif body:
            name = body
        elif booth_id is not None:
            name = f"BOOTH #{booth_id}"
        else:
            continue

        dedup_key = (booth_id, name.lower(), creator.lower())
        if dedup_key in seen_keys:
            continue
        seen_keys.add(dedup_key)
        items.append(
            {
                "name": name[:120],
                "creator": creator[:80],
                "assetType": "",
                "category": "",
                "boothItemId": booth_id,
                "boothUrl": booth_url or (f"https://booth.pm/ja/items/{booth_id}" if booth_id else ""),
                "boothShopUrl": "",
                "tags": [],
                "supportedAvatars": [],
                "memo": "",
            }
        )

    if not items:
        raise ValueError(
            "有効な共有コード（KAPB:...）、共有JSON、またはBOOTH URL付きリストが見つかりませんでした"
        )

    return (
        {
            "schema": SHARE_SCHEMA_ID,
            "format": LEGACY_FORMAT_ID,
            "version": 1,
            "includesAssetFiles": False,
            "box": {"name": box_name, "icon": box_icon, "isR18": False, "aiHidden": False},
            "itemCount": len(items),
            "items": items[:MAX_SHARED_ITEMS],
        },
        "text",
    )
