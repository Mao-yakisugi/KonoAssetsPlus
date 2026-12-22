"""Windows global hotkey manager for 1-key toggling between Unity and KonoAsset+Plus.

Zero external dependencies: uses ctypes + Win32 user32/kernel32 on Windows.
On non-Windows platforms (or tests with injected adapters), degrades gracefully.
"""

from __future__ import annotations

import ctypes
import os
import re
import threading
import time
from dataclasses import dataclass
from typing import Any, Callable, Dict, List, Optional, Tuple


MOD_ALT = 0x0001
MOD_CONTROL = 0x0002
MOD_SHIFT = 0x0004
MOD_WIN = 0x0008
MOD_NOREPEAT = 0x4000

WM_HOTKEY = 0x0312
WM_QUIT = 0x0012
WM_APP_RECONFIGURE = 0x8001

SW_RESTORE = 9
SW_SHOW = 5
PROCESS_QUERY_LIMITED_INFORMATION = 0x1000

HOTKEY_ID_TOGGLE_UNITY = 1

_STANDALONE_KEYS: Dict[str, int] = {
    **{f"F{i}": 0x6F + i for i in range(1, 13)},
    "PAUSE": 0x13,
    "INSERT": 0x2D,
    "SCROLLLOCK": 0x91,
}

_MODIFIED_ONLY_KEYS: Dict[str, int] = {
    **{chr(c): c for c in range(ord("A"), ord("Z") + 1)},
    **{str(d): ord(str(d)) for d in range(10)},
    "SPACE": 0x20,
    "TAB": 0x09,
    "BACKQUOTE": 0xC0,
}

_KEY_ALIASES: Dict[str, str] = {
    "INS": "INSERT",
    "SCROLL": "SCROLLLOCK",
    "SCRLK": "SCROLLLOCK",
    "TILDE": "BACKQUOTE",
    "`": "BACKQUOTE",
    "~": "BACKQUOTE",
}

_MOD_MAP: Dict[str, Tuple[int, str]] = {
    "CTRL": (MOD_CONTROL, "Ctrl"),
    "CONTROL": (MOD_CONTROL, "Ctrl"),
    "ALT": (MOD_ALT, "Alt"),
    "SHIFT": (MOD_SHIFT, "Shift"),
    "WIN": (MOD_WIN, "Win"),
    "META": (MOD_WIN, "Win"),
    "SUPER": (MOD_WIN, "Win"),
}

_CANONICAL_MOD_ORDER = ("Ctrl", "Alt", "Shift", "Win")
_SHELL_PROCESSES = frozenset(
    {"cmd.exe", "powershell.exe", "pwsh.exe", "conhost.exe", "windowsterminal.exe"}
)


class HotkeyError(ValueError):
    """Invalid or unsafe hotkey specification."""


@dataclass(frozen=True)
class ParsedHotkey:
    canonical: str
    modifiers: int
    vk: int


@dataclass(frozen=True)
class WindowInfo:
    hwnd: int
    title: str
    process_name: str
    pid: int
    minimized: bool = False


def parse_hotkey(raw: str) -> ParsedHotkey:
    """Parse and validate a hotkey string (e.g. 'F9', 'Alt+Q', 'Ctrl+Shift+U').

    Single-key hotkeys are restricted to function/special keys (F1-F12, Pause, Insert, ScrollLock)
    so normal typing in other applications is never hijacked.
    """
    text = str(raw or "").strip()
    if not text:
        raise HotkeyError("ショートカットキーが空です（例: F9, Alt+Q）")

    parts = [p.strip() for p in re.split(r"\s*\+\s*", text) if p.strip()]
    if not parts:
        raise HotkeyError("ショートカットキーの形式が不正です")

    mod_flags = 0
    mod_names: List[str] = []
    key_token: Optional[str] = None

    for part in parts:
        upper = part.upper()
        if upper in _MOD_MAP:
            flag, label = _MOD_MAP[upper]
            if not (mod_flags & flag):
                mod_flags |= flag
                mod_names.append(label)
        else:
            if key_token is not None:
                raise HotkeyError(f"メインキーを複数指定できません: {text}")
            key_token = _KEY_ALIASES.get(upper, upper)

    if not key_token:
        raise HotkeyError("修飾キーだけでなくメインキーも指定してください（例: F9, Alt+Q）")

    if key_token in _STANDALONE_KEYS:
        vk = _STANDALONE_KEYS[key_token]
        key_label = key_token if key_token.startswith("F") else key_token.title()
        if key_token == "SCROLLLOCK":
            key_label = "ScrollLock"
    elif key_token in _MODIFIED_ONLY_KEYS:
        if mod_flags == 0:
            raise HotkeyError(
                f"文字キー '{key_token}' 単体は誤操作防止のため指定できません。"
                "F1〜F12 単体、または Alt/Ctrl/Shift との組み合わせを指定してください。"
            )
        vk = _MODIFIED_ONLY_KEYS[key_token]
        key_label = key_token if len(key_token) == 1 else key_token.title()
    else:
        raise HotkeyError(
            f"未対応のキーです: '{key_token}'（F1〜F12 / Pause / Insert / 英数字+修飾キーに対応）"
        )

    ordered_mods = [m for m in _CANONICAL_MOD_ORDER if m in mod_names]
    canonical = "+".join([*ordered_mods, key_label])
    return ParsedHotkey(canonical=canonical, modifiers=mod_flags, vk=vk)


def classify_window(win: WindowInfo) -> Optional[str]:
    """Return 'konoasset', 'unity', or None for a top-level visible window."""
    proc = (win.process_name or "").strip().lower()
    title = (win.title or "").strip()
    title_low = title.lower()

    if proc == "unity.exe":
        return "unity"

    if "konoasset" in proc:
        return "konoasset"

    if "konoasset" in title_low and proc not in _SHELL_PROCESSES:
        # Ignore browser dev tabs / bridge console if a native app isn't matched
        if "bridge" not in title_low and "devtools" not in title_low:
            return "konoasset"

    return None


def _win32_enum_windows() -> List[WindowInfo]:
    if os.name != "nt":
        return []

    from ctypes import wintypes

    user32 = ctypes.WinDLL("user32", use_last_error=True)
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

    user32.IsWindowVisible.argtypes = [wintypes.HWND]
    user32.IsWindowVisible.restype = wintypes.BOOL
    user32.IsIconic.argtypes = [wintypes.HWND]
    user32.IsIconic.restype = wintypes.BOOL
    user32.GetWindowTextLengthW.argtypes = [wintypes.HWND]
    user32.GetWindowTextLengthW.restype = ctypes.c_int
    user32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    user32.GetWindowTextW.restype = ctypes.c_int
    user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    user32.GetWindowThreadProcessId.restype = wintypes.DWORD

    kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel32.OpenProcess.restype = wintypes.HANDLE
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel32.CloseHandle.restype = wintypes.BOOL
    kernel32.QueryFullProcessImageNameW.argtypes = [
        wintypes.HANDLE,
        wintypes.DWORD,
        wintypes.LPWSTR,
        ctypes.POINTER(wintypes.DWORD),
    ]
    kernel32.QueryFullProcessImageNameW.restype = wintypes.BOOL

    results: List[WindowInfo] = []
    EnumWindowsProc = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

    def _proc_name(pid: int) -> str:
        if pid <= 0:
            return ""
        hproc = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
        if not hproc:
            return ""
        try:
            buf_len = wintypes.DWORD(512)
            buf = ctypes.create_unicode_buffer(buf_len.value)
            if kernel32.QueryFullProcessImageNameW(hproc, 0, buf, ctypes.byref(buf_len)):
                return os.path.basename(buf.value)
            return ""
        finally:
            kernel32.CloseHandle(hproc)

    def _callback(hwnd: int, _lparam: int) -> bool:
        if not user32.IsWindowVisible(hwnd):
            return True
        length = user32.GetWindowTextLengthW(hwnd)
        if length <= 0:
            return True
        buf = ctypes.create_unicode_buffer(length + 1)
        user32.GetWindowTextW(hwnd, buf, length + 1)
        title = buf.value.strip()
        if not title:
            return True
        pid = wintypes.DWORD(0)
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        pname = _proc_name(int(pid.value))
        results.append(
            WindowInfo(
                hwnd=int(hwnd),
                title=title,
                process_name=pname,
                pid=int(pid.value),
                minimized=bool(user32.IsIconic(hwnd)),
            )
        )
        return True

    user32.EnumWindows(EnumWindowsProc(_callback), 0)
    return results


def _win32_get_foreground_hwnd() -> int:
    if os.name != "nt":
        return 0
    user32 = ctypes.WinDLL("user32", use_last_error=True)
    return int(user32.GetForegroundWindow() or 0)


def _win32_focus_window(hwnd: int, minimized: bool = False) -> bool:
    if os.name != "nt" or not hwnd:
        return False

    from ctypes import wintypes

    user32 = ctypes.WinDLL("user32", use_last_error=True)
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

    user32.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
    user32.ShowWindow.restype = wintypes.BOOL
    user32.SetForegroundWindow.argtypes = [wintypes.HWND]
    user32.SetForegroundWindow.restype = wintypes.BOOL
    user32.BringWindowToTop.argtypes = [wintypes.HWND]
    user32.BringWindowToTop.restype = wintypes.BOOL
    user32.GetForegroundWindow.argtypes = []
    user32.GetForegroundWindow.restype = wintypes.HWND
    user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    user32.GetWindowThreadProcessId.restype = wintypes.DWORD
    user32.AttachThreadInput.argtypes = [wintypes.DWORD, wintypes.DWORD, wintypes.BOOL]
    user32.AttachThreadInput.restype = wintypes.BOOL
    kernel32.GetCurrentThreadId.argtypes = []
    kernel32.GetCurrentThreadId.restype = wintypes.DWORD

    if minimized:
        user32.ShowWindow(hwnd, SW_RESTORE)
    else:
        user32.ShowWindow(hwnd, SW_SHOW)

    fg_hwnd = user32.GetForegroundWindow()
    fg_tid = user32.GetWindowThreadProcessId(fg_hwnd, None) if fg_hwnd else 0
    target_tid = user32.GetWindowThreadProcessId(hwnd, None)
    cur_tid = kernel32.GetCurrentThreadId()

    attached_fg = False
    attached_target = False
    try:
        if fg_tid and fg_tid != cur_tid:
            attached_fg = bool(user32.AttachThreadInput(cur_tid, fg_tid, True))
        if target_tid and target_tid != cur_tid:
            attached_target = bool(user32.AttachThreadInput(cur_tid, target_tid, True))
        user32.BringWindowToTop(hwnd)
        ok = bool(user32.SetForegroundWindow(hwnd))
        if not ok:
            # Fallback: Alt key tap trick allows foreground handoff on Windows
            VK_MENU = 0x12
            KEYEVENTF_KEYUP = 0x0002
            user32.keybd_event(VK_MENU, 0, 0, 0)
            user32.keybd_event(VK_MENU, 0, KEYEVENTF_KEYUP, 0)
            user32.BringWindowToTop(hwnd)
            ok = bool(user32.SetForegroundWindow(hwnd))
        return ok
    finally:
        if attached_target:
            user32.AttachThreadInput(cur_tid, target_tid, False)
        if attached_fg:
            user32.AttachThreadInput(cur_tid, fg_tid, False)


class UnityWindowSwitcher:
    """Manages 1-key toggling between KonoAsset+Plus and Unity Editor windows."""

    def __init__(
        self,
        *,
        enabled: bool = True,
        hotkey: str = "F9",
        enum_windows_fn: Optional[Callable[[], List[WindowInfo]]] = None,
        get_foreground_fn: Optional[Callable[[], int]] = None,
        focus_window_fn: Optional[Callable[[int, bool], bool]] = None,
    ) -> None:
        self._lock = threading.RLock()
        self._enum_windows = enum_windows_fn or _win32_enum_windows
        self._get_foreground = get_foreground_fn or _win32_get_foreground_hwnd
        self._focus_window = focus_window_fn or _win32_focus_window

        parsed = parse_hotkey(hotkey)
        self._enabled = bool(enabled)
        self._hotkey = parsed.canonical
        self._parsed = parsed

        self._thread: Optional[threading.Thread] = None
        self._thread_id: int = 0
        self._ready_event = threading.Event()
        self._stop_requested = False

        self._registered = False
        self._register_error: Optional[str] = None
        self._last_unity_hwnd: int = 0
        self._last_toggle_result: Optional[Dict[str, Any]] = None

    def _find_windows(self) -> Tuple[List[WindowInfo], List[WindowInfo]]:
        windows = self._enum_windows()
        kono: List[WindowInfo] = []
        unity: List[WindowInfo] = []
        for win in windows:
            kind = classify_window(win)
            if kind == "konoasset":
                kono.append(win)
            elif kind == "unity":
                unity.append(win)
        # Prioritize native KonoAsset executable over browser window if both exist
        kono.sort(key=lambda w: (0 if "konoasset" in (w.process_name or "").lower() else 1, w.minimized))
        unity.sort(key=lambda w: (0 if w.hwnd == self._last_unity_hwnd else 1, w.minimized))
        return kono, unity

    def toggle(self) -> Dict[str, Any]:
        """Toggle foreground focus between KonoAsset+Plus and Unity Editor."""
        with self._lock:
            kono_list, unity_list = self._find_windows()
            fg_hwnd = self._get_foreground()
            fg_is_kono = any(w.hwnd == fg_hwnd for w in kono_list)
            fg_is_unity = any(w.hwnd == fg_hwnd for w in unity_list)
            if fg_is_unity:
                self._last_unity_hwnd = fg_hwnd

            if fg_is_kono:
                if not unity_list:
                    res = {
                        "ok": False,
                        "action": "to_unity",
                        "reason": "unity_not_running",
                        "message": "起動中の Unity Editor ウィンドウが見つかりません",
                        "timestamp": time.time(),
                    }
                    self._last_toggle_result = res
                    return res
                target = unity_list[0]
                focused = bool(self._focus_window(target.hwnd, target.minimized))
                self._last_unity_hwnd = target.hwnd
                res = {
                    "ok": focused,
                    "action": "to_unity",
                    "targetTitle": target.title,
                    "targetProcess": target.process_name,
                    "reason": None if focused else "focus_failed",
                    "message": f"Unity へ切り替えました: {target.title}" if focused else "Unity ウィンドウの前面化に失敗しました",
                    "timestamp": time.time(),
                }
                self._last_toggle_result = res
                return res

            # Foreground is Unity or another application -> switch to KonoAsset+Plus
            if not kono_list:
                res = {
                    "ok": False,
                    "action": "to_konoasset",
                    "reason": "konoasset_not_running",
                    "message": "起動中の KonoAsset+Plus ウィンドウが見つかりません",
                    "timestamp": time.time(),
                }
                self._last_toggle_result = res
                return res
            target = kono_list[0]
            focused = bool(self._focus_window(target.hwnd, target.minimized))
            res = {
                "ok": focused,
                "action": "to_konoasset",
                "targetTitle": target.title,
                "targetProcess": target.process_name,
                "reason": None if focused else "focus_failed",
                "message": f"KonoAsset+Plus へ切り替えました: {target.title}" if focused else "KonoAsset+Plus ウィンドウの前面化に失敗しました",
                "timestamp": time.time(),
            }
            self._last_toggle_result = res
            return res

    def status(self) -> Dict[str, Any]:
        with self._lock:
            kono_list, unity_list = self._find_windows()
            return {
                "platformSupported": os.name == "nt",
                "enabled": self._enabled,
                "hotkey": self._hotkey,
                "registered": self._registered,
                "registerError": self._register_error,
                "running": bool(self._thread and self._thread.is_alive()),
                "detectedKonoAsset": [{"title": w.title, "process": w.process_name} for w in kono_list[:3]],
                "detectedUnity": [{"title": w.title, "process": w.process_name} for w in unity_list[:3]],
                "lastToggle": self._last_toggle_result,
            }

    def configure(self, *, enabled: Optional[bool] = None, hotkey: Optional[str] = None) -> Dict[str, Any]:
        with self._lock:
            if hotkey is not None:
                parsed = parse_hotkey(hotkey)
                self._parsed = parsed
                self._hotkey = parsed.canonical
            if enabled is not None:
                self._enabled = bool(enabled)

            if self._thread and self._thread.is_alive() and self._thread_id and os.name == "nt":
                self._ready_event.clear()
                user32 = ctypes.WinDLL("user32", use_last_error=True)
                user32.PostThreadMessageW(self._thread_id, WM_APP_RECONFIGURE, 0, 0)
                self._ready_event.wait(timeout=1.5)
            elif not self._enabled:
                self._registered = False
                self._register_error = None
            return self.status()

    def start(self) -> None:
        if os.name != "nt":
            return
        with self._lock:
            if self._thread and self._thread.is_alive():
                return
            self._stop_requested = False
            self._ready_event.clear()
            self._thread = threading.Thread(
                target=self._run_message_loop,
                name="konoasset-global-hotkey",
                daemon=True,
            )
            self._thread.start()
        self._ready_event.wait(timeout=2.0)

    def stop(self) -> None:
        with self._lock:
            self._stop_requested = True
            tid = self._thread_id
            thread = self._thread
        if os.name == "nt" and tid:
            try:
                user32 = ctypes.WinDLL("user32", use_last_error=True)
                user32.PostThreadMessageW(tid, WM_QUIT, 0, 0)
            except Exception:
                pass
        if thread and thread.is_alive():
            thread.join(timeout=2.0)
        with self._lock:
            self._thread = None
            self._thread_id = 0
            self._registered = False

    def _apply_hotkey_on_loop_thread(self, user32: Any) -> None:
        user32.UnregisterHotKey(None, HOTKEY_ID_TOGGLE_UNITY)
        with self._lock:
            enabled = self._enabled
            parsed = self._parsed
        if not enabled:
            with self._lock:
                self._registered = False
                self._register_error = None
            return
        ok = bool(
            user32.RegisterHotKey(
                None,
                HOTKEY_ID_TOGGLE_UNITY,
                parsed.modifiers | MOD_NOREPEAT,
                parsed.vk,
            )
        )
        err_code = ctypes.get_last_error() if not ok else 0
        with self._lock:
            self._registered = ok
            if ok:
                self._register_error = None
            elif err_code == 1409:
                self._register_error = f"キー '{parsed.canonical}' は他のアプリで使用中です。別のキーに変更してください。"
            else:
                self._register_error = f"グローバルショートカット登録に失敗しました (WinError {err_code})"

    def _run_message_loop(self) -> None:
        from ctypes import wintypes

        user32 = ctypes.WinDLL("user32", use_last_error=True)
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

        user32.RegisterHotKey.argtypes = [wintypes.HWND, ctypes.c_int, wintypes.UINT, wintypes.UINT]
        user32.RegisterHotKey.restype = wintypes.BOOL
        user32.UnregisterHotKey.argtypes = [wintypes.HWND, ctypes.c_int]
        user32.UnregisterHotKey.restype = wintypes.BOOL
        user32.GetMessageW.argtypes = [ctypes.POINTER(wintypes.MSG), wintypes.HWND, wintypes.UINT, wintypes.UINT]
        user32.GetMessageW.restype = wintypes.BOOL
        user32.PeekMessageW.argtypes = [
            ctypes.POINTER(wintypes.MSG),
            wintypes.HWND,
            wintypes.UINT,
            wintypes.UINT,
            wintypes.UINT,
        ]
        user32.PeekMessageW.restype = wintypes.BOOL
        kernel32.GetCurrentThreadId.argtypes = []
        kernel32.GetCurrentThreadId.restype = wintypes.DWORD

        with self._lock:
            self._thread_id = int(kernel32.GetCurrentThreadId())

        # Ensure thread message queue exists before signalling ready
        msg = wintypes.MSG()
        user32.PeekMessageW(ctypes.byref(msg), None, 0, 0, 0)
        self._apply_hotkey_on_loop_thread(user32)
        self._ready_event.set()

        try:
            while not self._stop_requested:
                ret = user32.GetMessageW(ctypes.byref(msg), None, 0, 0)
                if ret <= 0:
                    break
                if msg.message == WM_HOTKEY and msg.wParam == HOTKEY_ID_TOGGLE_UNITY:
                    try:
                        self.toggle()
                    except Exception as exc:
                        with self._lock:
                            self._last_toggle_result = {
                                "ok": False,
                                "reason": "exception",
                                "message": str(exc),
                                "timestamp": time.time(),
                            }
                elif msg.message == WM_APP_RECONFIGURE:
                    self._apply_hotkey_on_loop_thread(user32)
                    self._ready_event.set()
        finally:
            try:
                user32.UnregisterHotKey(None, HOTKEY_ID_TOGGLE_UNITY)
            except Exception:
                pass
            with self._lock:
                self._registered = False
                self._thread_id = 0
            self._ready_event.set()
