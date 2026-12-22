"""Process supervisor and stdio JSON-RPC client for explicitly approved native plugins."""

from __future__ import annotations

from collections import deque
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import queue
import secrets
import shutil
import subprocess
import sys
import threading
import time
from typing import Any, Deque, Dict, List, Optional

from . import plugin_loader

MAX_LOG_LINES = 200
MAX_RPC_TIMEOUT_SEC = 15.0
CIRCUIT_WINDOW_SEC = 60.0
CIRCUIT_MAX_FAILURES = 3

SAFE_ENV_KEYS = (
    "PATH",
    "SYSTEMROOT",
    "WINDIR",
    "COMSPEC",
    "TEMP",
    "TMP",
    "HOME",
    "USERPROFILE",
    "LANG",
    "LC_ALL",
    "PYTHONIOENCODING",
)


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _build_filtered_env(
    plugin_id: str,
    bridge_url: str,
    session_token: str,
) -> Dict[str, str]:
    env: Dict[str, str] = {}
    for key in SAFE_ENV_KEYS:
        val = os.environ.get(key)
        if val is not None:
            env[key] = val
    env["PYTHONUNBUFFERED"] = "1"
    env["PYTHONIOENCODING"] = "utf-8"
    env["KAP_BRIDGE_URL"] = bridge_url
    env["KAP_PLUGIN_ID"] = plugin_id
    env["KAP_PLUGIN_TOKEN"] = session_token
    return env


def _resolve_command(spec: Dict[str, Any]) -> List[str]:
    backend = spec["backend"]
    runner = backend["runner"]
    entry_path: Path = spec["entryPath"]
    args: List[str] = list(backend.get("args") or [])

    if runner == "python":
        py_exe = sys.executable or shutil.which("python") or shutil.which("python3")
        if not py_exe:
            raise plugin_loader.PluginError("Python runtime not found")
        return [py_exe, "-u", str(entry_path), *args]
    if runner == "node":
        node_exe = shutil.which("node")
        if not node_exe:
            raise plugin_loader.PluginError("Node.js runtime not found in PATH")
        return [node_exe, str(entry_path), *args]
    if runner == "executable":
        return [str(entry_path), *args]
    raise plugin_loader.PluginError(f"Unsupported runner: {runner}")


class ManagedNativePlugin:
    """Single managed native plugin subprocess with stdio JSON-RPC support."""

    def __init__(
        self,
        plugin_id: str,
        spec: Dict[str, Any],
        proc: subprocess.Popen[bytes],
        session_token: str,
    ) -> None:
        self.plugin_id = plugin_id
        self.spec = spec
        self.proc = proc
        self.session_token = session_token
        self.started_at = _utc_now()
        self.transport: str = spec["backend"]["transport"]
        self.permissions: List[str] = list(spec["manifest"].get("permissions") or [])
        self.logs: Deque[str] = deque(maxlen=MAX_LOG_LINES)
        self._log_lock = threading.Lock()
        self._rpc_lock = threading.Lock()
        self._pending: Dict[int, "queue.Queue[Dict[str, Any]]"] = {}
        self._pending_lock = threading.Lock()
        self._next_id = 1
        self.mcp_initialized = False
        self.mcp_tools: List[Dict[str, Any]] = []
        self.last_error: Optional[str] = None
        self._closed = threading.Event()

        self._stdout_thread = threading.Thread(
            target=self._read_stdout_loop,
            name=f"kap-plugin-out-{plugin_id}",
            daemon=True,
        )
        self._stderr_thread = threading.Thread(
            target=self._read_stderr_loop,
            name=f"kap-plugin-err-{plugin_id}",
            daemon=True,
        )
        self._stdout_thread.start()
        self._stderr_thread.start()

    def append_log(self, stream: str, line: str) -> None:
        text = line.rstrip("\r\n")
        if not text:
            return
        ts = datetime.now().strftime("%H:%M:%S")
        with self._log_lock:
            self.logs.append(f"[{ts}][{stream}] {text[:1000]}")

    def get_logs(self) -> List[str]:
        with self._log_lock:
            return list(self.logs)

    @property
    def is_running(self) -> bool:
        return self.proc.poll() is None

    def _read_stdout_loop(self) -> None:
        stream = self.proc.stdout
        if stream is None:
            return
        try:
            for raw in iter(stream.readline, b""):
                if not raw:
                    break
                line = raw.decode("utf-8", errors="replace").strip()
                if not line:
                    continue
                if self.transport == "stdio":
                    try:
                        msg = json.loads(line)
                    except json.JSONDecodeError:
                        self.append_log("stdout", line)
                        continue
                    if isinstance(msg, dict) and "id" in msg:
                        req_id = msg.get("id")
                        with self._pending_lock:
                            q = self._pending.pop(req_id, None)
                        if q is not None:
                            q.put(msg)
                        else:
                            self.append_log("stdout", line)
                    else:
                        self.append_log("stdout", line)
                else:
                    self.append_log("stdout", line)
        except Exception as exc:
            self.append_log("sys", f"stdout reader stopped: {exc}")
        finally:
            self._fail_all_pending("Plugin process stdout closed")

    def _read_stderr_loop(self) -> None:
        stream = self.proc.stderr
        if stream is None:
            return
        try:
            for raw in iter(stream.readline, b""):
                if not raw:
                    break
                self.append_log("stderr", raw.decode("utf-8", errors="replace"))
        except Exception as exc:
            self.append_log("sys", f"stderr reader stopped: {exc}")

    def _fail_all_pending(self, reason: str) -> None:
        with self._pending_lock:
            items = list(self._pending.values())
            self._pending.clear()
        for q in items:
            q.put({"error": {"code": -32000, "message": reason}})

    def send_rpc(
        self,
        method: str,
        params: Optional[Dict[str, Any]] = None,
        *,
        timeout: float = MAX_RPC_TIMEOUT_SEC,
        notification: bool = False,
    ) -> Optional[Dict[str, Any]]:
        if self.transport != "stdio":
            raise RuntimeError("Plugin does not use stdio transport")
        if not self.is_running or self.proc.stdin is None:
            raise RuntimeError("Plugin process is not running")

        with self._rpc_lock:
            payload: Dict[str, Any] = {"jsonrpc": "2.0", "method": method}
            if params is not None:
                payload["params"] = params
            req_id: Optional[int] = None
            resp_q: Optional["queue.Queue[Dict[str, Any]]"] = None
            if not notification:
                req_id = self._next_id
                self._next_id += 1
                payload["id"] = req_id
                resp_q = queue.Queue(maxsize=1)
                with self._pending_lock:
                    self._pending[req_id] = resp_q
            raw = (json.dumps(payload, ensure_ascii=False) + "\n").encode("utf-8")
            try:
                self.proc.stdin.write(raw)
                self.proc.stdin.flush()
            except OSError as exc:
                if req_id is not None:
                    with self._pending_lock:
                        self._pending.pop(req_id, None)
                raise RuntimeError(f"Failed writing to plugin stdin: {exc}") from exc

        if notification or resp_q is None:
            return None
        try:
            msg = resp_q.get(timeout=timeout)
        except queue.Empty as exc:
            with self._pending_lock:
                self._pending.pop(req_id, None)  # type: ignore[arg-type]
            raise TimeoutError(f"MCP RPC '{method}' timed out after {timeout}s") from exc
        if "error" in msg and msg["error"] is not None:
            err = msg["error"]
            emsg = err.get("message") if isinstance(err, dict) else str(err)
            raise RuntimeError(f"Plugin MCP error ({method}): {emsg}")
        return msg.get("result")

    def initialize_mcp(self, timeout: float = 10.0) -> List[Dict[str, Any]]:
        if self.transport != "stdio" or "mcp:server" not in self.permissions:
            return []
        self.send_rpc(
            "initialize",
            {
                "protocolVersion": "2024-11-05",
                "capabilities": {},
                "clientInfo": {"name": "KonoAsset+Plus", "version": "3.0.0"},
            },
            timeout=timeout,
        )
        self.send_rpc("notifications/initialized", {}, notification=True)
        res = self.send_rpc("tools/list", {}, timeout=timeout) or {}
        raw_tools = res.get("tools") if isinstance(res, dict) else []
        cleaned: List[Dict[str, Any]] = []
        if isinstance(raw_tools, list):
            for t in raw_tools[:64]:
                if not isinstance(t, dict):
                    continue
                tname = str(t.get("name") or "").strip()
                if not plugin_loader.MCP_TOOL_NAME_RE.fullmatch(tname):
                    continue
                cleaned.append({
                    "name": tname,
                    "description": str(t.get("description") or "").strip()[:300],
                    "inputSchema": t.get("inputSchema")
                    if isinstance(t.get("inputSchema"), dict)
                    else {"type": "object", "properties": {}},
                })
        self.mcp_tools = cleaned
        self.mcp_initialized = True
        self.append_log("sys", f"MCP initialized ({len(cleaned)} tools)")
        return cleaned

    def call_mcp_tool(
        self,
        tool_name: str,
        arguments: Optional[Dict[str, Any]] = None,
        *,
        timeout: float = MAX_RPC_TIMEOUT_SEC,
    ) -> Dict[str, Any]:
        res = self.send_rpc(
            "tools/call",
            {"name": tool_name, "arguments": arguments or {}},
            timeout=timeout,
        )
        if isinstance(res, dict):
            return res
        return {"content": [{"type": "text", "text": json.dumps(res, ensure_ascii=False)}]}

    def stop(self, timeout: float = 3.0) -> None:
        self._closed.set()
        if self.proc.poll() is None:
            try:
                if self.proc.stdin:
                    self.proc.stdin.close()
            except OSError:
                pass
            try:
                self.proc.terminate()
                self.proc.wait(timeout=timeout)
            except subprocess.TimeoutExpired:
                try:
                    self.proc.kill()
                    self.proc.wait(timeout=2.0)
                except OSError:
                    pass
            except OSError:
                pass
        for th in (self._stdout_thread, self._stderr_thread):
            if th.is_alive() and th is not threading.current_thread():
                th.join(timeout=1.0)
        for pipe in (self.proc.stdin, self.proc.stdout, self.proc.stderr):
            if pipe is not None:
                try:
                    pipe.close()
                except OSError:
                    pass
        self._fail_all_pending("Plugin process stopped")
        self.append_log("sys", f"Process stopped (exit={self.proc.poll()})")

    def status_dict(self) -> Dict[str, Any]:
        running = self.is_running
        return {
            "running": running,
            "pid": self.proc.pid if running else None,
            "exitCode": None if running else self.proc.poll(),
            "startedAt": self.started_at,
            "transport": self.transport,
            "mcpInitialized": self.mcp_initialized,
            "mcpToolCount": len(self.mcp_tools),
            "lastError": self.last_error,
        }


class PluginProcessManager:
    """Supervises all explicitly approved native plugin subprocesses."""

    def __init__(self, *, max_processes: int = 5) -> None:
        self._lock = threading.RLock()
        self._procs: Dict[str, ManagedNativePlugin] = {}
        self._token_index: Dict[str, str] = {}
        self._failure_times: Dict[str, List[float]] = {}
        self._max_processes = max(1, min(20, int(max_processes)))

    def set_max_processes(self, limit: int) -> None:
        with self._lock:
            self._max_processes = max(1, min(20, int(limit)))

    def _check_circuit(self, plugin_id: str) -> None:
        now = time.monotonic()
        recent = [t for t in self._failure_times.get(plugin_id, []) if now - t <= CIRCUIT_WINDOW_SEC]
        self._failure_times[plugin_id] = recent
        if len(recent) >= CIRCUIT_MAX_FAILURES:
            raise plugin_loader.PluginError(
                f"Plugin '{plugin_id}' failed {CIRCUIT_MAX_FAILURES} times within {int(CIRCUIT_WINDOW_SEC)}s (circuit breaker open)"
            )

    def _record_failure(self, plugin_id: str) -> None:
        now = time.monotonic()
        recent = [t for t in self._failure_times.get(plugin_id, []) if now - t <= CIRCUIT_WINDOW_SEC]
        recent.append(now)
        self._failure_times[plugin_id] = recent

    def start_plugin(
        self,
        plugins_dir: Path,
        plugin_id: str,
        *,
        allow_native_plugins: bool,
        bridge_url: str,
    ) -> Dict[str, Any]:
        with self._lock:
            pid = plugin_loader.validate_plugin_id(plugin_id)
            spec = plugin_loader.get_verified_native_launch_spec(
                plugins_dir,
                pid,
                allow_native_plugins=allow_native_plugins,
            )
            existing = self._procs.get(pid)
            if existing and existing.is_running:
                return existing.status_dict()

            active_count = sum(1 for item in self._procs.values() if item.is_running)
            if active_count >= self._max_processes:
                raise plugin_loader.PluginError(
                    f"Maximum running native plugin processes reached ({self._max_processes})"
                )

            self._check_circuit(pid)
            cmd = _resolve_command(spec)
            session_token = secrets.token_urlsafe(24)
            env = _build_filtered_env(pid, bridge_url, session_token)
            creationflags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0

            try:
                proc = subprocess.Popen(
                    cmd,
                    cwd=str(spec["pluginDir"]),
                    env=env,
                    stdin=subprocess.PIPE,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    shell=False,
                    creationflags=creationflags,
                )
            except Exception as exc:
                self._record_failure(pid)
                raise plugin_loader.PluginError(f"Failed to launch native plugin '{pid}': {exc}") from exc

            managed = ManagedNativePlugin(pid, spec, proc, session_token)
            managed.append_log("sys", f"Started pid={proc.pid} cmd={spec['backend']['commandPreview']}")
            self._procs[pid] = managed
            self._token_index[session_token] = pid

            if spec["backend"]["transport"] == "stdio" and "mcp:server" in managed.permissions:
                try:
                    managed.initialize_mcp(timeout=float(spec["backend"]["startupTimeoutSec"]))
                except Exception as exc:
                    managed.last_error = str(exc)
                    managed.append_log("sys", f"MCP init failed: {exc}")
                    self._record_failure(pid)
                    managed.stop()
                    self._token_index.pop(session_token, None)
                    raise plugin_loader.PluginError(
                        f"Native MCP plugin '{pid}' failed initialization: {exc}"
                    ) from exc

            return managed.status_dict()

    def stop_plugin(self, plugin_id: str) -> Dict[str, Any]:
        with self._lock:
            pid = plugin_loader.validate_plugin_id(plugin_id)
            managed = self._procs.get(pid)
            if not managed:
                return {"ok": True, "id": pid, "stopped": False, "running": False}
            self._token_index.pop(managed.session_token, None)
            managed.stop()
            return {"ok": True, "id": pid, "stopped": True, "running": False}

    def stop_all(self) -> None:
        with self._lock:
            for managed in list(self._procs.values()):
                self._token_index.pop(managed.session_token, None)
                try:
                    managed.stop()
                except Exception:
                    pass

    def get_status_map(self) -> Dict[str, Dict[str, Any]]:
        with self._lock:
            return {pid: m.status_dict() for pid, m in self._procs.items()}

    def get_logs(self, plugin_id: str) -> Dict[str, Any]:
        with self._lock:
            pid = plugin_loader.validate_plugin_id(plugin_id)
            managed = self._procs.get(pid)
            if not managed:
                return {"id": pid, "running": False, "logs": []}
            return {
                "id": pid,
                **managed.status_dict(),
                "logs": managed.get_logs(),
            }

    def list_native_mcp_tools(self) -> List[Dict[str, Any]]:
        with self._lock:
            out: List[Dict[str, Any]] = []
            for pid, managed in sorted(self._procs.items()):
                if not managed.is_running or not managed.mcp_initialized:
                    continue
                for tool in managed.mcp_tools:
                    out.append({
                        "pluginId": pid,
                        "localName": tool["name"],
                        "name": f"plugin.{pid}.{tool['name']}",
                        "description": f"[{pid}] {tool['description']}",
                        "inputSchema": tool["inputSchema"],
                        "source": "native_mcp",
                    })
            return out

    def call_native_mcp_tool(
        self,
        plugin_id: str,
        local_tool_name: str,
        arguments: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        with self._lock:
            managed = self._procs.get(plugin_id)
        if not managed or not managed.is_running or not managed.mcp_initialized:
            raise RuntimeError(f"Native MCP plugin '{plugin_id}' is not running")
        return managed.call_mcp_tool(local_tool_name, arguments)

    def authenticate_plugin_token(self, token: str) -> Optional[Dict[str, Any]]:
        if not token:
            return None
        with self._lock:
            for tok, pid in self._token_index.items():
                if secrets.compare_digest(tok, token):
                    managed = self._procs.get(pid)
                    if managed and managed.is_running:
                        return {
                            "pluginId": pid,
                            "permissions": list(managed.permissions),
                        }
                    return None
        return None

    def sync_enabled_native_plugins(
        self,
        plugins_dir: Path,
        *,
        allow_native_plugins: bool,
        bridge_url: str,
    ) -> None:
        """Start approved+enabled native plugins and stop disabled/unapproved ones."""
        listed = plugin_loader.list_plugins(
            plugins_dir,
            allow_native_plugins=allow_native_plugins,
        )
        should_run: set[str] = set()
        for p in listed.get("plugins", []):
            if (
                not p.get("error")
                and p.get("runtime") == "native"
                and p.get("enabled")
                and p.get("trustStatus") == "approved"
                and allow_native_plugins
            ):
                should_run.add(p["id"])

        with self._lock:
            running_ids = [pid for pid, m in self._procs.items() if m.is_running]
        for pid in running_ids:
            if pid not in should_run:
                self.stop_plugin(pid)
        for pid in sorted(should_run):
            try:
                self.start_plugin(
                    plugins_dir,
                    pid,
                    allow_native_plugins=allow_native_plugins,
                    bridge_url=bridge_url,
                )
            except Exception:
                # Error is recorded in process logs/status without crashing bridge startup
                pass
