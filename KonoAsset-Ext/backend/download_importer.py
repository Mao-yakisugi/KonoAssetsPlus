"""Windows Chrome / Edge ダウンロード履歴からの一括インポート ＆ オリジナルzip管理フォルダ移動."""

from __future__ import annotations
from .protection import registration, copy_unique, synchronized

import os
import re
import shutil
import sqlite3
import tempfile
import time
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

from .auto_categorizer import DEFAULT_CATEGORY_RULES, suggest_category_for_asset
from .booth_importer import BOOTH_ITEM_URL_RE
from .hash_index import SidecarDB, compute_sha256
from .konoasset_store import ASSET_TYPE_FILES, KonoAssetStore
from .record_builder import (
    build_v3_asset_record,
    is_shop_subdomain_booth_url,
    merge_asset_tags,
    normalize_booth_item_id,
    normalize_booth_item_url,
    pick_preferred_booth_url,
    resolve_supported_avatars,
)


VTYLE_PRODUCT_URL_RE = re.compile(
    r"https?://shop\.vtyle\.com/(?:[a-z]{2}/)?products/([A-Za-z0-9_-]+)"
)

RELEVANT_EXTENSIONS = {".zip", ".7z", ".rar", ".unitypackage", ".vrm", ".fbx"}
WEBKIT_EPOCH = datetime(1601, 1, 1, tzinfo=timezone.utc)


def windows_path_to_wsl(path_str: str) -> Path:
    """Windowsパス (C:\\Users\\...) をWSLパス (/mnt/c/Users/...) に変換する（ネイティブWindowsではそのまま）."""
    s = (path_str or "").strip()
    if os.name == "nt":
        return Path(s)
    m = re.match(r"^([A-Za-z]):[\\/](.*)$", s)
    if m:
        drive = m.group(1).lower()
        rest = m.group(2).replace("\\", "/")
        return Path(f"/mnt/{drive}/{rest}")
    return Path(s)


def webkit_us_to_date(webkit_us: int) -> str:
    """ChromiumのWebKitエポック（1601-01-01からのマイクロ秒）を YYYY-MM-DD へ変換する."""
    if not webkit_us or webkit_us <= 0:
        return ""
    try:
        dt = WEBKIT_EPOCH + timedelta(microseconds=int(webkit_us))
        return dt.strftime("%Y-%m-%d")
    except (OverflowError, ValueError):
        return ""


def detect_shop_url_from_urls(urls: Sequence[str]) -> Dict[str, Any]:
    """URL群（tab_url / tab_referrer_url / download chain）からBOOTHまたはVTYLE ShopのURLを特定する."""
    booth_shop_url = ""
    booth_item_id: Optional[int] = None
    vtyle_url = ""
    vtyle_product_id = ""

    for raw in urls:
        u = str(raw or "").strip()
        if not u:
            continue
        m_booth = BOOTH_ITEM_URL_RE.search(u)
        if m_booth:
            bid = int(m_booth.group(1))
            if booth_item_id is None:
                booth_item_id = bid
            # サブドメイン（ショップ名付き）を優先して保持（?query と #hash を除去）
            clean_u = normalize_booth_item_url(u, bid)
            booth_shop_url = pick_preferred_booth_url(booth_shop_url, clean_u, bid)

        m_vtyle = VTYLE_PRODUCT_URL_RE.search(u)
        if m_vtyle and not vtyle_url:
            vtyle_product_id = m_vtyle.group(1)
            vtyle_url = f"https://shop.vtyle.com/products/{vtyle_product_id}"

    if booth_item_id is not None:
        return {
            "shopType": "booth",
            "boothItemId": booth_item_id,
            "vtyleProductId": "",
            "sourceUrl": booth_shop_url or f"https://booth.pm/ja/items/{booth_item_id}",
        }
    if vtyle_url:
        return {
            "shopType": "vtyle",
            "boothItemId": None,
            "vtyleProductId": vtyle_product_id,
            "sourceUrl": vtyle_url,
        }
    return {
        "shopType": "unknown",
        "boothItemId": None,
        "vtyleProductId": "",
        "sourceUrl": "",
    }


def discover_browser_history_dbs(users_root: Optional[Path] = None) -> List[Dict[str, str]]:
    """Windows上の Chrome / Edge の History SQLite ファイルを自動検出する."""
    if users_root is None:
        users_root = Path("C:/Users") if os.name == "nt" else Path("/mnt/c/Users")
    found: List[Dict[str, str]] = []
    if not users_root.exists():
        return found

    skip_users = {"Public", "Default", "Default User", "All Users"}
    browser_bases = [
        ("Chrome", Path("AppData/Local/Google/Chrome/User Data")),
        ("Edge", Path("AppData/Local/Microsoft/Edge/User Data")),
    ]

    for user_dir in sorted(users_root.iterdir()):
        if not user_dir.is_dir() or user_dir.name in skip_users:
            continue
        for browser_name, rel_base in browser_bases:
            base = user_dir / rel_base
            if not base.exists() or not base.is_dir():
                continue
            for profile_dir in sorted(base.iterdir()):
                if not profile_dir.is_dir():
                    continue
                if profile_dir.name != "Default" and not profile_dir.name.startswith("Profile "):
                    continue
                hist = profile_dir / "History"
                if hist.is_file():
                    found.append(
                        {
                            "browser": browser_name,
                            "user": user_dir.name,
                            "profile": profile_dir.name,
                            "path": str(hist),
                        }
                    )
    return found


def scan_browser_downloads(
    history_paths: Sequence[Path],
    store: KonoAssetStore,
    db: SidecarDB,
    *,
    only_known_shops: bool = True,
    limit: int = 200,
) -> Dict[str, Any]:
    """Chrome / Edge の History DB を一時コピーして安全に読み取り、ダウンロード候補を抽出する."""
    existing_booth_ids: Dict[int, str] = {}
    existing_urls: Dict[str, str] = {}
    extras = db.list_asset_extras()
    for asset in store.list_all_assets():
        aid = str(asset.get("id") or "")
        bid = (asset.get("description") or {}).get("boothItemId")
        if isinstance(bid, int):
            existing_booth_ids[bid] = aid
        ext_url = (extras.get(aid) or {}).get("booth_shop_url") or ""
        if ext_url:
            existing_urls[ext_url.rstrip("/")] = aid

    items: List[Dict[str, Any]] = []
    scanned_dbs: List[str] = []
    errors: List[str] = []
    seen_keys: set[Tuple[str, str]] = set()

    for hist_path in history_paths:
        if not hist_path.exists():
            errors.append("History not found")
            continue
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp_db = Path(tmpdir) / "History_copy.sqlite"
            try:
                shutil.copy2(hist_path, tmp_db)
            except OSError as exc:
                errors.append(f"Copy failed: {type(exc).__name__}")
                continue

            scanned_dbs.append(hist_path.name)
            conn = sqlite3.connect(f"file:{tmp_db}?mode=ro", uri=True)
            conn.row_factory = sqlite3.Row
            try:
                rows = conn.execute(
                    """
                    SELECT id, target_path, tab_url, tab_referrer_url, start_time, total_bytes
                    FROM downloads
                    ORDER BY start_time DESC
                    LIMIT ?
                    """,
                    (limit * 3,),
                ).fetchall()

                chain_map: Dict[int, List[str]] = {}
                try:
                    chain_rows = conn.execute(
                        "SELECT id, url FROM downloads_url_chains ORDER BY id, chain_index"
                    ).fetchall()
                    for cr in chain_rows:
                        chain_map.setdefault(int(cr["id"]), []).append(str(cr["url"] or ""))
                except sqlite3.OperationalError:
                    pass

                for row in rows:
                    raw_target = str(row["target_path"] or "").strip()
                    if not raw_target:
                        continue
                    local_path = windows_path_to_wsl(raw_target)
                    ext = local_path.suffix.lower()

                    urls = [
                        str(row["tab_url"] or ""),
                        str(row["tab_referrer_url"] or ""),
                        *chain_map.get(int(row["id"]), []),
                    ]
                    shop_info = detect_shop_url_from_urls(urls)

                    if only_known_shops and shop_info["shopType"] == "unknown":
                        continue
                    if not only_known_shops and shop_info["shopType"] == "unknown" and ext not in RELEVANT_EXTENSIONS:
                        continue

                    dedup_key = (str(local_path), shop_info["sourceUrl"])
                    if dedup_key in seen_keys:
                        continue
                    seen_keys.add(dedup_key)

                    existing_aid = None
                    if shop_info["boothItemId"] is not None:
                        existing_aid = existing_booth_ids.get(shop_info["boothItemId"])
                    if not existing_aid and shop_info["sourceUrl"]:
                        existing_aid = existing_urls.get(shop_info["sourceUrl"].rstrip("/"))

                    items.append(
                        {
                            "fileName": local_path.name,
                            "localPath": str(local_path),
                            "fileExists": local_path.exists(),
                            "extension": ext,
                            "sizeBytes": int(row["total_bytes"] or 0),
                            "downloadDate": webkit_us_to_date(int(row["start_time"] or 0)),
                            "shopType": shop_info["shopType"],
                            "boothItemId": shop_info["boothItemId"],
                            "vtyleProductId": shop_info["vtyleProductId"],
                            "sourceUrl": shop_info["sourceUrl"],
                            "alreadyInKonoAsset": existing_aid is not None,
                            "existingAssetId": existing_aid,
                        }
                    )
                    if len(items) >= limit:
                        break
            finally:
                conn.close()

    return {
        "scannedDbs": scanned_dbs,
        "errors": errors,
        "totalFound": len(items),
        "items": items,
    }


@synchronized
def archive_original_file_to_asset(
    store: KonoAssetStore,
    *,
    asset_id: str,
    src_path: Path,
    move: bool = False,
) -> Dict[str, Any]:
    """オリジナルのzip/パッケージファイルを KonoAsset 管理フォルダ (data/<asset_id>/_originals/) へ移動またはコピーする."""
    if not src_path.exists() or not src_path.is_file():
        raise FileNotFoundError(f"Source file not found: {src_path}")

    # asset_id が実在するか確認
    all_ids = {str(a.get("id") or "") for a in store.list_all_assets()}
    if asset_id not in all_ids:
        raise FileNotFoundError(f"Asset not found in KonoAsset: {asset_id}")

    if store.undo is None:
        store.check_write()
    dest_dir = store.data_dir / "data" / asset_id / "_originals"
    if not dest_dir.exists():
        dest_dir.mkdir(parents=True)
        if store.undo is not None:
            store.undo.callback(dest_dir.rmdir)
    sha = compute_sha256(src_path)
    size = src_path.stat().st_size
    dest = copy_unique(src_path, dest_dir / src_path.name)
    if store.undo is not None:
        store.undo.callback(_undo_archive, src_path, dest, move)
    if move:
        try:
            if compute_sha256(dest) != sha or compute_sha256(src_path) != sha:
                raise ValueError("Source changed during copy")
            src_path.unlink()
        except BaseException:
            if src_path.exists():
                dest.unlink(missing_ok=True)
            raise

    return {
        "assetId": asset_id,
        "srcPath": str(src_path),
        "destPath": str(dest),
        "fileName": dest.name,
        "moved": move,
        "sizeBytes": size,
        "sha256": sha,
    }


@registration
def import_downloads_to_konoasset(
    db: SidecarDB,
    store: KonoAssetStore,
    entries: Sequence[Dict[str, Any]],
    *,
    asset_type: str = "AvatarWearable",
    archive_original: bool = True,
    move_original: bool = False,
    category_rules: Optional[Sequence[Dict[str, Any]]] = None,
    shared_body_groups: Optional[Sequence[Dict[str, Any]]] = None,
    allow_if_running: bool = False,
) -> Dict[str, Any]:
    """ブラウザダウンロード履歴から選択した項目をKonoAssetへ一括インポート（＋オリジナルzip管理フォルダ移動）する."""
    if asset_type not in ASSET_TYPE_FILES:
        raise ValueError(f"Unknown assetType: {asset_type}")

    all_assets = store.list_all_assets()
    known_avatars = [
        str(a.get("description", {}).get("name") or "").strip()
        for a in all_assets
        if a.get("assetType") == "Avatar"
    ]
    rules = category_rules if category_rules is not None else DEFAULT_CATEGORY_RULES
    raw = store.load_raw(asset_type)
    now_ms = int(time.time() * 1000)

    imported: List[Dict[str, Any]] = []
    archived_files: List[Dict[str, Any]] = []
    new_records_count = 0

    for entry in entries:
        existing_aid = str(entry.get("existingAssetId") or "").strip()
        local_path_str = str(entry.get("localPath") or "").strip()
        local_path = windows_path_to_wsl(local_path_str) if local_path_str else None
        file_name = str(entry.get("fileName") or (local_path.name if local_path else "")).strip()
        title = str(entry.get("title") or Path(file_name).stem or "Imported Asset").strip()
        creator = str(entry.get("creator") or "Unknown").strip()
        shop_type = str(entry.get("shopType") or "unknown").strip()
        booth_item_id = normalize_booth_item_id(entry.get("boothItemId"))
        source_url = str(entry.get("sourceUrl") or "").strip()
        if shop_type == "booth" or booth_item_id is not None:
            source_url = normalize_booth_item_url(source_url, booth_item_id)
        download_date = str(entry.get("downloadDate") or "").strip()

        target_aid = existing_aid
        if not target_aid:
            target_aid = str(uuid.uuid4())
            pseudo = {
                "id": "",
                "assetType": asset_type,
                "category": "",
                "description": {
                    "name": title,
                    "creator": creator,
                    "tags": [f"shop:{shop_type.upper()}"] if shop_type in ("booth", "vtyle") else [],
                    "memo": source_url,
                },
            }
            auto_info = suggest_category_for_asset(
                pseudo,
                store.data_dir,
                rules,
                known_avatars=known_avatars,
                shared_body_groups=shared_body_groups,
            )
            tags = merge_asset_tags(
                ["DL自動インポート"],
                extra_tags=["shop:VTYLE"] if shop_type == "vtyle" else (),
                auto_info=auto_info,
                expand_shared_bodies=True,
            )

            memo_prefix = "VTYLE" if shop_type == "vtyle" else "BOOTH" if shop_type == "booth" else "URL"
            record = build_v3_asset_record(
                asset_id=target_aid,
                asset_type=asset_type,
                name=title,
                creator=creator,
                category=auto_info.get("suggestedCategory", ""),
                tags=tags,
                memo=f"{memo_prefix}: {source_url}" if source_url else "",
                now_ms=now_ms,
                booth_item_id=booth_item_id,
                supported_avatars=resolve_supported_avatars(auto_info, expand_shared_bodies=True),
            )
            raw.setdefault("data", []).append(record)
            store.prepare_directory(target_aid)
            new_records_count += 1

        from .sensitive_filter import R18_BOX_ID, is_text_sensitive
        entry_is_adult = bool(entry.get("isAdult") or entry.get("is_adult", False)) or is_text_sensitive(
            [title, file_name, source_url]
        )

        imported.append(
            {
                "assetId": target_aid,
                "createdNew": not bool(existing_aid),
                "name": title,
                "shopType": shop_type,
                "sourceUrl": source_url,
                "localPath": str(local_path) if local_path else "",
                "downloadDate": download_date,
                "isAdult": entry_is_adult,
            }
        )

    backup_info = None
    if new_records_count > 0:
        backup_info = store.save_raw_atomic(
            asset_type=asset_type,
            payload=raw,
            reason="download_history_import",
            allow_if_running=allow_if_running,
            create_backup=True,
        )

    # サイドカー extras 保存 ＆ R-18自動ボックス振り分け ＆ オリジナルzip移動/コピー
    for item in imported:
        extra_patch: Dict[str, Any] = {}
        if item["sourceUrl"]:
            extra_patch["booth_shop_url"] = item["sourceUrl"]
        if item["downloadDate"]:
            extra_patch["purchase_date"] = item["downloadDate"]
        if item.get("isAdult"):
            extra_patch["is_adult"] = True
        if extra_patch:
            db.upsert_asset_extra(item["assetId"], extra_patch)
        if item.get("isAdult") and hasattr(db, "add_assets_to_box"):
            try:
                db.add_assets_to_box(R18_BOX_ID, [item["assetId"]])
            except KeyError:
                pass

        if archive_original and item["localPath"]:
            lp = Path(item["localPath"])
            if lp.exists() and lp.is_file():
                archived = archive_original_file_to_asset(
                    store,
                    asset_id=item["assetId"],
                    src_path=lp,
                    move=move_original,
                )
                archived_files.append(archived)

    return {
        "importedCount": len(imported),
        "createdNewCount": new_records_count,
        "archivedFilesCount": len(archived_files),
        "items": imported,
        "archivedFiles": archived_files,
        "backup": backup_info,
    }

def _undo_archive(src, dest, move):
    if not dest.exists():
        return
    if move and not src.exists():
        shutil.move(str(dest), str(src))
    elif not move or compute_sha256(src) == compute_sha256(dest):
        dest.unlink()


def blind_import_downloads_for_external(
    *,
    db: SidecarDB,
    store: KonoAssetStore,
    allow_sensitive: bool = False,
    sensitive_keywords: Optional[Sequence[str]] = None,
    max_items: int = 20,
    asset_type: str = "AvatarWearable",
    archive_original: bool = True,
    move_original: bool = False,
    category_rules: Optional[Sequence[Dict[str, Any]]] = None,
    shared_body_groups: Optional[Sequence[Dict[str, Any]]] = None,
    allow_if_running: bool = False,
    booth_fetcher: Optional[Any] = None,
    scanned_items: Optional[Sequence[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    """AI / 外部API向けローカル完結ブラインド取り込み.

    - ファイル一覧・ファイル名・中身（PSD等）をAIに一切見せず、ローカル側で完結して登録する。
    - `allow_sensitive=False` のとき、BOOTH `is_adult` またはセンシティブキーワードに該当する項目は
      登録を保留（スキップ）し、AIへは件数のみを返して商品名・ファイル名・URLを一切露出しない。
    """
    from .booth_importer import fetch_booth_item_json
    from .sensitive_filter import is_text_sensitive

    fetcher = booth_fetcher or fetch_booth_item_json
    if scanned_items is None:
        scan = scan_browser_downloads(store=store, max_items=max(1, min(100, int(max_items or 20))))
        candidates = [
            it for it in (scan.get("items") or [])
            if it.get("fileExists") and not it.get("alreadyRegistered")
        ]
    else:
        candidates = list(scanned_items)

    safe_entries: List[Dict[str, Any]] = []
    skipped_sensitive_count = 0

    for cand in candidates[: max(1, min(100, int(max_items or 20)))]:
        title = str(cand.get("title") or "").strip()
        creator = str(cand.get("creator") or "").strip()
        file_name = str(cand.get("fileName") or "").strip()
        source_url = str(cand.get("sourceUrl") or "").strip()
        bid = normalize_booth_item_id(cand.get("boothItemId"))
        is_adult = bool(cand.get("isAdult") or cand.get("is_adult", False))
        extra_tags: List[str] = []

        if bid is not None and not is_adult:
            try:
                meta = fetcher(bid)
                if isinstance(meta, dict):
                    if meta.get("is_adult"):
                        is_adult = True
                    title = title or str(meta.get("title") or "").strip()
                    creator = creator or str(meta.get("creator") or "").strip()
                    if meta.get("shop_item_url"):
                        source_url = str(meta.get("shop_item_url"))
                    extra_tags = [str(t) for t in (meta.get("tags") or [])]
            except Exception:
                pass

        if not is_adult:
            is_adult = is_text_sensitive(
                [title, file_name, source_url, " ".join(extra_tags)],
                keywords=sensitive_keywords,
            )

        if is_adult and not allow_sensitive:
            skipped_sensitive_count += 1
            continue

        entry = dict(cand)
        entry["title"] = title or Path(file_name).stem or "Imported Asset"
        entry["creator"] = creator or "Unknown"
        entry["sourceUrl"] = source_url
        entry["isAdult"] = is_adult
        safe_entries.append(entry)

    registered_items: List[Dict[str, Any]] = []
    imported_count = 0
    created_new_count = 0
    if safe_entries:
        res = import_downloads_to_konoasset(
            db=db,
            store=store,
            entries=safe_entries,
            asset_type=asset_type,
            archive_original=archive_original,
            move_original=move_original,
            category_rules=category_rules,
            shared_body_groups=shared_body_groups,
            allow_if_running=allow_if_running,
        )
        imported_count = int(res.get("importedCount") or 0)
        created_new_count = int(res.get("createdNewCount") or 0)
        # Never leak localPath, fileName, or PSD/archive file names to AI/API callers
        for it in res.get("items") or []:
            registered_items.append(
                {
                    "assetId": it.get("assetId"),
                    "createdNew": bool(it.get("createdNew")),
                    "name": str(it.get("name") or ""),
                    "shopType": str(it.get("shopType") or "unknown"),
                }
            )

    note = ""
    if skipped_sensitive_count > 0:
        note = (
            f"R-18/センシティブ候補が {skipped_sensitive_count} 件見つかったため、"
            "安全のため自動登録を保留しました（商品名・ファイル名は非表示）。"
            "KonoAsset+Plus の画面から手動でご確認ください。"
        )
    return {
        "importedCount": imported_count,
        "createdNewCount": created_new_count,
        "skippedSensitiveCount": skipped_sensitive_count,
        "items": registered_items,
        "privacyNote": note,
    }
