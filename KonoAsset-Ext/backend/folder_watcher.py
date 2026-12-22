"""サンドボックスフォルダ監視（標準ライブラリのみのポーリング方式）."""

from __future__ import annotations

import threading
from pathlib import Path
from typing import Any, Dict, List, Sequence, Tuple

from .hash_index import SidecarDB, compute_sha256


IGNORED_SUFFIXES = (".crdownload", ".part", ".tmp", ".download", ":Zone.Identifier")


class FolderWatcher:
    """指定フォルダの新着ファイルを検出し、SHA-256重複チェック付きでキューに登録する."""

    def __init__(
        self,
        db: SidecarDB,
        watch_dirs: Sequence[str],
        extensions: Sequence[str],
        interval_sec: float = 5.0,
    ) -> None:
        self.db = db
        self.watch_dirs = [Path(d) for d in watch_dirs]
        self.extensions = {ext.lower() for ext in extensions}
        self.interval_sec = interval_sec
        self._stop_event = threading.Event()
        self._thread: threading.Thread | None = None
        # (str(resolved_path), size, mtime_ns) -> (sha256, cached_item)
        self._stat_cache: Dict[str, Tuple[int, int, str]] = {}

    identity_check = None

    def scan_once(self) -> Dict[str, Any]:
        """監視フォルダを1回スキャンし、新規/重複ファイルをキューに積む.
        未変更ファイル（size, mtime_ns 一致）は SHA-256 再計算をスキップする。
        """
        if self.identity_check:
            self.identity_check()
        scanned = 0
        pending = 0
        duplicates = 0
        cache_hits = 0
        items: List[Dict[str, Any]] = []
        seen_paths: set[str] = set()

        for watch_dir in self.watch_dirs:
            if not watch_dir.exists() or not watch_dir.is_dir():
                continue
            for file_path in watch_dir.rglob("*"):
                if not file_path.is_file():
                    continue
                name_lower = file_path.name.lower()
                if any(name_lower.endswith(sfx.lower()) for sfx in IGNORED_SUFFIXES):
                    continue
                if self.extensions and file_path.suffix.lower() not in self.extensions:
                    continue

                try:
                    st = file_path.stat()
                except OSError:
                    continue

                scanned += 1
                key = str(file_path)
                seen_paths.add(key)
                size = st.st_size
                mtime_ns = st.st_mtime_ns

                cached = self._stat_cache.get(key)
                if cached and cached[0] == size and cached[1] == mtime_ns:
                    sha = cached[2]
                    cache_hits += 1
                else:
                    sha = compute_sha256(file_path)
                    self._stat_cache[key] = (size, mtime_ns, sha)

                matches = self.db.find_duplicates_by_hash(sha)
                dup_match = matches[0] if matches else None

                if self.identity_check:
                    self.identity_check()
                item = self.db.enqueue_watch_file(
                    file_path=file_path,
                    sha256=sha,
                    file_size=size,
                    duplicate_match=dup_match,
                )
                items.append(item)
                if item["status"] == "duplicate":
                    duplicates += 1
                elif item["status"] == "pending":
                    pending += 1

        # 削除されたファイルをキャッシュから掃除
        for stale_key in list(self._stat_cache.keys()):
            if stale_key not in seen_paths:
                self._stat_cache.pop(stale_key, None)

        return {
            "scannedFiles": scanned,
            "pendingCount": pending,
            "duplicateCount": duplicates,
            "cacheHits": cache_hits,
            "items": items,
        }

    def start_background(self) -> None:
        if self._thread and self._thread.is_alive():
            return
        self._stop_event.clear()
        self._thread = threading.Thread(target=self._run_loop, daemon=True)
        self._thread.start()

    def stop_background(self) -> None:
        self._stop_event.set()
        if self._thread:
            self._thread.join(timeout=2.0)

    def _run_loop(self) -> None:
        while not self._stop_event.is_set():
            try:
                self.scan_once()
            except Exception:
                pass
            self._stop_event.wait(self.interval_sec)
