  const STORAGE_KEY = "konoassets_plus_settings_v1";
  const LEGACY_THEME_KEY = "konoasset_plus_theme_v3";
  const LEGACY_ACCENT_KEY = "konoassets_plus_accent_theme";
  const MAX_CUSTOM_CSS_CHARS = 65536;
  const MAX_BG_DATA_IMAGE_CHARS = 256 * 1024;

  const DEFAULT_SETTINGS = {
    themeEnabled: true,
    preset: "default",
    accentMode: "skyblue",
    uiLang: "auto",
    bgImageUrl: "",
    bgOpacity: 0.25,
    bgBlur: 6,
    customCss: "",
    onboardingDone: false,
  };

  function sanitizeBgUrl(raw) {
    if (typeof raw !== "string") return null;
    const trimmed = raw.trim();
    if (!trimmed) return "";
    if (
      /^data:image\/(png|jpeg|jpg|webp|gif|avif|bmp);base64,[a-z0-9+/=\s]+$/i.test(trimmed) &&
      trimmed.length <= MAX_BG_DATA_IMAGE_CHARS
    ) {
      return trimmed;
    }
    return null;
  }

  function sanitizeCssImageUrl(rawUrl) {
    const safe = sanitizeBgUrl(rawUrl);
    if (!safe) return "";
    // Escape characters that could break out of CSS url("...")
    return safe
      .replace(/\\/g, "\\\\")
      .replace(/"/g, '\\"')
      .replace(/\(/g, "\\(")
      .replace(/\)/g, "\\)")
      .replace(/[\r\n]/g, "");
  }

  function sanitizeCss(raw) {
    if (typeof raw !== "string") return null;
    if (raw.length > MAX_CUSTOM_CSS_CHARS) return null;
    if (raw.includes("\\")) return null;
    const stripped = raw.replace(/\/\*[\s\S]*?\*\//g, "");
    if (stripped.includes("/*")) return null;
    if (/<\/style|expression\s*\(|javascript\s*:|@import\b|url\s*\(|src\s*\(|-webkit-image-set\s*\(|image-set\s*\(|@font-face\b|@namespace\b/i.test(stripped)) {
      return null;
    }
    return raw;
  }

  function sanitizeUiSettings(raw) {
    const out = Object.assign({}, DEFAULT_SETTINGS);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
    const has = (k) => Object.prototype.hasOwnProperty.call(raw, k);
    if (has("themeEnabled") && typeof raw.themeEnabled === "boolean") {
      out.themeEnabled = raw.themeEnabled;
    }
    if (has("preset") && typeof raw.preset === "string" && Object.prototype.hasOwnProperty.call(PRESETS, raw.preset)) {
      out.preset = raw.preset;
    }
    if (has("accentMode") && (raw.accentMode === "skyblue" || raw.accentMode === "pink")) {
      out.accentMode = raw.accentMode;
    }
    if (has("uiLang") && (raw.uiLang === "auto" || EXTENSION_LANGS.includes(raw.uiLang))) {
      out.uiLang = raw.uiLang;
    }
    if (has("bgImageUrl")) {
      const safeBg = sanitizeBgUrl(raw.bgImageUrl);
      if (safeBg !== null) out.bgImageUrl = safeBg;
    }
    if (has("bgOpacity") && typeof raw.bgOpacity === "number" && Number.isFinite(raw.bgOpacity)) {
      out.bgOpacity = Math.max(0, Math.min(0.8, raw.bgOpacity));
    }
    if (has("bgBlur") && typeof raw.bgBlur === "number" && Number.isFinite(raw.bgBlur)) {
      out.bgBlur = Math.max(0, Math.min(24, Math.round(raw.bgBlur)));
    }
    if (has("customCss")) {
      const safeCss = sanitizeCss(raw.customCss);
      if (safeCss !== null) out.customCss = safeCss;
    }
    if (has("onboardingDone") && typeof raw.onboardingDone === "boolean") {
      out.onboardingDone = raw.onboardingDone;
    }
    return out;
  }

  const DANGEROUS_JSON_KEYS = new Set(["__proto__", "constructor", "prototype"]);
  function safeJsonParse(raw) {
    return JSON.parse(raw, (key, value) => (DANGEROUS_JSON_KEYS.has(key) ? undefined : value));
  }

  function loadSettings() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        return sanitizeUiSettings(safeJsonParse(saved));
      }
      // One-time migration from legacy keys
      const legacyTheme = safeJsonParse(localStorage.getItem(LEGACY_THEME_KEY) || "null");
      const legacyAccent = localStorage.getItem(LEGACY_ACCENT_KEY);
      const merged = sanitizeUiSettings(legacyTheme);
      if (legacyAccent === "pink" || legacyAccent === "skyblue") {
        merged.accentMode = legacyAccent;
      }
      return merged;
    } catch {
      return Object.assign({}, DEFAULT_SETTINGS);
    }
  }

  function saveSettings(s, errorKey = "settingsError") {
    try {
      const safe = sanitizeUiSettings(s);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(safe));
      return true;
    } catch {
      showKpToast(extensionText(errorKey), "error");
      return false;
    }
  }
