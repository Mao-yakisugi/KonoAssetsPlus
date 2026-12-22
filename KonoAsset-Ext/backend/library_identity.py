"""Plus UUID と共有フォルダーのファイルIDを既存の保存領域に対応付ける。"""
import hashlib
import json
import os
from pathlib import Path
from uuid import UUID, uuid4
from .protection import synchronized


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def managed_files():
    base = os.environ.get("LOCALAPPDATA")
    if not base:
        return False
    local = Path(base) / "dev.konoassets.plus.app"
    return any((local / name).exists() for name in (
        "library-selection.json", "private-library.txt", "preference.json"))


def selection():
    try:
        return _selection()
    except (ValueError, TypeError, KeyError, AttributeError):
        return None


def _selection():
    if not os.environ.get("LOCALAPPDATA"):
        return None
    local = Path(os.environ["LOCALAPPDATA"]) / "dev.konoassets.plus.app"
    state = local / "library-selection.json"
    prefs = local / "preference.json"
    if not state.is_file() or not prefs.is_file():
        return None
    chosen = json.loads(state.read_text(encoding="utf-8"))
    if chosen.get("updating"):
        return None
    raw = json.loads(prefs.read_text(encoding="utf-8"))
    target = Path(raw.get("data", raw)["dataDirPath"])
    if target.is_absolute() and not target.is_dir():
        raise FileNotFoundError("既存の保存先に接続できません。Plus本体で再接続してください")
    if (not target.is_absolute() or target.resolve() != Path(chosen["path"]).resolve()
            or not target.is_dir() or type(chosen["shared"]) is not bool):
        return None
    marker = local / "private-library.txt"
    if chosen["shared"]:
        if chosen.get("uuid") is not None:
            return None
        if marker.is_file() and Path(marker.read_text(encoding="utf-8")).resolve() == target.resolve():
            return None
    if chosen["shared"] and os.name == "nt":
        stat = target.stat()
        birth = getattr(stat, "st_birthtime_ns", stat.st_ctime_ns)
        if chosen.get("created") != str(birth):
            return None
    if not chosen["shared"]:
        if not marker.is_file() or Path(marker.read_text(encoding="utf-8")).resolve() != target.resolve():
            return None
        identity = target / ".konoasset-plus.uuid"
        if not identity.is_file() or identity.read_text(encoding="ascii").strip() != chosen.get("uuid"):
            return None
    return {"konoasset_data_dir": str(target), "share_original": chosen["shared"]}


@synchronized
def plan_identity(cfg):
    root = cfg.konoasset_path.resolve()
    mode = cfg.environment
    legacy = digest(f"{mode}:{os.path.normcase(str(root))}")
    registry = cfg.plugin_path / "libraries" / "identities.json"
    records = json.loads(registry.read_text(encoding="utf-8")) if registry.exists() else {}
    if not isinstance(records, dict) or any(
            not isinstance(key, str) or len(key) != 64 or any(c not in "0123456789abcdef" for c in key)
            for key in records.values()):
        raise ValueError("ライブラリ識別情報が不正です")
    pending = "missing:" + legacy
    if not root.exists():
        if pending in records:
            return records[pending], registry, None
        key = pending
    else:
        if not root.is_dir():
            raise ValueError("ライブラリの保存先が不正です")
        stat = root.stat()
        folder = f"{mode}:{stat.st_dev}:{stat.st_ino}:{getattr(stat, 'st_birthtime_ns', 0)}"
        marker = root / ".konoasset-plus.uuid"
        key = folder
        if mode == "PLUS" and marker.is_file():
            key = "uuid:" + str(UUID(marker.read_text(encoding="ascii").strip()))
        if key in records:
            return records[key], registry, None
        if key.startswith("uuid:") and os.environ.get("LOCALAPPDATA"):
            state = Path(os.environ["LOCALAPPDATA"]) / "dev.konoassets.plus.app" / "library-selection.json"
            if state.is_file() and selection():
                chosen = json.loads(state.read_text(encoding="utf-8"))
                if chosen.get("uuid") == key[5:] and Path(chosen["path"]).resolve() == root:
                    for old in chosen.get("ancestors", []):
                        previous = "uuid:" + str(UUID(old))
                        if previous in records:
                            records[key] = records.pop(previous)
                            break
        if key not in records and folder in records and key != folder:
            # UUID 導入前から識別済みの専用フォルダーだけを引き継ぐ。
            records[key] = records.pop(folder)
    if key not in records:
        # 未作成のライブラリ用に準備した空の領域は初回のみ引き継ぐ。
        value = records.pop(pending, None)
        if not value:
            # A read must yield the same candidate without reserving it.
            value = digest("library:" + key)
            if value in records.values():
                value = digest("new:" + key + ":" + str(len(records)))
        records[key] = value
    return records[key], registry, records


def identify(cfg):
    return plan_identity(cfg)[0]


def atomic_bytes(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{uuid4()}.tmp")
    try:
        tmp.write_bytes(data)
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


def publish(registry, records):
    atomic_bytes(registry, json.dumps(records, indent=2).encode())


@synchronized
def activate(ctx, config_file, save):
    """サービス構築後に、所有者・設定・UUIDの関連付けをまとめて反映する。"""
    key, registry, records = plan_identity(ctx.config)
    if key != ctx.library_id:
        raise ValueError("ライブラリが変更されました。再試行してください")
    previous = {}
    for path, changed in ((config_file, save), (registry, records is not None)):
        if changed:
            previous[path] = path.read_bytes() if path.exists() else None
    try:
        with ctx.db._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            owner = conn.execute("SELECT id, destination FROM library_owner").fetchone()
            if owner and owner[0] != key:
                raise ValueError("SQLiteの所有者が一致しません")
            if not owner or owner[1] != str(ctx.library_root):
                conn.execute("INSERT INTO library_owner VALUES (?, ?) ON CONFLICT(id) "
                             "DO UPDATE SET destination=excluded.destination", (key, str(ctx.library_root)))
            if save:
                ctx.config.save(config_file)
            if records is not None:
                publish(registry, records)
    except BaseException:
        for path, data in reversed(previous.items()):
            if data is None:
                path.unlink(missing_ok=True)
            elif not path.exists() or path.read_bytes() != data:
                atomic_bytes(path, data)
        raise
