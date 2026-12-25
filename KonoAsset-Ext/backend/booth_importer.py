"""BOOTH URL 一括取り込み・巡回リスト管理・KonoAssetメタデータ登録."""

from __future__ import annotations
from .protection import registration

import json
import re
import time
import uuid
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple
from urllib.error import HTTPError, URLError
from urllib.parse import urlparse
from urllib.request import Request, urlopen

from .auto_categorizer import DEFAULT_CATEGORY_RULES, suggest_category_for_asset
from .hash_index import SidecarDB
from .kap_plus_helpers import normalize_item_meta
from .konoasset_store import ASSET_TYPE_FILES, KonoAssetRunningError, KonoAssetStore
from .record_builder import (
    build_v3_asset_record,
    is_shop_subdomain_booth_url,
    merge_asset_tags,
    normalize_booth_item_id,
    normalize_booth_item_url,
    pick_preferred_booth_url,
    resolve_supported_avatars,
)

MAX_THUMBNAIL_BYTES = 10 * 1024 * 1024  # 10 MiB


BOOTH_ITEM_URL_RE = re.compile(
    r"(?:https?://(?:[a-zA-Z0-9-]+\.)?booth\.pm/(?:[a-z]{2}/)?items/|^\s*)(\d{4,12})(?:[/?#\s]|$)"
)


def parse_booth_urls(raw_text: str) -> List[Tuple[int, str]]:
    """複数行のURLやIDテキストから重複なしの (booth_item_id, canonical_url) リストを抽出する."""
    seen: set[int] = set()
    results: List[Tuple[int, str]] = []
    for line in raw_text.splitlines():
        line = line.strip()
        if not line:
            continue
        m = BOOTH_ITEM_URL_RE.search(line)
        if not m:
            continue
        item_id = int(m.group(1))
        if item_id in seen:
            continue
        seen.add(item_id)
        canonical = normalize_booth_item_url(line, item_id) if line.startswith("http") else f"https://booth.pm/ja/items/{item_id}"
        results.append((item_id, canonical))
    return results


def fetch_booth_item_json(booth_item_id: int, timeout_sec: float = 10.0) -> Dict[str, Any]:
    """BOOTH公開JSON APIから商品メタ情報を取得する."""
    url = f"https://booth.pm/ja/items/{booth_item_id}.json"
    req = Request(
        url,
        headers={
            "User-Agent": "KonoAssetExtBridge/0.2 (+local-companion)",
            "Accept": "application/json",
        },
    )
    with urlopen(req, timeout=timeout_sec) as resp:
        data = json.loads(resp.read().decode("utf-8"))

    images = data.get("images") or []
    thumb = ""
    if images and isinstance(images[0], dict):
        thumb = str(images[0].get("resized") or images[0].get("original") or "")

    shop = data.get("shop") or {}
    shop_url = str(shop.get("url") or "").rstrip("/")
    canonical_shop_url = (
        f"{shop_url}/items/{booth_item_id}"
        if shop_url.startswith("http")
        else f"https://booth.pm/ja/items/{booth_item_id}"
    )
    category = data.get("category") or {}
    raw_tags = data.get("tags") or []
    tags: List[str] = []
    for t in raw_tags:
        if isinstance(t, dict) and t.get("name"):
            tags.append(str(t["name"]).strip())
        elif isinstance(t, str) and t.strip():
            tags.append(t.strip())

    description_text = str(data.get("description") or "").strip()
    is_adult = bool(data.get("is_adult", False))
    return {
        "booth_item_id": booth_item_id,
        "title": str(data.get("name") or "").strip(),
        "creator": str(shop.get("name") or "").strip(),
        "category_hint": str(category.get("name") or "").strip(),
        "price": str(data.get("price") or "").strip(),
        "thumbnail_url": thumb,
        "shop_item_url": canonical_shop_url,
        "tags": tags,
        "description": description_text,
        "is_adult": is_adult,
    }


def download_thumbnail_to_images(
    thumbnail_url: str,
    data_dir: Path,
    timeout_sec: float = 10.0,
    max_bytes: int = MAX_THUMBNAIL_BYTES,
) -> Optional[str]:
    """BOOTH等のサムネイル画像を KonoAsset の images/ フォルダへ保存し、ファイル名を返す（HTTPSのみ・10MB上限）."""
    url = (thumbnail_url or "").strip()
    parsed = urlparse(url)
    if parsed.scheme.lower() != "https" or not parsed.netloc:
        return None
    try:
        req = Request(
            url,
            headers={
                "User-Agent": "Mozilla/5.0 (compatible; KonoAssetExt/1.0)",
                "Accept": "image/*,*/*;q=0.8",
            },
        )
        with urlopen(req, timeout=timeout_sec) as resp:
            content_type = (resp.headers.get("Content-Type") or "").lower()
            cl_header = resp.headers.get("Content-Length")
            if cl_header and cl_header.isdigit() and int(cl_header) > max_bytes:
                return None
            img_bytes = resp.read(max_bytes + 1)
        if not img_bytes or len(img_bytes) < 128 or len(img_bytes) > max_bytes:
            return None

        ext = Path(urlparse(url).path).suffix.lower()
        if ext not in (".jpg", ".jpeg", ".png", ".webp", ".gif"):
            if "png" in content_type:
                ext = ".png"
            elif "webp" in content_type:
                ext = ".webp"
            elif "gif" in content_type:
                ext = ".gif"
            else:
                ext = ".jpg"

        images_dir = data_dir / "images"
        images_dir.mkdir(parents=True, exist_ok=True)
        filename = f"{uuid.uuid4()}{ext}"
        path = images_dir / filename
        with path.open("xb") as output:
            try:
                output.write(img_bytes)
                output.flush()
            except OSError:
                output.close()
                path.unlink(missing_ok=True)
                raise
        return filename
    except (HTTPError, URLError, TimeoutError, OSError, ValueError):
        return None


def enrich_crawl_list_with_konoasset(
    items: List[Dict[str, Any]],
    store: KonoAssetStore,
) -> List[Dict[str, Any]]:
    """巡回リストの各項目にKonoAsset登録済みかどうかのフラグを付与する."""
    existing_by_booth: Dict[int, Dict[str, Any]] = {}
    for asset in store.list_all_assets():
        bid = asset.get("description", {}).get("boothItemId")
        if isinstance(bid, int):
            existing_by_booth[bid] = asset

    enriched: List[Dict[str, Any]] = []
    for item in items:
        row = dict(item)
        match = existing_by_booth.get(item["booth_item_id"])
        row["alreadyInKonoAsset"] = match is not None
        row["existingAssetId"] = match["id"] if match else None
        row["existingAssetName"] = match.get("description", {}).get("name") if match else None
        enriched.append(row)
    return enriched


def fetch_crawl_items_meta(
    db: SidecarDB,
    booth_item_ids: Optional[Sequence[int]] = None,
    delay_sec: float = 0.6,
    fetcher: Callable[[int], Dict[str, Any]] = fetch_booth_item_json,
) -> Dict[str, Any]:
    """巡回リストの未取得項目をレート制限付きで一括メタ取得する."""
    all_items = db.list_booth_crawl_items()
    if booth_item_ids is not None:
        id_set = set(booth_item_ids)
        targets = [i for i in all_items if i["booth_item_id"] in id_set]
    else:
        targets = [i for i in all_items if i["status"] in ("queued", "error")]

    fetched = 0
    errors = 0
    results: List[Dict[str, Any]] = []

    for idx, item in enumerate(targets):
        bid = item["booth_item_id"]
        if idx > 0 and delay_sec > 0:
            time.sleep(delay_sec)
        try:
            meta = fetcher(bid)
            shop_item_url = normalize_booth_item_url(meta.get("shop_item_url") or "", bid) if meta.get("shop_item_url") else None
            updated = db.update_booth_crawl_meta(
                bid,
                title=meta.get("title", ""),
                creator=meta.get("creator", ""),
                category_hint=meta.get("category_hint", ""),
                price=meta.get("price", ""),
                thumbnail_url=meta.get("thumbnail_url", ""),
                status="fetched",
                error_message="",
                url=shop_item_url,
                is_adult=bool(meta.get("is_adult", False)),
            )
            fetched += 1
            if updated:
                results.append(updated)
        except (HTTPError, URLError, TimeoutError, ValueError, json.JSONDecodeError) as exc:
            updated = db.update_booth_crawl_meta(
                bid,
                title=item.get("title", ""),
                creator=item.get("creator", ""),
                category_hint=item.get("category_hint", ""),
                price=item.get("price", ""),
                thumbnail_url=item.get("thumbnail_url", ""),
                status="error",
                error_message=str(exc),
            )
            errors += 1
            if updated:
                results.append(updated)

    return {
        "processedCount": len(targets),
        "fetchedCount": fetched,
        "errorCount": errors,
        "items": results,
    }


@registration
def register_booth_items_to_konoasset(
    db: SidecarDB,
    store: KonoAssetStore,
    booth_item_ids: Sequence[int],
    asset_type: str = "AvatarWearable",
    default_category: str = "",
    default_tags: Optional[Sequence[str]] = None,
    skip_existing: bool = True,
    allow_if_running: bool = False,
    category_rules: Optional[Sequence[Dict[str, Any]]] = None,
    auto_categorize: bool = True,
    shared_body_groups: Optional[Sequence[Dict[str, Any]]] = None,
    expand_shared_bodies: bool = True,
    descriptions_by_bid: Optional[Dict[int, str]] = None,
    meta_by_bid: Optional[Dict[int, Dict[str, Any]]] = None,
    licenses_by_bid: Optional[Dict[int, Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    """巡回リストの選択項目をKonoAssetの純正v3 JSONへ一括登録する（細かいジャンル自動分類対応）."""
    if asset_type not in ASSET_TYPE_FILES:
        raise ValueError(f"Unknown assetType: {asset_type}")

    crawl_map = {i["booth_item_id"]: i for i in db.list_booth_crawl_items()}
    all_assets = store.list_all_assets()
    existing_booth_ids = {
        a.get("description", {}).get("boothItemId")
        for a in all_assets
        if isinstance(a.get("description", {}).get("boothItemId"), int)
    }
    known_avatars = [
        str(a.get("description", {}).get("name") or "").strip()
        for a in all_assets
        if a.get("assetType") == "Avatar"
    ]
    rules = category_rules if category_rules is not None else DEFAULT_CATEGORY_RULES

    raw = store.load_raw(asset_type)
    clean_tags = [t.strip() for t in (default_tags or []) if isinstance(t, str) and t.strip()]
    now_ms = int(time.time() * 1000)

    added: List[Dict[str, Any]] = []
    skipped: List[int] = []

    for bid in booth_item_ids:
        item = crawl_map.get(bid)
        if not item:
            continue
        if skip_existing and bid in existing_booth_ids:
            if item.get("status") == "pending":
                db.update_booth_crawl_status(bid, "registered")
            skipped.append(bid)
            continue

        new_id = str(uuid.uuid4())
        name = (item.get("title") or f"BOOTH Item {bid}").strip()
        creator = (item.get("creator") or "Unknown").strip()
        try:
            booth_tags = json.loads(item.get("booth_tags") or "[]")
            if not isinstance(booth_tags, list):
                booth_tags = []
        except json.JSONDecodeError:
            booth_tags = []

        # 細かいジャンル・複合特徴・対応アバターを自動推定
        auto_info = None
        if auto_categorize:
            pseudo_asset = {
                "id": "",
                "assetType": asset_type,
                "category": item.get("category_hint") or "",
                "description": {
                    "name": name,
                    "creator": creator,
                    "tags": booth_tags,
                    "memo": item.get("url") or "",
                },
            }
            auto_info = suggest_category_for_asset(
                pseudo_asset,
                store.data_dir,
                rules,
                known_avatars=known_avatars,
                shared_body_groups=shared_body_groups,
            )

        category = (
            default_category
            or (auto_info["suggestedCategory"] if auto_info else "")
            or item.get("category_hint")
            or ""
        ).strip()

        # サムネイル画像を KonoAsset の images/ フォルダへ保存（失敗・空URL時は BOOTH JSON API からフォールバック）
        thumb_url = str(item.get("thumbnail_url") or "").strip()
        image_filename = download_thumbnail_to_images(
            thumb_url,
            store.data_dir,
        )
        if not image_filename and bid:
            try:
                api_meta = fetch_booth_item_json(bid)
                fallback_url = str(api_meta.get("thumbnail_url") or "").strip()
                if fallback_url and fallback_url != thumb_url:
                    image_filename = download_thumbnail_to_images(
                        fallback_url,
                        store.data_dir,
                    )
            except Exception:
                pass
        if image_filename:
            store.undo.callback((store.data_dir / "images" / image_filename).unlink, missing_ok=True)

        # BOOTH由来タグを先に取り込み、自動分類の genre:/素体: タグも結合
        merged_tags = merge_asset_tags(
            clean_tags,
            extra_tags=booth_tags,
            auto_info=auto_info,
            expand_shared_bodies=expand_shared_bodies,
            max_tags=30,
        )
        detected_avatars = resolve_supported_avatars(
            auto_info,
            expand_shared_bodies=expand_shared_bodies,
        )

        item_url = normalize_booth_item_url(str(item.get("url") or ""), bid)
        memo_lines = [f"BOOTH: {item_url}"]
        if item.get("price"):
            memo_lines.append(f"価格: {item['price']}")
        if item.get("category_hint"):
            memo_lines.append(f"BOOTHカテゴリ: {item['category_hint']}")
        desc_text = str(
            (descriptions_by_bid or {}).get(bid)
            or item.get("description")
            or ""
        ).strip()
        if desc_text:
            memo_lines.append("")
            memo_lines.append(desc_text[:1500])

        norm_bid = normalize_booth_item_id(bid)
        record = build_v3_asset_record(
            asset_id=new_id,
            asset_type=asset_type,
            name=name,
            creator=creator,
            category=category,
            tags=merged_tags,
            memo="\n".join(memo_lines),
            now_ms=now_ms,
            image_filename=image_filename,
            booth_item_id=norm_bid,
            supported_avatars=detected_avatars,
        )

        raw.setdefault("data", []).append(record)
        store.prepare_directory(new_id)
        norm_meta = normalize_item_meta(
            (meta_by_bid or {}).get(bid),
            fallback_source="booth",
            fallback_price=item.get("price"),
        )
        from .license_manager import normalize_license_candidate
        from .sensitive_filter import R18_BOX_ID, is_text_sensitive
        item_is_adult = bool(item.get("is_adult")) or is_text_sensitive(
            [name, category, " ".join(merged_tags), desc_text]
        )
        raw_lic = (licenses_by_bid or {}).get(bid) or item.get("license")
        if not raw_lic and item.get("license_json"):
            try:
                raw_lic = json.loads(str(item["license_json"]))
            except ValueError:
                raw_lic = None
        norm_license = normalize_license_candidate(raw_lic, desc_text)
        added.append(
            {
                "id": new_id,
                "boothItemId": norm_bid,
                "url": item_url,
                "name": name,
                "category": category,
                "genreChain": auto_info.get("genreChain", []) if auto_info else [],
                "detectedAvatars": detected_avatars,
                "meta": norm_meta,
                "isAdult": item_is_adult,
                "license": norm_license,
            }
        )
        existing_booth_ids.add(bid)

    backup_info = None
    if added:
        backup_info = store.save_raw_atomic(
            asset_type=asset_type,
            payload=raw,
            reason="booth_bulk_register",
            allow_if_running=allow_if_running,
            create_backup=True,
        )
        for entry in added:
            db.update_booth_crawl_status(entry["boothItemId"], "registered")
            # ショップ名付きBOOTH URL・静的JSONメタ情報(Option A)・R-18フラグをサイドカーextrasにも保持
            extra_patch: Dict[str, Any] = {}
            if entry.get("url"):
                extra_patch["booth_shop_url"] = normalize_booth_item_url(entry["url"], entry["boothItemId"])
            if entry.get("meta") is not None:
                extra_patch["meta"] = entry["meta"]
            if entry.get("isAdult"):
                extra_patch["is_adult"] = True
            if extra_patch:
                db.upsert_asset_extra(entry["id"], extra_patch)
            if isinstance(entry.get("license"), dict):
                db.upsert_license(entry["id"], entry["license"])
            if entry.get("isAdult") and hasattr(db, "add_assets_to_box"):
                try:
                    db.add_assets_to_box(R18_BOX_ID, [entry["id"]])
                except KeyError:
                    pass

    return {
        "registeredCount": len(added),
        "skippedExistingCount": len(skipped),
        "added": added,
        "skippedBoothItemIds": skipped,
        "backup": backup_info,
    }


def handle_booth_auto_capture(
    db: SidecarDB,
    store: KonoAssetStore,
    items: Sequence[Dict[str, Any]],
    *,
    auto_register_purchased: bool = False,
    capture_unpurchased: bool = False,
    category_rules: Optional[Sequence[Dict[str, Any]]] = None,
    shared_body_groups: Optional[Sequence[Dict[str, Any]]] = None,
    allow_if_running: bool = False,
    fetch_missing_meta: bool = True,
    fetcher: Callable[[int], Dict[str, Any]] = fetch_booth_item_json,
) -> Dict[str, Any]:
    """BOOTH商品ページ / ライブラリ / 購入履歴からの自動キャプチャを処理する."""
    captured: List[Dict[str, Any]] = []
    purchased_ids: List[int] = []
    wishlist_ids: List[int] = []
    skipped_unpurchased = 0

    for raw in items:
        purchased = bool(raw.get("purchased", False))
        if not purchased and not capture_unpurchased:
            skipped_unpurchased += 1
            continue

        raw_url = str(raw.get("url") or "").strip()
        bid = raw.get("boothItemId")
        if bid is None:
            parsed = parse_booth_urls(raw_url)
            if not parsed:
                continue
            bid, raw_url = parsed[0]
        else:
            bid_norm = normalize_booth_item_id(bid)
            if bid_norm is None:
                continue
            bid = bid_norm
            raw_url = normalize_booth_item_url(raw_url, bid)

        title = str(raw.get("title") or "").strip()
        creator = str(raw.get("creator") or "").strip()
        category_hint = str(raw.get("categoryHint") or "").strip()
        price = str(raw.get("price") or "").strip()
        thumbnail_url = str(raw.get("thumbnailUrl") or "").strip()
        tags = [str(t).strip() for t in (raw.get("tags") or []) if str(t).strip()]
        desc_text = str(raw.get("description") or "").strip()
        is_adult = bool(raw.get("isAdult") or raw.get("is_adult", False))

        needs_meta = not title or not creator or not thumbnail_url or not desc_text
        needs_shop_url = not is_shop_subdomain_booth_url(raw_url)

        # 情報が欠けている場合、またはショップサブドメインURLが未確定の場合はAPIから補完・正規化する
        if fetch_missing_meta and (needs_meta or needs_shop_url):
            try:
                api_meta = fetcher(bid)
                title = title or api_meta.get("title", "")
                creator = creator or api_meta.get("creator", "")
                category_hint = category_hint or api_meta.get("category_hint", "")
                price = price or api_meta.get("price", "")
                thumbnail_url = thumbnail_url or api_meta.get("thumbnail_url", "")
                if api_meta.get("is_adult"):
                    is_adult = True
                if not tags and api_meta.get("tags"):
                    tags = [str(t).strip() for t in api_meta["tags"] if str(t).strip()]
                if not desc_text and api_meta.get("description"):
                    desc_text = str(api_meta["description"]).strip()
                api_shop_url = api_meta.get("shop_item_url") or ""
                if api_shop_url:
                    raw_url = pick_preferred_booth_url(raw_url, api_shop_url, bid)
            except (HTTPError, URLError, TimeoutError, ValueError, json.JSONDecodeError):
                pass
        raw_url = normalize_booth_item_url(raw_url, bid)

        purchased = bool(raw.get("purchased", False))
        list_type = "purchased" if purchased else "wishlist"
        source = str(raw.get("source") or "auto_page")
        tags_json = json.dumps(tags, ensure_ascii=False)
        from .license_manager import normalize_license_candidate
        norm_license = normalize_license_candidate(raw.get("license"), desc_text)
        license_json = json.dumps(norm_license, ensure_ascii=False) if norm_license else ""

        row = db.upsert_booth_auto_capture(
            booth_item_id=bid,
            url=raw_url,
            title=title,
            creator=creator,
            category_hint=category_hint,
            price=price,
            thumbnail_url=thumbnail_url,
            booth_tags_json=tags_json,
            list_type=list_type,
            source=source,
            is_adult=is_adult,
            license_json=license_json,
        )
        if desc_text:
            row["description"] = desc_text
        if norm_license:
            row["license"] = norm_license
        norm_meta = normalize_item_meta(
            raw.get("meta"),
            fallback_source="booth",
            fallback_price=price,
        )
        if norm_meta is not None:
            row["meta"] = norm_meta
        captured.append(row)
        if purchased:
            purchased_ids.append(bid)
        else:
            wishlist_ids.append(bid)

    descriptions_by_bid: Dict[int, str] = {}
    meta_by_bid: Dict[int, Dict[str, Any]] = {}
    licenses_by_bid: Dict[int, Dict[str, Any]] = {}
    for row in captured:
        if row.get("description"):
            descriptions_by_bid[int(row["booth_item_id"])] = str(row["description"])
        if isinstance(row.get("meta"), dict):
            meta_by_bid[int(row["booth_item_id"])] = row["meta"]
        if isinstance(row.get("license"), dict):
            licenses_by_bid[int(row["booth_item_id"])] = row["license"]

    auto_registered: Dict[str, Any] | None = None
    deferred_because_running = False
    if auto_register_purchased and purchased_ids:
        try:
            auto_registered = register_booth_items_to_konoasset(
                db=db,
                store=store,
                booth_item_ids=purchased_ids,
                asset_type="AvatarWearable",
                default_category="",
                default_tags=["自動登録"],
                skip_existing=True,
                allow_if_running=allow_if_running,
                category_rules=category_rules,
                auto_categorize=True,
                shared_body_groups=shared_body_groups,
                expand_shared_bodies=True,
                descriptions_by_bid=descriptions_by_bid,
                meta_by_bid=meta_by_bid,
                licenses_by_bid=licenses_by_bid,
            )
        except KonoAssetRunningError:
            # KonoAsset起動中でもクラッシュせず「購入済みリスト」に安全退避
            for row in captured:
                if row["list_type"] == "purchased" and row["status"] != "registered":
                    db.update_booth_crawl_status(int(row["booth_item_id"]), "pending")
                    row["status"] = "pending"
            deferred_because_running = True

    return {
        "capturedCount": len(captured),
        "purchasedCount": len(purchased_ids),
        "wishlistCount": len(wishlist_ids),
        "skippedUnpurchasedCount": skipped_unpurchased,
        "autoRegistered": auto_registered,
        "deferredBecauseRunning": deferred_because_running,
        "items": captured,
    }
