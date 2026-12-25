"""プラグイン設定管理（KonoAsset本体とは完全に分離された設定ファイル）."""

from __future__ import annotations

import json
from .library_identity import identify, selection
from .protection import synchronized
import os
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Dict, List


DEFAULT_WATCH_EXTENSIONS = [".zip", ".unitypackage", ".7z", ".rar", ".fbx", ".vrm"]
SUPPORTED_UI_LANGS = ("ja", "en", "ko", "zh-CN", "zh-TW")
DEFAULT_APP_SHORTCUT_BINDINGS: Dict[str, str] = {
    "search": "Ctrl+K",
    "searchAlt": "/",
    "openSettings": "Alt+P",
    "openDashboard": "Alt+D",
    "openPlugins": "Alt+L",
    "openHelp": "?",
}


def normalize_app_shortcut_key(value: object) -> str:
    """アプリ内ショートカット表記を正規化する（空文字＝個別無効化）."""
    raw = str(value or "").strip()
    if not raw:
        return ""
    if len(raw) > 32 or any(ord(ch) < 32 for ch in raw):
        raise ValueError(f"Invalid app shortcut key: {raw!r}")
    if raw in ("+", "?", "/"):
        return raw
    parts = [p.strip() for p in raw.split("+") if p.strip()]
    if not parts:
        return ""
    mods: List[str] = []
    main_key = ""
    mod_aliases = {
        "ctrl": "Ctrl",
        "control": "Ctrl",
        "alt": "Alt",
        "option": "Alt",
        "shift": "Shift",
        "meta": "Meta",
        "cmd": "Meta",
        "win": "Meta",
    }
    for part in parts:
        low = part.lower()
        if low in mod_aliases:
            canon = mod_aliases[low]
            if canon not in mods:
                mods.append(canon)
        else:
            if main_key:
                raise ValueError(f"Multiple main keys in app shortcut: {raw!r}")
            if len(part) == 1:
                main_key = part.upper() if part.isalpha() else part
            elif low.startswith("f") and low[1:].isdigit() and 1 <= int(low[1:]) <= 24:
                main_key = f"F{int(low[1:])}"
            else:
                special = {
                    "esc": "Escape",
                    "escape": "Escape",
                    "space": "Space",
                    "tab": "Tab",
                    "enter": "Enter",
                    "backspace": "Backspace",
                    "delete": "Delete",
                    "del": "Delete",
                    "insert": "Insert",
                    "ins": "Insert",
                    "home": "Home",
                    "end": "End",
                    "pageup": "PageUp",
                    "pagedown": "PageDown",
                    "arrowup": "ArrowUp",
                    "arrowdown": "ArrowDown",
                    "arrowleft": "ArrowLeft",
                    "arrowright": "ArrowRight",
                }
                main_key = special.get(low, part)
    if not main_key:
        raise ValueError(f"Missing main key in app shortcut: {raw!r}")
    order = {"Ctrl": 0, "Alt": 1, "Shift": 2, "Meta": 3}
    mods.sort(key=lambda m: order.get(m, 99))
    return "+".join([*mods, main_key])


def merge_app_shortcut_bindings(raw: object) -> Dict[str, str]:
    """既定値にユーザー設定を重ねたアプリ内ショートカットマップを返す."""
    result = dict(DEFAULT_APP_SHORTCUT_BINDINGS)
    if not isinstance(raw, dict):
        return result
    for action in DEFAULT_APP_SHORTCUT_BINDINGS:
        if action not in raw:
            continue
        val = raw[action]
        if val is None:
            continue
        try:
            result[action] = normalize_app_shortcut_key(val)
        except ValueError:
            continue
    return result


def normalize_ui_lang(value: object, *, strict: bool = False) -> str:
    """言語コードを ja/en/ko/zh-CN/zh-TW に正規化する."""
    raw = str(value or "").strip()
    if not raw:
        if strict:
            raise ValueError(f"Unsupported ui_lang: {value!r}")
        return "ja"
    low = raw.lower().replace("_", "-")
    mapping = {
        "ja": "ja",
        "en": "en",
        "ko": "ko",
        "zh-cn": "zh-CN",
        "zh-sg": "zh-CN",
        "zh-hans": "zh-CN",
        "zh": "zh-CN",
        "zh-tw": "zh-TW",
        "zh-hk": "zh-TW",
        "zh-mo": "zh-TW",
        "zh-hant": "zh-TW",
    }
    if low in mapping:
        return mapping[low]
    prefix = low.split("-", 1)[0]
    if prefix in ("ja", "en", "ko"):
        return prefix
    if strict:
        raise ValueError(
            f"Unsupported ui_lang: {raw!r} (allowed: {', '.join(SUPPORTED_UI_LANGS)})"
        )
    return "ja"


@dataclass
class PluginConfig:
    konoasset_data_dir: str
    plugin_data_dir: str
    watch_dirs: List[str] = field(default_factory=list)
    watch_extensions: List[str] = field(default_factory=lambda: list(DEFAULT_WATCH_EXTENSIONS))
    unity_projects: List[Dict[str, str]] = field(default_factory=list)
    booth_auto_mode: bool = False
    booth_auto_register_purchased: bool = False
    booth_capture_unpurchased: bool = False
    auto_flush_on_exit: bool = True
    allow_write_while_running: bool = False
    ui_theme: str = "light"
    ui_lang: str = "ja"
    ui_lang_auto: bool = True
    host: str = "127.0.0.1"
    port: int = 18321
    share_original: bool = False
    max_backups: int = 30
    watch_interval_sec: float = 5.0
    allowed_origins: List[str] = field(default_factory=list)
    allowed_extension_ids: List[str] = field(default_factory=list)
    api_token: str = ""
    require_auth_token: bool = True
    mcp_enabled: bool = False
    rest_api_enabled: bool = False
    mcp_token: str = ""
    mcp_allow_write: bool = False
    r18_import_enabled: bool = True
    mcp_r18_allow_persistent: bool = False
    mcp_local_full_token_enabled: bool = False
    mcp_local_full_token: str = ""
    mcp_trusted_native_readonly_tools: List[str] = field(default_factory=list)
    sensitive_keywords: List[str] = field(
        default_factory=lambda: [
            "r-18",
            "r18",
            "r-18g",
            "r18g",
            "18禁",
            "nsfw",
            "成人向け",
            "成年向け",
            "erotic",
            "hentai",
            "センシティブ",
        ]
    )
    allow_native_plugins: bool = False
    max_native_plugin_processes: int = 5
    unity_toggle_hotkey_enabled: bool = True
    unity_toggle_hotkey: str = "F9"
    app_shortcuts_enabled: bool = True
    app_shortcut_bindings: Dict[str, str] = field(default_factory=dict)
    bundled_plugins_initialized: bool = False
    bundled_plugins_seeded_ids: List[str] = field(default_factory=list)

    def __post_init__(self) -> None:
        self.ui_lang = normalize_ui_lang(self.ui_lang, strict=False)
        if not isinstance(self.bundled_plugins_seeded_ids, list):
            self.bundled_plugins_seeded_ids = []
        if not isinstance(self.app_shortcut_bindings, dict):
            self.app_shortcut_bindings = {}
        else:
            cleaned: Dict[str, str] = {}
            for k, v in self.app_shortcut_bindings.items():
                if k in DEFAULT_APP_SHORTCUT_BINDINGS and v is not None:
                    try:
                        cleaned[k] = normalize_app_shortcut_key(v)
                    except ValueError:
                        pass
            self.app_shortcut_bindings = cleaned

    @property
    def konoasset_path(self) -> Path:
        return Path(self.konoasset_data_dir)

    @property
    def plugin_path(self) -> Path:
        return Path(self.plugin_data_dir)

    @property
    def library_id(self) -> str:
        return identify(self)

    @property
    def library_path(self) -> Path:
        return self.plugin_path / "libraries" / self.library_id

    @property
    def backups_path(self) -> Path:
        return self.library_path / "backups"

    @property
    def db_path(self) -> Path:
        return self.library_path / "sidecar.sqlite3"

    @classmethod
    def load_or_default(cls, config_file: Path) -> "PluginConfig":
        if config_file.exists():
            raw = json.loads(config_file.read_text(encoding="utf-8"))
            valid_keys = {f.name for f in cls.__dataclass_fields__.values()}
            filtered = {k: v for k, v in raw.items() if k in valid_keys}
            cfg = cls(**filtered)
            if cfg.require_auth_token is not True:
                cfg.require_auth_token = True
                cfg.api_token = ""
                cfg.save(config_file)
            return cfg

        documents = Path.home() / "Documents"
        if os.name == "nt" and "KONOASSET_DATA_DIR" not in os.environ:
            import ctypes
            path = ctypes.create_unicode_buffer(260)
            if ctypes.windll.shell32.SHGetFolderPathW(None, 5, None, 0, path) == 0:
                documents = Path(path.value)
        default_kono = os.environ.get(
            "KONOASSET_DATA_DIR",
            str(documents / "KonoAssetPlus"),
        )
        default_plugin = os.environ.get(
            "KONOASSET_EXT_DATA_DIR",
            str(config_file.parent.resolve()),
        )
        cfg = cls(
            konoasset_data_dir=default_kono,
            plugin_data_dir=default_plugin,
            watch_dirs=[],
            unity_projects=[],
        )
        cfg.save(config_file)
        return cfg

    @synchronized
    def save(self, config_file: Path) -> None:
        config_file.parent.mkdir(parents=True, exist_ok=True)
        tmp = config_file.with_suffix(".tmp")
        tmp.write_text(
            json.dumps(asdict(self), ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        os.replace(tmp, config_file)

    @property
    def environment(self):
        if self.port == 18322:
            return "TEST"
        return "SHARED" if self.share_original else "PLUS"

    def verify_target(self, target: Path) -> None:
        if self.port == 18322:
            expected = Path(os.environ["KONOASSET_TEST_ROOT"]).resolve()
            for item in [*self.watch_dirs, *(p["path"] for p in self.unity_projects)]:
                self.check_test_path(item)
            if target.resolve() != expected / "test_konoasset_data" or self.plugin_path.resolve() != expected / "plugin_data_test":
                raise ValueError("テスト保存先が一致しません")
            return
        prefs = Path(os.environ["LOCALAPPDATA"]) / "dev.konoassets.plus.app" / "preference.json"
        if not prefs.is_file():
            raise ValueError("Plus本体で保存先を設定してから再試行してください")
        raw = json.loads(prefs.read_text(encoding="utf-8"))
        path = Path(raw.get("data", raw).get("dataDirPath", ""))
        if not path.is_absolute() or path.resolve() != target.resolve():
            raise ValueError("本体とブリッジの保存先が一致しません")
        state = prefs.parent / "library-selection.json"
        if state.exists():
            approved = selection()
            if not approved or approved["share_original"] != self.share_original:
                raise ValueError("本体の共有承認・保存先を確認してください")
        original = prefs.parent.parent / "dev.konoasset.app" / "preference.json"
        if self.share_original is True:
            if original.exists() and not state.exists():
                raise ValueError("Plus本体で共有を承認してください")
            return
        if original.exists():
            legacy = json.loads(original.read_text(encoding="utf-8"))
            source = Path(legacy.get("data", legacy).get("dataDirPath", ""))
            if not source.is_absolute() or target.resolve().is_relative_to(source.resolve()):
                raise ValueError("本家との共有設定を確認してください")
        marker = prefs.parent / "private-library.txt"
        if not marker.is_file() or Path(marker.read_text(encoding="utf-8")).resolve() != target.resolve():
            raise ValueError("専用フォルダー以外への書き込みには共有の明示設定が必要です")

    def check_test_path(self, path):
        if self.port == 18322:
            actual = Path(path).resolve()
            if not any(actual.is_relative_to(base.resolve()) for base in (self.plugin_path, self.konoasset_path)):
                raise ValueError("テスト環境外のパスは使用できません")
