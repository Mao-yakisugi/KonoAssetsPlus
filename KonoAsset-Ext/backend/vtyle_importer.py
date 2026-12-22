"""VTYLE Shop (https://shop.vtyle.com/) URL解析・メタ情報取得・KonoAsset登録."""

from __future__ import annotations
from .protection import registration

import html
import re
import time
import uuid
from typing import Any, Dict, List, Optional, Sequence, Tuple
from urllib.request import Request, urlopen

from .auto_categorizer import DEFAULT_CATEGORY_RULES, suggest_category_for_asset
from .download_importer import VTYLE_PRODUCT_URL_RE
from .hash_index import SidecarDB
from .kap_plus_helpers import normalize_item_meta
from .konoasset_store import ASSET_TYPE_FILES, KonoAssetStore
from .record_builder import build_v3_asset_record, merge_asset_tags, resolve_supported_avatars


OG_META_RE = re.compile(
    r'<meta[^>]+(?:property|name)=["\']([^"\']+)["\'][^>]+content=["\']([^"\']*)["\']',
    re.IGNORECASE,
)
TITLE_TAG_RE = re.compile(r"<title[^>]*>(.*?)</title>", re.IGNORECASE | re.DOTALL)


def parse_vtyle_urls(raw_text: str) -> List[Tuple[str, str]]:
    """複数行テキストから重複なしの (product_id, canonical_url) リストを抽出する."""
    seen: set[str] = set()
    results: List[Tuple[str, str]] = []
    for line in raw_text.splitlines():
        m = VTYLE_PRODUCT_URL_RE.search(line.strip())
        if not m:
            continue
        pid = m.group(1)
        if pid in seen:
            continue
        seen.add(pid)
        results.append((pid, f"https://shop.vtyle.com/products/{pid}"))
    return results


def fetch_vtyle_product_meta(product_id: str, timeout_sec: float = 10.0) -> Dict[str, Any]:
    """VTYLE Shop 商品ページのOGP/タイトルからメタ情報を取得する."""
    url = f"https://shop.vtyle.com/products/{product_id}?hl=ja"
    req = Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0 (compatible; KonoAssetExtBridge/0.5)",
            "Accept": "text/html,application/xhtml+xml",
        },
    )
    with urlopen(req, timeout=timeout_sec) as resp:
        raw_html = resp.read().decode("utf-8", errors="replace")

    metas: Dict[str, str] = {}
    for k, v in OG_META_RE.findall(raw_html):
        metas[k.lower()] = html.unescape(v).strip()

    title = metas.get("og:title") or ""
    if not title:
        tm = TITLE_TAG_RE.search(raw_html)
        if tm:
            title = html.unescape(tm.group(1)).strip()
    title = re.sub(r"\s*[-|]\s*VTYLE\s*Shop.*$", "", title, flags=re.IGNORECASE).strip()

    return {
        "productId": product_id,
        "url": f"https://shop.vtyle.com/products/{product_id}",
        "title": title or f"VTYLE Product {product_id}",
        "description": metas.get("og:description") or metas.get("description") or "",
        "thumbnailUrl": metas.get("og:image") or "",
        "creator": "VTYLE Shop",
    }


@registration
def register_vtyle_items_to_konoasset(
    db: SidecarDB,
    store: KonoAssetStore,
    items: Sequence[Dict[str, Any]],
    *,
    asset_type: str = "AvatarWearable",
    default_category: str = "",
    default_tags: Optional[Sequence[str]] = None,
    category_rules: Optional[Sequence[Dict[str, Any]]] = None,
    shared_body_groups: Optional[Sequence[Dict[str, Any]]] = None,
    allow_if_running: bool = False,
) -> Dict[str, Any]:
    """VTYLE Shop 商品をKonoAsset v3 JSONへ登録し、細かいジャンル＋共通素体(案A)を自動適用する."""
    if asset_type not in ASSET_TYPE_FILES:
        raise ValueError(f"Unknown assetType: {asset_type}")

    all_assets = store.list_all_assets()
    extras = db.list_asset_extras()
    existing_urls = {
        (extras.get(a["id"]) or {}).get("booth_shop_url", "").rstrip("/")
        for a in all_assets
    }
    known_avatars = [
        str(a.get("description", {}).get("name") or "").strip()
        for a in all_assets
        if a.get("assetType") == "Avatar"
    ]
    rules = category_rules if category_rules is not None else DEFAULT_CATEGORY_RULES
    clean_tags = [t.strip() for t in (default_tags or []) if isinstance(t, str) and t.strip()]

    raw = store.load_raw(asset_type)
    now_ms = int(time.time() * 1000)

    added: List[Dict[str, Any]] = []
    skipped: List[str] = []

    for item in items:
        url = str(item.get("url") or "").strip().split("?")[0].rstrip("/")
        pid = str(item.get("productId") or "").strip()
        if not url and pid:
            url = f"https://shop.vtyle.com/products/{pid}"
        if url and url in existing_urls:
            skipped.append(url)
            continue

        title = str(item.get("title") or f"VTYLE Product {pid}").strip()
        creator = str(item.get("creator") or "VTYLE Shop").strip()
        extra_tags = [str(t).strip() for t in (item.get("tags") or []) if str(t).strip()]

        pseudo = {
            "id": "",
            "assetType": asset_type,
            "category": str(item.get("categoryHint") or ""),
            "description": {
                "name": title,
                "creator": creator,
                "tags": extra_tags,
                "memo": str(item.get("description") or url),
            },
        }
        auto_info = suggest_category_for_asset(
            pseudo,
            store.data_dir,
            rules,
            known_avatars=known_avatars,
            shared_body_groups=shared_body_groups,
        )

        category = (default_category or auto_info.get("suggestedCategory") or "").strip()
        merged_tags = merge_asset_tags(
            ["shop:VTYLE"],
            extra_tags=clean_tags,
            auto_info=auto_info,
            expand_shared_bodies=True,
        )
        detected_avatars = resolve_supported_avatars(auto_info, expand_shared_bodies=True)

        new_id = str(uuid.uuid4())
        record = build_v3_asset_record(
            asset_id=new_id,
            asset_type=asset_type,
            name=title,
            creator=creator,
            category=category,
            tags=merged_tags,
            memo=f"VTYLE: {url}" if url else "VTYLE Shop",
            now_ms=now_ms,
            supported_avatars=detected_avatars,
        )

        raw.setdefault("data", []).append(record)
        store.prepare_directory(new_id)
        norm_meta = normalize_item_meta(
            item.get("meta"),
            fallback_source="vtyle",
            fallback_price=item.get("price"),
        )
        added.append(
            {
                "id": new_id,
                "url": url,
                "name": title,
                "category": category,
                "genreChain": auto_info.get("genreChain", []),
                "detectedAvatars": auto_info.get("effectiveAvatars", []),
                "meta": norm_meta,
            }
        )
        if url:
            existing_urls.add(url)

    backup_info = None
    if added:
        backup_info = store.save_raw_atomic(
            asset_type=asset_type,
            payload=raw,
            reason="vtyle_register",
            allow_if_running=allow_if_running,
            create_backup=True,
        )
        for entry in added:
            extra_patch: Dict[str, Any] = {}
            if entry["url"]:
                extra_patch["booth_shop_url"] = entry["url"]
            if entry.get("meta") is not None:
                extra_patch["meta"] = entry["meta"]
            if extra_patch:
                db.upsert_asset_extra(entry["id"], extra_patch)

    return {
        "registeredCount": len(added),
        "skippedExistingCount": len(skipped),
        "added": added,
        "skippedUrls": skipped,
        "backup": backup_info,
    }
