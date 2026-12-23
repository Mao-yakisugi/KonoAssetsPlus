"""Sandboxed Plugin Foundation (Phase 1-3) for KonoAsset-Ext / KonoAsset+Plus.

Safety guarantees:
- Sandbox plugins (default) only serve static frontend assets (.js, .css, images, .json).
- Native plugins require master policy ON + explicit user approval + SHA-256 integrity match.
- Newly discovered or updated native plugins default to enabled: False and unapproved.
- Strict manifest.json validation, boundary-checked path resolution, and atomic state writes.
- Per-plugin isolated key-value storage with size limits.
"""

from __future__ import annotations

import base64
from datetime import datetime, timezone
import hashlib
import io
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import time
import zipfile
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import unquote, urlparse

PLUGIN_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{1,48}$")
MCP_TOOL_NAME_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,47}$")
ALLOWED_RUNTIMES = frozenset({"sandbox", "native"})
ALLOWED_BACKEND_RUNNERS = frozenset({"python", "node", "executable"})
ALLOWED_BACKEND_TRANSPORTS = frozenset({"stdio", "none"})
BACKEND_RUNNER_EXTENSIONS = {
    "python": frozenset({".py"}),
    "node": frozenset({".js", ".mjs", ".cjs"}),
    "executable": frozenset({".exe"}),
}
NATIVE_ONLY_PERMISSIONS = frozenset({"backend:process", "mcp:server", "network:local"})
ALLOWED_PERMISSIONS = frozenset({
    "theme",
    "ui:settings",
    "toast",
    "i18n",
    "storage",
    "assets:read",
    "outfits:read",
    "mcp:tools",
    "assets:write",
    "backend:process",
    "mcp:server",
    "network:local",
})
PERMISSION_META: Dict[str, Dict[str, str]] = {
    "theme": {"id": "theme", "risk": "low", "descKey": "plugin.permDesc.theme"},
    "ui:settings": {"id": "ui:settings", "risk": "low", "descKey": "plugin.permDesc.ui:settings"},
    "toast": {"id": "toast", "risk": "low", "descKey": "plugin.permDesc.toast"},
    "i18n": {"id": "i18n", "risk": "low", "descKey": "plugin.permDesc.i18n"},
    "storage": {"id": "storage", "risk": "medium", "descKey": "plugin.permDesc.storage"},
    "assets:read": {"id": "assets:read", "risk": "medium", "descKey": "plugin.permDesc.assets:read"},
    "outfits:read": {"id": "outfits:read", "risk": "medium", "descKey": "plugin.permDesc.outfits:read"},
    "mcp:tools": {"id": "mcp:tools", "risk": "medium", "descKey": "plugin.permDesc.mcp:tools"},
    "assets:write": {"id": "assets:write", "risk": "high", "descKey": "plugin.permDesc.assets:write"},
    "backend:process": {"id": "backend:process", "risk": "critical", "descKey": "plugin.permDesc.backend:process"},
    "mcp:server": {"id": "mcp:server", "risk": "critical", "descKey": "plugin.permDesc.mcp:server"},
    "network:local": {"id": "network:local", "risk": "high", "descKey": "plugin.permDesc.network:local"},
}
ALLOWED_EXTENSIONS = frozenset({
    ".js", ".css", ".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg", ".json",
    ".mp4", ".webm", ".woff2", ".woff", ".ttf", ".otf",
})
ALLOWED_INSTALL_TEXT_EXTS = frozenset({".md", ".txt"})
ALLOWED_NATIVE_CODE_EXTS = frozenset({".py", ".mjs", ".cjs", ".exe"})
ALWAYS_DISALLOWED_EXTENSIONS = frozenset({
    ".pyw", ".pyc", ".bat", ".cmd", ".ps1", ".vbs", ".sh", ".dll", ".so", ".dylib", ".msi", ".scr", ".com",
})
DISALLOWED_EXEC_EXTENSIONS = frozenset({
    ".py", ".pyw", ".pyc", ".exe", ".bat", ".cmd", ".ps1", ".vbs", ".sh", ".dll", ".so", ".dylib", ".msi", ".scr", ".com",
})
DISALLOWED_RUNNER_BASENAMES = frozenset({
    "cmd.exe", "powershell.exe", "pwsh.exe", "wscript.exe", "cscript.exe", "mshta.exe", "rundll32.exe", "regsvr32.exe",
})

STATE_FILENAME = "plugins_state.json"
PLUGIN_MEDIA_DIRNAME = ".plugin_media"
PLUGIN_MEDIA_SLOT_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,31}$")
MAX_PLUGIN_STORAGE_BYTES = 256 * 1024  # 256 KB per plugin
MAX_PLUGIN_STORAGE_KEY_LEN = 128
MAX_PLUGIN_ASSET_BYTES = 5 * 1024 * 1024  # 5 MB
MAX_PLUGIN_MEDIA_IMAGE_BYTES = 25 * 1024 * 1024  # 25 MB (PNG/JPG/WebP/GIF)
MAX_PLUGIN_MEDIA_VIDEO_BYTES = 60 * 1024 * 1024  # 60 MB (MP4/WebM)
MAX_PLUGIN_MEDIA_FONT_BYTES = 25 * 1024 * 1024   # 25 MB (WOFF2/WOFF/TTF/OTF)
MAX_PLUGIN_MEDIA_SLOTS = 8
MAX_ZIP_BYTES = 10 * 1024 * 1024  # 10 MB compressed
MAX_UNPACKED_BYTES = 25 * 1024 * 1024  # 25 MB unpacked total
MAX_PLUGIN_FILES = 200

CONTENT_TYPES = {
    ".js": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".svg": "image/svg+xml",
    ".json": "application/json; charset=utf-8",
    ".mp4": "video/mp4",
    ".webm": "video/webm",
    ".woff2": "font/woff2",
    ".woff": "font/woff",
    ".ttf": "font/ttf",
    ".otf": "font/otf",
}

PLUGIN_MEDIA_KINDS: Dict[str, Tuple[str, int]] = {
    ".png": ("image", MAX_PLUGIN_MEDIA_IMAGE_BYTES),
    ".jpg": ("image", MAX_PLUGIN_MEDIA_IMAGE_BYTES),
    ".jpeg": ("image", MAX_PLUGIN_MEDIA_IMAGE_BYTES),
    ".webp": ("image", MAX_PLUGIN_MEDIA_IMAGE_BYTES),
    ".gif": ("image", MAX_PLUGIN_MEDIA_IMAGE_BYTES),
    ".mp4": ("video", MAX_PLUGIN_MEDIA_VIDEO_BYTES),
    ".webm": ("video", MAX_PLUGIN_MEDIA_VIDEO_BYTES),
    ".woff2": ("font", MAX_PLUGIN_MEDIA_FONT_BYTES),
    ".woff": ("font", MAX_PLUGIN_MEDIA_FONT_BYTES),
    ".ttf": ("font", MAX_PLUGIN_MEDIA_FONT_BYTES),
    ".otf": ("font", MAX_PLUGIN_MEDIA_FONT_BYTES),
}


class PluginError(ValueError):
    """Base error for plugin validation/security failures."""


class PluginPathError(PluginError):
    """Raised on path traversal or disallowed file extensions."""


class PluginNotFoundError(LookupError):
    """Raised when a plugin or asset does not exist."""


def ensure_plugins_dir(plugins_dir: Path) -> Path:
    p = Path(plugins_dir).resolve()
    p.mkdir(parents=True, exist_ok=True)
    return p


def _state_path(plugins_dir: Path) -> Path:
    return ensure_plugins_dir(plugins_dir) / STATE_FILENAME


def _atomic_write_json(path: Path, data: Dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = json.dumps(data, ensure_ascii=False, indent=2)
    fd, tmp_name = tempfile.mkstemp(prefix=".kap_plugin_", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(payload)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp_name, path)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def load_plugins_state(plugins_dir: Path) -> Dict[str, Dict[str, Any]]:
    sp = _state_path(plugins_dir)
    if not sp.is_file():
        return {}
    try:
        raw = json.loads(sp.read_text(encoding="utf-8"))
        if isinstance(raw, dict):
            out: Dict[str, Dict[str, Any]] = {}
            for k, v in raw.items():
                if isinstance(k, str) and isinstance(v, dict):
                    item: Dict[str, Any] = {
                        "enabled": bool(v.get("enabled", False)),
                        "storage": dict(v.get("storage")) if isinstance(v.get("storage"), dict) else {},
                    }
                    if isinstance(v.get("trust"), dict):
                        item["trust"] = dict(v["trust"])
                    out[k] = item
            return out
    except Exception:
        pass
    return {}


def save_plugins_state(plugins_dir: Path, state: Dict[str, Dict[str, Any]]) -> None:
    _atomic_write_json(_state_path(plugins_dir), state)


def validate_plugin_id(plugin_id: object) -> str:
    pid = str(plugin_id or "").strip()
    if not PLUGIN_ID_RE.fullmatch(pid):
        raise PluginError(
            f"Invalid plugin id: {pid!r} (must match {PLUGIN_ID_RE.pattern})"
        )
    return pid


def _parse_source_url(raw_url: Any, warnings: List[str]) -> Tuple[str, str]:
    """Validate optional manifest source/homepage URL (https only) and classify host."""
    if raw_url is None:
        return "", ""
    text = str(raw_url).strip()
    if not text:
        return "", ""
    if len(text) > 512 or any(ord(ch) < 32 or ord(ch) == 127 for ch in text):
        warnings.append("Invalid homepage URL ignored")
        return "", ""
    parsed = urlparse(text)
    if parsed.scheme.lower() != "https" or not parsed.netloc or parsed.username or parsed.password:
        warnings.append("manifest.homepage must be a valid https:// URL; ignored")
        return "", ""
    host = (parsed.hostname or "").lower()
    if not host or "." not in host:
        warnings.append("Invalid homepage hostname ignored")
        return "", ""
    if host == "github.com" or host.endswith(".github.io"):
        return text, "github"
    if host == "booth.pm" or host.endswith(".booth.pm"):
        return text, "booth"
    return text, "web"


def _evaluate_provenance(manifest: Dict[str, Any], *, is_official: bool = False) -> Dict[str, Any]:
    """Evaluate plugin author/source provenance (soft guidance: never blocks loading)."""
    author = str(manifest.get("author") or "").strip()
    homepage = str(manifest.get("homepage") or "").strip()
    source_kind = str(manifest.get("sourceKind") or "").strip()
    has_author = bool(author)
    has_homepage = bool(homepage)
    is_preferred_source = source_kind in ("github", "booth")

    if is_official:
        return {
            "level": "official",
            "official": True,
            "hasAuthor": has_author,
            "hasHomepage": has_homepage,
            "sourceKind": source_kind,
            "isPreferredSource": is_preferred_source,
            "missing": [],
        }

    missing: List[str] = []
    if not has_author:
        missing.append("author")
    if not has_homepage:
        missing.append("homepage")
    elif not is_preferred_source:
        missing.append("github_or_booth")

    level = "standard" if (has_author and is_preferred_source) else "low_trust"
    return {
        "level": level,
        "official": False,
        "hasAuthor": has_author,
        "hasHomepage": has_homepage,
        "sourceKind": source_kind,
        "isPreferredSource": is_preferred_source,
        "missing": missing,
    }


def _is_link(path: Path) -> bool:
    try:
        info = path.lstat()
    except FileNotFoundError:
        return False
    return stat.S_ISLNK(info.st_mode) or (
        os.name == "nt" and bool(info.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT)
    )


def _bundled_root(root: Path) -> Path:
    # 配布物の直下を優先し、同名のフォルダーが一段重なる構成だけを許容する。
    if _is_link(root):
        raise PluginPathError("Invalid bundled plugin directory")
    if not (root / "pack.json").is_file():
        nested = root / "bundled_plugins"
        if not _is_link(nested) and (nested / "pack.json").is_file():
            root = nested
    if _is_link(root / "pack.json"):
        raise PluginPathError("Invalid bundled plugin index")
    return root


def _collect_bundled_official_hashes(bundled_dir: Optional[Path]) -> Dict[str, str]:
    """Return {plugin_id: content_hash} for official bundled plugins to prevent spoofing."""
    if bundled_dir is None:
        candidate = Path(__file__).resolve().parent.parent / "bundled_plugins"
        if candidate.is_dir():
            bundled_dir = candidate
    if bundled_dir is None or not bundled_dir.is_dir():
        return {}
    try:
        bundled_dir = _bundled_root(bundled_dir)
    except PluginPathError:
        return {}
    hashes: Dict[str, str] = {}
    for entry in sorted(bundled_dir.iterdir()):
        if not entry.is_dir() or entry.name.startswith(".") or entry.name == "__pycache__":
            continue
        if not (entry / "manifest.json").is_file():
            continue
        try:
            m, _ = parse_manifest(entry)
            hashes[m["id"]] = compute_plugin_hash(entry)
        except Exception:
            continue
    return hashes


def _validate_rel_file_path(rel_path: str, allowed_exts: frozenset[str]) -> str:
    raw = unquote(str(rel_path or "")).strip()
    if not raw or "\x00" in raw or "\\" in raw:
        raise PluginPathError(f"Invalid asset path: {rel_path!r}")
    if raw.startswith("/") or re.match(r"^[A-Za-z]:", raw):
        raise PluginPathError(f"Absolute path not allowed: {rel_path!r}")
    parts = raw.split("/")
    if any(part in ("", ".", "..") for part in parts):
        raise PluginPathError(f"Path traversal or invalid segment: {rel_path!r}")
    normalized = "/".join(parts)
    ext = Path(normalized).suffix.lower()
    if ext not in allowed_exts:
        raise PluginPathError(f"Disallowed file extension: {ext!r}")
    return normalized


def _validate_rel_asset_path(rel_path: str) -> str:
    return _validate_rel_file_path(rel_path, ALLOWED_EXTENSIONS)


def _resolve_within_dir(base_dir: Path, rel_path: str, *, allowed_exts: frozenset[str] = ALLOWED_EXTENSIONS) -> Tuple[str, Path]:
    normalized = _validate_rel_file_path(rel_path, allowed_exts)
    base_resolved = base_dir.resolve()
    target = (base_resolved / normalized).resolve()
    try:
        target.relative_to(base_resolved)
    except ValueError as exc:
        raise PluginPathError(f"Asset escapes plugin directory: {rel_path!r}") from exc
    if target.is_symlink():
        raise PluginPathError(f"Symlink not allowed: {rel_path!r}")
    return normalized, target


def compute_plugin_hash(plugin_dir: Path) -> str:
    """Compute a deterministic SHA-256 hash over all files in plugin_dir."""
    base = plugin_dir.resolve()
    hasher = hashlib.sha256()
    files: List[Tuple[str, Path]] = []
    for p in base.rglob("*"):
        if _is_link(p):
            raise PluginPathError(f"Symlink not allowed in plugin: {p.name}")
        if not p.is_file():
            continue
        rel = p.relative_to(base)
        if any(part.startswith(".") or part in ("__pycache__", "__MACOSX") for part in rel.parts):
            continue
        if p.suffix.lower() == ".pyc":
            continue
        files.append((rel.as_posix(), p))
    files.sort(key=lambda item: item[0])
    for rel_posix, fpath in files:
        hasher.update(rel_posix.encode("utf-8"))
        hasher.update(b"\x00")
        with open(fpath, "rb") as fh:
            while True:
                chunk = fh.read(65536)
                if not chunk:
                    break
                hasher.update(chunk)
        hasher.update(b"\x00")
    return f"sha256:{hasher.hexdigest()}"


def _parse_mcp_section(raw_mcp: Any, perms: List[str], warnings: List[str]) -> Dict[str, Any]:
    if raw_mcp is None:
        return {"tools": []}
    if not isinstance(raw_mcp, dict):
        raise PluginError("manifest.mcp must be an object")
    raw_tools = raw_mcp.get("tools") or []
    if not isinstance(raw_tools, list):
        raise PluginError("manifest.mcp.tools must be an array")
    tools: List[Dict[str, Any]] = []
    seen_names: set[str] = set()
    for item in raw_tools[:32]:
        if not isinstance(item, dict):
            raise PluginError("Each manifest.mcp.tools entry must be an object")
        tname = str(item.get("name") or "").strip()
        if not MCP_TOOL_NAME_RE.fullmatch(tname):
            raise PluginError(f"Invalid MCP tool name: {tname!r}")
        if tname in seen_names:
            raise PluginError(f"Duplicate MCP tool name: {tname!r}")
        seen_names.add(tname)
        desc = str(item.get("description") or "").strip()[:300]
        schema = item.get("inputSchema")
        if schema is not None and not isinstance(schema, dict):
            raise PluginError(f"MCP tool '{tname}' inputSchema must be an object")
        tools.append({
            "name": tname,
            "description": desc or f"Plugin tool {tname}",
            "readOnly": bool(item.get("readOnly", True)),
            "inputSchema": schema if isinstance(schema, dict) else {"type": "object", "properties": {}},
        })
    if tools and "mcp:tools" not in perms:
        warnings.append("manifest.mcp.tools declared without 'mcp:tools' permission; tools will stay inactive")
    return {"tools": tools}


def _parse_backend_section(
    plugin_dir: Path,
    raw_backend: Any,
    perms: List[str],
) -> Dict[str, Any]:
    if not isinstance(raw_backend, dict):
        raise PluginError("Native plugin requires manifest.backend object")
    if "backend:process" not in perms:
        raise PluginError("Native plugin requires 'backend:process' permission")
    runner = str(raw_backend.get("runner") or "").strip().lower()
    if runner not in ALLOWED_BACKEND_RUNNERS:
        raise PluginError(f"Unsupported backend.runner: {runner!r} (allowed: {', '.join(sorted(ALLOWED_BACKEND_RUNNERS))})")
    raw_entry = str(raw_backend.get("entry") or "").strip()
    if not raw_entry:
        raise PluginError("manifest.backend.entry is required")
    allowed_exts = BACKEND_RUNNER_EXTENSIONS[runner]
    norm_entry, target_entry = _resolve_within_dir(plugin_dir, raw_entry, allowed_exts=allowed_exts)
    if not target_entry.is_file():
        raise PluginError(f"manifest.backend.entry file not found: {norm_entry}")
    if target_entry.name.lower() in DISALLOWED_RUNNER_BASENAMES:
        raise PluginPathError(f"Disallowed executable name: {target_entry.name}")
    raw_args = raw_backend.get("args") or []
    if not isinstance(raw_args, list) or len(raw_args) > 16:
        raise PluginError("manifest.backend.args must be an array of at most 16 strings")
    args: List[str] = []
    for arg in raw_args:
        if not isinstance(arg, str) or "\x00" in arg or "\n" in arg or "\r" in arg:
            raise PluginError("Invalid argument in manifest.backend.args")
        if len(arg) > 256:
            raise PluginError("Argument too long in manifest.backend.args")
        args.append(arg)
    transport = str(raw_backend.get("transport") or "stdio").strip().lower()
    if transport not in ALLOWED_BACKEND_TRANSPORTS:
        raise PluginError(f"Unsupported backend.transport: {transport!r}")
    if transport == "stdio" and "mcp:server" not in perms:
        raise PluginError("backend.transport='stdio' requires 'mcp:server' permission")
    timeout_raw = raw_backend.get("startupTimeoutSec", 10)
    try:
        startup_timeout = int(timeout_raw)
    except (TypeError, ValueError) as exc:
        raise PluginError("manifest.backend.startupTimeoutSec must be an integer") from exc
    startup_timeout = max(1, min(60, startup_timeout))

    preview_parts = [runner if runner != "executable" else norm_entry]
    if runner != "executable":
        preview_parts.append(norm_entry)
    preview_parts.extend(args)
    command_preview = " ".join(preview_parts)
    return {
        "runner": runner,
        "entry": norm_entry,
        "args": args,
        "transport": transport,
        "startupTimeoutSec": startup_timeout,
        "commandPreview": command_preview,
    }


def parse_manifest(plugin_dir: Path) -> Tuple[Dict[str, Any], List[str]]:
    """Read and strictly validate a plugin's manifest.json.

    Returns (manifest_dict, warnings_list). Raises PluginError on fatal validation error.
    """
    manifest_file = plugin_dir / "manifest.json"
    if _is_link(plugin_dir) or _is_link(manifest_file):
        raise PluginPathError("Linked plugin directories and manifests are not allowed")
    if not manifest_file.is_file():
        raise PluginError("manifest.json not found")
    try:
        raw = json.loads(manifest_file.read_text(encoding="utf-8"))
    except Exception as exc:
        raise PluginError(f"Invalid JSON in manifest.json: {exc}") from exc
    if not isinstance(raw, dict):
        raise PluginError("manifest.json root must be an object")

    missing = [k for k in ("id", "name", "version") if not str(raw.get(k) or "").strip()]
    if missing:
        raise PluginError(f"Missing required manifest fields: {', '.join(missing)}")

    pid = validate_plugin_id(raw.get("id"))
    warnings: List[str] = []
    if plugin_dir.name != pid:
        warnings.append(f"Directory name '{plugin_dir.name}' does not match manifest id '{pid}'")

    api_version = str(raw.get("apiVersion", "1.0.0"))
    if api_version not in {"1", "1.0", "1.0.0"}:
        raise PluginError(f"Unsupported API version: {api_version}")
    runtime = str(raw.get("runtime") or "sandbox").strip().lower()
    if runtime not in ALLOWED_RUNTIMES:
        raise PluginError(f"Unsupported runtime: {runtime!r} (allowed: sandbox, native)")
    raw_perms = raw.get("permissions") or []
    perms: List[str] = []
    if isinstance(raw_perms, list):
        for p in raw_perms:
            ps = str(p).strip()
            if not ps:
                continue
            if ps in ALLOWED_PERMISSIONS:
                if ps not in perms:
                    perms.append(ps)
            else:
                warnings.append(f"Unknown permission ignored: {ps}")
    else:
        warnings.append("manifest.permissions is not an array; ignored")

    if runtime == "sandbox":
        native_only_used = [p for p in perms if p in NATIVE_ONLY_PERMISSIONS]
        if native_only_used:
            raise PluginError(
                f"Permissions {', '.join(native_only_used)} require runtime='native'"
            )

    injects: Dict[str, str] = {}
    raw_injects = raw.get("injects")
    if raw_injects is not None:
        if not isinstance(raw_injects, dict):
            raise PluginError("manifest.injects must be an object")
        for key in ("renderer", "css"):
            val = raw_injects.get(key)
            if val:
                norm, target = _resolve_within_dir(plugin_dir, str(val))
                if not target.is_file():
                    raise PluginError(f"injects.{key} file not found: {norm}")
                expected_ext = ".js" if key == "renderer" else ".css"
                if target.suffix.lower() != expected_ext:
                    raise PluginPathError(f"injects.{key} must have extension {expected_ext}")
                injects[key] = norm

    icon_rel: Optional[str] = None
    raw_icon = raw.get("icon")
    if raw_icon:
        norm_icon, target_icon = _resolve_within_dir(plugin_dir, str(raw_icon))
        if target_icon.suffix.lower() not in {".png", ".jpg", ".jpeg", ".webp", ".svg"}:
            warnings.append(f"Unsupported icon extension ignored: {norm_icon}")
        elif not target_icon.is_file():
            warnings.append(f"Icon file not found: {norm_icon}")
        else:
            icon_rel = norm_icon

    mcp_meta = _parse_mcp_section(raw.get("mcp"), perms, warnings)
    backend_meta: Optional[Dict[str, Any]] = None
    if runtime == "native":
        backend_meta = _parse_backend_section(plugin_dir, raw.get("backend"), perms)
    elif raw.get("backend") is not None:
        raise PluginError("manifest.backend is only allowed when runtime='native'")

    raw_source_url = raw.get("homepage") or raw.get("repository") or raw.get("url")
    homepage, source_kind = _parse_source_url(raw_source_url, warnings)

    manifest = {
        "id": pid,
        "apiVersion": api_version,
        "runtime": runtime,
        "name": str(raw.get("name")).strip(),
        "version": str(raw.get("version")).strip(),
        "author": str(raw.get("author") or "").strip(),
        "homepage": homepage,
        "sourceKind": source_kind,
        "description": str(raw.get("description") or "").strip(),
        "minAppVersion": str(raw.get("minAppVersion") or "").strip(),
        "icon": icon_rel,
        "injects": injects,
        "permissions": perms,
        "mcp": mcp_meta,
        "backend": backend_meta,
    }
    return manifest, warnings


def _find_plugin_dir_by_id(plugins_dir: Path, plugin_id: str) -> Path:
    pid = validate_plugin_id(plugin_id)
    base = ensure_plugins_dir(plugins_dir)
    # Fast path: directory name matches plugin_id
    direct = (base / pid).resolve()
    try:
        direct.relative_to(base)
    except ValueError as exc:
        raise PluginPathError("Plugin directory escapes plugins root") from exc
    if direct.is_dir() and (direct / "manifest.json").is_file():
        return direct
    # Fallback: scan subdirectories for matching manifest id
    for entry in sorted(base.iterdir()):
        if not entry.is_dir() or entry.name.startswith("."):
            continue
        mf = entry / "manifest.json"
        if not mf.is_file():
            continue
        try:
            raw = json.loads(mf.read_text(encoding="utf-8"))
            if isinstance(raw, dict) and str(raw.get("id") or "").strip() == pid:
                return entry.resolve()
        except Exception:
            continue
    raise PluginNotFoundError(f"Plugin not found: {pid}")


def _evaluate_native_trust(
    manifest: Dict[str, Any],
    content_hash: str,
    state_entry: Dict[str, Any],
    *,
    allow_native_plugins: bool,
) -> Tuple[str, Dict[str, Any], bool]:
    """Evaluate trust status for a plugin.

    Returns (trust_status, trust_payload, tampered).
    """
    if manifest.get("runtime") != "native":
        return "sandbox", {"runtime": "sandbox", "approved": True}, False

    trust = dict(state_entry.get("trust") or {})
    approved = bool(trust.get("approved", False))
    approved_hash = str(trust.get("approvedHash") or "")
    approved_perms = list(trust.get("approvedPermissions") or [])
    approved_cmd = str(trust.get("approvedCommand") or "")
    current_cmd = str((manifest.get("backend") or {}).get("commandPreview") or "")
    current_perms = list(manifest.get("permissions") or [])

    if approved:
        matches = (
            approved_hash == content_hash
            and sorted(approved_perms) == sorted(current_perms)
            and approved_cmd == current_cmd
        )
        if not matches:
            return (
                "tampered",
                {
                    "runtime": "native",
                    "approved": False,
                    "previouslyApproved": True,
                    "approvedHash": approved_hash,
                    "currentHash": content_hash,
                    "approvedAt": trust.get("approvedAt"),
                },
                True,
            )
        status = "approved" if allow_native_plugins else "native_disabled"
        return (
            status,
            {
                "runtime": "native",
                "approved": True,
                "approvedHash": approved_hash,
                "approvedPermissions": approved_perms,
                "approvedCommand": approved_cmd,
                "approvedAt": trust.get("approvedAt"),
            },
            False,
        )

    status = "unapproved" if allow_native_plugins else "native_disabled"
    return (
        status,
        {
            "runtime": "native",
            "approved": False,
            "currentHash": content_hash,
        },
        False,
    )


def list_plugins(
    plugins_dir: Path,
    *,
    allow_native_plugins: bool = False,
    runtime_status_map: Optional[Dict[str, Dict[str, Any]]] = None,
    bundled_dir: Optional[Path] = None,
) -> Dict[str, Any]:
    """Scan plugins_dir and return validated plugin entries plus isolated errors."""
    base = ensure_plugins_dir(plugins_dir)
    state = load_plugins_state(base)
    state_dirty = False
    plugins: List[Dict[str, Any]] = []
    seen_ids: set[str] = set()
    rt_map = runtime_status_map or {}
    official_hashes = _collect_bundled_official_hashes(bundled_dir)

    for entry in sorted(base.iterdir()):
        if not entry.is_dir() or entry.name.startswith(".") or entry.name == "__pycache__":
            continue
        try:
            manifest, warnings = parse_manifest(entry)
            pid = manifest["id"]
            if pid in seen_ids:
                raise PluginError(f"Duplicate plugin id: {pid}")
            seen_ids.add(pid)
            content_hash = compute_plugin_hash(entry)
            st = state.get(pid) or {}
            enabled = bool(st.get("enabled", False))
            trust_status, trust_payload, tampered = _evaluate_native_trust(
                manifest,
                content_hash,
                st,
                allow_native_plugins=allow_native_plugins,
            )
            if manifest["runtime"] == "native" and tampered and (enabled or (st.get("trust") or {}).get("approved")):
                # Auto-disable and revoke approval when files/permissions/command changed
                updated = dict(st)
                updated["enabled"] = False
                t_copy = dict(updated.get("trust") or {})
                t_copy["approved"] = False
                t_copy["tamperedAt"] = datetime.now(timezone.utc).isoformat()
                updated["trust"] = t_copy
                state[pid] = updated
                state_dirty = True
                enabled = False
                warnings = [*warnings, "Plugin files changed since approval; auto-disabled until re-approved"]
            elif manifest["runtime"] == "native" and not allow_native_plugins and enabled:
                # Policy switched OFF -> treat as disabled until policy re-enabled
                enabled = False

            storage_info = _summarize_storage(st.get("storage"))
            is_official = bool(pid in official_hashes and official_hashes[pid] == content_hash)
            provenance = _evaluate_provenance(manifest, is_official=is_official)

            plugins.append(
                {
                    **manifest,
                    "permissionDetails": [
                        dict(PERMISSION_META[perm])
                        for perm in manifest["permissions"]
                        if perm in PERMISSION_META
                    ],
                    "contentHash": content_hash,
                    "trustStatus": trust_status,
                    "trust": trust_payload,
                    "provenance": provenance,
                    "process": rt_map.get(pid),
                    "storageInfo": storage_info,
                    "dirName": entry.name,
                    "enabled": enabled,
                    "error": None,
                    "warnings": warnings,
                }
            )
        except Exception as exc:
            plugins.append(
                {
                    "id": entry.name,
                    "runtime": "sandbox",
                    "name": entry.name,
                    "version": "",
                    "author": "",
                    "homepage": "",
                    "sourceKind": "",
                    "description": "",
                    "minAppVersion": "",
                    "icon": None,
                    "injects": {},
                    "permissions": [],
                    "permissionDetails": [],
                    "mcp": {"tools": []},
                    "backend": None,
                    "contentHash": "",
                    "trustStatus": "error",
                    "trust": {"runtime": "sandbox", "approved": False},
                    "provenance": {
                        "level": "low_trust",
                        "official": False,
                        "hasAuthor": False,
                        "hasHomepage": False,
                        "sourceKind": "",
                        "isPreferredSource": False,
                        "missing": ["author", "homepage"],
                    },
                    "process": None,
                    "dirName": entry.name,
                    "enabled": False,
                    "error": str(exc),
                    "warnings": [],
                }
            )

    if state_dirty:
        save_plugins_state(base, state)

    orphaned = _collect_orphaned_storage(state, seen_ids)

    return {
        "pluginsDir": str(base),
        "allowNativePlugins": bool(allow_native_plugins),
        "plugins": plugins,
        "enabledCount": sum(1 for p in plugins if p["enabled"] and not p["error"]),
        "errorCount": sum(1 for p in plugins if p["error"]),
        "orphanedStorage": orphaned,
    }


def approve_native_plugin(
    plugins_dir: Path,
    plugin_id: str,
    *,
    expected_hash: str,
    expected_permissions: Optional[List[str]] = None,
    allow_native_plugins: bool = False,
) -> Dict[str, Any]:
    """Record explicit user approval for a native plugin bound to its exact SHA-256 hash."""
    if not allow_native_plugins:
        raise PluginError("Native plugins are disabled by policy. Enable the master switch first.")
    base = ensure_plugins_dir(plugins_dir)
    pid = validate_plugin_id(plugin_id)
    pdir = _find_plugin_dir_by_id(base, pid)
    manifest, warnings = parse_manifest(pdir)
    if manifest["runtime"] != "native":
        raise PluginError(f"Plugin '{pid}' is not a native plugin")
    current_hash = compute_plugin_hash(pdir)
    if str(expected_hash or "").strip() != current_hash:
        raise PluginError("Plugin files changed during approval (hash mismatch); please review again")
    if expected_permissions is not None:
        if sorted(str(p) for p in expected_permissions) != sorted(manifest["permissions"]):
            raise PluginError("Plugin permissions changed during approval; please review again")

    state = load_plugins_state(base)
    entry = state.get(pid) or {"enabled": False, "storage": {}}
    trust_record = {
        "runtime": "native",
        "approved": True,
        "approvedHash": current_hash,
        "approvedPermissions": list(manifest["permissions"]),
        "approvedCommand": str((manifest.get("backend") or {}).get("commandPreview") or ""),
        "approvedAt": datetime.now(timezone.utc).isoformat(),
    }
    entry["trust"] = trust_record
    state[pid] = entry
    save_plugins_state(base, state)
    return {
        "ok": True,
        "id": pid,
        "trustStatus": "approved",
        "trust": trust_record,
        "warnings": warnings,
    }


def revoke_native_approval(plugins_dir: Path, plugin_id: str) -> Dict[str, Any]:
    base = ensure_plugins_dir(plugins_dir)
    pid = validate_plugin_id(plugin_id)
    state = load_plugins_state(base)
    entry = state.get(pid) or {"enabled": False, "storage": {}}
    entry["enabled"] = False
    trust = dict(entry.get("trust") or {})
    trust["approved"] = False
    entry["trust"] = trust
    state[pid] = entry
    save_plugins_state(base, state)
    return {"ok": True, "id": pid, "enabled": False, "approved": False}


def get_verified_native_launch_spec(
    plugins_dir: Path,
    plugin_id: str,
    *,
    allow_native_plugins: bool = False,
) -> Dict[str, Any]:
    """Verify policy, approval, and SHA-256 hash before launching a native plugin process."""
    if not allow_native_plugins:
        raise PluginError("Native plugins are disabled by policy")
    base = ensure_plugins_dir(plugins_dir)
    pid = validate_plugin_id(plugin_id)
    pdir = _find_plugin_dir_by_id(base, pid)
    manifest, _ = parse_manifest(pdir)
    if manifest["runtime"] != "native":
        raise PluginError(f"Plugin '{pid}' is not a native plugin")
    content_hash = compute_plugin_hash(pdir)
    state = load_plugins_state(base)
    st = state.get(pid) or {}
    trust_status, _trust_payload, tampered = _evaluate_native_trust(
        manifest,
        content_hash,
        st,
        allow_native_plugins=allow_native_plugins,
    )
    if tampered:
        st = dict(st)
        st["enabled"] = False
        t_copy = dict(st.get("trust") or {})
        t_copy["approved"] = False
        st["trust"] = t_copy
        state[pid] = st
        save_plugins_state(base, state)
        raise PluginError("Native plugin files changed since approval; re-approval required")
    if trust_status != "approved":
        raise PluginError("Native plugin requires explicit user approval before enabling")
    backend = manifest["backend"]
    _norm, entry_path = _resolve_within_dir(
        pdir,
        backend["entry"],
        allowed_exts=BACKEND_RUNNER_EXTENSIONS[backend["runner"]],
    )
    return {
        "id": pid,
        "pluginDir": pdir,
        "manifest": manifest,
        "backend": backend,
        "entryPath": entry_path,
        "contentHash": content_hash,
    }


def set_plugin_enabled(
    plugins_dir: Path,
    plugin_id: str,
    enabled: bool,
    *,
    allow_native_plugins: bool = False,
) -> Dict[str, Any]:
    base = ensure_plugins_dir(plugins_dir)
    pid = validate_plugin_id(plugin_id)
    pdir = _find_plugin_dir_by_id(base, pid)
    manifest, warnings = parse_manifest(pdir)
    if bool(enabled) and manifest["runtime"] == "native":
        get_verified_native_launch_spec(
            base,
            pid,
            allow_native_plugins=allow_native_plugins,
        )
    state = load_plugins_state(base)
    entry = state.get(pid) or {"enabled": False, "storage": {}}
    entry["enabled"] = bool(enabled)
    state[pid] = entry
    save_plugins_state(base, state)
    return {
        "ok": True,
        "id": manifest["id"],
        "runtime": manifest["runtime"],
        "enabled": entry["enabled"],
        "warnings": warnings,
    }


def require_permission(plugins_dir: Path, plugin_id: str, permission: str) -> None:
    directory = _find_plugin_dir_by_id(plugins_dir, plugin_id)
    manifest, _ = parse_manifest(directory)
    if permission not in manifest["permissions"]:
        raise PluginError(f"Permission required: {permission}")


def get_plugin_storage(plugins_dir: Path, plugin_id: str) -> Dict[str, Any]:
    base = ensure_plugins_dir(plugins_dir)
    pid = validate_plugin_id(plugin_id)
    state = load_plugins_state(base)
    entry = state.get(pid) or {}
    storage = entry.get("storage")
    return dict(storage) if isinstance(storage, dict) else {}


def set_plugin_storage(plugins_dir: Path, plugin_id: str, key: str, value: Any) -> Dict[str, Any]:
    base = ensure_plugins_dir(plugins_dir)
    pid = validate_plugin_id(plugin_id)
    _find_plugin_dir_by_id(base, pid)

    k = str(key or "").strip()
    if not k or len(k) > MAX_PLUGIN_STORAGE_KEY_LEN:
        raise PluginError(f"Invalid storage key (1..{MAX_PLUGIN_STORAGE_KEY_LEN} chars)")

    state = load_plugins_state(base)
    entry = state.get(pid) or {"enabled": False, "storage": {}}
    storage = dict(entry.get("storage") or {})
    if value is None:
        storage.pop(k, None)
    else:
        storage[k] = value

    encoded = json.dumps(storage, ensure_ascii=False).encode("utf-8")
    if len(encoded) > MAX_PLUGIN_STORAGE_BYTES:
        raise PluginError(f"Plugin storage exceeds limit ({MAX_PLUGIN_STORAGE_BYTES} bytes)")

    entry["storage"] = storage
    state[pid] = entry
    save_plugins_state(base, state)
    return {"ok": True, "id": pid, "key": k, "sizeBytes": len(encoded)}


def resolve_plugin_asset(plugins_dir: Path, plugin_id: str, rel_path: str) -> Tuple[Path, str]:
    """Validate and resolve a plugin asset path.

    Returns (resolved_path, content_type).
    """
    base = ensure_plugins_dir(plugins_dir)
    pdir = _find_plugin_dir_by_id(base, plugin_id)
    _norm, target = _resolve_within_dir(pdir, rel_path)
    if not target.is_file():
        raise PluginNotFoundError(f"Plugin asset not found: {rel_path}")
    if target.stat().st_size > MAX_PLUGIN_ASSET_BYTES:
        raise PluginError("Plugin asset exceeds maximum allowed size")
    ext = target.suffix.lower()
    ctype = CONTENT_TYPES.get(ext, "application/octet-stream")
    return target, ctype


def _validate_media_slot(slot: str) -> str:
    clean = str(slot or "").strip().lower()
    if not PLUGIN_MEDIA_SLOT_RE.match(clean):
        raise PluginError(f"Invalid media slot name: {slot!r}")
    return clean


def _plugin_media_dir(plugins_dir: Path, plugin_id: str, *, create: bool = False) -> Path:
    base = ensure_plugins_dir(plugins_dir)
    pid = validate_plugin_id(plugin_id)
    media_root = (base / PLUGIN_MEDIA_DIRNAME).resolve()
    if media_root.parent != base:
        raise PluginPathError("Media directory escapes plugins root")
    pdir = (media_root / pid).resolve()
    if pdir.parent != media_root:
        raise PluginPathError("Plugin media directory escapes media root")
    if create:
        pdir.mkdir(parents=True, exist_ok=True)
    return pdir


def _validate_media_magic(ext: str, data: bytes) -> None:
    if len(data) < 4:
        raise PluginError("Media file is empty or truncated")
    if ext == ".png":
        if not data.startswith(b"\x89PNG\r\n\x1a\n"):
            raise PluginError("Invalid PNG file header")
    elif ext in (".jpg", ".jpeg"):
        if not data.startswith(b"\xff\xd8\xff"):
            raise PluginError("Invalid JPEG file header")
    elif ext == ".gif":
        if not (data.startswith(b"GIF87a") or data.startswith(b"GIF89a")):
            raise PluginError("Invalid GIF file header")
    elif ext == ".webp":
        if len(data) < 12 or data[:4] != b"RIFF" or data[8:12] != b"WEBP":
            raise PluginError("Invalid WebP file header")
    elif ext == ".mp4":
        if len(data) < 12 or data[4:8] != b"ftyp":
            raise PluginError("Invalid MP4 file header")
    elif ext == ".webm":
        if not data.startswith(b"\x1a\x45\xdf\xa3"):
            raise PluginError("Invalid WebM file header")
    elif ext == ".woff2":
        if not data.startswith(b"wOF2"):
            raise PluginError("Invalid WOFF2 font header")
    elif ext == ".woff":
        if not data.startswith(b"wOFF"):
            raise PluginError("Invalid WOFF font header")
    elif ext == ".ttf":
        if not (data.startswith(b"\x00\x01\x00\x00") or data.startswith(b"true") or data.startswith(b"typ1")):
            raise PluginError("Invalid TTF font header")
    elif ext == ".otf":
        if not (data.startswith(b"OTTO") or data.startswith(b"\x00\x01\x00\x00")):
            raise PluginError("Invalid OTF font header")


def _clean_media_filename(raw_name: str, fallback_ext: str) -> str:
    leaf = Path(str(raw_name or "").replace("\\", "/")).name.strip()
    leaf = re.sub(r"[\x00-\x1f<>:\"/\\|?*]+", "_", leaf)
    if not leaf:
        leaf = f"media{fallback_ext}"
    if len(leaf) > 120:
        stem = Path(leaf).stem[:96]
        leaf = f"{stem}{fallback_ext}"
    return leaf


def _remove_slot_files(pdir: Path, slot: str) -> None:
    if not pdir.is_dir():
        return
    prefix = f"{slot}."
    for item in pdir.iterdir():
        if item.is_file() and item.name.startswith(prefix):
            try:
                item.unlink()
            except OSError:
                pass


def save_plugin_media(
    plugins_dir: Path,
    plugin_id: str,
    slot: str,
    filename: str,
    raw_bytes: bytes,
) -> Dict[str, Any]:
    """Save a user-supplied theme media/font file in an isolated per-plugin folder."""
    base = ensure_plugins_dir(plugins_dir)
    pid = validate_plugin_id(plugin_id)
    _find_plugin_dir_by_id(base, pid)
    clean_slot = _validate_media_slot(slot)

    ext = Path(str(filename or "").replace("\\", "/")).suffix.lower()
    if ext not in PLUGIN_MEDIA_KINDS:
        allowed = ", ".join(sorted(PLUGIN_MEDIA_KINDS))
        raise PluginError(f"Unsupported media file type: {ext or '(none)'} (allowed: {allowed})")

    kind, max_bytes = PLUGIN_MEDIA_KINDS[ext]
    if not isinstance(raw_bytes, (bytes, bytearray)) or len(raw_bytes) == 0:
        raise PluginError("Empty media upload")
    data = bytes(raw_bytes)
    if len(data) > max_bytes:
        raise PluginError(f"Media file exceeds size limit ({max_bytes // (1024 * 1024)} MB)")
    _validate_media_magic(ext, data)

    pdir = _plugin_media_dir(base, pid, create=True)
    existing_slots = {
        p.name.split(".", 1)[0]
        for p in pdir.iterdir()
        if p.is_file() and p.name.endswith(".meta.json")
    }
    if clean_slot not in existing_slots and len(existing_slots) >= MAX_PLUGIN_MEDIA_SLOTS:
        raise PluginError(f"Too many media slots for plugin (max {MAX_PLUGIN_MEDIA_SLOTS})")

    _remove_slot_files(pdir, clean_slot)
    data_path = (pdir / f"{clean_slot}{ext}").resolve()
    meta_path = (pdir / f"{clean_slot}.meta.json").resolve()
    if data_path.parent != pdir or meta_path.parent != pdir:
        raise PluginPathError("Media file escapes plugin media directory")

    tmp_data = pdir / f".{clean_slot}{ext}.tmp"
    tmp_data.write_bytes(data)
    os.replace(tmp_data, data_path)

    clean_name = _clean_media_filename(filename, ext)
    ts = int(time.time() * 1000)
    mime = CONTENT_TYPES.get(ext, "application/octet-stream")
    meta = {
        "slot": clean_slot,
        "filename": clean_name,
        "ext": ext,
        "kind": kind,
        "mime": mime,
        "size": len(data),
        "updatedAt": ts,
    }
    tmp_meta = pdir / f".{clean_slot}.meta.json.tmp"
    tmp_meta.write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp_meta, meta_path)
    return {"ok": True, "id": pid, **meta}


def list_plugin_media(plugins_dir: Path, plugin_id: str) -> Dict[str, Dict[str, Any]]:
    """Return metadata for all saved media slots belonging to plugin_id."""
    base = ensure_plugins_dir(plugins_dir)
    pid = validate_plugin_id(plugin_id)
    _find_plugin_dir_by_id(base, pid)
    pdir = _plugin_media_dir(base, pid, create=False)
    if not pdir.is_dir():
        return {}
    result: Dict[str, Dict[str, Any]] = {}
    for meta_path in sorted(pdir.glob("*.meta.json")):
        try:
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
            if not isinstance(meta, dict):
                continue
            slot = str(meta.get("slot") or "")
            ext = str(meta.get("ext") or "").lower()
            if not PLUGIN_MEDIA_SLOT_RE.match(slot) or ext not in PLUGIN_MEDIA_KINDS:
                continue
            data_path = pdir / f"{slot}{ext}"
            if not data_path.is_file():
                continue
            result[slot] = {
                "slot": slot,
                "filename": str(meta.get("filename") or f"{slot}{ext}"),
                "ext": ext,
                "kind": str(meta.get("kind") or PLUGIN_MEDIA_KINDS[ext][0]),
                "mime": str(meta.get("mime") or CONTENT_TYPES.get(ext, "application/octet-stream")),
                "size": int(data_path.stat().st_size),
                "updatedAt": int(meta.get("updatedAt") or 0),
            }
        except Exception:
            continue
    return result


def resolve_plugin_media(plugins_dir: Path, plugin_id: str, slot: str) -> Tuple[Path, str, str]:
    """Resolve a saved plugin media file. Returns (path, mime, kind)."""
    base = ensure_plugins_dir(plugins_dir)
    pid = validate_plugin_id(plugin_id)
    _find_plugin_dir_by_id(base, pid)
    clean_slot = _validate_media_slot(slot)
    pdir = _plugin_media_dir(base, pid, create=False)
    meta_path = (pdir / f"{clean_slot}.meta.json").resolve()
    if meta_path.parent != pdir or not meta_path.is_file():
        raise PluginNotFoundError(f"Plugin media not found: {clean_slot}")
    try:
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
    except Exception as exc:
        raise PluginError(f"Corrupted media metadata: {exc}") from exc
    ext = str((meta or {}).get("ext") or "").lower()
    if ext not in PLUGIN_MEDIA_KINDS:
        raise PluginError(f"Unsupported media extension: {ext}")
    data_path = (pdir / f"{clean_slot}{ext}").resolve()
    if data_path.parent != pdir or not data_path.is_file():
        raise PluginNotFoundError(f"Plugin media binary not found: {clean_slot}")
    kind, max_bytes = PLUGIN_MEDIA_KINDS[ext]
    if data_path.stat().st_size > max_bytes:
        raise PluginError("Plugin media exceeds maximum allowed size")
    mime = CONTENT_TYPES.get(ext, "application/octet-stream")
    return data_path, mime, kind


def delete_plugin_media(plugins_dir: Path, plugin_id: str, slot: Optional[str] = None) -> Dict[str, Any]:
    """Delete one saved media slot or all saved media for a plugin."""
    base = ensure_plugins_dir(plugins_dir)
    pid = validate_plugin_id(plugin_id)
    pdir = _plugin_media_dir(base, pid, create=False)
    if slot is None:
        if pdir.is_dir():
            shutil.rmtree(pdir, ignore_errors=True)
        return {"ok": True, "id": pid, "deletedAll": True}
    clean_slot = _validate_media_slot(slot)
    _remove_slot_files(pdir, clean_slot)
    return {"ok": True, "id": pid, "slot": clean_slot, "deleted": True}


def _is_wsl() -> bool:
    if sys.platform != "linux":
        return False
    try:
        return "microsoft" in Path("/proc/version").read_text(encoding="utf-8", errors="ignore").lower()
    except OSError:
        return False


def open_plugins_folder(plugins_dir: Path) -> Dict[str, Any]:
    """Safely open the plugins folder in the OS file manager without shell interpolation."""
    base = ensure_plugins_dir(plugins_dir)
    folder_str = str(base)
    if any(ch in folder_str for ch in ("\x00", "\n", "\r")):
        raise PluginError("Unsafe characters in plugins folder path")

    try:
        if sys.platform == "win32":
            os.startfile(folder_str)  # type: ignore[attr-defined]
            return {"ok": True, "pluginsDir": folder_str, "method": "startfile"}
        if _is_wsl() and shutil.which("explorer.exe") and shutil.which("wslpath"):
            win_path = subprocess.check_output(["wslpath", "-w", folder_str], text=True).strip()
            subprocess.Popen(["explorer.exe", win_path])
            return {"ok": True, "pluginsDir": folder_str, "method": "explorer.exe"}
        if sys.platform == "darwin" and shutil.which("open"):
            subprocess.Popen(["open", folder_str])
            return {"ok": True, "pluginsDir": folder_str, "method": "open"}
        if shutil.which("xdg-open"):
            subprocess.Popen(["xdg-open", folder_str])
            return {"ok": True, "pluginsDir": folder_str, "method": "xdg-open"}
        return {"ok": False, "pluginsDir": folder_str, "error": "No file manager command available"}
    except Exception as exc:
        return {"ok": False, "pluginsDir": folder_str, "error": str(exc)}


class PluginConflictError(PluginError):
    """Raised when installing a plugin whose id already exists and overwrite=False."""


def _validate_install_relpath(raw_name: str) -> str:
    norm = str(raw_name or "").replace("\\", "/").strip()
    if not norm or "\x00" in norm:
        raise PluginPathError(f"Invalid path in plugin package: {raw_name!r}")
    if norm.startswith("/") or re.match(r"^[A-Za-z]:", norm):
        raise PluginPathError(f"Absolute path not allowed in plugin package: {raw_name!r}")
    parts = [p for p in norm.split("/") if p]
    if not parts or any(p in (".", "..") for p in parts):
        raise PluginPathError(f"Path traversal not allowed in plugin package: {raw_name!r}")
    return "/".join(parts)


def _locate_manifest_root(stage_dir: Path) -> Path:
    """Support manifest.json either at root or inside a single top-level directory."""
    if (stage_dir / "manifest.json").is_file():
        return stage_dir
    entries = [e for e in stage_dir.iterdir() if e.name != "__MACOSX" and not e.name.startswith(".")]
    dirs = [e for e in entries if e.is_dir()]
    files = [e for e in entries if e.is_file()]
    if len(dirs) == 1 and not files and (dirs[0] / "manifest.json").is_file():
        return dirs[0]
    raise PluginError("manifest.json not found at root or single top-level folder")


def _commit_staged_plugin(
    plugins_dir: Path,
    plugin_root: Path,
    *,
    overwrite: bool = False,
    allow_native: bool = False,
) -> Dict[str, Any]:
    """Validate staged plugin files and atomically move into <plugins_dir>/<plugin_id>/."""
    base = ensure_plugins_dir(plugins_dir)
    manifest, warnings = parse_manifest(plugin_root)
    is_native = manifest.get("runtime") == "native"
    if is_native and not allow_native:
        raise PluginPathError(
            "Native plugins require enabling 'Allow native plugins' in settings before installation"
        )

    disallowed = ALWAYS_DISALLOWED_EXTENSIONS if is_native else DISALLOWED_EXEC_EXTENSIONS
    allowed_copy_exts = (
        ALLOWED_EXTENSIONS | ALLOWED_INSTALL_TEXT_EXTS | ALLOWED_NATIVE_CODE_EXTS
        if is_native
        else ALLOWED_EXTENSIONS | ALLOWED_INSTALL_TEXT_EXTS
    )

    for p in plugin_root.rglob("*"):
        if _is_link(p):
            raise PluginPathError(f"Symlink not allowed in plugin: {p.name}")
        if p.is_file():
            ext = p.suffix.lower()
            if ext in disallowed:
                raise PluginPathError(f"Executable file not allowed in plugin: {p.name}")
            if is_native and p.name.lower() in DISALLOWED_RUNNER_BASENAMES:
                raise PluginPathError(f"Disallowed executable name: {p.name}")

    pid = manifest["id"]
    dest = (base / pid).resolve()
    if dest.parent != base:
        raise PluginPathError("Destination path escapes plugins directory")

    existed = dest.exists()
    if existed and not overwrite:
        raise PluginConflictError(f"Plugin '{pid}' is already installed")

    # Copy only allowed files into a sibling temp directory, then swap atomically
    tmp_dir = Path(tempfile.mkdtemp(prefix=f".install_{pid}_", dir=str(base)))
    backup_dir: Optional[Path] = None
    try:
        copied = 0
        total_bytes = 0
        for src in plugin_root.rglob("*"):
            if src.is_dir():
                continue
            rel = src.relative_to(plugin_root)
            if any(part.startswith(".") or part in ("__MACOSX", "__pycache__") for part in rel.parts):
                continue
            ext = src.suffix.lower()
            if ext not in allowed_copy_exts:
                continue
            copied += 1
            if copied > MAX_PLUGIN_FILES:
                raise PluginError(f"Plugin exceeds max file count ({MAX_PLUGIN_FILES})")
            sz = src.stat().st_size
            total_bytes += sz
            if total_bytes > MAX_UNPACKED_BYTES:
                raise PluginError(f"Plugin exceeds max unpacked size ({MAX_UNPACKED_BYTES} bytes)")
            target = (tmp_dir / rel).resolve()
            try:
                target.relative_to(tmp_dir.resolve())
            except ValueError as exc:
                raise PluginPathError(f"Path escapes staging directory: {rel}") from exc
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, target)

        if existed:
            backup_dir = base / f".backup_{pid}_{os.getpid()}"
            if backup_dir.exists():
                shutil.rmtree(backup_dir)
            os.replace(dest, backup_dir)
        os.replace(tmp_dir, dest)
        if backup_dir and backup_dir.exists():
            shutil.rmtree(backup_dir, ignore_errors=True)
    except Exception:
        if backup_dir and backup_dir.exists() and not dest.exists():
            os.replace(backup_dir, dest)
        shutil.rmtree(tmp_dir, ignore_errors=True)
        raise

    state = load_plugins_state(base)
    existing_entry = state.get(pid) if isinstance(state.get(pid), dict) else None
    preserved_storage = (
        dict(existing_entry.get("storage"))
        if existing_entry and isinstance(existing_entry.get("storage"), dict)
        else {}
    )
    if not existed or existing_entry is None:
        state[pid] = {"enabled": False, "storage": preserved_storage}
    elif is_native:
        # Overwriting a native plugin always resets enabled & approval until re-approved
        state[pid]["enabled"] = False
        state[pid]["trust"] = {"runtime": "native", "approved": False}
    save_plugins_state(base, state)

    return {
        "ok": True,
        "id": pid,
        "runtime": manifest["runtime"],
        "name": manifest["name"],
        "version": manifest["version"],
        "author": manifest["author"],
        "homepage": manifest["homepage"],
        "sourceKind": manifest["sourceKind"],
        "provenance": _evaluate_provenance(manifest, is_official=False),
        "permissions": manifest["permissions"],
        "enabled": bool(state[pid]["enabled"]),
        "overwritten": existed,
        "contentHash": compute_plugin_hash(dest),
        "warnings": warnings,
    }


def install_plugin_from_zip(
    plugins_dir: Path,
    zip_bytes: bytes,
    *,
    overwrite: bool = False,
    allow_native: bool = False,
) -> Dict[str, Any]:
    """Safely validate and install a plugin from ZIP bytes (Zip Slip / Zip Bomb protected)."""
    if not zip_bytes:
        raise PluginError("ZIP payload is empty")
    if len(zip_bytes) > MAX_ZIP_BYTES:
        raise PluginError(f"ZIP exceeds maximum allowed size ({MAX_ZIP_BYTES} bytes)")

    stage_disallowed = ALWAYS_DISALLOWED_EXTENSIONS if allow_native else DISALLOWED_EXEC_EXTENSIONS
    with tempfile.TemporaryDirectory(prefix="kap_zip_stage_") as td:
        stage_dir = Path(td).resolve()
        try:
            zf = zipfile.ZipFile(io.BytesIO(zip_bytes))
        except zipfile.BadZipFile as exc:
            raise PluginError(f"Invalid ZIP archive: {exc}") from exc

        with zf:
            infos = zf.infolist()
            if len(infos) > MAX_PLUGIN_FILES:
                raise PluginError(f"ZIP exceeds max file count ({MAX_PLUGIN_FILES})")
            total_unpacked = 0
            actual_total_written = 0
            for info in infos:
                # Reject Unix symlinks stored inside ZIP
                unix_mode = info.external_attr >> 16
                if stat.S_ISLNK(unix_mode):
                    raise PluginPathError(f"Symlink entry not allowed in ZIP: {info.filename}")
                if info.is_dir():
                    continue
                rel = _validate_install_relpath(info.filename)
                if any(part in ("__MACOSX", "__pycache__") for part in rel.split("/")):
                    continue
                ext = Path(rel).suffix.lower()
                if ext in stage_disallowed:
                    raise PluginPathError(f"Executable file not allowed in ZIP: {rel}")

                total_unpacked += info.file_size
                if total_unpacked > MAX_UNPACKED_BYTES:
                    raise PluginError(f"ZIP exceeds max unpacked size ({MAX_UNPACKED_BYTES} bytes)")

                target = (stage_dir / rel).resolve()
                try:
                    target.relative_to(stage_dir)
                except ValueError as exc:
                    raise PluginPathError(f"Zip Slip attempt detected: {info.filename}") from exc
                target.parent.mkdir(parents=True, exist_ok=True)
                with zf.open(info, "r") as src_f, open(target, "wb") as dst_f:
                    while True:
                        chunk = src_f.read(65536)
                        if not chunk:
                            break
                        actual_total_written += len(chunk)
                        if actual_total_written > MAX_UNPACKED_BYTES:
                            raise PluginError("ZIP stream exceeded max unpacked size")
                        dst_f.write(chunk)

        plugin_root = _locate_manifest_root(stage_dir)
        return _commit_staged_plugin(plugins_dir, plugin_root, overwrite=overwrite, allow_native=allow_native)


def install_plugin_from_folder(
    plugins_dir: Path,
    src_folder_path: str | Path,
    *,
    overwrite: bool = False,
    allow_native: bool = False,
) -> Dict[str, Any]:
    """Validate and copy a plugin from a local directory without linking to the source."""
    src_dir = Path(src_folder_path).resolve()
    if not src_dir.is_dir():
        raise PluginNotFoundError(f"Source folder not found: {src_folder_path}")

    stage_disallowed = ALWAYS_DISALLOWED_EXTENSIONS if allow_native else DISALLOWED_EXEC_EXTENSIONS
    with tempfile.TemporaryDirectory(prefix="kap_dir_stage_") as td:
        stage_dir = Path(td).resolve()
        count = 0
        total_bytes = 0
        for item in src_dir.rglob("*"):
            if _is_link(item):
                raise PluginPathError(f"Symlink not allowed in source folder: {item.name}")
            if item.is_dir():
                continue
            rel = item.relative_to(src_dir)
            if any(part.startswith(".") or part in ("__MACOSX", "__pycache__") for part in rel.parts):
                continue
            ext = item.suffix.lower()
            if ext in stage_disallowed:
                raise PluginPathError(f"Executable file not allowed in plugin folder: {item.name}")
            count += 1
            if count > MAX_PLUGIN_FILES:
                raise PluginError(f"Source folder exceeds max file count ({MAX_PLUGIN_FILES})")
            total_bytes += item.stat().st_size
            if total_bytes > MAX_UNPACKED_BYTES:
                raise PluginError(f"Source folder exceeds max size ({MAX_UNPACKED_BYTES} bytes)")
            target = (stage_dir / rel).resolve()
            try:
                target.relative_to(stage_dir)
            except ValueError as exc:
                raise PluginPathError(f"Path escapes staging directory: {rel}") from exc
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(item, target)

        plugin_root = _locate_manifest_root(stage_dir)
        return _commit_staged_plugin(plugins_dir, plugin_root, overwrite=overwrite, allow_native=allow_native)


def install_plugin_from_files(
    plugins_dir: Path,
    files: List[Dict[str, Any]],
    *,
    overwrite: bool = False,
    allow_native: bool = False,
) -> Dict[str, Any]:
    """Install a plugin from browser webkitdirectory uploaded file entries."""
    if not isinstance(files, list) or not files:
        raise PluginError("No files provided")
    if len(files) > MAX_PLUGIN_FILES:
        raise PluginError(f"Too many files (max {MAX_PLUGIN_FILES})")

    stage_disallowed = ALWAYS_DISALLOWED_EXTENSIONS if allow_native else DISALLOWED_EXEC_EXTENSIONS
    with tempfile.TemporaryDirectory(prefix="kap_files_stage_") as td:
        stage_dir = Path(td).resolve()
        total_bytes = 0
        for entry in files:
            if not isinstance(entry, dict):
                raise PluginError("Invalid file entry")
            rel = _validate_install_relpath(str(entry.get("path") or ""))
            if any(part == "__MACOSX" for part in rel.split("/")):
                continue
            ext = Path(rel).suffix.lower()
            if ext in stage_disallowed:
                raise PluginPathError(f"Executable file not allowed: {rel}")

            b64 = entry.get("contentBase64")
            if isinstance(b64, str):
                try:
                    raw = base64.b64decode(b64, validate=True)
                except Exception as exc:
                    raise PluginError(f"Invalid base64 for {rel}: {exc}") from exc
            elif isinstance(entry.get("text"), str):
                raw = entry["text"].encode("utf-8")
            else:
                raise PluginError(f"Missing content for {rel}")

            total_bytes += len(raw)
            if total_bytes > MAX_UNPACKED_BYTES:
                raise PluginError(f"Uploaded files exceed max size ({MAX_UNPACKED_BYTES} bytes)")

            target = (stage_dir / rel).resolve()
            try:
                target.relative_to(stage_dir)
            except ValueError as exc:
                raise PluginPathError(f"Path traversal detected: {rel}") from exc
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(raw)

        plugin_root = _locate_manifest_root(stage_dir)
        return _commit_staged_plugin(plugins_dir, plugin_root, overwrite=overwrite, allow_native=allow_native)


def _summarize_storage(raw_storage: Any) -> Dict[str, Any]:
    if not isinstance(raw_storage, dict) or not raw_storage:
        return {"hasData": False, "keyCount": 0, "sizeBytes": 0, "keysPreview": []}
    encoded = json.dumps(raw_storage, ensure_ascii=False).encode("utf-8")
    keys = [str(k) for k in raw_storage.keys()]
    return {
        "hasData": True,
        "keyCount": len(keys),
        "sizeBytes": len(encoded),
        "keysPreview": keys[:6],
    }


def _collect_orphaned_storage(state: Dict[str, Any], installed_ids: set[str]) -> List[Dict[str, Any]]:
    orphaned: List[Dict[str, Any]] = []
    for pid, entry in sorted(state.items()):
        if pid in installed_ids or not isinstance(entry, dict):
            continue
        info = _summarize_storage(entry.get("storage"))
        if not info["hasData"]:
            continue
        orphaned.append({"id": pid, **info})
    return orphaned


def list_orphaned_plugin_storage(plugins_dir: Path) -> Dict[str, Any]:
    """List preserved storage entries whose plugin directory has been uninstalled."""
    base = ensure_plugins_dir(plugins_dir)
    state = load_plugins_state(base)
    installed_ids: set[str] = set()
    for entry in base.iterdir():
        if not entry.is_dir() or entry.name.startswith(".") or entry.name == "__pycache__":
            continue
        try:
            manifest, _ = parse_manifest(entry)
            installed_ids.add(manifest["id"])
        except Exception:
            installed_ids.add(entry.name)
    items = _collect_orphaned_storage(state, installed_ids)
    return {"items": items, "count": len(items)}


def purge_plugin_storage(plugins_dir: Path, plugin_id: str) -> Dict[str, Any]:
    """Permanently delete saved storage for an uninstalled (or existing) plugin."""
    base = ensure_plugins_dir(plugins_dir)
    pid = validate_plugin_id(plugin_id)
    state = load_plugins_state(base)
    if pid not in state:
        raise PluginNotFoundError(f"Saved data not found for plugin: {pid}")
    entry = state.get(pid) or {}
    # If the plugin directory is still installed, only clear its storage dict.
    installed = False
    try:
        _find_plugin_dir_by_id(base, pid)
        installed = True
    except PluginNotFoundError:
        installed = False

    if installed:
        entry = dict(entry)
        entry["storage"] = {}
        state[pid] = entry
    else:
        state.pop(pid, None)
    save_plugins_state(base, state)
    delete_plugin_media(base, pid, slot=None)
    return {"ok": True, "id": pid, "purged": True, "pluginInstalled": installed}


def uninstall_plugin(
    plugins_dir: Path,
    plugin_id: str,
    *,
    delete_storage: bool = False,
) -> Dict[str, Any]:
    """Delete a plugin directory and remove its enabled entry (optionally deleting storage)."""
    base = ensure_plugins_dir(plugins_dir)
    pid = validate_plugin_id(plugin_id)
    target = _find_plugin_dir_by_id(base, pid)
    resolved = target.resolve()
    if resolved.parent != base:
        raise PluginPathError("Plugin directory escapes plugins root")

    shutil.rmtree(resolved)

    state = load_plugins_state(base)
    kept_storage = False
    storage_info = {"hasData": False, "keyCount": 0, "sizeBytes": 0, "keysPreview": []}
    if pid in state:
        storage_info = _summarize_storage((state[pid] or {}).get("storage"))
        if delete_storage:
            state.pop(pid, None)
        else:
            if storage_info["hasData"]:
                state[pid]["enabled"] = False
                kept_storage = True
            else:
                state.pop(pid, None)
        save_plugins_state(base, state)

    if delete_storage:
        delete_plugin_media(base, pid, slot=None)

    return {
        "ok": True,
        "id": pid,
        "deletedStorage": bool(delete_storage),
        "keptStorage": kept_storage,
        "storageInfo": storage_info if kept_storage else _summarize_storage({}),
    }


def _load_bundled_pack_meta(bundled_dir: Path) -> Dict[str, Any]:
    pack_file = bundled_dir / "pack.json"
    if pack_file.is_file():
        try:
            raw = json.loads(pack_file.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                return raw
        except Exception:
            pass
    return {
        "packId": "konoasset-plus-official-pack",
        "name": "公式プラグインまとめセット",
        "version": "1.0.0",
        "description": "本家 KonoAsset のアップデート互換性を保ったまま便利機能を追加できる公式同梱プラグイン集です。",
        "plugins": {},
    }


def list_bundled_plugins(bundled_dir: Path, plugins_dir: Path) -> Dict[str, Any]:
    """List official bundled plugins and compare with currently installed plugins/storage."""
    bundled_dir = _bundled_root(bundled_dir)
    base_plugins = ensure_plugins_dir(plugins_dir)
    state = load_plugins_state(base_plugins)
    pack_meta = _load_bundled_pack_meta(bundled_dir)
    meta_by_id = pack_meta.get("plugins") if isinstance(pack_meta.get("plugins"), dict) else {}

    installed_manifests: Dict[str, Dict[str, Any]] = {}
    for entry in base_plugins.iterdir():
        if not entry.is_dir() or entry.name.startswith(".") or entry.name == "__pycache__":
            continue
        try:
            m, _ = parse_manifest(entry)
            installed_manifests[m["id"]] = m
        except Exception:
            continue

    items: List[Dict[str, Any]] = []
    if bundled_dir.is_dir():
        for entry in sorted(bundled_dir.iterdir()):
            if not entry.is_dir() or entry.name.startswith(".") or entry.name == "__pycache__":
                continue
            if not (entry / "manifest.json").is_file():
                continue
            try:
                manifest, warnings = parse_manifest(entry)
            except Exception:
                continue
            pid = manifest["id"]
            extra = meta_by_id.get(pid) if isinstance(meta_by_id.get(pid), dict) else {}
            if extra.get("retired") is True:
                continue
            inst = installed_manifests.get(pid)
            st = state.get(pid) or {}
            storage_info = _summarize_storage(st.get("storage"))
            inst_ver = str(inst["version"]) if inst else ""
            update_available = bool(inst and inst_ver != manifest["version"])
            items.append(
                {
                    "id": pid,
                    "name": manifest["name"],
                    "version": manifest["version"],
                    "author": manifest["author"],
                    "homepage": manifest["homepage"],
                    "sourceKind": manifest["sourceKind"],
                    "description": manifest["description"],
                    "permissions": manifest["permissions"],
                    "permissionDetails": [
                        dict(PERMISSION_META[perm])
                        for perm in manifest["permissions"]
                        if perm in PERMISSION_META
                    ],
                    "category": str(extra.get("category") or "utility"),
                    "defaultEnabled": bool(extra.get("defaultEnabled", True)),
                    "installed": inst is not None,
                    "installedVersion": inst_ver,
                    "updateAvailable": update_available,
                    "enabled": bool(inst is not None and st.get("enabled", False)),
                    "storageInfo": storage_info,
                    "warnings": warnings,
                }
            )

    return {
        "packId": str(pack_meta.get("packId") or "konoasset-plus-official-pack"),
        "name": str(pack_meta.get("name") or "公式プラグインまとめセット"),
        "version": str(pack_meta.get("version") or "1.0.0"),
        "description": str(pack_meta.get("description") or ""),
        "bundledDir": str(bundled_dir),
        "items": items,
        "installedCount": sum(1 for i in items if i["installed"]),
        "totalCount": len(items),
    }


def install_bundled_plugins(
    bundled_dir: Path,
    plugins_dir: Path,
    plugin_ids: Optional[List[str]] = None,
    *,
    overwrite: bool = True,
    enable: Optional[bool] = None,
) -> Dict[str, Any]:
    """Install or update one or more official bundled plugins (preserving saved plugin storage)."""
    bundled_dir = _bundled_root(bundled_dir)
    base_plugins = ensure_plugins_dir(plugins_dir)
    if not bundled_dir.is_dir():
        raise PluginNotFoundError(f"Bundled plugins directory not found: {bundled_dir}")

    pack_meta = _load_bundled_pack_meta(bundled_dir)
    meta_by_id = pack_meta.get("plugins") if isinstance(pack_meta.get("plugins"), dict) else {}

    wanted: Optional[set[str]] = None
    if plugin_ids is not None:
        wanted = {validate_plugin_id(pid) for pid in plugin_ids}

    available_dirs: Dict[str, Tuple[Path, Dict[str, Any]]] = {}
    for entry in sorted(bundled_dir.iterdir()):
        if (not entry.is_dir() or entry.name.startswith(".") or entry.name == "__pycache__"
                or not (entry / "manifest.json").is_file()):
            continue
        manifest, _ = parse_manifest(entry)
        if manifest["id"] in available_dirs:
            raise PluginError(f"Duplicate bundled plugin ID: {manifest['id']}")
        available_dirs[manifest["id"]] = (entry, manifest)

    target_ids = (
        [
            pid
            for pid in sorted(available_dirs.keys())
            if not (isinstance(meta_by_id.get(pid), dict) and meta_by_id[pid].get("retired") is True)
        ]
        if wanted is None
        else [pid for pid in plugin_ids or []]
    )
    installed: List[Dict[str, Any]] = []
    skipped: List[str] = []

    for raw_pid in target_ids:
        pid = validate_plugin_id(raw_pid)
        if pid not in available_dirs:
            raise PluginNotFoundError(f"Bundled plugin not found: {pid}")
        src_dir, _manifest = available_dirs[pid]
        try:
            res = _commit_staged_plugin(
                base_plugins,
                src_dir,
                overwrite=overwrite,
                allow_native=False,
            )
        except PluginConflictError:
            skipped.append(pid)
            continue

        extra = meta_by_id.get(pid) if isinstance(meta_by_id.get(pid), dict) else {}
        should_enable = bool(extra.get("defaultEnabled", True)) if enable is None else bool(enable)
        if should_enable:
            set_plugin_enabled(base_plugins, pid, True, allow_native_plugins=False)
            res["enabled"] = True
        installed.append(res)

    return {
        "ok": True,
        "installed": installed,
        "installedCount": len(installed),
        "skipped": skipped,
    }


def open_single_plugin_folder(plugins_dir: Path, plugin_id: str) -> Dict[str, Any]:
    """Safely open a specific installed plugin's folder."""
    base = ensure_plugins_dir(plugins_dir)
    pid = validate_plugin_id(plugin_id)
    target = _find_plugin_dir_by_id(base, pid)
    resolved = target.resolve()
    if resolved.parent != base:
        raise PluginPathError("Plugin directory escapes plugins root")
    return open_plugins_folder(resolved)
