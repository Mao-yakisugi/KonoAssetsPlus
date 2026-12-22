"""BOOTH アセットアップデート検知 ＆ ショップ説明文からのポリゴン数・スペック自動抽出."""

from __future__ import annotations

import hashlib
import json
import re
import time
from typing import Any, Callable, Dict, List, Optional, Sequence
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from .hash_index import SidecarDB
from .konoasset_store import KonoAssetStore


# 日本語・英語ショップでよく使われるポリゴン数・マテリアル数表記パターン
POLY_PATTERNS = [
    re.compile(r"(?:ポリゴン数|総ポリゴン数|全体ポリゴン数|Polygon(?:s)?|Tris|Triangles)\s*[:：≒≈約]?\s*[△▲]?\s*([0-9][0-9,]{2,9})", re.IGNORECASE),
    re.compile(r"[△▲]\s*([0-9][0-9,]{2,9})"),
    re.compile(r"([0-9][0-9,]{2,9})\s*(?:ポリゴン|ポリ|tris|triangles|polygons)\b", re.IGNORECASE),
]

MATERIAL_PATTERNS = [
    re.compile(r"(?:マテリアル数?|Material(?:s)?)\s*[:：]?\s*(\d{1,3})", re.IGNORECASE),
    re.compile(r"(\d{1,3})\s*(?:マテリアル|materials)\b", re.IGNORECASE),
]


def extract_specs_from_text(text: str) -> Dict[str, str]:
    """商品説明文などからポリゴン数・マテリアル数を抽出する（記載がなければ空文字）."""
    if not text:
        return {"polygon_count": "", "material_count": ""}

    poly = ""
    for pat in POLY_PATTERNS:
        m = pat.search(text)
        if m:
            raw_num = m.group(1).replace(",", "")
            if raw_num.isdigit() and int(raw_num) >= 100:
                poly = f"{int(raw_num):,}"
                break

    mat = ""
    for pat in MATERIAL_PATTERNS:
        m = pat.search(text)
        if m:
            mat = m.group(1)
            break

    return {"polygon_count": poly, "material_count": mat}


def fetch_booth_update_snapshot(booth_item_id: int, timeout_sec: float = 10.0) -> Dict[str, Any]:
    """BOOTH公開JSON APIから更新検知用のスナップショットを取得する."""
    url = f"https://booth.pm/ja/items/{booth_item_id}.json"
    req = Request(
        url,
        headers={
            "User-Agent": "KonoAssetExtBridge/0.6 (+local-update-checker)",
            "Accept": "application/json",
        },
    )
    with urlopen(req, timeout=timeout_sec) as resp:
        data = json.loads(resp.read().decode("utf-8"))

    title = str(data.get("name") or "").strip()
    price = str(data.get("price") or "").strip()
    description = str(data.get("description") or "")
    variations = data.get("variations") or []
    var_names = [
        f"{v.get('name', '')}:{v.get('price', '')}:{v.get('status', '')}"
        for v in variations
        if isinstance(v, dict)
    ]
    variations_summary = " | ".join(var_names)

    sig_payload = json.dumps(
        {
            "title": title,
            "price": price,
            "variations": var_names,
            "descHash": hashlib.sha256(description.encode("utf-8")).hexdigest()[:16],
        },
        ensure_ascii=False,
        sort_keys=True,
    )
    signature = hashlib.sha256(sig_payload.encode("utf-8")).hexdigest()

    return {
        "booth_item_id": booth_item_id,
        "title": title,
        "price": price,
        "description": description,
        "variations_summary": variations_summary,
        "signature": signature,
        "specs": extract_specs_from_text(f"{title}\n{description}"),
    }


def check_booth_updates(
    store: KonoAssetStore,
    db: SidecarDB,
    *,
    booth_item_ids: Optional[Sequence[int]] = None,
    delay_sec: float = 0.5,
    fetcher: Callable[[int], Dict[str, Any]] = fetch_booth_update_snapshot,
) -> Dict[str, Any]:
    """KonoAsset登録済みBOOTH商品の更新チェックを実行し、差分・スペックを保存する."""
    targets: List[Dict[str, Any]] = []
    seen_bids: set[int] = set()
    filter_set = set(booth_item_ids) if booth_item_ids is not None else None

    for asset in store.list_all_assets():
        desc = asset.get("description") or {}
        bid = desc.get("boothItemId")
        if not isinstance(bid, int) or bid in seen_bids:
            continue
        if filter_set is not None and bid not in filter_set:
            continue
        seen_bids.add(bid)
        targets.append(
            {
                "booth_item_id": bid,
                "asset_id": str(asset.get("id") or ""),
                "asset_name": str(desc.get("name") or f"BOOTH #{bid}"),
            }
        )

    checked = 0
    updates_found = 0
    specs_extracted = 0
    errors: List[str] = []
    results: List[Dict[str, Any]] = []

    for idx, t in enumerate(targets):
        bid = t["booth_item_id"]
        if idx > 0 and delay_sec > 0:
            time.sleep(delay_sec)
        try:
            snap = fetcher(bid)
            prev = db.get_update_check(bid)

            has_update = False
            reasons: List[str] = []
            if prev is None:
                reasons.append("初回スナップショット記録（次回から更新を検知）")
            elif prev["signature"] != snap["signature"]:
                has_update = True
                if prev.get("last_title") != snap["title"]:
                    reasons.append("タイトル更新（バージョン表記等）")
                if prev.get("variations_summary") != snap["variations_summary"]:
                    reasons.append("バリエーション・同梱構成に変化")
                if prev.get("last_price") != snap["price"]:
                    reasons.append(f"価格変更 ({prev.get('last_price')} → {snap['price']})")
                if not reasons:
                    reasons.append("商品説明文が更新されました")
            else:
                reasons.append("変更なし")

            saved = db.upsert_update_check(
                booth_item_id=bid,
                asset_id=t["asset_id"],
                asset_name=t["asset_name"],
                signature=snap["signature"],
                last_title=snap["title"],
                last_price=snap["price"],
                variations_summary=snap["variations_summary"],
                has_update=has_update,
                update_reason=" / ".join(reasons),
            )
            checked += 1
            if has_update:
                updates_found += 1
            results.append(saved)

            # 説明文にポリゴン数やマテリアル数が記載されていればサイドカーextrasへ自動記録
            specs = snap.get("specs") or {}
            if specs.get("polygon_count") or specs.get("material_count"):
                cur_extra = db.get_asset_extra(t["asset_id"]) or {}
                patch: Dict[str, Any] = {}
                if specs.get("polygon_count") and not cur_extra.get("polygon_count"):
                    patch["polygon_count"] = specs["polygon_count"]
                if specs.get("material_count") and not cur_extra.get("material_count"):
                    patch["material_count"] = specs["material_count"]
                if patch:
                    db.upsert_asset_extra(t["asset_id"], patch)
                    specs_extracted += 1
        except (HTTPError, URLError, TimeoutError, ValueError, json.JSONDecodeError) as exc:
            errors.append(f"BOOTH #{bid}: {exc}")

    return {
        "checkedCount": checked,
        "updatesFoundCount": updates_found,
        "specsExtractedCount": specs_extracted,
        "errors": errors,
        "items": results,
    }
