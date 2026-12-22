"""KonoAsset+Plus helper utilities: backup rotation/delete & realtime download auto-link."""
from __future__ import annotations

import hashlib
import json
import re
import shutil
from contextlib import ExitStack
from .protection import copy_unique, synchronized
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Sequence


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def is_valid_backup_id(backup_id: str) -> bool:
    if not backup_id or not isinstance(backup_id, str):
        return False
    if "/" in backup_id or "\\" in backup_id or ".." in backup_id or "\x00" in backup_id:
        return False
    return backup_id.strip() == backup_id and backup_id not in (".", "..")


def _is_within_any_dir(target: Path, allowed_dirs: Sequence[Path]) -> bool:
    resolved_target = target.resolve()
    for base in allowed_dirs:
        try:
            resolved_base = base.resolve()
        except OSError:
            continue
        if resolved_target == resolved_base or resolved_base in resolved_target.parents:
            return True
    return False


@synchronized
def prune_backups(backups_dir: Path, keep: int = 10) -> dict[str, Any]:
    if not backups_dir.exists():
        return {"ok": True, "deleted": [], "kept": 0}
    resolved_root = backups_dir.resolve()
    entries = sorted(
        [
            p
            for p in backups_dir.iterdir()
            if (p.is_dir() or p.is_file()) and p.resolve().parent == resolved_root
        ],
        key=lambda p: p.name,
        reverse=True,
    )
    n = max(1, keep)
    to_keep = entries[:n]
    to_delete = entries[n:]
    deleted = []
    for p in to_delete:
        if p.resolve().parent != resolved_root:
            continue
        if p.is_dir():
            shutil.rmtree(p, ignore_errors=True)
        else:
            p.unlink(missing_ok=True)
        deleted.append(p.name)
    return {"ok": True, "deleted": deleted, "kept": len(to_keep)}


@synchronized
def delete_backup(backups_dir: Path, backup_id: str) -> dict[str, Any]:
    if not is_valid_backup_id(backup_id):
        return {"ok": False, "error": "invalid backup_id"}
    if not backups_dir.exists():
        return {"ok": False, "error": "backup not found"}
    resolved_root = backups_dir.resolve()
    target = backups_dir / backup_id
    try:
        resolved_target = target.resolve()
    except OSError:
        return {"ok": False, "error": "invalid backup_id"}
    if resolved_target.parent != resolved_root or not resolved_target.exists():
        return {"ok": False, "error": "backup not found"}
    if resolved_target.is_dir():
        shutil.rmtree(resolved_target)
    else:
        resolved_target.unlink()
    return {"ok": True, "deleted": resolved_target.name}


@synchronized
def record_auto_linked_download(
    plugin_dir: Path,
    payload: dict[str, Any],
    allowed_dirs: Sequence[Path] | None = None,
) -> dict[str, Any]:
    raw_filename = str(payload.get("filename") or "").strip()
    if not raw_filename:
        return {"ok": False, "error": "filename is required"}
    src = Path(raw_filename)
    ref = str(payload.get("referrer", "") or "")
    url = str(payload.get("url", "") or "")
    if not src.exists() or not src.is_file():
        return {"ok": False, "error": f"file not found: {src}"}

    effective_allowed = list(allowed_dirs) if allowed_dirs is not None else [
        Path.home() / "Downloads",
        plugin_dir,
    ]
    if not _is_within_any_dir(src, effective_allowed):
        return {"ok": False, "error": "source path is outside allowed directories"}

    m = re.search(r"/items/(\d+)", ref + " " + url)
    booth_id = m.group(1) if m else None
    file_hash = sha256_file(src)

    log_path = plugin_dir / "auto_linked_downloads.json"
    records = []
    if log_path.exists():
        try:
            records = json.loads(log_path.read_text(encoding="utf-8"))
        except (ValueError, OSError) as exc:
            raise ValueError("Cannot read download history") from exc

    if any(r.get("sha256") == file_hash for r in records):
        return {"ok": True, "duplicate": True, "sha256": file_hash, "booth_id": booth_id}

    mode = str(payload.get("mode", "copy") or "copy")
    if mode not in ("copy", "move", "move_backup"):
        return {"ok": False, "error": f"invalid mode: {mode}"}
    dest_dir = plugin_dir / "inbox_downloads" / (f"booth_{booth_id}" if booth_id else "other")
    dest_dir.mkdir(parents=True, exist_ok=True)
    with ExitStack() as undo:
        dest = copy_unique(src, dest_dir / src.name)
        def undo_copy():
            if mode != "copy" and not src.exists():
                shutil.move(str(dest), str(src))
            else:
                dest.unlink(missing_ok=True)
        undo.callback(undo_copy)
        if mode == "move_backup":
            orig_dir = src.parent / "_KonoAssets_originals"
            orig_dir.mkdir(exist_ok=True)
            original = copy_unique(src, orig_dir / src.name)
            undo.callback(original.unlink, missing_ok=True)
        entry = {
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "booth_id": booth_id,
            "stored_path": str(dest),
            "sha256": file_hash,
            "mode": mode,
        }
        records.insert(0, entry)
        tmp = log_path.with_suffix(".tmp")
        undo.callback(tmp.unlink, missing_ok=True)
        tmp.write_text(json.dumps(records, ensure_ascii=False, indent=2), encoding="utf-8")
        if mode != "copy":
            if sha256_file(src) != file_hash or sha256_file(dest) != file_hash:
                raise ValueError("Source changed during copy")
            src.unlink()
        tmp.replace(log_path)
        undo.pop_all()
    return {"ok": True, "duplicate": False, "entry": entry}


_CURRENCY_SYMBOL_MAP = (
    ("¥", "JPY"),
    ("￥", "JPY"),
    ("円", "JPY"),
    ("JPY", "JPY"),
    ("$", "USD"),
    ("USD", "USD"),
    ("€", "EUR"),
    ("EUR", "EUR"),
    ("£", "GBP"),
    ("GBP", "GBP"),
    ("₩", "KRW"),
    ("KRW", "KRW"),
)
_ISO_CURRENCY_RE = re.compile(r"^[A-Z]{3}$")
_PRICE_NUMBER_RE = re.compile(r"(\d[\d,]*(?:\.\d+)?)")


def parse_price_and_currency(raw_price: Any) -> tuple[int | float | None, str | None]:
    """価格文字列や数値から (price, ISO 4217 currency) を安全に抽出する."""
    if raw_price is None or isinstance(raw_price, bool):
        return (None, None)
    if isinstance(raw_price, (int, float)):
        if raw_price < 0:
            return (None, None)
        return (int(raw_price) if float(raw_price).is_integer() else round(float(raw_price), 2), None)

    text = str(raw_price).strip()
    if not text:
        return (None, None)

    upper = text.upper()
    currency: str | None = None
    for token, code in _CURRENCY_SYMBOL_MAP:
        if token.upper() in upper:
            currency = code
            break

    if re.search(r"(無料|free)", text, re.IGNORECASE):
        return (0, currency or "JPY")

    m = _PRICE_NUMBER_RE.search(text)
    if not m:
        return (None, currency)
    num_str = m.group(1).replace(",", "")
    try:
        val = float(num_str)
    except ValueError:
        return (None, currency)
    if val < 0:
        return (None, currency)
    price: int | float = int(val) if val.is_integer() else round(val, 2)
    return (price, currency)


def normalize_item_meta(
    raw_meta: Any,
    *,
    fallback_source: str = "",
    fallback_price: Any = None,
) -> dict[str, Any] | None:
    """Option A 標準の静的JSONメタ情報 { source, price, currency, capturedAt } を正規化する."""
    src_dict = raw_meta if isinstance(raw_meta, dict) else {}

    source = str(src_dict.get("source") or fallback_source or "").strip().lower()[:40]
    price: int | float | None = None
    currency: str | None = None

    raw_price = src_dict.get("price")
    if raw_price is not None and not isinstance(raw_price, bool):
        parsed_price, parsed_curr = parse_price_and_currency(raw_price)
        price = parsed_price
        currency = parsed_curr
    elif fallback_price is not None:
        parsed_price, parsed_curr = parse_price_and_currency(fallback_price)
        price = parsed_price
        currency = parsed_curr

    raw_curr = str(src_dict.get("currency") or "").strip().upper()
    if _ISO_CURRENCY_RE.match(raw_curr):
        currency = raw_curr

    captured_at = str(src_dict.get("capturedAt") or "").strip()[:40]
    if not source and price is None and currency is None and not captured_at:
        return None
    if not captured_at:
        captured_at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    return {
        "source": source or "",
        "price": price,
        "currency": currency,
        "capturedAt": captured_at,
    }
