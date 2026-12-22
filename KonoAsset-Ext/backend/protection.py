"""Shared metadata transaction and v3 validation."""
from functools import wraps
from threading import RLock
from weakref import WeakValueDictionary
from uuid import UUID
from contextlib import ExitStack
import shutil

lock = RLock()
_library_locks = WeakValueDictionary()


def library_lock(path):
    key = path.resolve()
    with lock:
        return _library_locks.setdefault(key, RLock())


def services(fn):
    @wraps(fn)
    def call(self, *args, **kwargs):
        with self._service_lock:
            return fn(self, *args, **kwargs)
    return call


def synchronized(fn):
    @wraps(fn)
    def call(*args, **kwargs):
        # Store, manager and context share a lock even when reopened at the same path.
        guard = next((obj._library_lock for obj in (*args[:2], kwargs.get("store"))
                      if "_library_lock" in getattr(obj, "__dict__", {})), lock)
        with guard:
            return fn(*args, **kwargs)
    return call


def registration(fn):
    @wraps(fn)
    def call(*args, **kwargs):
        store = kwargs.get("store") or args[1]
        with store.lock, ExitStack() as undo:
            store.check_write(kwargs.get("allow_if_running", False))
            store.undo = undo
            try:
                from .hash_index import SidecarDB
                db = kwargs.get("db") or args[0]
                if isinstance(db, SidecarDB):
                    with db.registration_transaction():
                        result = fn(*args, **kwargs)
                else:
                    result = fn(*args, **kwargs)
                undo.pop_all()
                return result
            finally:
                store.undo = None
    return call


def validate(raw, filename):
    if not isinstance(raw, dict) or type(raw.get("version")) is not int or raw["version"] != 3 or not isinstance(raw.get("data"), list):
        raise ValueError(f"Unsupported metadata: {filename}")
    seen = set()
    for item in raw["data"]:
        try:
            uid = UUID(str(item["id"]))
            desc = item["description"]
            valid = uid not in seen and all(isinstance(desc[k], str) for k in ("name", "creator"))
            seen.add(uid)
            valid &= isinstance(desc["tags"], list) and all(isinstance(x, str) for x in desc["tags"])
            valid &= isinstance(desc["dependencies"], list) and all(UUID(str(x)) for x in desc["dependencies"])
            valid &= type(desc["createdAt"]) is int and -(2**63) <= desc["createdAt"] < 2**63
            for k in ("memo", "imageFilename"):
                valid &= desc.get(k) is None or isinstance(desc[k], str)
            for k, low, high in (("boothItemId", 0, 2**64), ("publishedAt", -2**63, 2**63)):
                valid &= desc.get(k) is None or type(desc[k]) is int and low <= desc[k] < high
            if filename != "avatars.json":
                valid &= isinstance(item["category"], str)
            if filename == "avatarWearables.json":
                valid &= isinstance(item["supportedAvatars"], list) and all(isinstance(x, str) for x in item["supportedAvatars"])
            if not valid:
                raise ValueError()
        except (KeyError, TypeError, ValueError) as exc:
            raise ValueError(f"Invalid v3 record: {filename}") from exc
    return raw


def write_unique(dest, writer):
    for i in range(100000):
        candidate = dest if not i else dest.with_name(f"{dest.stem} ({i}){dest.suffix}")
        try:
            output = candidate.open("xb")
        except FileExistsError:
            continue
        try:
            with output:
                writer(output)
            return candidate
        except BaseException:
            candidate.unlink(missing_ok=True)
            raise
    raise FileExistsError(dest)

def copy_unique(src, dest):
    def copy(output):
        with src.open("rb") as source:
            shutil.copyfileobj(source, output)
    return write_unique(dest, copy)


def memo_unique(dest, text):
    return write_unique(dest, lambda output: output.write(text.encode("utf-8")))
