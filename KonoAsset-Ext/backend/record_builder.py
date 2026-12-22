"""KonoAsset v3 レコード生成・タグ/共通素体マージの共通ヘルパー."""

from __future__ import annotations

import re
from typing import Any, Dict, List, Optional, Sequence
from urllib.parse import urlparse


_GENERIC_BOOTH_HOSTS = {"booth.pm", "www.booth.pm", "accounts.booth.pm"}
_BOOTH_ID_IN_URL_RE = re.compile(r"/(?:[a-z]{2}/)?items/(\d{4,12})(?:[/?#]|$)")


def normalize_booth_item_id(value: Any) -> Optional[int]:
    """boothItemId を int 型に統一する（空・不正値は None）."""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value if value > 0 else None
    s = str(value).strip()
    if s.isdigit():
        num = int(s)
        return num if num > 0 else None
    return None


def is_shop_subdomain_booth_url(url: str) -> bool:
    """https://<shop>.booth.pm/.../items/<id> のショップサブドメイン付きURLか判定する."""
    raw = str(url or "").strip()
    if not raw:
        return False
    parsed = urlparse(raw)
    host = (parsed.hostname or "").lower()
    if not host or host in _GENERIC_BOOTH_HOSTS or not host.endswith(".booth.pm"):
        return False
    return bool(_BOOTH_ID_IN_URL_RE.search(parsed.path or ""))


def normalize_booth_item_url(url: str, booth_item_id: Any = None) -> str:
    """BOOTH商品URLから ?query と #hash を除去して正規化する."""
    bid = normalize_booth_item_id(booth_item_id)
    raw = str(url or "").strip()
    if raw:
        raw = raw.split("?", 1)[0].split("#", 1)[0].strip()
        parsed = urlparse(raw)
        if parsed.scheme in ("http", "https") and parsed.netloc:
            host = (parsed.hostname or "").lower()
            if host == "booth.pm" or host.endswith(".booth.pm"):
                scheme = "https"
                clean_path = (parsed.path or "").rstrip("/")
                if not bid:
                    m = _BOOTH_ID_IN_URL_RE.search(clean_path)
                    if m:
                        bid = int(m.group(1))
                return f"{scheme}://{parsed.netloc}{clean_path}" if clean_path else (
                    f"https://booth.pm/ja/items/{bid}" if bid else ""
                )
            return raw
    if bid is not None:
        return f"https://booth.pm/ja/items/{bid}"
    return ""


def pick_preferred_booth_url(existing_url: str, incoming_url: str, booth_item_id: Any = None) -> str:
    """既存URLと新規URLを比較し、ショップサブドメイン付きURLを優先して返す."""
    ex = normalize_booth_item_url(existing_url, booth_item_id) if (existing_url or "").strip() else ""
    inc = normalize_booth_item_url(incoming_url, booth_item_id) if (incoming_url or "").strip() else ""
    ex_is_shop = is_shop_subdomain_booth_url(ex)
    inc_is_shop = is_shop_subdomain_booth_url(inc)
    if ex_is_shop and not inc_is_shop:
        return ex
    if inc_is_shop:
        return inc
    if inc:
        return inc
    if ex:
        return ex
    return normalize_booth_item_url("", booth_item_id)


def merge_asset_tags(
    base_tags: Sequence[str],
    *,
    extra_tags: Sequence[str] = (),
    auto_info: Optional[Dict[str, Any]] = None,
    expand_shared_bodies: bool = True,
    max_tags: int = 30,
) -> List[str]:
    """基本タグ・追加タグ・genre:/素体: 自動分類タグを重複なしでマージする."""
    merged: List[str] = []
    for raw in (*base_tags, *extra_tags):
        t = str(raw or "").strip()
        if t and t not in merged and len(merged) < max_tags:
            merged.append(t)
    if auto_info:
        for g in auto_info.get("genreChain", []):
            gtag = f"genre:{g}"
            if gtag not in merged:
                merged.append(gtag)
        if expand_shared_bodies:
            for stag in auto_info.get("sharedBodyTags", []):
                if stag not in merged:
                    merged.append(stag)
    return merged


def resolve_supported_avatars(
    auto_info: Optional[Dict[str, Any]],
    *,
    expand_shared_bodies: bool = True,
) -> List[str]:
    if not auto_info:
        return []
    raw_avatars = (
        auto_info.get("effectiveAvatars", [])
        if expand_shared_bodies
        else auto_info.get("detectedAvatars", [])
    )
    return sorted({str(a).strip() for a in raw_avatars if str(a).strip()})


def build_v3_asset_record(
    *,
    asset_id: str,
    asset_type: str,
    name: str,
    creator: str,
    category: str,
    tags: Sequence[str],
    memo: str,
    now_ms: int,
    image_filename: Optional[str] = None,
    booth_item_id: Any = None,
    supported_avatars: Sequence[str] = (),
    published_at: Optional[int] = None,
) -> Dict[str, Any]:
    """KonoAsset 純正 v3 JSON 形式のアセットレコードを構築する."""
    description: Dict[str, Any] = {
        "name": name,
        "creator": creator,
        "imageFilename": image_filename,
        "tags": list(tags),
        "memo": memo,
        "boothItemId": normalize_booth_item_id(booth_item_id),
        "dependencies": [],
        "createdAt": now_ms,
        "publishedAt": published_at,
    }
    if asset_type == "Avatar":
        return {"id": asset_id, "description": description}
    if asset_type == "AvatarWearable":
        return {
            "id": asset_id,
            "description": description,
            "category": category,
            "supportedAvatars": sorted(set(supported_avatars)),
        }
    return {
        "id": asset_id,
        "description": description,
        "category": category,
    }
