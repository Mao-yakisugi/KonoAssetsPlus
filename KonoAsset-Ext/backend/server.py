"""ゼロ依存のローカルHTTP REST APIサーバー（Phase 1 + Phase 2、将来Rust/Axumへ差し替え可能）."""

from __future__ import annotations

try:
    from backend import kap_plus_helpers as _kap_helpers
except ImportError:
    import kap_plus_helpers as _kap_helpers

import argparse
from collections import deque
import sqlite3
from copy import copy
from .library_identity import activate, plan_identity, selection, managed_files
import html as _html
import json
import os
import re
import secrets
import subprocess
import sys
import threading
import time
import uuid
import webbrowser
from dataclasses import asdict, replace
from datetime import datetime, timezone
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import parse_qs, unquote, urlparse

APP_VERSION = "0.1.0-beta.2"
MAX_JSON_BODY_BYTES = 10 * 1024 * 1024  # 10 MiB
_SERVICE_REBUILD_KEYS = frozenset(
    {
        "konoasset_data_dir",
        "plugin_data_dir",
        "watch_dirs",
        "watch_extensions",
        "share_original",
        "max_backups",
        "watch_interval_sec",
    }
)
_CONFIG_WRITABLE_KEYS = (
    "konoasset_data_dir",
    "plugin_data_dir",
    "watch_dirs",
    "watch_extensions",
    "unity_projects",
    "share_original",
    "booth_auto_mode",
    "booth_auto_register_purchased",
    "booth_capture_unpurchased",
    "auto_flush_on_exit",
    "allow_write_while_running",
    "ui_theme",
    "ui_lang",
    "ui_lang_auto",
    "max_backups",
)


class PayloadTooLargeError(ValueError):
    """HTTP 413 Request Entity Too Large."""


def _safe_print(text: str) -> None:
    """非UTF-8標準出力（英語Windowsのcp1252等）でもUnicodeEncodeErrorで落とさず出力する。"""
    stream = sys.stdout
    if stream is None:
        return
    try:
        print(text, file=stream)
    except UnicodeEncodeError:
        enc = getattr(stream, "encoding", None) or "ascii"
        safe_text = str(text).encode(enc, errors="replace").decode(enc, errors="replace")
        print(safe_text, file=stream)

from .auto_categorizer import (
    CategoryRulesStore,
    apply_category_assignments,
    preview_auto_categorize,
)
from .backup_manager import BackupManager
from .booth_importer import (
    enrich_crawl_list_with_konoasset,
    fetch_booth_item_json,
    fetch_crawl_items_meta,
    handle_booth_auto_capture,
    parse_booth_urls,
    register_booth_items_to_konoasset,
)
from .config import (
    DEFAULT_APP_SHORTCUT_BINDINGS,
    PluginConfig,
    SUPPORTED_UI_LANGS,
    merge_app_shortcut_bindings,
    normalize_app_shortcut_key,
    normalize_ui_lang,
)
from . import box_share_codec as _box_share_codec
from . import mcp_server as _mcp_server
from . import migration_bundle as _migration_bundle
from . import plugin_loader as _plugin_loader
from . import sensitive_filter as _sensitive_filter
from .plugin_process_manager import PluginProcessManager
from .window_switcher import HotkeyError, UnityWindowSwitcher, parse_hotkey
from .download_importer import (
    archive_original_file_to_asset,
    discover_browser_history_dbs,
    import_downloads_to_konoasset,
    scan_browser_downloads,
    windows_path_to_wsl,
)
from .folder_watcher import FolderWatcher
from .hash_index import SidecarDB
from .konoasset_store import KonoAssetRunningError, KonoAssetStore, is_konoasset_running
from .license_manager import save_licenses_bulk
from .organizer import bulk_update_assets, classify_missing_fields, find_unclassified_assets
from .outfit_manager import build_outfit_credits, send_outfit_to_unity
from .shared_bodies import SharedBodiesStore, find_compatible_assets, suggest_avatar_compat_tags
from .storage_analyzer import analyze_storage
from .statistics_api import statistics
from .protection import services, synchronized
from .unity_handoff import inspect_unity_projects, list_asset_unity_files, send_asset_file_to_unity
from .update_checker import check_booth_updates
from .vtyle_importer import (
    fetch_vtyle_product_meta,
    parse_vtyle_urls,
    register_vtyle_items_to_konoasset,
)




_ORIGIN_RE = re.compile(r"^(?:https?|chrome-extension|moz-extension|tauri)://[^\s/]+$", re.IGNORECASE)
_BOOTH_URL_RE = re.compile(r"https?://(?:[a-z0-9-]+\.)?booth\.pm/(?:[a-z-]+/)?items/(\d+)(?:[^\s]*)?", re.IGNORECASE)


def _normalize_allowed_origins(raw_origins: Any) -> List[str]:
    if not isinstance(raw_origins, list):
        raise ValueError("allowedOrigins must be a list of origin strings")
    cleaned: List[str] = []
    seen = set()
    for item in raw_origins:
        val = str(item or "").strip().rstrip("/")
        if not val:
            continue
        if not _ORIGIN_RE.match(val):
            raise ValueError(f"不正なオリジン形式です: {val}（例: http://localhost:3000）")
        if val not in seen:
            seen.add(val)
            cleaned.append(val)
    return cleaned


def _parse_shared_box_input(
    raw_payload: Any = None,
    raw_text: str = "",
) -> Tuple[Dict[str, Any], str]:
    """Parse KAPB compact share code, legacy/future JSON, or shareText / BOOTH URL list."""
    return _box_share_codec.parse_shared_box_input(raw_payload=raw_payload, raw_text=raw_text)


def _match_shared_box_items(
    all_assets: List[Dict[str, Any]],
    raw_items: List[Any],
) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """Match shared box items against local library (BOOTH ID first, then name+creator)."""
    by_booth_id: Dict[int, Dict[str, Any]] = {}
    by_name_creator: Dict[Tuple[str, str], Dict[str, Any]] = {}
    for a in all_assets:
        aid = str(a.get("id") or "")
        desc = a.get("description") or {}
        bid_val = desc.get("boothItemId")
        if bid_val is not None and str(bid_val).strip().isdigit():
            by_booth_id.setdefault(int(str(bid_val).strip()), a)
        nm = str(desc.get("name") or "").strip().lower()
        cr = str(desc.get("creator") or "").strip().lower()
        if nm:
            by_name_creator.setdefault((nm, cr), a)

    matched_entries: List[Dict[str, Any]] = []
    matched_seen = set()
    unmatched_items: List[Dict[str, Any]] = []
    for item in raw_items[:500]:
        if not isinstance(item, dict):
            continue
        nm_raw = str(item.get("name") or "").strip()
        raw_bid = item.get("boothItemId")
        bid_int = int(str(raw_bid).strip()) if raw_bid is not None and str(raw_bid).strip().isdigit() else None
        booth_url = str(item.get("boothUrl") or "").strip()
        if bid_int is None and booth_url:
            m_u = _BOOTH_URL_RE.search(booth_url)
            if m_u:
                bid_int = int(m_u.group(1))
        if not nm_raw and bid_int is not None:
            nm_raw = f"BOOTH #{bid_int}"
        if not nm_raw:
            continue
        cr_raw = str(item.get("creator") or "").strip()
        matched_asset: Optional[Dict[str, Any]] = None
        if bid_int is not None:
            matched_asset = by_booth_id.get(bid_int)
        if not matched_asset:
            matched_asset = by_name_creator.get((nm_raw.lower(), cr_raw.lower()))
        if matched_asset:
            maid = str(matched_asset.get("id") or "")
            if maid and maid not in matched_seen:
                matched_seen.add(maid)
                mdesc = matched_asset.get("description") or {}
                matched_entries.append(
                    {
                        "assetId": maid,
                        "name": str(mdesc.get("name") or nm_raw),
                        "creator": str(mdesc.get("creator") or cr_raw),
                        "boothItemId": mdesc.get("boothItemId") or bid_int,
                    }
                )
        else:
            unmatched_items.append(
                {
                    "name": nm_raw,
                    "creator": cr_raw,
                    "assetType": str(item.get("assetType") or ""),
                    "category": str(item.get("category") or ""),
                    "boothItemId": bid_int,
                    "boothUrl": booth_url or (f"https://booth.pm/ja/items/{bid_int}" if bid_int else ""),
                    "tags": item.get("tags") if isinstance(item.get("tags"), list) else [],
                    "supportedAvatars": item.get("supportedAvatars")
                    if isinstance(item.get("supportedAvatars"), list)
                    else [],
                    "memo": _sensitive_filter.scrub_text_of_local_files(str(item.get("memo") or "")),
                }
            )
    return matched_entries, unmatched_items


_EXT_GUIDE_LANGS = frozenset({"ja", "en", "ko", "zh-CN", "zh-TW"})


def _resolve_extension_guide_file(extension_dir: Path) -> Optional[Path]:
    ext = extension_dir.resolve()
    candidates = (
        ext.parent / "docs" / "extension-setup-guide.html",
        ext.parent.parent / "docs" / "extension-setup-guide.html",
        ext / "extension-setup-guide.html",
    )
    for cand in candidates:
        try:
            if cand.is_file():
                return cand.resolve()
        except OSError:
            continue
    return None


def _open_directory_in_os(target: Path) -> None:
    if os.name == "nt":
        os.startfile(str(target))  # type: ignore[attr-defined]
    elif sys.platform == "darwin":
        subprocess.Popen(["open", str(target)])
    else:
        subprocess.Popen(["xdg-open", str(target)])


class AppContext:
    def __init__(self, config_file: Path, extension_dir: Path, *, allow_offline=False) -> None:
        self._service_lock = threading.RLock()
        self.config_file = config_file
        self.extension_dir = extension_dir
        self._browser_ext_lock = threading.Lock()
        self._browser_ext_state: Dict[str, Any] = {
            "lastSeenAt": None,
            "lastSeenEpoch": 0.0,
            "version": "",
            "browser": "",
        }
        self.config = PluginConfig.load_or_default(config_file)
        if config_file.parent.name == "plugin_data_test" or self.config.port == 18322:
            self.config.port = 18322
            self.config.verify_target(self.config.konoasset_path)
        self._managed = threading.Event()
        self.library_id = None
        self.watcher = None
        self.process_manager = PluginProcessManager(
            max_processes=self.config.max_native_plugin_processes
        )
        self.bundled_plugins_dir = extension_dir.parent / "bundled_plugins"
        try:
            self.hotkey_manager = UnityWindowSwitcher(
                enabled=self.config.unity_toggle_hotkey_enabled,
                hotkey=self.config.unity_toggle_hotkey,
            )
        except HotkeyError:
            self.hotkey_manager = UnityWindowSwitcher(enabled=False, hotkey="F9")
        try:
            self._initialize()
        except (ValueError, OSError, KeyError, TypeError, AttributeError, sqlite3.Error) as exc:
            if not allow_offline:
                raise
            _safe_print(f"[konoasset-ext] library unavailable: {exc}")
        self._exit_watch_stop = threading.Event()
        self._exit_watch_thread: threading.Thread | None = None
        self._was_konoasset_running = False
        self._mcp_r18_session_override = False
        self._external_audit_log: deque = deque(maxlen=100)
        self._external_audit_lock = threading.Lock()

    @property
    def managed(self):
        return self._managed.is_set()

    def record_browser_extension_ping(self, version: str = "", browser: str = "") -> Dict[str, Any]:
        safe_ver = re.sub(r"[^A-Za-z0-9._+-]", "", str(version or "").strip())[:32]
        safe_browser = re.sub(r"[^A-Za-z0-9 ._-]", "", str(browser or "").strip())[:32]
        now_iso = datetime.now(timezone.utc).isoformat(timespec="seconds")
        now_epoch = time.time()
        with self._browser_ext_lock:
            self._browser_ext_state["lastSeenAt"] = now_iso
            self._browser_ext_state["lastSeenEpoch"] = now_epoch
            if safe_ver:
                self._browser_ext_state["version"] = safe_ver
            if safe_browser:
                self._browser_ext_state["browser"] = safe_browser
        return self.get_browser_extension_status()

    def get_browser_extension_status(self) -> Dict[str, Any]:
        with self._browser_ext_lock:
            last_epoch = float(self._browser_ext_state.get("lastSeenEpoch") or 0.0)
            last_seen = self._browser_ext_state.get("lastSeenAt")
            version = str(self._browser_ext_state.get("version") or "")
            browser = str(self._browser_ext_state.get("browser") or "")
        connected = bool(last_epoch > 0 and (time.time() - last_epoch) <= 86400.0)
        return {
            "connected": connected,
            "lastSeenAt": last_seen,
            "version": version,
            "browser": browser,
        }

    def get_extension_setup_info(self, port: int) -> Dict[str, Any]:
        ext_dir = self.extension_dir.resolve()
        manifest_path = (ext_dir / "manifest.json").resolve()
        manifest_exists = manifest_path.is_file()
        guide_file = _resolve_extension_guide_file(ext_dir)
        return {
            "ok": True,
            "extensionDir": str(ext_dir),
            "manifestPath": str(manifest_path),
            "manifestExists": manifest_exists,
            "guideAvailable": guide_file is not None,
            "guideUrl": f"http://127.0.0.1:{port}/extension-setup-guide.html",
            "browserExtension": self.get_browser_extension_status(),
        }

    def _approved(self):
        if self.config.port != 18322 and (self.managed or managed_files()):
            self._managed.set()
            approved = selection()
            if not approved:
                raise ValueError("Plus本体で保存先と共有承認を確認し、再接続してください")
            candidate = replace(self.config, **approved)
            candidate.verify_target(candidate.konoasset_path)
            return approved
        return None

    def _initialize(self):
        approved = self._approved()
        staged = object.__new__(AppContext)
        staged._managed = self._managed
        staged.config = replace(self.config, **(approved or {}))
        staged._rebuild_services()
        activate(staged, self.config_file, staged.config != self.config)
        self.__dict__.update(vars(staged))

    @services
    def snapshot(self):
        if self.library_id is None:
            try:
                self._initialize()
            except (ValueError, OSError, KeyError, TypeError, AttributeError):
                self._was_konoasset_running = False
                raise
            if self.config.watch_dirs and self._exit_watch_thread:
                self.watcher.start_background()
        try:
            approved = self._approved()
        except (ValueError, OSError, KeyError, TypeError, AttributeError):
            self._was_konoasset_running = False
            return copy(self)
        if approved and any(getattr(self.config, k) != v for k, v in approved.items()):
            self.update_config(approved)
        else:
            key, _, registration = plan_identity(self.config)
            if key != self.library_id:
                self.update_config({})
            elif registration is not None:
                activate(self, self.config_file, False)
        return copy(self)

    @synchronized
    def restore(self, backup_id, allow_running, mode="partial", expected_removed=None):
        self.store.check_write(allow_running)
        return self.backup_manager.restore_backup(backup_id, mode=mode, expected_removed=expected_removed)

    @synchronized
    def flush_pending_purchased(self, *, allow_if_running: bool = False) -> Dict[str, Any]:
        """自動登録を保留した購入済み商品だけを登録する。"""
        if self.managed:
            self.check_identity()
        pending_ids = [
            int(item["booth_item_id"])
            for item in self.db.list_booth_crawl_items()
            if item.get("list_type") == "purchased" and item.get("status") == "pending"
        ]
        if not pending_ids:
            return {"registeredCount": 0, "skippedExistingCount": 0, "pendingCount": 0}
        return register_booth_items_to_konoasset(
            db=self.db,
            store=self.store,
            booth_item_ids=pending_ids,
            asset_type="AvatarWearable",
            default_category="",
            default_tags=["自動登録"],
            skip_existing=True,
            allow_if_running=allow_if_running,
            category_rules=self.rules_store.load(),
            auto_categorize=True,
            shared_body_groups=self.shared_bodies_store.load(),
            expand_shared_bodies=True,
        )

    @synchronized
    def on_process_state(self, running_now):
        if getattr(self, "managed", False) is True and not self.target_matches():
            self._was_konoasset_running = False
            return
        if running_now is None:
            return
        if (self._was_konoasset_running and running_now is False
                and self.config.auto_flush_on_exit and self.config.booth_auto_register_purchased):
            self.flush_pending_purchased(allow_if_running=False)
        self._was_konoasset_running = running_now

    def pending_count(self):
        with self.db._connect() as conn:
            return conn.execute(
                "SELECT COUNT(*) FROM booth_crawl_list WHERE list_type='purchased' AND status='pending'"
            ).fetchone()[0]

    def start_exit_watcher(self) -> None:
        if self._exit_watch_thread and self._exit_watch_thread.is_alive():
            return
        self._exit_watch_stop.clear()
        # 起動時は保留件数を確認し、共有中は実際の終了まで書き込まない。
        running = is_konoasset_running()
        pending = self.pending_count() if self.library_id else 0
        self._was_konoasset_running = running is True or (
            not self.config.share_original and pending > 0
        )

        def _loop() -> None:
            while not self._exit_watch_stop.wait(4.0):
                try:
                    self.snapshot()
                    self.on_process_state(is_konoasset_running())
                except Exception as exc:
                    _safe_print(f"[konoasset-ext] exit watcher error: {exc}")

        self._exit_watch_thread = threading.Thread(target=_loop, daemon=True)
        self._exit_watch_thread.start()

    def stop_exit_watcher(self) -> None:
        self._exit_watch_stop.set()
        if self._exit_watch_thread:
            self._exit_watch_thread.join(timeout=1.5)

    def stop_all_native_plugins(self) -> None:
        if getattr(self, "process_manager", None) is not None:
            self.process_manager.stop_all()

    def record_external_audit(
        self,
        *,
        channel: str,
        action: str,
        status: int,
        token_scope: str = "none",
        r18_blocked: bool = False,
        detail: str = "",
    ) -> None:
        """Record sanitized external MCP/REST API access metadata (never logs secrets or file paths)."""
        entry = {
            "at": datetime.now(timezone.utc).isoformat(),
            "channel": str(channel or "rest"),
            "action": str(action or "")[:120],
            "status": int(status),
            "tokenScope": str(token_scope or "none"),
            "r18Blocked": bool(r18_blocked),
            "detail": _sensitive_filter.scrub_text_of_local_files(str(detail or ""))[:140],
        }
        with self._external_audit_lock:
            self._external_audit_log.appendleft(entry)

    def list_external_audit(self, limit: int = 50) -> List[Dict[str, Any]]:
        n = max(1, min(int(limit or 50), 100))
        with self._external_audit_lock:
            return list(self._external_audit_log)[:n]

    def clear_external_audit(self) -> int:
        with self._external_audit_lock:
            count = len(self._external_audit_log)
            self._external_audit_log.clear()
            return count

    @services
    def update_mcp_config(
        self,
        *,
        enabled: bool | None = None,
        rest_api_enabled: bool | None = None,
        allow_write: bool | None = None,
        rotate_token: bool = False,
        r18_import_enabled: bool | None = None,
        allowed_origins: List[str] | None = None,
        sensitive_keywords: List[str] | None = None,
    ) -> Dict[str, Any]:
        candidate = replace(self.config)
        was_mcp_enabled = bool(candidate.mcp_enabled)
        was_rest_enabled = bool(getattr(candidate, "rest_api_enabled", False))
        if enabled is not None:
            candidate.mcp_enabled = bool(enabled)
            # Backwards-compatible default: enabling MCP hub without explicit restApiEnabled also enables REST API v1
            if candidate.mcp_enabled and rest_api_enabled is None:
                candidate.rest_api_enabled = True
        if rest_api_enabled is not None:
            candidate.rest_api_enabled = bool(rest_api_enabled)
        # Fail-safe: toggling MCP or REST API always resets any one-shot session R-18 override
        if candidate.mcp_enabled != was_mcp_enabled or candidate.rest_api_enabled != was_rest_enabled:
            self._mcp_r18_session_override = False
        if allow_write is not None:
            candidate.mcp_allow_write = bool(allow_write)
        if r18_import_enabled is not None:
            candidate.r18_import_enabled = bool(r18_import_enabled)
        if allowed_origins is not None:
            candidate.allowed_origins = _normalize_allowed_origins(allowed_origins)
        if sensitive_keywords is not None:
            candidate.sensitive_keywords = _sensitive_filter.normalize_keywords(sensitive_keywords)
        if rotate_token or ((candidate.mcp_enabled or candidate.rest_api_enabled) and not candidate.mcp_token):
            candidate.mcp_token = secrets.token_urlsafe(24)
        candidate.save(self.config_file)
        self.config = candidate
        return {
            "mcp_enabled": candidate.mcp_enabled,
            "rest_api_enabled": bool(candidate.rest_api_enabled),
            "mcp_allow_write": candidate.mcp_allow_write,
            "mcp_token": candidate.mcp_token,
            "r18_import_enabled": candidate.r18_import_enabled,
            "mcp_r18_mode": _sensitive_filter.get_mcp_r18_mode(
                candidate, session_override=self._mcp_r18_session_override
            ),
            "mcp_r18_session_active": bool(self._mcp_r18_session_override),
            "mcp_r18_persistent": bool(candidate.mcp_r18_allow_persistent),
            "mcp_local_full_token_enabled": bool(candidate.mcp_local_full_token_enabled),
            "mcp_local_full_token": candidate.mcp_local_full_token,
            "allowed_origins": list(candidate.allowed_origins),
            "sensitive_keywords": list(candidate.sensitive_keywords),
        }

    @services
    def kill_switch_external_access(self, *, rotate_tokens: bool = False) -> Dict[str, Any]:
        """Emergency one-click shutdown of MCP, External REST API, write mode, and R-18 permissions."""
        candidate = replace(self.config)
        candidate.mcp_enabled = False
        candidate.rest_api_enabled = False
        candidate.mcp_allow_write = False
        candidate.mcp_r18_allow_persistent = False
        candidate.mcp_local_full_token_enabled = False
        candidate.allow_native_plugins = False
        self._mcp_r18_session_override = False
        if rotate_tokens:
            candidate.mcp_token = secrets.token_urlsafe(24)
            if candidate.mcp_local_full_token:
                candidate.mcp_local_full_token = "kap_local_" + secrets.token_urlsafe(24)
        candidate.save(self.config_file)
        self.config = candidate
        self.stop_all_native_plugins()
        self.record_external_audit(
            channel="system",
            action="kill_switch",
            status=200,
            token_scope="internal",
            r18_blocked=False,
            detail="rotate_tokens=true" if rotate_tokens else "all external access disabled",
        )
        return {
            "ok": True,
            "enabled": False,
            "restApiEnabled": False,
            "allowWrite": False,
            "mcpR18Mode": "off",
            "localFullTokenEnabled": False,
            "rotatedTokens": bool(rotate_tokens),
        }

    @services
    def set_mcp_r18_access(
        self,
        *,
        mode: str,
        acknowledged_warning: bool = False,
    ) -> Dict[str, Any]:
        """Configure MCP/API R-18 access: 'off' | 'session' (resets on restart/toggle) | 'persistent' (saved)."""
        clean_mode = str(mode or "").strip().lower()
        if clean_mode not in ("off", "session", "persistent"):
            raise ValueError("mode must be 'off', 'session', or 'persistent'")
        if clean_mode in ("session", "persistent") and not acknowledged_warning:
            raise ValueError("acknowledgedWarning must be true to enable R-18 access for MCP/API")

        candidate = replace(self.config)
        if clean_mode == "off":
            self._mcp_r18_session_override = False
            candidate.mcp_r18_allow_persistent = False
        elif clean_mode == "session":
            self._mcp_r18_session_override = True
            candidate.mcp_r18_allow_persistent = False
        elif clean_mode == "persistent":
            self._mcp_r18_session_override = False
            candidate.mcp_r18_allow_persistent = True

        candidate.save(self.config_file)
        self.config = candidate
        return {
            "ok": True,
            "mode": _sensitive_filter.get_mcp_r18_mode(
                candidate, session_override=self._mcp_r18_session_override
            ),
            "sessionActive": bool(self._mcp_r18_session_override),
            "persistent": bool(candidate.mcp_r18_allow_persistent),
        }

    @services
    def update_mcp_local_full_token(
        self,
        *,
        enabled: bool | None = None,
        rotate: bool = False,
        acknowledged_warning: bool = False,
    ) -> Dict[str, Any]:
        candidate = replace(self.config)
        if enabled is True and not candidate.mcp_local_full_token_enabled and not acknowledged_warning:
            raise ValueError("acknowledgedWarning must be true to enable Local-LLM Full Access Token")
        if enabled is not None:
            candidate.mcp_local_full_token_enabled = bool(enabled)
        if rotate or (candidate.mcp_local_full_token_enabled and not candidate.mcp_local_full_token):
            candidate.mcp_local_full_token = "kap_local_" + secrets.token_urlsafe(24)
        candidate.save(self.config_file)
        self.config = candidate
        return {
            "ok": True,
            "localFullTokenEnabled": bool(candidate.mcp_local_full_token_enabled),
            "localFullToken": candidate.mcp_local_full_token if candidate.mcp_local_full_token_enabled else "",
        }

    @services
    def set_native_plugin_policy(self, allow_native: bool) -> Dict[str, Any]:
        candidate = replace(self.config)
        candidate.allow_native_plugins = bool(allow_native)
        candidate.save(self.config_file)
        self.config = candidate
        if not candidate.allow_native_plugins:
            self.stop_all_native_plugins()
        return {"ok": True, "allowNativePlugins": candidate.allow_native_plugins}

    @services
    def update_shortcut_config(
        self,
        *,
        unity_toggle_enabled: bool | None = None,
        unity_toggle_hotkey: str | None = None,
        app_shortcuts_enabled: bool | None = None,
        app_shortcut_bindings: Dict[str, Any] | None = None,
        reset_app_shortcuts: bool = False,
    ) -> Dict[str, Any]:
        candidate = replace(self.config)
        if unity_toggle_hotkey is not None:
            parsed = parse_hotkey(unity_toggle_hotkey)
            candidate.unity_toggle_hotkey = parsed.canonical
        if unity_toggle_enabled is not None:
            candidate.unity_toggle_hotkey_enabled = bool(unity_toggle_enabled)
        if app_shortcuts_enabled is not None:
            candidate.app_shortcuts_enabled = bool(app_shortcuts_enabled)
        if reset_app_shortcuts:
            candidate.app_shortcut_bindings = {}
        elif app_shortcut_bindings is not None:
            merged = dict(candidate.app_shortcut_bindings or {})
            for action, raw_val in app_shortcut_bindings.items():
                if action not in DEFAULT_APP_SHORTCUT_BINDINGS:
                    continue
                if raw_val is None:
                    merged.pop(action, None)
                    continue
                try:
                    merged[action] = normalize_app_shortcut_key(raw_val)
                except ValueError as exc:
                    raise HotkeyError(str(exc)) from exc
            candidate.app_shortcut_bindings = merged
        candidate.save(self.config_file)
        self.config = candidate
        status = self.hotkey_manager.configure(
            enabled=candidate.unity_toggle_hotkey_enabled,
            hotkey=candidate.unity_toggle_hotkey,
        )
        return {
            "ok": True,
            "appShortcutsEnabled": bool(candidate.app_shortcuts_enabled),
            "appShortcutBindings": merge_app_shortcut_bindings(candidate.app_shortcut_bindings),
            "defaultAppShortcutBindings": dict(DEFAULT_APP_SHORTCUT_BINDINGS),
            "unityToggle": status,
        }

    @services
    def ensure_initial_bundled_plugins(self) -> Dict[str, Any]:
        """Install official bundled plugins once on initial startup if not yet initialized."""
        if self.config.bundled_plugins_initialized:
            return {"ok": True, "skipped": True, "reason": "already_initialized"}
        if not self.bundled_plugins_dir.is_dir():
            return {"ok": True, "skipped": True, "reason": "no_bundled_dir"}
        plugins_dir = self.config.plugin_path / "plugins"
        res = _plugin_loader.install_bundled_plugins(
            self.bundled_plugins_dir,
            plugins_dir,
            overwrite=False,
            enable=None,
        )
        # Only mark initialized when at least one bundled plugin was found/processed
        if res.get("installed") or res.get("skipped"):
            candidate = replace(self.config, bundled_plugins_initialized=True)
            candidate.save(self.config_file)
            self.config = candidate
        return res

    def _rebuild_services(self) -> None:
        self.library_id = self.config.library_id
        self.library_root = self.config.konoasset_path.resolve()
        library_dir = self.config.plugin_path / "libraries" / self.library_id
        self.backup_manager = BackupManager(
            konoasset_data_dir=self.library_root,
            backups_dir=library_dir / "backups",
            max_backups=self.config.max_backups,
        )
        self.store = KonoAssetStore(
            data_dir=self.library_root,
            backup_manager=self.backup_manager,
        )
        self._library_lock = self.store.lock
        self.backup_manager.library_id = self.library_id
        bound = self.library_id
        root = self.library_root
        cfg = self.config

        def check_identity():
            if cfg.port != 18322 and (self.managed or managed_files()):
                self._managed.set()
                if not selection():
                    raise ValueError("Plus本体の保存先と共有承認を確認してください")
                cfg.verify_target(root)
            if cfg.library_id != bound:
                raise ValueError("ライブラリが入れ替わりました。再読み込みしてください")

        def verify(target):
            check_identity()
            if not target.is_dir():
                raise FileNotFoundError("保存先に再接続してください")
            cfg.verify_target(target)

        self.check_identity = check_identity
        self.backup_manager.identity_check = check_identity
        self.store.shared = cfg.share_original
        self.store.verify_target = verify
        self.db = SidecarDB(library_dir / "sidecar.sqlite3")
        with self.db._connect() as conn:
            conn.execute("CREATE TABLE IF NOT EXISTS library_owner (id TEXT PRIMARY KEY, destination TEXT)")
            owner = conn.execute("SELECT id, destination FROM library_owner").fetchone()
            if owner and owner[0] != self.library_id:
                raise ValueError("SQLiteの登録先が一致しません")
            if owner and self.config.environment == "PLUS":
                previous = Path(owner[1]).resolve()
                old = previous / ".konoasset-plus.uuid"
                new = self.library_root / ".konoasset-plus.uuid"
                if (previous != self.library_root and old.is_file() and new.is_file()
                        and old.read_bytes().strip() == new.read_bytes().strip()):
                    raise ValueError("別の保存先に同じライブラリUUIDがあります")
            check_identity()

        self.rules_store = CategoryRulesStore(self.config.plugin_path / "category_rules.json")
        self.shared_bodies_store = SharedBodiesStore(self.config.plugin_path / "shared_bodies.json")
        self.watcher = FolderWatcher(
            db=self.db,
            watch_dirs=self.config.watch_dirs,
            extensions=self.config.watch_extensions,
            interval_sec=self.config.watch_interval_sec,
        )

        self.watcher.identity_check = check_identity

    def target_matches(self):
        try:
            self.check_identity()
            return True
        except (ValueError, KeyError, OSError, TypeError, AttributeError):
            return False

    def list_box_assets(self) -> List[Dict[str, Any]]:
        """ボックス一覧の表示と判定に必要な追加情報だけを結合する。"""
        extras = self.db.list_asset_extras()
        return [dict(asset, extra=extras.get(asset["id"]) or {})
                for asset in self.store.list_all_assets()]

    def list_enriched_assets(self) -> List[Dict[str, Any]]:
        """全アセットに missingFields・license・extra（発売日/購入日/ショップURL/手動フィット/互換タグ）を結合する."""
        licenses = self.db.list_licenses()
        extras = self.db.list_asset_extras()
        sb_groups = self.shared_bodies_store.load()
        shop_url_re = re.compile(r"https?://[a-zA-Z0-9-]+\.booth\.pm/(?:[a-z]{2}/)?items/\d+")
        enriched: List[Dict[str, Any]] = []
        for asset in self.store.list_all_assets():
            row = dict(asset)
            desc = asset.get("description") or {}
            row["missingFields"] = classify_missing_fields(asset, asset["assetType"])
            row["license"] = licenses.get(asset["id"])
            ext = dict(
                extras.get(asset["id"])
                or {
                    "release_date": "",
                    "purchase_date": "",
                    "booth_shop_url": "",
                    "manual_fit": False,
                    "avatar_compat_tags": [],
                    "polygon_count": "",
                    "material_count": "",
                    "spec_notes": "",
                    "meta": None,
                }
            )
            if not ext.get("booth_shop_url"):
                m = shop_url_re.search(str(desc.get("memo") or ""))
                if m:
                    ext["booth_shop_url"] = m.group(0)
                elif isinstance(desc.get("boothItemId"), int):
                    ext["booth_shop_url"] = f"https://booth.pm/ja/items/{desc['boothItemId']}"
            row["extra"] = ext
            row["meta"] = ext.get("meta") if isinstance(ext.get("meta"), dict) else None
            if asset.get("assetType") == "Avatar":
                row["suggestedCompatTags"] = suggest_avatar_compat_tags(
                    str(desc.get("name") or ""), sb_groups
                )
            enriched.append(row)
        return enriched

    def allowed_file_dirs(self) -> List[Path]:
        if self.config.port == 18322:
            return [self.config.konoasset_path, self.config.plugin_path]
        dirs: List[Path] = [Path.home() / "Downloads", self.config.plugin_path]
        for wd in self.config.watch_dirs:
            if str(wd).strip():
                dirs.append(windows_path_to_wsl(str(wd)))
        return dirs

    def public_config(self) -> Dict[str, Any]:
        data = asdict(self.config)
        data.pop("api_token", None)
        data.pop("mcp_token", None)
        data.pop("mcp_local_full_token", None)
        data["mcp_token_configured"] = bool(self.config.mcp_token)
        data["mcp_local_full_token_configured"] = bool(self.config.mcp_local_full_token)
        data["libraryManaged"] = self.managed
        data["libraryId"] = self.library_id
        data["pendingCount"] = self.pending_count() if self.library_id else None
        data.update(self.connection_config())
        return data

    def connection_config(self) -> Dict[str, Any]:
        data = {"environment": self.config.environment, "libraryId": self.library_id}
        if not self.library_id:
            data["targetMatch"] = False
            return data
        try:
            self.check_identity()
            self.config.verify_target(self.library_root)
            data["targetMatch"] = True
        except (ValueError, KeyError, OSError, TypeError, AttributeError):
            data["targetMatch"] = False
        return data

    @services
    def update_config(self, patch: Dict[str, Any]) -> Dict[str, Any]:
        candidate = replace(self.config)
        if "ui_lang" in patch:
            candidate.ui_lang_auto = patch.get("ui_lang_auto") is True
        if "share_original" in patch and type(patch["share_original"]) is not bool:
            raise ValueError("Invalid sharing mode")
        needs_rebuild = False
        for key in _CONFIG_WRITABLE_KEYS:
            if key in patch:
                old_val = getattr(self.config, key)
                new_val = (
                    normalize_ui_lang(patch[key], strict=True)
                    if key == "ui_lang"
                    else patch[key]
                )
                if key in _SERVICE_REBUILD_KEYS and old_val != new_val:
                    needs_rebuild = True
                setattr(candidate, key, new_val)
        needs_rebuild = needs_rebuild or candidate.library_id != self.library_id
        if candidate.port != 18322:
            approved = self._approved() if needs_rebuild else None
            if approved and any(getattr(candidate, k) != v for k, v in approved.items()):
                raise ValueError("保存先と共有区分はPlus本体で変更してください")
        if needs_rebuild and not candidate.konoasset_path.is_absolute():
            raise ValueError("保存先には絶対パスを指定してください")
        if candidate.port == 18322:
            candidate.verify_target(candidate.konoasset_path)
        if needs_rebuild:
            with self.store.lock:
                self._switch_services(candidate)
        elif candidate != self.config:
            candidate.save(self.config_file)
            self.config = candidate
        return self.public_config()

    def _switch_services(self, candidate):
        staged = object.__new__(AppContext)
        staged._managed = self._managed
        staged.config = candidate
        staged._rebuild_services()
        try:
            if candidate.watch_dirs:
                staged.watcher.start_background()
            activate(staged, self.config_file, candidate != self.config)
        except BaseException:
            staged.watcher.stop_background()
            raise
        old = self.watcher
        old.identity_check = self._retired
        self.store.verify_target = self._retired
        self.backup_manager.identity_check = self._retired
        self.__dict__.update(vars(staged))
        old.stop_background()

    @staticmethod
    def _retired(target=None):
        raise ValueError("保存先の変更後に再試行してください")


def make_handler(ctx: AppContext):
    app_origins = ("tauri://localhost", "http://tauri.localhost", "https://tauri.localhost")
    if os.environ.get("KAP_DEV_SERVER") == "1":
        app_origins += ("http://localhost:1420",)
    if ctx.config.port == 18322:
        app_origins = ()
    frame_policy = " ".join(("frame-ancestors", "'self'", *app_origins))

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, fmt: str, *args: Any) -> None:
            _safe_print(f"[konoasset-ext] {self.command} {self.path} - {fmt % args}")

        def _server_port(self) -> int:
            try:
                return int(self.server.server_address[1])
            except Exception:
                return int(ctx.config.port)

        def _is_valid_host(self) -> bool:
            host_hdr = (self.headers.get("Host") or "").strip().lower()
            if not host_hdr:
                return True
            host_only = host_hdr.split(":")[0] if not host_hdr.startswith("[") else host_hdr.split("]")[0] + "]"
            return host_only in ("127.0.0.1", "localhost", "[::1]")

        def _has_valid_token(self) -> bool:
            if not ctx.config.api_token:
                return False
            supplied = (self.headers.get("X-KonoAsset-Token") or "").strip()
            return bool(supplied) and secrets.compare_digest(supplied, ctx.config.api_token)

        def _allowed_origin(self, origin: str) -> bool:
            if not origin or origin == "null":
                return False
            port = self._server_port()
            allowed = {
                f"http://127.0.0.1:{port}",
                f"http://localhost:{port}",
                *app_origins,
                *ctx.config.allowed_origins,
            }
            if ctx.config.port == 18322:
                return origin in {f"http://127.0.0.1:{port}", f"http://localhost:{port}"}
            return origin in allowed

        def _allowed_origin_for_request(self, origin: str) -> bool:
            if self._allowed_origin(origin):
                return True
            if ctx.config.port != 18322 and origin.startswith(("chrome-extension://", "moz-extension://")):
                path = urlparse(self.path).path
                if self.command == "OPTIONS" or (self.command == "GET" and path == "/api/health"):
                    return True
                return self._has_valid_token()
            return False

        def _send_cors(self) -> None:
            origin = (self.headers.get("Origin") or "").strip()
            if self._allowed_origin_for_request(origin):
                self.send_header("Access-Control-Allow-Origin", origin)
                self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header(
                "Access-Control-Allow-Headers",
                "Content-Type, Authorization, X-KonoAsset-Token, X-KonoAsset-Library-Id, X-Filename, Range",
            )
            self.send_header(
                "Access-Control-Expose-Headers",
                "Accept-Ranges, Content-Range, Content-Length",
            )

        def _send_file_with_range(self, file_path: Path, ctype: str) -> None:
            total = int(file_path.stat().st_size)
            range_header = (self.headers.get("Range") or "").strip()
            start = 0
            end = total - 1
            partial = False
            if range_header.startswith("bytes=") and total > 0:
                spec = range_header[len("bytes=") :].split(",", 1)[0].strip()
                if "-" in spec:
                    s_part, e_part = spec.split("-", 1)
                    try:
                        if s_part == "":
                            suffix_len = int(e_part)
                            if suffix_len <= 0:
                                raise ValueError("Invalid range")
                            start = max(0, total - suffix_len)
                            end = total - 1
                        else:
                            start = int(s_part)
                            end = int(e_part) if e_part else (total - 1)
                        if start < 0 or end < start or start >= total:
                            self.send_response(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                            self._send_cors()
                            self.send_header("Content-Range", f"bytes */{total}")
                            self.send_header("Content-Length", "0")
                            self.end_headers()
                            return
                        end = min(end, total - 1)
                        partial = True
                    except ValueError:
                        partial = False
            length = max(0, end - start + 1) if total > 0 else 0
            self.send_response(HTTPStatus.PARTIAL_CONTENT if partial else HTTPStatus.OK)
            self._send_cors()
            self.send_header("Cache-Control", "no-store")
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Content-Type", ctype)
            self.send_header("X-Content-Type-Options", "nosniff")
            if partial:
                self.send_header("Content-Range", f"bytes {start}-{end}/{total}")
            self.send_header("Content-Length", str(length))
            self.end_headers()
            if length == 0:
                return
            with file_path.open("rb") as fp:
                fp.seek(start)
                remaining = length
                while remaining > 0:
                    chunk = fp.read(min(65536, remaining))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    remaining -= len(chunk)

        def _send_json(self, status: int, data: Any) -> None:
            body = json.dumps(data, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self._send_cors()
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def _send_static(self, filename: str, content_type: str) -> None:
            target = ctx.extension_dir / filename
            if not target.exists():
                self._send_json(HTTPStatus.NOT_FOUND, {"error": f"File not found: {filename}"})
                return
            body = target.read_bytes()
            if filename == "dashboard.html" and ctx.config.api_token:
                token_meta = f'<meta name="kap-api-token" content="{_html.escape(ctx.config.api_token, quote=True)}">'
                text = body.decode("utf-8")
                if "</head>" in text:
                    text = text.replace("</head>", f"  {token_meta}\n</head>", 1)
                body = text.encode("utf-8")
            self.send_response(HTTPStatus.OK)
            if filename != "dashboard.html":
                self._send_cors()
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Type", content_type)
            self.send_header("X-Content-Type-Options", "nosniff")
            if filename == "dashboard.html":
                self.send_header("Referrer-Policy", "no-referrer")
                base_csp = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'"
                self.send_header(
                    "Content-Security-Policy",
                    f"{base_csp}; {frame_policy}" if frame_policy else base_csp,
                )
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def _read_json_body(self, max_bytes: int = MAX_JSON_BODY_BYTES) -> Dict[str, Any]:
            raw_len = self.headers.get("Content-Length", "0")
            try:
                length = int(raw_len)
            except ValueError as exc:
                raise ValueError("Invalid Content-Length header") from exc
            if length < 0:
                raise ValueError("Invalid Content-Length header")
            if length > max_bytes:
                raise PayloadTooLargeError(
                    f"Request body too large ({length} bytes > {max_bytes} bytes)"
                )
            if length == 0:
                return {}
            raw = self.rfile.read(length)
            return json.loads(raw.decode("utf-8"))

        def _check_auth(self) -> bool:
            origin = (self.headers.get("Origin") or "").strip()
            if origin and not self._allowed_origin_for_request(origin):
                self._send_json(HTTPStatus.FORBIDDEN, {"error": f"Origin not allowed: {origin}"})
                return False
            if ctx.config.require_auth_token and ctx.config.api_token:
                if not self._has_valid_token():
                    self._send_json(HTTPStatus.UNAUTHORIZED, {"error": "Invalid or missing X-KonoAsset-Token"})
                    return False
            return True

        def do_OPTIONS(self) -> None:
            if not self._is_valid_host():
                self._send_json(HTTPStatus.FORBIDDEN, {"error": "Invalid Host header"})
                return
            origin = (self.headers.get("Origin") or "").strip()
            if origin and not self._allowed_origin_for_request(origin):
                self._send_json(HTTPStatus.FORBIDDEN, {"error": f"Origin not allowed: {origin}"})
                return
            self.send_response(HTTPStatus.NO_CONTENT)
            self._send_cors()
            self.end_headers()

        def _library_conflict(self):
            self._send_json(HTTPStatus.CONFLICT, {
                "code": "library_changed",
                "error": "ライブラリが変更されました。画面を再読み込みしてください",
            })

        def do_GET(self) -> None:
            if not self._is_valid_host():
                self._send_json(HTTPStatus.FORBIDDEN, {"error": "Invalid Host header"})
                return
            path = urlparse(self.path).path
            if path == "/api/health":
                origin = (self.headers.get("Origin") or "").strip()
                if origin and not self._allowed_origin_for_request(origin):
                    self._send_json(HTTPStatus.FORBIDDEN, {"error": f"Origin not allowed: {origin}"})
                    return
                self._send_json(HTTPStatus.OK, {"ok": True, "service": "konoasset-bridge", "version": APP_VERSION})
                return
            if path.startswith("/api/v1/"):
                self._handle_external_rest_get(path)
                return
            if path == "/api/session":
                self._send_json(HTTPStatus.FORBIDDEN, {"error": "Session endpoint disabled; use Tauri IPC"})
                return
            elif path.startswith("/api/") and not self._check_auth():
                return
            # ダウンロード中に保存先が変わっても、同じサービス一式で応答する。
            try:
                current = ctx.snapshot()
            except (OSError, ValueError, KeyError, sqlite3.Error) as exc:
                if (not path.startswith("/api/")) or path == "/api/extension/setup-info" or (
                    ctx.managed and not ctx.library_id and path == "/api/config"
                ):
                    return self._get_snapshot(ctx)
                self._send_json(HTTPStatus.CONFLICT, {"code": "target_mismatch", "error": str(exc)})
                return
            self._get_snapshot(current)

        def _get_snapshot(self, ctx) -> None:
            parsed = urlparse(self.path)
            path = parsed.path
            qs = parse_qs(parsed.query)

            try:
                if path == "/api/session":
                    self._send_json(HTTPStatus.FORBIDDEN, {"error": "Session endpoint disabled; use Tauri IPC"})
                    return
                shown = self.headers.get("X-KonoAsset-Library-Id")
                if shown is not None and shown != ctx.library_id:
                    return self._library_conflict()
                if path == "/plugin-frame":
                    nonce = secrets.token_urlsafe(24)
                    script = (ctx.extension_dir / "plugin-frame.js").read_text(encoding="utf-8")
                    body = f'<!doctype html><meta charset="utf-8"><body><script nonce="{nonce}">{script}</script>'.encode()
                    self.send_response(HTTPStatus.OK)
                    self.send_header("Content-Security-Policy", f"default-src 'none'; script-src 'nonce-{nonce}'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; sandbox allow-scripts")
                    self.send_header("X-Content-Type-Options", "nosniff")
                    self.send_header("Cache-Control", "no-store")
                    self.send_header("Content-Type", "text/html; charset=utf-8")
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                    return
                if path in ("/", "/dashboard.html"):
                    self._send_static("dashboard.html", "text/html; charset=utf-8")
                    return
                if path == "/extension-setup-guide.html":
                    guide_file = _resolve_extension_guide_file(ctx.extension_dir)
                    if guide_file is None:
                        self._send_json(HTTPStatus.NOT_FOUND, {"error": "Extension setup guide not found"})
                        return
                    body = guide_file.read_bytes()
                    self.send_response(HTTPStatus.OK)
                    self._send_cors()
                    self.send_header("Content-Type", "text/html; charset=utf-8")
                    self.send_header("Referrer-Policy", "no-referrer")
                    self.send_header(
                        "Content-Security-Policy",
                        "default-src 'self'; script-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
                    )
                    self.send_header("X-Content-Type-Options", "nosniff")
                    self.send_header("Cache-Control", "no-store")
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                    return
                if path == "/api/extension/setup-info":
                    self._send_json(HTTPStatus.OK, ctx.get_extension_setup_info(self._server_port()))
                    return
                if path in ("/dashboard.js", "/dashboard-health.js", "/dashboard-storage.js"):
                    self._send_static(path[1:], "application/javascript; charset=utf-8")
                    return
                if path == "/i18n.js":
                    self._send_static("i18n.js", "application/javascript; charset=utf-8")
                    return
                if path == "/icons/icon-32.png":
                    self._send_static("icons/icon-32.png", "image/png")
                    return
                if path.startswith("/locales/"):
                    raw_rel = path[len("/locales/") :]
                    if (
                        not raw_rel
                        or "/" in raw_rel
                        or "\\" in raw_rel
                        or ".." in raw_rel
                        or "\x00" in raw_rel
                        or not raw_rel.endswith(".json")
                        or not re.fullmatch(r"[A-Za-z0-9_-]+\.json", raw_rel)
                    ):
                        self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid locale path"})
                        return
                    locales_root = (ctx.extension_dir / "locales").resolve()
                    target = (locales_root / raw_rel).resolve()
                    if target.parent != locales_root or not target.is_file():
                        self._send_json(HTTPStatus.NOT_FOUND, {"error": f"Locale not found: {raw_rel}"})
                        return
                    body = target.read_bytes()
                    self.send_response(HTTPStatus.OK)
                    self._send_cors()
                    self.send_header("Content-Type", "application/json; charset=utf-8")
                    self.send_header("X-Content-Type-Options", "nosniff")
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                    return

                if path == "/api/mcp/status":
                    port = self._server_port()
                    endpoint = f"http://127.0.0.1:{port}/mcp"
                    rest_base = f"http://127.0.0.1:{port}/api/v1"
                    tools = _mcp_server.list_all_mcp_tools(ctx, ctx.process_manager)
                    rt_map = ctx.process_manager.get_status_map()
                    running_native = sum(1 for item in rt_map.values() if item.get("running"))
                    session_ov = bool(getattr(ctx, "_mcp_r18_session_override", False))
                    r18_mode = _sensitive_filter.get_mcp_r18_mode(ctx.config, session_override=session_ov)
                    local_tok_en = bool(getattr(ctx.config, "mcp_local_full_token_enabled", False))
                    local_tok = ctx.config.mcp_local_full_token if local_tok_en else ""
                    audit_logs = ctx.list_external_audit(limit=50)
                    audit_r18_blocked = sum(1 for item in audit_logs if item.get("r18Blocked"))
                    self._send_json(
                        HTTPStatus.OK,
                        {
                            "enabled": bool(ctx.config.mcp_enabled),
                            "restApiEnabled": bool(getattr(ctx.config, "rest_api_enabled", False)),
                            "allowWrite": bool(ctx.config.mcp_allow_write),
                            "endpoint": endpoint,
                            "restApiBase": rest_base,
                            "openapiUrl": f"http://127.0.0.1:{port}/api/mcp/openapi",
                            "token": ctx.config.mcp_token,
                            "r18ImportEnabled": bool(getattr(ctx.config, "r18_import_enabled", True)),
                            "mcpR18Mode": r18_mode,
                            "mcpR18SessionActive": session_ov,
                            "mcpR18Persistent": bool(getattr(ctx.config, "mcp_r18_allow_persistent", False)),
                            "localFullTokenEnabled": local_tok_en,
                            "localFullToken": local_tok,
                            "allowedOrigins": list(getattr(ctx.config, "allowed_origins", [])),
                            "sensitiveKeywords": list(getattr(ctx.config, "sensitive_keywords", [])),
                            "allowNativePlugins": bool(ctx.config.allow_native_plugins),
                            "runningNativeCount": running_native,
                            "tools": tools,
                            "restEndpoints": list(_mcp_server.REST_API_ENDPOINTS),
                            "auditLogs": audit_logs,
                            "auditStats": {
                                "totalRecent": len(audit_logs),
                                "r18BlockedRecent": audit_r18_blocked,
                            },
                            "clientSnippets": _mcp_server.build_client_snippets(
                                endpoint,
                                ctx.config.mcp_token or "<ENABLE_MCP_TO_GENERATE_TOKEN>",
                                rest_base_url=rest_base,
                                local_full_token=local_tok,
                                app_version=APP_VERSION,
                            ),
                        },
                    )
                    return

                if path == "/api/mcp/openapi":
                    port = self._server_port()
                    rest_base = f"http://127.0.0.1:{port}/api/v1"
                    self._send_json(
                        HTTPStatus.OK,
                        _mcp_server.build_openapi_spec(rest_base, app_version=APP_VERSION),
                    )
                    return

                if path == "/api/mcp/audit":
                    lim = int((qs.get("limit") or ["50"])[0] or 50)
                    logs = ctx.list_external_audit(limit=lim)
                    self._send_json(
                        HTTPStatus.OK,
                        {
                            "ok": True,
                            "logs": logs,
                            "total": len(logs),
                            "r18BlockedCount": sum(1 for x in logs if x.get("r18Blocked")),
                        },
                    )
                    return

                if path == "/api/migration/export":
                    bundle = _migration_bundle.export_migration_bundle(ctx, app_version=APP_VERSION)
                    self._send_json(
                        HTTPStatus.OK,
                        {
                            "ok": True,
                            "bundle": bundle,
                            "preview": _migration_bundle.preview_migration_bundle(ctx, bundle),
                        },
                    )
                    return

                if path == "/api/boxes":
                    all_assets = ctx.list_box_assets()
                    sctx = _sensitive_filter.build_sensitive_context(ctx.db, ctx.config, all_assets)
                    asset_meta_map: Dict[str, Any] = {}
                    for a in all_assets:
                        aid = str(a.get("id") or "")
                        if not aid:
                            continue
                        desc = a.get("description") or {}
                        extra = a.get("extra") or {}
                        booth_id = desc.get("boothItemId")
                        booth_url = str(extra.get("booth_url") or "").strip()
                        if not booth_url and booth_id:
                            booth_url = f"https://booth.pm/ja/items/{booth_id}"
                        asset_meta_map[aid] = {
                            "name": str(desc.get("name") or ""),
                            "creator": str(desc.get("creator") or ""),
                            "assetType": str(a.get("assetType") or ""),
                            "category": str(a.get("category") or ""),
                            "tags": [str(t) for t in (desc.get("tags") or [])],
                            "supportedAvatars": [str(sv) for sv in (a.get("supportedAvatars") or [])],
                            "dependencies": [str(d) for d in (desc.get("dependencies") or [])],
                            "boothItemId": booth_id,
                            "boothUrl": booth_url,
                            "createdAt": desc.get("createdAt") or 0,
                            "publishedAt": desc.get("publishedAt"),
                        }
                    self._send_json(
                        HTTPStatus.OK,
                        {
                            "boxes": sctx["boxes"],
                            "libraryId": ctx.library_id,
                            "assetBoxMap": sctx["assetBoxMap"],
                            "boxAssetAddedMap": ctx.db.get_box_asset_added_map(),
                            "sharedBoxItems": ctx.db.list_all_shared_box_items(),
                            "sensitiveAssetIds": sorted(sctx["sensitiveIds"]),
                            "aiHiddenBoxIds": sorted(sctx["aiHiddenBoxIds"]),
                            "maxNormalBoxes": ctx.db.MAX_NORMAL_BOXES,
                            "normalBoxCount": ctx.db.count_normal_boxes(),
                            "r18BoxId": _sensitive_filter.R18_BOX_ID,
                            "assetMetaMap": asset_meta_map,
                        },
                    )
                    return

                if path == "/api/shortcuts/status":
                    self._send_json(
                        HTTPStatus.OK,
                        {
                            "appShortcutsEnabled": bool(ctx.config.app_shortcuts_enabled),
                            "appShortcutBindings": merge_app_shortcut_bindings(
                                ctx.config.app_shortcut_bindings
                            ),
                            "defaultAppShortcutBindings": dict(DEFAULT_APP_SHORTCUT_BINDINGS),
                            "unityToggle": ctx.hotkey_manager.status(),
                        },
                    )
                    return

                if path == "/api/plugins":
                    plugins_dir = ctx.config.plugin_path / "plugins"
                    listed = _plugin_loader.list_plugins(
                        plugins_dir,
                        allow_native_plugins=ctx.config.allow_native_plugins,
                        runtime_status_map=ctx.process_manager.get_status_map(),
                        bundled_dir=ctx.bundled_plugins_dir,
                    )
                    for item in listed.get("plugins", []):
                        if item.get("runtime") == "native" and item.get("trustStatus") in ("tampered", "native_disabled"):
                            ctx.process_manager.stop_plugin(item["id"])
                    self._send_json(HTTPStatus.OK, listed)
                    return
                if path == "/api/plugins/orphaned-storage":
                    plugins_dir = ctx.config.plugin_path / "plugins"
                    self._send_json(
                        HTTPStatus.OK,
                        _plugin_loader.list_orphaned_plugin_storage(plugins_dir),
                    )
                    return
                if path == "/api/plugins/bundled":
                    plugins_dir = ctx.config.plugin_path / "plugins"
                    self._send_json(
                        HTTPStatus.OK,
                        _plugin_loader.list_bundled_plugins(ctx.bundled_plugins_dir, plugins_dir),
                    )
                    return
                if path.startswith("/api/plugins/"):
                    plugins_dir = ctx.config.plugin_path / "plugins"
                    rest = path[len("/api/plugins/") :]
                    parts = rest.split("/", 2)
                    if len(parts) == 2 and parts[1] == "logs":
                        try:
                            data = ctx.process_manager.get_logs(parts[0])
                        except _plugin_loader.PluginError as exc:
                            self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                            return
                        self._send_json(HTTPStatus.OK, data)
                        return
                    if len(parts) == 2 and parts[1] == "storage":
                        try:
                            _plugin_loader.require_permission(plugins_dir, parts[0], "storage")
                            data = _plugin_loader.get_plugin_storage(plugins_dir, parts[0])
                        except _plugin_loader.PluginNotFoundError as exc:
                            self._send_json(HTTPStatus.NOT_FOUND, {"error": str(exc)})
                            return
                        except _plugin_loader.PluginError as exc:
                            self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                            return
                        self._send_json(HTTPStatus.OK, {"id": parts[0], "storage": data})
                        return
                    if len(parts) == 2 and parts[1] == "media":
                        try:
                            _plugin_loader.require_permission(plugins_dir, parts[0], "theme")
                            media = _plugin_loader.list_plugin_media(plugins_dir, parts[0])
                        except _plugin_loader.PluginNotFoundError as exc:
                            self._send_json(HTTPStatus.NOT_FOUND, {"error": str(exc)})
                            return
                        except _plugin_loader.PluginError as exc:
                            self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                            return
                        self._send_json(HTTPStatus.OK, {"id": parts[0], "media": media})
                        return
                    if len(parts) == 3 and parts[1] == "media" and "/" not in parts[2]:
                        try:
                            _plugin_loader.require_permission(plugins_dir, parts[0], "theme")
                            media_path, ctype, _kind = _plugin_loader.resolve_plugin_media(
                                plugins_dir, parts[0], parts[2]
                            )
                        except _plugin_loader.PluginNotFoundError as exc:
                            self._send_json(HTTPStatus.NOT_FOUND, {"error": str(exc)})
                            return
                        except _plugin_loader.PluginError as exc:
                            self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                            return
                        self._send_file_with_range(media_path, ctype)
                        return
                    if len(parts) == 3 and parts[1] == "files":
                        try:
                            asset_path, ctype = _plugin_loader.resolve_plugin_asset(
                                plugins_dir, parts[0], parts[2]
                            )
                        except _plugin_loader.PluginNotFoundError as exc:
                            self._send_json(HTTPStatus.NOT_FOUND, {"error": str(exc)})
                            return
                        except _plugin_loader.PluginError as exc:
                            self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                            return
                        body = asset_path.read_bytes()
                        self.send_response(HTTPStatus.OK)
                        self._send_cors()
                        self.send_header("Cache-Control", "no-store")
                        self.send_header("Content-Type", ctype)
                        self.send_header("X-Content-Type-Options", "nosniff")
                        self.send_header("Content-Length", str(len(body)))
                        self.end_headers()
                        self.wfile.write(body)
                        return

                if path == "/api/stats":
                    self._send_json(HTTPStatus.OK, statistics(ctx, APP_VERSION))
                    return

                if path == "/api/config":
                    config = ctx.connection_config() if qs.get("view") == ["connection"] else ctx.public_config()
                    self._send_json(HTTPStatus.OK, config)
                    return

                if path == "/api/assets":
                    self._send_json(HTTPStatus.OK, {"items": ctx.list_enriched_assets()})
                    return

                if path.startswith("/api/assets/") and path.endswith("/thumbnail"):
                    raw_id = path[len("/api/assets/") : -len("/thumbnail")].strip("/")
                    asset_id = unquote(raw_id)
                    all_assets = ctx.store.list_all_assets()
                    target_asset = next((a for a in all_assets if a.get("id") == asset_id), None)
                    image_name = str(((target_asset or {}).get("description") or {}).get("imageFilename") or "").strip()
                    mime_map = {
                        ".png": "image/png",
                        ".jpg": "image/jpeg",
                        ".jpeg": "image/jpeg",
                        ".webp": "image/webp",
                        ".gif": "image/gif",
                        ".avif": "image/avif",
                    }
                    ext = Path(image_name).suffix.lower() if image_name else ""
                    if (
                        not image_name
                        or "/" in image_name
                        or "\\" in image_name
                        or ".." in image_name
                        or ext not in mime_map
                    ):
                        self._send_json(HTTPStatus.NOT_FOUND, {"error": "Thumbnail not found"})
                        return
                    images_dir = ctx.store.data_dir / "images"
                    img_path = images_dir / image_name
                    try:
                        resolved_dir = images_dir.resolve(strict=True)
                        resolved_img = img_path.resolve(strict=True)
                        if img_path.is_symlink() or not resolved_img.is_relative_to(resolved_dir) or not resolved_img.is_file():
                            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Thumbnail not found"})
                            return
                        if resolved_img.stat().st_size > 20 * 1024 * 1024:
                            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Thumbnail too large"})
                            return
                        img_bytes = resolved_img.read_bytes()
                    except OSError:
                        self._send_json(HTTPStatus.NOT_FOUND, {"error": "Thumbnail not found"})
                        return
                    self.send_response(HTTPStatus.OK)
                    self._send_cors()
                    self.send_header("Content-Type", mime_map[ext])
                    self.send_header("X-Content-Type-Options", "nosniff")
                    self.send_header("Cache-Control", "private, max-age=300")
                    self.send_header("Content-Length", str(len(img_bytes)))
                    self.end_headers()
                    self.wfile.write(img_bytes)
                    return

                if path.startswith("/api/assets/") and path.endswith("/compatible"):
                    asset_id = path[len("/api/assets/") : -len("/compatible")].strip("/")
                    include_mf_raw = (qs.get("includeManualFit", ["true"])[0] or "true").lower()
                    include_mf = include_mf_raw not in ("0", "false", "no", "off")
                    all_assets = ctx.list_enriched_assets()
                    target = next((a for a in all_assets if a.get("id") == asset_id), None)
                    if not target:
                        self._send_json(HTTPStatus.NOT_FOUND, {"error": "Asset not found"})
                        return
                    custom_tags = (target.get("extra") or {}).get("avatar_compat_tags") or []
                    if custom_tags:
                        query_tags = custom_tags
                    else:
                        query_tags = target.get("suggestedCompatTags") or [
                            str((target.get("description") or {}).get("name") or "")
                        ]
                    res = find_compatible_assets(
                        target_tags=query_tags,
                        all_assets=all_assets,
                        include_manual_fit=include_mf,
                        exclude_asset_id=asset_id,
                    )
                    res["avatarId"] = asset_id
                    res["avatarName"] = str((target.get("description") or {}).get("name") or "")
                    res["savedCompatTags"] = custom_tags
                    res["suggestedCompatTags"] = target.get("suggestedCompatTags") or []
                    self._send_json(HTTPStatus.OK, res)
                    return

                if path == "/api/assets/unclassified":
                    items = [a for a in ctx.list_enriched_assets() if a["missingFields"]]
                    self._send_json(HTTPStatus.OK, {"items": items})
                    return

                if path == "/api/licenses":
                    self._send_json(HTTPStatus.OK, {"items": ctx.db.list_licenses()})
                    return

                if path == "/api/booth/crawl":
                    raw_items = ctx.db.list_booth_crawl_items()
                    enriched = enrich_crawl_list_with_konoasset(raw_items, ctx.store)
                    self._send_json(HTTPStatus.OK, {"items": enriched})
                    return

                if path == "/api/backups":
                    self._send_json(HTTPStatus.OK, {"libraryId": ctx.library_id, "items": ctx.backup_manager.preview()})
                    return

                if path == "/api/hashes/duplicates":
                    self._send_json(HTTPStatus.OK, {"groups": ctx.db.find_internal_duplicates()})
                    return

                if path == "/api/watcher/queue":
                    status_filter = qs.get("status", [None])[0]
                    self._send_json(HTTPStatus.OK, {"items": ctx.db.list_watch_queue(status=status_filter)})
                    return

                if path == "/api/unity/projects":
                    self._send_json(
                        HTTPStatus.OK,
                        {"items": inspect_unity_projects(ctx.config.unity_projects)},
                    )
                    return

                if path.startswith("/api/unity/assets/") and path.endswith("/files"):
                    asset_id = path[len("/api/unity/assets/") : -len("/files")].strip("/")
                    data = list_asset_unity_files(ctx.store, ctx.db, asset_id)
                    self._send_json(HTTPStatus.OK, data)
                    return

                if path == "/api/unity/history":
                    self._send_json(HTTPStatus.OK, {"items": ctx.db.list_unity_handoff_logs()})
                    return

                if path == "/api/categorize/rules":
                    self._send_json(HTTPStatus.OK, {"rules": ctx.rules_store.load()})
                    return

                if path == "/api/shared-bodies":
                    self._send_json(HTTPStatus.OK, {"groups": ctx.shared_bodies_store.load()})
                    return

                if path == "/api/downloads/history-dbs":
                    self._send_json(HTTPStatus.OK, {"items": [] if ctx.config.port == 18322 else discover_browser_history_dbs()})
                    return

                if path == "/api/outfits":
                    self._send_json(HTTPStatus.OK, {"items": ctx.db.list_outfits()})
                    return

                if path.startswith("/api/outfits/") and path.endswith("/credits"):
                    outfit_id = path[len("/api/outfits/") : -len("/credits")].strip("/")
                    outfit = ctx.db.get_outfit(outfit_id)
                    if not outfit:
                        self._send_json(HTTPStatus.NOT_FOUND, {"error": "Outfit not found"})
                        return
                    credits = build_outfit_credits(outfit, ctx.list_enriched_assets())
                    self._send_json(HTTPStatus.OK, credits)
                    return

                if path == "/api/updates":
                    self._send_json(HTTPStatus.OK, {"items": ctx.db.list_update_checks()})
                    return

                if path == "/api/storage/analyze":
                    top_n = int((qs.get("topN", ["30"])[0] or "30"))
                    self._send_json(
                        HTTPStatus.OK,
                        analyze_storage(ctx.store, ctx.db, top_n=max(1, min(top_n, 200))),
                    )
                    return

                self._send_json(HTTPStatus.NOT_FOUND, {"error": f"Unknown endpoint: {path}"})
            except Exception as exc:
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": str(exc)})

        def _authenticate_external_bearer(
            self,
            *,
            channel: str = "rest",
            action: str = "",
        ) -> Optional[Dict[str, Any]]:
            origin = (self.headers.get("Origin") or "").strip()
            if origin and not self._allowed_origin(origin):
                ctx.record_external_audit(
                    channel=channel,
                    action=action or self.path,
                    status=int(HTTPStatus.FORBIDDEN),
                    token_scope="none",
                    r18_blocked=True,
                    detail="origin_denied",
                )
                self._send_json(HTTPStatus.FORBIDDEN, {"error": f"Origin not allowed: {origin}"})
                return None
            if channel == "mcp":
                if not ctx.config.mcp_enabled:
                    ctx.record_external_audit(
                        channel="mcp",
                        action=action or "/mcp",
                        status=int(HTTPStatus.SERVICE_UNAVAILABLE),
                        token_scope="none",
                        r18_blocked=True,
                        detail="mcp_disabled",
                    )
                    self._send_json(HTTPStatus.SERVICE_UNAVAILABLE, {"error": "MCP server hub is disabled"})
                    return None
            else:
                if not getattr(ctx.config, "rest_api_enabled", False):
                    ctx.record_external_audit(
                        channel="rest",
                        action=action or self.path,
                        status=int(HTTPStatus.SERVICE_UNAVAILABLE),
                        token_scope="none",
                        r18_blocked=True,
                        detail="rest_api_disabled",
                    )
                    self._send_json(HTTPStatus.SERVICE_UNAVAILABLE, {"error": "External REST API (/api/v1) is disabled"})
                    return None
            auth_hdr = (self.headers.get("Authorization") or "").strip()
            supplied = auth_hdr[7:].strip() if auth_hdr.lower().startswith("bearer ") else ""
            if not supplied:
                ctx.record_external_audit(
                    channel=channel,
                    action=action or self.path,
                    status=int(HTTPStatus.UNAUTHORIZED),
                    token_scope="none",
                    r18_blocked=True,
                    detail="missing_bearer",
                )
                self._send_json(HTTPStatus.UNAUTHORIZED, {"error": "Invalid or missing Bearer token"})
                return None

            token_scope: Optional[str] = None
            if ctx.config.mcp_token and secrets.compare_digest(supplied, ctx.config.mcp_token):
                token_scope = "standard"
            elif (
                getattr(ctx.config, "mcp_local_full_token_enabled", False)
                and getattr(ctx.config, "mcp_local_full_token", "")
                and secrets.compare_digest(supplied, ctx.config.mcp_local_full_token)
            ):
                token_scope = "local_full"

            if not token_scope:
                ctx.record_external_audit(
                    channel=channel,
                    action=action or self.path,
                    status=int(HTTPStatus.UNAUTHORIZED),
                    token_scope="none",
                    r18_blocked=True,
                    detail="invalid_bearer",
                )
                self._send_json(HTTPStatus.UNAUTHORIZED, {"error": "Invalid or missing Bearer token"})
                return None

            session_ov = bool(getattr(ctx, "_mcp_r18_session_override", False))
            allow_sensitive = _sensitive_filter.resolve_r18_access_policy(
                ctx.config,
                session_override=session_ov,
                token_scope=token_scope,
            )
            return {
                "tokenScope": token_scope,
                "allowSensitive": allow_sensitive,
                "r18Mode": _sensitive_filter.get_mcp_r18_mode(ctx.config, session_override=session_ov),
            }

        def _handle_external_rest_get(self, path: str) -> None:
            auth = self._authenticate_external_bearer(channel="rest", action=f"GET {path}")
            if auth is None:
                return
            allow_sensitive = bool(auth["allowSensitive"])
            try:
                current = ctx.snapshot()
            except (OSError, ValueError, KeyError, sqlite3.Error) as exc:
                ctx.record_external_audit(
                    channel="rest",
                    action=f"GET {path}",
                    status=int(HTTPStatus.CONFLICT),
                    token_scope=auth["tokenScope"],
                    r18_blocked=not allow_sensitive,
                    detail="snapshot_conflict",
                )
                self._send_json(HTTPStatus.CONFLICT, {"error": str(exc)})
                return

            parsed = urlparse(self.path)
            qs = parse_qs(parsed.query)
            try:
                if path == "/api/v1/status":
                    ctx.record_external_audit(
                        channel="rest",
                        action="GET /api/v1/status",
                        status=200,
                        token_scope=auth["tokenScope"],
                        r18_blocked=not allow_sensitive,
                    )
                    self._send_json(
                        HTTPStatus.OK,
                        {
                            "ok": True,
                            "version": APP_VERSION,
                            "mcpEnabled": bool(current.config.mcp_enabled),
                            "restApiEnabled": bool(getattr(current.config, "rest_api_enabled", False)),
                            "tokenScope": auth["tokenScope"],
                            "allowSensitive": allow_sensitive,
                            "allowWrite": bool(current.config.mcp_allow_write),
                            "endpoints": [
                                f"{ep['method']} /api/v1{ep['path']}" for ep in _mcp_server.REST_API_ENDPOINTS
                            ],
                        },
                    )
                    return
                if path == "/api/v1/assets":
                    res = _mcp_server.query_assets_external(
                        current,
                        query=(qs.get("query") or qs.get("q") or [""])[0],
                        category=(qs.get("category") or [""])[0],
                        tag=(qs.get("tag") or [""])[0],
                        avatar=(qs.get("avatar") or [""])[0],
                        box_id=(qs.get("box") or qs.get("boxId") or [""])[0],
                        limit=int((qs.get("limit") or ["50"])[0] or 50),
                        allow_sensitive=allow_sensitive,
                    )
                    ctx.record_external_audit(
                        channel="rest",
                        action="GET /api/v1/assets",
                        status=200,
                        token_scope=auth["tokenScope"],
                        r18_blocked=not allow_sensitive,
                        detail=f"matched={res.get('totalMatched', 0)}",
                    )
                    self._send_json(HTTPStatus.OK, res)
                    return
                if path.startswith("/api/v1/assets/") and path.endswith("/compatible"):
                    aid = unquote(path[len("/api/v1/assets/") : -len("/compatible")].strip("/"))
                    inc_mf = (qs.get("includeManualFit") or ["false"])[0].lower() in ("1", "true", "yes")
                    res = _mcp_server.find_compatible_external(
                        current, aid, include_manual_fit=inc_mf, allow_sensitive=allow_sensitive
                    )
                    if not res:
                        ctx.record_external_audit(
                            channel="rest",
                            action="GET /api/v1/assets/{id}/compatible",
                            status=404,
                            token_scope=auth["tokenScope"],
                            r18_blocked=not allow_sensitive,
                        )
                        self._send_json(HTTPStatus.NOT_FOUND, {"error": f"Asset not found: {aid}"})
                        return
                    ctx.record_external_audit(
                        channel="rest",
                        action="GET /api/v1/assets/{id}/compatible",
                        status=200,
                        token_scope=auth["tokenScope"],
                        r18_blocked=not allow_sensitive,
                    )
                    self._send_json(HTTPStatus.OK, res)
                    return
                if path.startswith("/api/v1/assets/"):
                    aid = unquote(path[len("/api/v1/assets/") :].strip("/"))
                    res = _mcp_server.get_asset_external(current, aid, allow_sensitive=allow_sensitive)
                    if not res:
                        ctx.record_external_audit(
                            channel="rest",
                            action="GET /api/v1/assets/{id}",
                            status=404,
                            token_scope=auth["tokenScope"],
                            r18_blocked=not allow_sensitive,
                        )
                        self._send_json(HTTPStatus.NOT_FOUND, {"error": f"Asset not found: {aid}"})
                        return
                    ctx.record_external_audit(
                        channel="rest",
                        action="GET /api/v1/assets/{id}",
                        status=200,
                        token_scope=auth["tokenScope"],
                        r18_blocked=not allow_sensitive,
                    )
                    self._send_json(HTTPStatus.OK, res)
                    return
                if path == "/api/v1/boxes":
                    res = _mcp_server.list_boxes_external(current, allow_sensitive=allow_sensitive)
                    ctx.record_external_audit(
                        channel="rest",
                        action="GET /api/v1/boxes",
                        status=200,
                        token_scope=auth["tokenScope"],
                        r18_blocked=not allow_sensitive,
                        detail=f"boxes={len(res.get('boxes', []))}",
                    )
                    self._send_json(HTTPStatus.OK, res)
                    return
                if path == "/api/v1/outfits":
                    res = _mcp_server.list_outfits_external(current, allow_sensitive=allow_sensitive)
                    ctx.record_external_audit(
                        channel="rest",
                        action="GET /api/v1/outfits",
                        status=200,
                        token_scope=auth["tokenScope"],
                        r18_blocked=not allow_sensitive,
                    )
                    self._send_json(HTTPStatus.OK, res)
                    return
                if path.startswith("/api/v1/outfits/") and path.endswith("/credits"):
                    oid = unquote(path[len("/api/v1/outfits/") : -len("/credits")].strip("/"))
                    res = _mcp_server.get_outfit_credits_external(
                        current, oid, allow_sensitive=allow_sensitive
                    )
                    if not res:
                        ctx.record_external_audit(
                            channel="rest",
                            action="GET /api/v1/outfits/{id}/credits",
                            status=404,
                            token_scope=auth["tokenScope"],
                            r18_blocked=not allow_sensitive,
                        )
                        self._send_json(HTTPStatus.NOT_FOUND, {"error": f"Outfit not found: {oid}"})
                        return
                    ctx.record_external_audit(
                        channel="rest",
                        action="GET /api/v1/outfits/{id}/credits",
                        status=200,
                        token_scope=auth["tokenScope"],
                        r18_blocked=not allow_sensitive,
                    )
                    self._send_json(HTTPStatus.OK, res)
                    return
                if path == "/api/v1/stats":
                    res = _mcp_server.get_statistics_external(
                        current, APP_VERSION, allow_sensitive=allow_sensitive
                    )
                    ctx.record_external_audit(
                        channel="rest",
                        action="GET /api/v1/stats",
                        status=200,
                        token_scope=auth["tokenScope"],
                        r18_blocked=not allow_sensitive,
                    )
                    self._send_json(HTTPStatus.OK, res)
                    return
                ctx.record_external_audit(
                    channel="rest",
                    action=f"GET {path}",
                    status=404,
                    token_scope=auth["tokenScope"],
                    r18_blocked=not allow_sensitive,
                )
                self._send_json(HTTPStatus.NOT_FOUND, {"error": f"Unknown API v1 endpoint: {path}"})
            except Exception as exc:
                ctx.record_external_audit(
                    channel="rest",
                    action=f"GET {path}",
                    status=500,
                    token_scope=auth["tokenScope"],
                    r18_blocked=not allow_sensitive,
                    detail="internal_error",
                )
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": str(exc)})

        def _handle_external_rest_post(self, path: str) -> None:
            auth = self._authenticate_external_bearer(channel="rest", action=f"POST {path}")
            if auth is None:
                return
            allow_sensitive = bool(auth["allowSensitive"])
            try:
                body = self._read_json_body(max_bytes=MAX_JSON_BODY_BYTES)
            except PayloadTooLargeError as exc:
                self._send_json(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, {"error": str(exc)})
                return
            except (ValueError, json.JSONDecodeError) as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                return
            try:
                current = ctx.snapshot()
            except (OSError, ValueError, KeyError, sqlite3.Error) as exc:
                self._send_json(HTTPStatus.CONFLICT, {"error": str(exc)})
                return

            if path == "/api/v1/downloads/import":
                try:
                    b = body if isinstance(body, dict) else {}
                    res = _mcp_server.import_downloads_external(
                        current,
                        max_items=int(b.get("maxItems") or 20),
                        asset_type=str(b.get("assetType") or "AvatarWearable"),
                        archive_original=bool(b.get("archiveOriginal", True)),
                        move_original=bool(b.get("moveOriginal", False)),
                        allow_sensitive=allow_sensitive,
                    )
                    ctx.record_external_audit(
                        channel="rest",
                        action="POST /api/v1/downloads/import",
                        status=200,
                        token_scope=auth["tokenScope"],
                        r18_blocked=not allow_sensitive,
                        detail=f"imported={res.get('importedCount', 0)}",
                    )
                    self._send_json(HTTPStatus.OK, res)
                except PermissionError as exc:
                    ctx.record_external_audit(
                        channel="rest",
                        action="POST /api/v1/downloads/import",
                        status=403,
                        token_scope=auth["tokenScope"],
                        r18_blocked=not allow_sensitive,
                        detail="write_disabled",
                    )
                    self._send_json(HTTPStatus.FORBIDDEN, {"error": str(exc)})
                except Exception as exc:
                    ctx.record_external_audit(
                        channel="rest",
                        action="POST /api/v1/downloads/import",
                        status=400,
                        token_scope=auth["tokenScope"],
                        r18_blocked=not allow_sensitive,
                    )
                    self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                return
            self._send_json(HTTPStatus.NOT_FOUND, {"error": f"Unknown API v1 endpoint: {path}"})

        def _handle_mcp_post(self) -> None:
            auth = self._authenticate_external_bearer(channel="mcp", action="POST /mcp")
            if auth is None:
                return
            try:
                body = self._read_json_body(max_bytes=MAX_JSON_BODY_BYTES)
            except PayloadTooLargeError as exc:
                self._send_json(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, {"error": str(exc)})
                return
            except (ValueError, json.JSONDecodeError) as exc:
                self._send_json(
                    HTTPStatus.BAD_REQUEST,
                    {"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": str(exc)}},
                )
                return
            try:
                current = ctx.snapshot()
            except (OSError, ValueError, KeyError, sqlite3.Error) as exc:
                self._send_json(
                    HTTPStatus.CONFLICT,
                    {"jsonrpc": "2.0", "id": body.get("id") if isinstance(body, dict) else None, "error": {"code": -32000, "message": str(exc)}},
                )
                return
            rpc_method = str(body.get("method") or "") if isinstance(body, dict) else ""
            tool_name = (
                str((body.get("params") or {}).get("name") or "")
                if isinstance(body, dict) and isinstance(body.get("params"), dict) and rpc_method == "tools/call"
                else ""
            )
            audit_action = f"tools/call:{tool_name}" if tool_name else (rpc_method or "mcp")
            resp = _mcp_server.handle_mcp_jsonrpc(
                current,
                ctx.process_manager,
                APP_VERSION,
                body,
                allow_sensitive=bool(auth["allowSensitive"]),
            )
            ctx.record_external_audit(
                channel="mcp",
                action=audit_action,
                status=202 if resp is None else (200 if "error" not in resp else 400),
                token_scope=auth["tokenScope"],
                r18_blocked=not bool(auth["allowSensitive"]),
            )
            if resp is None:
                self.send_response(HTTPStatus.ACCEPTED)
                self._send_cors()
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            self._send_json(HTTPStatus.OK, resp)

        def do_POST(self) -> None:
            self.connection.settimeout(15)
            if not self._is_valid_host():
                self._send_json(HTTPStatus.FORBIDDEN, {"error": "Invalid Host header"})
                return
            parsed = urlparse(self.path)
            path = parsed.path
            if path == "/mcp":
                self._handle_mcp_post()
                return
            if path.startswith("/api/v1/"):
                self._handle_external_rest_post(path)
                return
            if not self._check_auth():
                return

            if path in ("/api/extension/ping", "/api/extension/open-folder", "/api/extension/open-guide"):
                try:
                    body = self._read_json_body(max_bytes=16 * 1024)
                    b = body if isinstance(body, dict) else {}
                    if path == "/api/extension/ping":
                        state = ctx.record_browser_extension_ping(
                            version=str(b.get("version") or ""),
                            browser=str(b.get("browser") or ""),
                        )
                        self._send_json(HTTPStatus.OK, {"ok": True, "browserExtension": state})
                        return
                    origin = (self.headers.get("Origin") or "").strip()
                    port = self._server_port()
                    local_ui_origins = {
                        *app_origins,
                        f"http://127.0.0.1:{port}",
                        f"http://localhost:{port}",
                    }
                    if origin and origin not in local_ui_origins:
                        self._send_json(HTTPStatus.FORBIDDEN, {"error": f"Origin not allowed for local action: {origin}"})
                        return
                    simulated = (ctx.config.port == 18322) or (
                        os.environ.get("KONOASSET_DISABLE_OS_OPEN") == "1"
                    )
                    if path == "/api/extension/open-folder":
                        target = ctx.extension_dir.resolve()
                        if not target.is_dir() or not (target / "manifest.json").is_file():
                            self._send_json(
                                HTTPStatus.NOT_FOUND,
                                {"ok": False, "error": "Extension folder or manifest.json not found"},
                            )
                            return
                        if not simulated:
                            _open_directory_in_os(target)
                        self._send_json(
                            HTTPStatus.OK,
                            {"ok": True, "path": str(target), "simulated": simulated},
                        )
                        return
                    if path == "/api/extension/open-guide":
                        guide_file = _resolve_extension_guide_file(ctx.extension_dir)
                        if guide_file is None:
                            self._send_json(
                                HTTPStatus.NOT_FOUND,
                                {"ok": False, "error": "Extension setup guide not found"},
                            )
                            return
                        raw_lang = str(b.get("lang") or "ja").strip()
                        safe_lang = raw_lang if raw_lang in _EXT_GUIDE_LANGS else "ja"
                        url = f"http://127.0.0.1:{port}/extension-setup-guide.html?lang={safe_lang}"
                        if not simulated:
                            webbrowser.open(url, new=2)
                        self._send_json(
                            HTTPStatus.OK,
                            {"ok": True, "url": url, "simulated": simulated},
                        )
                        return
                except PayloadTooLargeError as exc:
                    self._send_json(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, {"error": str(exc)})
                except (ValueError, KeyError, OSError) as exc:
                    self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                return

            # Binary direct upload for plugin theme media (images/GIF/video/fonts up to 60MB)
            ctype_raw = (self.headers.get("Content-Type") or "").split(";", 1)[0].strip().lower()
            if path.startswith("/api/plugins/") and ctype_raw != "application/json":
                media_parts = path[len("/api/plugins/") :].split("/")
                if len(media_parts) == 3 and media_parts[1] == "media":
                    try:
                        max_media = _plugin_loader.MAX_PLUGIN_MEDIA_VIDEO_BYTES
                        try:
                            length = int(self.headers.get("Content-Length", "0"))
                        except ValueError:
                            raise ValueError("Invalid Content-Length header")
                        if length <= 0:
                            raise ValueError("Empty media upload")
                        if length > max_media:
                            raise PayloadTooLargeError(
                                f"Request body too large ({length} bytes > {max_media} bytes)"
                            )
                        raw_bytes = self.rfile.read(length)
                        current = ctx.snapshot()
                        plugins_dir = current.config.plugin_path / "plugins"
                        _plugin_loader.require_permission(plugins_dir, media_parts[0], "theme")
                        raw_filename = unquote((self.headers.get("X-Filename") or "").strip())
                        res = _plugin_loader.save_plugin_media(
                            plugins_dir, media_parts[0], media_parts[2], raw_filename, raw_bytes
                        )
                        self._send_json(HTTPStatus.OK, res)
                    except PayloadTooLargeError as exc:
                        self._send_json(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, {"error": str(exc)})
                    except _plugin_loader.PluginNotFoundError as exc:
                        self._send_json(HTTPStatus.NOT_FOUND, {"error": str(exc)})
                    except (_plugin_loader.PluginError, ValueError, KeyError, OSError) as exc:
                        self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                    return

            try:
                upload_max = (
                    16 * 1024 * 1024
                    if path in (
                        "/api/plugins/install/zip",
                        "/api/plugins/install/files",
                        "/api/migration/preview",
                        "/api/migration/import",
                    )
                    else MAX_JSON_BODY_BYTES
                )
                requested_library = ctx.library_id
                body = self._read_json_body(max_bytes=upload_max)
                try:
                    current = ctx.snapshot()
                except (OSError, ValueError, KeyError, sqlite3.Error) as exc:
                    return self._send_json(HTTPStatus.CONFLICT, {"code": "target_mismatch", "error": str(exc)})
                global_request = (
                    path.startswith("/api/plugins/")
                    or path.startswith("/api/mcp/")
                    or path.startswith("/api/migration/")
                    or path.startswith("/api/shortcuts/")
                    or path.startswith("/api/boxes")
                    or (path.startswith("/api/assets/") and (path.endswith("/boxes") or path.endswith("/sensitive")))
                    or path in {
                        "/api/config",
                        "/api/shared-bodies",
                        "/api/categorize/rules",
                        "/api/unity/projects",
                        "/api/booth/tags/fetch",
                    }
                )
                shown = self.headers.get("X-KonoAsset-Library-Id")
                in_body = body.pop("libraryId", None) if isinstance(body, dict) else None
                if (any(value is not None and value != current.library_id for value in (shown, in_body))
                        or (not global_request and (not (shown or in_body)
                            or current.library_id != requested_library))):
                    return self._library_conflict()
                if not global_request and not current.target_matches():
                    return self._send_json(HTTPStatus.CONFLICT, {
                        "code": "target_mismatch",
                        "error": "Plus本体で保存先と共有承認を確認し、画面を再読み込みしてください",
                    })
                self._dispatch_post(current, ctx, path, body)
            except PayloadTooLargeError as exc:
                self._send_json(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, {"error": str(exc)})
            except (ValueError, KeyError, OSError, sqlite3.Error) as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})

        def _dispatch_post(self, ctx, live, path, body):
            try:
                if ctx.config.port == 18322:
                    if body.get("projectPath"):
                        ctx.config.check_test_path(body["projectPath"])
                    if path == "/api/unity/send" and body.get("mode") == "open_in_unity":
                        raise ValueError("テスト環境ではUnityを起動できません")
                    if path == "/api/downloads/import":
                        for row in body.get("entries", []):
                            if row.get("localPath"):
                                ctx.config.check_test_path(row["localPath"])
                    if path == "/api/plugins/install/folder" and body.get("folderPath"):
                        ctx.config.check_test_path(str(body["folderPath"]).strip())

                if path == "/api/backups/prune":
                    keep = int((body or {}).get("keep", 10))
                    res = ctx.backup_manager.prune(keep)
                    self._send_json(HTTPStatus.OK if res.get("ok") else HTTPStatus.BAD_REQUEST, res)
                    return
                if path == "/api/backups/delete":
                    bid = str((body or {}).get("backup_id", ""))
                    bdir = ctx.backup_manager.backups_dir
                    if bid not in {item["id"] for item in ctx.backup_manager.list_backups()}:
                        self._send_json(HTTPStatus.NOT_FOUND, {"error": "backup not found"})
                        return
                    with ctx.store.lock:
                        ctx.backup_manager.identity_check()
                        res = _kap_helpers.delete_backup(bdir, bid)
                    status = HTTPStatus.OK if res.get("ok") else (
                        HTTPStatus.NOT_FOUND if res.get("error") == "backup not found" else HTTPStatus.BAD_REQUEST
                    )
                    self._send_json(status, res)
                    return
                if path == "/api/downloads/auto-link":
                    pdir = ctx.config.library_path
                    res = _kap_helpers.record_auto_linked_download(
                        pdir, body or {}, allowed_dirs=ctx.allowed_file_dirs()
                    )
                    self._send_json(HTTPStatus.OK if res.get("ok") else HTTPStatus.BAD_REQUEST, res)
                    return

                if path == "/api/mcp/config":
                    b = body if isinstance(body, dict) else {}
                    en = b.get("enabled") if "enabled" in b else None
                    rest_en = b.get("restApiEnabled") if "restApiEnabled" in b else None
                    aw = b.get("allowWrite") if "allowWrite" in b else None
                    r18_imp = b.get("r18ImportEnabled") if "r18ImportEnabled" in b else None
                    origins_in = b.get("allowedOrigins") if "allowedOrigins" in b else None
                    kws_in = b.get("sensitiveKeywords") if "sensitiveKeywords" in b else None
                    if en is not None and not isinstance(en, bool):
                        self._send_json(HTTPStatus.BAD_REQUEST, {"error": "enabled must be a boolean"})
                        return
                    if rest_en is not None and not isinstance(rest_en, bool):
                        self._send_json(HTTPStatus.BAD_REQUEST, {"error": "restApiEnabled must be a boolean"})
                        return
                    if aw is not None and not isinstance(aw, bool):
                        self._send_json(HTTPStatus.BAD_REQUEST, {"error": "allowWrite must be a boolean"})
                        return
                    if r18_imp is not None and not isinstance(r18_imp, bool):
                        self._send_json(HTTPStatus.BAD_REQUEST, {"error": "r18ImportEnabled must be a boolean"})
                        return
                    if kws_in is not None and not isinstance(kws_in, list):
                        self._send_json(HTTPStatus.BAD_REQUEST, {"error": "sensitiveKeywords must be a list"})
                        return
                    try:
                        res = live.update_mcp_config(
                            enabled=en,
                            rest_api_enabled=rest_en,
                            allow_write=aw,
                            r18_import_enabled=r18_imp,
                            allowed_origins=origins_in,
                            sensitive_keywords=kws_in,
                        )
                    except ValueError as exc:
                        self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                        return
                    port = self._server_port()
                    endpoint = f"http://127.0.0.1:{port}/mcp"
                    rest_base = f"http://127.0.0.1:{port}/api/v1"
                    local_tok = res["mcp_local_full_token"] if res["mcp_local_full_token_enabled"] else ""
                    self._send_json(
                        HTTPStatus.OK,
                        {
                            "ok": True,
                            "enabled": res["mcp_enabled"],
                            "restApiEnabled": res["rest_api_enabled"],
                            "allowWrite": res["mcp_allow_write"],
                            "r18ImportEnabled": res["r18_import_enabled"],
                            "mcpR18Mode": res["mcp_r18_mode"],
                            "mcpR18SessionActive": res["mcp_r18_session_active"],
                            "mcpR18Persistent": res["mcp_r18_persistent"],
                            "localFullTokenEnabled": res["mcp_local_full_token_enabled"],
                            "localFullToken": local_tok,
                            "allowedOrigins": res["allowed_origins"],
                            "sensitiveKeywords": res["sensitive_keywords"],
                            "endpoint": endpoint,
                            "restApiBase": rest_base,
                            "token": res["mcp_token"],
                            "clientSnippets": _mcp_server.build_client_snippets(
                                endpoint,
                                res["mcp_token"] or "<ENABLE_MCP_TO_GENERATE_TOKEN>",
                                rest_base_url=rest_base,
                                local_full_token=local_tok,
                                app_version=APP_VERSION,
                            ),
                        },
                    )
                    return

                if path == "/api/mcp/audit/clear":
                    cleared = live.clear_external_audit()
                    self._send_json(HTTPStatus.OK, {"ok": True, "cleared": cleared})
                    return

                if path == "/api/mcp/kill-switch":
                    b = body if isinstance(body, dict) else {}
                    res = live.kill_switch_external_access(rotate_tokens=bool(b.get("rotateTokens", False)))
                    self._send_json(HTTPStatus.OK, res)
                    return

                if path == "/api/migration/export":
                    b = body if isinstance(body, dict) else {}
                    cprefs = b.get("clientPrefs") if isinstance(b.get("clientPrefs"), dict) else None
                    bundle = _migration_bundle.export_migration_bundle(
                        ctx, app_version=APP_VERSION, client_prefs=cprefs
                    )
                    self._send_json(
                        HTTPStatus.OK,
                        {
                            "ok": True,
                            "bundle": bundle,
                            "preview": _migration_bundle.preview_migration_bundle(ctx, bundle),
                        },
                    )
                    return

                if path == "/api/migration/preview":
                    b = body if isinstance(body, dict) else {}
                    raw_bundle = b.get("bundle")
                    if raw_bundle is None and isinstance(b.get("bundleJson"), str):
                        try:
                            raw_bundle = json.loads(b["bundleJson"])
                        except json.JSONDecodeError as exc:
                            self._send_json(HTTPStatus.BAD_REQUEST, {"error": f"JSON形式が不正です: {exc}"})
                            return
                    try:
                        prev = _migration_bundle.preview_migration_bundle(ctx, raw_bundle)
                        self._send_json(HTTPStatus.OK, prev)
                    except ValueError as exc:
                        self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                    return

                if path == "/api/migration/import":
                    b = body if isinstance(body, dict) else {}
                    raw_bundle = b.get("bundle")
                    if raw_bundle is None and isinstance(b.get("bundleJson"), str):
                        try:
                            raw_bundle = json.loads(b["bundleJson"])
                        except json.JSONDecodeError as exc:
                            self._send_json(HTTPStatus.BAD_REQUEST, {"error": f"JSON形式が不正です: {exc}"})
                            return
                    mode = str(b.get("mode") or "merge")
                    try:
                        res = _migration_bundle.import_migration_bundle(live, raw_bundle, mode=mode)
                        self._send_json(HTTPStatus.OK, res)
                    except ValueError as exc:
                        self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                    return

                if path == "/api/mcp/r18":
                    b = body if isinstance(body, dict) else {}
                    try:
                        res = live.set_mcp_r18_access(
                            mode=str(b.get("mode") or "off"),
                            acknowledged_warning=bool(b.get("acknowledgedWarning", False)),
                        )
                        self._send_json(HTTPStatus.OK, res)
                    except ValueError as exc:
                        self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                    return

                if path == "/api/mcp/local-token":
                    b = body if isinstance(body, dict) else {}
                    en = b.get("enabled") if "enabled" in b else None
                    if en is not None and not isinstance(en, bool):
                        self._send_json(HTTPStatus.BAD_REQUEST, {"error": "enabled must be a boolean"})
                        return
                    try:
                        res = live.update_mcp_local_full_token(
                            enabled=en,
                            rotate=bool(b.get("rotate", False)),
                            acknowledged_warning=bool(b.get("acknowledgedWarning", False)),
                        )
                        port = self._server_port()
                        endpoint = f"http://127.0.0.1:{port}/mcp"
                        rest_base = f"http://127.0.0.1:{port}/api/v1"
                        res["clientSnippets"] = _mcp_server.build_client_snippets(
                            endpoint,
                            live.config.mcp_token or "<ENABLE_MCP_TO_GENERATE_TOKEN>",
                            rest_base_url=rest_base,
                            local_full_token=res["localFullToken"],
                        )
                        self._send_json(HTTPStatus.OK, res)
                    except ValueError as exc:
                        self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                    return

                if path == "/api/mcp/token/rotate":
                    res = live.update_mcp_config(rotate_token=True)
                    port = self._server_port()
                    endpoint = f"http://127.0.0.1:{port}/mcp"
                    rest_base = f"http://127.0.0.1:{port}/api/v1"
                    local_tok = res["mcp_local_full_token"] if res["mcp_local_full_token_enabled"] else ""
                    self._send_json(
                        HTTPStatus.OK,
                        {
                            "ok": True,
                            "token": res["mcp_token"],
                            "endpoint": endpoint,
                            "restApiBase": rest_base,
                            "clientSnippets": _mcp_server.build_client_snippets(
                                endpoint,
                                res["mcp_token"],
                                rest_base_url=rest_base,
                                local_full_token=local_tok,
                            ),
                        },
                    )
                    return

                if path in ("/api/boxes", "/api/boxes/create"):
                    b = body if isinstance(body, dict) else {}
                    try:
                        created = ctx.db.create_box(
                            name=str(b.get("name") or ""),
                            icon=str(b.get("icon") or ""),
                            ai_hidden=bool(b.get("aiHidden", False)),
                        )
                        self._send_json(
                            HTTPStatus.OK,
                            {
                                "ok": True,
                                "box": created,
                                "normalBoxCount": ctx.db.count_normal_boxes(),
                                "maxNormalBoxes": ctx.db.MAX_NORMAL_BOXES,
                            },
                        )
                    except ValueError as exc:
                        self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                    return

                if path == "/api/boxes/import-share/preview":
                    b = body if isinstance(body, dict) else {}
                    try:
                        raw_payload, source_kind = _parse_shared_box_input(
                            raw_payload=b.get("payload"),
                            raw_text=str(
                                b.get("shareCode")
                                or b.get("shareJson")
                                or b.get("shareText")
                                or ""
                            ),
                        )
                    except ValueError as exc:
                        self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                        return
                    box_meta = raw_payload.get("box") if isinstance(raw_payload.get("box"), dict) else {}
                    all_assets = ctx.list_enriched_assets()
                    matched_entries, unmatched_items = _match_shared_box_items(all_assets, raw_payload["items"])
                    self._send_json(
                        HTTPStatus.OK,
                        {
                            "ok": True,
                            "sourceKind": source_kind,
                            "suggestedName": str(box_meta.get("name") or "共有ボックス").strip()[:40],
                            "suggestedIcon": str(box_meta.get("icon") or "").strip()[:8],
                            "totalCount": len(matched_entries) + len(unmatched_items),
                            "matchedCount": len(matched_entries),
                            "unmatchedCount": len(unmatched_items),
                            "matchedItems": matched_entries,
                            "unmatchedItems": unmatched_items,
                        },
                    )
                    return

                if path == "/api/boxes/import-share":
                    b = body if isinstance(body, dict) else {}
                    try:
                        raw_payload, source_kind = _parse_shared_box_input(
                            raw_payload=b.get("payload"),
                            raw_text=str(
                                b.get("shareCode")
                                or b.get("shareJson")
                                or b.get("shareText")
                                or ""
                            ),
                        )
                    except ValueError as exc:
                        self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                        return
                    box_meta = raw_payload.get("box") if isinstance(raw_payload.get("box"), dict) else {}
                    target_box_id = str(b.get("targetBoxId") or "").strip()
                    merged_into_existing = False
                    if target_box_id:
                        existing_box = ctx.db.get_box(target_box_id)
                        if not existing_box:
                            self._send_json(HTTPStatus.NOT_FOUND, {"error": f"Target box not found: {target_box_id}"})
                            return
                        created_box = existing_box
                        merged_into_existing = True
                    else:
                        req_name = str(b.get("name") or box_meta.get("name") or "共有ボックス").strip()[:40]
                        req_icon = str(b.get("icon") or box_meta.get("icon") or "").strip()[:8]
                        req_ai_hidden = bool(b.get("aiHidden", box_meta.get("aiHidden", False)))
                        try:
                            created_box = ctx.db.create_box(
                                name=req_name,
                                icon=req_icon,
                                ai_hidden=req_ai_hidden,
                            )
                        except ValueError as exc:
                            self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                            return

                    all_assets = ctx.list_enriched_assets()
                    matched_entries, unmatched_items = _match_shared_box_items(all_assets, raw_payload["items"])
                    matched_ids = [m["assetId"] for m in matched_entries]

                    if matched_ids:
                        ctx.db.add_assets_to_box(created_box["id"], matched_ids)
                    if unmatched_items:
                        ctx.db.add_shared_box_items(created_box["id"], unmatched_items)

                    refreshed_box = ctx.db.get_box(created_box["id"]) or created_box
                    self._send_json(
                        HTTPStatus.OK,
                        {
                            "ok": True,
                            "sourceKind": source_kind,
                            "mergedIntoExisting": merged_into_existing,
                            "box": refreshed_box,
                            "matchedCount": len(matched_ids),
                            "unmatchedCount": len(unmatched_items),
                            "unmatchedItems": ctx.db.get_shared_box_items(created_box["id"]),
                        },
                    )
                    return

                if path == "/api/boxes/move":
                    b = body if isinstance(body, dict) else {}
                    to_box_id = str(b.get("toBoxId") or "").strip()
                    from_box_id = str(b.get("fromBoxId") or "").strip()
                    asset_ids = b.get("assetIds") if isinstance(b.get("assetIds"), list) else []
                    try:
                        res = ctx.db.move_assets_between_boxes(
                            to_box_id=to_box_id,
                            asset_ids=asset_ids,
                            from_box_id=from_box_id,
                        )
                        self._send_json(HTTPStatus.OK, {"ok": True, **res})
                    except KeyError as exc:
                        self._send_json(HTTPStatus.NOT_FOUND, {"error": str(exc)})
                    return

                if path.startswith("/api/boxes/"):
                    rest_box = path[len("/api/boxes/") :].strip("/")
                    parts = rest_box.split("/")
                    b = body if isinstance(body, dict) else {}
                    try:
                        if len(parts) == 1:
                            box_id = unquote(parts[0])
                            updated = ctx.db.update_box(
                                box_id,
                                name=b.get("name") if "name" in b else None,
                                icon=b.get("icon") if "icon" in b else None,
                                ai_hidden=bool(b["aiHidden"]) if "aiHidden" in b else None,
                            )
                            if not updated:
                                self._send_json(HTTPStatus.NOT_FOUND, {"error": f"Box not found: {box_id}"})
                                return
                            self._send_json(HTTPStatus.OK, {"ok": True, "box": updated})
                            return
                        if len(parts) == 2 and parts[1] == "delete":
                            box_id = unquote(parts[0])
                            res = ctx.db.delete_box(box_id)
                            self._send_json(HTTPStatus.OK, {"ok": True, **res})
                            return
                        if len(parts) == 2 and parts[1] == "share":
                            box_id = unquote(parts[0])
                            include_memo = bool(b.get("includeMemo", False))
                            allow_r18 = bool(b.get("allowR18", False))
                            box = ctx.db.get_box(box_id)
                            if not box:
                                self._send_json(HTTPStatus.NOT_FOUND, {"error": f"Box not found: {box_id}"})
                                return
                            if (box["isR18Default"] or box["aiHidden"]) and not allow_r18:
                                self._send_json(
                                    HTTPStatus.BAD_REQUEST,
                                    {
                                        "error": "R-18 / 非公開ボックスの共有には確認が必要です",
                                        "requiresR18Confirm": True,
                                    },
                                )
                                return

                            all_assets = ctx.list_enriched_assets()
                            sctx = _sensitive_filter.build_sensitive_context(ctx.db, ctx.config, all_assets)
                            asset_by_id = {str(a.get("id") or ""): a for a in all_assets}
                            ordered_ids = ctx.db.get_box_asset_ids(box_id)
                            added_map = ctx.db.get_box_asset_added_map().get(box_id, {})

                            items: List[Dict[str, Any]] = []
                            excluded_sensitive = 0
                            for aid in ordered_ids:
                                a = asset_by_id.get(aid)
                                if not a:
                                    continue
                                if not allow_r18 and aid in sctx["sensitiveIds"]:
                                    excluded_sensitive += 1
                                    continue
                                desc = a.get("description") or {}
                                extra = a.get("extra") or {}
                                booth_id = desc.get("boothItemId")
                                booth_url = str(extra.get("booth_url") or "").strip()
                                if not booth_url and booth_id:
                                    booth_url = f"https://booth.pm/ja/items/{booth_id}"
                                shop_url = str(extra.get("booth_shop_url") or "").strip()
                                entry: Dict[str, Any] = {
                                    "name": str(desc.get("name") or ""),
                                    "creator": str(desc.get("creator") or ""),
                                    "assetType": str(a.get("assetType") or ""),
                                    "category": str(a.get("category") or ""),
                                    "tags": [str(t) for t in (desc.get("tags") or [])],
                                    "supportedAvatars": [str(sv) for sv in (a.get("supportedAvatars") or [])],
                                    "boothItemId": booth_id,
                                    "boothUrl": booth_url,
                                    "boothShopUrl": shop_url,
                                    "publishedAt": desc.get("publishedAt"),
                                    "addedAt": added_map.get(aid, ""),
                                }
                                if include_memo:
                                    entry["memo"] = _sensitive_filter.scrub_text_of_local_files(
                                        str(desc.get("memo") or "")
                                    )
                                items.append(entry)

                            # 既に共有から取り込んだ未所持参照アイテムも引き継ぎ共有（本体ファイルは一切なし）
                            for si in ctx.db.get_shared_box_items(box_id):
                                entry = {
                                    "name": si["name"],
                                    "creator": si["creator"],
                                    "assetType": si["assetType"],
                                    "category": si["category"],
                                    "tags": si["tags"],
                                    "supportedAvatars": si["supportedAvatars"],
                                    "boothItemId": si["boothItemId"],
                                    "boothUrl": si["boothUrl"],
                                    "boothShopUrl": "",
                                    "publishedAt": None,
                                    "addedAt": si["addedAt"],
                                }
                                if include_memo and si.get("memo"):
                                    entry["memo"] = _sensitive_filter.scrub_text_of_local_files(si["memo"])
                                items.append(entry)

                            payload = {
                                "schema": _box_share_codec.SHARE_SCHEMA_ID,
                                "format": _box_share_codec.LEGACY_FORMAT_ID,
                                "version": 1,
                                "exportedAt": datetime.now(timezone.utc).isoformat(),
                                "includesAssetFiles": False,
                                "box": {
                                    "name": box["name"],
                                    "icon": box["icon"],
                                    "isR18": bool(box["isR18Default"]),
                                },
                                "itemCount": len(items),
                                "items": items,
                            }
                            lines = [
                                f"{box['icon']} {box['name']}（{len(items)}件・アセット本体データなし）",
                            ]
                            for idx_it, it in enumerate(items, 1):
                                creator_part = f" / {it['creator']}" if it["creator"] else ""
                                url_part = f" {it['boothUrl']}" if it["boothUrl"] else ""
                                lines.append(f"{idx_it}. {it['name']}{creator_part}{url_part}")
                            share_text = "\n".join(lines)
                            share_json = json.dumps(payload, ensure_ascii=False, indent=2)

                            share_code = _box_share_codec.encode_compact_share_code(
                                box_name=box["name"],
                                box_icon=box["icon"],
                                items=items,
                                is_r18=bool(box["isR18Default"]),
                                compact_ids_only=False,
                            )
                            std_discord = _box_share_codec.build_discord_share_message(
                                box_name=box["name"],
                                box_icon=box["icon"],
                                item_count=len(items),
                                share_code=share_code,
                                compact_ids_only=False,
                            )
                            compact_share_code = _box_share_codec.encode_compact_share_code(
                                box_name=box["name"],
                                box_icon=box["icon"],
                                items=items,
                                is_r18=bool(box["isR18Default"]),
                                compact_ids_only=True,
                            )
                            compact_discord = _box_share_codec.build_discord_share_message(
                                box_name=box["name"],
                                box_icon=box["icon"],
                                item_count=len(items),
                                share_code=compact_share_code,
                                compact_ids_only=True,
                            )
                            if std_discord["discordFits"]:
                                recommended_mode = "code"
                            elif compact_discord["discordFits"]:
                                recommended_mode = "compact_code"
                            else:
                                recommended_mode = "file"

                            self._send_json(
                                HTTPStatus.OK,
                                {
                                    "ok": True,
                                    "payload": payload,
                                    "shareJson": share_json,
                                    "shareText": share_text,
                                    "shareCode": share_code,
                                    "discordMessage": std_discord["discordMessage"],
                                    "codeLength": std_discord["codeLength"],
                                    "messageLength": std_discord["messageLength"],
                                    "discordFits": std_discord["discordFits"],
                                    "discordLimit": std_discord["discordLimit"],
                                    "compactShareCode": compact_share_code,
                                    "compactDiscordMessage": compact_discord["discordMessage"],
                                    "compactCodeLength": compact_discord["codeLength"],
                                    "compactMessageLength": compact_discord["messageLength"],
                                    "compactDiscordFits": compact_discord["discordFits"],
                                    "recommendedShareMode": recommended_mode,
                                    "itemCount": len(items),
                                    "excludedSensitiveCount": excluded_sensitive,
                                },
                            )
                            return
                        if len(parts) == 3 and parts[1] == "shared-items" and parts[2] == "rematch":
                            box_id = unquote(parts[0])
                            box = ctx.db.get_box(box_id)
                            if not box:
                                self._send_json(HTTPStatus.NOT_FOUND, {"error": f"Box not found: {box_id}"})
                                return
                            shared_items = ctx.db.get_shared_box_items(box_id)
                            all_assets = ctx.list_enriched_assets()
                            promoted_ids: List[str] = []
                            removed_shared_ids: List[int] = []
                            for si in shared_items:
                                matched_entries, _ = _match_shared_box_items(all_assets, [si])
                                if matched_entries:
                                    aid = matched_entries[0]["assetId"]
                                    if aid not in promoted_ids:
                                        promoted_ids.append(aid)
                                    removed_shared_ids.append(int(si["id"]))
                            if promoted_ids:
                                ctx.db.add_assets_to_box(box_id, promoted_ids)
                            for sid in removed_shared_ids:
                                ctx.db.remove_shared_box_item(box_id, sid)
                            self._send_json(
                                HTTPStatus.OK,
                                {
                                    "ok": True,
                                    "boxId": box_id,
                                    "promotedCount": len(removed_shared_ids),
                                    "remainingCount": len(ctx.db.get_shared_box_items(box_id)),
                                },
                            )
                            return
                        if len(parts) == 4 and parts[1] == "shared-items" and parts[3] == "delete":
                            box_id = unquote(parts[0])
                            item_id = int(parts[2])
                            deleted = ctx.db.remove_shared_box_item(box_id, item_id)
                            self._send_json(HTTPStatus.OK, {"ok": deleted, "boxId": box_id, "itemId": item_id})
                            return
                        if len(parts) == 3 and parts[1] == "assets" and parts[2] == "add":
                            box_id = unquote(parts[0])
                            aids = b.get("assetIds") if isinstance(b.get("assetIds"), list) else []
                            res = ctx.db.add_assets_to_box(box_id, aids)
                            self._send_json(HTTPStatus.OK, {"ok": True, **res})
                            return
                        if len(parts) == 3 and parts[1] == "assets" and parts[2] == "remove":
                            box_id = unquote(parts[0])
                            aids = b.get("assetIds") if isinstance(b.get("assetIds"), list) else []
                            res = ctx.db.remove_assets_from_box(box_id, aids)
                            self._send_json(HTTPStatus.OK, {"ok": True, **res})
                            return
                        if len(parts) == 2 and parts[1] == "clear":
                            box_id = unquote(parts[0])
                            res = ctx.db.clear_box(box_id)
                            self._send_json(HTTPStatus.OK, {"ok": True, **res})
                            return
                    except ValueError as exc:
                        self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                        return
                    except KeyError as exc:
                        self._send_json(HTTPStatus.NOT_FOUND, {"error": str(exc)})
                        return

                if path.startswith("/api/assets/") and path.endswith("/boxes"):
                    aid = unquote(path[len("/api/assets/") : -len("/boxes")].strip("/"))
                    b = body if isinstance(body, dict) else {}
                    box_ids = b.get("boxIds") if isinstance(b.get("boxIds"), list) else []
                    kept = ctx.db.set_asset_boxes(aid, box_ids)
                    self._send_json(HTTPStatus.OK, {"ok": True, "assetId": aid, "boxIds": kept})
                    return

                if path.startswith("/api/assets/") and path.endswith("/sensitive"):
                    aid = unquote(path[len("/api/assets/") : -len("/sensitive")].strip("/"))
                    b = body if isinstance(body, dict) else {}
                    patch: Dict[str, Any] = {}
                    if "override" in b:
                        patch["sensitive_override"] = str(b.get("override") or "")
                    if "isAdult" in b:
                        patch["is_adult"] = bool(b.get("isAdult"))
                    extra = ctx.db.upsert_asset_extra(aid, patch)
                    self._send_json(HTTPStatus.OK, {"ok": True, "assetId": aid, "extra": extra})
                    return

                if path == "/api/shortcuts/config":
                    b = body or {}
                    u_en = b.get("unityToggleEnabled") if isinstance(b.get("unityToggleEnabled"), bool) else None
                    u_hk = str(b.get("unityToggleHotkey")) if "unityToggleHotkey" in b and b.get("unityToggleHotkey") is not None else None
                    a_en = b.get("appShortcutsEnabled") if isinstance(b.get("appShortcutsEnabled"), bool) else None
                    a_bind = b.get("appShortcutBindings") if isinstance(b.get("appShortcutBindings"), dict) else None
                    reset_app = bool(b.get("resetAppShortcuts", False))
                    try:
                        res = live.update_shortcut_config(
                            unity_toggle_enabled=u_en,
                            unity_toggle_hotkey=u_hk,
                            app_shortcuts_enabled=a_en,
                            app_shortcut_bindings=a_bind,
                            reset_app_shortcuts=reset_app,
                        )
                    except HotkeyError as exc:
                        self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                        return
                    self._send_json(HTTPStatus.OK, res)
                    return

                if path == "/api/shortcuts/toggle-unity":
                    res = live.hotkey_manager.toggle()
                    self._send_json(HTTPStatus.OK, res)
                    return

                if path == "/api/plugins/bundled/install":
                    plugins_dir = ctx.config.plugin_path / "plugins"
                    b = body or {}
                    raw_ids = b.get("pluginIds")
                    if raw_ids is not None and not isinstance(raw_ids, list):
                        self._send_json(HTTPStatus.BAD_REQUEST, {"error": "pluginIds must be an array"})
                        return
                    overwrite = bool(b.get("overwrite", True))
                    enable = b.get("enable") if isinstance(b.get("enable"), bool) else None
                    try:
                        res = _plugin_loader.install_bundled_plugins(
                            live.bundled_plugins_dir,
                            plugins_dir,
                            plugin_ids=[str(x) for x in raw_ids] if raw_ids is not None else None,
                            overwrite=overwrite,
                            enable=enable,
                        )
                    except _plugin_loader.PluginNotFoundError as exc:
                        self._send_json(HTTPStatus.NOT_FOUND, {"error": str(exc)})
                        return
                    except _plugin_loader.PluginError as exc:
                        self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                        return
                    self._send_json(HTTPStatus.OK, res)
                    return

                if path == "/api/plugins/native-policy":
                    if not isinstance((body or {}).get("allowNativePlugins"), bool):
                        self._send_json(HTTPStatus.BAD_REQUEST, {"error": "allowNativePlugins must be a boolean"})
                        return
                    res = live.set_native_plugin_policy(bool(body["allowNativePlugins"]))
                    self._send_json(HTTPStatus.OK, res)
                    return

                if path == "/api/plugins/rescan":
                    plugins_dir = ctx.config.plugin_path / "plugins"
                    listed = _plugin_loader.list_plugins(
                        plugins_dir,
                        allow_native_plugins=live.config.allow_native_plugins,
                        runtime_status_map=live.process_manager.get_status_map(),
                        bundled_dir=live.bundled_plugins_dir,
                    )
                    for item in listed.get("plugins", []):
                        if item.get("runtime") == "native" and item.get("trustStatus") in ("tampered", "native_disabled"):
                            live.process_manager.stop_plugin(item["id"])
                    self._send_json(HTTPStatus.OK, listed)
                    return
                if path == "/api/plugins/open-folder":
                    plugins_dir = ctx.config.plugin_path / "plugins"
                    res = _plugin_loader.open_plugins_folder(plugins_dir)
                    self._send_json(HTTPStatus.OK if res.get("ok") else HTTPStatus.BAD_REQUEST, res)
                    return
                if path == "/api/plugins/install/zip":
                    import base64 as _b64
                    plugins_dir = ctx.config.plugin_path / "plugins"
                    b64_str = str((body or {}).get("zipBase64") or "")
                    overwrite = bool((body or {}).get("overwrite", False))
                    if not b64_str:
                        self._send_json(HTTPStatus.BAD_REQUEST, {"error": "zipBase64 is required"})
                        return
                    try:
                        zip_bytes = _b64.b64decode(b64_str, validate=True)
                        res = _plugin_loader.install_plugin_from_zip(
                            plugins_dir,
                            zip_bytes,
                            overwrite=overwrite,
                            allow_native=live.config.allow_native_plugins,
                        )
                    except _plugin_loader.PluginConflictError as exc:
                        self._send_json(HTTPStatus.CONFLICT, {"error": str(exc), "conflict": True})
                        return
                    except (_plugin_loader.PluginError, ValueError) as exc:
                        self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                        return
                    if res.get("overwritten") and res.get("runtime") == "native":
                        live.process_manager.stop_plugin(res["id"])
                    self._send_json(HTTPStatus.CREATED, res)
                    return
                if path == "/api/plugins/install/folder":
                    plugins_dir = ctx.config.plugin_path / "plugins"
                    folder_path = str((body or {}).get("folderPath") or "").strip()
                    overwrite = bool((body or {}).get("overwrite", False))
                    if not folder_path:
                        self._send_json(HTTPStatus.BAD_REQUEST, {"error": "folderPath is required"})
                        return
                    try:
                        res = _plugin_loader.install_plugin_from_folder(
                            plugins_dir,
                            folder_path,
                            overwrite=overwrite,
                            allow_native=live.config.allow_native_plugins,
                        )
                    except _plugin_loader.PluginConflictError as exc:
                        self._send_json(HTTPStatus.CONFLICT, {"error": str(exc), "conflict": True})
                        return
                    except _plugin_loader.PluginNotFoundError as exc:
                        self._send_json(HTTPStatus.NOT_FOUND, {"error": str(exc)})
                        return
                    except _plugin_loader.PluginError as exc:
                        self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                        return
                    if res.get("overwritten") and res.get("runtime") == "native":
                        live.process_manager.stop_plugin(res["id"])
                    self._send_json(HTTPStatus.CREATED, res)
                    return
                if path == "/api/plugins/install/files":
                    plugins_dir = ctx.config.plugin_path / "plugins"
                    files = (body or {}).get("files")
                    overwrite = bool((body or {}).get("overwrite", False))
                    try:
                        res = _plugin_loader.install_plugin_from_files(
                            plugins_dir,
                            files,
                            overwrite=overwrite,
                            allow_native=live.config.allow_native_plugins,
                        )
                    except _plugin_loader.PluginConflictError as exc:
                        self._send_json(HTTPStatus.CONFLICT, {"error": str(exc), "conflict": True})
                        return
                    except _plugin_loader.PluginError as exc:
                        self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                        return
                    if res.get("overwritten") and res.get("runtime") == "native":
                        live.process_manager.stop_plugin(res["id"])
                    self._send_json(HTTPStatus.CREATED, res)
                    return
                if path.startswith("/api/plugins/"):
                    plugins_dir = ctx.config.plugin_path / "plugins"
                    rest = path[len("/api/plugins/") :]
                    parts = rest.split("/", 2)
                    if len(parts) == 2 and parts[1] == "approve":
                        exp_hash = str((body or {}).get("expectedHash") or "").strip()
                        exp_perms = (body or {}).get("expectedPermissions")
                        auto_enable = bool((body or {}).get("enable", False))
                        try:
                            res = _plugin_loader.approve_native_plugin(
                                plugins_dir,
                                parts[0],
                                expected_hash=exp_hash,
                                expected_permissions=exp_perms if isinstance(exp_perms, list) else None,
                                allow_native_plugins=live.config.allow_native_plugins,
                            )
                            if auto_enable:
                                _plugin_loader.set_plugin_enabled(
                                    plugins_dir,
                                    parts[0],
                                    True,
                                    allow_native_plugins=live.config.allow_native_plugins,
                                )
                                bridge_url = f"http://127.0.0.1:{self._server_port()}"
                                try:
                                    proc_st = live.process_manager.start_plugin(
                                        plugins_dir,
                                        parts[0],
                                        allow_native_plugins=live.config.allow_native_plugins,
                                        bridge_url=bridge_url,
                                    )
                                    res["enabled"] = True
                                    res["process"] = proc_st
                                except Exception:
                                    _plugin_loader.set_plugin_enabled(
                                        plugins_dir,
                                        parts[0],
                                        False,
                                        allow_native_plugins=live.config.allow_native_plugins,
                                    )
                                    raise
                        except _plugin_loader.PluginNotFoundError as exc:
                            self._send_json(HTTPStatus.NOT_FOUND, {"error": str(exc)})
                            return
                        except _plugin_loader.PluginError as exc:
                            self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                            return
                        self._send_json(HTTPStatus.OK, res)
                        return
                    if len(parts) == 2 and parts[1] == "revoke":
                        try:
                            live.process_manager.stop_plugin(parts[0])
                            res = _plugin_loader.revoke_native_approval(plugins_dir, parts[0])
                        except _plugin_loader.PluginError as exc:
                            self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                            return
                        self._send_json(HTTPStatus.OK, res)
                        return
                    if len(parts) == 2 and parts[1] == "stop":
                        try:
                            stop_res = live.process_manager.stop_plugin(parts[0])
                            try:
                                _plugin_loader.set_plugin_enabled(
                                    plugins_dir,
                                    parts[0],
                                    False,
                                    allow_native_plugins=live.config.allow_native_plugins,
                                )
                            except _plugin_loader.PluginNotFoundError:
                                pass
                        except _plugin_loader.PluginError as exc:
                            self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                            return
                        self._send_json(HTTPStatus.OK, stop_res)
                        return
                    if len(parts) == 2 and parts[1] == "uninstall":
                        del_st = bool((body or {}).get("deleteStorage", False))
                        try:
                            live.process_manager.stop_plugin(parts[0])
                            res = _plugin_loader.uninstall_plugin(plugins_dir, parts[0], delete_storage=del_st)
                        except _plugin_loader.PluginNotFoundError as exc:
                            self._send_json(HTTPStatus.NOT_FOUND, {"error": str(exc)})
                            return
                        except _plugin_loader.PluginError as exc:
                            self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                            return
                        self._send_json(HTTPStatus.OK, res)
                        return
                    if len(parts) == 2 and parts[1] == "purge-storage":
                        try:
                            res = _plugin_loader.purge_plugin_storage(plugins_dir, parts[0])
                        except _plugin_loader.PluginNotFoundError as exc:
                            self._send_json(HTTPStatus.NOT_FOUND, {"error": str(exc)})
                            return
                        except _plugin_loader.PluginError as exc:
                            self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                            return
                        self._send_json(HTTPStatus.OK, res)
                        return
                    if len(parts) == 2 and parts[1] == "open-folder":
                        try:
                            res = _plugin_loader.open_single_plugin_folder(plugins_dir, parts[0])
                        except _plugin_loader.PluginNotFoundError as exc:
                            self._send_json(HTTPStatus.NOT_FOUND, {"error": str(exc)})
                            return
                        except _plugin_loader.PluginError as exc:
                            self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                            return
                        self._send_json(HTTPStatus.OK if res.get("ok") else HTTPStatus.BAD_REQUEST, res)
                        return
                    if len(parts) == 2 and parts[1] == "toggle":
                        if not isinstance((body or {}).get("enabled"), bool):
                            self._send_json(HTTPStatus.BAD_REQUEST, {"error": "enabled must be a boolean"})
                            return
                        want_enabled = bool(body["enabled"])
                        try:
                            res = _plugin_loader.set_plugin_enabled(
                                plugins_dir,
                                parts[0],
                                want_enabled,
                                allow_native_plugins=live.config.allow_native_plugins,
                            )
                            if res.get("runtime") == "native":
                                if want_enabled:
                                    bridge_url = f"http://127.0.0.1:{self._server_port()}"
                                    try:
                                        res["process"] = live.process_manager.start_plugin(
                                            plugins_dir,
                                            parts[0],
                                            allow_native_plugins=live.config.allow_native_plugins,
                                            bridge_url=bridge_url,
                                        )
                                    except Exception:
                                        _plugin_loader.set_plugin_enabled(
                                            plugins_dir,
                                            parts[0],
                                            False,
                                            allow_native_plugins=live.config.allow_native_plugins,
                                        )
                                        raise
                                else:
                                    res["process"] = live.process_manager.stop_plugin(parts[0])
                        except _plugin_loader.PluginNotFoundError as exc:
                            self._send_json(HTTPStatus.NOT_FOUND, {"error": str(exc)})
                            return
                        except _plugin_loader.PluginError as exc:
                            self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                            return
                        self._send_json(HTTPStatus.OK, res)
                        return
                    if len(parts) == 2 and parts[1] == "storage":
                        key = (body or {}).get("key")
                        value = (body or {}).get("value")
                        try:
                            _plugin_loader.require_permission(plugins_dir, parts[0], "storage")
                            res = _plugin_loader.set_plugin_storage(plugins_dir, parts[0], key, value)
                        except _plugin_loader.PluginNotFoundError as exc:
                            self._send_json(HTTPStatus.NOT_FOUND, {"error": str(exc)})
                            return
                        except _plugin_loader.PluginError as exc:
                            self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                            return
                        self._send_json(HTTPStatus.OK, res)
                        return
                    if len(parts) == 3 and parts[1] == "media":
                        sub_parts = parts[2].split("/")
                        if len(sub_parts) == 2 and sub_parts[1] == "delete":
                            try:
                                _plugin_loader.require_permission(plugins_dir, parts[0], "theme")
                                res = _plugin_loader.delete_plugin_media(plugins_dir, parts[0], sub_parts[0])
                            except _plugin_loader.PluginNotFoundError as exc:
                                self._send_json(HTTPStatus.NOT_FOUND, {"error": str(exc)})
                                return
                            except _plugin_loader.PluginError as exc:
                                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                                return
                            self._send_json(HTTPStatus.OK, res)
                            return
                        if len(sub_parts) == 1:
                            import base64 as _b64
                            b = body or {}
                            fname = str(b.get("filename") or "").strip()
                            b64_data = str(b.get("dataBase64") or "")
                            try:
                                _plugin_loader.require_permission(plugins_dir, parts[0], "theme")
                                raw_bytes = _b64.b64decode(b64_data, validate=True) if b64_data else b""
                                res = _plugin_loader.save_plugin_media(
                                    plugins_dir, parts[0], sub_parts[0], fname, raw_bytes
                                )
                            except _plugin_loader.PluginNotFoundError as exc:
                                self._send_json(HTTPStatus.NOT_FOUND, {"error": str(exc)})
                                return
                            except (_plugin_loader.PluginError, ValueError) as exc:
                                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                                return
                            self._send_json(HTTPStatus.OK, res)
                            return

                if path == "/api/config":
                    updated = live.update_config(body)
                    self._send_json(HTTPStatus.OK, updated)
                    return

                if path == "/api/backups":
                    reason = str(body.get("reason") or "manual")
                    manifest = ctx.backup_manager.create_backup(reason=reason)
                    self._send_json(HTTPStatus.CREATED, manifest)
                    return

                if path.startswith("/api/backups/") and path.endswith("/restore"):
                    backup_id = path[len("/api/backups/") : -len("/restore")].strip("/")
                    allow_running = bool(body.get("allowIfRunning", False))
                    if body.get("mode") == "full" and not isinstance(body.get("expectedRemoved"), list):
                        raise ValueError("メタデータ完全復元には除去予定ファイルの確認が必要です")
                    result = ctx.restore(backup_id, allow_running, body.get("mode", "partial"), body.get("expectedRemoved"))
                    self._send_json(HTTPStatus.OK, result)
                    return

                if path == "/api/hashes/scan":
                    result = ctx.db.scan_konoasset_data_dir(ctx.config.konoasset_path)
                    self._send_json(HTTPStatus.OK, result)
                    return

                if path == "/api/watcher/scan":
                    result = ctx.watcher.scan_once()
                    self._send_json(HTTPStatus.OK, result)
                    return

                if path.startswith("/api/watcher/queue/") and path.endswith("/status"):
                    raw_id = path[len("/api/watcher/queue/") : -len("/status")].strip("/")
                    item_id = int(raw_id)
                    new_status = str(body.get("status", ""))
                    ok = ctx.db.update_queue_status(item_id, new_status)
                    if not ok:
                        self._send_json(HTTPStatus.NOT_FOUND, {"error": "Queue item not found"})
                        return
                    self._send_json(HTTPStatus.OK, {"id": item_id, "status": new_status})
                    return

                if path == "/api/assets/bulk-update":
                    result = bulk_update_assets(
                        store=ctx.store,
                        asset_ids=body.get("assetIds", []),
                        category=body.get("category"),
                        add_tags=body.get("addTags"),
                        remove_tags=body.get("removeTags"),
                        add_supported_avatars=body.get("addSupportedAvatars"),
                        remove_supported_avatars=body.get("removeSupportedAvatars"),
                        clear_category=bool(body.get("clearCategory", False)),
                        dry_run=bool(body.get("dryRun", False)),
                        allow_if_running=bool(body.get("allowIfRunning", False)),
                    )
                    self._send_json(HTTPStatus.OK, result)
                    return

                if path.startswith("/api/assets/") and path.endswith("/archive-original"):
                    asset_id = path[len("/api/assets/") : -len("/archive-original")].strip("/")
                    src = windows_path_to_wsl(str(body.get("srcPath") or ""))
                    if not _kap_helpers._is_within_any_dir(src, ctx.allowed_file_dirs()):
                        self._send_json(
                            HTTPStatus.FORBIDDEN,
                            {"error": "srcPath is outside allowed directories"},
                        )
                        return
                    res = archive_original_file_to_asset(
                        ctx.store,
                        asset_id=asset_id,
                        src_path=src,
                        move=bool(body.get("move", False)),
                    )
                    self._send_json(HTTPStatus.OK, res)
                    return

                if path.startswith("/api/assets/") and path.endswith("/extra"):
                    asset_id = path[len("/api/assets/") : -len("/extra")].strip("/")
                    saved = ctx.db.upsert_asset_extra(asset_id, body)
                    self._send_json(HTTPStatus.OK, saved)
                    return

                if path == "/api/licenses/bulk":
                    result = save_licenses_bulk(
                        db=ctx.db,
                        store=ctx.store,
                        asset_ids=body.get("assetIds", []),
                        license_payload=body.get("license", {}),
                        sync_to_konoasset_tags=bool(body.get("syncToKonoAssetTags", False)),
                        allow_if_running=bool(body.get("allowIfRunning", False)),
                    )
                    self._send_json(HTTPStatus.OK, result)
                    return

                if path == "/api/booth/tags/fetch":
                    raw_ids = body.get("boothItemIds")
                    if raw_ids is None and body.get("boothItemId") is not None:
                        raw_ids = [body.get("boothItemId")]
                    if not isinstance(raw_ids, list) or not raw_ids:
                        raise ValueError("boothItemIds must be a non-empty list of positive integers")
                    clean_ids: List[int] = []
                    seen_ids: set[int] = set()
                    for raw_id in raw_ids:
                        try:
                            bid = int(raw_id)
                        except (TypeError, ValueError):
                            raise ValueError(f"Invalid boothItemId: {raw_id!r}")
                        if bid <= 0:
                            raise ValueError(f"boothItemId must be positive: {bid}")
                        if bid not in seen_ids:
                            seen_ids.add(bid)
                            clean_ids.append(bid)
                    if len(clean_ids) > 20:
                        raise ValueError("boothItemIds cannot exceed 20 items per request")
                    try:
                        delay_sec = float(body.get("delaySec", 0.35))
                    except (TypeError, ValueError):
                        delay_sec = 0.35
                    delay_sec = max(0.0, min(3.0, delay_sec))

                    fetcher = getattr(ctx, "booth_item_fetcher", None) or fetch_booth_item_json
                    fetched_items: List[Dict[str, Any]] = []
                    errors: List[Dict[str, Any]] = []
                    for idx, bid in enumerate(clean_ids):
                        if idx > 0 and delay_sec > 0:
                            time.sleep(delay_sec)
                        try:
                            meta = fetcher(bid)
                            raw_tags = meta.get("tags") if isinstance(meta, dict) else []
                            tags = [
                                str(t).strip()
                                for t in (raw_tags or [])
                                if isinstance(t, str) and t.strip()
                            ]
                            fetched_items.append(
                                {
                                    "boothItemId": bid,
                                    "title": str((meta or {}).get("title") or ""),
                                    "creator": str((meta or {}).get("creator") or ""),
                                    "categoryHint": str((meta or {}).get("category_hint") or ""),
                                    "tags": tags,
                                    "shopItemUrl": str(
                                        (meta or {}).get("shop_item_url")
                                        or f"https://booth.pm/ja/items/{bid}"
                                    ),
                                }
                            )
                        except Exception as exc:
                            errors.append({"boothItemId": bid, "error": str(exc)})
                    self._send_json(
                        HTTPStatus.OK,
                        {
                            "ok": True,
                            "fetchedCount": len(fetched_items),
                            "errorCount": len(errors),
                            "items": fetched_items,
                            "errors": errors,
                        },
                    )
                    return

                if path == "/api/booth/crawl/add":
                    raw_text = str(body.get("text") or "")
                    urls = body.get("urls") or []
                    if isinstance(urls, list) and urls:
                        raw_text = "\n".join([raw_text] + [str(u) for u in urls])
                    parsed_items = parse_booth_urls(raw_text)
                    added = [ctx.db.add_booth_crawl_item(bid, url) for bid, url in parsed_items]
                    self._send_json(
                        HTTPStatus.CREATED,
                        {"addedCount": len(added), "items": added},
                    )
                    return

                if path == "/api/booth/crawl/fetch":
                    ids = body.get("boothItemIds")
                    delay = float(body.get("delaySec", 0.6))
                    result = fetch_crawl_items_meta(
                        db=ctx.db,
                        booth_item_ids=[int(x) for x in ids] if isinstance(ids, list) else None,
                        delay_sec=delay,
                    )
                    self._send_json(HTTPStatus.OK, result)
                    return

                if path == "/api/booth/crawl/register":
                    ids = [int(x) for x in body.get("boothItemIds", [])]
                    result = register_booth_items_to_konoasset(
                        db=ctx.db,
                        store=ctx.store,
                        booth_item_ids=ids,
                        asset_type=str(body.get("assetType") or "AvatarWearable"),
                        default_category=str(body.get("defaultCategory") or ""),
                        default_tags=body.get("defaultTags"),
                        skip_existing=bool(body.get("skipExisting", True)),
                        allow_if_running=bool(body.get("allowIfRunning", False)),
                        category_rules=ctx.rules_store.load(),
                        auto_categorize=bool(body.get("autoCategorize", True)),
                        shared_body_groups=ctx.shared_bodies_store.load(),
                        expand_shared_bodies=bool(body.get("expandSharedBodies", True)),
                    )
                    self._send_json(HTTPStatus.OK, result)
                    return

                if path == "/api/booth/auto-capture":
                    items = body.get("items")
                    if items is None and isinstance(body, dict) and (
                        "boothItemId" in body or "url" in body
                    ):
                        items = [body]
                    if not isinstance(items, list):
                        raise ValueError("items must be a list")
                    auto_reg = body.get("autoRegisterPurchased")
                    if auto_reg is None:
                        auto_reg = ctx.config.booth_auto_register_purchased
                    capture_unpurchased = body.get("captureUnpurchased")
                    if capture_unpurchased is None:
                        capture_unpurchased = ctx.config.booth_capture_unpurchased
                    allow_running = body.get("allowIfRunning")
                    if allow_running is None:
                        allow_running = ctx.config.allow_write_while_running
                    result = handle_booth_auto_capture(
                        db=ctx.db,
                        store=ctx.store,
                        items=items,
                        auto_register_purchased=bool(auto_reg),
                        capture_unpurchased=bool(capture_unpurchased),
                        category_rules=ctx.rules_store.load(),
                        shared_body_groups=ctx.shared_bodies_store.load(),
                        allow_if_running=bool(allow_running),
                    )
                    self._send_json(HTTPStatus.OK, result)
                    return

                if path == "/api/booth/flush-purchased":
                    allow_running = body.get("allowIfRunning")
                    if allow_running is None:
                        allow_running = ctx.config.allow_write_while_running
                    res = ctx.flush_pending_purchased(allow_if_running=bool(allow_running))
                    self._send_json(HTTPStatus.OK, res)
                    return

                if path.startswith("/api/booth/crawl/") and path.endswith("/delete"):
                    raw_id = path[len("/api/booth/crawl/") : -len("/delete")].strip("/")
                    ok = ctx.db.delete_booth_crawl_item(int(raw_id))
                    if not ok:
                        self._send_json(HTTPStatus.NOT_FOUND, {"error": "Crawl item not found"})
                        return
                    self._send_json(HTTPStatus.OK, {"deletedBoothItemId": int(raw_id)})
                    return

                if path == "/api/unity/projects":
                    projects = body.get("projects", [])
                    if not isinstance(projects, list):
                        raise ValueError("projects must be a list")
                    cleaned = [
                        {
                            "name": str(p.get("name") or "").strip(),
                            "path": str(p.get("path") or "").strip(),
                        }
                        for p in projects
                        if isinstance(p, dict) and str(p.get("path") or "").strip()
                    ]
                    ctx = live
                    ctx.update_config({"unity_projects": cleaned})
                    self._send_json(
                        HTTPStatus.OK,
                        {"items": inspect_unity_projects(ctx.config.unity_projects)},
                    )
                    return

                if path == "/api/unity/send":
                    res = send_asset_file_to_unity(
                        store=ctx.store,
                        db=ctx.db,
                        asset_id=str(body.get("assetId") or ""),
                        rel_path=str(body.get("relPath") or ""),
                        mode=str(body.get("mode") or "copy_to_inbox"),
                        project_name=str(body.get("projectName") or ""),
                        project_path=str(body.get("projectPath") or ""),
                        write_license_memo=bool(body.get("writeLicenseMemo", True)),
                    )
                    self._send_json(HTTPStatus.OK, res)
                    return

                if path == "/api/categorize/rules":
                    if body.get("reset"):
                        rules = ctx.rules_store.reset()
                    else:
                        rules_in = body.get("rules")
                        if not isinstance(rules_in, list):
                            raise ValueError("rules must be a list")
                        rules = ctx.rules_store.save(rules_in)
                    self._send_json(HTTPStatus.OK, {"rules": rules})
                    return

                if path == "/api/categorize/preview":
                    res = preview_auto_categorize(
                        store=ctx.store,
                        rules=ctx.rules_store.load(),
                        only_unclassified=bool(body.get("onlyUnclassified", True)),
                        shared_body_groups=ctx.shared_bodies_store.load(),
                    )
                    self._send_json(HTTPStatus.OK, res)
                    return

                if path == "/api/categorize/apply":
                    assignments = body.get("assignments")
                    if not isinstance(assignments, list):
                        raise ValueError("assignments must be a list")
                    res = apply_category_assignments(
                        store=ctx.store,
                        assignments=assignments,
                        allow_if_running=bool(body.get("allowIfRunning", False)),
                    )
                    self._send_json(HTTPStatus.OK, res)
                    return

                if path == "/api/shared-bodies":
                    if body.get("reset"):
                        groups = ctx.shared_bodies_store.reset()
                    else:
                        groups_in = body.get("groups")
                        if not isinstance(groups_in, list):
                            raise ValueError("groups must be a list")
                        groups = ctx.shared_bodies_store.save(groups_in)
                    self._send_json(HTTPStatus.OK, {"groups": groups})
                    return

                if path == "/api/downloads/scan":
                    raw_paths = body.get("historyPaths") or []
                    if raw_paths:
                        paths = [windows_path_to_wsl(str(p)) for p in raw_paths if str(p).strip()]
                    else:
                        paths = [] if ctx.config.port == 18322 else [Path(d["path"]) for d in discover_browser_history_dbs()]
                    for source in paths:
                        ctx.config.check_test_path(source)
                    res = scan_browser_downloads(
                        history_paths=paths,
                        store=ctx.store,
                        db=ctx.db,
                        only_known_shops=bool(body.get("onlyKnownShops", True)),
                        limit=int(body.get("limit", 200)),
                    )
                    self._send_json(HTTPStatus.OK, res)
                    return

                if path == "/api/downloads/import":
                    entries = body.get("entries") or []
                    if not isinstance(entries, list):
                        raise ValueError("entries must be a list")
                    res = import_downloads_to_konoasset(
                        db=ctx.db,
                        store=ctx.store,
                        entries=entries,
                        asset_type=str(body.get("assetType") or "AvatarWearable"),
                        archive_original=bool(body.get("archiveOriginal", True)),
                        move_original=bool(body.get("moveOriginal", False)),
                        category_rules=ctx.rules_store.load(),
                        shared_body_groups=ctx.shared_bodies_store.load(),
                        allow_if_running=bool(body.get("allowIfRunning", False)),
                    )
                    self._send_json(HTTPStatus.OK, res)
                    return

                if path == "/api/vtyle/register":
                    items_in = body.get("items") or []
                    raw_text = str(body.get("text") or "")
                    if raw_text and not items_in:
                        parsed = parse_vtyle_urls(raw_text)
                        for pid, url in parsed:
                            try:
                                meta = fetch_vtyle_product_meta(pid)
                            except Exception:
                                meta = {
                                    "productId": pid,
                                    "url": url,
                                    "title": f"VTYLE Product {pid}",
                                    "creator": "VTYLE Shop",
                                }
                            items_in.append(meta)
                    res = register_vtyle_items_to_konoasset(
                        db=ctx.db,
                        store=ctx.store,
                        items=items_in,
                        asset_type=str(body.get("assetType") or "AvatarWearable"),
                        default_category=str(body.get("defaultCategory") or ""),
                        default_tags=body.get("defaultTags"),
                        category_rules=ctx.rules_store.load(),
                        shared_body_groups=ctx.shared_bodies_store.load(),
                        allow_if_running=bool(body.get("allowIfRunning", False)),
                    )
                    self._send_json(HTTPStatus.OK, res)
                    return

                if path == "/api/outfits":
                    name = str(body.get("name") or "").strip()
                    if not name:
                        raise ValueError("コーデ名を入力してください")
                    outfit_id = str(body.get("id") or "").strip() or f"outfit-{uuid.uuid4().hex[:10]}"
                    saved = ctx.db.upsert_outfit(
                        outfit_id=outfit_id,
                        name=name,
                        avatar_id=str(body.get("avatarId") or body.get("avatar_id") or ""),
                        asset_ids=body.get("assetIds") if "assetIds" in body else body.get("asset_ids"),
                        notes=str(body.get("notes") or ""),
                    )
                    self._send_json(HTTPStatus.OK, saved)
                    return

                if path.startswith("/api/outfits/") and path.endswith("/delete"):
                    outfit_id = path[len("/api/outfits/") : -len("/delete")].strip("/")
                    ok = ctx.db.delete_outfit(outfit_id)
                    if not ok:
                        self._send_json(HTTPStatus.NOT_FOUND, {"error": "Outfit not found"})
                        return
                    self._send_json(HTTPStatus.OK, {"deletedOutfitId": outfit_id})
                    return

                if path.startswith("/api/outfits/") and path.endswith("/send-unity"):
                    outfit_id = path[len("/api/outfits/") : -len("/send-unity")].strip("/")
                    outfit = ctx.db.get_outfit(outfit_id)
                    if not outfit:
                        self._send_json(HTTPStatus.NOT_FOUND, {"error": "Outfit not found"})
                        return
                    proj_path = str(body.get("projectPath") or "").strip()
                    if not proj_path:
                        raise ValueError("projectPath が指定されていません")
                    res = send_outfit_to_unity(
                        outfit=outfit,
                        all_assets=ctx.list_enriched_assets(),
                        store=ctx.store,
                        db=ctx.db,
                        project_name=str(body.get("projectName") or ""),
                        project_path=str(windows_path_to_wsl(proj_path)),
                    )
                    self._send_json(HTTPStatus.OK, res)
                    return

                if path == "/api/updates/check":
                    ids = body.get("boothItemIds")
                    delay = float(body.get("delaySec", 0.5))
                    res = check_booth_updates(
                        store=ctx.store,
                        db=ctx.db,
                        booth_item_ids=[int(x) for x in ids] if isinstance(ids, list) else None,
                        delay_sec=delay,
                    )
                    self._send_json(HTTPStatus.OK, res)
                    return

                if path.startswith("/api/updates/") and path.endswith("/dismiss"):
                    raw_id = path[len("/api/updates/") : -len("/dismiss")].strip("/")
                    ok = ctx.db.dismiss_update_flag(int(raw_id))
                    if not ok:
                        self._send_json(HTTPStatus.NOT_FOUND, {"error": "Update check entry not found"})
                        return
                    self._send_json(HTTPStatus.OK, {"dismissedBoothItemId": int(raw_id)})
                    return

                self._send_json(HTTPStatus.NOT_FOUND, {"error": f"Unknown endpoint: {path}"})
            except PayloadTooLargeError as exc:
                self._send_json(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, {"error": str(exc)})
            except KonoAssetRunningError as exc:
                self._send_json(HTTPStatus.CONFLICT, {"error": str(exc)})
            except FileNotFoundError as exc:
                self._send_json(HTTPStatus.NOT_FOUND, {"error": str(exc)})
            except (ValueError, json.JSONDecodeError) as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            except Exception as exc:
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": str(exc)})

    return Handler


def create_server(
    config_file: Path,
    extension_dir: Path,
    host: str | None = None,
    port: int | None = None,
) -> Tuple[ThreadingHTTPServer, AppContext]:
    ctx = AppContext(config_file=config_file, extension_dir=extension_dir, allow_offline=True)
    if not ctx.config.api_token:
        ctx.config.api_token = secrets.token_urlsafe(24)
        ctx.config.save(ctx.config_file)
    bind_host = host or ctx.config.host
    bind_port = port if port is not None else ctx.config.port
    if bind_port and (bind_port == 18322) != (ctx.config.port == 18322):
        raise ValueError("テスト環境と通常環境のポートは兼用できません")
    server = ThreadingHTTPServer((bind_host, bind_port), make_handler(ctx))
    return server, ctx


def main() -> None:
    import sys
    for _stream in (sys.stdout, sys.stderr):
        if _stream is not None and hasattr(_stream, "reconfigure"):
            try:
                _stream.reconfigure(encoding="utf-8", errors="replace")
            except Exception:
                pass
    root = (Path(sys.executable).resolve().parent if getattr(sys, "frozen", False)
            else Path(__file__).resolve().parent.parent)
    parser = argparse.ArgumentParser(description=f"KonoAsset-Ext ローカルブリッジ v{APP_VERSION}")
    parser.add_argument("--config", type=Path, default=root / "plugin_data" / "config.json")
    parser.add_argument("--host", type=str, default=None)
    parser.add_argument("--port", type=int, default=None)
    parser.add_argument("--no-watch", action="store_true", help="バックグラウンド監視を無効化")
    parser.add_argument("--parent-stdin", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()

    # 同じ設定での重複起動を、設定やDBを開く前に拒否する。
    if os.name == "nt":
        import ctypes
        import hashlib
        mutex = ctypes.WinDLL("kernel32", use_last_error=True).CreateMutexW
        mutex.restype = ctypes.c_void_p
        key = hashlib.sha256(str(args.config.resolve()).lower().encode()).hexdigest()
        handle = mutex(None, False, "KonoAssetPlusBridge-" + key)
        if not handle or ctypes.get_last_error() == 183:
            return
    server, ctx = create_server(
        config_file=args.config,
        extension_dir=root / "extension",
        host=args.host,
        port=args.port,
    )
    if not args.no_watch:
        ctx.start_exit_watcher()
    if not args.no_watch and ctx.watcher and ctx.config.watch_dirs:
        ctx.watcher.start_background()

    host, port = server.server_address
    if port != 18322:
        try:
            ctx.ensure_initial_bundled_plugins()
        except Exception as exc:
            _safe_print(f"[konoasset-ext] bundled plugins init warning: {exc}")
    if not args.no_watch and port != 18322:
        ctx.hotkey_manager.start()
    if ctx.config.allow_native_plugins:
        ctx.process_manager.sync_enabled_native_plugins(
            ctx.config.plugin_path / "plugins",
            allow_native_plugins=True,
            bridge_url=f"http://{host}:{port}",
        )
    _safe_print(f"KonoAsset-Ext Bridge v{APP_VERSION} running at http://{host}:{port}/")
    _safe_print(f"  KonoAsset Data Dir : {ctx.config.konoasset_path}")
    _safe_print(f"  Plugin Sidecar Dir : {ctx.config.plugin_path}")
    if args.parent_stdin:
        # 自動起動したアプリがパイプを閉じたときだけ、通常の終了処理へ進む。
        def wait_for_parent() -> None:
            try:
                while os.read(0, 1):
                    pass
            except OSError:
                pass
            server.shutdown()

        threading.Thread(target=wait_for_parent, daemon=True).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        ctx.stop_exit_watcher()
        if (args.parent_stdin and not args.no_watch and ctx.config.auto_flush_on_exit
                and ctx.config.booth_auto_register_purchased):
            # 4 秒間隔の終了監視が次に動く前に EOF が届く場合も、従来の安全確認を通す。
            try:
                ctx.snapshot()
                ctx.on_process_state(is_konoasset_running())
            except Exception as exc:
                _safe_print(f"[konoasset-ext] final exit watcher error: {exc}")
        ctx.hotkey_manager.stop()
        ctx.stop_all_native_plugins()
        if ctx.watcher:
            ctx.watcher.stop_background()
        server.server_close()


if __name__ == "__main__":
    main()
