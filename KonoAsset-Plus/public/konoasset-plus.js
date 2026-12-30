/* KonoAsset+Plus unified UI module (v1.0.0) */
/* 編集元は plus/ です。変更後に pnpm run bundle:plus で再生成してください。 */
((getBridgeIpc = () => null) => {
  if (window.__KAP_NO_EXT__ || window.__KONOASSET_PLUS_LOADED__ || new URLSearchParams(location.search).has("noext")) return;
  window.__KONOASSET_PLUS_LOADED__ = true;

  // plus/bridge/endpoint.js
  const DEFAULT_BRIDGE_PORT = 18321;
  const RESERVED_TEST_PORT = 18322;
  const MIN_BRIDGE_PORT = 1024;
  const MAX_BRIDGE_PORT = 65535;
  function isBridgePortInRange(p) {
    return Number.isInteger(p) && p >= MIN_BRIDGE_PORT && p <= MAX_BRIDGE_PORT;
  }
  function isValidBridgePort(p) {
    return isBridgePortInRange(p) && p !== RESERVED_TEST_PORT;
  }
  function readInitialBridgePort() {
    const p = Number(window.__KAP_BRIDGE_PORT__);
    if (isValidBridgePort(p)) return p;
    if (typeof window.__KAP_BRIDGE_URL__ === "string") {
      try {
        const parsed = Number(new URL(window.__KAP_BRIDGE_URL__).port);
        if (isValidBridgePort(parsed)) return parsed;
      } catch {}
    }
    return DEFAULT_BRIDGE_PORT;
  }
  // M-06: ポート番号をクロージャ内に保護し、window.__KAP_BRIDGE_PORT__ / URL を読み取り専用化する
  let _bridgePort = readInitialBridgePort();
  try {
    Object.defineProperty(window, "__KAP_BRIDGE_PORT__", {
      get: () => _bridgePort,
      configurable: false,
      enumerable: false,
    });
    Object.defineProperty(window, "__KAP_BRIDGE_URL__", {
      get: getBridgeUrl,
      configurable: false,
      enumerable: false,
    });
  } catch {}
  function getBridgePort() {
    return _bridgePort;
  }
  function getVerifiedBridgeOrigin(candidateOrigin) {
    if (!isValidBridgePort(_bridgePort)) {
      throw new Error("Invalid bridge port");
    }
    const expectedOrigin = `http://127.0.0.1:${_bridgePort}`;
    if (candidateOrigin === undefined || candidateOrigin === null) {
      return expectedOrigin;
    }
    if (typeof candidateOrigin !== "string" || !candidateOrigin) {
      throw new Error("Invalid bridge origin");
    }
    let parsed;
    try {
      parsed = new URL(candidateOrigin);
    } catch {
      throw new Error("Invalid bridge origin");
    }
    const port = Number(parsed.port);
    if (
      parsed.protocol !== "http:" ||
      parsed.hostname !== "127.0.0.1" ||
      !isValidBridgePort(port) ||
      parsed.origin !== expectedOrigin
    ) {
      throw new Error("Invalid bridge origin");
    }
    return expectedOrigin;
  }
  function buildVerifiedBridgeUrl(pathWithQueryAndHash, candidateOrigin) {
    const origin = getVerifiedBridgeOrigin(candidateOrigin);
    if (
      typeof pathWithQueryAndHash !== "string" ||
      !pathWithQueryAndHash.startsWith("/") ||
      pathWithQueryAndHash.startsWith("//") ||
      /[\r\n\0]/.test(pathWithQueryAndHash)
    ) {
      throw new Error("Invalid bridge path");
    }
    const built = new URL(pathWithQueryAndHash, origin);
    if (built.origin !== origin) {
      throw new Error("Invalid bridge origin");
    }
    return built.href;
  }
  function getVerifiedManagedIframeOrigin() {
    const ipc = getBridgeIpc();
    if (ipc && typeof ipc.getVerifiedOrigin === "function") {
      const managed = ipc.getVerifiedOrigin();
      if (typeof managed !== "string" || !managed) return null;
      try {
        return getVerifiedBridgeOrigin(managed);
      } catch {
        return null;
      }
    }
    try {
      return getVerifiedBridgeOrigin();
    } catch {
      return null;
    }
  }
  function setVerifiedBridgeIframeSrc(iframe, pathWithQueryAndHash) {
    if (!iframe) return false;
    const targetOrigin = getVerifiedManagedIframeOrigin();
    if (!targetOrigin) return false;
    try {
      iframe.src = buildVerifiedBridgeUrl(pathWithQueryAndHash, targetOrigin);
      return true;
    } catch {
      return false;
    }
  }
  function postMessageToBridgeIframe(iframe, payload) {
    if (!iframe || !iframe.contentWindow || !iframe.src) return false;
    const targetOrigin = getVerifiedManagedIframeOrigin();
    if (!targetOrigin) return false;
    try {
      if (new URL(iframe.src).origin !== targetOrigin) return false;
    } catch {
      return false;
    }
    iframe.contentWindow.postMessage(payload, targetOrigin);
    return true;
  }
  try {
    Object.defineProperty(window, "__KAP_VERIFY_BRIDGE_ORIGIN__", {
      value: getVerifiedBridgeOrigin,
      writable: false,
      configurable: false,
      enumerable: false,
    });
    Object.defineProperty(window, "__KAP_BUILD_BRIDGE_URL__", {
      value: buildVerifiedBridgeUrl,
      writable: false,
      configurable: false,
      enumerable: false,
    });
  } catch {}
  function getBridgeUrl() {
    return getVerifiedBridgeOrigin();
  }
  let BRIDGE_URL = getBridgeUrl();
  function syncBridgeEndpointFromGlobals(portOverride) {
    if (isValidBridgePort(portOverride)) {
      _bridgePort = portOverride;
    }
    const nextUrl = getBridgeUrl();
    if (nextUrl !== BRIDGE_URL) {
      BRIDGE_URL = nextUrl;
      const f = document.getElementById("kp-iframe");
      if (f && f.dataset.loaded && !setVerifiedBridgeIframeSrc(f, `/?lang=${encodeURIComponent(getActiveUiLang())}`)) {
        f.removeAttribute("src");
        delete f.dataset.loaded;
      }
      const mcpEl = document.getElementById("kp-mcp-endpoint");
      if (mcpEl && /^http:\/\/127\.0\.0\.1:\d+\/mcp$/.test(mcpEl.textContent || "")) mcpEl.textContent = `${BRIDGE_URL}/mcp`;
      const restEl = document.getElementById("kp-mcp-rest-base");
      if (restEl && /^http:\/\/127\.0\.0\.1:\d+\/api\/v1$/.test(restEl.textContent || "")) restEl.textContent = `${BRIDGE_URL}/api/v1`;
      if (typeof modalEl !== "undefined" && modalEl) {
        try { applyExtensionLanguage(loadSettings()); } catch {}
      }
    }
  }
  if (typeof window.addEventListener === "function") {
    window.addEventListener("kap:bridge-url-changed", (ev) => {
      const p = ev && ev.detail && Number(ev.detail.port);
      syncBridgeEndpointFromGlobals(Number.isInteger(p) ? p : undefined);
    });
  }

  async function _bridgeFetch(url, options = {}) {
    syncBridgeEndpointFromGlobals();
    if (new URL(url).origin !== getVerifiedBridgeOrigin()) throw new Error("Invalid bridge destination");
    const ipc = getBridgeIpc();
    if (!ipc || typeof ipc.authorizedFetch !== "function") {
      throw new Error("Bridge IPC unavailable");
    }
    return ipc.authorizedFetch(url, options);
  }
  function requireBridgeIpc(method) {
    const ipc = getBridgeIpc();
    if (!ipc || typeof ipc[method] !== "function") {
      throw new Error(`Dedicated bridge IPC (${method}) unavailable`);
    }
    return ipc;
  }

  // plus/i18n/languages.js
  const EXTENSION_LANGS = Object.freeze(["ja", "en", "ko", "zh-CN", "zh-TW"]);
  function normalizeLang(raw) {
    const low = String(raw || "").trim().toLowerCase().replace(/_/g, "-");
    if (low === "ja" || low.startsWith("ja-")) return "ja";
    if (low === "en" || low.startsWith("en-")) return "en";
    if (low === "ko" || low.startsWith("ko-")) return "ko";
    if (low === "zh-tw" || low === "zh-hk" || low === "zh-mo" || low.startsWith("zh-hant")) return "zh-TW";
    if (low === "zh" || low === "zh-cn" || low === "zh-sg" || low.startsWith("zh-hans")) return "zh-CN";
    return "ja";
  }

  let appLanguage = document.documentElement.lang || navigator.language || "ja";
  function resolveUiLang(s) {
    const pref = (s && s.uiLang) || "auto";
    if (pref !== "auto") return normalizeLang(pref);
    return normalizeLang(appLanguage);
  }

  // plus/theme/presets.js
  const PRESETS = {
    default: { labelKey: "default", css: "" },
    original_pink: { labelKey: "original_pink", css: "" },
    discord: {
      labelKey: "discord",
      css: `
        :root, .dark, .light {
          color-scheme: dark;
          --background: #313338 !important; --foreground: #f2f3f5 !important;
          --card: #2b2d31 !important; --card-foreground: #f2f3f5 !important;
          --popover: #232428 !important; --popover-foreground: #f2f3f5 !important;
          --primary: #5865f2 !important; --primary-foreground: #ffffff !important;
          --secondary: #383a40 !important; --secondary-foreground: #dbdee1 !important;
          --muted: #2b2d31 !important; --muted-foreground: #949ba4 !important;
          --accent: #404249 !important; --accent-foreground: #ffffff !important;
          --border: #3f4147 !important; --input: #1e1f22 !important; --ring: #5865f2 !important;
          --sidebar: #2b2d31 !important; --sidebar-background: #2b2d31 !important;
          --sidebar-foreground: #f2f3f5 !important; --sidebar-border: #3f4147 !important;
        }
        html, body, #root { background-color: #313338 !important; color: #f2f3f5 !important; }
        aside, nav, [data-sidebar], .bg-white, .bg-zinc-50, .bg-neutral-50 {
          background-color: #2b2d31 !important; color: #f2f3f5 !important; border-color: #3f4147 !important;
        }
      `,
    },
    amoled: {
      labelKey: "amoled",
      css: `
        :root, .dark, .light {
          color-scheme: dark;
          --background: #050608 !important; --foreground: #e6edf3 !important;
          --card: #0d1117 !important; --card-foreground: #e6edf3 !important;
          --popover: #0d1117 !important; --popover-foreground: #e6edf3 !important;
          --primary: #06b6d4 !important; --primary-foreground: #021318 !important;
          --secondary: #161b22 !important; --secondary-foreground: #c9d1d9 !important;
          --muted: #11161d !important; --muted-foreground: #8b949e !important;
          --accent: #1c2430 !important; --accent-foreground: #ffffff !important;
          --border: #21262d !important; --ring: #06b6d4 !important;
          --sidebar: #0a0d12 !important; --sidebar-background: #0a0d12 !important;
          --sidebar-foreground: #e6edf3 !important; --sidebar-border: #21262d !important;
        }
        html, body, #root { background-color: #050608 !important; color: #e6edf3 !important; }
        aside, nav, [data-sidebar], .bg-white, .bg-zinc-50, .bg-neutral-50 {
          background-color: #0a0d12 !important; color: #e6edf3 !important; border-color: #21262d !important;
        }
      `,
    },
    sakura_dark: {
      labelKey: "sakura_dark",
      css: `
        :root, .dark, .light {
          color-scheme: dark;
          --background: #1a141b !important; --foreground: #fdf2f8 !important;
          --card: #241b26 !important; --card-foreground: #fdf2f8 !important;
          --popover: #241b26 !important; --popover-foreground: #fdf2f8 !important;
          --primary: #f472b6 !important; --primary-foreground: #1f0d16 !important;
          --secondary: #322436 !important; --secondary-foreground: #fbcfe8 !important;
          --muted: #291e2c !important; --muted-foreground: #c9a7ba !important;
          --accent: #3d2a42 !important; --accent-foreground: #ffffff !important;
          --border: #46304c !important; --ring: #f472b6 !important;
          --sidebar: #211823 !important; --sidebar-background: #211823 !important;
          --sidebar-foreground: #fdf2f8 !important; --sidebar-border: #46304c !important;
        }
        html, body, #root { background-color: #1a141b !important; color: #fdf2f8 !important; }
        aside, nav, [data-sidebar], .bg-white, .bg-zinc-50, .bg-neutral-50 {
          background-color: #211823 !important; color: #fdf2f8 !important; border-color: #46304c !important;
        }
      `,
    },
    sakura_light: {
      labelKey: "sakura_light",
      css: `
        :root, .dark, .light {
          color-scheme: light;
          --background: #fff7fb !important; --foreground: #3b1d2e !important;
          --card: #ffffff !important; --card-foreground: #3b1d2e !important;
          --popover: #ffffff !important; --popover-foreground: #3b1d2e !important;
          --primary: #ec4899 !important; --primary-foreground: #ffffff !important;
          --secondary: #fce7f3 !important; --secondary-foreground: #831843 !important;
          --muted: #fdf2f8 !important; --muted-foreground: #9d5c79 !important;
          --accent: #fbcfe8 !important; --accent-foreground: #500724 !important;
          --border: #f5d0e6 !important; --ring: #ec4899 !important;
          --sidebar: #fdf2f8 !important; --sidebar-background: #fdf2f8 !important;
          --sidebar-foreground: #3b1d2e !important; --sidebar-border: #f5d0e6 !important;
        }
        html, body, #root { background-color: #fff7fb !important; color: #3b1d2e !important; }
        aside, nav, [data-sidebar] {
          background-color: #fdf2f8 !important; color: #3b1d2e !important; border-color: #f5d0e6 !important;
        }
      `,
    },
    cyber: {
      labelKey: "cyber",
      css: `
        :root, .dark, .light {
          color-scheme: dark;
          --background: #0b1020 !important; --foreground: #f1f5f9 !important;
          --card: rgba(18, 26, 48, 0.88) !important; --card-foreground: #f8fafc !important;
          --popover: rgba(15, 22, 42, 0.96) !important; --popover-foreground: #f8fafc !important;
          --primary: #7c3aed !important; --primary-foreground: #ffffff !important;
          --secondary: rgba(34, 46, 82, 0.92) !important; --secondary-foreground: #f1f5f9 !important;
          --muted: rgba(24, 34, 62, 0.88) !important; --muted-foreground: #cbd5e1 !important;
          --accent: rgba(124, 58, 237, 0.36) !important; --accent-foreground: #ffffff !important;
          --border: rgba(168, 85, 247, 0.44) !important; --input: rgba(30, 41, 74, 0.92) !important;
          --ring: #c084fc !important; --sidebar: #0e1428 !important;
          --sidebar-background: #0e1428 !important; --sidebar-foreground: #f1f5f9 !important;
          --sidebar-accent: rgba(124, 58, 237, 0.34) !important; --sidebar-accent-foreground: #ffffff !important;
          --sidebar-border: rgba(168, 85, 247, 0.44) !important;
        }
        html, body, #root {
          background: radial-gradient(circle at top right, #1e1b4b, #090d1a 60%) !important;
          color: #f1f5f9 !important;
        }
        aside, nav, [data-sidebar], .bg-white, .bg-zinc-50, .bg-neutral-50 {
          background-color: rgba(14, 20, 40, 0.94) !important; color: #f1f5f9 !important;
          border-color: rgba(168, 85, 247, 0.44) !important;
        }
        aside button, nav button, [data-sidebar] button, aside a, nav a {
          color: #e2e8f0 !important;
        }
        aside button:hover, nav button:hover, [data-sidebar] button:hover {
          color: #ffffff !important;
        }
        .kp-btn, .kp-tab, .kp-select, .kp-input, .kp-textarea {
          color: #f8fafc !important;
        }
        .kp-btn.primary {
          background-color: #7c3aed !important;
          border-color: #a78bfa !important;
          color: #ffffff !important;
        }
        .kp-btn.primary:hover {
          background-color: #6d28d9 !important;
          color: #ffffff !important;
        }
        .kp-btn:disabled {
          color: #cbd5e1 !important;
          opacity: 0.72 !important;
        }
        .kp-pill.muted {
          color: #e2e8f0 !important;
        }
        .kp-setting-desc, .text-muted-foreground {
          color: #cbd5e1 !important;
        }
      `,
    },
  };

  const SKY_CSS = `
    :root {
      --primary: hsl(199 89% 48%) !important;
      --primary-foreground: hsl(0 0% 100%) !important;
      --ring: hsl(199 89% 48%) !important;
      --chart-1: hsl(199 89% 48%) !important;
      --chart-2: hsl(199 85% 60%) !important;
      --chart-3: hsl(198 90% 72%) !important;
      --chart-4: hsl(204 82% 54%) !important;
      --chart-5: hsl(196 86% 78%) !important;
      --sidebar: hsl(204 65% 97.5%) !important;
      --sidebar-accent: hsl(201 70% 93%) !important;
      --sidebar-border: hsl(202 45% 89%) !important;
      --sidebar-ring: hsl(199 89% 48%) !important;
      --kap-accent: #0ea5e9 !important;
      --kap-accent-hover: #0284c7 !important;
    }
    .dark {
      --primary: hsl(199 92% 52%) !important;
      --primary-foreground: hsl(210 40% 98%) !important;
      --ring: hsl(199 92% 52%) !important;
      --chart-1: hsl(199 92% 52%) !important;
      --chart-2: hsl(199 86% 64%) !important;
      --chart-3: hsl(198 88% 74%) !important;
      --chart-4: hsl(204 80% 58%) !important;
      --chart-5: hsl(196 82% 78%) !important;
      --sidebar: hsl(209 28% 10%) !important;
      --sidebar-accent: hsl(207 28% 17%) !important;
      --sidebar-border: hsl(207 24% 19%) !important;
      --sidebar-ring: hsl(199 92% 52%) !important;
    }
    button.bg-primary, a.bg-primary {
      background-color: var(--primary) !important;
      color: var(--primary-foreground) !important;
    }
    button.bg-primary:hover, a.bg-primary:hover {
      background-color: #0284c7 !important;
    }
  `;

  // plus/settings/storage.js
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

  // plus/i18n/tutorial.js
  const TUTORIAL_FALLBACK_LOCALES = {
    "ja": {
      "tut.stepLabel": "ステップ {current} / {total}",
      "tut.prev": "戻る",
      "tut.next": "次へ",
      "tut.done": "完了",
      "tut.skip": "スキップ",
      "tut.s1.title": "ようこそ＆言語設定",
      "tut.s1.body": "KonoAsset+Plus は本家 KonoAsset の metadata/*.json (v3) を壊さない非破壊方式で拡張機能を提供します。まずは上のドロップダウンから表示言語を選んでください（ダッシュボードにも即時同期されます）。",
      "tut.s2.title": "拡張設定＆ローカルブリッジ確認",
      "tut.s2.body": "「ローカルブリッジ連携」の状態バッジを確認してください。アプリ起動時に自動起動します。未起動のときだけ KonoAsset-Ext\\Start_Bridge.bat を実行してから「状態を再確認」を押してください。",
      "tut.s3.title": "テーマ・カスタムCSS",
      "tut.s3.body": "初期設定は水色アクセントです。プリセットから「本家ピンク（Original Pink）」やダーク系・桜テーマ・カスタムCSS・背景画像をいつでも切り替えられます。",
      "tut.s4.title": "拡張機能ダッシュボードの開き方・見方",
      "tut.s4.body": "「拡張機能ダッシュボード」タブを開くとアプリ内でそのまま操作できます（通常ブラウザから http://127.0.0.1:{port} でも開けます）。上部グループタブから「アセット整理」「コーデ・Unity」「保守・監視」「設定」を切り替えられます。",
      "tut.s5.title": "Web 連携（Chrome / Edge ブラウザ拡張の導入）",
      "tut.s5.body": "BOOTH と自動連携する手順：① 下の「chrome://extensions をコピー」で拡張ページを開き「デベロッパー モード」を ON ②「拡張フォルダのパスをコピー」を押す ③「パッケージ化されていない拡張機能を読み込む」で貼り付けて extension フォルダを選択。導入後は自動で接続を検知します。",
      "tut.s6.title": "BOOTH取り込み設定（所有済みのみ）",
      "tut.s6.body": "ライブラリ・購入履歴・ギフトの無料配布は自動で取り込めます。閲覧しただけの未購入ページは既定では登録されないため、履歴が散らかりません。必要な場合だけトグルをオンにしてください。",
      "tut.s7.title": "アセット整理・自動分別",
      "tut.s7.body": "ダッシュボードの「アセット整理」グループで、カテゴリ自動分別・共通素体タグ付け・関連順ソートが使えます。検索語や基準アバターを選ぶと関連度の高いアイテムから並びます。",
      "tut.s8.title": "コーデ・Unity受け渡し・MCP連携",
      "tut.s8.body": "「コーデ・Unity」で改変セットのクレジット出力と一括送信、「保守・監視」で更新チェック・重複検出・バックアップ復元が行えます。AI 連携（MCP）は左メニュー「プラグイン」最下部の MCP 設定を ON にするだけで利用できます！"
    },
    "en": {
      "tut.stepLabel": "Step {current} / {total}",
      "tut.prev": "Back",
      "tut.next": "Next",
      "tut.done": "Done",
      "tut.skip": "Skip",
      "tut.s1.title": "Welcome & Language",
      "tut.s1.body": "KonoAsset+Plus extends KonoAsset non-destructively without breaking metadata/*.json (v3). Pick your display language above—it syncs immediately with the dashboard.",
      "tut.s2.title": "Settings & Local Bridge",
      "tut.s2.body": "Check the Local Bridge status badge. It auto-starts with the app. Only if stopped, run KonoAsset-Ext\\Start_Bridge.bat and click Refresh Status.",
      "tut.s3.title": "Themes & Custom CSS",
      "tut.s3.body": "The default accent is sky blue. Switch anytime between Original Pink, dark presets, Sakura themes, background images, and custom CSS.",
      "tut.s4.title": "How to Use the Extensions Dashboard",
      "tut.s4.body": "Open the Extensions Dashboard tab right inside the app (or visit http://127.0.0.1:{port} in your browser). Use the top tabs to switch between Assets, Outfits & Unity, Maintenance, and Settings.",
      "tut.s5.title": "Web Sync (Chrome / Edge Extension Setup)",
      "tut.s5.body": "To connect BOOTH: 1) Copy chrome://extensions below, open it, and turn ON Developer mode. 2) Click Copy extension folder path. 3) Click Load unpacked, paste the path, and select the extension folder. Connection is detected automatically once loaded.",
      "tut.s6.title": "BOOTH Capture (Owned Only)",
      "tut.s6.body": "Items from your library, orders, and gifts are captured automatically. Unpurchased pages you only view are skipped by default so your list stays clean.",
      "tut.s7.title": "Organize & Auto-Categorize",
      "tut.s7.body": "Inside the Assets group, use Auto-Categorize, shared-body tagging, and Relevance sorting to bring matching items to the top.",
      "tut.s8.title": "Outfits, Unity Handoff & MCP",
      "tut.s8.body": "Use Outfits & Unity for credits and batch sending, and Maintenance for update checks, duplicate detection, and backups. For AI (MCP), open Plugins in the left menu and enable MCP Server at the bottom!"
    },
    "ko": {
      "tut.stepLabel": "단계 {current} / {total}",
      "tut.prev": "이전",
      "tut.next": "다음",
      "tut.done": "완료",
      "tut.skip": "건너뛰기",
      "tut.s1.title": "환영합니다 & 언어 설정",
      "tut.s1.body": "KonoAsset+Plus는 본가 KonoAsset의 metadata/*.json(v3)을 손상시키지 않는 비파괴 방식으로 동작합니다. 위 드롭다운에서 표시 언어를 선택하면 대시보드에도 즉시 동기화됩니다.",
      "tut.s2.title": "확장 설정 & 로컬 브리지 확인",
      "tut.s2.body": "「로컬 브리지 연결」 상태 배지를 확인하세요. 앱 실행 시 자동 시작됩니다. 중지된 경우에만 KonoAsset-Ext\\Start_Bridge.bat을 실행하고 「상태 다시 확인」을 눌러주세요.",
      "tut.s3.title": "테마 · 커스텀 CSS",
      "tut.s3.body": "기본 강조 색상은 하늘색입니다. 프리셋에서 「본가 핑크(Original Pink)」, 다크, 사쿠라 테마, 배경 이미지, 커스텀 CSS를 언제든 바꿀 수 있습니다.",
      "tut.s4.title": "확장 기능 대시보드 열기 · 사용법",
      "tut.s4.body": "「확장 기능 대시보드」 탭에서 앱 안에서 바로 조작할 수 있습니다(브라우저에서 http://127.0.0.1:{port} 로도 열 수 있습니다). 상단 탭에서 에셋 정리·코디·유지보수·설정을 전환하세요.",
      "tut.s5.title": "웹 연동 (Chrome / Edge 확장 설치 방법)",
      "tut.s5.body": "BOOTH 자동 연동 방법: ① 아래에서 chrome://extensions를 복사해 열고 「개발자 모드」 켜기 ② 「확장 폴더 경로 복사」 클릭 ③ 「압축해제된 확장 프로그램을 로드합니다」에서 경로를 붙여넣어 extension 폴더 선택. 로드 후 연결이 자동 감지됩니다.",
      "tut.s6.title": "BOOTH 수집 설정(보유 항목만)",
      "tut.s6.body": "라이브러리·주문 내역·선물(무료 배포)은 자동으로 가져옵니다. 단순히 열어본 미구매 페이지는 기본적으로 등록되지 않아 목록이 깔끔하게 유지됩니다.",
      "tut.s7.title": "에셋 정리 · 자동 분류",
      "tut.s7.body": "대시보드의 「에셋 정리」 그룹에서 카테고리 자동 분류, 공통 소체 태그, 관련순 정렬을 사용할 수 있습니다.",
      "tut.s8.title": "코디 · Unity 전달 · MCP 연동",
      "tut.s8.body": "「코디·Unity」에서 크레딧 출력과 일괄 전송을, 「유지보수·감시」에서 업데이트 확인·중복 감지·백업 복원을 이용할 수 있습니다. AI(MCP) 연동은 왼쪽 「플러그인」 하단의 MCP 설정을 켜기만 하면 됩니다!"
    },
    "zh-CN": {
      "tut.stepLabel": "步骤 {current} / {total}",
      "tut.prev": "上一步",
      "tut.next": "下一步",
      "tut.done": "完成",
      "tut.skip": "跳过",
      "tut.s1.title": "欢迎与语言设置",
      "tut.s1.body": "KonoAsset+Plus 采用非破坏性方式扩展 KonoAsset，不会损坏 metadata/*.json (v3)。请先在上方选择显示语言，将立即同步到面板。",
      "tut.s2.title": "扩展设置与本地桥接确认",
      "tut.s2.body": "请查看「本地桥接」状态徽章，应用启动时会自动启动。仅当显示未启动时运行 KonoAsset-Ext\\Start_Bridge.bat 再点击「重新检查状态」。",
      "tut.s3.title": "主题与自定义 CSS",
      "tut.s3.body": "默认强调色为天蓝色。可随时切换为「原版粉色」、深色预设、樱花主题、背景图或自定义 CSS。",
      "tut.s4.title": "扩展控制面板的使用方法",
      "tut.s4.body": "切换到「扩展控制面板」标签即可在应用内直接操作（也可在浏览器打开 http://127.0.0.1:{port}）。通过顶部标签切换资产整理、穿搭·Unity、维护监控与设置。",
      "tut.s5.title": "网页联动（Chrome / Edge 浏览器扩展安装）",
      "tut.s5.body": "BOOTH 自动联动步骤：① 点击下方复制 chrome://extensions 打开并开启「开发者模式」② 点击「复制扩展文件夹路径」③ 点击「加载已解压的扩展程序」，粘贴路径并选择 extension 文件夹。加载完成后会自动检测连接状态。",
      "tut.s6.title": "BOOTH 抓取设置（仅已拥有）",
      "tut.s6.body": "已购库、订单记录与赠品会自动抓取。仅浏览的未购买页面默认不会入库，避免清单杂乱；如有需要再开启该开关。",
      "tut.s7.title": "资产整理与自动分类",
      "tut.s7.body": "在面板的「资产整理」分组中，可使用自动分类、共用素体标签以及按相关度排序功能。",
      "tut.s8.title": "穿搭管理、Unity 传递与 MCP 联动",
      "tut.s8.body": "在「穿搭·Unity」中导出署名并批量发送，在「维护·监控」中检查更新、查重与恢复备份。AI（MCP）功能无需另装插件，在左侧「插件」页面底部开启 MCP 服务器即可使用！"
    },
    "zh-TW": {
      "tut.stepLabel": "步驟 {current} / {total}",
      "tut.prev": "上一步",
      "tut.next": "下一步",
      "tut.done": "完成",
      "tut.skip": "略過",
      "tut.s1.title": "歡迎與語言設定",
      "tut.s1.body": "KonoAsset+Plus 採用非破壞性方式擴充 KonoAsset，不會損壞 metadata/*.json (v3)。請先在上方選擇顯示語言，將立即同步至儀表板。",
      "tut.s2.title": "擴充設定與本地橋接確認",
      "tut.s2.body": "請查看「本地橋接」狀態徽章，應用啟動時會自動啟動。僅在顯示未啟動時執行 KonoAsset-Ext\\Start_Bridge.bat 並點擊「重新檢查狀態」。",
      "tut.s3.title": "主題與自訂 CSS",
      "tut.s3.body": "預設強調色為天藍色。可隨時切換為「原版粉色」、深色預設、櫻花主題、背景圖或自訂 CSS。",
      "tut.s4.title": "擴充功能儀表板的開啟與用法",
      "tut.s4.body": "切換到「擴充功能儀表板」分頁即可在應用內直接操作（也能在瀏覽器開啟 http://127.0.0.1:{port}）。透過頂部分頁切換資產整理、穿搭·Unity、維護監控與設定。",
      "tut.s5.title": "網頁連動（Chrome / Edge 瀏覽器擴充安裝）",
      "tut.s5.body": "BOOTH 自動連動步驟：① 點擊下方複製 chrome://extensions 開啟並開啟「開發人員模式」② 點擊「複製擴充資料夾路徑」③ 點擊「載入未封裝項目」，貼上路徑並選擇 extension 資料夾。載入完成後會自動偵測連線狀態。",
      "tut.s6.title": "BOOTH 抓取設定（僅已擁有）",
      "tut.s6.body": "已購庫、訂單記錄與贈品會自動抓取。僅瀏覽的未購買頁面預設不會入庫，避免清單雜亂；有需要再開啟開關。",
      "tut.s7.title": "資產整理與自動分類",
      "tut.s7.body": "在儀表板的「資產整理」群組中，可使用自動分類、共用素體標籤及依相關度排序功能。",
      "tut.s8.title": "穿搭管理、Unity 傳遞與 MCP 連動",
      "tut.s8.body": "在「穿搭·Unity」中匯出署名並批次傳送，在「維護·監控」中檢查更新、查重與還原備份。AI（MCP）功能已內建，在左側「外掛」頁面底部開啟 MCP 伺服器即可使用！"
    }
  };

  const TUTORIAL_STEPS = [
    { key: "s1", modalTab: null, highlight: null, dash: null },
    { key: "s2", modalTab: "settings", highlight: "#kp-st-bridge", expandTo: ".kp-setting-row", dash: null },
    { key: "s3", modalTab: "theme", highlight: "#kp-pane-theme", dash: null },
    { key: "s4", modalTab: "dashboard", highlight: "#kp-pane-dashboard", dash: null },
    { key: "s5", modalTab: "settings", highlight: "#kp-browser-ext-card", dash: null },
    { key: "s6", modalTab: "settings", highlight: "#kp-tg-unpurchased", expandTo: ".kp-setting-row", dash: null },
    { key: "s7", modalTab: "dashboard", highlight: "#kp-pane-dashboard", dash: { group: "assets", tab: "organize", highlight: "#sort-mode" } },
    { key: "s8", modalTab: "dashboard", highlight: "#kp-pane-dashboard", dash: { group: "outfit_unity", tab: "outfits", highlight: ".group-tab[data-group='outfit_unity']" } },
  ];

  // plus/i18n/plugins.js
  const PLUGIN_FALLBACK_LOCALES = {
    "ja": {
      "plugin.navLabel": "プラグイン",
      "plugin.tabTitle": "プラグイン",
      "plugin.rescan": "再スキャン",
      "plugin.openFolder": "フォルダを開く",
      "plugin.enabledCount": "有効: {count} 件",
      "plugin.bridgeOffline": "ローカルブリッジ（127.0.0.1:{port}）に未接続です。Start_Bridge.bat を起動してから「再スキャン」を押してください。",
      "plugin.empty": "プラグインが見つかりません。「フォルダを開く」から plugins/ フォルダに配置して「再スキャン」を押してください。",
      "plugin.folderLabel": "プラグイン配置先:",
      "plugin.authorPrefix": "作者:",
      "plugin.errorBadge": "エラー",
      "plugin.errorDetails": "エラー詳細",
      "plugin.openSettings": "設定を開く",
      "plugin.closeSettings": "閉じる",
      "plugin.reloadHint": "オン／オフの変更は再読み込みで完全に反映されます。",
      "plugin.enabledToast": "{name} を有効にしました（再読み込みで反映）",
      "plugin.disabledToast": "{name} を無効にしました（再読み込みで反映）",
      "plugin.rescanDone": "再スキャン完了（検出: {total} 件 / 有効: {enabled} 件）",
      "plugin.openFolderFailed": "フォルダを開けませんでした: {error}",
      "plugin.loadFailed": "読み込み失敗: {error}",
      "plugin.installZip": "ZIPから導入",
      "plugin.installFolder": "フォルダから導入",
      "plugin.uninstall": "アンインストール",
      "plugin.openPluginFolder": "フォルダ",
      "plugin.overwriteConfirm": "プラグイン「{name}」は既に導入されています。上書き更新しますか？",
      "plugin.uninstallConfirm": "プラグイン「{name}」を削除しますか？（保存データは保持されます）",
      "plugin.uninstallTitle": "プラグインの削除方法を選択",
      "plugin.uninstallKeepBtn": "本体のみ削除（登録データ保持）",
      "plugin.uninstallPurgeBtn": "データごと完全削除",
      "plugin.uninstallDone": "{name} をアンインストールしました（登録データは保持）",
      "plugin.uninstallPurgedDone": "{name} と保存データを完全削除しました",
      "plugin.bundledTitle": "公式プラグインまとめセット（初期同梱パック）",
      "plugin.bundledInstallAll": "すべて導入 / 更新",
      "plugin.orphanedTitle": "本体削除済みの保存データ（残存データ）",
      "plugin.installDone": "{name} を導入しました（初期状態はオフ）",
      "plugin.installDoneLowTrust": "{name} を導入しました（初期状態はオフ・作者名またはGitHub/BOOTHリンク未記載のため信頼性低め扱い）",
      "plugin.installFailed": "導入に失敗しました: {error}",
      "plugin.permDesc.theme": "配色の変更",
      "plugin.permDesc.ui:settings": "設定パネルを登録します",
      "plugin.permDesc.toast": "トースト通知を表示します",
      "plugin.permDesc.i18n": "表示言語を読み取ります",
      "plugin.permDesc.storage": "プラグイン専用データを保存します",
      "plugin.permDesc.assets:read": "登録アセットの一覧を読み取ります（変更はしません）",
      "plugin.permDesc.outfits:read": "コーデ・クレジット情報を読み取ります",
      "plugin.permDesc.mcp:tools": "本体 MCP ハブへ独自ツールを登録します",
      "plugin.permDesc.assets:write": "アセットのタグやメモ等を更新します",
      "plugin.permDesc.backend:process": "PC 上でローカルプログラムを実行します（高リスク）",
      "plugin.permDesc.mcp:server": "独自 MCP サーバーを起動して本体へ統合します（高リスク）",
      "plugin.permDesc.network:local": "ローカルホスト（127.0.0.1）との通信を行います",
      "plugin.copyAiGuide": "開発者向けガイドをコピー",
      "plugin.copyAiGuideDone": "プラグイン開発者向けガイドをクリップボードにコピーしました",
      "plugin.copyAiGuideFailed": "クリップボードへのコピーに失敗しました",
      "plugin.authorUnknown": "作者不明",
      "plugin.provenanceOfficial": "公式",
      "plugin.provenanceLowTrust": "信頼性低め",
      "plugin.provenanceMissingAuthor": "作者名なし",
      "plugin.provenanceMissingHomepage": "配布元リンクなし",
      "plugin.provenanceNonStandardSource": "GitHub/BOOTH以外の配布元",
      "plugin.provenanceLowTrustHint": "信頼性低め（{reasons}）: 導入・有効化前に中身を確認してください",
      "plugin.sourceLinkGithub": "配布元 (GitHub)",
      "plugin.sourceLinkBooth": "配布元 (BOOTH)",
      "plugin.sourceLinkWeb": "配布元リンク",
      "plugin.riskLow": "低リスク",
      "plugin.riskMedium": "中リスク",
      "plugin.riskHigh": "高リスク",
      "plugin.riskCritical": "最高リスク",
      "plugin.trustSandbox": "Sandbox",
      "plugin.trustNativeRunning": "Native 稼働中",
      "plugin.trustNativeApproved": "Native 許可済",
      "plugin.trustNativeUnapproved": "Native 未許可",
      "plugin.trustNativeTampered": "変更検知・要再許可",
      "plugin.trustNativeDisabled": "Native 全体OFF",
      "plugin.stopProcess": "強制停止",
      "plugin.viewLogs": "ログ",
      "plugin.approveBtn": "許可して有効化",
      "plugin.mcpTitle": "MCP サーバーハブ（ローカル限定）",
      "plugin.mcpDesc": "127.0.0.1 専用＋Bearer 認証で AI クライアント（Claude / Gemini / Cursor 等）へツールを公開します。",
      "plugin.nativePolicyTitle": "上級者向け：ネイティブプラグイン実行を許可",
      "plugin.nativePolicyDesc": "独自 MCP サーバーやローカルプログラムを持つプラグインの導入・起動を許可します（各プラグインごとに個別許可と SHA-256 改ざん検知が働きます）。",
      "plugin.nativePolicyConfirm": "ネイティブプラグインはあなたの PC 上でプログラムを実行します。\n信頼できる開発者のプラグインのみ許可してください。\n\n上級者向けネイティブプラグイン枠を有効にしますか？",
      "plugin.nativeDisabledToast": "先に上部の「ネイティブプラグイン実行を許可」をオンにしてください。",
      "plugin.stoppedToast": "{name} のプロセスを停止しました",
      "plugin.approvedToast": "{name} を許可して起動しました",
      "plugin.sidebarHeading": "有効なプラグイン",
      "plugin.moveUp": "上へ移動",
      "plugin.moveDown": "下へ移動",
      "plugin.dragToReorder": "ドラッグで並び替え",
      "plugin.noPanelHint": "このプラグインには専用の設定パネルがありません（有効化すると自動で反映されます）。",
      "plugin.backToList": "一覧へ戻る",
      "plugin.openItem": "開く",
      "plugin.statusEnabled": "有効",
      "plugin.statusDisabled": "無効"
    },
    "en": {
      "plugin.navLabel": "Plugins",
      "plugin.tabTitle": "Plugins",
      "plugin.rescan": "Rescan",
      "plugin.openFolder": "Open Folder",
      "plugin.enabledCount": "Enabled: {count}",
      "plugin.bridgeOffline": "Local bridge (127.0.0.1:{port}) is offline. Start Start_Bridge.bat and click Rescan.",
      "plugin.empty": "No plugins found. Click Open Folder to place plugins in plugins/, then click Rescan.",
      "plugin.folderLabel": "Plugins directory:",
      "plugin.authorPrefix": "Author:",
      "plugin.errorBadge": "Error",
      "plugin.errorDetails": "Error Details",
      "plugin.openSettings": "Settings",
      "plugin.closeSettings": "Close",
      "plugin.reloadHint": "Toggle changes take full effect after reloading.",
      "plugin.enabledToast": "Enabled {name} (reload to fully apply)",
      "plugin.disabledToast": "Disabled {name} (reload to fully apply)",
      "plugin.rescanDone": "Rescan complete ({total} found / {enabled} enabled)",
      "plugin.openFolderFailed": "Failed to open folder: {error}",
      "plugin.loadFailed": "Load failed: {error}",
      "plugin.installZip": "Install ZIP",
      "plugin.installFolder": "Install Folder",
      "plugin.uninstall": "Uninstall",
      "plugin.openPluginFolder": "Folder",
      "plugin.overwriteConfirm": "Plugin \"{name}\" is already installed. Overwrite it?",
      "plugin.uninstallConfirm": "Uninstall plugin \"{name}\"? (Stored data will be kept)",
      "plugin.installDone": "Installed {name} (disabled by default)",
      "plugin.installDoneLowTrust": "Installed {name} (disabled by default; marked low trust because author or GitHub/BOOTH link is missing)",
      "plugin.installFailed": "Install failed: {error}",
      "plugin.uninstallDone": "Uninstalled {name}",
      "plugin.permDesc.theme": "Change colors",
      "plugin.permDesc.ui:settings": "Registers a settings panel",
      "plugin.permDesc.toast": "Shows toast notifications",
      "plugin.permDesc.i18n": "Reads the active UI language",
      "plugin.permDesc.storage": "Stores isolated plugin data",
      "plugin.permDesc.assets:read": "Reads registered asset list (read-only)",
      "plugin.permDesc.outfits:read": "Reads saved outfits and credits",
      "plugin.permDesc.mcp:tools": "Registers tools on the built-in MCP hub",
      "plugin.permDesc.assets:write": "Updates asset tags and notes",
      "plugin.permDesc.backend:process": "Runs a local program on your PC (high risk)",
      "plugin.permDesc.mcp:server": "Runs a custom MCP server connected to the host (high risk)",
      "plugin.permDesc.network:local": "Communicates with localhost (127.0.0.1)",
      "plugin.copyAiGuide": "Copy Developer Guide",
      "plugin.copyAiGuideDone": "Copied plugin developer guide to clipboard",
      "plugin.copyAiGuideFailed": "Failed to copy to clipboard",
      "plugin.authorUnknown": "Unknown author",
      "plugin.provenanceOfficial": "Official",
      "plugin.provenanceLowTrust": "Low trust",
      "plugin.provenanceMissingAuthor": "No author",
      "plugin.provenanceMissingHomepage": "No source link",
      "plugin.provenanceNonStandardSource": "Non-GitHub/BOOTH link",
      "plugin.provenanceLowTrustHint": "Low trust ({reasons}): verify source before enabling",
      "plugin.sourceLinkGithub": "Source (GitHub)",
      "plugin.sourceLinkBooth": "Source (BOOTH)",
      "plugin.sourceLinkWeb": "Source link",
      "plugin.riskLow": "Low risk",
      "plugin.riskMedium": "Medium risk",
      "plugin.riskHigh": "High risk",
      "plugin.riskCritical": "Critical risk",
      "plugin.trustSandbox": "Sandbox",
      "plugin.trustNativeRunning": "Native Running",
      "plugin.trustNativeApproved": "Native Approved",
      "plugin.trustNativeUnapproved": "Native Unapproved",
      "plugin.trustNativeTampered": "Changed - Re-approve",
      "plugin.trustNativeDisabled": "Native Policy OFF",
      "plugin.stopProcess": "Stop",
      "plugin.viewLogs": "Logs",
      "plugin.approveBtn": "Approve & Enable",
      "plugin.mcpTitle": "MCP Server Hub (Localhost Only)",
      "plugin.mcpDesc": "Exposes KonoAsset tools to AI clients (Claude / Gemini / Cursor) over 127.0.0.1 with Bearer auth.",
      "plugin.nativePolicyTitle": "Advanced: Allow Native Plugins",
      "plugin.nativePolicyDesc": "Allows installing and running plugins with local processes or custom MCP servers (each requires explicit approval + SHA-256 verification).",
      "plugin.nativePolicyConfirm": "Native plugins execute local programs on your PC.\nOnly approve plugins from developers you trust.\n\nEnable native plugin support?",
      "plugin.nativeDisabledToast": "Enable 'Allow Native Plugins' above before activating native plugins.",
      "plugin.stoppedToast": "Stopped process for {name}",
      "plugin.approvedToast": "Approved and started {name}",
      "plugin.sidebarHeading": "Active Plugins",
      "plugin.moveUp": "Move up",
      "plugin.moveDown": "Move down",
      "plugin.dragToReorder": "Drag to reorder",
      "plugin.noPanelHint": "This plugin has no dedicated settings panel (it applies automatically while enabled).",
      "plugin.backToList": "Back to list",
      "plugin.openItem": "Open",
      "plugin.statusEnabled": "Enabled",
      "plugin.statusDisabled": "Disabled"
    },
    "ko": {
      "plugin.navLabel": "플러그인",
      "plugin.tabTitle": "플러그인",
      "plugin.rescan": "다시 스캔",
      "plugin.openFolder": "폴더 열기",
      "plugin.enabledCount": "활성: {count}개",
      "plugin.bridgeOffline": "로컬 브리지(127.0.0.1:{port})에 연결되지 않았습니다. Start_Bridge.bat 실행 후 다시 스캔하세요.",
      "plugin.empty": "플러그인이 없습니다. 폴더 열기로 plugins/에 추가한 뒤 다시 스캔을 누르세요.",
      "plugin.folderLabel": "플러그인 경로:",
      "plugin.authorPrefix": "제작:",
      "plugin.errorBadge": "오류",
      "plugin.errorDetails": "오류 상세",
      "plugin.openSettings": "설정 열기",
      "plugin.closeSettings": "닫기",
      "plugin.reloadHint": "켜기/끄기 변경은 새로고침 후 완전히 적용됩니다.",
      "plugin.enabledToast": "{name} 활성화됨 (새로고침 후 적용)",
      "plugin.disabledToast": "{name} 비활성화됨 (새로고침 후 적용)",
      "plugin.rescanDone": "스캔 완료 (감지: {total}개 / 활성: {enabled}개)",
      "plugin.openFolderFailed": "폴더를 열 수 없습니다: {error}",
      "plugin.loadFailed": "로드 실패: {error}",
      "plugin.installZip": "ZIP에서 설치",
      "plugin.installFolder": "폴더에서 설치",
      "plugin.uninstall": "제거",
      "plugin.openPluginFolder": "폴더",
      "plugin.overwriteConfirm": "플러그인 \"{name}\"이(가) 이미 설치되어 있습니다. 덮어쓰시겠습니까?",
      "plugin.uninstallConfirm": "플러그인 \"{name}\"을(를) 제거하시겠습니까? (저장 데이터는 유지됨)",
      "plugin.installDone": "{name} 설치 완료 (기본 비활성화)",
      "plugin.installDoneLowTrust": "{name} 설치 완료 (기본 비활성화 · 제작자 또는 GitHub/BOOTH 링크 없음으로 낮은 신뢰 표시)",
      "plugin.installFailed": "설치 실패: {error}",
      "plugin.uninstallDone": "{name} 제거 완료",
      "plugin.permDesc.theme": "색상 변경",
      "plugin.permDesc.ui:settings": "설정 패널을 등록합니다",
      "plugin.permDesc.toast": "토스트 알림을 표시합니다",
      "plugin.permDesc.i18n": "표시 언어를 읽습니다",
      "plugin.permDesc.storage": "플러그인 전용 데이터를 저장합니다",
      "plugin.permDesc.assets:read": "등록된 에셋 목록을 읽습니다 (변경 없음)",
      "plugin.permDesc.assets:write": "에셋의 태그 및 메모를 업데이트합니다",
      "plugin.copyAiGuide": "개발자 가이드 복사",
      "plugin.copyAiGuideDone": "플러그인 개발자 가이드를 클립보드에 복사했습니다",
      "plugin.copyAiGuideFailed": "클립보드 복사에 실패했습니다",
      "plugin.authorUnknown": "제작자 불명",
      "plugin.provenanceOfficial": "공식",
      "plugin.provenanceLowTrust": "낮은 신뢰",
      "plugin.provenanceMissingAuthor": "제작자 없음",
      "plugin.provenanceMissingHomepage": "배포 링크 없음",
      "plugin.provenanceNonStandardSource": "GitHub/BOOTH 외 링크",
      "plugin.provenanceLowTrustHint": "낮은 신뢰 ({reasons}): 활성화 전 출처를 확인하세요",
      "plugin.sourceLinkGithub": "배포처 (GitHub)",
      "plugin.sourceLinkBooth": "배포처 (BOOTH)",
      "plugin.sourceLinkWeb": "배포처 링크",
      "plugin.riskLow": "낮은 위험",
      "plugin.riskMedium": "중간 위험",
      "plugin.sidebarHeading": "활성 플러그인",
      "plugin.moveUp": "위로 이동",
      "plugin.moveDown": "아래로 이동",
      "plugin.dragToReorder": "드래그하여 순서 변경",
      "plugin.noPanelHint": "이 플러그인에는 전용 설정 패널이 없습니다(활성화 시 자동 적용).",
      "plugin.backToList": "목록으로",
      "plugin.openItem": "열기",
      "plugin.statusEnabled": "활성",
      "plugin.statusDisabled": "비활성"
    },
    "zh-CN": {
      "plugin.navLabel": "插件",
      "plugin.tabTitle": "插件",
      "plugin.rescan": "重新扫描",
      "plugin.openFolder": "打开文件夹",
      "plugin.enabledCount": "已启用: {count}",
      "plugin.bridgeOffline": "本地桥接（127.0.0.1:{port}）未连接。请先运行 Start_Bridge.bat 后点击重新扫描。",
      "plugin.empty": "未检测到插件。请点击打开文件夹将插件放入 plugins/ 目录，然后点击重新扫描。",
      "plugin.folderLabel": "插件目录:",
      "plugin.authorPrefix": "作者:",
      "plugin.errorBadge": "错误",
      "plugin.errorDetails": "错误详情",
      "plugin.openSettings": "打开设置",
      "plugin.closeSettings": "关闭",
      "plugin.reloadHint": "开关更改将在重新加载后完全生效。",
      "plugin.enabledToast": "已启用 {name}（重新加载后生效）",
      "plugin.disabledToast": "已禁用 {name}（重新加载后生效）",
      "plugin.rescanDone": "扫描完成（发现: {total} / 启用: {enabled}）",
      "plugin.openFolderFailed": "无法打开文件夹: {error}",
      "plugin.loadFailed": "加载失败: {error}",
      "plugin.installZip": "从ZIP安装",
      "plugin.installFolder": "从文件夹安装",
      "plugin.uninstall": "卸载",
      "plugin.openPluginFolder": "文件夹",
      "plugin.overwriteConfirm": "插件“{name}”已安装。是否覆盖更新？",
      "plugin.uninstallConfirm": "确定要卸载插件“{name}”吗？（将保留存储数据）",
      "plugin.installDone": "已安装 {name}（默认禁用）",
      "plugin.installDoneLowTrust": "已安装 {name}（默认禁用；缺少作者或 GitHub/BOOTH 链接，已标记为低可信度）",
      "plugin.installFailed": "安装失败: {error}",
      "plugin.uninstallDone": "已卸载 {name}",
      "plugin.permDesc.theme": "更改颜色",
      "plugin.permDesc.ui:settings": "注册设置面板",
      "plugin.permDesc.toast": "显示通知提示",
      "plugin.permDesc.i18n": "读取当前界面语言",
      "plugin.permDesc.storage": "保存插件独立数据",
      "plugin.permDesc.assets:read": "读取已注册资产列表（不会修改）",
      "plugin.permDesc.assets:write": "更新资产的标签和备注等",
      "plugin.copyAiGuide": "复制开发者指南",
      "plugin.copyAiGuideDone": "已将插件开发者指南复制到剪贴板",
      "plugin.copyAiGuideFailed": "复制到剪贴板失败",
      "plugin.authorUnknown": "作者未知",
      "plugin.provenanceOfficial": "官方",
      "plugin.provenanceLowTrust": "低可信度",
      "plugin.provenanceMissingAuthor": "无作者名",
      "plugin.provenanceMissingHomepage": "无发布链接",
      "plugin.provenanceNonStandardSource": "非 GitHub/BOOTH 链接",
      "plugin.provenanceLowTrustHint": "低可信度（{reasons}）：启用前请确认来源",
      "plugin.sourceLinkGithub": "发布页 (GitHub)",
      "plugin.sourceLinkBooth": "发布页 (BOOTH)",
      "plugin.sourceLinkWeb": "发布链接",
      "plugin.riskLow": "低风险",
      "plugin.riskMedium": "中风险",
      "plugin.sidebarHeading": "已启用插件",
      "plugin.moveUp": "上移",
      "plugin.moveDown": "下移",
      "plugin.dragToReorder": "拖动排序",
      "plugin.noPanelHint": "此插件没有专用设置面板（启用后会自动生效）。",
      "plugin.backToList": "返回列表",
      "plugin.openItem": "打开",
      "plugin.statusEnabled": "已启用",
      "plugin.statusDisabled": "已禁用"
    },
    "zh-TW": {
      "plugin.navLabel": "外掛",
      "plugin.tabTitle": "外掛",
      "plugin.rescan": "重新掃描",
      "plugin.openFolder": "開啟資料夾",
      "plugin.enabledCount": "已啟用: {count}",
      "plugin.bridgeOffline": "本機橋接（127.0.0.1:{port}）未連線。請先執行 Start_Bridge.bat 後點擊重新掃描。",
      "plugin.empty": "找不到外掛。請點擊開啟資料夾將外掛放入 plugins/ 目錄，然後點擊重新掃描。",
      "plugin.folderLabel": "外掛目錄:",
      "plugin.authorPrefix": "作者:",
      "plugin.errorBadge": "錯誤",
      "plugin.errorDetails": "錯誤詳情",
      "plugin.openSettings": "開啟設定",
      "plugin.closeSettings": "關閉",
      "plugin.reloadHint": "開關變更將於重新載入後完全生效。",
      "plugin.enabledToast": "已啟用 {name}（重新載入後生效）",
      "plugin.disabledToast": "已停用 {name}（重新載入後生效）",
      "plugin.rescanDone": "掃描完成（偵測: {total} / 啟用: {enabled}）",
      "plugin.openFolderFailed": "無法開啟資料夾: {error}",
      "plugin.loadFailed": "載入失敗: {error}",
      "plugin.installZip": "從ZIP安裝",
      "plugin.installFolder": "從資料夾安裝",
      "plugin.uninstall": "解除安裝",
      "plugin.openPluginFolder": "資料夾",
      "plugin.overwriteConfirm": "外掛「{name}」已安裝。是否覆寫更新？",
      "plugin.uninstallConfirm": "確定要解除安裝外掛「{name}」嗎？（將保留儲存資料）",
      "plugin.installDone": "已安裝 {name}（預設停用）",
      "plugin.installDoneLowTrust": "已安裝 {name}（預設停用；缺少作者或 GitHub/BOOTH 連結，已標記為低可信度）",
      "plugin.installFailed": "安裝失敗: {error}",
      "plugin.uninstallDone": "已解除安裝 {name}",
      "plugin.permDesc.theme": "變更色彩",
      "plugin.permDesc.ui:settings": "註冊設定面板",
      "plugin.permDesc.toast": "顯示通知提示",
      "plugin.permDesc.i18n": "讀取目前介面語言",
      "plugin.permDesc.storage": "儲存外掛獨立資料",
      "plugin.permDesc.assets:read": "讀取已註冊資產清單（不會修改）",
      "plugin.permDesc.assets:write": "更新資產的標籤和備註等",
      "plugin.copyAiGuide": "複製開發者指南",
      "plugin.copyAiGuideDone": "已將外掛開發者指南複製到剪貼簿",
      "plugin.copyAiGuideFailed": "複製到剪貼簿失敗",
      "plugin.authorUnknown": "作者未知",
      "plugin.provenanceOfficial": "官方",
      "plugin.provenanceLowTrust": "低可信度",
      "plugin.provenanceMissingAuthor": "無作者名",
      "plugin.provenanceMissingHomepage": "無發布連結",
      "plugin.provenanceNonStandardSource": "非 GitHub/BOOTH 連結",
      "plugin.provenanceLowTrustHint": "低可信度（{reasons}）：啟用前請確認來源",
      "plugin.sourceLinkGithub": "發布頁 (GitHub)",
      "plugin.sourceLinkBooth": "發布頁 (BOOTH)",
      "plugin.sourceLinkWeb": "發布連結",
      "plugin.riskLow": "低風險",
      "plugin.riskMedium": "中風險",
      "plugin.sidebarHeading": "已啟用外掛",
      "plugin.moveUp": "上移",
      "plugin.moveDown": "下移",
      "plugin.dragToReorder": "拖曳排序",
      "plugin.noPanelHint": "此外掛沒有專用設定面板（啟用後會自動套用）。",
      "plugin.backToList": "返回清單",
      "plugin.openItem": "開啟",
      "plugin.statusEnabled": "已啟用",
      "plugin.statusDisabled": "已停用"
    }
  };

  // plus/i18n/plugin-extras.js
  const PLUGIN_EXTRA_LOCALES = {
    ja: {
      "plugin.bundledPackDesc": "本家アップデート互換性を守るため、便利機能を独立した公式プラグインとして同梱しています。",
      "plugin.orphanedDesc": "本体を削除しても保持されている登録数値・メモ・設定データです。再導入すると自動で引き継がれ、不要ならここから完全削除できます。",
      "plugin.orphanedCount": "{count} 項目",
      "plugin.orphanedPurgeBtn": "残存データを完全削除",
      "plugin.orphanedPurgeDone": "「{id}」の残存データを完全削除しました",
      "plugin.orphanedPurgeFailed": "削除失敗: {error}",
      "bridge.cardTitle": "ローカルブリッジ API（ブラウザ拡張連携）",
      "bridge.cardDesc": "Chrome / Edge 拡張（KonoAsset-Ext）との連携用 X-KonoAsset-Token です。下の MCP / 外部 REST API 用 Bearer トークンとは別系統です。",
      "bridge.urlLabel": "接続先 URL",
      "bridge.tokenLabel": "API トークン",
      "bridge.showBtn": "表示",
      "bridge.hideBtn": "隠す",
      "bridge.copyBtn": "トークンコピー",
      "bridge.copyUrlBtn": "URLコピー",
      "bridge.refreshBtn": "再取得",
      "bridge.statusChecking": "確認中...",
      "bridge.statusOnline": "稼働中",
      "bridge.statusOffline": "未接続",
      "bridge.tokenEmpty": "（未取得）",
      "bridge.copiedToast": "ローカルブリッジ API トークンをコピーしました",
      "bridge.copiedUrlToast": "ローカルブリッジ URL をコピーしました",
      "bridge.refreshedToast": "ローカルブリッジ API トークンを更新しました",
      "bridge.offlineToast": "ローカルブリッジに接続できませんでした",
      "bridge.guide": "このトークンをブラウザ拡張ポップアップの「API Token」欄に貼り付けてください。",
      "mcp.sectionSummary": "MCP サーバー・外部 REST API・ネイティブプラグイン設定",
      "mcp.summaryMcp": "MCP: {state}",
      "mcp.summaryApi": "API: {state}",
      "mcp.summaryNative": "ネイティブ: {state}",
      "mcp.restTitle": "外部 REST API（/api/v1/*）",
      "mcp.restDesc": "自作ツール・スクリプト・外部連携用のローカル限定 HTTP API を個別制御します（Bearer 認証必須）。",
      "mcp.r18ManualTitle": "手動モード時の R-18 自動取り込み（既定 ON）",
      "mcp.r18ManualDesc": "MCP/API を接続していない通常の個人利用で R-18 アセットを取り込めるようにします（R-18 ボックスへ隔離管理）。",
      "mcp.copyTokenBtn": "トークンコピー",
      "mcp.copyHttpJsonBtn": "HTTP JSONコピー",
      "mcp.copyStdioJsonBtn": "stdio JSONコピー",
      "mcp.copyRestCurlBtn": "REST curlコピー",
      "mcp.copyOpenApiBtn": "OpenAPI JSONコピー",
      "mcp.copyAiPromptBtn": "AI連携プロンプトコピー",
      "mcp.testApiBtn": "API疎通テスト",
      "mcp.rotateTokenBtn": "トークン再発行",
      "mcp.killSwitchBtn": "緊急全停止",
      "mcp.r18AccessTitle": "AI/API への R-18 アクセス許可",
      "mcp.r18BadgeManual": "手動モード: R-18取り込み ON",
      "mcp.r18BadgeSafe": "AI/APIからR-18遮断中（安全）",
      "mcp.r18BadgeSession": "今回だけ許可（再起動でリセット）",
      "mcp.r18BadgePersistent": "永続許可（設定保存済・ローカルLLM用）",
      "mcp.r18HintSafe": "MCP/API有効時は安全のためR-18ボックスおよびR-18検知品は自動遮断され、ローカルファイル名・PSD等の中身も一切露出されません。",
      "mcp.r18HintSession": "一時許可中です。アプリ再起動またはMCP/APIの再切替で自動的に安全な遮断状態へリセットされます。",
      "mcp.r18HintPersistent": "永続設定が保存されています。クラウドAIへ接続する場合は必ずOFFへ戻してください（ファイル名・PSD中身は常に非露出）。",
      "mcp.allowWriteTitle": "ローカル完結ダウンロード自動登録を許可（書き込み）",
      "mcp.allowWriteDesc": "AIにファイル名やWeb検索をさせず、ローカル側だけでDL履歴から登録します（Safe時はR-18を自動保留）。",
      "mcp.localTokenTitle": "ローカルLLM専用 フルアクセス・トークン（2トークン分離）",
      "mcp.localTokenDesc": "通常トークン（クラウドAI用）をR-18遮断のまま保ちつつ、ローカルLLM（Ollama/LM Studio等）だけR-18を許可します。",
      "mcp.localTokenCopyBtn": "トークンコピー",
      "mcp.localTokenCopyHttpBtn": "ローカルLLM用JSONコピー",
      "mcp.localTokenCopyRestBtn": "ローカルcurlコピー",
      "mcp.localTokenRotateBtn": "再発行",
      "mcp.r18KeywordsTitle": "R-18 自動検知キーワード（カンマ区切り）",
      "mcp.r18KeywordsSaveBtn": "キーワード保存",
      "mcp.originsTitle": "外部 Web ツール許可オリジン（CORS allowed_origins・1行1件）",
      "mcp.originsDesc": "ブラウザ上の自作ツール等から REST API を呼ぶ場合のみ追加してください（例: http://localhost:3000）。",
      "mcp.originsSaveBtn": "オリジン保存",
      "mcp.restEndpointsTitle": "公開中の REST API エンドポイント:",
      "mcp.toolsTitle": "公開中の MCP ツール:",
      "mcp.auditTitle": "外部 MCP / API アクセス監査ログ",
      "mcp.auditRefreshBtn": "更新",
      "mcp.auditClearBtn": "クリア",
      "mcp.auditSummary": "直近 {count} 件（うち R-18 遮断: {blocked} 件）",
      "mcp.auditEmpty": "まだ外部 MCP / REST API のアクセス履歴はありません。",
      "mcp.auditR18Blocked": "R-18遮断",
      "mcp.auditR18Allowed": "R-18許可",
      "mcp.nativeRunning": "ON ({count} 稼働中)",
      "mcp.enabledToast": "MCP サーバーを有効にしました",
      "mcp.disabledToast": "MCP サーバーを停止しました",
      "mcp.copiedHttpToast": "Streamable HTTP 設定JSONをコピーしました",
      "mcp.copiedStdioToast": "stdio ブリッジ設定JSONをコピーしました",
      "mcp.copiedRestToast": "REST API curl コマンドをコピーしました",
      "mcp.copiedTokenToast": "Bearer トークンをコピーしました",
      "mcp.copiedOpenApiToast": "OpenAPI 3.1 仕様JSONをコピーしました",
      "mcp.copiedAiPromptToast": "AI 連携開発プロンプトをコピーしました",
      "mcp.restEnabledToast": "外部 REST API (/api/v1) を有効にしました",
      "mcp.restDisabledToast": "外部 REST API (/api/v1) を停止しました",
      "mcp.r18ImportOnToast": "手動モードの R-18 取り込みを ON にしました",
      "mcp.r18ImportOffToast": "手動モードの R-18 取り込みを OFF にしました",
      "mcp.testRunning": "疎通テスト中...",
      "mcp.testHttpError": "[エラー] HTTP {status}: {error}",
      "mcp.testConnectFailed": "接続できませんでした",
      "mcp.testOk": "[OK] 接続OK (v{version}) · scope={scope} · R-18={r18} · 書き込み={write}",
      "mcp.testAllowed": "許可",
      "mcp.testBlocked": "遮断",
      "mcp.testReadOnly": "読取専用",
      "mcp.testNetError": "[エラー] 疎通エラー: {error}",
      "mcp.originsSavedToast": "許可オリジンを保存しました（{count}件）",
      "mcp.keywordsSavedToast": "R-18 検知キーワードを保存しました（{count}件）",
      "mcp.auditClearedToast": "監査ログをクリアしました",
      "mcp.killSwitchConfirm": "緊急全停止を実行しますか？\nMCPサーバー・外部REST API・書き込み権限・R-18許可・ローカルLLM専用トークンをすべて即座にOFFにし、トークンを再発行します。",
      "mcp.killSwitchDoneToast": "外部 MCP / REST API を緊急全停止し、トークンを再発行しました",
      "mcp.copiedLocalTokenToast": "ローカルLLM専用トークンをコピーしました",
      "mcp.copiedLocalRestToast": "ローカルLLM用 REST curl コマンドをコピーしました",
      "mcp.copiedLocalHttpToast": "ローカルLLM用フルアクセス設定JSONをコピーしました",
      "mcp.allowWriteOnToast": "ローカル完結ダウンロード自動登録（書き込み）を許可しました",
      "mcp.allowWriteOffToast": "MCP/API を読み取り専用に戻しました",
      "mcp.r18ModalTitle": "AI / 外部API への R-18 アクセス許可の確認",
      "mcp.r18ModalWarn1": "ON にすると、MCP / REST API 経由で R-18 ボックスおよびセンシティブ商品のタイトル・タグ等が接続先 AI へ送信される可能性があります。",
      "mcp.r18ModalWarn2": "クラウドAI（Claude / ChatGPT / Gemini 等）へ接続中は OFF のままを強く推奨します。",
      "mcp.r18ModalWarn3": "※ローカルファイル名や PSD 等の中身自体は常に非露出のまま保護されます。",
      "mcp.r18ModalPersistLabel": "ローカルLLM専用として設定を保存し、次回起動後もずっとONを維持する（チェックなしの場合は「今回だけON」となり、再起動・MCP再切替で毎回自動リセットされます）",
      "mcp.r18ModalCancel": "キャンセル（遮断を維持）",
      "mcp.r18ModalConfirm": "警告を理解して許可する",
      "mcp.r18OffToast": "AI/API からの R-18 アクセスを遮断（安全）に戻しました",
      "mcp.r18LockedSafeMode": "安全モードでは制限を解除できません",
      "mcp.r18PersistentToast": "R-18 許可を永続保存しました（ローカルLLM専用）",
      "mcp.r18SessionToast": "R-18 を今回だけ許可しました（再起動・MCP再切替で自動リセット）",
      "mcp.localTokenConfirm": "ローカルLLM専用のフルアクセス・トークンを発行しますか？\nこのトークンを使うクライアントは R-18 ボックス内も閲覧可能になります。クラウドAIには絶対に渡さないでください。",
      "mcp.localTokenOnToast": "ローカルLLM専用フルアクセス・トークンを有効にしました",
      "mcp.localTokenOffToast": "ローカルLLM専用トークンを無効化しました",
      "mcp.localTokenRotateConfirm": "ローカルLLM専用トークンを再発行しますか？",
      "mcp.localTokenRotatedToast": "ローカルLLM専用トークンを再発行しました",
      "mcp.rotateTokenConfirm": "MCP Bearer トークンを再発行しますか？（既存クライアントの設定更新が必要になります）",
      "mcp.rotatedTokenToast": "MCP トークンを再発行しました"
    },
    en: {
      "plugin.uninstallTitle": "Choose how to uninstall plugin",
      "plugin.uninstallKeepBtn": "Remove plugin only (keep saved data)",
      "plugin.uninstallPurgeBtn": "Delete plugin and all saved data",
      "plugin.uninstallPurgedDone": "Permanently deleted {name} and its saved data",
      "plugin.bundledTitle": "Official Plugin Pack (Bundled)",
      "plugin.bundledInstallAll": "Install / Update All",
      "plugin.orphanedTitle": "Preserved Data from Removed Plugins",
      "plugin.bundledPackDesc": "Useful features are bundled as independent official plugins to keep compatibility with upstream KonoAsset updates.",
      "plugin.orphanedDesc": "Saved parameters, notes, and settings kept after removing a plugin. Reinstalling restores them automatically, or you can permanently delete them here.",
      "plugin.orphanedCount": "{count} item(s)",
      "plugin.orphanedPurgeBtn": "Delete preserved data",
      "plugin.orphanedPurgeDone": "Permanently deleted preserved data for \"{id}\"",
      "plugin.orphanedPurgeFailed": "Delete failed: {error}",
      "bridge.cardTitle": "Local Bridge API (Browser Extension)",
      "bridge.cardDesc": "X-KonoAsset-Token for connecting the Chrome / Edge extension (KonoAsset-Ext). Separate from the Bearer token for MCP / External REST API below.",
      "bridge.urlLabel": "Endpoint URL",
      "bridge.tokenLabel": "API Token",
      "bridge.showBtn": "Show",
      "bridge.hideBtn": "Hide",
      "bridge.copyBtn": "Copy Token",
      "bridge.copyUrlBtn": "Copy URL",
      "bridge.refreshBtn": "Refresh",
      "bridge.statusChecking": "Checking...",
      "bridge.statusOnline": "Running",
      "bridge.statusOffline": "Disconnected",
      "bridge.tokenEmpty": "(Not retrieved)",
      "bridge.copiedToast": "Local Bridge API token copied",
      "bridge.copiedUrlToast": "Local Bridge URL copied",
      "bridge.refreshedToast": "Local Bridge API token refreshed",
      "bridge.offlineToast": "Could not connect to Local Bridge",
      "bridge.guide": "Paste this token into the \"API Token\" field in the browser extension popup.",
      "mcp.sectionSummary": "MCP Server, External REST API & Native Plugin Settings",
      "mcp.summaryMcp": "MCP: {state}",
      "mcp.summaryApi": "API: {state}",
      "mcp.summaryNative": "Native: {state}",
      "mcp.restTitle": "External REST API (/api/v1/*)",
      "mcp.restDesc": "Individually control the local-only HTTP API for custom tools, scripts, and integrations (Bearer auth required).",
      "mcp.r18ManualTitle": "Auto-import R-18 in manual mode (Default: ON)",
      "mcp.r18ManualDesc": "Allow importing R-18 assets during normal personal use without MCP/API connected (isolated in the R-18 Box).",
      "mcp.copyTokenBtn": "Copy Token",
      "mcp.copyHttpJsonBtn": "Copy HTTP JSON",
      "mcp.copyStdioJsonBtn": "Copy stdio JSON",
      "mcp.copyRestCurlBtn": "Copy REST curl",
      "mcp.copyOpenApiBtn": "Copy OpenAPI JSON",
      "mcp.copyAiPromptBtn": "Copy AI Prompt",
      "mcp.testApiBtn": "Test API",
      "mcp.rotateTokenBtn": "Rotate Token",
      "mcp.killSwitchBtn": "Emergency Stop All",
      "mcp.r18AccessTitle": "R-18 Access for AI / External API",
      "mcp.r18BadgeManual": "Manual Mode: R-18 Import ON",
      "mcp.r18BadgeSafe": "R-18 Blocked from AI/API (Safe)",
      "mcp.r18BadgeSession": "Allow Once (Resets on restart)",
      "mcp.r18BadgePersistent": "Always Allow (Saved · Local LLM only)",
      "mcp.r18HintSafe": "When MCP/API is enabled, R-18 boxes and flagged items are blocked by default, and local filenames or PSD contents are never exposed.",
      "mcp.r18HintSession": "Temporarily allowed for this session. Automatically resets to Safe Blocked on app restart or MCP/API toggle.",
      "mcp.r18HintPersistent": "Persistent setting saved. Always switch OFF before connecting cloud AI (local filenames and PSD contents remain hidden).",
      "mcp.allowWriteTitle": "Allow local-only download auto-registration (Write)",
      "mcp.allowWriteDesc": "Register from local download history without exposing filenames or web searches to AI (holds R-18 in Safe mode).",
      "mcp.localTokenTitle": "Local LLM Full-Access Token (Dual-Token Isolation)",
      "mcp.localTokenDesc": "Keep the regular token (cloud AI) R-18 blocked while allowing R-18 access only for local LLMs (Ollama / LM Studio, etc.).",
      "mcp.localTokenCopyBtn": "Copy Token",
      "mcp.localTokenCopyHttpBtn": "Copy Local LLM JSON",
      "mcp.localTokenCopyRestBtn": "Copy Local curl",
      "mcp.localTokenRotateBtn": "Rotate",
      "mcp.r18KeywordsTitle": "R-18 Auto-Detection Keywords (comma-separated)",
      "mcp.r18KeywordsSaveBtn": "Save Keywords",
      "mcp.originsTitle": "Allowed External Web Tool Origins (CORS · 1 per line)",
      "mcp.originsDesc": "Add only when calling the REST API from a custom browser tool (e.g., http://localhost:3000).",
      "mcp.originsSaveBtn": "Save Origins",
      "mcp.restEndpointsTitle": "Exposed REST API Endpoints:",
      "mcp.toolsTitle": "Exposed MCP Tools:",
      "mcp.auditTitle": "External MCP / API Access Audit Log",
      "mcp.auditRefreshBtn": "Refresh",
      "mcp.auditClearBtn": "Clear",
      "mcp.auditSummary": "Recent {count} (R-18 blocked: {blocked})",
      "mcp.auditEmpty": "No external MCP / REST API access logs yet.",
      "mcp.auditR18Blocked": "R-18 Blocked",
      "mcp.auditR18Allowed": "R-18 Allowed",
      "mcp.nativeRunning": "ON ({count} running)",
      "mcp.enabledToast": "MCP Server enabled",
      "mcp.disabledToast": "MCP Server stopped",
      "mcp.copiedHttpToast": "Streamable HTTP config JSON copied",
      "mcp.copiedStdioToast": "stdio bridge config JSON copied",
      "mcp.copiedRestToast": "REST API curl command copied",
      "mcp.copiedTokenToast": "Bearer token copied",
      "mcp.copiedOpenApiToast": "OpenAPI 3.1 spec JSON copied",
      "mcp.copiedAiPromptToast": "AI integration prompt copied",
      "mcp.restEnabledToast": "External REST API (/api/v1) enabled",
      "mcp.restDisabledToast": "External REST API (/api/v1) stopped",
      "mcp.r18ImportOnToast": "Manual-mode R-18 import enabled",
      "mcp.r18ImportOffToast": "Manual-mode R-18 import disabled",
      "mcp.testRunning": "Testing API connection...",
      "mcp.testHttpError": "[Error] HTTP {status}: {error}",
      "mcp.testConnectFailed": "Could not connect",
      "mcp.testOk": "[OK] Connected (v{version}) · scope={scope} · R-18={r18} · Write={write}",
      "mcp.testAllowed": "Allowed",
      "mcp.testBlocked": "Blocked",
      "mcp.testReadOnly": "Read-only",
      "mcp.testNetError": "[Error] Connection failed: {error}",
      "mcp.originsSavedToast": "Allowed origins saved ({count})",
      "mcp.keywordsSavedToast": "R-18 detection keywords saved ({count})",
      "mcp.auditClearedToast": "Audit log cleared",
      "mcp.killSwitchConfirm": "Execute Emergency Stop All?\nThis immediately disables the MCP Server, External REST API, write access, R-18 permission, and local LLM token, and rotates all tokens.",
      "mcp.killSwitchDoneToast": "Emergency stopped MCP / REST API and rotated tokens",
      "mcp.copiedLocalTokenToast": "Local LLM token copied",
      "mcp.copiedLocalRestToast": "Local LLM REST curl command copied",
      "mcp.copiedLocalHttpToast": "Local LLM full-access config JSON copied",
      "mcp.allowWriteOnToast": "Local-only download auto-registration (Write) enabled",
      "mcp.allowWriteOffToast": "Switched MCP/API back to read-only",
      "mcp.r18ModalTitle": "Confirm R-18 Access for AI / External API",
      "mcp.r18ModalWarn1": "Turning this ON may send titles and tags of R-18 boxes and sensitive items to connected AI clients via MCP / REST API.",
      "mcp.r18ModalWarn2": "Keeping this OFF is strongly recommended while connected to cloud AI (Claude / ChatGPT / Gemini, etc.).",
      "mcp.r18ModalWarn3": "Note: Local filenames and PSD/archive contents always remain hidden.",
      "mcp.r18ModalPersistLabel": "Save as Local LLM setting and keep ON after restart (unchecked = Allow Once, automatically resets on restart or MCP toggle)",
      "mcp.r18ModalCancel": "Cancel (Keep Blocked)",
      "mcp.r18ModalConfirm": "I Understand — Allow",
      "mcp.r18OffToast": "R-18 access from AI/API blocked again (Safe)",
      "mcp.r18LockedSafeMode": "Restrictions cannot be lifted in Safe Mode",
      "mcp.r18PersistentToast": "Saved persistent R-18 access (Local LLM only)",
      "mcp.r18SessionToast": "Allowed R-18 for this session only (resets on restart)",
      "mcp.localTokenConfirm": "Issue a Local LLM full-access token?\nClients using this token can view R-18 boxes. Never share it with cloud AI services.",
      "mcp.localTokenOnToast": "Local LLM full-access token enabled",
      "mcp.localTokenOffToast": "Local LLM token disabled",
      "mcp.localTokenRotateConfirm": "Rotate the Local LLM token?",
      "mcp.localTokenRotatedToast": "Local LLM token rotated",
      "mcp.rotateTokenConfirm": "Rotate the MCP Bearer token? (Existing clients will need to update their token.)",
      "mcp.rotatedTokenToast": "MCP token rotated"
    },
    ko: {
      "plugin.uninstallTitle": "플러그인 제거 방법 선택",
      "plugin.uninstallKeepBtn": "플러그인만 제거 (저장 데이터 유지)",
      "plugin.uninstallPurgeBtn": "저장 데이터까지 완전 삭제",
      "plugin.uninstallPurgedDone": "{name} 및 저장 데이터를 완전히 삭제했습니다",
      "plugin.bundledTitle": "공식 플러그인 모음팩 (기본 탑재)",
      "plugin.bundledInstallAll": "모두 설치 / 업데이트",
      "plugin.orphanedTitle": "삭제된 플러그인의 잔여 데이터",
      "plugin.permDesc.outfits:read": "코디 및 크레딧 정보를 읽습니다",
      "plugin.permDesc.mcp:tools": "본체 MCP 허브에 자체 도구를 등록합니다",
      "plugin.permDesc.backend:process": "PC에서 로컬 프로그램을 실행합니다 (고위험)",
      "plugin.permDesc.mcp:server": "자체 MCP 서버를 실행하여 통합합니다 (고위험)",
      "plugin.permDesc.network:local": "로컬호스트(127.0.0.1)와 통신합니다",
      "plugin.riskHigh": "고위험",
      "plugin.riskCritical": "최고 위험",
      "plugin.trustSandbox": "샌드박스",
      "plugin.trustNativeRunning": "네이티브 실행 중",
      "plugin.trustNativeApproved": "네이티브 승인됨",
      "plugin.trustNativeUnapproved": "네이티브 미승인",
      "plugin.trustNativeTampered": "변조 감지됨 (차단)",
      "plugin.trustNativeDisabled": "네이티브 비활성",
      "plugin.stopProcess": "프로세스 중지",
      "plugin.viewLogs": "로그 보기",
      "plugin.approveBtn": "승인",
      "plugin.mcpTitle": "MCP 서버 허브 (로컬 전용)",
      "plugin.mcpDesc": "127.0.0.1 전용 + Bearer 인증으로 AI 클라이언트(Claude / Gemini / Cursor 등)에 도구를 공개합니다.",
      "plugin.nativePolicyTitle": "고급 사용자용: 네이티브 플러그인 실행 허용",
      "plugin.nativePolicyDesc": "자체 MCP 서버나 로컬 프로그램을 포함한 플러그인의 설치 및 실행을 허용합니다 (플러그인별 개별 승인과 SHA-256 변조 감지 적용).",
      "plugin.nativePolicyConfirm": "네이티브 플러그인은 로컬 프로그램으로 실행됩니다. 신뢰할 수 있는 출처의 플러그인만 승인하세요. 활성화하시겠습니까?",
      "plugin.nativeDisabledToast": "네이티브 플러그인 실행을 비활성화했습니다",
      "plugin.stoppedToast": "{name} 프로세스를 중지했습니다",
      "plugin.approvedToast": "{name}을(를) 승인하고 시작했습니다",
      "plugin.bundledPackDesc": "본가 KonoAsset 업데이트 호환성을 유지하기 위해 편의 기능을 독립적인 공식 플러그인으로 기본 탑재했습니다.",
      "plugin.orphanedDesc": "플러그인 제거 후에도 보존된 수치, 메모, 설정 데이터입니다. 재설치 시 자동 복원되며, 필요 없으면 여기서 완전히 삭제할 수 있습니다.",
      "plugin.orphanedCount": "{count}개 항목",
      "plugin.orphanedPurgeBtn": "잔여 데이터 완전 삭제",
      "plugin.orphanedPurgeDone": "\"{id}\"의 잔여 데이터를 완전히 삭제했습니다",
      "plugin.orphanedPurgeFailed": "삭제 실패: {error}",
      "bridge.cardTitle": "로컬 브리지 API (브라우저 확장 연동)",
      "bridge.cardDesc": "Chrome / Edge 확장(KonoAsset-Ext) 연동용 X-KonoAsset-Token입니다. 아래 MCP / 외부 REST API용 Bearer 토큰과는 별도입니다.",
      "bridge.urlLabel": "연결 URL",
      "bridge.tokenLabel": "API 토큰",
      "bridge.showBtn": "표시",
      "bridge.hideBtn": "숨기기",
      "bridge.copyBtn": "토큰 복사",
      "bridge.copyUrlBtn": "URL 복사",
      "bridge.refreshBtn": "새로고침",
      "bridge.statusChecking": "확인 중...",
      "bridge.statusOnline": "실행 중",
      "bridge.statusOffline": "연결 안 됨",
      "bridge.tokenEmpty": "(가져오지 않음)",
      "bridge.copiedToast": "로컬 브리지 API 토큰을 복사했습니다",
      "bridge.copiedUrlToast": "로컬 브리지 URL을 복사했습니다",
      "bridge.refreshedToast": "로컬 브리지 API 토큰을 갱신했습니다",
      "bridge.offlineToast": "로컬 브리지에 연결할 수 없습니다",
      "bridge.guide": "이 토큰을 브라우저 확장 팝업의 \"API Token\" 입력란에 붙여넣으세요.",
      "mcp.sectionSummary": "MCP 서버 / 외부 REST API / 네이티브 플러그인 설정",
      "mcp.summaryMcp": "MCP: {state}",
      "mcp.summaryApi": "API: {state}",
      "mcp.summaryNative": "네이티브: {state}",
      "mcp.restTitle": "외부 REST API (/api/v1/*)",
      "mcp.restDesc": "자체 도구, 스크립트, 외부 연동용 로컬 전용 HTTP API를 개별 제어합니다 (Bearer 인증 필수).",
      "mcp.r18ManualTitle": "수동 모드 시 R-18 자동 가져오기 (기본 ON)",
      "mcp.r18ManualDesc": "MCP/API를 연결하지 않은 일반 개인 사용 시 R-18 에셋을 가져올 수 있도록 합니다 (R-18 박스에 격리 관리).",
      "mcp.copyTokenBtn": "토큰 복사",
      "mcp.copyHttpJsonBtn": "HTTP JSON 복사",
      "mcp.copyStdioJsonBtn": "stdio JSON 복사",
      "mcp.copyRestCurlBtn": "REST curl 복사",
      "mcp.copyOpenApiBtn": "OpenAPI JSON 복사",
      "mcp.copyAiPromptBtn": "AI 연동 프롬프트 복사",
      "mcp.testApiBtn": "API 연결 테스트",
      "mcp.rotateTokenBtn": "토큰 재발급",
      "mcp.killSwitchBtn": "긴급 전체 중지",
      "mcp.r18AccessTitle": "AI/API의 R-18 접근 허용",
      "mcp.r18BadgeManual": "수동 모드: R-18 가져오기 ON",
      "mcp.r18BadgeSafe": "AI/API에서 R-18 차단 중 (안전)",
      "mcp.r18BadgeSession": "이번만 허용 (재시작 시 초기화)",
      "mcp.r18BadgePersistent": "영구 허용 (설정 저장됨 · 로컬 LLM용)",
      "mcp.r18HintSafe": "MCP/API 활성화 시 안전을 위해 R-18 박스와 감지 항목은 자동 차단되며, 로컬 파일명이나 PSD 내용도 노출되지 않습니다.",
      "mcp.r18HintSession": "임시 허용 중입니다. 앱 재시작 또는 MCP/API 재전환 시 자동으로 안전 차단 상태로 초기화됩니다.",
      "mcp.r18HintPersistent": "영구 설정이 저장되어 있습니다. 클라우드 AI 연결 시 반드시 OFF로 되돌리세요 (파일명 및 PSD 내용은 항상 비공개).",
      "mcp.allowWriteTitle": "로컬 전용 다운로드 자동 등록 허용 (쓰기)",
      "mcp.allowWriteDesc": "AI에 파일명이나 웹 검색을 노출하지 않고 로컬 다운로드 기록에서만 등록합니다 (안전 모드에서는 R-18 보류).",
      "mcp.localTokenTitle": "로컬 LLM 전용 전체 접근 토큰 (2토큰 분리)",
      "mcp.localTokenDesc": "일반 토큰(클라우드 AI용)은 R-18 차단을 유지하면서 로컬 LLM(Ollama/LM Studio 등)에만 R-18 접근을 허용합니다.",
      "mcp.localTokenCopyBtn": "토큰 복사",
      "mcp.localTokenCopyHttpBtn": "로컬 LLM용 JSON 복사",
      "mcp.localTokenCopyRestBtn": "로컬 curl 복사",
      "mcp.localTokenRotateBtn": "재발급",
      "mcp.r18KeywordsTitle": "R-18 자동 감지 키워드 (쉼표 구분)",
      "mcp.r18KeywordsSaveBtn": "키워드 저장",
      "mcp.originsTitle": "외부 웹 도구 허용 오리진 (CORS · 한 줄에 하나)",
      "mcp.originsDesc": "브라우저 기반 자체 도구에서 REST API를 호출할 때만 추가하세요 (예: http://localhost:3000).",
      "mcp.originsSaveBtn": "오리진 저장",
      "mcp.restEndpointsTitle": "공개 중인 REST API 엔드포인트:",
      "mcp.toolsTitle": "공개 중인 MCP 도구:",
      "mcp.auditTitle": "외부 MCP / API 접근 감사 로그",
      "mcp.auditRefreshBtn": "새로고침",
      "mcp.auditClearBtn": "지우기",
      "mcp.auditSummary": "최근 {count}건 (R-18 차단: {blocked}건)",
      "mcp.auditEmpty": "아직 외부 MCP / REST API 접근 기록이 없습니다.",
      "mcp.auditR18Blocked": "R-18 차단",
      "mcp.auditR18Allowed": "R-18 허용",
      "mcp.nativeRunning": "ON ({count}개 실행 중)",
      "mcp.enabledToast": "MCP 서버를 활성화했습니다",
      "mcp.disabledToast": "MCP 서버를 중지했습니다",
      "mcp.copiedHttpToast": "Streamable HTTP 설정 JSON을 복사했습니다",
      "mcp.copiedStdioToast": "stdio 브리지 설정 JSON을 복사했습니다",
      "mcp.copiedRestToast": "REST API curl 명령을 복사했습니다",
      "mcp.copiedTokenToast": "Bearer 토큰을 복사했습니다",
      "mcp.copiedOpenApiToast": "OpenAPI 3.1 사양 JSON을 복사했습니다",
      "mcp.copiedAiPromptToast": "AI 연동 프롬프트를 복사했습니다",
      "mcp.restEnabledToast": "외부 REST API (/api/v1)를 활성화했습니다",
      "mcp.restDisabledToast": "외부 REST API (/api/v1)를 중지했습니다",
      "mcp.r18ImportOnToast": "수동 모드 R-18 가져오기를 켰습니다",
      "mcp.r18ImportOffToast": "수동 모드 R-18 가져오기를 껐습니다",
      "mcp.testRunning": "연결 테스트 중...",
      "mcp.testHttpError": "[오류] HTTP {status}: {error}",
      "mcp.testConnectFailed": "연결할 수 없습니다",
      "mcp.testOk": "[OK] 연결 성공 (v{version}) · scope={scope} · R-18={r18} · 쓰기={write}",
      "mcp.testAllowed": "허용",
      "mcp.testBlocked": "차단",
      "mcp.testReadOnly": "읽기 전용",
      "mcp.testNetError": "[오류] 연결 실패: {error}",
      "mcp.originsSavedToast": "허용 오리진을 저장했습니다 ({count}건)",
      "mcp.keywordsSavedToast": "R-18 감지 키워드를 저장했습니다 ({count}건)",
      "mcp.auditClearedToast": "감사 로그를 지웠습니다",
      "mcp.killSwitchConfirm": "긴급 전체 중지를 실행하시겠습니까?\nMCP 서버, 외부 REST API, 쓰기 권한, R-18 허용, 로컬 LLM 토큰을 즉시 OFF하고 모든 토큰을 재발급합니다.",
      "mcp.killSwitchDoneToast": "외부 MCP / REST API를 긴급 중지하고 토큰을 재발급했습니다",
      "mcp.copiedLocalTokenToast": "로컬 LLM 전용 토큰을 복사했습니다",
      "mcp.copiedLocalRestToast": "로컬 LLM용 REST curl 명령을 복사했습니다",
      "mcp.copiedLocalHttpToast": "로컬 LLM용 전체 접근 JSON을 복사했습니다",
      "mcp.allowWriteOnToast": "로컬 전용 다운로드 자동 등록(쓰기)을 허용했습니다",
      "mcp.allowWriteOffToast": "MCP/API를 읽기 전용으로 되돌렸습니다",
      "mcp.r18ModalTitle": "AI / 외부 API의 R-18 접근 허용 확인",
      "mcp.r18ModalWarn1": "ON으로 설정하면 MCP / REST API를 통해 R-18 박스 및 민감 항목의 제목과 태그가 연결된 AI로 전송될 수 있습니다.",
      "mcp.r18ModalWarn2": "클라우드 AI(Claude / ChatGPT / Gemini 등) 연결 중에는 OFF 유지를 강력히 권장합니다.",
      "mcp.r18ModalWarn3": "참고: 로컬 파일명 및 PSD 등 파일 내용은 항상 비공개로 보호됩니다.",
      "mcp.r18ModalPersistLabel": "로컬 LLM 전용으로 설정을 저장하여 재시작 후에도 ON 유지 (체크 해제 시 이번만 허용되며 재시작 또는 MCP 재전환 시 자동 초기화)",
      "mcp.r18ModalCancel": "취소 (차단 유지)",
      "mcp.r18ModalConfirm": "경고를 이해하고 허용",
      "mcp.r18OffToast": "AI/API의 R-18 접근을 안전 차단으로 되돌렸습니다",
      "mcp.r18LockedSafeMode": "안전 모드에서는 제한을 해제할 수 없습니다",
      "mcp.r18PersistentToast": "R-18 영구 허용을 저장했습니다 (로컬 LLM 전용)",
      "mcp.r18SessionToast": "이번만 R-18 접근을 허용했습니다 (재시작 시 자동 초기화)",
      "mcp.localTokenConfirm": "로컬 LLM 전용 전체 접근 토큰을 발급하시겠습니까?\n이 토큰을 사용하는 클라이언트는 R-18 박스도 볼 수 있습니다. 클라우드 AI에 절대 전달하지 마세요.",
      "mcp.localTokenOnToast": "로컬 LLM 전용 전체 접근 토큰을 활성화했습니다",
      "mcp.localTokenOffToast": "로컬 LLM 전용 토큰을 비활성화했습니다",
      "mcp.localTokenRotateConfirm": "로컬 LLM 전용 토큰을 재발급하시겠습니까?",
      "mcp.localTokenRotatedToast": "로컬 LLM 전용 토큰을 재발급했습니다",
      "mcp.rotateTokenConfirm": "MCP Bearer 토큰을 재발급하시겠습니까? (기존 클라이언트 설정 업데이트가 필요합니다)",
      "mcp.rotatedTokenToast": "MCP 토큰을 재발급했습니다"
    },
    "zh-CN": {
      "plugin.uninstallTitle": "选择插件卸载方式",
      "plugin.uninstallKeepBtn": "仅删除插件本体（保留已存数据）",
      "plugin.uninstallPurgeBtn": "连同保存的数据彻底删除",
      "plugin.uninstallPurgedDone": "已彻底删除 {name} 及其保存的数据",
      "plugin.bundledTitle": "官方插件合集包（默认内置）",
      "plugin.bundledInstallAll": "全部安装 / 更新",
      "plugin.orphanedTitle": "已卸载插件的残留数据",
      "plugin.permDesc.outfits:read": "读取穿搭与署名信息",
      "plugin.permDesc.mcp:tools": "向本体 MCP 中心注册自定义工具",
      "plugin.permDesc.backend:process": "在电脑上运行本地程序（高风险）",
      "plugin.permDesc.mcp:server": "启动独立 MCP 服务器并接入本体（高风险）",
      "plugin.permDesc.network:local": "与本地主机（127.0.0.1）通信",
      "plugin.riskHigh": "高风险",
      "plugin.riskCritical": "极高风险",
      "plugin.trustSandbox": "沙盒",
      "plugin.trustNativeRunning": "原生运行中",
      "plugin.trustNativeApproved": "原生已批准",
      "plugin.trustNativeUnapproved": "原生未批准",
      "plugin.trustNativeTampered": "检测到篡改（已拦截）",
      "plugin.trustNativeDisabled": "原生已禁用",
      "plugin.stopProcess": "停止进程",
      "plugin.viewLogs": "查看日志",
      "plugin.approveBtn": "批准",
      "plugin.mcpTitle": "MCP 服务器中心（仅限本地）",
      "plugin.mcpDesc": "仅限 127.0.0.1 并通过 Bearer 认证向 AI 客户端（Claude / Gemini / Cursor 等）公开工具。",
      "plugin.nativePolicyTitle": "高级选项：允许运行原生插件",
      "plugin.nativePolicyDesc": "允许安装并启动包含独立 MCP 服务器或本地程序的插件（每个插件均需单独批准并启用 SHA-256 篡改检测）。",
      "plugin.nativePolicyConfirm": "原生插件将作为本地程序运行。请仅批准可信来源的插件。确认启用？",
      "plugin.nativeDisabledToast": "已禁用原生插件运行",
      "plugin.stoppedToast": "已停止 {name} 的进程",
      "plugin.approvedToast": "已批准并启动 {name}",
      "plugin.bundledPackDesc": "为保持与原版 KonoAsset 更新兼容，将实用功能拆分为独立官方插件随程序内置。",
      "plugin.orphanedDesc": "删除插件本体后仍保留的数值、备注与设置数据。重新安装时会自动继承，不需要可在此彻底删除。",
      "plugin.orphanedCount": "{count} 项",
      "plugin.orphanedPurgeBtn": "彻底删除残留数据",
      "plugin.orphanedPurgeDone": "已彻底删除「{id}」的残留数据",
      "plugin.orphanedPurgeFailed": "删除失败: {error}",
      "bridge.cardTitle": "本地桥接 API（浏览器扩展联动）",
      "bridge.cardDesc": "用于连接 Chrome / Edge 扩展（KonoAsset-Ext）的 X-KonoAsset-Token。与下方 MCP / 外部 REST API 的 Bearer 令牌不同。",
      "bridge.urlLabel": "连接 URL",
      "bridge.tokenLabel": "API 令牌",
      "bridge.showBtn": "显示",
      "bridge.hideBtn": "隐藏",
      "bridge.copyBtn": "复制令牌",
      "bridge.copyUrlBtn": "复制 URL",
      "bridge.refreshBtn": "刷新",
      "bridge.statusChecking": "检查中...",
      "bridge.statusOnline": "运行中",
      "bridge.statusOffline": "未连接",
      "bridge.tokenEmpty": "（未获取）",
      "bridge.copiedToast": "已复制本地桥接 API 令牌",
      "bridge.copiedUrlToast": "已复制本地桥接 URL",
      "bridge.refreshedToast": "已刷新本地桥接 API 令牌",
      "bridge.offlineToast": "无法连接到本地桥接服务",
      "bridge.guide": "请将此令牌粘贴到浏览器扩展弹窗的「API Token」栏中。",
      "mcp.sectionSummary": "MCP 服务器 / 外部 REST API / 原生插件设置",
      "mcp.summaryMcp": "MCP: {state}",
      "mcp.summaryApi": "API: {state}",
      "mcp.summaryNative": "原生: {state}",
      "mcp.restTitle": "外部 REST API（/api/v1/*）",
      "mcp.restDesc": "单独控制供自制工具、脚本和外部集成使用的本地限定 HTTP API（需 Bearer 认证）。",
      "mcp.r18ManualTitle": "手动模式下自动导入 R-18（默认 ON）",
      "mcp.r18ManualDesc": "未连接 MCP/API 的普通个人使用场景下允许导入 R-18 资产（自动隔离至 R-18 盒）。",
      "mcp.copyTokenBtn": "复制令牌",
      "mcp.copyHttpJsonBtn": "复制 HTTP JSON",
      "mcp.copyStdioJsonBtn": "复制 stdio JSON",
      "mcp.copyRestCurlBtn": "复制 REST curl",
      "mcp.copyOpenApiBtn": "复制 OpenAPI JSON",
      "mcp.copyAiPromptBtn": "复制 AI 集成提示词",
      "mcp.testApiBtn": "API 连通测试",
      "mcp.rotateTokenBtn": "重新生成令牌",
      "mcp.killSwitchBtn": "紧急全部停止",
      "mcp.r18AccessTitle": "允许 AI/API 访问 R-18 内容",
      "mcp.r18BadgeManual": "手动模式: R-18 导入已开启",
      "mcp.r18BadgeSafe": "已对 AI/API 屏蔽 R-18（安全）",
      "mcp.r18BadgeSession": "仅本次允许（重启后重置）",
      "mcp.r18BadgePersistent": "永久允许（已保存 · 仅限本地 LLM）",
      "mcp.r18HintSafe": "启用 MCP/API 时为确保安全会自动屏蔽 R-18 盒与敏感资产，且绝不暴露本地文件名或 PSD 内容。",
      "mcp.r18HintSession": "当前为临时允许状态。重启应用或切换 MCP/API 后将自动恢复安全屏蔽。",
      "mcp.r18HintPersistent": "已保存永久允许设置。连接云端 AI 时请务必关闭（本地文件名与 PSD 内容始终隐藏）。",
      "mcp.allowWriteTitle": "允许本地闭环下载自动注册（写入）",
      "mcp.allowWriteDesc": "不向 AI 暴露文件名或网络搜索，仅在本地根据下载记录自动注册（安全模式下自动暂存 R-18）。",
      "mcp.localTokenTitle": "本地 LLM 专用全权限令牌（双令牌隔离）",
      "mcp.localTokenDesc": "保持普通令牌（云端 AI 用）屏蔽 R-18，同时仅为本地 LLM（Ollama / LM Studio 等）开放 R-18 访问。",
      "mcp.localTokenCopyBtn": "复制令牌",
      "mcp.localTokenCopyHttpBtn": "复制本地 LLM JSON",
      "mcp.localTokenCopyRestBtn": "复制本地 curl",
      "mcp.localTokenRotateBtn": "重新生成",
      "mcp.r18KeywordsTitle": "R-18 自动检测关键词（逗号分隔）",
      "mcp.r18KeywordsSaveBtn": "保存关键词",
      "mcp.originsTitle": "外部网页工具允许来源（CORS · 每行一个）",
      "mcp.originsDesc": "仅在需要从浏览器自制工具调用 REST API 时添加（例: http://localhost:3000）。",
      "mcp.originsSaveBtn": "保存来源",
      "mcp.restEndpointsTitle": "已公开的 REST API 端点:",
      "mcp.toolsTitle": "已公开的 MCP 工具:",
      "mcp.auditTitle": "外部 MCP / API 访问审计日志",
      "mcp.auditRefreshBtn": "刷新",
      "mcp.auditClearBtn": "清空",
      "mcp.auditSummary": "最近 {count} 条（其中 R-18 拦截: {blocked} 条）",
      "mcp.auditEmpty": "暂无外部 MCP / REST API 访问记录。",
      "mcp.auditR18Blocked": "R-18 已拦截",
      "mcp.auditR18Allowed": "R-18 已允许",
      "mcp.nativeRunning": "ON（{count} 个运行中）",
      "mcp.enabledToast": "已启用 MCP 服务器",
      "mcp.disabledToast": "已停止 MCP 服务器",
      "mcp.copiedHttpToast": "已复制 Streamable HTTP 配置 JSON",
      "mcp.copiedStdioToast": "已复制 stdio 桥接配置 JSON",
      "mcp.copiedRestToast": "已复制 REST API curl 命令",
      "mcp.copiedTokenToast": "已复制 Bearer 令牌",
      "mcp.copiedOpenApiToast": "已复制 OpenAPI 3.1 规范 JSON",
      "mcp.copiedAiPromptToast": "已复制 AI 集成开发提示词",
      "mcp.restEnabledToast": "已启用外部 REST API (/api/v1)",
      "mcp.restDisabledToast": "已停止外部 REST API (/api/v1)",
      "mcp.r18ImportOnToast": "已开启手动模式 R-18 导入",
      "mcp.r18ImportOffToast": "已关闭手动模式 R-18 导入",
      "mcp.testRunning": "正在测试连通性...",
      "mcp.testHttpError": "[错误] HTTP {status}: {error}",
      "mcp.testConnectFailed": "无法连接",
      "mcp.testOk": "[OK] 连接正常 (v{version}) · scope={scope} · R-18={r18} · 写入={write}",
      "mcp.testAllowed": "允许",
      "mcp.testBlocked": "屏蔽",
      "mcp.testReadOnly": "只读",
      "mcp.testNetError": "[错误] 连接失败: {error}",
      "mcp.originsSavedToast": "已保存允许来源（{count} 条）",
      "mcp.keywordsSavedToast": "已保存 R-18 检测关键词（{count} 个）",
      "mcp.auditClearedToast": "已清空审计日志",
      "mcp.killSwitchConfirm": "确定执行紧急全部停止？\n将立即关闭 MCP 服务器、外部 REST API、写入权限、R-18 允许及本地 LLM 令牌，并重新生成所有令牌。",
      "mcp.killSwitchDoneToast": "已紧急停止外部 MCP / REST API 并重新生成令牌",
      "mcp.copiedLocalTokenToast": "已复制本地 LLM 专用令牌",
      "mcp.copiedLocalRestToast": "已复制本地 LLM 用 REST curl 命令",
      "mcp.copiedLocalHttpToast": "已复制本地 LLM 全权限配置 JSON",
      "mcp.allowWriteOnToast": "已允许本地闭环下载自动注册（写入）",
      "mcp.allowWriteOffToast": "已将 MCP/API 恢复为只读模式",
      "mcp.r18ModalTitle": "确认允许 AI / 外部 API 访问 R-18 内容",
      "mcp.r18ModalWarn1": "开启后，R-18 盒与敏感资产的标题、标签等信息可能会通过 MCP / REST API 发送给所连接的 AI。",
      "mcp.r18ModalWarn2": "连接云端 AI（Claude / ChatGPT / Gemini 等）时强烈建议保持关闭。",
      "mcp.r18ModalWarn3": "注：本地文件名及 PSD 等文件内容始终保持隐藏保护。",
      "mcp.r18ModalPersistLabel": "作为本地 LLM 专用设置保存，下次启动仍保持开启（不勾选则仅本次允许，重启或切换 MCP 时自动重置）",
      "mcp.r18ModalCancel": "取消（保持屏蔽）",
      "mcp.r18ModalConfirm": "我已知晓风险并允许",
      "mcp.r18OffToast": "已恢复屏蔽 AI/API 的 R-18 访问（安全）",
      "mcp.r18LockedSafeMode": "安全模式下无法解除限制",
      "mcp.r18PersistentToast": "已永久保存 R-18 允许设置（仅限本地 LLM）",
      "mcp.r18SessionToast": "仅本次允许 R-18 访问（重启后自动重置）",
      "mcp.localTokenConfirm": "确定签发本地 LLM 专用全权限令牌？\n使用该令牌的客户端将可查看 R-18 盒内容，请绝对不要提供给云端 AI。",
      "mcp.localTokenOnToast": "已启用本地 LLM 专用全权限令牌",
      "mcp.localTokenOffToast": "已停用本地 LLM 专用令牌",
      "mcp.localTokenRotateConfirm": "确定重新生成本地 LLM 专用令牌？",
      "mcp.localTokenRotatedToast": "已重新生成本地 LLM 专用令牌",
      "mcp.rotateTokenConfirm": "确定重新生成 MCP Bearer 令牌？（现有客户端需更新配置）",
      "mcp.rotatedTokenToast": "已重新生成 MCP 令牌"
    },
    "zh-TW": {
      "plugin.uninstallTitle": "選擇外掛解除安裝方式",
      "plugin.uninstallKeepBtn": "僅刪除外掛本體（保留已存資料）",
      "plugin.uninstallPurgeBtn": "連同儲存資料徹底刪除",
      "plugin.uninstallPurgedDone": "已徹底刪除 {name} 及其儲存資料",
      "plugin.bundledTitle": "官方外掛合集包（預設內建）",
      "plugin.bundledInstallAll": "全部安裝 / 更新",
      "plugin.orphanedTitle": "已解除安裝外掛的殘留資料",
      "plugin.permDesc.outfits:read": "讀取穿搭與署名資訊",
      "plugin.permDesc.mcp:tools": "向本體 MCP 中心註冊自訂工具",
      "plugin.permDesc.backend:process": "在電腦上執行本機程式（高風險）",
      "plugin.permDesc.mcp:server": "啟動獨立 MCP 伺服器並整合至本體（高風險）",
      "plugin.permDesc.network:local": "與本機主機（127.0.0.1）通訊",
      "plugin.riskHigh": "高風險",
      "plugin.riskCritical": "極高風險",
      "plugin.trustSandbox": "沙盒",
      "plugin.trustNativeRunning": "原生執行中",
      "plugin.trustNativeApproved": "原生已核准",
      "plugin.trustNativeUnapproved": "原生未核准",
      "plugin.trustNativeTampered": "偵測到竄改（已封鎖）",
      "plugin.trustNativeDisabled": "原生已停用",
      "plugin.stopProcess": "停止處理程序",
      "plugin.viewLogs": "檢視日誌",
      "plugin.approveBtn": "核准",
      "plugin.mcpTitle": "MCP 伺服器中心（僅限本機）",
      "plugin.mcpDesc": "僅限 127.0.0.1 並透過 Bearer 驗證向 AI 用戶端（Claude / Gemini / Cursor 等）公開工具。",
      "plugin.nativePolicyTitle": "進階選項：允許執行原生外掛",
      "plugin.nativePolicyDesc": "允許安裝並啟動包含獨立 MCP 伺服器或本機程式的外掛（每個外掛皆需個別核准並啟用 SHA-256 竄改偵測）。",
      "plugin.nativePolicyConfirm": "原生外掛會以本機程式方式執行。請僅核准可信來源的外掛。確定要啟用嗎？",
      "plugin.nativeDisabledToast": "已停用原生外掛執行",
      "plugin.stoppedToast": "已停止 {name} 的處理程序",
      "plugin.approvedToast": "已核准並啟動 {name}",
      "plugin.bundledPackDesc": "為維持與原版 KonoAsset 更新的相容性，將實用功能拆分為獨立官方外掛隨程式內建。",
      "plugin.orphanedDesc": "刪除外掛本體後仍保留的數值、備註與設定資料。重新安裝時會自動繼承，不需要可在此徹底刪除。",
      "plugin.orphanedCount": "{count} 項",
      "plugin.orphanedPurgeBtn": "徹底刪除殘留資料",
      "plugin.orphanedPurgeDone": "已徹底刪除「{id}」的殘留資料",
      "plugin.orphanedPurgeFailed": "刪除失敗: {error}",
      "bridge.cardTitle": "本機橋接 API（瀏覽器擴充功能連動）",
      "bridge.cardDesc": "用於連接 Chrome / Edge 擴充功能（KonoAsset-Ext）的 X-KonoAsset-Token。與下方 MCP / 外部 REST API 的 Bearer 權杖不同。",
      "bridge.urlLabel": "連線 URL",
      "bridge.tokenLabel": "API 權杖",
      "bridge.showBtn": "顯示",
      "bridge.hideBtn": "隱藏",
      "bridge.copyBtn": "複製權杖",
      "bridge.copyUrlBtn": "複製 URL",
      "bridge.refreshBtn": "重新整理",
      "bridge.statusChecking": "檢查中...",
      "bridge.statusOnline": "執行中",
      "bridge.statusOffline": "未連線",
      "bridge.tokenEmpty": "（未取得）",
      "bridge.copiedToast": "已複製本機橋接 API 權杖",
      "bridge.copiedUrlToast": "已複製本機橋接 URL",
      "bridge.refreshedToast": "已重新取得本機橋接 API 權杖",
      "bridge.offlineToast": "無法連線至本機橋接服務",
      "bridge.guide": "請將此權杖貼到瀏覽器擴充功能彈出視窗的「API Token」欄位中。",
      "mcp.sectionSummary": "MCP 伺服器 / 外部 REST API / 原生外掛設定",
      "mcp.summaryMcp": "MCP: {state}",
      "mcp.summaryApi": "API: {state}",
      "mcp.summaryNative": "原生: {state}",
      "mcp.restTitle": "外部 REST API（/api/v1/*）",
      "mcp.restDesc": "個別控制供自訂工具、腳本與外部整合使用的本機限定 HTTP API（需 Bearer 驗證）。",
      "mcp.r18ManualTitle": "手動模式下自動匯入 R-18（預設 ON）",
      "mcp.r18ManualDesc": "未連接 MCP/API 的一般個人使用情境下允許匯入 R-18 資產（自動隔離至 R-18 盒）。",
      "mcp.copyTokenBtn": "複製權杖",
      "mcp.copyHttpJsonBtn": "複製 HTTP JSON",
      "mcp.copyStdioJsonBtn": "複製 stdio JSON",
      "mcp.copyRestCurlBtn": "複製 REST curl",
      "mcp.copyOpenApiBtn": "複製 OpenAPI JSON",
      "mcp.copyAiPromptBtn": "複製 AI 整合提示詞",
      "mcp.testApiBtn": "API 連線測試",
      "mcp.rotateTokenBtn": "重新產生權杖",
      "mcp.killSwitchBtn": "緊急全部停止",
      "mcp.r18AccessTitle": "允許 AI/API 存取 R-18 內容",
      "mcp.r18BadgeManual": "手動模式: R-18 匯入已開啟",
      "mcp.r18BadgeSafe": "已對 AI/API 封鎖 R-18（安全）",
      "mcp.r18BadgeSession": "僅本次允許（重啟後重設）",
      "mcp.r18BadgePersistent": "永久允許（已儲存 · 僅限本機 LLM）",
      "mcp.r18HintSafe": "啟用 MCP/API 時為確保安全會自動封鎖 R-18 盒與敏感資產，且絕不暴露本機檔名或 PSD 內容。",
      "mcp.r18HintSession": "目前為暫時允許狀態。重啟應用或切換 MCP/API 後將自動恢復安全封鎖。",
      "mcp.r18HintPersistent": "已儲存永久允許設定。連接雲端 AI 時請務必關閉（本機檔名與 PSD 內容始終隱藏）。",
      "mcp.allowWriteTitle": "允許本機閉環下載自動登錄（寫入）",
      "mcp.allowWriteDesc": "不向 AI 暴露檔名或網路搜尋，僅在本機依下載紀錄自動登錄（安全模式下自動暫留 R-18）。",
      "mcp.localTokenTitle": "本機 LLM 專用全權限權杖（雙權杖隔離）",
      "mcp.localTokenDesc": "維持一般權杖（雲端 AI 用）封鎖 R-18，同時僅為本機 LLM（Ollama / LM Studio 等）開放 R-18 存取。",
      "mcp.localTokenCopyBtn": "複製權杖",
      "mcp.localTokenCopyHttpBtn": "複製本機 LLM JSON",
      "mcp.localTokenCopyRestBtn": "複製本機 curl",
      "mcp.localTokenRotateBtn": "重新產生",
      "mcp.r18KeywordsTitle": "R-18 自動偵測關鍵字（逗號分隔）",
      "mcp.r18KeywordsSaveBtn": "儲存關鍵字",
      "mcp.originsTitle": "外部網頁工具允許來源（CORS · 每行一個）",
      "mcp.originsDesc": "僅在需要從瀏覽器自訂工具呼叫 REST API 時新增（例: http://localhost:3000）。",
      "mcp.originsSaveBtn": "儲存來源",
      "mcp.restEndpointsTitle": "已公開的 REST API 端點:",
      "mcp.toolsTitle": "已公開的 MCP 工具:",
      "mcp.auditTitle": "外部 MCP / API 存取稽核日誌",
      "mcp.auditRefreshBtn": "重新整理",
      "mcp.auditClearBtn": "清除",
      "mcp.auditSummary": "最近 {count} 筆（其中 R-18 封鎖: {blocked} 筆）",
      "mcp.auditEmpty": "尚無外部 MCP / REST API 存取紀錄。",
      "mcp.auditR18Blocked": "R-18 已封鎖",
      "mcp.auditR18Allowed": "R-18 已允許",
      "mcp.nativeRunning": "ON（{count} 個執行中）",
      "mcp.enabledToast": "已啟用 MCP 伺服器",
      "mcp.disabledToast": "已停止 MCP 伺服器",
      "mcp.copiedHttpToast": "已複製 Streamable HTTP 設定 JSON",
      "mcp.copiedStdioToast": "已複製 stdio 橋接設定 JSON",
      "mcp.copiedRestToast": "已複製 REST API curl 指令",
      "mcp.copiedTokenToast": "已複製 Bearer 權杖",
      "mcp.copiedOpenApiToast": "已複製 OpenAPI 3.1 規格 JSON",
      "mcp.copiedAiPromptToast": "已複製 AI 整合開發提示詞",
      "mcp.restEnabledToast": "已啟用外部 REST API (/api/v1)",
      "mcp.restDisabledToast": "已停止外部 REST API (/api/v1)",
      "mcp.r18ImportOnToast": "已開啟手動模式 R-18 匯入",
      "mcp.r18ImportOffToast": "已關閉手動模式 R-18 匯入",
      "mcp.testRunning": "正在測試連線...",
      "mcp.testHttpError": "[錯誤] HTTP {status}: {error}",
      "mcp.testConnectFailed": "無法連線",
      "mcp.testOk": "[OK] 連線正常 (v{version}) · scope={scope} · R-18={r18} · 寫入={write}",
      "mcp.testAllowed": "允許",
      "mcp.testBlocked": "封鎖",
      "mcp.testReadOnly": "唯讀",
      "mcp.testNetError": "[錯誤] 連線失敗: {error}",
      "mcp.originsSavedToast": "已儲存允許來源（{count} 筆）",
      "mcp.keywordsSavedToast": "已儲存 R-18 偵測關鍵字（{count} 個）",
      "mcp.auditClearedToast": "已清除稽核日誌",
      "mcp.killSwitchConfirm": "確定執行緊急全部停止？\n將立即關閉 MCP 伺服器、外部 REST API、寫入權限、R-18 允許及本機 LLM 權杖，並重新產生所有權杖。",
      "mcp.killSwitchDoneToast": "已緊急停止外部 MCP / REST API 並重新產生權杖",
      "mcp.copiedLocalTokenToast": "已複製本機 LLM 專用權杖",
      "mcp.copiedLocalRestToast": "已複製本機 LLM 用 REST curl 指令",
      "mcp.copiedLocalHttpToast": "已複製本機 LLM 全權限設定 JSON",
      "mcp.allowWriteOnToast": "已允許本機閉環下載自動登錄（寫入）",
      "mcp.allowWriteOffToast": "已將 MCP/API 恢復為唯讀模式",
      "mcp.r18ModalTitle": "確認允許 AI / 外部 API 存取 R-18 內容",
      "mcp.r18ModalWarn1": "開啟後，R-18 盒與敏感資產的標題、標籤等資訊可能會透過 MCP / REST API 傳送給所連接的 AI。",
      "mcp.r18ModalWarn2": "連接雲端 AI（Claude / ChatGPT / Gemini 等）時強烈建議保持關閉。",
      "mcp.r18ModalWarn3": "註：本機檔名及 PSD 等檔案內容始終保持隱藏保護。",
      "mcp.r18ModalPersistLabel": "作為本機 LLM 專用設定儲存，下次啟動仍保持開啟（不勾選則僅本次允許，重啟或切換 MCP 時自動重設）",
      "mcp.r18ModalCancel": "取消（保持封鎖）",
      "mcp.r18ModalConfirm": "我已瞭解風險並允許",
      "mcp.r18OffToast": "已恢復封鎖 AI/API 的 R-18 存取（安全）",
      "mcp.r18LockedSafeMode": "安全模式下無法解除限制",
      "mcp.r18PersistentToast": "已永久儲存 R-18 允許設定（僅限本機 LLM）",
      "mcp.r18SessionToast": "僅本次允許 R-18 存取（重啟後自動重設）",
      "mcp.localTokenConfirm": "確定核發本機 LLM 專用全權限權杖？\n使用該權杖的用戶端將可檢視 R-18 盒內容，請絕對不要提供給雲端 AI。",
      "mcp.localTokenOnToast": "已啟用本機 LLM 專用全權限權杖",
      "mcp.localTokenOffToast": "已停用本機 LLM 專用權杖",
      "mcp.localTokenRotateConfirm": "確定重新產生本機 LLM 專用權杖？",
      "mcp.localTokenRotatedToast": "已重新產生本機 LLM 專用權杖",
      "mcp.rotateTokenConfirm": "確定重新產生 MCP Bearer 權杖？（現有用戶端需更新設定）",
      "mcp.rotatedTokenToast": "已重新產生 MCP 權杖"
    }
  };
  for (const [langCode, extraDict] of Object.entries(PLUGIN_EXTRA_LOCALES)) {
    if (PLUGIN_FALLBACK_LOCALES[langCode]) {
      Object.assign(PLUGIN_FALLBACK_LOCALES[langCode], extraDict);
    }
  }

  // plus/i18n/bundled.js
  const BUNDLED_PLUGIN_I18N = {
    "official-asset-notes": {
      ja: {
        name: "アセット辞書・メモ帳",
        summary: "アバター改変の数値や色設定、自分用メモをまとめて残せるメモ帳",
        description: "改変数値・シェーダー設定・用語辞書・アセット別メモをプラグイン専用領域へ安全に保存します（本体削除時もデータ保持を選択可能）。"
      },
      en: {
        name: "Asset Dictionary & Notes",
        summary: "Keep avatar tweak numbers, shader notes, and personal memos in one notebook",
        description: "Safely store customization values, shader settings, glossary terms, and per-asset notes in dedicated plugin storage (data can be kept on uninstall)."
      },
      ko: {
        name: "에셋 사전 / 메모장",
        summary: "아바타 개변 수치와 색상 설정, 나만의 메모를 한곳에 정리하는 메모장",
        description: "개변 수치, 셰이더 설정, 용어 사전, 에셋별 메모를 플러그인 전용 영역에 안전하게 저장합니다 (제거 시 데이터 유지 선택 가능)."
      },
      "zh-CN": {
        name: "资产词典与备忘录",
        summary: "集中记录改模数值、配色设置和个人备注的专用笔记本",
        description: "将改模参数、着色器设置、术语词典和资产备注安全保存到插件专用存储区（卸载时可选择保留数据）。"
      },
      "zh-TW": {
        name: "資產詞典與備忘錄",
        summary: "集中記錄改模數值、配色設定與個人備忘的專用筆記本",
        description: "將改模參數、著色器設定、術語詞典與資產備註安全儲存至外掛專用儲存區（解除安裝時可選擇保留資料）。"
      }
    },
    "official-booth-tag-dictionary": {
      ja: {
        name: "BOOTHタグ連動辞書",
        summary: "バラバラになりがちなタグ表記を自動でそろえて整理できる辞書ツール",
        description: "登録アセットやBOOTH商品ページのタグを自動集計して用語辞書・表記ゆれ統一ルールを管理し、プレビュー確認付きでタグ一括反映ができます（本体削除時も辞書データ保持に対応）。"
      },
      en: {
        name: "BOOTH Tag Dictionary",
        summary: "Unify inconsistent tags across your assets and BOOTH items automatically",
        description: "Automatically aggregate tags from registered assets and BOOTH pages to manage normalization rules and bulk-apply tags with preview (keeps dictionary data on uninstall)."
      },
      ko: {
        name: "BOOTH 태그 연동 사전",
        summary: "제각각인 태그 표기를 자동으로 통일하고 정리해 주는 사전 도구",
        description: "등록된 에셋과 BOOTH 상품 페이지의 태그를 자동 집계하여 용어 사전 및 표기 통일 규칙을 관리하고 미리보기 후 일괄 적용할 수 있습니다."
      },
      "zh-CN": {
        name: "BOOTH 标签联动词典",
        summary: "自动统一零散标签写法的词典整理工具",
        description: "自动汇总已注册资产与 BOOTH 商品页标签，管理术语词典与写法统一规则，并支持预览确认后批量应用标签（卸载时支持保留词典数据）。"
      },
      "zh-TW": {
        name: "BOOTH 標籤連動詞典",
        summary: "自動統一零散標籤寫法的詞典整理工具",
        description: "自動彙整已註冊資產與 BOOTH 商品頁標籤，管理術語詞典與寫法統一規則，並支援預覽確認後批次套用標籤（解除安裝時支援保留詞典資料）。"
      }
    },
    "official-github-importer": {
      ja: {
        name: "GitHub アセット登録アダプタ",
        summary: "GitHub で配布されているツールや衣装も簡単に登録できる補助ツール",
        description: "GitHub リポジトリ／Release URL や手動貼付 Release JSON をローカル解析し、KonoAsset 共通登録ペイロード JSON を生成します（外部通信なし）。"
      },
      en: {
        name: "GitHub Asset Import Adapter",
        summary: "Easily register tools and outfits distributed on GitHub",
        description: "Locally parse GitHub repository/release URLs or pasted Release JSON to generate standard KonoAsset registration payloads (no external requests)."
      },
      ko: {
        name: "GitHub 에셋 등록 어댑터",
        summary: "GitHub에서 배포되는 툴이나 의상도 간편하게 등록할 수 있는 보조 도구",
        description: "GitHub 저장소/릴리스 URL 또는 직접 붙여넣은 Release JSON을 로컬에서 분석해 KonoAsset 공통 등록 JSON을 생성합니다 (외부 통신 없음)."
      },
      "zh-CN": {
        name: "GitHub 资产注册适配器",
        summary: "轻松登记在 GitHub 发布的工具和服饰资源",
        description: "在本地解析 GitHub 仓库/Release 链接或手动粘贴的 Release JSON，生成 KonoAsset 通用注册 JSON（无外部网络通信）。"
      },
      "zh-TW": {
        name: "GitHub 資產登錄轉接器",
        summary: "輕鬆登錄於 GitHub 發布的工具與服飾資源",
        description: "於本機解析 GitHub 儲存庫/Release 連結或手動貼上的 Release JSON，產生 KonoAsset 通用登錄 JSON（無外部網路通訊）。"
      }
    },
    "official-library-insights": {
      ja: {
        name: "ライブラリ整理チェッカー",
        summary: "タグやメモの付け忘れを一目でチェックして整理できる診断ツール",
        description: "アセット種別内訳・タグ未設定・カテゴリ未設定・メモ未記入を読み取り専用で集計します（おまけ：VRChat 改変チェックリスト付き）。"
      },
      en: {
        name: "Library Organization Checker",
        summary: "Spot missing tags, categories, and memos in your library at a glance",
        description: "Read-only summary of asset type breakdown, missing tags, missing categories, and empty notes (includes bonus VRChat avatar upload checklist)."
      },
      ko: {
        name: "라이브러리 정리 체커",
        summary: "태그나 메모가 빠진 에셋을 한눈에 찾아 정리하는 점검 도구",
        description: "에셋 유형 분포, 태그 미설정, 카테고리 미설정, 메모 미작성 항목을 읽기 전용으로 집계합니다 (VRChat 개변 체크리스트 포함)."
      },
      "zh-CN": {
        name: "资源库整理检查器",
        summary: "一眼查出漏填标签、分类或备注的资源整理工具",
        description: "以只读方式统计资产类型分布、未设标签、未设分类及未填备注项目（附带 VRChat 改模检查清单）。"
      },
      "zh-TW": {
        name: "資源庫整理檢查器",
        summary: "一眼找出漏填標籤、分類或備註的資源整理工具",
        description: "以唯讀方式統計資產類型分布、未設標籤、未設分類及未填備註項目（附帶 VRChat 改模檢查清單）。"
      }
    },
    "official-license-credits": {
      ja: {
        name: "ライセンス・クレジット出力",
        summary: "SNS や動画の概要欄に貼るクレジット表記・利用規約をまとめて作成",
        description: "登録アセットのライセンス条件・クレジット表記を絞り込み、Markdown / テキスト / VRChat・動画概要欄 / CSV で出力します。"
      },
      en: {
        name: "License & Credits Exporter",
        summary: "Create ready-to-paste credit lists for SNS, VRChat, and video descriptions",
        description: "Filter license terms and credit lines for registered assets and export as Markdown, plain text, VRChat/video descriptions, or CSV."
      },
      ko: {
        name: "라이선스 / 크레딧 내보내기",
        summary: "SNS나 영상 설명란에 바로 붙여 넣을 크레딧과 이용 규약을 한 번에 작성",
        description: "등록된 에셋의 라이선스 조건과 크레딧 표기를 필터링하여 Markdown / 텍스트 / VRChat 및 영상 설명란 / CSV로 내보냅니다."
      },
      "zh-CN": {
        name: "许可证与署名导出",
        summary: "一键生成可直接粘贴到社交平台或视频简介的署名与授权清单",
        description: "筛选已注册资产的许可条款与署名格式，支持导出为 Markdown、纯文本、VRChat/视频简介及 CSV。"
      },
      "zh-TW": {
        name: "授權條款與署名匯出",
        summary: "一鍵產生可直接貼到社群或影片說明欄的署名與授權清單",
        description: "篩選已註冊資產的授權條件與署名格式，支援匯出為 Markdown、純文字、VRChat/影片說明欄及 CSV。"
      }
    },
    "official-outfit-checklist": {
      ja: {
        name: "VRChat 改変チェックリスト",
        summary: "VRChat へアップロードする前の確認項目をチェックリストで管理",
        description: "PhysBone・シェーダー・テクスチャ軽量化・クレジット確認などのアップロード前チェック項目を管理します。"
      },
      en: {
        name: "VRChat Avatar Checklist",
        summary: "Track pre-upload checks for your VRChat avatar with a simple checklist",
        description: "Manage pre-upload checks such as PhysBone setup, shaders, texture optimization, and credit verification."
      },
      ko: {
        name: "VRChat 개변 체크리스트",
        summary: "VRChat 업로드 전에 확인할 항목을 체크리스트로 간편하게 관리",
        description: "PhysBone, 셰이더, 텍스처 경량화, 크레딧 확인 등 업로드 전 점검 항목을 관리합니다."
      },
      "zh-CN": {
        name: "VRChat 改模检查清单",
        summary: "用清单管理上传 VRChat 前需要确认的各项细节",
        description: "管理上传前的各项检查，包括 PhysBone、着色器、贴图轻量化与署名确认等。"
      },
      "zh-TW": {
        name: "VRChat 改模檢查清單",
        summary: "用清單管理上傳 VRChat 前需要確認的各項細節",
        description: "管理上傳前的各項檢查，包括 PhysBone、著色器、貼圖輕量化與署名確認等。"
      }
    },
    "official-site-templates": {
      ja: {
        name: "他サイト登録テンプレート",
        summary: "BOOTH 以外の海外ショップ（Gumroad 等）で買った商品も簡単登録",
        description: "Gumroad / Payhip / Jinxxy / Sketchfab / Fantia / itch.io など BOOTH・VTYLE 以外の配布元テンプレートで共通登録 JSON を生成します。"
      },
      en: {
        name: "Other Storefront Templates",
        summary: "Easily register assets bought from Gumroad, Jinxxy, itch.io, and other shops",
        description: "Generate standard registration JSON using templates for non-BOOTH/VTYLE storefronts such as Gumroad, Payhip, Jinxxy, Sketchfab, Fantia, and itch.io."
      },
      ko: {
        name: "외부 사이트 등록 템플릿",
        summary: "BOOTH 외 해외 샵(Gumroad 등)에서 구매한 상품도 쉽게 등록",
        description: "Gumroad / Payhip / Jinxxy / Sketchfab / Fantia / itch.io 등 BOOTH 및 VTYLE 외 배포처 템플릿으로 공통 등록 JSON을 생성합니다."
      },
      "zh-CN": {
        name: "其他站点注册模板",
        summary: "轻松登记在 Gumroad 等非 BOOTH 平台购买的商品",
        description: "使用 Gumroad / Payhip / Jinxxy / Sketchfab / Fantia / itch.io 等 BOOTH 与 VTYLE 之外的平台模板生成通用注册 JSON。"
      },
      "zh-TW": {
        name: "其他站點登錄範本",
        summary: "輕鬆登錄於 Gumroad 等非 BOOTH 平台購買的商品",
        description: "使用 Gumroad / Payhip / Jinxxy / Sketchfab / Fantia / itch.io 等 BOOTH 與 VTYLE 以外的平台範本產生通用登錄 JSON。"
      }
    },
    "official-theme-pack": {
      ja: {
        name: "カスタムテーマスタジオ（テーマパック）",
        summary: "アプリの色・壁紙（画像/GIF/動画）・文字フォントを自分好みに着せ替え",
        description: "配色・背景メディア（静止画/GIF/動画）・すりガラス透過・角丸・手持ちカスタムフォント（.ttf/.otf/.woff2）まで自由にカスタマイズできます。"
      },
      en: {
        name: "Custom Theme Studio (Theme Pack)",
        summary: "Personalize app colors, wallpapers (image/GIF/video), and fonts freely",
        description: "Customize colors, background media (image/GIF/video), frosted glass opacity, corner radius, and your own custom fonts (.ttf/.otf/.woff2)."
      },
      ko: {
        name: "커스텀 테마 스튜디오 (테마 팩)",
        summary: "앱 색상, 배경(이미지/GIF/동영상), 글꼴을 내 취향대로 꾸미기",
        description: "색상, 배경 미디어(이미지/GIF/동영상), 반투명 유리 효과, 모서리 둥글기, 사용자 정의 폰트(.ttf/.otf/.woff2)까지 자유롭게 꾸밀 수 있습니다."
      },
      "zh-CN": {
        name: "自定义主题工作室（主题包）",
        summary: "自由更换应用配色、壁纸（图片/GIF/视频）和字体外观",
        description: "自由定制配色、背景媒体（图片/GIF/视频）、毛玻璃透明、圆角以及本地自定义字体（.ttf/.otf/.woff2）。"
      },
      "zh-TW": {
        name: "自訂主題工作室（主題包）",
        summary: "自由更換應用程式配色、桌布（圖片/GIF/影片）與字型外觀",
        description: "自由自訂配色、背景媒體（圖片/GIF/影片）、毛玻璃透明、圓角以及本機自訂字型（.ttf/.otf/.woff2）。"
      }
    },
    "official-unused-assets": {
      ja: {
        name: "未使用・整理候補診断",
        summary: "重複して登録した商品や整理できていないアセットを見つけてお掃除",
        description: "未設定項目・類似名/同一 BOOTH ID 重複候補・長期未メモ放置アセットを読み取り専用で診断し、優先度付きレポートを出力します。"
      },
      en: {
        name: "Unused & Cleanup Diagnostics",
        summary: "Find duplicate items and unorganized assets to tidy up your library",
        description: "Read-only diagnostics for missing fields, similar names / duplicate BOOTH IDs, and long-unnoted assets, with a prioritized cleanup report."
      },
      ko: {
        name: "미사용 / 정리 후보 진단",
        summary: "중복 등록되었거나 정리되지 않은 에셋을 찾아 깔끔하게 정돈",
        description: "미설정 항목, 유사 이름/동일 BOOTH ID 중복 후보, 장기간 메모 없는 에셋을 읽기 전용으로 진단해 우선순위 리포트를 출력합니다."
      },
      "zh-CN": {
        name: "未使用与整理候选诊断",
        summary: "找出重复登记或长期未整理的资产，轻松清理资源库",
        description: "以只读方式诊断未填写项、相似名称/相同 BOOTH ID 重复候选及长期无备注资产，并输出按优先级排序的报告。"
      },
      "zh-TW": {
        name: "未使用與整理候選診斷",
        summary: "找出重複登錄或長期未整理的資產，輕鬆清理資源庫",
        description: "以唯讀方式診斷未填寫項、相似名稱/相同 BOOTH ID 重複候選及長期無備註資產，並輸出依優先順序排列的報告。"
      }
    },
    "official-update-diff-view": {
      ja: {
        name: "更新差分ビュー",
        summary: "以前と比べてどのアセットが増えた・変わったかを一覧で見比べ",
        description: "ライブラリ構成やファイル一覧のスナップショットを世代管理付きで保存し、追加・削除・変更の差分を色分け表示・Markdown 出力します。"
      },
      en: {
        name: "Update Diff View",
        summary: "Compare what assets were added, removed, or changed since last time",
        description: "Save versioned snapshots of your library structure and file list, highlight added/removed/changed items, and export diffs to Markdown."
      },
      ko: {
        name: "업데이트 차이 보기",
        summary: "이전과 비교해 어떤 에셋이 늘거나 바뀌었는지 한눈에 비교",
        description: "라이브러리 구성과 파일 목록 스냅샷을 세대별로 저장하고 추가/삭제/변경 차이를 색상으로 표시하며 Markdown으로 내보냅니다."
      },
      "zh-CN": {
        name: "更新差异视图",
        summary: "直观对比与上次相比新增、删除或变更了哪些资产",
        description: "按版本保存资源库结构与文件列表快照，用颜色区分新增、删除与变更差异，并支持导出为 Markdown。"
      },
      "zh-TW": {
        name: "更新差異檢視",
        summary: "直覺對比與上次相比新增、刪除或變更了哪些資產",
        description: "依版本儲存資源庫結構與檔案清單快照，以色彩區分新增、刪除與變更差異，並支援匯出為 Markdown。"
      }
    }
  };

  function getLocalizedPluginName(p) {
    if (!p) return "";
    const id = typeof p === "string" ? p : p.id;
    const entry = id && BUNDLED_PLUGIN_I18N[id];
    if (entry) {
      const lang = getActiveUiLang();
      if (entry[lang]?.name) return entry[lang].name;
      if (entry.en?.name) return entry.en.name;
    }
    return (typeof p === "object" && p.name) || id || "";
  }

  function getLocalizedPluginSummary(p) {
    if (!p) return "";
    const id = typeof p === "string" ? p : p.id;
    const entry = id && BUNDLED_PLUGIN_I18N[id];
    if (entry) {
      const lang = getActiveUiLang();
      if (entry[lang]?.summary) return entry[lang].summary;
      if (entry.en?.summary) return entry.en.summary;
    }
    return "";
  }

  function getLocalizedPluginDesc(p) {
    if (!p || typeof p !== "object") return "";
    const entry = p.id && BUNDLED_PLUGIN_I18N[p.id];
    if (entry) {
      const lang = getActiveUiLang();
      if (entry[lang]?.description) return entry[lang].description;
      if (entry.en?.description) return entry.en.description;
    }
    return p.description || "";
  }

  // plus/i18n/labels.js
  // Columns follow EXTENSION_LANGS. Keep these available even when the bridge is offline.
  const EXTENSION_LABELS = {
    settingsError: ["設定を保存できませんでした","Could not save settings","설정을 저장하지 못했습니다","无法保存设置","無法儲存設定"],
    bgUrlInvalid: ["背景画像は data:image/*;base64,... 形式のみ対応しています","Background image must be a data:image/*;base64,... URL","배경 이미지는 data:image/*;base64,... 형식만 지원합니다","背景图片仅支持 data:image/*;base64,... 格式","背景圖片僅支援 data:image/*;base64,... 格式"],
    shortcutConflict: ["ほかの操作に割り当て済みのキーです","Keys already assigned to other actions","다른 동작에 이미 할당된 키입니다","这些按键已分配给其他操作","這些按鍵已指派給其他操作"],
    shortcutInvalid: ["キーの形式が正しくありません","Invalid shortcut format","단축키 형식이 잘못되었습니다","快捷键格式不正确","快速鍵格式不正確"],
    shortcutSaveError: ["ショートカット設定を保存できませんでした","Could not save shortcuts","단축키 설정을 저장하지 못했습니다","无法保存快捷键设置","無法儲存快速鍵設定"],
    shortcutLocalError: ["ショートカット設定をアプリ内に保存できませんでした","Could not save shortcuts locally","단축키 설정을 앱에 저장하지 못했습니다","无法在本地保存快捷键设置","無法在本機儲存快速鍵設定"],
    shortcutLocalSaved: ["ショートカット設定をアプリ内に保存しました。再接続時に同期します","Shortcuts saved locally. They will sync on reconnect.","단축키 설정을 앱에 저장했습니다. 다시 연결되면 동기화됩니다.","快捷键设置已保存在本地，重新连接后将同步","快速鍵設定已儲存在本機，重新連線後將同步"],
    shortcutSaved: ["ショートカット設定を保存しました","Shortcuts saved","단축키 설정을 저장했습니다","快捷键设置已保存","快速鍵設定已儲存"],
    languageError: ["言語設定を保存できませんでした","Could not save language settings","언어 설정을 저장하지 못했습니다","无法保存语言设置","無法儲存語言設定"],
    languageUnsynced: ["表示言語をローカルブリッジへ同期できませんでした（ダッシュボードと言語が異なる場合があります）","Could not sync display language to the local bridge (dashboard language may differ)","표시 언어를 로컬 브리지와 동기화하지 못했습니다(대시보드와 언어가 다를 수 있습니다)","无法将显示语言同步到本地桥接服务（控制面板语言可能不一致）","無法將顯示語言同步至本機橋接服務（儀表板語言可能不一致）"],
    migrationPreviewTitle: ["復元プレビュー","Restore preview","복원 미리보기","恢复预览","還原預覽"],
    migrationPreviewExportedAt: ["書き出し日時","Exported at","내보낸 일시","导出时间","匯出時間"],
    migrationPreviewBoxes: ["ボックス","Boxes","박스","盒子","盒子"],
    migrationPreviewMatched: ["ボックス紐付け一致","Matched box links","박스 연결 일치","盒子关联匹配","盒子連結相符"],
    migrationPreviewUnmatched: ["未一致","Unmatched","미일치","未匹配","未相符"],
    migrationPreviewShared: ["未所持共有リスト","Unowned shared items","미보유 공유 목록","未拥有共享列表","未擁有共享清單"],
    migrationPreviewOutfits: ["コーデ","Outfits","코디","穿搭","穿搭"],
    migrationPreviewPlugins: ["プラグイン設定","Plugin settings","플러그인 설정","插件设置","外掛設定"],
    migrationPreviewCount: ["{count}件","{count}","{count}개","{count}项","{count}項"],
    migrationCancel: ["キャンセル","Cancel","취소","取消","取消"],
    migrationMerge: ["マージ復元（おすすめ・既存保持）","Merge restore (recommended, keep existing)","병합 복원(권장 · 기존 유지)","合并恢复（推荐·保留现有数据）","合併還原（推薦・保留現有資料）"],
    migrationReplace: ["上書き復元（事前バックアップ付）","Overwrite restore (with auto backup)","덮어쓰기 복원(사전 백업 포함)","覆盖恢复（含自动备份）","覆寫還原（含自動備份）"],
    title: ["KonoAsset+Plus 拡張機能","KonoAsset+Plus Extensions","KonoAsset+Plus 확장 기능","KonoAsset+Plus 扩展功能","KonoAsset+Plus 擴充功能"],
    settings: ["拡張設定・オン/オフ","Extension settings","확장 기능 설정","扩展设置","擴充功能設定"],
    theme: ["テーマ・カスタムCSS","Themes & custom CSS","테마 및 사용자 지정 CSS","主题与自定义 CSS","主題與自訂 CSS"],
    dashboard: ["拡張機能ダッシュボード","Extensions dashboard","확장 기능 대시보드","扩展控制面板","擴充功能儀表板"],
    tutorial: ["チュートリアル","Tutorial","사용 가이드","使用教程","使用教學"],
    refresh: ["状態を再確認","Refresh status","상태 다시 확인","重新检查状态","重新檢查狀態"],
    close: ["閉じる","Close","닫기","关闭","關閉"],
    checking: ["状態を確認中...","Checking status…","상태 확인 중…","正在检查状态…","正在檢查狀態…"],
    bridge: ["ローカルブリッジ連携","Local bridge","로컬 브리지 연결","本地桥接服务","本機橋接服務"],
    pending: ["確認中","Checking","확인 중","检查中","檢查中"],
    bridgeHelp: ["拡張機能バックエンド（127.0.0.1:{port}）との接続状態です。未起動の場合は Start_Bridge.bat を実行します。","Connection to the extension backend (127.0.0.1:{port}). Run Start_Bridge.bat if offline.","확장 기능 서버(127.0.0.1:{port})와의 연결 상태입니다. 연결되지 않으면 Start_Bridge.bat를 실행하세요.","显示与扩展服务（127.0.0.1:{port}）的连接状态。未启动时请运行 Start_Bridge.bat。","顯示與擴充服務（127.0.0.1:{port}）的連線狀態。若未啟動，請執行 Start_Bridge.bat。"],
    bridgePortLabel: ["ポート番号 ({minPort}–{maxPort})","Port ({minPort}–{maxPort})","포트 번호 ({minPort}–{maxPort})","端口号 ({minPort}–{maxPort})","連接埠號 ({minPort}–{maxPort})"],
    bridgePortApply: ["変更して再起動（認証同期）","Apply & Restart (Sync Auth)","변경 후 재시작 (인증 동기화)","应用并重启（同步认证）","套用並重啟（同步認證）"],
    bridgePortReset: ["既定({defaultPort})","Default ({defaultPort})","기본값({defaultPort})","默认({defaultPort})","預設({defaultPort})"],
    bridgePortSuggest: ["空きポート {port} を使用","Use free port {port}","빈 포트 {port} 사용","使用空闲端口 {port}","使用空閒連接埠 {port}"],
    bridgePortChecking: ["空き状況を確認中...","Checking port...","포트 확인 중...","正在检测端口...","正在偵測連接埠..."],
    bridgePortFree: ["ポート {port} は使用可能です。","Port {port} is available.","포트 {port}을(를) 사용할 수 있습니다.","端口 {port} 可用。","連接埠 {port} 可用。"],
    bridgePortInUseBridge: ["現在 KonoAsset Bridge がポート {port} で稼働中です。","KonoAsset Bridge is currently running on port {port}.","현재 KonoAsset Bridge가 포트 {port}에서 실행 중입니다.","KonoAsset Bridge 当前正在端口 {port} 运行。","KonoAsset Bridge 目前正在連接埠 {port} 執行。"],
    bridgePortConflict: ["警告: ポート {port} は他のアプリが使用中です。別のポートを選んでください。","Warning: Port {port} is already in use by another app. Choose a different port.","경고: 포트 {port}은(는) 다른 앱에서 사용 중입니다. 다른 포트를 선택하세요.","警告：端口 {port} 已被其他应用占用，请更换其他端口。","警告：連接埠 {port} 已被其他應用程式佔用，請更換其他連接埠。"],
    bridgePortInvalidRange: ["ポート番号は {minPort}〜{maxPort} の整数で指定してください。","Port must be an integer between {minPort} and {maxPort}.","포트 번호는 {minPort}~{maxPort} 범위의 정수여야 합니다.","端口号必须为 {minPort}–{maxPort} 的整数。","連接埠號必須為 {minPort}–{maxPort} 的整數。"],
    bridgePortReserved: ["ポート {reservedPort} はテスト専用のため指定できません。別の番号を選んでください。","Port {reservedPort} is reserved for testing. Choose another port.","포트 {reservedPort}는 테스트 전용이므로 사용할 수 없습니다.","端口 {reservedPort} 为测试保留端口，无法使用。","連接埠 {reservedPort} 為測試保留連接埠，無法使用。"],
    bridgePortRestarting: ["ポート {port} に切り替えてブリッジを再起動中...","Switching to port {port} and restarting bridge...","포트 {port}(으)로 전환하여 브리지를 재시작하는 중...","正在切换至端口 {port} 并重启桥接...","正在切換至連接埠 {port} 並重啟橋接..."],
    bridgePortSaved: ["ポート {port} で再起動し、Web 拡張の自動認証同期（60 秒間）を開始しました。","Restarted on port {port} and opened Web extension auto-auth sync (60s).","포트 {port}에서 재시작하고 웹 확장 자동 인증 동기화(60초)를 시작했습니다.","已在端口 {port} 重启并开启浏览器扩展自动认证同步（60 秒）。","已在連接埠 {port} 重啟並開啟瀏覽器擴充自動認證同步（60 秒）。"],
    bridgePortExternalNotice: ["ポート {port} を保存しました。外部起動中のブリッジを手動で再起動すると反映されます。","Saved port {port}. Restart your externally launched bridge to apply.","포트 {port}을(를) 저장했습니다. 외부에서 실행한 브리지를 재시작하면 적용됩니다.","已保存端口 {port}。请手动重启外部启动的桥接以生效。","已儲存連接埠 {port}。請手動重啟外部啟動的橋接以套用。"],
    bridgePortFailed: ["ポート変更に失敗しました（元のポート {port} に戻しました）。","Failed to switch port (reverted to {port}).","포트 변경에 실패했습니다(기존 포트 {port}으로 복원됨).","端口更改失败（已恢复为原端口 {port}）。","連接埠變更失敗（已還原為原連接埠 {port}）。"],
    bridgePortExtSyncHint: ["※ ブラウザ拡張側も自動で新しいポート（{port}）へ追従します。読み取り専用環境などで同期されない場合のみ、拡張ポップアップで手動入力してください。","* The browser extension automatically follows port {port}. Only enter it manually in the extension popup if auto-sync is blocked (e.g. read-only folder).","* 브라우저 확장도 새 포트({port})를 자동으로 따라갑니다. 읽기 전용 환경 등에서 동기화되지 않을 때만 확장 팝업에서 수동 입력하세요.","* 浏览器扩展会自动同步至新端口（{port}）。仅在只读环境等无法自动同步时，才需在扩展弹窗中手动输入。","* 瀏覽器擴充會自動同步至新連接埠（{port}）。僅在唯讀環境等無法自動同步時，才需於擴充彈窗中手動輸入。"],
    extSettingsIoTitle: ["拡張機能設定のエクスポート／インポート","Export / Import Extension Settings","확장 기능 설정 내보내기 / 가져오기","导出 / 导入扩展设置","匯出 / 匯入擴充功能設定"],
    extSettingsIoDesc: ["テーマ・カスタムCSS・表示言語・ショートカット・BOOTH連携トグルなどの拡張設定をJSONでバックアップ／復元します（トークンやローカルパスは含みません）。","Back up or restore extension settings (theme, custom CSS, language, shortcuts, BOOTH toggles) as JSON. Tokens and local paths are never exported.","테마·사용자 지정 CSS·언어·단축키·BOOTH 연동 토글 등 확장 설정을 JSON으로 백업/복원합니다(토큰 및 로컬 경로 제외).","以 JSON 格式备份或恢复主题、自定义 CSS、语言、快捷键与 BOOTH 联动开关等扩展设置（不包含令牌或本地路径）。","以 JSON 格式備份或還原主題、自訂 CSS、語言、快捷鍵與 BOOTH 連動開關等擴充設定（不含權杖或本機路徑）。"],
    extSettingsIoExport: ["設定をエクスポート (.json)","Export Settings (.json)","설정 내보내기 (.json)","导出设置 (.json)","匯出設定 (.json)"],
    extSettingsIoImport: ["設定をインポート...","Import Settings...","설정 가져오기...","导入设置...","匯入設定..."],
    extSettingsIoApply: ["選択した項目を適用","Apply Selected","선택 항목 적용","应用所选项目","套用選取項目"],
    extSettingsIoCancel: ["キャンセル","Cancel","취소","取消","取消"],
    extSettingsIoOptUi: ["テーマ・言語・アプリ内ショートカット","Theme, Language & App Shortcuts","테마·언어·앱 내 단축키","主题、语言与应用内快捷键","主題、語言與應用內快捷鍵"],
    extSettingsIoOptCss: ["カスタム CSS も適用する（任意・既定 OFF）","Also apply Custom CSS (optional, off by default)","사용자 지정 CSS도 적용(선택·기본 꺼짐)","同时应用自定义 CSS（可选，默认关闭）","同時套用自訂 CSS（選用，預設關閉）"],
    extSettingsIoWarnCss: ["注意: 外部ファイル由来のカスタム CSS は表示改変や意図しない挙動の原因となるため、内容を確認できる場合のみ有効にしてください。","Warning: Custom CSS from external files can alter UI appearance or behavior. Only enable this if you trust and have reviewed the CSS.","주의: 외부 파일의 사용자 지정 CSS는 화면 변조나 예기치 않은 동작을 유발할 수 있으므로 내용을 확인한 경우에만 활성화하세요.","注意：来自外部文件的自定义 CSS 可能会篡改界面或引发意外行为，请仅在确认内容安全后启用。","注意：來自外部檔案的自訂 CSS 可能篡改介面或導致非預期行為，請僅在確認內容安全後啟用。"],
    extSettingsIoOptBridge: ["ローカルブリッジ連携設定（BOOTH自動モード・Unityホットキー等）","Local Bridge Settings (BOOTH toggles, Unity hotkey, etc.)","로컬 브리지 연동 설정(BOOTH 자동 모드·Unity 핫키 등)","本地桥接设置（BOOTH 自动模式、Unity 快捷键等）","本機橋接設定（BOOTH 自動模式、Unity 熱鍵等）"],
    extSettingsIoOptPort: ["ローカルブリッジのポート番号も変更する ({port})","Also switch Local Bridge port ({port})","로컬 브리지 포트 번호도 변경 ({port})","同时更改本地桥接端口号 ({port})","同時變更本機橋接連接埠號 ({port})"],
    extSettingsIoExportOk: ["拡張機能設定をエクスポートしました。","Exported extension settings.","확장 기능 설정을 내보냈습니다.","已导出扩展设置。","已匯出擴充功能設定。"],
    extSettingsIoExportOffline: ["UI設定をエクスポートしました（ブリッジ未接続のため連携トグルは除外）。","Exported UI settings (bridge toggles omitted while offline).","UI 설정을 내보냈습니다(브리지 미연결로 연동 토글 제외).","已导出 UI 设置（桥接未连接，已跳过桥接开关）。","已匯出 UI 設定（橋接未連線，已略過橋接開關）。"],
    extSettingsIoErrSize: ["ファイルサイズが大きすぎます（上限 512KB）。","File is too large (max 512 KB).","파일 크기가 너무 큽니다(최대 512KB).","文件过大（上限 512KB）。","檔案過大（上限 512KB）。"],
    extSettingsIoErrFormat: ["KonoAsset+Plus の拡張機能設定ファイルではありません。","Not a valid KonoAsset+Plus extension settings file.","올바른 KonoAsset+Plus 확장 기능 설정 파일이 아닙니다.","不是有效的 KonoAsset+Plus 扩展设置文件。","不是有效的 KonoAsset+Plus 擴充功能設定檔。"],
    extSettingsIoPreviewHead: ["インポート内容のプレビュー（エクスポート日時: {date}）","Import preview (exported: {date})","가져오기 미리보기(내보낸 시각: {date})","导入内容预览（导出时间：{date}）","匯入內容預覽（匯出時間：{date}）"],
    extSettingsIoNoSelection: ["適用する項目を1つ以上チェックしてください。","Select at least one section to apply.","적용할 항목을 1개 이상 선택하세요.","请至少勾选一项要应用的设置。","請至少勾選一項要套用的設定。"],
    extSettingsIoApplyOk: ["選択した拡張機能設定をインポートしました。","Imported selected extension settings.","선택한 확장 기능 설정을 가져왔습니다.","已导入所选扩展设置。","已匯入選取的擴充功能設定。"],
    extSettingsIoApplyPartial: ["UI設定を反映しました（一部項目はブリッジ未接続のためスキップ）。","Applied UI settings (some items skipped while bridge is offline).","UI 설정을 적용했습니다(브리지 미연결로 일부 항목 건너뜀).","已应用 UI 设置（桥接未连接，部分项目已跳过）。","已套用 UI 設定（橋接未連線，部分項目已略過）。"],
    plusUpdaterTitle: ["KonoAsset+Plus 自動アップデート","KonoAsset+Plus Auto-Update","KonoAsset+Plus 자동 업데이트","KonoAsset+Plus 自动更新","KonoAsset+Plus 自動更新"],
    plusUpdaterDesc: ["KonoAsset+Plus 本体の GitHub Releases 向け更新チャンネル設定と手動確認を行います（一般設定と連動します）。","Configure the KonoAsset+Plus GitHub Releases update channel and check manually (synced with General Settings).","KonoAsset+Plus 본체의 GitHub Releases 업데이트 채널 설정 및 수동 확인을 수행합니다(일반 설정과 연동).","设置 KonoAsset+Plus 本体的 GitHub Releases 更新频道并手动检查更新（与常规设置同步）。","設定 KonoAsset+Plus 本體的 GitHub Releases 更新頻道並手動檢查更新（與一般設定同步）。"],
    plusUpdaterChannelStable: ["安定版 (Stable)","Stable","안정판 (Stable)","稳定版 (Stable)","穩定版 (Stable)"],
    plusUpdaterChannelPreRelease: ["プレリリース版 (Pre-Release)","Pre-Release","프리릴리스 (Pre-Release)","预发布版 (Pre-Release)","預先發行版 (Pre-Release)"],
    plusUpdaterChannelDisabled: ["アップデートしない","Do not update","업데이트 안 함","不更新","不更新"],
    plusUpdaterCheckNow: ["今すぐ確認","Check Now","지금 확인","立即检查","立即檢查"],
    plusUpdaterChecking: ["更新を確認中...","Checking for updates...","업데이트 확인 중...","正在检查更新...","正在檢查更新..."],
    plusUpdaterUpToDate: ["最新版です (v{current})","Up to date (v{current})","최신 버전입니다 (v{current})","已是最新版本 (v{current})","已是最新版本 (v{current})"],
    plusUpdaterUpdateAvailable: ["新しいバージョン v{latest} が利用可能です（現在: v{current}）","Update available: v{latest} (current: v{current})","새 버전 v{latest}을(를) 사용할 수 있습니다(현재: v{current})","发现新版本 v{latest}（当前：v{current}）","發現新版本 v{latest}（目前：v{current}）"],
    plusUpdaterNotConfigured: ["自動更新無効（手動更新のみ）: 配布先 URL と公開鍵が未設定です (v{current})","Auto-update disabled (manual updates only): release endpoint and public key are not configured (v{current})","자동 업데이트 비활성화(수동 업데이트만 가능): 배포 URL과 공개 키가 설정되지 않았습니다 (v{current})","自动更新已禁用（仅手动更新）：尚未配置发布 URL 和公钥 (v{current})","自動更新已停用（僅手動更新）：尚未設定發佈 URL 與公開金鑰 (v{current})"],
    plusUpdaterDisabled: ["自動アップデートは無効です（更新確認の通信を行いません）","Auto-update is disabled (no update network requests are made).","자동 업데이트가 비활성화되어 있습니다(업데이트 확인 통신을 하지 않음).","自动更新已禁用（不会发起更新检查通信）。","自動更新已停用（不會發起更新檢查連線）。"],
    plusUpdaterAlreadyChecking: ["すでに更新を確認中です...","An update check is already in progress...","이미 업데이트를 확인 중입니다...","已在检查更新中...","已在檢查更新中..."],
    plusUpdaterError: ["確認エラー: {error}","Check failed: {error}","확인 오류: {error}","检查失败：{error}","檢查失敗：{error}"],
    plusUpdaterUnavailable: ["アップデーター連携が利用できません（アプリ再起動後に再試行してください）","Updater bridge is unavailable (please restart the app and try again).","업데이터 연동을 사용할 수 없습니다(앱을 재시작한 후 다시 시도하세요).","无法连接更新程序（请重启应用后重试）。","無法連線更新程式（請重新啟動應用程式後再試）。"],
    openDashboard: ["ダッシュボードを開く","Open dashboard","대시보드 열기","打开控制面板","開啟儀表板"],
    language: ["表示言語 / Language","Display language","표시 언어 / Language","显示语言 / Language","顯示語言 / Language"],
    languageHelp: ["ダッシュボード・拡張機能UIと同期します（「本家に合わせる」は KonoAsset+Plus 本体の言語を使用）。","Applies to extensions and the dashboard. Auto follows KonoAsset+Plus.","확장 기능과 대시보드에 적용됩니다. 자동을 선택하면 KonoAsset+Plus의 언어를 따릅니다.","同步扩展和控制面板的语言。自动模式跟随 KonoAsset+Plus。","同步擴充功能和儀表板的語言。自動模式會跟隨 KonoAsset+Plus。"],
    auto: ["本家に合わせる (Auto)","Match app (Auto)","앱 언어 따르기 (자동)","跟随应用（自动）","跟隨應用程式（自動）"],
    booth: ["ブラウザ拡張機能（BOOTH 自動モード）","Browser extension (BOOTH auto mode)","브라우저 확장 프로그램(BOOTH 자동 모드)","浏览器扩展（BOOTH 自动模式）","瀏覽器擴充功能（BOOTH 自動模式）"],
    boothHelp: ["BOOTH の商品ページを開いたときに購入済み／未購入を自動判定して取り込みます（既定オフ）。","Detect purchase status and import items when you open a BOOTH product page. Off by default.","BOOTH 상품 페이지를 열면 구매 여부를 확인하고 상품 정보를 가져옵니다. 기본값은 꺼짐입니다.","打开 BOOTH 商品页时自动判断购买状态并导入。默认关闭。","開啟 BOOTH 商品頁時自動判斷購買狀態並匯入。預設關閉。"],
    register: ["BOOTH 購入済み商品の自動登録","Automatically register BOOTH purchases","BOOTH 구매 상품 자동 등록","自动登记已购买的 BOOTH 商品","自動登錄已購買的 BOOTH 商品"],
    registerHelp: ["購入済みと判定された商品を自動でカテゴリ分別・共通素体展開して KonoAsset へ登録します。","Categorize purchases, expand shared bodies and register items in KonoAsset.","구매한 상품을 자동으로 분류하고 공용 바디 정보를 적용해 KonoAsset에 등록합니다.","自动分类已购商品，展开共用素体并登记到 KonoAsset。","自動分類已購商品，展開共用素體並登錄至 KonoAsset。"],
    capture: ["未購入ページも自動取得する（既定オフ）","Also capture unpurchased items (off by default)","미구매 상품도 자동 수집(기본값 꺼짐)","也自动获取未购商品（默认关闭）","也自動擷取未購商品（預設關閉）"],
    captureHelp: ["オフのときは、ただ閲覧しただけの未購入BOOTHページを自動送信・登録しません。","When off, browsing unpurchased BOOTH items will not send or register them.","끄면 구매하지 않은 BOOTH 상품은 페이지를 열어도 자동 전송되거나 등록되지 않습니다.","关闭后，浏览未购买的 BOOTH 商品时不会自动发送或登记。","關閉後，瀏覽未購買的 BOOTH 商品時不會自動傳送或登錄。"],
    customTheme: ["カスタムテーマ","Custom theme","사용자 지정 테마","自定义主题","自訂主題"],
    unset: ["未設定","Not configured","미설정","未设置","未設定"],
    themeHelp: ["オフにすると本家 KonoAsset の標準テーマ（ライト／ダーク）が使われます。","Turn off to use the standard KonoAsset light or dark theme.","끄면 KonoAsset 기본 테마(라이트 또는 다크)를 사용합니다.","关闭后使用 KonoAsset 默认浅色或深色主题。","關閉後使用 KonoAsset 預設淺色或深色主題。"],
    watch: ["フォルダ監視＆重複検出","Folder monitoring & duplicate detection","폴더 모니터링 및 중복 검사","文件夹监控与重复检测","資料夾監控與重複偵測"],
    watchHelp: ["指定フォルダのダウンロードを監視し、SHA-256 で重複チェックを行います。","Monitor downloads in selected folders and check for duplicates using SHA-256.","지정한 폴더의 다운로드를 모니터링하고 SHA-256으로 중복 파일을 확인합니다.","监控指定文件夹中的下载并使用 SHA-256 查重。","監控指定資料夾中的下載並使用 SHA-256 檢查重複檔案。"],
    details: ["詳細設定","Advanced settings","상세 설정","详细设置","詳細設定"],
    unity: ["Unity プロジェクト受け渡し","Send to Unity","Unity 프로젝트로 전송","发送到 Unity 项目","傳送至 Unity 專案"],
    unityHelp: ["アセットやコーデを Unity プロジェクトの KonoAsset_Inbox へワンクリックで送る設定状況です。","Check setup for sending assets and outfits to KonoAsset_Inbox in a Unity project with one click.","에셋과 코디를 Unity 프로젝트의 KonoAsset_Inbox로 한 번에 보내는 설정을 확인합니다.","查看将资源和搭配一键发送到 Unity 项目 KonoAsset_Inbox 的设置。","查看將資源和穿搭一鍵傳送到 Unity 專案 KonoAsset_Inbox 的設定。"],
    data: ["KonoAsset データフォルダ連携","KonoAsset data folder","KonoAsset 데이터 폴더 연결","KonoAsset 数据文件夹","KonoAsset 資料夾"],
    dataHelp: ["拡張機能側が参照している KonoAsset のデータ保存先フォルダの設定状況です。","Check the KonoAsset data folder used by extensions.","확장 기능에서 사용하는 KonoAsset 데이터 폴더 설정을 확인합니다.","查看扩展使用的 KonoAsset 数据文件夹设置。","查看擴充功能使用的 KonoAsset 資料夾設定。"],
    preset: ["プリセットテーマ","Theme preset","테마 프리셋","预设主题","預設主題"],
    background: ["背景画像 URL（https:// / http:// / data:image/ のみ）","Background URL (https://, http://, data:image/)","배경 이미지 URL(https://, http://, data:image/만 지원)","背景图片网址（仅限 https://、http://、data:image/）","背景圖片網址（僅限 https://、http://、data:image/）"],
    opacity: ["背景の不透明度:","Background opacity:","배경 불투명도:","背景不透明度：","背景不透明度："],
    blur: ["背景のぼかし (px):","Background blur (px):","배경 흐림 (px):","背景模糊 (px)：","背景模糊 (px)："],
    css: ["カスタム CSS（入力するとリアルタイム反映）","Custom CSS (live preview)","사용자 지정 CSS(실시간 적용)","自定义 CSS（实时生效）","自訂 CSS（即時套用）"],
    save: ["保存して閉じる","Save and close","저장 후 닫기","保存并关闭","儲存並關閉"],
    reset: ["標準テーマに戻す","Restore defaults","기본값으로 복원","恢复默认设置","還原預設值"],
    nav: ["拡張機能","Extensions","확장 기능","扩展功能","擴充功能"],
    connected: ["接続済み","Connected","연결됨","已连接","已連線"],
    on: ["オン","On","켜짐","开启","開啟"],
    off: ["オフ","Off","꺼짐","关闭","關閉"],
    configured: ["設定済み","Configured","설정됨","已设置","已設定"],
    folders: ["監視フォルダ","Watched folders","모니터링 폴더","监控文件夹","監控資料夾"],
    projects: ["プロジェクト","Projects","프로젝트","项目","專案"],
    linked: ["連携データ","Linked data","연결된 데이터","关联数据","連結資料"],
    setFolder: ["ダッシュボードの「設定」タブでデータフォルダを設定してください。","Set a data folder in dashboard settings.","대시보드 설정에서 데이터 폴더를 지정하세요.","请在控制面板设置中指定数据文件夹。","請在儀表板設定中指定資料夾。"],
    stopped: ["未起動","Offline","실행 안 됨","未启动","未啟動"],
    offline: ["未接続","Disconnected","연결 안 됨","未连接","未連線"],
    offlineHelp: ["ローカルブリッジが未起動です。Start_Bridge.bat を実行してから「状態を再確認」を押してください。","Run Start_Bridge.bat and select Refresh status to reconnect to the local bridge.","로컬 브리지가 실행되지 않았습니다. Start_Bridge.bat를 실행한 후 ‘상태 다시 확인’을 누르세요.","本地桥接服务未启动。请运行 Start_Bridge.bat 后点击“重新检查状态”。","本機橋接服務未啟動。請執行 Start_Bridge.bat 後點選「重新檢查狀態」。"],
    customCss: ["カスタムCSS","Custom CSS","사용자 지정 CSS","自定义 CSS","自訂 CSS"],
    default: ["水色アクセント (標準)","Sky blue (default)","하늘색(기본값)","天蓝色（默认）","天藍色（預設）"],
    original_pink: ["本家ピンク","Original pink","기본 분홍색","原版粉色","原版粉紅色"],
    discord: ["Discord Dark (Blurple)","Discord Dark (Blurple)","Discord Dark (Blurple)","Discord Dark (Blurple)","Discord Dark (Blurple)"],
    amoled: ["Midnight AMOLED (漆黒×シアン)","Midnight AMOLED","Midnight AMOLED","Midnight AMOLED","Midnight AMOLED"],
    sakura_dark: ["Sakura Dark (桜ピンク・ダーク)","Sakura Dark","사쿠라 다크","樱花深色","櫻花深色"],
    sakura_light: ["Sakura Light (桜パステル・ライト)","Sakura Light","사쿠라 라이트","樱花浅色","櫻花淺色"],
    cyber: ["Cyber Glass (ネオン透過)","Cyber Glass","사이버 글라스","霓虹玻璃","霓虹玻璃"],
    dashOfflineTitle: ["拡張機能ダッシュボードに未接続です","Extensions dashboard is offline","확장 기능 대시보드에 연결되지 않았습니다","扩展控制面板未连接","擴充功能儀表板未連線"],
    dashOfflineDesc: ["ダッシュボード・プラグイン・フォルダ監視を使うには、ローカルブリッジ（127.0.0.1:{port}）の起動が必要です。","The local bridge (127.0.0.1:{port}) must be running to use the dashboard, plugins, and folder monitoring.","대시보드, 플러그인, 폴더 모니터링을 사용하려면 로컬 브리지(127.0.0.1:{port})가 실행 중이어야 합니다.","使用控制面板、插件和文件夹监控需要启动本地桥接服务（127.0.0.1:{port}）。","使用儀表板、外掛與資料夾監控需要啟動本機橋接服務（127.0.0.1:{port}）。"],
    dashOfflineStep1: ["1. インストーラ版 / Portable 版は起動時に自動起動します。数秒待ってから「接続を再確認」を押してください。","1. Installer / Portable builds auto-start the bridge on launch. Wait a few seconds and click Refresh status.","1. 설치/포터블 버전은 실행 시 자동으로 시작됩니다. 잠시 후 ‘상태 다시 확인’을 눌러주세요.","1. 安装版/便携版会在启动时自动运行桥接服务。请稍等数秒后点击“重新检查状态”。","1. 安裝版/可攜版會在啟動時自動執行橋接服務。請稍候數秒後點選「重新檢查狀態」。"],
    dashOfflineStep2: ["2. 接続できない場合は、同梱の KonoAsset-Ext\\Start_Bridge.bat を実行してください（Python 3 が必要です）。","2. If it still stays offline, run KonoAsset-Ext\\Start_Bridge.bat (Python 3 is required).","2. 연결되지 않으면 동봉된 KonoAsset-Ext\\Start_Bridge.bat를 실행하세요 (Python 3 필요).","2. 若仍未连接，请运行随附的 KonoAsset-Ext\\Start_Bridge.bat（需要 Python 3）。","2. 若仍未連線，請執行隨附的 KonoAsset-Ext\\Start_Bridge.bat（需要 Python 3）。"],
    dashOfflineStep3: ["3. Addon ZIP を別途お使いの場合は、解凍した KonoAsset-Ext フォルダを本アプリと同じ場所へ配置して再起動してください。","3. If using the separate Addon ZIP, place the extracted KonoAsset-Ext folder next to this app and restart.","3. 별도 Addon ZIP을 사용하는 경우 압축을 푼 KonoAsset-Ext 폴더를 앱과 같은 위치에 두고 재시작하세요.","3. 如使用独立 Addon ZIP，请将解压后的 KonoAsset-Ext 文件夹放到应用同目录后重启。","3. 若使用獨立 Addon ZIP，請將解壓後的 KonoAsset-Ext 資料夾放到應用程式同目錄後重新啟動。"],
    bundledCount: ["導入済 {installed} / {total}","Installed {installed} / {total}","설치됨 {installed} / {total}","已安装 {installed} / {total}","已安裝 {installed} / {total}"],
    bundledEmpty: ["同梱プラグインが見つかりません。","No bundled plugins found.","동봉된 플러그인을 찾을 수 없습니다.","未找到内置插件。","找不到隨附外掛。"],
    bundledUpdateAvailable: ["更新あり (現在 v{version})","Update available (current v{version})","업데이트 있음 (현재 v{version})","有可用更新（当前 v{version}）","有可用更新（目前 v{version}）"],
    bundledInstalledOn: ["導入済・ON","Installed · ON","설치됨 · ON","已安装 · 开启","已安裝 · 開啟"],
    bundledInstalledOff: ["導入済・OFF","Installed · OFF","설치됨 · OFF","已安装 · 关闭","已安裝 · 關閉"],
    bundledNotInstalled: ["未導入","Not installed","미설치","未安装","未安裝"],
    bundledDataKept: ["保存データ保持中 ({count}項目)","Saved data kept ({count} keys)","저장 데이터 보관 중 ({count}개 항목)","保留已保存数据（{count} 项）","保留已儲存資料（{count} 項）"],
    bundledBtnUpdate: ["更新","Update","업데이트","更新","更新"],
    bundledBtnReinstall: ["再導入","Reinstall","재설치","重新安装","重新安裝"],
    bundledBtnInstallKeep: ["導入（データ引継）","Install (keep data)","설치 (데이터 유지)","安装（保留数据）","安裝（保留資料）"],
    bundledBtnInstall: ["導入","Install","설치","安装","安裝"],
    bundledInstallDone: ["公式プラグイン「{name}」を導入しました","Installed official plugin \"{name}\"","공식 플러그인 '{name}'을(를) 설치했습니다","已安装官方插件「{name}」","已安裝官方外掛「{name}」"],
    bundledOfflineInstall: ["ローカルブリッジ未接続のため導入できません。接続後に再試行してください。","Cannot install while the local bridge is offline. Reconnect and try again.","로컬 브리지가 연결되지 않아 설치할 수 없습니다. 연결 후 다시 시도하세요.","本地桥接服务未连接，无法安装。请连接后重试。","本機橋接服務未連線，無法安裝。請連線後再試。"],
    bundledInstallFailed: ["導入失敗: {error}","Install failed: {error}","설치 실패: {error}","安装失败：{error}","安裝失敗：{error}"],
    bundledOfflineHint: ["ローカルブリッジ（127.0.0.1:{port}）に未接続のため導入できません。ブリッジ接続後に「再スキャン」を押してください。","Cannot install while offline from the local bridge (127.0.0.1:{port}). Connect the bridge and click Rescan.","로컬 브리지(127.0.0.1:{port})에 연결되지 않아 설치할 수 없습니다. 브리지 연결 후 ‘다시 스캔’을 눌러주세요.","未连接到本地桥接服务（127.0.0.1:{port}），无法安装。请连接后点击“重新扫描”。","未連線至本機橋接服務（127.0.0.1:{port}），無法安裝。請連線後點選「重新掃描」。"],
    shortcutDisabled: ["無効","Disabled","비활성화","已禁用","已停用"],
    shortcutSummary: ["検索: {search} · Plus設定: {settings} · プラグイン: {plugins} · 一覧: {help}","Search: {search} · Plus Settings: {settings} · Plugins: {plugins} · Help: {help}","검색: {search} · Plus 설정: {settings} · 플러그인: {plugins} · 목록: {help}","搜索: {search} · Plus设置: {settings} · 插件: {plugins} · 列表: {help}","搜尋: {search} · Plus設定: {settings} · 外掛: {plugins} · 清單: {help}"],
    shortcutActionSearch: ["アセット検索へフォーカス","Focus asset search","에셋 검색으로 포커스","聚焦资源搜索","聚焦資產搜尋"],
    shortcutActionSearchAlt: ["アセット検索（サブ・入力欄外）","Focus asset search (alt, outside inputs)","에셋 검색 (보조 · 입력창 외)","聚焦资源搜索（备用·非输入框）","聚焦資產搜尋（備用·非輸入框）"],
    shortcutActionOpenSettings: ["KonoAsset+Plus 設定を開く","Open KonoAsset+Plus settings","KonoAsset+Plus 설정 열기","打开 KonoAsset+Plus 设置","開啟 KonoAsset+Plus 設定"],
    shortcutActionOpenDashboard: ["拡張ダッシュボードを開く","Open extensions dashboard","확장 대시보드 열기","打开扩展控制面板","開啟擴充儀表板"],
    shortcutActionOpenPlugins: ["プラグイン管理画面を開く","Open plugins manager","플러그인 관리 화면 열기","打开插件管理页面","開啟外掛管理畫面"],
    shortcutActionOpenHelp: ["ショートカット一覧を表示","Show keyboard shortcuts","단축키 목록 표시","显示快捷键列表","顯示快速鍵清單"],
    shortcutPlaceholder: ["無効（空欄）","Disabled (blank)","비활성화 (빈칸)","已禁用（留空）","已停用（留空）"],
    shortcutRecord: ["キー記録","Record key","키 기록","录制按键","錄製按鍵"],
    shortcutRecording: ["キー押下待ち...","Press a key...","키 입력 대기 중...","请按下按键...","請按下按鍵..."],
    shortcutClear: ["無効化","Disable","비활성화","禁用","停用"],
    shortcutDefault: ["既定","Default","기본값","默认","預設"],
    shortcutDefaultTitle: ["既定値: {key}","Default: {key}","기본값: {key}","默认值：{key}","預設值：{key}"],
    shortcutHelpTitle: ["ショートカットキー一覧","Keyboard shortcuts","단축키 목록","快捷键列表","快速鍵清單"],
    shortcutUnityRow: ["Unity ⇔ KonoAsset+Plus をワンキー切り替え（PC全体で有効）","Toggle Unity ⇔ KonoAsset+Plus (system-wide)","Unity ⇔ KonoAsset+Plus 원키 전환 (PC 전체 적용)","一键切换 Unity ⇔ KonoAsset+Plus（系统全局有效）","一鍵切換 Unity ⇔ KonoAsset+Plus（系統全域有效）"],
    shortcutEscRow: ["開いているモーダル・オーバーレイを閉じる","Close open modals and overlays","열려 있는 모달 및 오버레이 닫기","关闭当前打开的弹窗和浮层","關閉目前開啟的視窗與覆蓋層"],
    browserExtTitle: ["Web 連携（ブラウザ拡張かんたん導入）","Web Sync (Browser Extension Easy Setup)","웹 연동 (브라우저 확장 간편 설치)","网页联动（浏览器扩展快速安装）","網頁連動（瀏覽器擴充快速安裝）"],
    browserExtDesc: ["BOOTH・VTYLE と自動連携する Chrome / Edge 拡張を導入します。extension フォルダの中は開かず、フォルダごと指定してください（※ZIP 圧縮のままではブラウザが読み込めないため、展開済みの extension フォルダを選びます）。","Install the Chrome / Edge extension for BOOTH & VTYLE auto-sync. Select the extension folder itself without opening inside it (browsers cannot load a compressed ZIP directly; choose the unpacked extension folder).","BOOTH · VTYLE 자동 연동을 위한 Chrome / Edge 확장입니다. extension 폴더 안으로 들어가지 말고 폴더 자체를 선택하세요 (ZIP 압축 상태로는 로드할 수 없으므로 압축 해제된 extension 폴더를 선택합니다).","安装用于 BOOTH / VTYLE 自动联动的 Chrome / Edge 扩展。请不要点进 extension 文件夹内部，直接选择整个 extension 文件夹（浏览器无法直接加载 ZIP 压缩包，请选择已解压的 extension 文件夹）。","安裝用於 BOOTH / VTYLE 自動連動的 Chrome / Edge 擴充功能。請勿點進 extension 資料夾內部，直接選擇整個 extension 資料夾（瀏覽器無法直接載入 ZIP 壓縮檔，請選擇已解壓的 extension 資料夾）。"],
    browserExtConnected: ["接続済み","Connected","연결됨","已连接","已連線"],
    browserExtConnectedVer: ["接続済み (v{version})","Connected (v{version})","연결됨 (v{version})","已连接 (v{version})","已連線 (v{version})"],
    browserExtWaiting: ["未確認 / 未導入","Not detected yet","미확인 / 미설치","未检测到 / 未安装","未偵測到 / 未安裝"],
    browserExtPathLabel: ["読み込むフォルダ（中は開かず、この extension フォルダ自体を指定）","Folder to load (select this extension folder itself, do not open inside)","로드할 폴더 (안으로 들어가지 말고 이 extension 폴더 자체를 선택)","要加载的文件夹（不要打开内部，直接选择此 extension 文件夹）","要載入的資料夾（請勿開啟內部，直接選擇此 extension 資料夾）"],
    browserExtPathLoading: ["ローカルブリッジ接続後に正確なパスを自動表示します","The exact folder path appears automatically once the local bridge is connected.","로컬 브리지 연결 후 정확한 경로가 자동으로 표시됩니다.","连接本地桥接服务后将自动显示准确路径。","連線本機橋接服務後會自動顯示準確路徑。"],
    browserExtPathMissing: ["拡張フォルダまたは manifest.json が見つかりませんでした。再インストールまたは Addon 配置をご確認ください。","Extension folder or manifest.json was not found. Please check your installation or Addon placement.","확장 폴더 또는 manifest.json을 찾을 수 없습니다. 설치 상태나 Addon 배치를 확인하세요.","未找到扩展文件夹或 manifest.json，请检查安装或 Addon 放置位置。","找不到擴充資料夾或 manifest.json，請確認安裝狀態或 Addon 放置位置。"],
    browserExtCopyPath: ["拡張フォルダのパスをコピー","Copy extension folder path","확장 폴더 경로 복사","复制扩展文件夹路径","複製擴充資料夾路徑"],
    browserExtOpenFolder: ["拡張フォルダを開く","Open extension folder","확장 폴더 열기","打开扩展文件夹","開啟擴充資料夾"],
    browserExtCopyUrl: ["chrome://extensions をコピー","Copy chrome://extensions","chrome://extensions 복사","复制 chrome://extensions","複製 chrome://extensions"],
    browserExtOpenGuide: ["図解ガイドを開く","Open visual guide","그림 가이드 열기","打开图文指南","開啟圖解指南"],
    browserExtSyncRestartBtn: ["再起動して認証同期（初回連携）","Restart & Sync Auth (First-time setup)","재시작 및 인증 동기화 (최초 연동)","重启并同步认证（首次配对）","重啟並同步認證（首次配對）"],
    browserExtSyncOpened: ["Web 拡張の自動認証同期（60 秒間）を開始しました。ブラウザ拡張を開くと自動で接続されます。","Started Web extension auto-auth sync (60s). Open the browser extension to connect automatically.","웹 확장 자동 인증 동기화(60초)를 시작했습니다. 브라우저 확장을 열면 자동으로 연결됩니다.","已开启浏览器扩展自动认证同步（60 秒）。打开浏览器扩展即可自动连接。","已開啟瀏覽器擴充自動認證同步（60 秒）。開啟瀏覽器擴充即可自動連線。"],
    browserExtManualPairing: ["上級者向け：手動ペアリング設定（通常は不要）","Advanced: Manual pairing (usually not needed)","고급: 수동 페어링 설정 (보통 필요 없음)","高级：手动配对设置（通常无需操作）","進階：手動配對設定（通常無需操作）"],
    browserExtManualPairingDesc: ["別のカスタム拡張 ID を許可したい場合や、手動で接続トークンを貼り付けたい場合のみ使用します。","Use this only if you want to allow a custom extension ID or manually paste the bridge token.","다른 사용자 지정 확장 ID를 허용하거나 연결 토큰을 수동으로 붙여넣어야 할 때만 사용합니다.","仅在需要允许其他自定义扩展 ID 或手动粘贴连接令牌时使用。","僅在需要允許其他自訂擴充 ID 或手動貼上連線權杖時使用。"],
    browserExtAllowedIdsPlaceholder: ["拡張機能 ID（例: abcdef... カンマ区切りで複数可）","Extension ID (e.g. abcdef..., comma-separated)","확장 기능 ID (예: abcdef... 쉼표로 여러 개 가능)","扩展 ID（例如 abcdef...，可用逗号分隔多个）","擴充功能 ID（例如 abcdef...，可用逗號分隔多個）"],
    browserExtSaveIdsBtn: ["拡張 ID を保存","Save Extension IDs","확장 ID 저장","保存扩展 ID","儲存擴充 ID"],
    browserExtCopyTokenBtn: ["接続トークンをコピー","Copy Bridge Token","연결 토큰 복사","复制连接令牌","複製連線權杖"],
    browserExtPairingCount: ["登録済み拡張 ID: {count} 件","Registered extension IDs: {count}","등록된 확장 ID: {count}건","已登记扩展 ID：{count} 个","已登錄擴充 ID：{count} 個"],
    browserExtPairingEmpty: ["未登録（カスタム拡張を使う場合はポップアップから ID をコピーして登録してください）","Not registered (copy the ID from the extension popup if using a custom build)","미등록 (사용자 지정 확장을 쓰는 경우 팝업에서 ID를 복사해 등록하세요)","未登记（如使用自定义扩展，请从弹窗复制 ID 并登记）","未登錄（若使用自訂擴充，請從彈窗複製 ID 並登錄）"],
    browserExtPairingSavedToast: ["許可するブラウザ拡張 ID を保存しました（{count} 件）","Saved allowed browser extension IDs ({count})","허용할 브라우저 확장 ID를 저장했습니다 ({count}건)","已保存允许的浏览器扩展 ID（{count} 个）","已儲存允許的瀏覽器擴充 ID（{count} 個）"],
    browserExtPairingSaveFailed: ["拡張 ID の保存に失敗しました: {error}","Failed to save extension IDs: {error}","확장 ID 저장 실패: {error}","保存扩展 ID 失败：{error}","儲存擴充 ID 失敗：{error}"],
    browserExtTokenCopiedToast: ["接続トークンをコピーしました（ポート: {port}）","Copied bridge token (port: {port})","연결 토큰을 복사했습니다 (포트: {port})","已复制连接令牌（端口：{port}）","已複製連線權杖（連接埠：{port}）"],
    browserExtTokenCopyFailed: ["トークン取得に失敗しました: {error}","Failed to retrieve token: {error}","토큰 가져오기 실패: {error}","获取令牌失败：{error}","取得權杖失敗：{error}"],
    browserExtStep1: ["① ブラウザで chrome://extensions（Edge も可）を開き、右上の「デベロッパー モード」を ON にします。","1. Open chrome://extensions in Chrome or Edge and turn ON Developer mode.","① 브라우저에서 chrome://extensions(Edge 포함)를 열고 「개발자 모드」를 켭니다.","① 在浏览器中打开 chrome://extensions（Edge 也适用），开启「开发者模式」。","① 在瀏覽器開啟 chrome://extensions（Edge 亦適用），開啟「開發人員模式」。"],
    browserExtStep2: ["②「パッケージ化されていない拡張機能を読み込む」を押し、extension フォルダの中は開かずにそのままフォルダごと指定します（ZIP のままは不可）。","2. Click Load unpacked and select the extension folder itself without opening inside it (do not select a ZIP file).","② 「압축해제된 확장 프로그램을 로드합니다」를 누르고 extension 폴더 안으로 들어가지 말고 폴더 자체를 선택하세요 (ZIP 파일 불가).","② 点击「加载已解压的扩展程序」，不要进入内部，直接选择整个 extension 文件夹（不支持直接选择 ZIP）。","② 點擊「載入未封裝項目」，不要點進內部，直接選擇整個 extension 資料夾（不支援直接選擇 ZIP）。"],
    browserExtStep3: ["③ Web 拡張を初めて入れたら、認証情報が自動で届くように【再起動して認証同期】ボタン（または上の【変更して再起動（認証同期）】）を 1 回押してください。コピペ不要で「接続済み」になります。","3. After installing the Web extension for the first time, click Restart & Sync Auth once so credentials sync automatically without copy-paste.","③ 웹 확장을 처음 설치했다면 인증 정보가 자동으로 전달되도록 【재시작 및 인증 동기화】 버튼을 한 번 누르세요. 복사·붙여넣기 없이 자동 연결됩니다.","③ 首次安装浏览器扩展后，点击一次「重启并同步认证」按钮即可自动同步认证信息，无需复制粘贴。","③ 首次安裝瀏覽器擴充後，點擊一次「重啟並同步認證」按鈕即可自動同步認證資訊，無需複製貼上。"],
    browserExtCopiedPath: ["拡張フォルダのパスをコピーしました（フォルダ選択欄に Ctrl+V → Enter で選べます）","Copied extension folder path (press Ctrl+V then Enter in the folder picker)","확장 폴더 경로를 복사했습니다 (폴더 선택 창에서 Ctrl+V → Enter)","已复制扩展文件夹路径（在文件夹选择框中按 Ctrl+V → Enter 即可）","已複製擴充資料夾路徑（在資料夾選擇視窗按 Ctrl+V → Enter 即可）"],
    browserExtCopiedUrl: ["chrome://extensions をコピーしました（ブラウザのアドレスバーに貼り付けて開いてください）","Copied chrome://extensions (paste it into your browser address bar)","chrome://extensions를 복사했습니다 (브라우저 주소창에 붙여넣어 여세요)","已复制 chrome://extensions（请粘贴到浏览器地址栏打开）","已複製 chrome://extensions（請貼到瀏覽器網址列開啟）"],
    browserExtOpenedFolder: ["1 つ上のフォルダを開き、extension フォルダを選択しました（中は開かずフォルダごと指定してください）","Opened the parent folder with the extension folder selected (select the folder itself without opening inside)","상위 폴더를 열고 extension 폴더를 선택했습니다 (안으로 들어가지 말고 폴더 자체를 지정하세요)","已打开上级目录并选中 extension 文件夹（请勿点进内部，直接选择该文件夹）","已開啟上層資料夾並選取 extension 資料夾（請勿點進內部，直接選擇該資料夾）"],
    browserExtOpenedGuide: ["図解ガイドをブラウザで開きました","Opened the visual setup guide in your browser","그림 설치 가이드를 브라우저에서 열었습니다","已在浏览器中打开图文安装指南","已在瀏覽器開啟圖解安裝指南"],
    browserExtActionOffline: ["ローカルブリッジ未接続のため実行できません。接続後に再試行してください。","Cannot run while the local bridge is offline. Reconnect and try again.","로컬 브리지가 연결되지 않아 실행할 수 없습니다. 연결 후 다시 시도하세요.","本地桥接服务未连接，无法执行。请连接后重试。","本機橋接服務未連線，無法執行。請連線後再試。"],
    browserExtActionFailed: ["操作に失敗しました: {error}","Action failed: {error}","작업에 실패했습니다: {error}","操作失败：{error}","操作失敗：{error}"],
    traySectionTitle: ["システムトレイ常駐・最小モード","System Tray & Minimized Startup","시스템 트레이 상주 · 최소화 시작","系统托盘常驻与最小化启动","系統匣常駐與最小化啟動"],
    traySectionDesc: ["ウィンドウを閉じてもローカルブリッジを維持し、ブラウザ拡張機能を常時利用できます（完全終了は画面右下のトレイアイコンを右クリック）。","Keep the local bridge running when the window is closed so the browser extension stays connected. Right-click the tray icon in the bottom-right corner to fully quit.","창을 닫아도 로컬 브리지를 유지해 브라우저 확장 기능을 계속 사용할 수 있습니다(완전 종료는 오른쪽 아래 트레이 아이콘 우클릭).","关闭窗口后仍保持本地桥接运行，使浏览器扩展持续可用（完全退出请右键点击右下角托盘图标）。","關閉視窗後仍維持本機橋接運作，讓瀏覽器擴充功能持續可用（完全結束請右鍵點擊右下角系統匣圖示）。"],
    trayMinimizeToTray: ["閉じる（×）でシステムトレイに常駐","Minimize to system tray on close (×)","닫기(×) 시 시스템 트레이에 상주","点击关闭（×）时最小化到系统托盘","點擊關閉（×）時常駐於系統匣"],
    trayMinimizeToTrayHelp: ["ウィンドウの「×」を押してもアプリとブリッジを終了せず、右下のシステムトレイに隠して常駐します。","Hide the window to the system tray instead of exiting the app and local bridge when clicking close.","창의 × 버튼을 눌러도 앱과 브리지를 종료하지 않고 시스템 트레이에 숨겨 상주시킵니다.","点击窗口关闭按钮时不退出应用和本地桥接，而是隐藏到右下角系统托盘常驻。","點擊視窗關閉按鈕時不結束應用程式與本機橋接，而是隱藏至右下角系統匣常駐。"],
    trayStartMinimized: ["最小モードで起動","Start minimized in system tray","최소 모드로 시작","以最小化模式启动","以最小化模式啟動"],
    trayStartMinimizedHelp: ["KonoAsset+Plus 起動時、ウィンドウを表示せずシステムトレイに常駐した状態で開始します。","Launch KonoAsset+Plus hidden in the system tray without opening the main window.","KonoAsset+Plus 시작 시 창을 표시하지 않고 시스템 트레이에 상주한 상태로 실행합니다.","启动 KonoAsset+Plus 时不显示主窗口，直接常驻于系统托盘。","啟動 KonoAsset+Plus 時不顯示主視窗，直接常駐於系統匣。"],
    trayWindowsStartup: ["Windows 起動時に最小モードで自動起動","Launch minimized on Windows startup","Windows 시작 시 최소 모드로 자동 실행","Windows 启动时自动以最小化模式运行","Windows 啟動時自動以最小化模式執行"],
    trayWindowsStartupHelp: ["Windows サインイン時に自動で KonoAsset+Plus を最小モード起動します（--minimized）。","Automatically start KonoAsset+Plus minimized in the tray when you sign in to Windows (--minimized).","Windows 로그인 시 KonoAsset+Plus를 자동으로 최소 모드(--minimized)로 시작합니다.","登录 Windows 时自动以最小化模式（--minimized）启动 KonoAsset+Plus。","登入 Windows 時自動以最小化模式（--minimized）啟動 KonoAsset+Plus。"],
    traySaved: ["トレイ・起動設定を保存しました。","Saved system tray & startup settings.","트레이 및 시작 설정을 저장했습니다.","已保存托盘与启动设置。","已儲存系統匣與啟動設定。"],
    trayUnsupported: ["システムトレイ常駐・Windows 自動起動は Windows 環境でのみ利用できます。","System tray residency and Windows startup are only available on Windows.","시스템 트레이 상주 및 Windows 자동 실행은 Windows 환경에서만 지원됩니다.","系统托盘常驻与 Windows 开机启动仅支持 Windows 环境。","系統匣常駐與 Windows 開機啟動僅支援 Windows 環境。"],
    trayError: ["トレイ設定の保存に失敗しました: {error}","Failed to save tray settings: {error}","트레이 설정 저장 실패: {error}","保存托盘设置失败：{error}","儲存系統匣設定失敗：{error}"],
  };

  // plus/i18n/translate.js
  function extensionText(key, lang = getActiveUiLang(), vars = null) {
    let resolvedLang = lang;
    let resolvedVars = vars;
    if (lang && typeof lang === "object") {
      resolvedVars = lang;
      resolvedLang = getActiveUiLang();
    }
    const labels = EXTENSION_LABELS[key];
    let text = labels[EXTENSION_LANGS.indexOf(resolvedLang)] ?? labels[0];
    if (resolvedVars) {
      for (const [k, v] of Object.entries(resolvedVars)) {
        text = text.replaceAll(`{${k}}`, String(v));
      }
    }
    if (key.startsWith("bridgePort")) {
      text = text.replaceAll("{minPort}", String(MIN_BRIDGE_PORT))
        .replaceAll("{maxPort}", String(MAX_BRIDGE_PORT))
        .replaceAll("{defaultPort}", String(DEFAULT_BRIDGE_PORT))
        .replaceAll("{reservedPort}", String(RESERVED_TEST_PORT));
    }
    if (text.includes("{port}")) {
      text = text.replaceAll("{port}", String(getBridgePort()));
    }
    return text;
  }

  function presetLabel(key, lang) {
    const labelKey = PRESETS[key]?.labelKey || key;
    return Object.hasOwn(EXTENSION_LABELS, labelKey) ? extensionText(labelKey, lang) : key;
  }

  function applyExtensionLanguage(s) {
    const lang = resolveUiLang(s);
    document.documentElement.lang = lang;
    for (const panel of [modalEl, pluginsModal, pluginDetailModal]) {
      if (!panel) continue;
      panel.lang = lang;
      panel.querySelectorAll("[data-kp-label]").forEach((el) => {
        el.textContent = extensionText(el.dataset.kpLabel, lang);
      });
      panel.querySelectorAll("[data-kp-placeholder]").forEach((el) => {
        el.setAttribute("placeholder", extensionText(el.dataset.kpPlaceholder, lang));
      });
      panel.querySelectorAll("[data-kp-plugin-i18n]").forEach((el) => {
        const key = el.dataset.kpPluginI18n;
        if (key) el.textContent = kpPluginT(key);
      });
    }
    for (const option of document.getElementById("kp-preset").options) {
      option.textContent = presetLabel(option.value, lang);
    }
    document.getElementById("kp-ui-lang").value = s.uiLang;
    const nav = document.querySelector("#kp-settings-nav-btn span");
    if (nav) nav.textContent = extensionText("nav", lang);
    const pluginNav = document.querySelector("#kp-plugins-nav-btn span");
    if (pluginNav) pluginNav.textContent = kpPluginT("plugin.navLabel");
    document.getElementById("kp-plugins-title").textContent = kpPluginT("plugin.tabTitle");
    const backBtn = document.getElementById("kp-plugin-detail-back");
    if (backBtn) backBtn.textContent = `← ${kpPluginT("plugin.backToList")}`;
    renderSidebarPluginItems();
    if (_activePlusView?.type === "plugin") {
      renderPluginDetailContent(_activePlusView.pluginId);
    }
    renderAppShortcutEditor();
    if (pluginsModal?.classList?.contains("open") && _bridgeOnline) {
      refreshPluginsTab(false);
    } else if (_latestMcpStatus) {
      applyMcpStatusToDom(_latestMcpStatus);
    }
    renderExtensionSetupCard(_latestExtensionSetup, lang);
    if (typeof renderAllowedExtensionIdsStatus === "function") renderAllowedExtensionIdsStatus(lang);
    renderMigrationPreview(lang);
    if (typeof window.__kpRenderPlusUpdaterStatus === "function") window.__kpRenderPlusUpdaterStatus(lang);
    if (typeof window.__kpRenderTrayStatus === "function") window.__kpRenderTrayStatus(lang);
    if (_bridgeOnline && _langSyncUnsynced) renderBridgeStatusMessage(lang);
    updateThemeBadge(s);
  }

  // Only the Plus extension owns the override. Never pass additional codes to Rust.
  const extraLanguages = {};
  function publishLanguages(s) {
    window.kapLanguages = {
      selected: s.uiLang,
      extra: { ...extraLanguages },
      select: changeLanguage,
      setBase(code) {
        if (appLanguage === code) return;
        appLanguage = code;
        const current = loadSettings();
        if (current.uiLang === "auto") renderLanguage(current);
      },
    };
    window.dispatchEvent(new Event("kap-languages"));
  }

  async function loadAppLanguages() {
    await Promise.all(["ko-KR", "zh-TW"].map(async (code) => {
      try {
        const response = await fetch(`/plus-locales/${code}.json`);
        if (!response.ok) return;
        const { language, data } = await response.json();
        if (language === code && data?.["general:button:close"] && Object.values(data).every(v => typeof v === "string" && !v.includes("??"))) {
          extraLanguages[code] = data;
        }
      } catch (error) {
        console.warn("KonoAsset+Plus locale unavailable", code, error);
      }
    }));
    publishLanguages(loadSettings());
  }

  function renderLanguage(s) {
    applyExtensionLanguage(s);
    syncThemeToBridge(s);
    notifyPluginLangListeners();
    if (modalEl.classList.contains("open")) refreshBridgeStatus();
  }

  function changeLanguage(value) {
    if (value !== "auto" && !EXTENSION_LANGS.includes(value)) return;
    const s = loadSettings();
    if (s.uiLang === value) return;
    const previous = s.uiLang;
    s.uiLang = value;
    if (!saveSettings(s, "languageError")) {
      const select = document.getElementById("kp-ui-lang");
      if (select) select.value = previous;
      return;
    }
    publishLanguages(s);
    renderLanguage(s);
  }

  function getActiveUiLang() {
    return resolveUiLang(loadSettings());
  }

  function kpPluginT(key, vars) {
    const lang = getActiveUiLang();
    const dict = PLUGIN_FALLBACK_LOCALES[lang] || PLUGIN_FALLBACK_LOCALES.ja;
    let text = dict[key] || PLUGIN_FALLBACK_LOCALES.ja[key] || key;
    if (vars) {
      for (const [k, v] of Object.entries(vars)) {
        text = text.replaceAll(`{${k}}`, String(v));
      }
    }
    return text;
  }

  function notifyPluginLangListeners() {
    const lang = getActiveUiLang();
    for (const cb of _pluginLangListeners) {
      try {
        cb(lang);
      } catch (err) {
        console.warn("[KAP Plugin] onLangChange listener error:", err);
      }
    }
  }

  // plus/ui/common.js
  let modalEl = null;
  let pluginsModal = null;
  let pluginDetailModal = null;
  let pluginFramesLayer = null;
  let _activePlusView = null;
  let _latestPlugins = [];
  let _latestExtensionSetup = null;
  let _sidebarResizeObserver = null;
  let _iconAvailable = null;
  function probeCustomIcon() {
    if (_iconAvailable !== null) return;
    _iconAvailable = false;
    fetch("/konoassets-plus-icon.png", { method: "HEAD" })
      .then((res) => {
        if (res.ok) {
          _iconAvailable = true;
          applyBrandElements();
        }
      })
      .catch(() => {});
  }

  function applyBrandElements() {
    if (_iconAvailable === true) {
      document.querySelectorAll('img[alt="KonoAsset" i], img[src$="/konoasset-logo.png"]').forEach((img) => {
        if (img.dataset.kapIconSwapped) return;
        const alt = (img.getAttribute("alt") || "").toLowerCase();
        const src = (img.getAttribute("src") || "").toLowerCase();
        if (
          (alt.includes("konoasset") || src.includes("logo") || src.includes("icon")) &&
          img.width > 0 &&
          img.width <= 64
        ) {
          img.src = "/konoassets-plus-icon.png";
          img.dataset.kapIconSwapped = "1";
        }
      });
    }
  }

  function findSidebarAnchor() {
    const anchor = document.querySelector('[data-preference-tab="logs"]');
    if (!anchor) return null;
    return {anchor, statBtn: document.querySelector('[data-preference-tab="statistics"]'), fallback:false};
  }

  function showKpToast(message, tone = "info") {
    let wrap = document.getElementById("kap-kp-toast-wrap");
    if (!wrap) {
      wrap = document.createElement("div");
      wrap.id = "kap-kp-toast-wrap";
      wrap.style.cssText = "position:fixed;right:20px;bottom:20px;z-index:2147483647;display:flex;flex-direction:column;gap:8px;pointer-events:none;";
      document.body.appendChild(wrap);
    }
    const text = String(message || "");
    const key = `${tone}::${text}`;
    for (const child of Array.from(wrap.children)) {
      if (child.dataset && child.dataset.kpToastKey === key) {
        if (child._kpTimer) clearTimeout(child._kpTimer);
        child._kpTimer = setTimeout(() => {
          child.remove();
        }, 3600);
        return;
      }
    }
    while (wrap.children.length >= 3) {
      const oldest = wrap.firstElementChild;
      if (oldest && oldest._kpTimer) clearTimeout(oldest._kpTimer);
      oldest?.remove();
    }
    const el = document.createElement("div");
    el.dataset.kpToastKey = key;
    el.textContent = text;
    const isErr = tone === "error";
    const accentBorder = tone === "ok" ? "rgba(21,128,61,0.45)" : tone === "warn" ? "rgba(217,119,6,0.5)" : "var(--border, hsl(240 5.9% 90%))";
    el.style.cssText = isErr
      ? "background:var(--destructive,hsl(0 84.2% 60.2%));color:var(--destructive-foreground,#fff);border:1px solid transparent;padding:12px 16px;border-radius:var(--radius,0.5rem);font-size:13px;font-weight:500;box-shadow:0 10px 25px rgba(0,0,0,0.14);max-width:360px;pointer-events:auto;"
      : `background:var(--background,hsl(0 0% 100%));color:var(--foreground,hsl(240 10% 3.9%));border:1px solid ${accentBorder};padding:12px 16px;border-radius:var(--radius,0.5rem);font-size:13px;font-weight:500;box-shadow:0 10px 25px rgba(0,0,0,0.12);max-width:360px;pointer-events:auto;`;
    wrap.appendChild(el);
    el._kpTimer = setTimeout(() => {
      el.remove();
    }, 3600);
  }

  function findPreferenceSidebar() {
    const anchor = document.querySelector('[data-preference-tab="logs"]');
    if (!anchor) return null;
    return anchor.closest('[data-slot="sidebar"], [data-sidebar="sidebar"], aside') || null;
  }

  function syncEmbeddedLayout() {
    const sidebar = findPreferenceSidebar();
    const embedded = Boolean(sidebar);
    if (sidebar) {
      const rect = sidebar.getBoundingClientRect();
      const widthPx = Math.max(200, Math.round(rect.right));
      document.documentElement.style.setProperty("--kp-sidebar-width", `${widthPx}px`);
    }
    for (const overlay of [modalEl, pluginsModal, pluginDetailModal]) {
      if (!overlay) continue;
      overlay.classList.toggle("kp-embedded", embedded);
    }
    return embedded;
  }

  function hideAllPluginFrames() {
    for (const f of frames.values()) {
      f?.hide?.();
    }
  }

  function updateNavActiveStyles() {
    const isPlusActive = Boolean(_activePlusView);
    document.body.classList.toggle("kp-plus-tab-active", isPlusActive);
    const extBtn = document.getElementById("kp-settings-nav-btn");
    const plugBtn = document.getElementById("kp-plugins-nav-btn");
    if (extBtn) extBtn.classList.toggle("kp-nav-active", _activePlusView?.type === "extensions");
    if (plugBtn) plugBtn.classList.toggle("kp-nav-active", _activePlusView?.type === "plugins");
    document.querySelectorAll(".kp-sidebar-plugin-item").forEach((el) => {
      const active = _activePlusView?.type === "plugin" && el.dataset.pluginId === _activePlusView.pluginId;
      el.classList.toggle("kp-nav-active", active);
    });
  }

  function closePlusViews() {
    _recordingShortcutAction = null;
    modalEl?.classList.remove("open");
    pluginsModal?.classList.remove("open");
    pluginDetailModal?.classList.remove("open");
    hideAllPluginFrames();
    _activePlusView = null;
    updateNavActiveStyles();
  }

  async function copyTextWithToast(text, okMsg) {
    try {
      await navigator.clipboard.writeText(text);
      showKpToast(okMsg, "ok");
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.cssText = "position:fixed;opacity:0;";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
      showKpToast(okMsg, "ok");
    }
  }

  // plus/bridge/status.js
  let _bridgeStatusBaseText = "";
  let _bridgeOnline = false;
  let bridgeEpoch = 0;
  let bridgeRequest = 0;
  let bridgeChecking = false;
  let bridgeTarget;
  function trackBridgeTarget(config) {
    const target = JSON.stringify([config.libraryId, config.targetMatch]);
    if (_bridgeOnline && bridgeTarget !== undefined && bridgeTarget !== target) {
      window.dispatchEvent(new CustomEvent("kap:bridge-target-changed"));
    }
    bridgeTarget = target;
  }
  let configWrite = Promise.resolve();
  function renderBridgeStatusMessage(lang = getActiveUiLang()) {
    const msg = document.getElementById("kp-status-msg");
    if (!msg || !_bridgeOnline) return;
    if (_langSyncUnsynced) {
      const note = extensionText("languageUnsynced", lang);
      msg.textContent = _bridgeStatusBaseText ? `${_bridgeStatusBaseText} / ${note}` : note;
      msg.dataset.kpLangUnsynced = "1";
    } else {
      if (_bridgeStatusBaseText) msg.textContent = _bridgeStatusBaseText;
      delete msg.dataset.kpLangUnsynced;
    }
  }

  async function refreshBridgeStatus(poll = false) {
    if (poll && bridgeChecking) return;
    const badgeBridge = document.getElementById("kp-st-bridge");
    const badgeWatch = document.getElementById("kp-st-watch");
    const badgeUnity = document.getElementById("kp-st-unity");
    const badgeData = document.getElementById("kp-st-data");
    const badgeAuto = document.getElementById("kp-st-auto");
    const badgeAutoReg = document.getElementById("kp-st-autoreg");
    const badgeUnp = document.getElementById("kp-st-unpurchased");
    const tgAuto = document.getElementById("kp-tg-auto");
    const tgAutoReg = document.getElementById("kp-tg-autoreg");
    const tgUnp = document.getElementById("kp-tg-unpurchased");
    const msg = document.getElementById("kp-status-msg");
    if (!badgeBridge) return;

    const request = ++bridgeRequest;
    bridgeChecking = true;
    const environment = document.getElementById("kp-environment");
    try {
      const signal = AbortSignal.timeout(4000);
      if (poll && _bridgeOnline) {
        const res = await _bridgeFetch(`${BRIDGE_URL}/api/config?view=connection`, { signal });
        if (!res.ok) throw new Error(String(res.status));
        const config = await res.json();
        if (request !== bridgeRequest) return;
        environment.textContent = config.environment + (config.targetMatch ? "" : " · LOCKED");
        trackBridgeTarget(config);
        if (pendingShortcuts) refreshShortcutStatus();
        if (modalEl?.classList?.contains("open")) refreshExtensionSetupInfo();
        return;
      }
      const [hRes, cRes] = await Promise.all([
        _bridgeFetch(`${BRIDGE_URL}/api/health`, { signal }),
        _bridgeFetch(`${BRIDGE_URL}/api/config`, { signal }),
      ]);
      if (!hRes.ok || !cRes.ok) throw new Error("Bridge unavailable");
      const h = await hRes.json();
      if (h.ok !== true) throw new Error("Bridge unavailable");
      const c = await cRes.json();
      if (request !== bridgeRequest) return;
      environment.textContent = c.environment + (c.targetMatch ? "" : " · LOCKED");
      trackBridgeTarget(c);

      badgeBridge.className = "kp-pill ok";
      badgeBridge.textContent = `${extensionText("connected")} (v${h.version || "1.0.0"})`;
      tgAuto.disabled = false;
      tgAutoReg.disabled = false;
      if (tgUnp) tgUnp.disabled = false;
      tgAuto.checked = Boolean(c.booth_auto_mode);
      tgAutoReg.checked = Boolean(c.booth_auto_register_purchased);
      if (tgUnp) tgUnp.checked = Boolean(c.booth_capture_unpurchased);
      badgeAuto.className = c.booth_auto_mode ? "kp-pill ok" : "kp-pill muted";
      badgeAuto.textContent = extensionText(c.booth_auto_mode ? "on" : "off");
      badgeAutoReg.className = c.booth_auto_register_purchased ? "kp-pill ok" : "kp-pill muted";
      badgeAutoReg.textContent = extensionText(c.booth_auto_register_purchased ? "on" : "off");
      if (badgeUnp) {
        badgeUnp.className = c.booth_capture_unpurchased ? "kp-pill warn" : "kp-pill muted";
        badgeUnp.textContent = extensionText(c.booth_capture_unpurchased ? "on" : "off");
      }

      const wCount = (c.watch_dirs || []).length;
      badgeWatch.className = wCount ? "kp-pill ok" : "kp-pill warn";
      badgeWatch.textContent = wCount ? `${extensionText("folders")}: ${wCount}` : extensionText("unset");

      const uCount = (c.unity_projects || []).length;
      badgeUnity.className = uCount ? "kp-pill ok" : "kp-pill warn";
      badgeUnity.textContent = uCount ? `${extensionText("projects")}: ${uCount}` : extensionText("unset");

      const hasData = Boolean(c.konoasset_data_dir && c.targetMatch);
      badgeData.className = hasData ? "kp-pill ok" : "kp-pill warn";
      badgeData.textContent = extensionText(hasData ? "configured" : "unset");
      _bridgeStatusBaseText = hasData
        ? `${extensionText("linked")}: ${c.konoasset_data_dir}`
        : extensionText("setFolder");
      if (!_bridgeOnline) {
        const frame = document.getElementById("kp-iframe");
        if (frame?.dataset.loaded) frame.src = buildVerifiedBridgeUrl(`/?lang=${encodeURIComponent(getActiveUiLang())}`);
        setPluginBridgeControlsState(true);
        updateDashboardOfflineGuide(true);
        renderBridgeStatusMessage();
        syncThemeToBridge(loadSettings());
        for (const id of frames.keys()) unloadPlugin(id);
        if (_activePlusView?.type === "plugins") refreshPluginsTab(false);
        else loadEnabledPlugins().catch(() => { /* Retry when the plugin view opens. */ });
        window.dispatchEvent(new CustomEvent("kap:bridge-online"));
      } else {
        renderBridgeStatusMessage();
      }
      refreshShortcutStatus();
      if (modalEl?.classList?.contains("open")) refreshExtensionSetupInfo();
    } catch {
      if (request !== bridgeRequest) return;
      const wasOnline = _bridgeOnline;
      _latestExtensionSetup = null;
      renderExtensionSetupCard(null);
      environment.textContent = "Plus · OFFLINE";
      setPluginBridgeControlsState(false);
      updateDashboardOfflineGuide(false);
      badgeBridge.className = "kp-pill warn";
      badgeBridge.textContent = extensionText("stopped");
      [badgeAuto, badgeAutoReg, badgeUnp, badgeWatch, badgeUnity, badgeData].filter(Boolean).forEach((b) => {
        b.className = "kp-pill muted";
        b.textContent = extensionText("offline");
      });
      tgAuto.disabled = true;
      tgAutoReg.disabled = true;
      if (tgUnp) tgUnp.disabled = true;
      _bridgeStatusBaseText = "";
      _langSyncRetryKey = "";
      _langSyncUnsynced = false;
      _langSyncNotified = false;
      delete msg.dataset.kpLangUnsynced;
      msg.textContent = extensionText("offlineHelp");
      if (wasOnline) window.dispatchEvent(new CustomEvent("kap:bridge-offline"));
    } finally {
      if (request === bridgeRequest) bridgeChecking = false;
    }
  }

  // plus/bridge/sync.js
  let _lastSyncedTheme = "";
  let _lastSyncedLang = "";
  let _langSyncRetryKey = "";
  let _langSyncUnsynced = false;
  let _langSyncNotified = false;
  function syncThemeToBridge(s) {
    const theme = getEffectiveThemeName(s);
    const accent = s.themeEnabled && s.accentMode === "skyblue" ? "skyblue" : "pink";
    const lang = resolveUiLang(s);
    const iframe = document.getElementById("kp-iframe");
    if (iframe?.dataset.loaded && iframe.contentWindow) {
      try {
        postMessageToBridgeIframe(iframe, { type: "konoasset-plus-theme", theme });
        postMessageToBridgeIframe(iframe, { type: "konoassets-plus-accent", accent });
        postMessageToBridgeIframe(iframe, { type: "konoassets-plus-lang", lang });
      } catch {}
    }
    if (!_bridgeOnline) return;
    const patch = {};
    if (theme !== _lastSyncedTheme) {
      _lastSyncedTheme = theme;
      patch.ui_theme = theme;
    }
    const languageKey = JSON.stringify([s.uiLang, lang]);
    if (languageKey !== _lastSyncedLang) {
      _lastSyncedLang = languageKey;
      patch.ui_lang_auto = s.uiLang === "auto";
      patch.ui_lang = lang;
    }
    if (Object.keys(patch).length > 0) {
      configWrite = configWrite.then(() => _bridgeFetch(`${BRIDGE_URL}/api/config`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      })).then(response => {
        if (!response.ok) throw new Error(String(response.status));
        if (patch.ui_lang && languageKey === _lastSyncedLang) {
          _langSyncRetryKey = "";
          _langSyncUnsynced = false;
          _langSyncNotified = false;
          renderBridgeStatusMessage(lang);
        }
      }).catch(async () => {
        if (patch.ui_theme === _lastSyncedTheme) _lastSyncedTheme = "";
        if (!patch.ui_lang || languageKey !== _lastSyncedLang) return;
        _lastSyncedLang = "";
        if (!_bridgeOnline) return;
        const retryPatch = { ui_lang_auto: patch.ui_lang_auto, ui_lang: patch.ui_lang };
        if (_langSyncRetryKey !== languageKey) {
          _langSyncRetryKey = languageKey;
          try {
            const retryRes = await _bridgeFetch(`${BRIDGE_URL}/api/config`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(retryPatch),
            });
            if (!retryRes.ok) throw new Error(String(retryRes.status));
            const latest = loadSettings();
            if (JSON.stringify([latest.uiLang, resolveUiLang(latest)]) === languageKey) {
              _lastSyncedLang = languageKey;
              _langSyncRetryKey = "";
              _langSyncUnsynced = false;
              _langSyncNotified = false;
              renderBridgeStatusMessage(resolveUiLang(latest));
            }
            return;
          } catch {}
        }
        if (!_bridgeOnline) return;
        const latest = loadSettings();
        if (JSON.stringify([latest.uiLang, resolveUiLang(latest)]) !== languageKey) return;
        _langSyncUnsynced = true;
        if (!_langSyncNotified) {
          _langSyncNotified = true;
          renderBridgeStatusMessage(resolveUiLang(latest));
        }
      });
    }
  }

  function bindDashboardEvents(settings) {
    for (const [id, key] of [
      ["kp-tg-auto", "booth_auto_mode"],
      ["kp-tg-autoreg", "booth_auto_register_purchased"],
      ["kp-tg-unpurchased", "booth_capture_unpurchased"],
    ]) {
      const input = document.getElementById(id);
      input?.addEventListener("change", async () => {
        const next = input.checked;
        input.disabled = true;
        try {
          const res = await _bridgeFetch(`${BRIDGE_URL}/api/config`, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ [key]: next }),
          });
          if (!res.ok) throw new Error(String(res.status));
        } catch (err) {
          input.checked = !next;
          showKpToast(String(err), "error");
        } finally {
          input.disabled = false;
          await refreshBridgeStatus();
        }
      });
    }

    const elLang = document.getElementById("kp-ui-lang");
    applyExtensionLanguage(settings);
    publishLanguages(settings);
    loadAppLanguages();
    document.getElementById("kp-iframe").addEventListener("load", () => {
      syncThemeToBridge(loadSettings());
    });
    window.addEventListener("focus", async () => {
      await configWrite;
      if (!_lastSyncedLang) return syncThemeToBridge(loadSettings());
      const pending = configWrite;
      try {
        const response = await _bridgeFetch(`${BRIDGE_URL}/api/config`);
        if (!response.ok) return;
        const { ui_lang, ui_lang_auto } = await response.json();
        if (!ui_lang_auto && pending === configWrite && EXTENSION_LANGS.includes(ui_lang) && ui_lang !== getActiveUiLang()) {
          changeLanguage(ui_lang);
        }
      } catch { /* Offline: keep the local choice. */ }
    });
    const _consumedIframeNonces = new Set();
    window.addEventListener("message", (event) => {
      const iframe = document.getElementById("kp-iframe");
      const verifiedOrigin = getVerifiedManagedIframeOrigin();
      if (!iframe || !verifiedOrigin || event.origin !== verifiedOrigin || event.source !== iframe.contentWindow) return;
      try {
        const u = new URL(iframe.src);
        if (u.origin !== verifiedOrigin || (u.pathname !== "/" && u.pathname !== "/dashboard.html")) return;
      } catch {
        return;
      }
      if (event.data?.type === "kap-bridge-ready") {
        const nonce = event.data?.nonce;
        if (typeof nonce !== "string" || !/^[A-Za-z0-9_-]{16,128}$/.test(nonce)) return;
        if (_consumedIframeNonces.has(nonce)) return;
        _consumedIframeNonces.add(nonce);
        if (_consumedIframeNonces.size > 64) {
          const first = _consumedIframeNonces.values().next().value;
          _consumedIframeNonces.delete(first);
        }
        const ipc = getBridgeIpc();
        if (ipc && typeof ipc.authorizeBridgeIframe === "function") {
          const targetWindow = event.source;
          const targetOrigin = verifiedOrigin;
          ipc.authorizeBridgeIframe(iframe, nonce)
            .then((code) => {
              if (
                typeof code === "string" &&
                code.length > 0 &&
                targetWindow &&
                targetWindow === iframe.contentWindow &&
                getVerifiedManagedIframeOrigin() === targetOrigin
              ) {
                targetWindow.postMessage({ type: "kap-bridge-code", code, nonce }, targetOrigin);
              }
            })
            .catch(() => {});
        }
        return;
      }
      if (event.data?.type === "kap-dashboard-language" && EXTENSION_LANGS.includes(event.data.lang)) {
        changeLanguage(event.data.lang);
        return;
      }
      if (event.data?.type === "kap-unity-action") {
        const requestId = typeof event.data.requestId === "string" ? event.data.requestId : "";
        const action = typeof event.data.action === "string" ? event.data.action : "";
        const payload = event.data.payload;
        if (!payload || typeof payload !== "object" || Array.isArray(payload)) return;
        if (!/^[a-f0-9-]{32,36}$/i.test(requestId)) return;
        const targetWindow = event.source;
        const targetOrigin = verifiedOrigin;
        if (!targetWindow) return;
        const reply = (body) => {
          if (targetWindow === iframe.contentWindow && getVerifiedManagedIframeOrigin() === targetOrigin) {
            targetWindow.postMessage({ type: "kap-unity-action-result", requestId, ...body }, targetOrigin);
          }
        };
        (async () => {
          try {
            let res;
            if (action === "save_projects") {
              res = await requireBridgeIpc("saveUnityProjects").saveUnityProjects(payload);
            } else if (action === "send_asset") {
              res = await requireBridgeIpc("sendToUnity").sendToUnity(payload);
            } else if (action === "send_outfit") {
              const outfitId = typeof event.data.outfitId === "string" ? event.data.outfitId : "";
              res = await requireBridgeIpc("sendOutfitToUnity").sendOutfitToUnity(outfitId, payload);
            } else if (action === "save_config") {
              res = await requireBridgeIpc("updateBridgeConfig").updateBridgeConfig(payload);
            } else {
              throw new Error(`Unsupported host action: ${action}`);
            }
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
              reply({ ok: false, status: res.status, error: data.error || `HTTP ${res.status}` });
            } else {
              reply({ ok: true, status: res.status, data });
            }
          } catch (err) {
            reply({ ok: false, status: 500, error: err instanceof Error ? err.message : String(err) });
          }
        })();
      }
    });
    elLang.addEventListener("change", () => changeLanguage(elLang.value));
    document.getElementById("kp-dash-retry")?.addEventListener("click", () => refreshBridgeStatus());
    document.getElementById("kp-dash-open-tutorial")?.addEventListener("click", () => {
      openTutorial();
    });
  }

  // plus/bridge/reconnect.js
  function startBridgePolling() {
    const interval = 5000;
    let retry = interval;
    let reconnectTimer = null;
    let reconnectInFlight = false;
    let pendingReconnect = false;
    function scheduleReconnect(delay) {
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = null;
      if (document.hidden) return;
      reconnectTimer = setTimeout(reconnect, delay);
    }
    async function reconnect() {
      reconnectTimer = null;
      if (document.hidden) return;
      if (reconnectInFlight) {
        pendingReconnect = true;
        return;
      }
      reconnectInFlight = true;
      try {
        await refreshBridgeStatus(true);
      } finally {
        reconnectInFlight = false;
        if (pendingReconnect && !document.hidden) {
          pendingReconnect = false;
          retry = interval;
          scheduleReconnect(0);
        } else {
          pendingReconnect = false;
          const nextDelay = _bridgeOnline ? interval : retry;
          retry = _bridgeOnline ? interval : Math.min(60000, retry * 2);
          scheduleReconnect(nextDelay);
        }
      }
    }
    if (typeof document.addEventListener === "function") {
      document.addEventListener("visibilitychange", () => {
        if (document.hidden) {
          if (reconnectTimer) {
            clearTimeout(reconnectTimer);
            reconnectTimer = null;
          }
        } else {
          retry = interval;
          if (reconnectInFlight) {
            pendingReconnect = true;
          } else {
            scheduleReconnect(0);
          }
        }
      });
    }
    scheduleReconnect(800);
  }

  // plus/bridge/port-controls.js
  function bindBridgePortControls() {
    const fallbackPort = RESERVED_TEST_PORT + 1;
    const portInput = document.getElementById("kp-bridge-port-input");
    const applyBtn = document.getElementById("kp-bridge-port-apply");
    const resetBtn = document.getElementById("kp-bridge-port-reset");
    const feedbackEl = document.getElementById("kp-bridge-port-feedback");
    const suggestBtn = document.getElementById("kp-bridge-port-suggest");
    const extHintEl = document.getElementById("kp-bridge-port-ext-hint");
    if (!portInput || !applyBtn || !resetBtn || !feedbackEl || !suggestBtn || !extHintEl) return;

    let checkTimer = null;
    let checkSeq = 0;
    let suggestedPortVal = null;
    let busy = false;

    function updateExtHint(port) {
      const show = port !== DEFAULT_BRIDGE_PORT;
      extHintEl.style.display = show ? "block" : "none";
      if (show) extHintEl.textContent = extensionText("bridgePortExtSyncHint", { port });
    }

    function setFeedback(text, tone, suggested = null) {
      feedbackEl.textContent = text || "";
      feedbackEl.style.display = text ? "inline" : "none";
      feedbackEl.style.color =
        tone === "error" ? "#dc2626" :
        tone === "warn" ? "#d97706" :
        tone === "ok" ? "#059669" : "";
      suggestedPortVal = suggested;
      if (suggested) {
        suggestBtn.textContent = extensionText("bridgePortSuggest", { port: suggested });
        suggestBtn.style.display = "inline-flex";
      } else {
        suggestBtn.style.display = "none";
      }
    }

    async function runPortCheck(rawVal) {
      const parsed = Number(rawVal);
      if (!isBridgePortInRange(parsed)) {
        setFeedback(extensionText("bridgePortInvalidRange"), "error", null);
        applyBtn.disabled = true;
        return;
      }
      if (parsed === RESERVED_TEST_PORT) {
        setFeedback(extensionText("bridgePortReserved"), "error", fallbackPort);
        applyBtn.disabled = true;
        return;
      }
      const ipc = getBridgeIpc();
      if (!ipc || typeof ipc.checkPort !== "function") {
        setFeedback("", "muted", null);
        applyBtn.disabled = busy;
        return;
      }
      const seq = ++checkSeq;
      setFeedback(extensionText("bridgePortChecking"), "muted", null);
      try {
        const res = await ipc.checkPort(parsed);
        if (seq !== checkSeq) return;
        if (res.state === "occupiedByOther") {
          setFeedback(extensionText("bridgePortConflict", { port: parsed }), "warn", res.suggestedPort || null);
          applyBtn.disabled = true;
        } else if (res.state === "reservedTestPort") {
          setFeedback(extensionText("bridgePortReserved"), "error", res.suggestedPort || fallbackPort);
          applyBtn.disabled = true;
        } else if (res.state === "invalidRange") {
          setFeedback(extensionText("bridgePortInvalidRange"), "error", null);
          applyBtn.disabled = true;
        } else if (res.state === "occupiedByBridge") {
          setFeedback(extensionText("bridgePortInUseBridge", { port: parsed }), "ok", null);
          applyBtn.disabled = busy;
        } else {
          setFeedback(extensionText("bridgePortFree", { port: parsed }), "ok", null);
          applyBtn.disabled = busy;
        }
      } catch {
        if (seq !== checkSeq) return;
        setFeedback("", "muted", null);
        applyBtn.disabled = busy;
      }
    }

    portInput.addEventListener("input", () => {
      if (checkTimer) clearTimeout(checkTimer);
      checkTimer = setTimeout(() => { void runPortCheck(portInput.value); }, 300);
    });

    suggestBtn.addEventListener("click", () => {
      if (!suggestedPortVal) return;
      portInput.value = String(suggestedPortVal);
      void runPortCheck(portInput.value);
    });

    resetBtn.addEventListener("click", () => {
      portInput.value = String(DEFAULT_BRIDGE_PORT);
      void runPortCheck(portInput.value);
    });

    applyBtn.addEventListener("click", async () => {
      if (busy) return;
      const parsed = Number(portInput.value);
      if (!isBridgePortInRange(parsed)) {
        setFeedback(extensionText("bridgePortInvalidRange"), "error", null);
        return;
      }
      if (parsed === RESERVED_TEST_PORT) {
        setFeedback(extensionText("bridgePortReserved"), "error", fallbackPort);
        return;
      }
      const ipc = getBridgeIpc();
      if (!ipc || typeof ipc.setPort !== "function") return;
      busy = true;
      applyBtn.disabled = true;
      resetBtn.disabled = true;
      setFeedback(extensionText("bridgePortRestarting", { port: parsed }), "muted", null);
      try {
        const res = await ipc.setPort(parsed);
        if (res.ok) {
          syncBridgeEndpointFromGlobals(res.port);
          portInput.value = String(res.port);
          updateExtHint(res.port);
          if (res.errorCode === "EXTERNAL_BRIDGE_RUNNING") {
            setFeedback(extensionText("bridgePortExternalNotice", { port: res.port }), "warn", null);
          } else {
            if (typeof openExtensionAutoSyncWindow === "function") {
              await openExtensionAutoSyncWindow().catch(() => {});
            }
            setFeedback(extensionText("bridgePortSaved", { port: res.port }), "ok", null);
            showKpToast(extensionText("bridgePortSaved", { port: res.port }), "ok");
          }
          await refreshBridgeStatus();
        } else {
          portInput.value = String(res.previousPort);
          updateExtHint(res.previousPort);
          if (res.errorCode === "PORT_IN_USE" || res.errorCode === "ADDR_IN_USE") {
            setFeedback(extensionText("bridgePortConflict", { port: parsed }), "warn", res.suggestedPort || null);
          } else {
            setFeedback(extensionText("bridgePortFailed", { port: res.previousPort }), "error", res.suggestedPort || null);
          }
        }
      } catch {
        setFeedback(extensionText("bridgePortFailed", { port: getBridgePort() }), "error", null);
      } finally {
        busy = false;
        applyBtn.disabled = false;
        resetBtn.disabled = false;
      }
    });

    window.addEventListener("kap:bridge-url-changed", (ev) => {
      const p = ev && ev.detail && Number(ev.detail.port);
      if (isValidBridgePort(p)) {
        if (document.activeElement !== portInput) portInput.value = String(p);
        updateExtHint(p);
      }
    });

    updateExtHint(getBridgePort());
  }

  // plus/theme/apply.js
  function getEffectiveThemeName(s) {
    if (s && s.themeEnabled && s.preset && s.preset !== "default" && s.preset !== "original_pink") {
      return s.preset;
    }
    const isDark =
      document.documentElement.classList.contains("dark") ||
      document.body.classList.contains("dark");
    return isDark ? "dark" : "light";
  }

  function ensureStyleEl(id) {
    const head = document.head || document.documentElement;
    if (!head) return null;
    let el = document.getElementById(id);
    if (!el) {
      el = document.createElement("style");
      el.id = id;
      head.appendChild(el);
    }
    return el;
  }

  function applyTheme(s) {
    const themeEl = ensureStyleEl("konoasset-plus-theme");
    const accentEl = ensureStyleEl("kap-skyblue-default-style");
    const customPresetActive =
      s.themeEnabled && s.preset && s.preset !== "default" && s.preset !== "original_pink";

    if (themeEl) {
      if (!s.themeEnabled) {
        themeEl.textContent = "";
      } else {
        const presetCss = (PRESETS[s.preset] && PRESETS[s.preset].css) || "";
        const safeBg = sanitizeCssImageUrl(s.bgImageUrl);
        const opacity = Math.min(0.95, Math.max(0, Number(s.bgOpacity ?? 0.25)));
        const blur = Math.min(32, Math.max(0, Number(s.bgBlur ?? 6)));
        const bgCss = safeBg
          ? `body::before { content:""; position:fixed; inset:0; z-index:0; background-image:url("${safeBg}"); background-size:cover; background-position:center; opacity:${opacity}; filter:blur(${blur}px); pointer-events:none; }`
          : "";
        const safeCustomCss = sanitizeCss(s.customCss || "") ?? "";
        themeEl.textContent = `${presetCss}\n${bgCss}\n${safeCustomCss}`;
      }
    }

    if (accentEl) {
      const skyActive = Boolean(s.themeEnabled) && !customPresetActive && s.accentMode === "skyblue";
      const nextAccentCss = skyActive ? SKY_CSS : "";
      if (accentEl.textContent !== nextAccentCss) {
        accentEl.textContent = nextAccentCss;
      }
    }

    syncThemeToBridge(s);
  }

  window.setKonoassetsPlusAccent = (mode) => {
    const s = loadSettings();
    const isPink = mode === "pink";
    s.accentMode = isPink ? "pink" : "skyblue";
    s.preset = isPink ? "original_pink" : "default";
    s.themeEnabled = !isPink || Boolean(s.bgImageUrl) || Boolean((s.customCss || "").trim());
    if (saveSettings(s)) applyTheme(s);
  };

  function updateThemeBadge(s) {
    const b = document.getElementById("kp-st-theme");
    const tg = document.getElementById("kp-tg-theme");
    if (!b || !tg) return;
    tg.checked = Boolean(s.themeEnabled);
    if (s.themeEnabled && s.preset === "default" && !s.customCss && !s.bgImageUrl) {
      b.className = "kp-pill ok";
      b.textContent = extensionText("default");
    } else if (s.themeEnabled && s.preset !== "original_pink") {
      b.className = "kp-pill ok";
      b.textContent = `${extensionText("configured")} (${presetLabel(s.preset)})`;
    } else if (s.themeEnabled && (s.customCss || s.bgImageUrl)) {
      b.className = "kp-pill ok";
      b.textContent = `${extensionText("configured")} (${extensionText("customCss")})`;
    } else {
      b.className = "kp-pill muted";
      b.textContent = extensionText("original_pink");
    }
  }

  // plus/theme/controls.js
  function bindThemeControls(settings) {
    const elPreset = document.getElementById("kp-preset");
    const elBgUrl = document.getElementById("kp-bg-url");
    const elBgOp = document.getElementById("kp-bg-op");
    const elBgBlur = document.getElementById("kp-bg-blur");
    const elOpVal = document.getElementById("kp-op-val");
    const elBlurVal = document.getElementById("kp-blur-val");
    const elCss = document.getElementById("kp-custom-css");
    const tgTheme = document.getElementById("kp-tg-theme");

    function syncInputs(s) {
      elPreset.value = s.preset || "default";
      elBgUrl.value = s.bgImageUrl || "";
      elBgOp.value = String(s.bgOpacity ?? 0.25);
      elBgBlur.value = String(s.bgBlur ?? 6);
      elOpVal.textContent = elBgOp.value;
      elBlurVal.textContent = elBgBlur.value;
      elCss.value = s.customCss || "";
      updateThemeBadge(s);
    }

    function readInputs(forceEnable) {
      let preset = elPreset.value;
      const bgImageUrl = elBgUrl.value.trim();
      const customCss = elCss.value;
      if (forceEnable === true && preset === "original_pink" && !bgImageUrl && !customCss.trim()) {
        preset = "default";
        elPreset.value = "default";
      }
      const accentMode = preset === "default" ? "skyblue" : "pink";
      const enabled =
        forceEnable !== undefined
          ? forceEnable
          : preset !== "original_pink" || Boolean(bgImageUrl) || Boolean(customCss.trim());
      return Object.assign(loadSettings(), {
        themeEnabled: enabled,
        preset,
        accentMode,
        bgImageUrl,
        bgOpacity: Number(elBgOp.value),
        bgBlur: Number(elBgBlur.value),
        customCss,
      });
    }

    syncInputs(settings);

    const elBgUrlError = document.getElementById("kp-bg-url-error");
    const validateBgUrlInput = () => {
      const rawBg = elBgUrl.value.trim();
      const valid = !rawBg || sanitizeBgUrl(rawBg) !== null;
      if (elBgUrlError) {
        if (valid) {
          elBgUrlError.style.display = "none";
          elBgUrlError.textContent = "";
        } else {
          elBgUrlError.style.display = "block";
          elBgUrlError.textContent = extensionText("bgUrlInvalid");
        }
      }
      elBgUrl.setAttribute("aria-invalid", valid ? "false" : "true");
      return valid;
    };

    const liveUpdate = (forceEnable) => {
      if (!validateBgUrlInput()) return false;
      const s = readInputs(forceEnable);
      elOpVal.textContent = String(s.bgOpacity);
      elBlurVal.textContent = String(s.bgBlur);
      if (!saveSettings(s)) return false;
      applyTheme(s);
      updateThemeBadge(s);
      return true;
    };

    document.getElementById("kp-css-reset").onclick = () => { elCss.value = ""; liveUpdate(); };
    [elPreset, elBgUrl, elBgOp, elBgBlur, elCss].forEach((el) => el.addEventListener("input", () => liveUpdate()));
    elPreset.addEventListener("change", () => liveUpdate());
    tgTheme.addEventListener("change", () => liveUpdate(tgTheme.checked));
    document.getElementById("kp-theme-save").onclick = () => {
      if (!validateBgUrlInput()) {
        showKpToast(extensionText("bgUrlInvalid"), "error");
        return;
      }
      if (!liveUpdate()) return;
      if (!modalEl.classList.contains("kp-embedded")) closePlusViews();
    };
    document.getElementById("kp-theme-reset").onclick = () => {
      const { onboardingDone, uiLang } = loadSettings();
      const def = { ...DEFAULT_SETTINGS, onboardingDone, uiLang };
      if (!saveSettings(def)) return;
      syncInputs(def);
      applyTheme(def);
    };
    return syncInputs;
  }

  // plus/plugins/theme.js
  const themeLayers = new Map();
  const themeKeys = [
    "--kap-plugin-accent",
    "--kap-plugin-border",
    "--kap-plugin-text",
    "--kap-plugin-sidebar-bg",
    "--kap-plugin-sidebar-text",
    "--kap-plugin-sidebar-accent",
    "--kap-plugin-bg",
    "--kap-plugin-card-bg",
    "--kap-plugin-fg",
    "--kap-plugin-muted-fg",
  ];
  const PLUGIN_FONT_PRESETS = Object.freeze({
    default: "",
    yugothic: '"Yu Gothic UI", "Yu Gothic", "Hiragino Kaku Gothic ProN", sans-serif',
    meiryo: '"Meiryo UI", "Meiryo", "Hiragino Sans", sans-serif',
    bizud: '"BIZ UDPGothic", "BIZ UDGothic", "Yu Gothic UI", sans-serif',
    yumincho: '"Yu Mincho", "Hiragino Mincho ProN", "MS PMincho", serif',
    rounded: '"Hiragino Maru Gothic ProN", "HGMaruGothicMPRO", "Yu Gothic UI", rounded, sans-serif',
    mono: '"Cascadia Mono", "Consolas", "BIZ UDGothic", monospace',
  });
  const PLUGIN_MEDIA_SLOT_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
  const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;

  let _pluginBgCacheKey = "";
  let _pluginBgObjectUrl = "";
  let _pluginBgMediaKind = "";
  let _pluginBgRequestSeq = 0;
  let _pluginFontCacheKey = "";
  let _pluginFontFace = null;
  let _pluginFontFamily = "";
  let _pluginFontRequestSeq = 0;
  let _pluginVideoVisBound = false;

  function _clampNum(val, min, max, fallback) {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  function _clearPluginBgLayer() {
    const layer = document.getElementById("kap-plugin-bg-layer");
    if (layer) {
      const vid = layer.querySelector("video");
      if (vid) {
        try { vid.pause(); vid.removeAttribute("src"); vid.load(); } catch {}
      }
      layer.remove();
    }
    if (_pluginBgObjectUrl) {
      try { URL.revokeObjectURL(_pluginBgObjectUrl); } catch {}
      _pluginBgObjectUrl = "";
    }
    _pluginBgCacheKey = "";
    _pluginBgMediaKind = "";
  }

  function _clearPluginCustomFont() {
    if (_pluginFontFace && document.fonts) {
      try { document.fonts.delete(_pluginFontFace); } catch {}
    }
    _pluginFontFace = null;
    _pluginFontFamily = "";
    _pluginFontCacheKey = "";
  }

  function _ensurePluginBgContainer() {
    let layer = document.getElementById("kap-plugin-bg-layer");
    if (!layer) {
      layer = document.createElement("div");
      layer.id = "kap-plugin-bg-layer";
      layer.setAttribute("aria-hidden", "true");
      layer.style.cssText =
        "position:fixed;inset:0;z-index:0;pointer-events:none;overflow:hidden;";
      const overlay = document.createElement("div");
      overlay.id = "kap-plugin-bg-overlay";
      overlay.style.cssText = "position:absolute;inset:0;pointer-events:none;";
      layer.appendChild(overlay);
      document.body.prepend(layer);
    }
    return layer;
  }

  function _applyPluginBgStyle(cfg) {
    const layer = document.getElementById("kap-plugin-bg-layer");
    if (!layer) return;
    const mediaEl = layer.querySelector("[data-kap-bg-media]");
    const overlay = document.getElementById("kap-plugin-bg-overlay");
    const fit = cfg.bgFit || "cover";
    const opacity = _clampNum(cfg.bgOpacity, 0, 1, 0.35);
    const blur = _clampNum(cfg.bgBlur, 0, 24, 0);
    const brightness = _clampNum(cfg.bgBrightness, 0.3, 1.6, 1.0);
    const saturation = _clampNum(cfg.bgSaturation, 0, 2.0, 1.0);
    const rate = _clampNum(cfg.bgPlaybackRate, 0.25, 2.0, 1.0);
    const scale = blur > 0 ? 1 + Math.min(0.12, blur * 0.005) : 1;
    if (mediaEl) {
      mediaEl.style.objectFit = fit;
      mediaEl.style.opacity = String(opacity);
      mediaEl.style.filter = `blur(${blur}px) brightness(${brightness}) saturate(${saturation})`;
      mediaEl.style.transform = scale > 1 ? `scale(${scale.toFixed(3)})` : "none";
      if (mediaEl.tagName === "VIDEO") {
        try { mediaEl.playbackRate = rate; } catch {}
      }
    }
    if (overlay) {
      const ovColor = cfg.bgOverlayColor && HEX_COLOR_RE.test(cfg.bgOverlayColor)
        ? cfg.bgOverlayColor
        : "#000000";
      const ovOpacity = _clampNum(cfg.bgOverlayOpacity, 0, 0.85, 0);
      overlay.style.backgroundColor = ovColor;
      overlay.style.opacity = String(ovOpacity);
    }
  }

  function _bindPluginVideoVisibility() {
    if (_pluginVideoVisBound) return;
    _pluginVideoVisBound = true;
    document.addEventListener("visibilitychange", () => {
      const vid = document.querySelector("#kap-plugin-bg-layer video");
      if (!vid) return;
      if (document.hidden) {
        try { vid.pause(); } catch {}
      } else {
        try { vid.play().catch(() => {}); } catch {}
      }
    });
  }

  async function _syncPluginBgMedia(cfg) {
    const mode = cfg.bgMode || "none";
    const pid = cfg._pid || "";
    const slot = cfg.bgSlot || "";
    if (mode === "none" || !pid || !slot) {
      _clearPluginBgLayer();
      return;
    }
    const ver = String(cfg.bgVersion || 0);
    const cacheKey = `${pid}|${slot}|${mode}|${ver}`;
    if (_pluginBgCacheKey === cacheKey && document.getElementById("kap-plugin-bg-layer")) {
      _applyPluginBgStyle(cfg);
      return;
    }
    const reqSeq = ++_pluginBgRequestSeq;
    try {
      const res = await _bridgeFetch(
        `${BRIDGE_URL}/api/plugins/${encodeURIComponent(pid)}/media/${encodeURIComponent(slot)}`
      );
      if (reqSeq !== _pluginBgRequestSeq) return;
      if (!res.ok) {
        _clearPluginBgLayer();
        return;
      }
      const blob = await res.blob();
      if (reqSeq !== _pluginBgRequestSeq) return;
      const mime = (blob.type || res.headers.get("Content-Type") || "").toLowerCase();
      const isVideo = mode === "video" || mime.startsWith("video/");
      const objectUrl = URL.createObjectURL(blob);

      const layer = _ensurePluginBgContainer();
      const prev = layer.querySelector("[data-kap-bg-media]");
      if (prev) {
        if (prev.tagName === "VIDEO") {
          try { prev.pause(); prev.removeAttribute("src"); prev.load(); } catch {}
        }
        prev.remove();
      }
      if (_pluginBgObjectUrl) {
        try { URL.revokeObjectURL(_pluginBgObjectUrl); } catch {}
      }
      _pluginBgObjectUrl = objectUrl;
      _pluginBgCacheKey = cacheKey;
      _pluginBgMediaKind = isVideo ? "video" : "image";

      const el = document.createElement(isVideo ? "video" : "img");
      el.setAttribute("data-kap-bg-media", _pluginBgMediaKind);
      el.style.cssText =
        "position:absolute;inset:0;width:100%;height:100%;pointer-events:none;transition:opacity 0.2s,filter 0.15s;";
      if (isVideo) {
        el.muted = true;
        el.defaultMuted = true;
        el.loop = true;
        el.autoplay = true;
        el.playsInline = true;
        el.src = objectUrl;
        _bindPluginVideoVisibility();
      } else {
        el.alt = "";
        el.decoding = "async";
        el.onerror = () => {
          // Fallback to data: URL if an older Tauri CSP blocks blob: in img-src
          if (el.dataset.kapDataFallback || blob.size > 15 * 1024 * 1024) return;
          el.dataset.kapDataFallback = "1";
          const reader = new FileReader();
          reader.onload = () => {
            if (typeof reader.result === "string") el.src = reader.result;
          };
          reader.readAsDataURL(blob);
        };
        el.src = objectUrl;
      }
      const overlay = document.getElementById("kap-plugin-bg-overlay");
      if (overlay) layer.insertBefore(el, overlay);
      else layer.appendChild(el);
      _applyPluginBgStyle(cfg);
      if (isVideo) {
        el.play().catch(() => {});
      }
    } catch {
      if (reqSeq === _pluginBgRequestSeq) _clearPluginBgLayer();
    }
  }

  async function _syncPluginCustomFont(cfg) {
    const pid = cfg._pid || "";
    const slot = cfg.customFontSlot || "";
    if (cfg.fontPreset !== "custom" || !pid || !slot || typeof FontFace === "undefined") {
      _clearPluginCustomFont();
      return "";
    }
    const ver = String(cfg.customFontVersion || 0);
    const cacheKey = `${pid}|${slot}|${ver}`;
    if (_pluginFontCacheKey === cacheKey && _pluginFontFamily) {
      return _pluginFontFamily;
    }
    const reqSeq = ++_pluginFontRequestSeq;
    try {
      const res = await _bridgeFetch(
        `${BRIDGE_URL}/api/plugins/${encodeURIComponent(pid)}/media/${encodeURIComponent(slot)}`
      );
      if (reqSeq !== _pluginFontRequestSeq) return _pluginFontFamily;
      if (!res.ok) {
        _clearPluginCustomFont();
        return "";
      }
      const buf = await res.arrayBuffer();
      if (reqSeq !== _pluginFontRequestSeq) return _pluginFontFamily;
      const safeVer = ver.replace(/[^0-9a-z]/gi, "").slice(-10) || "1";
      const family = `KapCustomFont_${safeVer}`;
      const face = new FontFace(family, buf);
      await face.load();
      if (reqSeq !== _pluginFontRequestSeq) return _pluginFontFamily;
      _clearPluginCustomFont();
      document.fonts.add(face);
      _pluginFontFace = face;
      _pluginFontFamily = family;
      _pluginFontCacheKey = cacheKey;
      return family;
    } catch {
      if (reqSeq === _pluginFontRequestSeq) _clearPluginCustomFont();
      return "";
    }
  }

  function _buildPluginThemeCss(merged, customFontFamily) {
    const rootRules = [];
    const extraCss = [];

    for (const k of themeKeys) {
      if (merged[k]) rootRules.push(`${k}:${merged[k]}`);
    }
    if (merged["--kap-plugin-accent"]) {
      rootRules.push(`--primary:${merged["--kap-plugin-accent"]} !important`);
      rootRules.push(`--ring:${merged["--kap-plugin-accent"]} !important`);
      rootRules.push(`--sidebar-ring:${merged["--kap-plugin-accent"]} !important`);
      rootRules.push(`--kap-accent:${merged["--kap-plugin-accent"]} !important`);
    }
    if (merged["--kap-plugin-text"]) {
      rootRules.push(`--primary-foreground:${merged["--kap-plugin-text"]} !important`);
    }
    if (merged["--kap-plugin-border"]) {
      rootRules.push(`--border:${merged["--kap-plugin-border"]} !important`);
      rootRules.push(`--sidebar-border:${merged["--kap-plugin-border"]} !important`);
    }
    if (merged["--kap-plugin-sidebar-bg"]) {
      rootRules.push(`--sidebar:${merged["--kap-plugin-sidebar-bg"]} !important`);
      rootRules.push(`--sidebar-background:${merged["--kap-plugin-sidebar-bg"]} !important`);
    }
    if (merged["--kap-plugin-sidebar-text"]) {
      rootRules.push(`--sidebar-foreground:${merged["--kap-plugin-sidebar-text"]} !important`);
    }
    if (merged["--kap-plugin-sidebar-accent"]) {
      rootRules.push(`--sidebar-accent:${merged["--kap-plugin-sidebar-accent"]} !important`);
    }
    if (merged["--kap-plugin-bg"]) {
      rootRules.push(`--background:${merged["--kap-plugin-bg"]} !important`);
    }
    if (merged["--kap-plugin-card-bg"]) {
      rootRules.push(`--card:${merged["--kap-plugin-card-bg"]} !important`);
      rootRules.push(`--popover:${merged["--kap-plugin-card-bg"]} !important`);
    }
    if (merged["--kap-plugin-fg"]) {
      rootRules.push(`--foreground:${merged["--kap-plugin-fg"]} !important`);
      rootRules.push(`--card-foreground:${merged["--kap-plugin-fg"]} !important`);
      rootRules.push(`--popover-foreground:${merged["--kap-plugin-fg"]} !important`);
    }
    if (merged["--kap-plugin-muted-fg"]) {
      rootRules.push(`--muted-foreground:${merged["--kap-plugin-muted-fg"]} !important`);
    }

    if (typeof merged.radius === "number") {
      rootRules.push(`--radius:${merged.radius}px !important`);
      extraCss.push(
        `.kp-card, .kp-btn, [class*="rounded-lg"], [class*="rounded-md"], [class*="rounded-xl"] { border-radius: ${merged.radius}px !important; }`
      );
    }

    if (rootRules.length) {
      extraCss.push(`:root, .dark, .light { ${rootRules.join("; ")}; }`);
    }

    const hasBg = merged.bgMode && merged.bgMode !== "none" && merged.bgSlot;
    const surfOp = typeof merged.surfaceOpacity === "number" ? merged.surfaceOpacity : 1;
    const sideOp = typeof merged.sidebarOpacity === "number" ? merged.sidebarOpacity : surfOp;
    const glassBlur = typeof merged.glassBlur === "number" ? merged.glassBlur : 0;
    const tint = merged.surfaceTint && HEX_COLOR_RE.test(merged.surfaceTint) ? merged.surfaceTint : "";
    const mainBgColor = merged["--kap-plugin-bg"] || "";
    const cardBgColor = merged["--kap-plugin-card-bg"] || "";
    const sidebarBgColor = merged["--kap-plugin-sidebar-bg"] || "";
    const sidebarTextColor = merged["--kap-plugin-sidebar-text"] || "";
    const fgColor = merged["--kap-plugin-fg"] || "";
    const mutedFgColor = merged["--kap-plugin-muted-fg"] || "";

    if (mainBgColor && !hasBg) {
      extraCss.push(
        `html, body, #root, #root .bg-background { background-color: ${mainBgColor} !important; }`
      );
    }
    if (fgColor) {
      extraCss.push(
        `body, #root, .kp-card, .kp-drawer { color: ${fgColor} !important; }`
      );
    }
    if (mutedFgColor) {
      extraCss.push(
        `.text-muted-foreground, .kp-setting-desc, .otp-muted { color: ${mutedFgColor} !important; }`
      );
    }
    if (sidebarTextColor) {
      extraCss.push(
        `aside, [data-sidebar], .bg-sidebar, aside button:not(.bg-primary):not(.kp-nav-active), [data-sidebar] button:not(.bg-primary):not(.kp-nav-active), .bg-sidebar button:not(.bg-primary):not(.kp-nav-active), aside a, [data-sidebar] a { color: ${sidebarTextColor} !important; }`
      );
    }

    if (hasBg) {
      const mainPct = Math.round(_clampNum(surfOp, 0.1, 1, 0.82) * 100);
      const rootAlpha = Math.max(0, Math.min(88, Math.round(mainPct * 0.72)));
      const bgBase = tint || mainBgColor || "var(--background, #ffffff)";
      extraCss.push(
        `html, body { background-color: transparent !important; }`,
        `#root { position: relative; z-index: 1; min-height: 100vh; background-color: color-mix(in srgb, ${bgBase} ${rootAlpha}%, transparent) !important; }`,
        `#root .bg-background { background-color: color-mix(in srgb, ${bgBase} ${rootAlpha}%, transparent) !important; }`
      );
    }

    if (surfOp < 0.999 || glassBlur > 0 || tint || cardBgColor || sidebarBgColor) {
      const cardPct = Math.round(_clampNum(surfOp, 0.15, 1, 1) * 100);
      const sidePct = Math.round(_clampNum(sideOp, 0.15, 1, 1) * 100);
      const blurRule = glassBlur > 0
        ? `backdrop-filter: blur(${glassBlur}px) saturate(1.15) !important; -webkit-backdrop-filter: blur(${glassBlur}px) saturate(1.15) !important;`
        : "";
      const cardBase = cardBgColor || tint || "var(--card, #ffffff)";
      const sideBase = sidebarBgColor || tint || "var(--sidebar, var(--card, #ffffff))";
      const cardColor = cardPct < 100
        ? `color-mix(in srgb, ${cardBase} ${cardPct}%, transparent)`
        : cardBase;
      const sideColor = sidePct < 100
        ? `color-mix(in srgb, ${sideBase} ${sidePct}%, transparent)`
        : sideBase;
      if (surfOp < 0.999 || glassBlur > 0 || tint || cardBgColor) {
        extraCss.push(
          `.bg-card, [data-slot="card"], .kp-card, [role="dialog"]:not(#kap-tutorial-modal):not(#kap-tut-card), .bg-popover { background-color: ${cardColor} !important; ${blurRule} }`
        );
      }
      if (surfOp < 0.999 || glassBlur > 0 || tint || sidebarBgColor) {
        extraCss.push(
          `aside, [data-sidebar], .bg-sidebar { background-color: ${sideColor} !important; ${blurRule} }`
        );
      }
    }

    let fontStack = "";
    if (merged.fontPreset === "custom" && customFontFamily) {
      fontStack = `"${customFontFamily}", system-ui, -apple-system, sans-serif`;
    } else if (merged.fontPreset && PLUGIN_FONT_PRESETS[merged.fontPreset]) {
      fontStack = PLUGIN_FONT_PRESETS[merged.fontPreset];
    }
    if (fontStack) {
      extraCss.push(
        `:root { --kap-plugin-font: ${fontStack}; }`,
        `body, #root, #root button, #root input, #root select, #root textarea, #root p, #root span, #root a, #root h1, #root h2, #root h3, #root h4, #root label, #root div { font-family: ${fontStack} !important; }`,
        `code, pre, kbd, samp { font-family: "Cascadia Mono", "Consolas", monospace !important; }`
      );
    }

    if (typeof merged.fontScale === "number" && Math.abs(merged.fontScale - 1) > 0.005) {
      extraCss.push(`html { font-size: ${(16 * merged.fontScale).toFixed(2)}px !important; }`);
    }
    if (typeof merged.letterSpacing === "number" && Math.abs(merged.letterSpacing) > 0.001) {
      extraCss.push(`body, #root { letter-spacing: ${merged.letterSpacing.toFixed(3)}em !important; }`);
    }

    return extraCss.join("\n");
  }

  async function renderPluginTheme() {
    const merged = Object.assign({}, ...themeLayers.values());
    const style = ensureStyleEl("kap-plugin-colors");
    if (!Object.keys(merged).length) {
      style.textContent = "";
      _clearPluginBgLayer();
      _clearPluginCustomFont();
      return;
    }
    // Apply colors / layout immediately so sliders stay responsive
    style.textContent = _buildPluginThemeCss(merged, _pluginFontFamily);
    const [, loadedFont] = await Promise.all([
      _syncPluginBgMedia(merged),
      _syncPluginCustomFont(merged),
    ]);
    // Re-apply CSS after async font load (and verify layer wasn't cleared while awaiting)
    const latest = Object.assign({}, ...themeLayers.values());
    if (!Object.keys(latest).length) {
      style.textContent = "";
      _clearPluginBgLayer();
      _clearPluginCustomFont();
      return;
    }
    style.textContent = _buildPluginThemeCss(latest, loadedFont || _pluginFontFamily);
    document.documentElement.dataset.kapPluginThemeRev = String(Date.now());
  }

  function _validateThemePayload(pid, values) {
    if (!values || typeof values !== "object" || Array.isArray(values)) {
      throw new Error("Theme values must be an object");
    }
    const safe = {};
    let hasAny = false;
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined || value === null || value === "") {
        continue;
      }
      if (themeKeys.includes(key)) {
        if (typeof value !== "string" || !HEX_COLOR_RE.test(value)) {
          throw new Error("Invalid theme color");
        }
        safe[key] = value;
        hasAny = true;
      } else if (key === "bgOverlayColor" || key === "surfaceTint") {
        if (typeof value !== "string" || !HEX_COLOR_RE.test(value)) {
          throw new Error(`Invalid color for ${key}`);
        }
        safe[key] = value;
        hasAny = true;
      } else if (key === "bgMode") {
        if (!["none", "image", "video"].includes(value)) {
          throw new Error("Invalid bgMode");
        }
        safe.bgMode = value;
        hasAny = true;
      } else if (key === "bgSlot" || key === "customFontSlot") {
        if (typeof value !== "string" || !PLUGIN_MEDIA_SLOT_RE.test(value)) {
          throw new Error(`Invalid media slot for ${key}`);
        }
        safe[key] = value;
        hasAny = true;
      } else if (key === "bgVersion" || key === "customFontVersion") {
        const num = Number(value);
        if (!Number.isFinite(num) || num < 0) throw new Error(`Invalid ${key}`);
        safe[key] = Math.floor(num);
        hasAny = true;
      } else if (key === "bgFit") {
        if (!["cover", "contain", "fill"].includes(value)) throw new Error("Invalid bgFit");
        safe.bgFit = value;
        hasAny = true;
      } else if (key === "bgOpacity") {
        safe.bgOpacity = _clampNum(value, 0, 1, 0.35);
        hasAny = true;
      } else if (key === "bgBlur") {
        safe.bgBlur = _clampNum(value, 0, 24, 0);
        hasAny = true;
      } else if (key === "bgBrightness") {
        safe.bgBrightness = _clampNum(value, 0.3, 1.6, 1.0);
        hasAny = true;
      } else if (key === "bgSaturation") {
        safe.bgSaturation = _clampNum(value, 0, 2.0, 1.0);
        hasAny = true;
      } else if (key === "bgPlaybackRate") {
        safe.bgPlaybackRate = _clampNum(value, 0.25, 2.0, 1.0);
        hasAny = true;
      } else if (key === "bgOverlayOpacity") {
        safe.bgOverlayOpacity = _clampNum(value, 0, 0.85, 0);
        hasAny = true;
      } else if (key === "surfaceOpacity") {
        safe.surfaceOpacity = _clampNum(value, 0.15, 1, 1);
        hasAny = true;
      } else if (key === "sidebarOpacity") {
        safe.sidebarOpacity = _clampNum(value, 0.15, 1, 1);
        hasAny = true;
      } else if (key === "glassBlur") {
        safe.glassBlur = _clampNum(value, 0, 24, 0);
        hasAny = true;
      } else if (key === "radius") {
        safe.radius = _clampNum(value, 0, 24, 8);
        hasAny = true;
      } else if (key === "fontPreset") {
        if (typeof value !== "string" || !(value === "custom" || Object.prototype.hasOwnProperty.call(PLUGIN_FONT_PRESETS, value))) {
          throw new Error("Invalid fontPreset");
        }
        safe.fontPreset = value;
        hasAny = true;
      } else if (key === "fontScale") {
        safe.fontScale = _clampNum(value, 0.85, 1.25, 1);
        hasAny = true;
      } else if (key === "letterSpacing") {
        safe.letterSpacing = _clampNum(value, -0.02, 0.12, 0);
        hasAny = true;
      } else {
        throw new Error(`Invalid theme key: ${key}`);
      }
    }
    if (hasAny) safe._pid = pid;
    return safe;
  }

  // plus/plugins/api.js
  const _pluginLangListeners = new Set();
  const _loadedPluginIds = new Set();
  const _pluginRuntimeErrors = new Map();
  const _pluginSettingsPanels = new Map();

  function _requirePluginPerm(manifest, perm) {
    const perms = Array.isArray(manifest.permissions) ? manifest.permissions : [];
    if (!perms.includes(perm)) {
      throw new Error(`Plugin "${manifest.id}" lacks required permission: ${perm}`);
    }
  }

  function pluginStorageKey(key) {
    const k = String(key);
    if (k === "__proto__" || k === "constructor" || k === "prototype") {
      throw new Error("Invalid plugin storage key");
    }
    return k;
  }

  // IPC では文字列の JSON に統一する。部分ビューの前後を含めず、3 バイト境界で分割する。
  function arrayBufferToBase64(data) {
    const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : data;
    if (!(bytes instanceof Uint8Array)) throw new Error("Media binary data is required");
    if (typeof bytes.toBase64 === "function") return bytes.toBase64();
    const chunks = [];
    const size = 3 * 8192;
    for (let i = 0; i < bytes.length; i += size) {
      chunks.push(btoa(String.fromCharCode(...bytes.subarray(i, i + size))));
    }
    return chunks.join("");
  }

  function createPluginAPI(manifest) {
    const pid = String(manifest.id || "");
    const perms = Object.freeze(Array.isArray(manifest.permissions) ? [...manifest.permissions] : []);
    return Object.freeze({
      id: pid,
      version: String(manifest.version || "0.0.0"),
      permissions: perms,
      theme: Object.freeze({
        async set(values) {
          _requirePluginPerm(manifest, "theme");
          const safe = _validateThemePayload(pid, values);
          if (Object.keys(safe).length === 0) {
            themeLayers.delete(pid);
          } else {
            themeLayers.set(pid, safe);
          }
          await renderPluginTheme();
        },
        async uploadMedia(slot, filename, data) {
          _requirePluginPerm(manifest, "theme");
          const cleanSlot = String(slot || "").trim().toLowerCase();
          if (!PLUGIN_MEDIA_SLOT_RE.test(cleanSlot)) {
            throw new Error("Invalid media slot name");
          }
          const cleanName = String(filename || "").trim();
          if (!cleanName) throw new Error("Filename is required");
          const dataBase64 = typeof data === "string" ? data : arrayBufferToBase64(data);
          if (!dataBase64) throw new Error("Media binary data is required");
          const body = JSON.stringify({ filename: cleanName, dataBase64 });
          const headers = { "Content-Type": "application/json" };
          const res = await _bridgeFetch(
            `${BRIDGE_URL}/api/plugins/${encodeURIComponent(pid)}/media/${encodeURIComponent(cleanSlot)}`,
            { method: "POST", headers, body }
          );
          const payload = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(payload.error || `Media upload failed (${res.status})`);
          return payload;
        },
        async listMedia() {
          _requirePluginPerm(manifest, "theme");
          const res = await _bridgeFetch(`${BRIDGE_URL}/api/plugins/${encodeURIComponent(pid)}/media`);
          const payload = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(payload.error || `Media list failed (${res.status})`);
          return payload.media || {};
        },
        async deleteMedia(slot) {
          _requirePluginPerm(manifest, "theme");
          const cleanSlot = String(slot || "").trim().toLowerCase();
          if (!PLUGIN_MEDIA_SLOT_RE.test(cleanSlot)) {
            throw new Error("Invalid media slot name");
          }
          const res = await _bridgeFetch(
            `${BRIDGE_URL}/api/plugins/${encodeURIComponent(pid)}/media/${encodeURIComponent(cleanSlot)}/delete`,
            { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }
          );
          const payload = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(payload.error || `Media delete failed (${res.status})`);
          return payload;
        },
      }),
      toast(message, tone = "info") {
        _requirePluginPerm(manifest, "toast");
        showKpToast(message, tone);
      },
      ui: Object.freeze({
        async copyText(text) {
          _requirePluginPerm(manifest, "ui:settings");
          if (typeof text !== "string") {
            throw new Error("copyText requires a string");
          }
          if (text.length > 1024 * 1024) {
            throw new Error("Text exceeds maximum clipboard size (1 MiB)");
          }
          await navigator.clipboard.writeText(text);
          return true;
        },
        async downloadFile(filename, content) {
          _requirePluginPerm(manifest, "ui:settings");
          if (typeof filename !== "string" || typeof content !== "string") {
            throw new Error("downloadFile requires string filename and content");
          }
          if (content.length > 10 * 1024 * 1024) {
            throw new Error("Download content exceeds maximum size (10 MiB)");
          }
          const leaf = filename.replace(/[\\/]+/g, "_").replace(/[^\w.-]/g, "_").replace(/^\.+/, "");
          const extMatch = /\.(json|csv|md|txt)$/i.exec(leaf);
          if (!leaf || !extMatch) {
            throw new Error("Allowed download extensions are .json, .csv, .md, .txt");
          }
          const ext = extMatch[1].toLowerCase();
          const mime = ext === "json"
            ? "application/json;charset=utf-8"
            : ext === "csv"
            ? "text/csv;charset=utf-8"
            : ext === "md"
            ? "text/markdown;charset=utf-8"
            : "text/plain;charset=utf-8";
          const blob = new Blob([content], { type: mime });
          const url = URL.createObjectURL(blob);
          try {
            const a = document.createElement("a");
            a.href = url;
            a.download = leaf;
            a.style.display = "none";
            document.body.appendChild(a);
            a.click();
            a.remove();
          } finally {
            setTimeout(() => URL.revokeObjectURL(url), 1000);
          }
          return true;
        },
      }),
      i18n: Object.freeze({
        getLang() {
          _requirePluginPerm(manifest, "i18n");
          return getActiveUiLang();
        },
        onLangChange(cb) {
          _requirePluginPerm(manifest, "i18n");
          if (typeof cb === "function") _pluginLangListeners.add(cb);
          return () => _pluginLangListeners.delete(cb);
        },
      }),
      storage: Object.freeze({
        async get(key) {
          _requirePluginPerm(manifest, "storage");
          const k = pluginStorageKey(key);
          const res = await _bridgeFetch(`${BRIDGE_URL}/api/plugins/${encodeURIComponent(pid)}/storage`);
          if (!res.ok) throw new Error(`Storage read failed (${res.status})`);
          const data = await res.json();
          return data.storage && Object.prototype.hasOwnProperty.call(data.storage, k)
            ? data.storage[k] : undefined;
        },
        async set(key, value) {
          _requirePluginPerm(manifest, "storage");
          const res = await _bridgeFetch(`${BRIDGE_URL}/api/plugins/${encodeURIComponent(pid)}/storage`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ key: pluginStorageKey(key), value }),
          });
          if (!res.ok) throw new Error(`Storage write failed (${res.status})`);
          return res.json();
        },
      }),
      assets: Object.freeze({
        async list() {
          _requirePluginPerm(manifest, "assets:read");
          const res = await _bridgeFetch(`${BRIDGE_URL}/api/assets`);
          if (!res.ok) throw new Error(`Assets read failed (${res.status})`);
          const data = await res.json();
          return Array.isArray(data.items) ? data.items : [];
        },
        async fetchBoothTags(boothItemIds) {
          _requirePluginPerm(manifest, "assets:read");
          const rawList = Array.isArray(boothItemIds) ? boothItemIds : [boothItemIds];
          const cleanIds = [];
          const seen = new Set();
          for (const raw of rawList) {
            const n = Number(raw);
            if (Number.isInteger(n) && n > 0 && !seen.has(n)) {
              seen.add(n);
              cleanIds.push(n);
            }
          }
          if (!cleanIds.length) throw new Error("boothItemIds must contain at least one positive integer");
          if (cleanIds.length > 20) throw new Error("boothItemIds cannot exceed 20 items per request");
          const res = await _bridgeFetch(`${BRIDGE_URL}/api/booth/tags/fetch`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ boothItemIds: cleanIds }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error || `BOOTH tag fetch failed (${res.status})`);
          return data;
        },
        async bulkUpdate(payload) {
          _requirePluginPerm(manifest, "assets:write");
          if (!payload || typeof payload !== "object") {
            throw new Error("payload must be an object");
          }
          const assetIds = Array.isArray(payload.assetIds)
            ? payload.assetIds.map((x) => String(x || "").trim()).filter(Boolean)
            : [];
          if (!assetIds.length) throw new Error("assetIds must be a non-empty array");
          const cleanBody = {
            assetIds,
            dryRun: Boolean(payload.dryRun),
          };
          if (typeof payload.category === "string" && payload.category.trim()) {
            cleanBody.category = payload.category.trim();
          }
          if (payload.clearCategory === true) {
            cleanBody.clearCategory = true;
          }
          if (Array.isArray(payload.addTags)) {
            cleanBody.addTags = payload.addTags.map((t) => String(t || "").trim()).filter(Boolean);
          }
          if (Array.isArray(payload.removeTags)) {
            cleanBody.removeTags = payload.removeTags.map((t) => String(t || "").trim()).filter(Boolean);
          }
          if (Array.isArray(payload.addSupportedAvatars)) {
            cleanBody.addSupportedAvatars = payload.addSupportedAvatars.map((t) => String(t || "").trim()).filter(Boolean);
          }
          if (Array.isArray(payload.removeSupportedAvatars)) {
            cleanBody.removeSupportedAvatars = payload.removeSupportedAvatars.map((t) => String(t || "").trim()).filter(Boolean);
          }
          // 本体稼働中は専用 Tauri コマンド経由でネイティブ確認＋本体 AssetStorage へ直接アトミック反映する。
          const bridgeIpc = typeof getBridgeIpc === "function" ? getBridgeIpc() : null;
          if (bridgeIpc && typeof bridgeIpc.bulkUpdateAssetsConfirmed === "function") {
            return await bridgeIpc.bulkUpdateAssetsConfirmed(cleanBody);
          }
          const cfgRes = await _bridgeFetch(`${BRIDGE_URL}/api/config`);
          const cfgData = cfgRes.ok ? await cfgRes.json().catch(() => ({})) : {};
          const reqHeaders = { "Content-Type": "application/json" };
          if (cfgData && cfgData.libraryId) {
            reqHeaders["X-KonoAsset-Library-Id"] = String(cfgData.libraryId);
          }
          const res = await _bridgeFetch(`${BRIDGE_URL}/api/assets/bulk-update`, {
            method: "POST",
            headers: reqHeaders,
            body: JSON.stringify({ ...cleanBody, allowIfRunning: false }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            const msg = data.error || data.message || `Assets bulk update failed (${res.status})`;
            throw new Error(msg);
          }
          return data;
        },
      }),
    });
  }

  window.KonoAssetsPluginAPI = Object.freeze({
    version: "1.0.0",
    getLoadedPlugins: () => Array.from(_loadedPluginIds),
  });

  // plus/plugins/runtime.js
  const PLUGIN_ORDER_KEY = "konoassets_plus_plugin_order_v1";

  function loadPluginOrder() {
    try {
      const raw = safeJsonParse(localStorage.getItem(PLUGIN_ORDER_KEY) || "[]");
      return Array.isArray(raw) ? raw.filter((x) => typeof x === "string") : [];
    } catch {
      return [];
    }
  }

  function savePluginOrder(order) {
    try {
      localStorage.setItem(PLUGIN_ORDER_KEY, JSON.stringify(order));
    } catch {
      // Ignore storage quota errors
    }
  }

  function sortPluginsByOrder(plugins) {
    const order = loadPluginOrder();
    const rank = new Map(order.map((id, i) => [id, i]));
    return plugins
      .map((p, idx) => ({ p, idx, r: rank.has(p.id) ? rank.get(p.id) : Number.MAX_SAFE_INTEGER }))
      .sort((a, b) => (a.r !== b.r ? a.r - b.r : a.idx - b.idx))
      .map((x) => x.p);
  }

  function reorderEnabledPlugin(sourceId, targetId, position = "before") {
    if (!sourceId || !targetId || sourceId === targetId) return;
    const activeIds = sortPluginsByOrder(
      _latestPlugins.filter((p) => p.enabled && !p.error)
    ).map((p) => p.id);
    const fromIdx = activeIds.indexOf(sourceId);
    const toIdx = activeIds.indexOf(targetId);
    if (fromIdx < 0 || toIdx < 0) return;
    activeIds.splice(fromIdx, 1);
    let insertIdx = activeIds.indexOf(targetId);
    if (position === "after") insertIdx += 1;
    activeIds.splice(insertIdx, 0, sourceId);
    const prevOrder = loadPluginOrder();
    const rest = prevOrder.filter((id) => !activeIds.includes(id));
    savePluginOrder([...activeIds, ...rest]);
    renderSidebarPluginItems();
  }

  function moveEnabledPluginByDelta(pluginId, delta) {
    const activeIds = sortPluginsByOrder(
      _latestPlugins.filter((p) => p.enabled && !p.error)
    ).map((p) => p.id);
    const idx = activeIds.indexOf(pluginId);
    const nextIdx = idx + delta;
    if (idx < 0 || nextIdx < 0 || nextIdx >= activeIds.length) return;
    [activeIds[idx], activeIds[nextIdx]] = [activeIds[nextIdx], activeIds[idx]];
    const prevOrder = loadPluginOrder();
    const rest = prevOrder.filter((id) => !activeIds.includes(id));
    savePluginOrder([...activeIds, ...rest]);
    renderSidebarPluginItems();
  }

  const frames = new Map();
  function unloadPlugin(pluginId) {
    frames.get(pluginId)?.dispose();
    frames.delete(pluginId);
    if (themeLayers.delete(pluginId)) renderPluginTheme();
    document.querySelectorAll(`[data-kap-plugin="${CSS.escape(pluginId)}"]`).forEach((el) => el.remove());
    _pluginSettingsPanels.delete(pluginId);
    _loadedPluginIds.delete(pluginId);
  }

  async function mountSinglePlugin(p) {
    const pid = p.id;
    unloadPlugin(pid);
    _pluginRuntimeErrors.delete(pid);
    let frame;
    try {
      const readAsset = async name => {
        if (!name) return "";
        const encoded = String(name)
          .split("/")
          .map(seg => encodeURIComponent(seg))
          .join("/");
        const res = await _bridgeFetch(`${BRIDGE_URL}/api/plugins/${encodeURIComponent(pid)}/files/${encoded}`);
        if (!res.ok) throw new Error(String(res.status));
        return res.text();
      };
      frame = window.kapPluginFrame(
        p,
        createPluginAPI(p),
        BRIDGE_URL,
        getActiveUiLang,
        open => {
          _pluginSettingsPanels.set(pid, [open]);
          if (_activePlusView?.type === "plugin" && _activePlusView.pluginId === pid) {
            renderPluginDetailContent(pid);
          }
        },
        pluginFramesLayer || undefined
      );
      frames.set(pid, frame);
      const [renderer, css] = await Promise.all([readAsset(p.injects?.renderer), readAsset(p.injects?.css)]);
      if (frames.get(pid) !== frame) return;
      await frame.start(renderer, css);
      if (frames.get(pid) !== frame) return;
      _loadedPluginIds.add(pid);
    } catch (err) {
      if (frames.get(pid) !== frame) return;
      unloadPlugin(pid);
      _pluginRuntimeErrors.set(pid, err instanceof Error ? err.message : String(err));
      console.error(`[KAP Plugin] Failed to load "${pid}":`, err);
    }
  }

  let _pluginsLoadPromise = null;
  async function loadEnabledPlugins() {
    if (_pluginsLoadPromise) return _pluginsLoadPromise;
    const epoch = bridgeEpoch;
    _pluginsLoadPromise = (async () => {
      const res = await _bridgeFetch(`${BRIDGE_URL}/api/plugins`);
      if (!res.ok) throw new Error(String(res.status));
      const { plugins } = await res.json();
      if (epoch !== bridgeEpoch || !_bridgeOnline) return;
      const list = Array.isArray(plugins) ? plugins : [];
      _latestPlugins = list;
      for (const p of list) {
        if (p.enabled && !p.error && !frames.has(p.id)) await mountSinglePlugin(p);
      }
      renderSidebarPluginItems();
      if (_activePlusView?.type === "plugin") {
        renderPluginDetailContent(_activePlusView.pluginId);
      }
    })();
    try {
      return await _pluginsLoadPromise;
    } finally {
      if (epoch === bridgeEpoch) _pluginsLoadPromise = null;
    }
  }

  // plus/plugins/dialogs.js
  const PUZZLE_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;"><path d="M19.439 7.85c-.049.322.059.648.289.878l1.568 1.568c.47.47.706 1.087.706 1.704s-.235 1.233-.706 1.704l-1.611 1.611a.98.98 0 0 1-.837.276c-.47-.07-.802-.48-.968-.925a2.501 2.501 0 1 0-3.214 3.214c.446.166.855.497.925.968a.979.979 0 0 1-.276.837l-1.61 1.61a2.404 2.404 0 0 1-1.705.707 2.402 2.402 0 0 1-1.704-.706l-1.568-1.568a1.026 1.026 0 0 0-.877-.29c-.493.074-.84.504-1.02.968a2.5 2.5 0 1 1-3.237-3.237c.464-.18.894-.527.967-1.02a1.026 1.026 0 0 0-.289-.877l-1.568-1.568A2.402 2.402 0 0 1 1.998 12c0-.617.236-1.234.706-1.704L4.23 8.77c.24-.24.581-.353.917-.303.515.077.877.528 1.073 1.01a2.5 2.5 0 1 0 3.259-3.259c-.482-.196-.933-.558-1.01-1.073-.05-.336.062-.676.303-.917l1.525-1.525A2.402 2.402 0 0 1 12 1.998c.617 0 1.234.236 1.704.706l1.568 1.568c.23.23.556.338.877.29.493-.074.84-.504 1.02-.968a2.5 2.5 0 1 1 3.237 3.237c-.464.18-.894.527-.967 1.02Z"></path></svg>`;

  function createPermBadgeEl(perm, detailMap) {
    const det = detailMap.get(perm);
    const risk = det ? det.risk : "low";
    const riskLabel =
      risk === "critical"
        ? kpPluginT("plugin.riskCritical")
        : risk === "high"
          ? kpPluginT("plugin.riskHigh")
          : risk === "medium"
            ? kpPluginT("plugin.riskMedium")
            : kpPluginT("plugin.riskLow");
    const descText = kpPluginT(det?.descKey || `plugin.permDesc.${perm}`);
    const badge = document.createElement("span");
    badge.className =
      risk === "critical" || risk === "high"
        ? "kp-badge destructive"
        : risk === "medium"
          ? "kp-badge outline medium-risk"
          : "kp-badge secondary";
    badge.textContent = perm;
    badge.title = `[${riskLabel}] ${descText}`;
    return badge;
  }

  function openNativeApprovalModal(plugin, onApproved) {
    const existing = document.getElementById("kp-native-approve-dialog");
    if (existing) existing.remove();
    const dlg = document.createElement("div");
    dlg.id = "kp-native-approve-dialog";
    dlg.style.cssText =
      "position:fixed;inset:0;z-index:2147483645;background:rgba(0,0,0,0.55);display:flex;align-items:center;justify-content:center;padding:20px;";

    const box = document.createElement("div");
    box.className = "kp-card";
    box.style.cssText =
      "max-width:560px;width:100%;max-height:85vh;overflow-y:auto;padding:22px;background:var(--background,#fff);color:var(--foreground,#111);border:1px solid var(--border,#ddd);border-radius:12px;box-shadow:0 20px 50px rgba(0,0,0,0.28);display:flex;flex-direction:column;gap:14px;";

    const title = document.createElement("div");
    title.className = "kp-page-title";
    title.style.fontSize = "17px";
    title.textContent = `ネイティブプラグインの実行許可: ${plugin.name || plugin.id}`;
    box.appendChild(title);

    const prov = getPluginProvenanceInfo(plugin);
    const warn = document.createElement("div");
    warn.style.cssText =
      "padding:10px 12px;border-radius:8px;border:1px solid rgba(234,88,12,0.45);background:rgba(234,88,12,0.09);font-size:12.5px;line-height:1.5;";
    const baseWarn =
      plugin.trustStatus === "tampered"
        ? "注意: 以前の許可からファイル内容または権限が変更されています。変更内容を確認のうえ再許可してください。"
        : "注意: このプラグインはあなたの PC 上でローカルプログラムを実行します。信頼できる開発者のものだけ許可してください。";
    warn.textContent =
      prov.level === "low_trust" && prov.reasonText
        ? `${baseWarn}\n注意: ${kpPluginT("plugin.provenanceLowTrustHint", { reasons: prov.reasonText })}`
        : baseWarn;
    box.appendChild(warn);

    const infoPre = document.createElement("pre");
    infoPre.style.cssText =
      "margin:0;padding:10px 12px;border-radius:8px;background:var(--muted,rgba(0,0,0,0.05));font-size:12px;white-space:pre-wrap;word-break:break-all;";
    const cmdPreview = plugin.backend?.commandPreview || "-";
    const hashShort = plugin.contentHash ? `${plugin.contentHash.slice(0, 27)}…` : "-";
    infoPre.textContent =
      `ID: ${plugin.id} (v${plugin.version || "-"})\n` +
      `作者: ${plugin.author || kpPluginT("plugin.authorUnknown")}\n` +
      `配布元: ${prov.safeHomepage || "なし（未確認）"}\n` +
      `実行コマンド: ${cmdPreview}\n` +
      `SHA-256: ${hashShort}`;
    infoPre.title = plugin.contentHash || "";
    box.appendChild(infoPre);

    const permWrap = document.createElement("div");
    permWrap.style.cssText = "display:flex;gap:6px;flex-wrap:wrap;";
    const detailMap = new Map(
      (Array.isArray(plugin.permissionDetails) ? plugin.permissionDetails : []).map((d) => [d.id, d])
    );
    for (const perm of plugin.permissions || []) {
      permWrap.appendChild(createPermBadgeEl(perm, detailMap));
    }
    box.appendChild(permWrap);

    const mkCheck = (labelText) => {
      const lbl = document.createElement("label");
      lbl.style.cssText = "display:flex;gap:8px;align-items:flex-start;font-size:12.5px;cursor:pointer;";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.style.marginTop = "2px";
      const sp = document.createElement("span");
      sp.textContent = labelText;
      lbl.append(cb, sp);
      return { lbl, cb };
    };
    const c1 = mkCheck("このプラグインの作成元を信頼し、PC 上でプログラムが実行されることを理解しました。");
    const c2 = mkCheck("ファイルが変更された場合は自動停止し、再許可が必要になることを確認しました。");
    box.append(c1.lbl, c2.lbl);

    const actions = document.createElement("div");
    actions.style.cssText = "display:flex;justify-content:flex-end;gap:10px;margin-top:4px;";
    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "kp-btn secondary";
    cancelBtn.textContent = "キャンセル";
    cancelBtn.onclick = () => dlg.remove();

    const okBtn = document.createElement("button");
    okBtn.type = "button";
    okBtn.className = "kp-btn primary";
    okBtn.disabled = true;
    okBtn.textContent = kpPluginT("plugin.approveBtn");
    const syncDisabled = () => {
      okBtn.disabled = !(c1.cb.checked && c2.cb.checked);
    };
    c1.cb.onchange = syncDisabled;
    c2.cb.onchange = syncDisabled;

    okBtn.onclick = async () => {
      okBtn.disabled = true;
      try {
        const res = await requireBridgeIpc("approvePlugin").approvePlugin(
          plugin.id,
          plugin.contentHash,
          plugin.permissions || [],
          true
        );
        const data = await res.json();
        if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
        dlg.remove();
        showKpToast(kpPluginT("plugin.approvedToast", { name: plugin.name || plugin.id }), "ok");
        if (onApproved) await onApproved();
      } catch (err) {
        okBtn.disabled = false;
        showKpToast(kpPluginT("plugin.loadFailed", { error: err instanceof Error ? err.message : String(err) }), "error");
      }
    };

    actions.append(cancelBtn, okBtn);
    box.appendChild(actions);
    dlg.appendChild(box);
    dlg.addEventListener("click", (e) => {
      if (e.target === dlg) dlg.remove();
    });
    document.body.appendChild(dlg);
  }

  async function openPluginLogsModal(plugin) {
    const existing = document.getElementById("kp-plugin-logs-dialog");
    if (existing) existing.remove();
    const dlg = document.createElement("div");
    dlg.id = "kp-plugin-logs-dialog";
    dlg.style.cssText =
      "position:fixed;inset:0;z-index:2147483645;background:rgba(0,0,0,0.55);display:flex;align-items:center;justify-content:center;padding:20px;";
    const box = document.createElement("div");
    box.className = "kp-card";
    box.style.cssText =
      "max-width:680px;width:100%;max-height:80vh;padding:20px;background:var(--background,#fff);color:var(--foreground,#111);border:1px solid var(--border,#ddd);border-radius:12px;display:flex;flex-direction:column;gap:12px;";
    const head = document.createElement("div");
    head.style.cssText = "display:flex;justify-content:space-between;align-items:center;gap:10px;";
    const title = document.createElement("div");
    title.className = "kp-card-title";
    title.textContent = `プロセスログ: ${plugin.name || plugin.id}`;
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "kp-btn sm secondary";
    closeBtn.textContent = kpPluginT("plugin.closeSettings");
    closeBtn.onclick = () => dlg.remove();
    head.append(title, closeBtn);
    const pre = document.createElement("pre");
    pre.style.cssText =
      "margin:0;padding:12px;border-radius:8px;background:var(--muted,rgba(0,0,0,0.06));font-size:12px;line-height:1.45;overflow:auto;max-height:55vh;white-space:pre-wrap;";
    pre.textContent = "読み込み中...";
    box.append(head, pre);
    dlg.appendChild(box);
    dlg.addEventListener("click", (e) => {
      if (e.target === dlg) dlg.remove();
    });
    document.body.appendChild(dlg);
    try {
      const r = await _bridgeFetch(`${BRIDGE_URL}/api/plugins/${encodeURIComponent(plugin.id)}/logs`);
      const d = await r.json();
      const lines = Array.isArray(d.logs) ? d.logs : [];
      pre.textContent = lines.length ? lines.join("\n") : "(ログはまだありません)";
    } catch (err) {
      pre.textContent = `ログ取得失敗: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  function formatStorageSize(bytes) {
    const n = Number(bytes || 0);
    if (n < 1024) return `${n} B`;
    return `${(n / 1024).toFixed(1)} KB`;
  }

  function openPluginUninstallModal(plugin, onDone) {
    const existing = document.getElementById("kp-plugin-uninstall-dialog");
    if (existing) existing.remove();

    const dlg = document.createElement("div");
    dlg.id = "kp-plugin-uninstall-dialog";
    dlg.style.cssText =
      "position:fixed;inset:0;z-index:2147483645;background:rgba(0,0,0,0.55);display:flex;align-items:center;justify-content:center;padding:20px;";

    const box = document.createElement("div");
    box.className = "kp-card";
    box.style.cssText =
      "max-width:520px;width:100%;padding:20px;background:var(--background,#fff);color:var(--foreground,#111);border:1px solid var(--border,#ddd);border-radius:12px;display:flex;flex-direction:column;gap:14px;";

    const title = document.createElement("div");
    title.className = "kp-card-title";
    title.textContent = `${kpPluginT("plugin.uninstallTitle")}: ${plugin.name || plugin.id}`;
    box.appendChild(title);

    const desc = document.createElement("div");
    desc.className = "kp-setting-desc";
    desc.style.marginTop = "0";
    desc.textContent =
      "登録した数値・辞書・メモなどの保存データを残してプラグイン本体だけ削除するか、保存データごと完全に削除するか選べます。";
    box.appendChild(desc);

    const st = plugin.storageInfo || { hasData: false, keyCount: 0, sizeBytes: 0, keysPreview: [] };
    const infoBox = document.createElement("div");
    infoBox.style.cssText =
      "padding:10px 12px;border-radius:8px;background:var(--muted,rgba(0,0,0,0.05));font-size:12.5px;display:flex;flex-direction:column;gap:4px;";
    const stHead = document.createElement("strong");
    stHead.textContent = st.hasData
      ? `保存データあり: ${st.keyCount} 項目 (${formatStorageSize(st.sizeBytes)})`
      : "保存データ: なし（プラグイン本体のみ存在）";
    infoBox.appendChild(stHead);
    if (st.hasData && Array.isArray(st.keysPreview) && st.keysPreview.length) {
      const keysLine = document.createElement("div");
      keysLine.className = "kp-setting-desc";
      keysLine.style.marginTop = "0";
      keysLine.textContent = `保存キー: ${st.keysPreview.join(", ")}`;
      infoBox.appendChild(keysLine);
    }
    box.appendChild(infoBox);

    const actions = document.createElement("div");
    actions.style.cssText = "display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;margin-top:4px;";

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "kp-btn sm";
    cancelBtn.textContent = "キャンセル";
    cancelBtn.onclick = () => dlg.remove();

    async function doUninstall(deleteStorage) {
      keepBtn.disabled = true;
      purgeBtn.disabled = true;
      try {
        const r = await requireBridgeIpc("uninstallPlugin").uninstallPlugin(
          plugin.id,
          Boolean(deleteStorage)
        );
        const d = await r.json();
        if (!r.ok || !d.ok) throw new Error(d.error || `HTTP ${r.status}`);
        unloadPlugin(plugin.id);
        dlg.remove();
        showKpToast(
          kpPluginT(deleteStorage ? "plugin.uninstallPurgedDone" : "plugin.uninstallDone", {
            name: plugin.name || plugin.id,
          }),
          "ok"
        );
        if (typeof onDone === "function") await onDone(d);
      } catch (err) {
        keepBtn.disabled = false;
        purgeBtn.disabled = false;
        showKpToast(
          kpPluginT("plugin.loadFailed", { error: err instanceof Error ? err.message : String(err) }),
          "error"
        );
      }
    }

    const keepBtn = document.createElement("button");
    keepBtn.type = "button";
    keepBtn.id = "kp-uninstall-keep-data-btn";
    keepBtn.className = "kp-btn sm primary";
    keepBtn.textContent = kpPluginT("plugin.uninstallKeepBtn");
    keepBtn.onclick = () => doUninstall(false);

    const purgeBtn = document.createElement("button");
    purgeBtn.type = "button";
    purgeBtn.id = "kp-uninstall-purge-all-btn";
    purgeBtn.className = "kp-btn sm destructive-outline";
    purgeBtn.textContent = kpPluginT("plugin.uninstallPurgeBtn");
    purgeBtn.onclick = () => doUninstall(true);

    actions.append(cancelBtn, keepBtn, purgeBtn);
    box.appendChild(actions);
    dlg.appendChild(box);
    dlg.addEventListener("click", (e) => {
      if (e.target === dlg) dlg.remove();
    });
    document.body.appendChild(dlg);
  }

  // plus/plugins/install.js
  function setPluginBridgeControlsState(isOnline) {
    if (_bridgeOnline !== isOnline) bridgeEpoch++;
    if (!isOnline) _pluginsLoadPromise = null;
    _bridgeOnline = isOnline;
    const offlineTitle = `ローカルブリッジ（127.0.0.1:${getBridgePort()}）に未接続のため実行できません`;
    [
      "kp-bundled-install-all",
      "kp-plugins-install-zip",
      "kp-plugins-install-folder",
      "kp-plugins-open-folder",
      "kp-tg-unity-hotkey",
      "kp-unity-hotkey-apply",
      "kp-unity-hotkey-test",
    ].forEach((id) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.disabled = !_bridgeOnline;
      if (!_bridgeOnline) {
        el.title = offlineTitle;
      } else {
        el.removeAttribute("title");
      }
    });
  }

  async function refreshBundledPackPanel() {
    const epoch = bridgeEpoch;
    const listEl = document.getElementById("kp-bundled-pack-list");
    const descEl = document.getElementById("kp-bundled-pack-desc");
    const countEl = document.getElementById("kp-bundled-pack-count");
    const installAllBtn = document.getElementById("kp-bundled-install-all");
    if (!listEl) return;
    try {
      const r = await _bridgeFetch(`${BRIDGE_URL}/api/plugins/bundled`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const pack = await r.json();
      if (epoch !== bridgeEpoch || !_bridgeOnline) return;
      if (descEl) descEl.textContent = kpPluginT("plugin.bundledPackDesc");
      if (countEl) {
        countEl.textContent = extensionText("bundledCount", {
          installed: pack.installedCount || 0,
          total: pack.totalCount || 0,
        });
      }
      listEl.innerHTML = "";
      const items = Array.isArray(pack.items) ? pack.items : [];
      if (!items.length) {
        const empty = document.createElement("div");
        empty.className = "kp-setting-desc";
        empty.textContent = extensionText("bundledEmpty");
        listEl.appendChild(empty);
        return;
      }
      for (const item of items) {
        const localName = getLocalizedPluginName(item);
        const localSummary = getLocalizedPluginSummary(item);
        const localDesc = getLocalizedPluginDesc(item);
        const row = document.createElement("div");
        row.style.cssText =
          "display:flex;justify-content:space-between;align-items:center;gap:10px;padding:8px 10px;border:1px solid var(--border,hsl(240 5.9% 90%));border-radius:8px;flex-wrap:wrap;";
        const left = document.createElement("div");
        left.style.cssText = "min-width:0;flex:1;";
        const head = document.createElement("div");
        head.style.cssText = "display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:13px;font-weight:600;";
        const nameSpan = document.createElement("span");
        nameSpan.textContent = `${localName} v${item.version}`;
        head.appendChild(nameSpan);
        const stBadge = document.createElement("span");
        if (item.installed && item.updateAvailable) {
          stBadge.className = "kp-pill warn";
          stBadge.textContent = extensionText("bundledUpdateAvailable", { version: item.installedVersion });
        } else if (item.installed) {
          stBadge.className = "kp-pill ok";
          stBadge.textContent = extensionText(item.enabled ? "bundledInstalledOn" : "bundledInstalledOff");
        } else {
          stBadge.className = "kp-pill muted";
          stBadge.textContent = extensionText("bundledNotInstalled");
        }
        head.appendChild(stBadge);
        if (!item.installed && item.storageInfo && item.storageInfo.hasData) {
          const dataBadge = document.createElement("span");
          dataBadge.className = "kp-badge secondary";
          dataBadge.textContent = extensionText("bundledDataKept", { count: item.storageInfo.keyCount });
          head.appendChild(dataBadge);
        }
        left.appendChild(head);
        if (localSummary) {
          const summaryEl = document.createElement("div");
          summaryEl.style.cssText = "margin-top:3px;font-size:12.5px;font-weight:600;color:var(--foreground,inherit);line-height:1.45;";
          summaryEl.textContent = localSummary;
          left.appendChild(summaryEl);
        }
        const sub = document.createElement("div");
        sub.className = "kp-setting-desc";
        sub.style.marginTop = "2px";
        sub.textContent = localDesc;
        left.appendChild(sub);

        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = item.installed && !item.updateAvailable ? "kp-btn sm" : "kp-btn sm secondary";
        btn.textContent = item.updateAvailable
          ? extensionText("bundledBtnUpdate")
          : item.installed
          ? extensionText("bundledBtnReinstall")
          : item.storageInfo && item.storageInfo.hasData
          ? extensionText("bundledBtnInstallKeep")
          : extensionText("bundledBtnInstall");
        btn.onclick = async () => {
          if (!_bridgeOnline) return;
          btn.disabled = true;
          try {
            const ir = await requireBridgeIpc("installPluginPackage").installPluginPackage("bundled", {
              pluginIds: [item.id],
              overwrite: true,
            });
            const idata = await ir.json();
            if (!ir.ok || !idata.ok) throw new Error(idata.error || `HTTP ${ir.status}`);
            unloadPlugin(item.id);
            showKpToast(extensionText("bundledInstallDone", { name: localName }), "ok");
            await refreshPluginsTab(false);
          } catch (err) {
            const rawErr = err instanceof Error ? err.message : String(err);
            const friendly = /failed to fetch/i.test(rawErr)
              ? extensionText("bundledOfflineInstall")
              : extensionText("bundledInstallFailed", { error: rawErr });
            showKpToast(friendly, "error");
          } finally {
            btn.disabled = !_bridgeOnline;
          }
        };

        row.append(left, btn);
        listEl.appendChild(row);
      }
    } catch {
      if (epoch !== bridgeEpoch) return;
      if (countEl) countEl.textContent = extensionText("offline");
      if (installAllBtn) installAllBtn.disabled = true;
      listEl.innerHTML = "";
      const off = document.createElement("div");
      off.className = "kp-setting-desc";
      off.style.marginTop = "4px";
      off.textContent = extensionText("bundledOfflineHint");
      listEl.appendChild(off);
    }
  }

  function renderOrphanedStoragePanel(orphanedItems) {
    const card = document.getElementById("kp-orphaned-storage-card");
    const listEl = document.getElementById("kp-orphaned-storage-list");
    if (!card || !listEl) return;
    const items = Array.isArray(orphanedItems) ? orphanedItems : [];
    card.style.display = items.length ? "flex" : "none";
    listEl.innerHTML = "";
    for (const item of items) {
      const row = document.createElement("div");
      row.style.cssText =
        "display:flex;justify-content:space-between;align-items:center;gap:10px;padding:8px 10px;border:1px solid var(--border,hsl(240 5.9% 90%));border-radius:8px;flex-wrap:wrap;";
      const info = document.createElement("div");
      info.style.cssText = "font-size:12.5px;";
      const title = document.createElement("strong");
      title.textContent = getLocalizedPluginName(item.id);
      const meta = document.createElement("span");
      meta.className = "kp-setting-desc";
      meta.style.marginLeft = "8px";
      meta.textContent = `${kpPluginT("plugin.orphanedCount", { count: item.keyCount })} (${formatStorageSize(item.sizeBytes)})` +
        (Array.isArray(item.keysPreview) && item.keysPreview.length ? ` — ${item.keysPreview.join(", ")}` : "");
      info.append(title, meta);

      const purgeBtn = document.createElement("button");
      purgeBtn.type = "button";
      purgeBtn.className = "kp-btn sm destructive-outline";
      purgeBtn.textContent = kpPluginT("plugin.orphanedPurgeBtn");
      purgeBtn.onclick = async () => {
        purgeBtn.disabled = true;
        try {
          const r = await requireBridgeIpc("purgePluginStorage").purgePluginStorage(item.id);
          const d = await r.json();
          if (!r.ok || !d.ok) throw new Error(d.error || `HTTP ${r.status}`);
          showKpToast(kpPluginT("plugin.orphanedPurgeDone", { id: getLocalizedPluginName(item.id) }), "ok");
          await refreshPluginsTab(false);
        } catch (err) {
          purgeBtn.disabled = false;
          showKpToast(kpPluginT("plugin.orphanedPurgeFailed", { error: err instanceof Error ? err.message : String(err) }), "error");
        }
      };

      row.append(info, purgeBtn);
      listEl.appendChild(row);
    }
  }

  function bindPluginInstall() {
    document.getElementById("kp-plugins-rescan")?.addEventListener("click", () => refreshPluginsTab(true));
    document.getElementById("kp-plugins-open-folder")?.addEventListener("click", async () => {
      try {
        const res = await requireBridgeIpc("openPluginsFolder").openPluginsFolder();
        const d = await res.json();
        if (!res.ok || !d.ok) throw new Error(d.error || `HTTP ${res.status}`);
      } catch (err) {
        showKpToast(kpPluginT("plugin.openFolderFailed", { error: err instanceof Error ? err.message : String(err) }), "error");
      }
    });
    const zipInput = document.getElementById("kp-plugins-zip-input");
    const folderInput = document.getElementById("kp-plugins-folder-input");
    document.getElementById("kp-plugins-install-zip")?.addEventListener("click", () => zipInput?.click());
    document.getElementById("kp-plugins-install-folder")?.addEventListener("click", () => folderInput?.click());
    const DEVELOPER_PLUGIN_GUIDE = [
      "# KonoAsset+Plus プラグイン開発者向けガイド（手書き開発 / AI生成 両対応）",
      "- 基本構成: manifest.json, renderer.js, style.css（通常 Sandbox は静的ファイルのみ・外部CDN禁止）",
      "- manifest.json 必須項目: id（^[a-z0-9][a-z0-9_-]{1,48}$）, name, version",
      "- 配布時の推奨項目: author（作者名）, homepage（GitHub または BOOTH の https:// リンク）",
      "  ※ author や GitHub/BOOTH リンクが無くても動作しますが、UI上で「信頼性低め」として注意表示されます",
      "- 許可拡張子 (Sandbox): .js, .css, .png, .jpg, .jpeg, .webp, .svg, .json",
      "- 公開API (renderer.js へ引数 api で注入): api.toast(msg, tone), api.i18n.getLang(), api.i18n.onLangChange(cb), api.storage.get/set, api.ui.registerSettingsPanel({id, title, render}), api.assets.list(), api.dispose(callback)",
      "- セキュリティ: DOM は textContent を使用し XSS を防ぐこと（innerHTML に未信頼データを入れない）",
      "- 補足（AIへ作成を依頼する場合）: 作りたい機能 → （ここに要望を記載）",
    ].join("\n");
    document.getElementById("kp-plugins-copy-ai-guide")?.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(DEVELOPER_PLUGIN_GUIDE);
        showKpToast(kpPluginT("plugin.copyAiGuideDone"), "ok");
      } catch {
        showKpToast(kpPluginT("plugin.copyAiGuideFailed"), "error");
      }
    });
    zipInput?.addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (!file) return;
      try {
        const zipBase64 = arrayBufferToBase64(await file.arrayBuffer());
        const send = (overwrite) =>
          requireBridgeIpc("installPluginPackage").installPluginPackage("zip", {
            zipBase64,
            fileName: file.name,
            overwrite,
          });
        let res = await send(false);
        let d = await res.json();
        if (res.status === 409 && d.conflict) {
          if (!confirm(kpPluginT("plugin.overwriteConfirm", { name: file.name }))) return;
          res = await send(true);
          d = await res.json();
        }
        if (!res.ok || !d.ok) throw new Error(d.error || `HTTP ${res.status}`);
        if (d.id) unloadPlugin(d.id);
        const isLowTrust = d.provenance?.level === "low_trust";
        showKpToast(
          kpPluginT(isLowTrust ? "plugin.installDoneLowTrust" : "plugin.installDone", { name: d.name || d.id }),
          isLowTrust ? "warn" : "ok"
        );
        await refreshPluginsTab(false);
      } catch (err) {
        showKpToast(kpPluginT("plugin.installFailed", { error: err instanceof Error ? err.message : String(err) }), "error");
      }
    });
    folderInput?.addEventListener("change", async (e) => {
      const rawFiles = Array.from(e.target.files || []);
      e.target.value = "";
      if (!rawFiles.length) return;
      try {
        const files = await Promise.all(
          rawFiles.map(async (f) => ({
            path: f.webkitRelativePath || f.name,
            contentBase64: arrayBufferToBase64(await f.arrayBuffer()),
          }))
        );
        const send = (overwrite) => requireBridgeIpc("installPluginPackage").installPluginPackage("files", { files, overwrite });
        let res = await send(false);
        let d = await res.json();
        if (res.status === 409 && d.conflict) {
          const rootName = (rawFiles[0].webkitRelativePath || rawFiles[0].name).split("/")[0];
          if (!confirm(kpPluginT("plugin.overwriteConfirm", { name: rootName }))) return;
          res = await send(true);
          d = await res.json();
        }
        if (!res.ok || !d.ok) throw new Error(d.error || `HTTP ${res.status}`);
        if (d.id) unloadPlugin(d.id);
        const isLowTrust = d.provenance?.level === "low_trust";
        showKpToast(
          kpPluginT(isLowTrust ? "plugin.installDoneLowTrust" : "plugin.installDone", { name: d.name || d.id }),
          isLowTrust ? "warn" : "ok"
        );
        await refreshPluginsTab(false);
      } catch (err) {
        showKpToast(kpPluginT("plugin.installFailed", { error: err instanceof Error ? err.message : String(err) }), "error");
      }
    });

    const btnBundledAll = document.getElementById("kp-bundled-install-all");
    if (btnBundledAll) {
      btnBundledAll.onclick = async () => {
        if (!_bridgeOnline) {
          showKpToast("ローカルブリッジ未接続のため導入できません。接続後に再試行してください。", "warn");
          return;
        }
        btnBundledAll.disabled = true;
        try {
          const r = await requireBridgeIpc("installPluginPackage").installPluginPackage("bundled", { overwrite: true });
          const d = await r.json();
          if (!r.ok || !d.ok) throw new Error(d.error || `HTTP ${r.status}`);
          for (const id of Array.from(frames.keys())) unloadPlugin(id);
          showKpToast(`公式プラグインまとめセットを導入/更新しました（${d.installedCount || 0} 件）`, "ok");
          await refreshPluginsTab(false);
        } catch (err) {
          const rawErr = err instanceof Error ? err.message : String(err);
          const friendly = /failed to fetch/i.test(rawErr)
            ? "ローカルブリッジ未接続のため導入できません。接続後に再試行してください。"
            : `まとめセット導入失敗: ${rawErr}`;
          showKpToast(friendly, "error");
        } finally {
          btnBundledAll.disabled = !_bridgeOnline;
        }
      };
    }
  }

  // plus/plugins/details.js
  function openPluginSettingsDialog(plugin) {
    if (pluginDetailModal) {
      openPluginDetailView(plugin.id);
      return;
    }
    _pluginSettingsPanels.get(plugin.id)?.[0]?.();
  }

  function getSafeHttpsUrl(raw) {
    const s = String(raw || "").trim();
    if (!s || !/^https:\/\//i.test(s)) return "";
    try {
      const u = new URL(s);
      if (u.protocol !== "https:" || !u.hostname || !u.hostname.includes(".")) return "";
      return u.href;
    } catch {
      return "";
    }
  }

  function classifySourceKind(urlStr) {
    if (!urlStr) return "";
    try {
      const host = new URL(urlStr).hostname.toLowerCase();
      if (host === "github.com" || host.endsWith(".github.io")) return "github";
      if (host === "booth.pm" || host.endsWith(".booth.pm")) return "booth";
      return "web";
    } catch {
      return "";
    }
  }

  function getPluginProvenanceInfo(p) {
    const safeHomepage = getSafeHttpsUrl(p?.homepage);
    const prov = p?.provenance && typeof p.provenance === "object" ? p.provenance : null;
    const official = Boolean(prov ? prov.official : false);
    const hasAuthor = Boolean(prov ? prov.hasAuthor : String(p?.author || "").trim());
    const sourceKind = String(prov?.sourceKind || p?.sourceKind || classifySourceKind(safeHomepage));
    const isPreferredSource = Boolean(
      prov ? prov.isPreferredSource : sourceKind === "github" || sourceKind === "booth"
    );
    let level = prov?.level;
    let missing = Array.isArray(prov?.missing) ? prov.missing.slice() : [];
    if (!level) {
      if (official) {
        level = "official";
        missing = [];
      } else {
        missing = [];
        if (!hasAuthor) missing.push("author");
        if (!safeHomepage) missing.push("homepage");
        else if (!isPreferredSource) missing.push("github_or_booth");
        level = hasAuthor && isPreferredSource ? "standard" : "low_trust";
      }
    }
    const reasonLabels = missing.map((code) => {
      if (code === "author") return kpPluginT("plugin.provenanceMissingAuthor");
      if (code === "homepage") return kpPluginT("plugin.provenanceMissingHomepage");
      if (code === "github_or_booth") return kpPluginT("plugin.provenanceNonStandardSource");
      return code;
    });
    const sourceLabel =
      sourceKind === "github"
        ? kpPluginT("plugin.sourceLinkGithub")
        : sourceKind === "booth"
        ? kpPluginT("plugin.sourceLinkBooth")
        : kpPluginT("plugin.sourceLinkWeb");
    return {
      level,
      official,
      hasAuthor,
      safeHomepage,
      sourceKind,
      sourceLabel,
      missing,
      reasonText: reasonLabels.join(" / "),
    };
  }

  function createSourceLinkEl(safeHomepage, sourceLabel) {
    const a = document.createElement("a");
    a.href = safeHomepage;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.textContent = sourceLabel;
    a.title = safeHomepage;
    a.style.cssText =
      "color:var(--primary,hsl(200 85% 45%));text-decoration:underline;text-underline-offset:2px;font-weight:500;";
    return a;
  }

  function renderPluginDetailContent(pluginId) {
    const p = _latestPlugins.find((x) => x.id === pluginId);
    const titleEl = document.getElementById("kp-plugin-detail-title");
    const verEl = document.getElementById("kp-plugin-detail-version");
    const metaEl = document.getElementById("kp-plugin-detail-meta");
    const actionsEl = document.getElementById("kp-plugin-detail-actions");
    const permsEl = document.getElementById("kp-plugin-detail-perms");
    const errorEl = document.getElementById("kp-plugin-detail-error");
    const emptyEl = document.getElementById("kp-plugin-detail-empty");
    const backBtn = document.getElementById("kp-plugin-detail-back");
    if (backBtn) backBtn.textContent = `← ${kpPluginT("plugin.backToList")}`;
    if (!titleEl || !metaEl || !actionsEl || !permsEl || !errorEl || !emptyEl) return;

    hideAllPluginFrames();
    if (!p) {
      openPluginsView();
      return;
    }

    const runtimeErr = _pluginRuntimeErrors.get(p.id) || "";
    const errMsg = p.error || runtimeErr;
    titleEl.textContent = getLocalizedPluginName(p);
    if (verEl) {
      verEl.textContent = p.version ? `v${p.version}` : "";
      verEl.style.display = p.version ? "inline-block" : "none";
    }

    const prov = getPluginProvenanceInfo(p);
    metaEl.innerHTML = "";
    const authorText = p.author
      ? `${kpPluginT("plugin.authorPrefix")} ${p.author}`
      : `${kpPluginT("plugin.authorPrefix")} ${kpPluginT("plugin.authorUnknown")}`;
    const authorSpan = document.createElement("span");
    authorSpan.textContent = authorText;
    metaEl.appendChild(authorSpan);
    if (prov.safeHomepage) {
      metaEl.appendChild(document.createTextNode(" · "));
      metaEl.appendChild(createSourceLinkEl(prov.safeHomepage, prov.sourceLabel));
    }
    if (prov.level === "low_trust" && prov.reasonText) {
      metaEl.appendChild(document.createTextNode(" · "));
      const warnSpan = document.createElement("span");
      warnSpan.className = "kp-badge outline medium-risk";
      warnSpan.textContent = `${kpPluginT("plugin.provenanceLowTrust")} (${prov.reasonText})`;
      metaEl.appendChild(warnSpan);
    }
    const localDetailSummary = getLocalizedPluginSummary(p);
    if (localDetailSummary) {
      const summaryDiv = document.createElement("div");
      summaryDiv.style.cssText = "margin-top:5px;font-size:13px;font-weight:600;color:var(--foreground,inherit);line-height:1.45;";
      summaryDiv.textContent = localDetailSummary;
      metaEl.appendChild(summaryDiv);
    }
    const localDetailDesc = getLocalizedPluginDesc(p);
    if (localDetailDesc) {
      const descDiv = document.createElement("div");
      descDiv.style.marginTop = "4px";
      descDiv.textContent = localDetailDesc;
      metaEl.appendChild(descDiv);
    }

    actionsEl.innerHTML = "";
    if (!p.error) {
      const openOneBtn = document.createElement("button");
      openOneBtn.type = "button";
      openOneBtn.className = "kp-btn sm";
      openOneBtn.textContent = kpPluginT("plugin.openPluginFolder");
      openOneBtn.onclick = async () => {
        try {
          const r = await requireBridgeIpc("openPluginFolder").openPluginFolder(p.id);
          const d = await r.json();
          if (!r.ok || !d.ok) throw new Error(d.error || `HTTP ${r.status}`);
        } catch (err) {
          showKpToast(kpPluginT("plugin.openFolderFailed", { error: err instanceof Error ? err.message : String(err) }), "error");
        }
      };
      actionsEl.appendChild(openOneBtn);

      const rmBtn = document.createElement("button");
      rmBtn.type = "button";
      rmBtn.className = "kp-btn sm destructive-outline";
      rmBtn.textContent = kpPluginT("plugin.uninstall");
      rmBtn.onclick = () => {
        openPluginUninstallModal(p, async () => {
          await refreshPluginsTab(false);
          openPluginsView();
        });
      };
      actionsEl.appendChild(rmBtn);
    }

    const sw = document.createElement("label");
    sw.className = "kp-switch";
    const chk = document.createElement("input");
    chk.type = "checkbox";
    chk.checked = Boolean(p.enabled);
    chk.disabled = Boolean(p.error);
    chk.addEventListener("change", async (e) => {
      const next = e.target.checked;
      if (next && p.runtime === "native") {
        if (!window.__kapAllowNativePlugins) {
          chk.checked = false;
          showKpToast(kpPluginT("plugin.nativeDisabledToast"), "warn");
          return;
        }
        if (p.trustStatus !== "approved") {
          chk.checked = false;
          openNativeApprovalModal(p, async () => {
            await refreshPluginsTab(false);
            renderPluginDetailContent(p.id);
          });
          return;
        }
      }
      try {
        const tr = await requireBridgeIpc("togglePlugin").togglePlugin(p.id, next);
        if (!tr.ok) {
          const errData = await tr.json().catch(() => ({}));
          throw new Error(errData.error || `HTTP ${tr.status}`);
        }
        if (next) {
          await mountSinglePlugin(p);
          showKpToast(kpPluginT("plugin.enabledToast", { name: p.name || p.id }), "ok");
        } else {
          unloadPlugin(p.id);
          showKpToast(kpPluginT("plugin.disabledToast", { name: p.name || p.id }), "info");
        }
        await refreshPluginsTab(false);
        if (next) renderPluginDetailContent(p.id);
        else openPluginsView();
      } catch (err) {
        chk.checked = !next;
        showKpToast(kpPluginT("plugin.loadFailed", { error: err instanceof Error ? err.message : String(err) }), "error");
      }
    });
    const slider = document.createElement("span");
    slider.className = "kp-slider";
    sw.appendChild(chk);
    sw.appendChild(slider);
    actionsEl.appendChild(sw);

    permsEl.innerHTML = "";
    if (Array.isArray(p.permissions) && p.permissions.length) {
      const detailMap = new Map(
        (Array.isArray(p.permissionDetails) ? p.permissionDetails : []).map((d) => [d.id, d])
      );
      for (const perm of p.permissions) {
        permsEl.appendChild(createPermBadgeEl(perm, detailMap));
      }
    }

    if (errMsg) {
      errorEl.style.display = "block";
      errorEl.textContent = `${kpPluginT("plugin.errorDetails")}: ${errMsg}`;
    } else {
      errorEl.style.display = "none";
      errorEl.textContent = "";
    }

    const frameEntry = frames.get(p.id);
    const hasEmbeddedPanel = Boolean(p.enabled && !errMsg && frameEntry?.hasPanel?.());
    if (hasEmbeddedPanel) {
      emptyEl.style.display = "none";
      if (pluginFramesLayer) pluginFramesLayer.style.display = "flex";
      frameEntry.show();
    } else {
      if (pluginFramesLayer) pluginFramesLayer.style.display = "none";
      emptyEl.style.display = "block";
      emptyEl.textContent = kpPluginT("plugin.noPanelHint");
    }
  }

  function openPluginDetailView(pluginId) {
    if (!pluginDetailModal) return;
    syncEmbeddedLayout();
    modalEl?.classList.remove("open");
    pluginsModal?.classList.remove("open");
    pluginDetailModal.classList.add("open");
    _activePlusView = { type: "plugin", pluginId };
    updateNavActiveStyles();
    renderPluginDetailContent(pluginId);
  }

  function openPluginsView() {
    if (!pluginsModal) return;
    _recordingShortcutAction = null;
    syncEmbeddedLayout();
    modalEl?.classList.remove("open");
    pluginDetailModal?.classList.remove("open");
    hideAllPluginFrames();
    pluginsModal.classList.add("open");
    _activePlusView = { type: "plugins" };
    updateNavActiveStyles();
    refreshPluginsTab(false);
  }

  // plus/plugins/list.js
  function renderSidebarPluginItems() {
    const section = document.getElementById("kp-sidebar-plugins-section");
    const listEl = document.getElementById("kp-sidebar-plugins-list");
    const headingEl = document.getElementById("kp-sidebar-plugins-heading");
    if (!section || !listEl) return;
    if (headingEl) headingEl.textContent = kpPluginT("plugin.sidebarHeading");

    const activePlugins = sortPluginsByOrder(
      _latestPlugins.filter((p) => p.enabled && !p.error)
    );
    listEl.innerHTML = "";
    if (!activePlugins.length) {
      section.style.display = "none";
      return;
    }
    section.style.display = "flex";

    let draggingId = null;
    activePlugins.forEach((p, idx) => {
      const item = document.createElement("div");
      item.className = "kp-sidebar-plugin-item";
      item.dataset.pluginId = p.id;
      item.draggable = true;
      const sidebarPluginName = getLocalizedPluginName(p);
      item.title = `${sidebarPluginName} (${kpPluginT("plugin.dragToReorder")})`;
      if (_activePlusView?.type === "plugin" && _activePlusView.pluginId === p.id) {
        item.classList.add("kp-nav-active");
      }

      const mainBtn = document.createElement("button");
      mainBtn.type = "button";
      mainBtn.className = "kp-sidebar-plugin-btn";

      if (p.icon) {
        const img = document.createElement("img");
        img.alt = "";
        img.className = "kp-sidebar-plugin-icon";
        const encodedIcon = String(p.icon).split("/").map((seg) => encodeURIComponent(seg)).join("/");
        _bridgeFetch(`${BRIDGE_URL}/api/plugins/${encodeURIComponent(p.id)}/files/${encodedIcon}`)
          .then((r) => (r.ok ? r.blob() : Promise.reject()))
          .then((blob) => {
            const reader = new FileReader();
            reader.onload = () => { img.src = reader.result; };
            reader.readAsDataURL(blob);
          })
          .catch(() => img.remove());
        mainBtn.appendChild(img);
      } else {
        const iconSpan = document.createElement("span");
        iconSpan.className = "kp-sidebar-plugin-svg";
        iconSpan.setAttribute("aria-hidden", "true");
        iconSpan.innerHTML = PUZZLE_ICON_SVG;
        mainBtn.appendChild(iconSpan);
      }

      const label = document.createElement("span");
      label.className = "kp-sidebar-plugin-label";
      label.textContent = sidebarPluginName;
      mainBtn.appendChild(label);

      mainBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        openPluginDetailView(p.id);
      });
      item.appendChild(mainBtn);

      const moveBox = document.createElement("div");
      moveBox.className = "kp-sidebar-plugin-moves";

      const upBtn = document.createElement("button");
      upBtn.type = "button";
      upBtn.className = "kp-move-btn";
      upBtn.title = kpPluginT("plugin.moveUp");
      upBtn.setAttribute("aria-label", kpPluginT("plugin.moveUp"));
      upBtn.textContent = "↑";
      upBtn.disabled = idx === 0;
      upBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        moveEnabledPluginByDelta(p.id, -1);
      });

      const downBtn = document.createElement("button");
      downBtn.type = "button";
      downBtn.className = "kp-move-btn";
      downBtn.title = kpPluginT("plugin.moveDown");
      downBtn.setAttribute("aria-label", kpPluginT("plugin.moveDown"));
      downBtn.textContent = "↓";
      downBtn.disabled = idx === activePlugins.length - 1;
      downBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        moveEnabledPluginByDelta(p.id, 1);
      });

      moveBox.appendChild(upBtn);
      moveBox.appendChild(downBtn);
      item.appendChild(moveBox);

      item.addEventListener("dragstart", (e) => {
        draggingId = p.id;
        item.classList.add("kp-dragging");
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", p.id);
        }
      });
      item.addEventListener("dragover", (e) => {
        e.preventDefault();
        if (!draggingId || draggingId === p.id) return;
        const rect = item.getBoundingClientRect();
        const after = e.clientY > rect.top + rect.height / 2;
        item.classList.toggle("kp-drop-before", !after);
        item.classList.toggle("kp-drop-after", after);
      });
      item.addEventListener("dragleave", () => {
        item.classList.remove("kp-drop-before", "kp-drop-after");
      });
      item.addEventListener("drop", (e) => {
        e.preventDefault();
        const sourceId = draggingId || e.dataTransfer?.getData("text/plain");
        const rect = item.getBoundingClientRect();
        const after = e.clientY > rect.top + rect.height / 2;
        item.classList.remove("kp-drop-before", "kp-drop-after");
        if (sourceId && sourceId !== p.id) {
          reorderEnabledPlugin(sourceId, p.id, after ? "after" : "before");
        }
      });
      item.addEventListener("dragend", () => {
        draggingId = null;
        item.classList.remove("kp-dragging");
        listEl.querySelectorAll(".kp-drop-before,.kp-drop-after").forEach((el) => {
          el.classList.remove("kp-drop-before", "kp-drop-after");
        });
      });

      listEl.appendChild(item);
    });
  }

  async function refreshPluginsTab(doRescan = false) {
    const epoch = bridgeEpoch;
    const listEl = document.getElementById("kp-plugins-list");
    const countEl = document.getElementById("kp-plugins-count");
    const dirEl = document.getElementById("kp-plugins-dir");
    const btnRescan = document.getElementById("kp-plugins-rescan");
    const btnOpen = document.getElementById("kp-plugins-open-folder");
    const hintEl = document.getElementById("kp-plugins-reload-hint");
    if (!listEl) return;

    if (btnRescan) btnRescan.textContent = kpPluginT("plugin.rescan");
    if (btnOpen) btnOpen.textContent = kpPluginT("plugin.openFolder");
    if (hintEl) hintEl.textContent = kpPluginT("plugin.reloadHint");
    const btnZip = document.getElementById("kp-plugins-install-zip");
    const btnDir = document.getElementById("kp-plugins-install-folder");
    if (btnZip) btnZip.textContent = kpPluginT("plugin.installZip");
    if (btnDir) btnDir.textContent = kpPluginT("plugin.installFolder");
    const btnAiGuide = document.getElementById("kp-plugins-copy-ai-guide");
    if (btnAiGuide) btnAiGuide.textContent = kpPluginT("plugin.copyAiGuide");

    try {
      const res = doRescan
        ? await _bridgeFetch(`${BRIDGE_URL}/api/plugins/rescan`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })
        : await _bridgeFetch(`${BRIDGE_URL}/api/plugins`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (epoch !== bridgeEpoch || !_bridgeOnline) return;
      const plugins = Array.isArray(data.plugins) ? data.plugins : [];
      _latestPlugins = plugins;
      window.__kapAllowNativePlugins = Boolean(data.allowNativePlugins);
      for (const id of frames.keys()) {
        if (doRescan || !plugins.some(p => p.id === id && p.enabled && !p.error)) unloadPlugin(id);
      }
      for (const p of plugins) {
        if (p.enabled && !p.error && !frames.has(p.id)) await mountSinglePlugin(p);
      }
      renderSidebarPluginItems();
      if (dirEl) dirEl.textContent = `${kpPluginT("plugin.folderLabel")} ${data.pluginsDir || "-"}`;
      if (countEl) countEl.textContent = kpPluginT("plugin.enabledCount", { count: data.enabledCount || 0 });
      refreshMcpAndPolicyPanel();
      refreshBundledPackPanel();
      renderOrphanedStoragePanel(data.orphanedStorage || []);

      if (doRescan) {
        showKpToast(kpPluginT("plugin.rescanDone", { total: plugins.length, enabled: data.enabledCount || 0 }), "ok");
      }

      listEl.innerHTML = "";
      if (!plugins.length) {
        const empty = document.createElement("div");
        empty.className = "kp-setting-desc";
        empty.style.padding = "18px 0";
        empty.textContent = kpPluginT("plugin.empty");
        listEl.appendChild(empty);
        return;
      }

      for (const p of plugins) {
        const runtimeErr = _pluginRuntimeErrors.get(p.id) || "";
        const errMsg = p.error || runtimeErr;
        const card = document.createElement("div");
        card.className = "kp-card";

        const top = document.createElement("div");
        top.className = "kp-card-top";

        const left = document.createElement("div");
        left.style.cssText = "display:flex;gap:12px;align-items:flex-start;min-width:0;";

        if (p.icon) {
          const img = document.createElement("img");
          const encodedIcon = String(p.icon).split("/").map((seg) => encodeURIComponent(seg)).join("/");
          _bridgeFetch(`${BRIDGE_URL}/api/plugins/${encodeURIComponent(p.id)}/files/${encodedIcon}`)
            .then(r => r.ok ? r.blob() : Promise.reject()).then(blob => {
              const reader = new FileReader();
              reader.onload = () => { img.src = reader.result; };
              reader.readAsDataURL(blob);
            }).catch(() => img.remove());
          img.alt = getLocalizedPluginName(p);
          img.style.cssText = "width:36px;height:36px;border-radius:8px;object-fit:cover;flex-shrink:0;";
          left.appendChild(img);
        } else {
          const iconFallback = document.createElement("div");
          iconFallback.className = "kp-plugin-icon-fallback";
          iconFallback.innerHTML = PUZZLE_ICON_SVG;
          left.appendChild(iconFallback);
        }

        const meta = document.createElement("div");
        meta.style.minWidth = "0";
        const titleRow = document.createElement("div");
        titleRow.style.cssText = "display:flex;align-items:center;gap:8px;flex-wrap:wrap;";
        const nameEl = document.createElement("span");
        nameEl.className = "kp-card-title";
        nameEl.textContent = getLocalizedPluginName(p);
        titleRow.appendChild(nameEl);
        if (p.version) {
          const verEl = document.createElement("span");
          verEl.className = "kp-badge secondary";
          verEl.textContent = `v${p.version}`;
          titleRow.appendChild(verEl);
        }
        const trustBadge = document.createElement("span");
        if (p.runtime === "native") {
          const procRunning = Boolean(p.process && p.process.running);
          if (p.trustStatus === "tampered") {
            trustBadge.className = "kp-badge destructive";
            trustBadge.textContent = kpPluginT("plugin.trustNativeTampered");
          } else if (procRunning) {
            trustBadge.className = "kp-pill ok";
            trustBadge.textContent = `${kpPluginT("plugin.trustNativeRunning")} (PID ${p.process.pid})`;
          } else if (p.trustStatus === "native_disabled") {
            trustBadge.className = "kp-badge secondary";
            trustBadge.textContent = kpPluginT("plugin.trustNativeDisabled");
          } else if (p.trustStatus === "approved") {
            trustBadge.className = "kp-badge outline medium-risk";
            trustBadge.textContent = kpPluginT("plugin.trustNativeApproved");
          } else {
            trustBadge.className = "kp-badge outline medium-risk";
            trustBadge.textContent = kpPluginT("plugin.trustNativeUnapproved");
          }
        } else {
          trustBadge.className = "kp-badge secondary";
          trustBadge.textContent = kpPluginT("plugin.trustSandbox");
        }
        titleRow.appendChild(trustBadge);
        const prov = getPluginProvenanceInfo(p);
        if (!errMsg) {
          if (prov.level === "official") {
            const offBadge = document.createElement("span");
            offBadge.className = "kp-badge secondary";
            offBadge.textContent = kpPluginT("plugin.provenanceOfficial");
            titleRow.appendChild(offBadge);
          } else if (prov.level === "low_trust") {
            const lowBadge = document.createElement("span");
            lowBadge.className = "kp-badge outline medium-risk";
            lowBadge.textContent = `注意: ${kpPluginT("plugin.provenanceLowTrust")}`;
            if (prov.reasonText) {
              lowBadge.title = kpPluginT("plugin.provenanceLowTrustHint", { reasons: prov.reasonText });
            }
            titleRow.appendChild(lowBadge);
          }
        }
        if (errMsg) {
          const errBadge = document.createElement("span");
          errBadge.className = "kp-badge destructive";
          errBadge.textContent = kpPluginT("plugin.errorBadge");
          titleRow.appendChild(errBadge);
        }
        meta.appendChild(titleRow);

        const authorRow = document.createElement("div");
        authorRow.className = "kp-setting-desc";
        authorRow.style.cssText = "margin-top:2px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;";
        const authorSpan = document.createElement("span");
        authorSpan.textContent = p.author
          ? `${kpPluginT("plugin.authorPrefix")} ${p.author}`
          : `${kpPluginT("plugin.authorPrefix")} ${kpPluginT("plugin.authorUnknown")}`;
        authorRow.appendChild(authorSpan);
        if (prov.safeHomepage) {
          authorRow.appendChild(createSourceLinkEl(prov.safeHomepage, prov.sourceLabel));
        }
        meta.appendChild(authorRow);

        if (!errMsg && prov.level === "low_trust" && prov.reasonText) {
          const lowHint = document.createElement("div");
          lowHint.className = "kp-setting-desc kp-provenance-warn";
          lowHint.style.marginTop = "2px";
          lowHint.textContent = `注意: ${kpPluginT("plugin.provenanceLowTrustHint", { reasons: prov.reasonText })}`;
          meta.appendChild(lowHint);
        }
        const localCardSummary = getLocalizedPluginSummary(p);
        if (localCardSummary) {
          const summaryEl = document.createElement("div");
          summaryEl.style.cssText = "margin-top:3px;font-size:12.5px;font-weight:600;color:var(--foreground,inherit);line-height:1.45;";
          summaryEl.textContent = localCardSummary;
          meta.appendChild(summaryEl);
        }
        const localCardDesc = getLocalizedPluginDesc(p);
        if (localCardDesc) {
          const descEl = document.createElement("div");
          descEl.className = "kp-setting-desc";
          descEl.style.marginTop = "2px";
          descEl.textContent = localCardDesc;
          meta.appendChild(descEl);
        }
        left.appendChild(meta);
        top.appendChild(left);

        const right = document.createElement("div");
        right.style.cssText = "display:flex;align-items:center;gap:8px;flex-shrink:0;";
        const panels = _pluginSettingsPanels.get(p.id) || [];
        if (p.enabled && !errMsg) {
          const setBtn = document.createElement("button");
          setBtn.type = "button";
          setBtn.className = "kp-btn sm secondary";
          setBtn.textContent = panels.length ? kpPluginT("plugin.openSettings") : kpPluginT("plugin.openItem");
          setBtn.onclick = () => openPluginSettingsDialog(p);
          right.appendChild(setBtn);
        }

        const sw = document.createElement("label");
        sw.className = "kp-switch";
        const chk = document.createElement("input");
        chk.type = "checkbox";
        chk.checked = Boolean(p.enabled);
        chk.disabled = Boolean(p.error);
        chk.addEventListener("change", async (e) => {
          const next = e.target.checked;
          if (next && p.runtime === "native") {
            if (!data.allowNativePlugins) {
              chk.checked = false;
              showKpToast(kpPluginT("plugin.nativeDisabledToast"), "warn");
              return;
            }
            if (p.trustStatus !== "approved") {
              chk.checked = false;
              openNativeApprovalModal(p, () => refreshPluginsTab(false));
              return;
            }
          }
          try {
            const tr = await requireBridgeIpc("togglePlugin").togglePlugin(p.id, next);
            if (!tr.ok) {
              const errData = await tr.json().catch(() => ({}));
              throw new Error(errData.error || `HTTP ${tr.status}`);
            }
            if (next) {
              await mountSinglePlugin(p);
              showKpToast(kpPluginT("plugin.enabledToast", { name: getLocalizedPluginName(p) }), "ok");
            } else {
              unloadPlugin(p.id);
              showKpToast(kpPluginT("plugin.disabledToast", { name: getLocalizedPluginName(p) }), "info");
            }
            await refreshPluginsTab(false);
          } catch (err) {
            chk.checked = !next;
            showKpToast(kpPluginT("plugin.loadFailed", { error: err instanceof Error ? err.message : String(err) }), "error");
          }
        });
        const slider = document.createElement("span");
        slider.className = "kp-slider";
        if (!p.error && p.runtime === "native") {
          const logsBtn = document.createElement("button");
          logsBtn.type = "button";
          logsBtn.className = "kp-btn sm";
          logsBtn.textContent = kpPluginT("plugin.viewLogs");
          logsBtn.onclick = () => openPluginLogsModal(p);
          right.appendChild(logsBtn);
          if (p.process && p.process.running) {
            const killBtn = document.createElement("button");
            killBtn.type = "button";
            killBtn.className = "kp-btn sm destructive-outline";
            killBtn.textContent = kpPluginT("plugin.stopProcess");
            killBtn.onclick = async () => {
              try {
                const r = await _bridgeFetch(`${BRIDGE_URL}/api/plugins/${encodeURIComponent(p.id)}/stop`, {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: "{}",
                });
                if (!r.ok) throw new Error(`HTTP ${r.status}`);
                showKpToast(kpPluginT("plugin.stoppedToast", { name: p.name || p.id }), "info");
                await refreshPluginsTab(false);
              } catch (err) {
                showKpToast(kpPluginT("plugin.loadFailed", { error: err instanceof Error ? err.message : String(err) }), "error");
              }
            };
            right.appendChild(killBtn);
          }
        }
        if (!p.error) {
          const openOneBtn = document.createElement("button");
          openOneBtn.type = "button";
          openOneBtn.className = "kp-btn sm";
          openOneBtn.textContent = kpPluginT("plugin.openPluginFolder");
          openOneBtn.onclick = async () => {
            try {
              const r = await requireBridgeIpc("openPluginFolder").openPluginFolder(p.id);
              const d = await r.json();
              if (!r.ok || !d.ok) throw new Error(d.error || `HTTP ${r.status}`);
            } catch (err) {
              showKpToast(kpPluginT("plugin.openFolderFailed", { error: err instanceof Error ? err.message : String(err) }), "error");
            }
          };
          right.appendChild(openOneBtn);

          const rmBtn = document.createElement("button");
          rmBtn.type = "button";
          rmBtn.className = "kp-btn sm destructive-outline";
          rmBtn.textContent = kpPluginT("plugin.uninstall");
          rmBtn.onclick = () => {
            openPluginUninstallModal(p, async () => {
              await refreshPluginsTab(false);
            });
          };
          right.appendChild(rmBtn);
        }

        sw.appendChild(chk);
        sw.appendChild(slider);
        right.appendChild(sw);
        top.appendChild(right);
        card.appendChild(top);

        if (Array.isArray(p.permissions) && p.permissions.length) {
          const detailMap = new Map(
            (Array.isArray(p.permissionDetails) ? p.permissionDetails : []).map((d) => [d.id, d])
          );
          const permRow = document.createElement("div");
          permRow.style.cssText = "display:flex;gap:6px;flex-wrap:wrap;";
          for (const perm of p.permissions) {
            permRow.appendChild(createPermBadgeEl(perm, detailMap));
          }
          card.appendChild(permRow);
        }

        if (errMsg) {
          const det = document.createElement("details");
          const sum = document.createElement("summary");
          sum.style.cssText = "font-size:11px;cursor:pointer;color:#e11d48;";
          sum.textContent = kpPluginT("plugin.errorDetails");
          const pre = document.createElement("pre");
          pre.style.cssText = "font-size:11px;white-space:pre-wrap;margin:6px 0 0;padding:8px;border-radius:6px;background:rgba(225,29,72,0.08);";
          pre.textContent = errMsg;
          det.appendChild(sum);
          det.appendChild(pre);
          card.appendChild(det);
        }

        listEl.appendChild(card);
      }
    } catch {
      if (epoch !== bridgeEpoch) return;
      refreshBundledPackPanel();
      refreshMcpAndPolicyPanel();
      if (countEl) countEl.textContent = kpPluginT("plugin.enabledCount", { count: 0 });
      if (dirEl) dirEl.textContent = "";
      listEl.innerHTML = "";
      const off = document.createElement("div");
      off.className = "kp-setting-desc";
      off.style.padding = "14px 0";
      off.textContent = kpPluginT("plugin.bridgeOffline", { port: getBridgePort() });
      listEl.appendChild(off);
    }
  }

  // plus/mcp/status.js
  let _latestMcpStatus = null;

  function renderMcpAuditLogs(logs, stats) {
    const listEl = document.getElementById("kp-mcp-audit-list");
    const sumEl = document.getElementById("kp-mcp-audit-summary");
    const items = Array.isArray(logs) ? logs : [];
    const r18Blocked = stats?.r18BlockedRecent ?? items.filter((x) => x.r18Blocked).length;
    if (sumEl) {
      sumEl.textContent = kpPluginT("mcp.auditSummary", { count: items.length, blocked: r18Blocked });
    }
    if (!listEl) return;
    listEl.innerHTML = "";
    if (!items.length) {
      const empty = document.createElement("div");
      empty.className = "kp-setting-desc";
      empty.style.margin = "0";
      empty.textContent = kpPluginT("mcp.auditEmpty");
      listEl.appendChild(empty);
      return;
    }
    for (const row of items.slice(0, 30)) {
      const line = document.createElement("div");
      line.style.cssText =
        "display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:11.5px;padding:4px 8px;border-radius:6px;background:var(--background,#fff);border:1px solid var(--border,rgba(0,0,0,0.08));";
      const t = String(row.at || "").slice(11, 19) || "-";
      const okStatus = Number(row.status) >= 200 && Number(row.status) < 300;
      const chBadge = document.createElement("span");
      chBadge.className = "kp-badge outline";
      chBadge.textContent = String(row.channel || "rest").toUpperCase();
      const stBadge = document.createElement("span");
      stBadge.className = okStatus ? "kp-pill ok" : "kp-pill warn";
      stBadge.textContent = String(row.status || "-");
      const actSpan = document.createElement("code");
      actSpan.textContent = String(row.action || "-");
      const scopeSpan = document.createElement("span");
      scopeSpan.className = "kp-setting-desc";
      scopeSpan.style.margin = "0";
      scopeSpan.textContent = `${t} · ${row.tokenScope || "none"}${row.detail ? " · " + row.detail : ""}`;
      const r18Tag = document.createElement("span");
      r18Tag.className = row.r18Blocked ? "kp-pill ok" : "kp-pill warn";
      r18Tag.style.marginLeft = "auto";
      r18Tag.textContent = row.r18Blocked ? kpPluginT("mcp.auditR18Blocked") : kpPluginT("mcp.auditR18Allowed");
      line.append(chBadge, stBadge, actSpan, scopeSpan, r18Tag);
      listEl.appendChild(line);
    }
  }

  function applyMcpStatusToDom(st) {
    const mcpToggle = document.getElementById("kp-mcp-enabled");
    const restToggle = document.getElementById("kp-rest-api-enabled");
    const mcpStatusBadge = document.getElementById("kp-mcp-status-badge");
    const restStatusBadge = document.getElementById("kp-rest-status-badge");
    const mcpSummaryBadge = document.getElementById("kp-mcp-summary-badge");
    const restSummaryBadge = document.getElementById("kp-rest-summary-badge");
    const mcpDetailsBox = document.getElementById("kp-mcp-details");
    const mcpEndpointEl = document.getElementById("kp-mcp-endpoint");
    const mcpTokenEl = document.getElementById("kp-mcp-token");
    const mcpToolsList = document.getElementById("kp-mcp-tools-list");
    const restEndpointsList = document.getElementById("kp-mcp-rest-endpoints");
    const nativeToggle = document.getElementById("kp-native-policy-toggle");
    const nativeBadge = document.getElementById("kp-native-policy-badge");
    const nativeSummaryBadge = document.getElementById("kp-native-summary-badge");
    if (!mcpToggle || !nativeToggle || !st) return;

    const anyExternalOn = Boolean(st.enabled) || Boolean(st.restApiEnabled);
    mcpToggle.disabled = false;
    mcpToggle.checked = Boolean(st.enabled);
    if (restToggle) {
      restToggle.disabled = false;
      restToggle.checked = Boolean(st.restApiEnabled);
    }
    if (mcpStatusBadge) {
      mcpStatusBadge.textContent = st.enabled ? `ON · ${st.endpoint}` : "OFF";
      mcpStatusBadge.className = st.enabled ? "kp-pill ok" : "kp-pill muted";
    }
    if (restStatusBadge) {
      restStatusBadge.textContent = st.restApiEnabled ? `ON · ${st.restApiBase}` : "OFF";
      restStatusBadge.className = st.restApiEnabled ? "kp-pill ok" : "kp-pill muted";
    }
    if (mcpSummaryBadge) {
      mcpSummaryBadge.textContent = kpPluginT("mcp.summaryMcp", { state: st.enabled ? "ON" : "OFF" });
      mcpSummaryBadge.className = st.enabled ? "kp-pill ok" : "kp-pill muted";
    }
    if (restSummaryBadge) {
      restSummaryBadge.textContent = kpPluginT("mcp.summaryApi", { state: st.restApiEnabled ? "ON" : "OFF" });
      restSummaryBadge.className = st.restApiEnabled ? "kp-pill ok" : "kp-pill muted";
    }
    if (mcpDetailsBox) mcpDetailsBox.style.display = anyExternalOn ? "flex" : "none";
    if (mcpEndpointEl) mcpEndpointEl.textContent = st.endpoint || `${BRIDGE_URL}/mcp`;
    const restBaseEl = document.getElementById("kp-mcp-rest-base");
    if (restBaseEl) restBaseEl.textContent = st.restApiBase || `${BRIDGE_URL}/api/v1`;
    if (mcpTokenEl) {
      const preview = String(st.tokenPreview || "");
      const tok = String(st.token || "");
      const configured = Boolean(st.tokenConfigured || preview || tok);
      mcpTokenEl.textContent = preview || (tok ? `${tok.slice(0, 6)}••••••••${tok.slice(-4)}` : "-");
      mcpTokenEl.title = configured ? "Token configured" : "";
    }
    const r18ImportToggle = document.getElementById("kp-mcp-r18-import-toggle");
    if (r18ImportToggle) {
      r18ImportToggle.disabled = false;
      r18ImportToggle.checked = Boolean(st.r18ImportEnabled !== false);
    }
    const writeToggle = document.getElementById("kp-mcp-allow-write");
    if (writeToggle) {
      writeToggle.disabled = false;
      writeToggle.checked = Boolean(st.allowWrite);
    }
    const r18Badge = document.getElementById("kp-mcp-r18-badge");
    const r18Hint = document.getElementById("kp-mcp-r18-hint");
    if (r18Badge) {
      r18Badge.textContent = kpPluginT("mcp.r18BadgeSafe");
      r18Badge.className = "kp-pill ok";
    }
    if (r18Hint) r18Hint.textContent = kpPluginT("mcp.r18LockedSafeMode");
    const localTokToggle = document.getElementById("kp-mcp-local-token-toggle");
    const localTokBox = document.getElementById("kp-mcp-local-token-box");
    const localTokVal = document.getElementById("kp-mcp-local-token-val");
    if (localTokToggle) {
      localTokToggle.disabled = false;
      localTokToggle.checked = Boolean(st.localFullTokenEnabled);
    }
    if (localTokBox) {
      localTokBox.style.display = st.localFullTokenEnabled ? "flex" : "none";
    }
    if (localTokVal) {
      const preview = String(st.localFullTokenPreview || "");
      const lt = String(st.localFullToken || "");
      localTokVal.textContent = preview || (lt ? `${lt.slice(0, 10)}••••••••${lt.slice(-4)}` : "-");
    }
    const originsInput = document.getElementById("kp-mcp-origins-input");
    if (originsInput && document.activeElement !== originsInput) {
      originsInput.value = Array.isArray(st.allowedOrigins) ? st.allowedOrigins.join("\n") : "";
    }
    const kwsInput = document.getElementById("kp-mcp-keywords-input");
    if (kwsInput && document.activeElement !== kwsInput) {
      kwsInput.value = Array.isArray(st.sensitiveKeywords) ? st.sensitiveKeywords.join(", ") : "";
    }
    if (restEndpointsList) {
      restEndpointsList.innerHTML = "";
      const eps = Array.isArray(st.restEndpoints) ? st.restEndpoints : [];
      for (const ep of eps) {
        const chip = document.createElement("span");
        chip.className = ep.write ? "kp-badge outline" : "kp-badge secondary";
        chip.textContent = `${ep.method} /api/v1${ep.path}`;
        chip.title = ep.summary || "";
        restEndpointsList.appendChild(chip);
      }
    }
    if (mcpToolsList) {
      mcpToolsList.innerHTML = "";
      const tools = Array.isArray(st.tools) ? st.tools : [];
      for (const t of tools) {
        const chip = document.createElement("span");
        chip.className = t.source === "core" ? "kp-badge secondary" : "kp-badge outline";
        chip.textContent = t.name;
        chip.title = t.description || t.name;
        mcpToolsList.appendChild(chip);
      }
    }
    renderMcpAuditLogs(st.auditLogs, st.auditStats);
    nativeToggle.disabled = false;
    nativeToggle.checked = Boolean(st.allowNativePlugins);
    if (nativeBadge) {
      nativeBadge.textContent = st.allowNativePlugins
        ? kpPluginT("mcp.nativeRunning", { count: st.runningNativeCount || 0 })
        : "OFF";
      nativeBadge.className = st.allowNativePlugins ? "kp-pill ok" : "kp-pill muted";
    }
    if (nativeSummaryBadge) {
      nativeSummaryBadge.textContent = kpPluginT("mcp.summaryNative", {
        state: st.allowNativePlugins ? `ON (${st.runningNativeCount || 0})` : "OFF",
      });
      nativeSummaryBadge.className = st.allowNativePlugins ? "kp-pill ok" : "kp-pill muted";
    }
  }

  async function refreshMcpAndPolicyPanel() {
    const mcpToggle = document.getElementById("kp-mcp-enabled");
    const restToggle = document.getElementById("kp-rest-api-enabled");
    const mcpStatusBadge = document.getElementById("kp-mcp-status-badge");
    const mcpSummaryBadge = document.getElementById("kp-mcp-summary-badge");
    const restSummaryBadge = document.getElementById("kp-rest-summary-badge");
    const nativeToggle = document.getElementById("kp-native-policy-toggle");
    const nativeSummaryBadge = document.getElementById("kp-native-summary-badge");
    if (!mcpToggle || !nativeToggle) return;

    try {
      const res = await _bridgeFetch(`${BRIDGE_URL}/api/mcp/status`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const st = await res.json();
      _latestMcpStatus = st;
      applyMcpStatusToDom(st);
    } catch {
      mcpToggle.disabled = true;
      if (restToggle) restToggle.disabled = true;
      nativeToggle.disabled = true;
      if (mcpStatusBadge) {
        mcpStatusBadge.textContent = "OFFLINE";
        mcpStatusBadge.className = "kp-pill muted";
      }
      if (mcpSummaryBadge) {
        mcpSummaryBadge.textContent = kpPluginT("mcp.summaryMcp", { state: "OFFLINE" });
        mcpSummaryBadge.className = "kp-pill muted";
      }
      if (restSummaryBadge) {
        restSummaryBadge.textContent = kpPluginT("mcp.summaryApi", { state: "OFF" });
        restSummaryBadge.className = "kp-pill muted";
      }
      if (nativeSummaryBadge) {
        nativeSummaryBadge.textContent = kpPluginT("mcp.summaryNative", { state: "OFF" });
        nativeSummaryBadge.className = "kp-pill muted";
      }
    }
  }

  // plus/mcp/controls.js
  function bindMcpControls() {
    document.getElementById("kp-mcp-enabled")?.addEventListener("change", async (e) => {
      const next = e.target.checked;
      e.target.disabled = true;
      try {
        const res = await requireBridgeIpc("updateMcpConfig").updateMcpConfig({ enabled: next });
        const d = await res.json();
        if (!res.ok || !d.ok) throw new Error(d.error || `HTTP ${res.status}`);
        showKpToast(kpPluginT(next ? "mcp.enabledToast" : "mcp.disabledToast"), next ? "ok" : "info");
      } catch (err) {
        e.target.checked = !next;
        showKpToast(String(err), "error");
      } finally {
        e.target.disabled = false;
        await refreshMcpAndPolicyPanel();
      }
    });
    const REDACTED_TOKEN_PLACEHOLDER = "<REVEAL_OR_ROTATE_TOKEN>";
    async function revealMcpToken(kind) {
      const normalizedKind = kind === "local_full" ? "local_full" : "read_only";
      const ipc = getBridgeIpc();
      if (!ipc || typeof ipc.revealMcpToken !== "function") {
        throw new Error("Dedicated MCP token reveal IPC unavailable");
      }
      const res = await ipc.revealMcpToken(normalizedKind);
      const d = await res.json();
      if (!res.ok || !d.ok) throw new Error(d.error || `HTTP ${res.status}`);
      const tok = normalizedKind === "local_full" ? String(d.localFullToken || "") : String(d.token || "");
      if (!tok) throw new Error("Token is not available");
      return tok;
    }
    function materializeSnippetText(raw, token) {
      return String(raw).split(REDACTED_TOKEN_PLACEHOLDER).join(token);
    }
    document.getElementById("kp-mcp-copy-http")?.addEventListener("click", async () => {
      const snip = _latestMcpStatus?.clientSnippets?.streamableHttp;
      if (!snip) return;
      try {
        const tok = await revealMcpToken("read_only");
        copyTextWithToast(materializeSnippetText(JSON.stringify(snip, null, 2), tok), kpPluginT("mcp.copiedHttpToast"));
      } catch (err) {
        showKpToast(String(err), "error");
      }
    });
    document.getElementById("kp-mcp-copy-stdio")?.addEventListener("click", async () => {
      const snip = _latestMcpStatus?.clientSnippets?.stdioBridge;
      if (!snip) return;
      try {
        const tok = await revealMcpToken("read_only");
        copyTextWithToast(materializeSnippetText(JSON.stringify(snip, null, 2), tok), kpPluginT("mcp.copiedStdioToast"));
      } catch (err) {
        showKpToast(String(err), "error");
      }
    });
    document.getElementById("kp-mcp-copy-rest")?.addEventListener("click", async () => {
      const curl = _latestMcpStatus?.clientSnippets?.restCurl;
      if (!curl) return;
      try {
        const tok = await revealMcpToken("read_only");
        copyTextWithToast(materializeSnippetText(curl, tok), kpPluginT("mcp.copiedRestToast"));
      } catch (err) {
        showKpToast(String(err), "error");
      }
    });
    document.getElementById("kp-mcp-copy-token")?.addEventListener("click", async () => {
      try {
        const tok = await revealMcpToken("read_only");
        copyTextWithToast(tok, kpPluginT("mcp.copiedTokenToast"));
      } catch (err) {
        showKpToast(String(err), "error");
      }
    });
    document.getElementById("kp-mcp-copy-openapi")?.addEventListener("click", () => {
      const spec = _latestMcpStatus?.clientSnippets?.openapiSpec;
      if (!spec) return;
      copyTextWithToast(JSON.stringify(spec, null, 2), kpPluginT("mcp.copiedOpenApiToast"));
    });
    document.getElementById("kp-mcp-copy-ai-prompt")?.addEventListener("click", () => {
      const prompt = _latestMcpStatus?.clientSnippets?.aiPrompt;
      if (!prompt) return;
      copyTextWithToast(prompt, kpPluginT("mcp.copiedAiPromptToast"));
    });
    document.getElementById("kp-rest-api-enabled")?.addEventListener("change", async (e) => {
      const next = e.target.checked;
      e.target.disabled = true;
      try {
        const res = await requireBridgeIpc("updateMcpConfig").updateMcpConfig({ restApiEnabled: next });
        const d = await res.json();
        if (!res.ok || !d.ok) throw new Error(d.error || `HTTP ${res.status}`);
        showKpToast(kpPluginT(next ? "mcp.restEnabledToast" : "mcp.restDisabledToast"), next ? "ok" : "info");
      } catch (err) {
        e.target.checked = !next;
        showKpToast(String(err), "error");
      } finally {
        e.target.disabled = false;
        await refreshMcpAndPolicyPanel();
      }
    });
    document.getElementById("kp-mcp-r18-import-toggle")?.addEventListener("change", async (e) => {
      const next = e.target.checked;
      e.target.disabled = true;
      try {
        const res = await requireBridgeIpc("updateMcpConfig").updateMcpConfig({ r18ImportEnabled: next });
        const d = await res.json();
        if (!res.ok || !d.ok) throw new Error(d.error || `HTTP ${res.status}`);
        showKpToast(kpPluginT(next ? "mcp.r18ImportOnToast" : "mcp.r18ImportOffToast"), "info");
      } catch (err) {
        e.target.checked = !next;
        showKpToast(String(err), "error");
      } finally {
        e.target.disabled = false;
        await refreshMcpAndPolicyPanel();
      }
    });
    document.getElementById("kp-mcp-test-api")?.addEventListener("click", async () => {
      const box = document.getElementById("kp-mcp-test-result");
      if (!box) return;
      box.style.display = "block";
      box.textContent = kpPluginT("mcp.testRunning");
      try {
        const res = await requireBridgeIpc("testMcpRestStatus").testMcpRestStatus();
        const d = await res.json();
        if (!res.ok) {
          box.textContent = kpPluginT("mcp.testHttpError", {
            status: res.status,
            error: d.error || kpPluginT("mcp.testConnectFailed"),
          });
        } else {
          box.textContent = kpPluginT("mcp.testOk", {
            version: d.version,
            scope: d.tokenScope,
            r18: d.allowSensitive ? kpPluginT("mcp.testAllowed") : kpPluginT("mcp.testBlocked"),
            write: d.allowWrite ? kpPluginT("mcp.testAllowed") : kpPluginT("mcp.testReadOnly"),
          });
        }
      } catch (err) {
        box.textContent = kpPluginT("mcp.testNetError", { error: String(err) });
      } finally {
        await refreshMcpAndPolicyPanel();
      }
    });
    document.getElementById("kp-mcp-origins-save")?.addEventListener("click", async () => {
      const ta = document.getElementById("kp-mcp-origins-input");
      if (!ta) return;
      const origins = ta.value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      try {
        const res = await requireBridgeIpc("updateMcpConfig").updateMcpConfig({ allowedOrigins: origins });
        const d = await res.json();
        if (!res.ok || !d.ok) throw new Error(d.error || `HTTP ${res.status}`);
        showKpToast(kpPluginT("mcp.originsSavedToast", { count: (d.allowedOrigins || []).length }), "ok");
        await refreshMcpAndPolicyPanel();
      } catch (err) {
        showKpToast(String(err), "error");
      }
    });
    document.getElementById("kp-mcp-keywords-save")?.addEventListener("click", async () => {
      const inp = document.getElementById("kp-mcp-keywords-input");
      if (!inp) return;
      const kws = inp.value.split(/[,、\n]/).map((s) => s.trim()).filter(Boolean);
      try {
        const res = await requireBridgeIpc("updateMcpConfig").updateMcpConfig({ sensitiveKeywords: kws });
        const d = await res.json();
        if (!res.ok || !d.ok) throw new Error(d.error || `HTTP ${res.status}`);
        showKpToast(kpPluginT("mcp.keywordsSavedToast", { count: (d.sensitiveKeywords || []).length }), "ok");
        await refreshMcpAndPolicyPanel();
      } catch (err) {
        showKpToast(String(err), "error");
      }
    });
    document.getElementById("kp-mcp-audit-refresh")?.addEventListener("click", () => {
      refreshMcpAndPolicyPanel();
    });
    document.getElementById("kp-mcp-audit-clear")?.addEventListener("click", async () => {
      try {
        const res = await requireBridgeIpc("clearMcpAuditLog").clearMcpAuditLog();
        const d = await res.json();
        if (!res.ok || !d.ok) throw new Error(d.error || `HTTP ${res.status}`);
        showKpToast(kpPluginT("mcp.auditClearedToast"), "info");
        await refreshMcpAndPolicyPanel();
      } catch (err) {
        showKpToast(String(err), "error");
      }
    });
    document.getElementById("kp-mcp-kill-switch")?.addEventListener("click", async () => {
      try {
        const ipc = getBridgeIpc();
        if (!ipc || typeof ipc.triggerMcpKillSwitch !== "function") {
          throw new Error("Dedicated MCP kill-switch IPC unavailable");
        }
        const res = await ipc.triggerMcpKillSwitch(true);
        const d = await res.json();
        if (!res.ok || !d.ok) throw new Error(d.error || `HTTP ${res.status}`);
        showKpToast(kpPluginT("mcp.killSwitchDoneToast"), "info");
        await refreshMcpAndPolicyPanel();
      } catch (err) {
        showKpToast(String(err), "error");
      }
    });
    document.getElementById("kp-mcp-copy-local-token")?.addEventListener("click", async () => {
      try {
        const lt = await revealMcpToken("local_full");
        copyTextWithToast(lt, kpPluginT("mcp.copiedLocalTokenToast"));
      } catch (err) {
        showKpToast(String(err), "error");
      }
    });
    document.getElementById("kp-mcp-copy-local-rest")?.addEventListener("click", async () => {
      const curl = _latestMcpStatus?.clientSnippets?.localFullRestCurl;
      if (!curl) return;
      try {
        const lt = await revealMcpToken("local_full");
        copyTextWithToast(materializeSnippetText(curl, lt), kpPluginT("mcp.copiedLocalRestToast"));
      } catch (err) {
        showKpToast(String(err), "error");
      }
    });

    document.getElementById("kp-mcp-allow-write")?.addEventListener("change", async (e) => {
      const next = e.target.checked;
      e.target.disabled = true;
      try {
        const res = await requireBridgeIpc("updateMcpConfig").updateMcpConfig({ allowWrite: next });
        const d = await res.json();
        if (!res.ok || !d.ok) throw new Error(d.error || `HTTP ${res.status}`);
        showKpToast(
          kpPluginT(next ? "mcp.allowWriteOnToast" : "mcp.allowWriteOffToast"),
          next ? "ok" : "info"
        );
      } catch (err) {
        e.target.checked = !next;
        showKpToast(String(err), "error");
      } finally {
        e.target.disabled = false;
        await refreshMcpAndPolicyPanel();
      }
    });
    document.getElementById("kp-mcp-local-token-toggle")?.addEventListener("change", async (e) => {
      const next = e.target.checked;
      e.target.disabled = true;
      try {
        const payload = next
          ? { enabled: true, acknowledgedWarning: true }
          : { enabled: false, acknowledgedWarning: false };
        const res = await requireBridgeIpc("manageMcpLocalToken").manageMcpLocalToken(payload);
        const d = await res.json();
        if (!res.ok || !d.ok) throw new Error(d.error || `HTTP ${res.status}`);
        showKpToast(
          kpPluginT(next ? "mcp.localTokenOnToast" : "mcp.localTokenOffToast"),
          next ? "ok" : "info"
        );
      } catch (err) {
        e.target.checked = !next;
        showKpToast(String(err), "error");
      } finally {
        e.target.disabled = false;
        await refreshMcpAndPolicyPanel();
      }
    });
    document.getElementById("kp-mcp-copy-local-http")?.addEventListener("click", async () => {
      const snip = _latestMcpStatus?.clientSnippets?.localFullHttp;
      if (!snip) return;
      try {
        const lt = await revealMcpToken("local_full");
        copyTextWithToast(materializeSnippetText(JSON.stringify(snip, null, 2), lt), kpPluginT("mcp.copiedLocalHttpToast"));
      } catch (err) {
        showKpToast(String(err), "error");
      }
    });
    document.getElementById("kp-mcp-rotate-local-token")?.addEventListener("click", async () => {
      if (!confirm(kpPluginT("mcp.localTokenRotateConfirm"))) return;
      try {
        const res = await requireBridgeIpc("manageMcpLocalToken").manageMcpLocalToken({ rotate: true, acknowledgedWarning: true });
        const d = await res.json();
        if (!res.ok || !d.ok) throw new Error(d.error || `HTTP ${res.status}`);
        showKpToast(kpPluginT("mcp.localTokenRotatedToast"), "ok");
        await refreshMcpAndPolicyPanel();
      } catch (err) {
        showKpToast(String(err), "error");
      }
    });
    document.getElementById("kp-mcp-rotate-token")?.addEventListener("click", async () => {
      if (!confirm(kpPluginT("mcp.rotateTokenConfirm"))) return;
      try {
        const res = await requireBridgeIpc("rotateMcpToken").rotateMcpToken();
        const d = await res.json();
        if (!res.ok || !d.ok) throw new Error(d.error || `HTTP ${res.status}`);
        showKpToast(kpPluginT("mcp.rotatedTokenToast"), "ok");
        await refreshMcpAndPolicyPanel();
      } catch (err) {
        showKpToast(String(err), "error");
      }
    });
    document.getElementById("kp-native-policy-toggle")?.addEventListener("change", async (e) => {
      const next = e.target.checked;
      if (next && !confirm(kpPluginT("plugin.nativePolicyConfirm"))) {
        e.target.checked = false;
        return;
      }
      e.target.disabled = true;
      try {
        const res = await requireBridgeIpc("setNativePluginPolicy").setNativePluginPolicy(next);
        const d = await res.json();
        if (!res.ok || !d.ok) throw new Error(d.error || `HTTP ${res.status}`);
        showKpToast(
          next ? "ネイティブプラグイン実行枠を有効にしました" : "ネイティブプラグイン実行枠を無効化し、全プロセスを停止しました",
          next ? "ok" : "info"
        );
      } catch (err) {
        e.target.checked = !next;
        showKpToast(String(err), "error");
      } finally {
        e.target.disabled = false;
        await refreshPluginsTab(false);
      }
    });
  }

  // plus/settings/migration.js
  let _pendingMigrationBundle = null;
  let _pendingMigrationPreview = null;
  function renderMigrationPreview(lang = getActiveUiLang()) {
    const txt = document.getElementById("kp-migration-preview-text");
    if (!txt || !_pendingMigrationPreview) return;
    const d = _pendingMigrationPreview;
    const c = d.counts || {};
    const fmtCount = (n) => extensionText("migrationPreviewCount", lang, { count: n || 0 });
    const appendLabeledCount = (parent, labelKey, count, suffix = "") => {
      parent.append(document.createTextNode(`${extensionText(labelKey, lang)}: `));
      const b = document.createElement("b");
      b.textContent = fmtCount(count);
      parent.append(b);
      if (suffix) parent.append(document.createTextNode(suffix));
    };
    txt.textContent = "";
    const title = document.createElement("strong");
    title.textContent = extensionText("migrationPreviewTitle", lang);
    txt.append(
      title,
      document.createTextNode(` (${extensionText("migrationPreviewExportedAt", lang)}: ${String(d.exportedAt || "").slice(0, 19)})`),
      document.createElement("br")
    );
    appendLabeledCount(txt, "migrationPreviewBoxes", c.boxes, " / ");
    appendLabeledCount(
      txt,
      "migrationPreviewMatched",
      c.assetBoxLinksMatched,
      ` (${extensionText("migrationPreviewUnmatched", lang)}: ${fmtCount(c.assetBoxLinksUnmatched)}) / `
    );
    appendLabeledCount(txt, "migrationPreviewShared", c.sharedBoxItems, " / ");
    appendLabeledCount(txt, "migrationPreviewOutfits", c.outfits, " / ");
    appendLabeledCount(txt, "migrationPreviewPlugins", c.plugins);
    if (d.securityNoteCode || d.securityNote) {
      const noteMap = {
        ja: "認証トークン・MCP/API有効化状態・ネイティブプラグイン許可は安全のため自動復元されません。",
        en: "Auth tokens, MCP/API enabled states, and native plugin permissions are not auto-restored for security.",
        ko: "인증 토큰, MCP/API 활성화 상태 및 네이티브 플러그인 허용 설정은 보안을 위해 자동 복원되지 않습니다.",
        "zh-CN": "出于安全考虑，认证令牌、MCP/API 启用状态及原生插件权限不会自动恢复。",
        "zh-TW": "基於安全考量，驗證權杖、MCP/API 啟用狀態及原生外掛權限不會自動還原。",
      };
      const noteText = d.securityNoteCode === "migration_security_note_excluded"
        ? (noteMap[lang] || noteMap.en)
        : d.securityNote;
      txt.append(document.createElement("br"));
      const note = document.createElement("span");
      note.style.opacity = "0.8";
      note.textContent = `※ ${noteText}`;
      txt.append(note);
    }
  }

  function bindMigration() {
    // お引っ越し丸ごとバックアップ（設定・ボックス・コーデ・プラグイン設定）
    document.getElementById("kp-migration-export-btn")?.addEventListener("click", async () => {
      try {
        const cprefs = loadSettings();
        const res = await requireBridgeIpc("exportMigrationBundle").exportMigrationBundle(cprefs);
        const d = await res.json();
        if (!res.ok || !d.ok || !d.bundle) throw new Error(d.error || `HTTP ${res.status}`);
        const blob = new Blob([JSON.stringify(d.bundle, null, 2)], { type: "application/json;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        const stamp = new Date().toISOString().slice(0, 10);
        a.href = url;
        a.download = `KonoAssetPlus_migration_${stamp}.json`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        const c = d.preview?.counts || {};
        showKpToast(`丸ごとバックアップを書き出しました（ボックス:${c.boxes || 0} / コーデ:${c.outfits || 0} / プラグイン:${c.plugins || 0}）`, "ok");
      } catch (err) {
        showKpToast(String(err), "error");
      }
    });
    document.getElementById("kp-migration-file-input")?.addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (!file) return;
      try {
        const text = await file.text();
        const parsed = safeJsonParse(text);
        const res = await _bridgeFetch(`${BRIDGE_URL}/api/migration/preview`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ bundle: parsed }),
        });
        const d = await res.json();
        if (!res.ok || !d.ok) throw new Error(d.error || `HTTP ${res.status}`);
        _pendingMigrationBundle = parsed;
        _pendingMigrationPreview = d;
        const box = document.getElementById("kp-migration-preview-box");
        renderMigrationPreview();
        if (box) box.style.display = "flex";
      } catch (err) {
        _pendingMigrationBundle = null;
        _pendingMigrationPreview = null;
        showKpToast(`バックアップ読込エラー: ${String(err)}`, "error");
      }
    });
    document.getElementById("kp-migration-cancel-btn")?.addEventListener("click", () => {
      _pendingMigrationBundle = null;
      _pendingMigrationPreview = null;
      const box = document.getElementById("kp-migration-preview-box");
      if (box) box.style.display = "none";
    });
    async function runMigrationImport(mode) {
      if (!_pendingMigrationBundle) return;
      if (
        mode === "replace" &&
        !confirm("上書き復元を実行しますか？\n現在のボックス・コーデ・プラグインKV設定がバックアップ内容で置き換わります（実行前に自動で安全バックアップを作成します）。")
      ) {
        return;
      }
      try {
        const res = await requireBridgeIpc("importMigrationBundle").importMigrationBundle(_pendingMigrationBundle, mode);
        const d = await res.json();
        if (!res.ok || !d.ok) throw new Error(d.error || `HTTP ${res.status}`);
        if (d.clientPrefs && typeof d.clientPrefs === "object" && Object.keys(d.clientPrefs).length > 0) {
          const mergedPrefs = { ...loadSettings(), ...d.clientPrefs };
          if (saveSettings(mergedPrefs)) applyTheme(mergedPrefs);
        }
        _pendingMigrationBundle = null;
        _pendingMigrationPreview = null;
        const box = document.getElementById("kp-migration-preview-box");
        if (box) box.style.display = "none";
        const r = d.restored || {};
        showKpToast(
          `復元完了（${mode === "merge" ? "マージ" : "上書き"}）: ボックス${r.boxes || 0}件 / 紐付け${r.assetBoxLinks || 0}件 / コーデ${r.outfits || 0}件`,
          "ok"
        );
        await refreshBridgeStatus();
      } catch (err) {
        showKpToast(`復元エラー: ${String(err)}`, "error");
      }
    }
    document.getElementById("kp-migration-import-merge-btn")?.addEventListener("click", () => runMigrationImport("merge"));
    document.getElementById("kp-migration-import-replace-btn")?.addEventListener("click", () => runMigrationImport("replace"));
  }

  // plus/settings/shortcuts.js
  const APP_SHORTCUT_STORAGE_KEY = "konoasset_plus_app_shortcuts_v1";
  const DEFAULT_APP_SHORTCUT_BINDINGS = Object.freeze({
    search: "Ctrl+K",
    searchAlt: "/",
    openSettings: "Alt+P",
    openDashboard: "Alt+D",
    openPlugins: "Alt+L",
    openHelp: "?",
  });
  const APP_SHORTCUT_ACTIONS = [
    { id: "search", labelKey: "shortcutActionSearch" },
    { id: "searchAlt", labelKey: "shortcutActionSearchAlt" },
    { id: "openSettings", labelKey: "shortcutActionOpenSettings" },
    { id: "openDashboard", labelKey: "shortcutActionOpenDashboard" },
    { id: "openPlugins", labelKey: "shortcutActionOpenPlugins" },
    { id: "openHelp", labelKey: "shortcutActionOpenHelp" },
  ];

  function normalizeAppShortcutKey(raw) {
    const s = String(raw || "").trim();
    if (!s) return "";
    if (s === "+" || s === "?" || s === "/") return s;
    const parts = s.split("+").map((p) => p.trim()).filter(Boolean);
    if (!parts.length) return "";
    const modAliases = {
      ctrl: "Ctrl",
      control: "Ctrl",
      alt: "Alt",
      option: "Alt",
      shift: "Shift",
      meta: "Meta",
      cmd: "Meta",
      win: "Meta",
    };
    const mods = [];
    let mainKey = "";
    for (const part of parts) {
      const low = part.toLowerCase();
      if (modAliases[low]) {
        const canon = modAliases[low];
        if (!mods.includes(canon)) mods.push(canon);
      } else {
        if (mainKey) return null;
        if (part.length === 1) {
          mainKey = /[a-z]/i.test(part) ? part.toUpperCase() : part;
        } else if (/^f([1-9]|1[0-9]|2[0-4])$/i.test(part)) {
          mainKey = part.toUpperCase();
        } else {
          const special = {
            esc: "Escape",
            escape: "Escape",
            space: "Space",
            tab: "Tab",
            enter: "Enter",
            backspace: "Backspace",
            delete: "Delete",
            del: "Delete",
            insert: "Insert",
            ins: "Insert",
            home: "Home",
            end: "End",
            pageup: "PageUp",
            pagedown: "PageDown",
            arrowup: "ArrowUp",
            arrowdown: "ArrowDown",
            arrowleft: "ArrowLeft",
            arrowright: "ArrowRight",
          };
          mainKey = special[low] || part;
        }
      }
    }
    if (!mainKey) return null;
    const order = { Ctrl: 0, Alt: 1, Shift: 2, Meta: 3 };
    mods.sort((a, b) => (order[a] ?? 99) - (order[b] ?? 99));
    return [...mods, mainKey].join("+");
  }

  function keyboardEventToShortcutString(e) {
    const key = String(e.key || "");
    if (!key || key === "Control" || key === "Shift" || key === "Alt" || key === "Meta" || key === "Unidentified") {
      return null;
    }
    if (key === "?" && !e.ctrlKey && !e.altKey && !e.metaKey) return "?";
    if (key === "/" && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) return "/";
    const mods = [];
    if (e.ctrlKey) mods.push("Ctrl");
    if (e.altKey) mods.push("Alt");
    if (e.shiftKey && !(key.length === 1 && !/[a-z0-9]/i.test(key) && mods.length === 0)) {
      mods.push("Shift");
    }
    if (e.metaKey) mods.push("Meta");
    let main = key === " " ? "Space" : key;
    if (main.length === 1 && /[a-z]/i.test(main)) main = main.toUpperCase();
    return normalizeAppShortcutKey([...mods, main].join("+"));
  }

  function eventMatchesAppShortcut(e, binding, isTyping) {
    const norm = normalizeAppShortcutKey(binding);
    if (!norm) return false;
    if (norm === "?" || norm === "/") {
      if (isTyping) return false;
      return e.key === norm && !e.ctrlKey && !e.altKey && !e.metaKey;
    }
    const parts = norm.split("+");
    const main = parts[parts.length - 1];
    const needCtrl = parts.includes("Ctrl");
    const needAlt = parts.includes("Alt");
    const needShift = parts.includes("Shift");
    const needMeta = parts.includes("Meta");
    const hasMod = needCtrl || needAlt || needMeta;
    const isFnKey = /^F([1-9]|1[0-9]|2[0-4])$/i.test(main);
    if (!hasMod && !isFnKey && isTyping) return false;

    const evCtrl = Boolean(e.ctrlKey || (needCtrl && !needMeta && e.metaKey));
    if (needCtrl !== evCtrl) return false;
    if (needAlt !== Boolean(e.altKey)) return false;
    if (needMeta && !e.metaKey) return false;
    if (!needMeta && !needCtrl && e.metaKey) return false;
    if (needShift !== Boolean(e.shiftKey)) return false;

    const evKey = e.key === " " ? "Space" : String(e.key || "");
    if (main.length === 1 && /[A-Z]/.test(main)) {
      return evKey.toUpperCase() === main;
    }
    return evKey.toLowerCase() === main.toLowerCase();
  }

  function mergeAppShortcutBindings(raw) {
    const out = { ...DEFAULT_APP_SHORTCUT_BINDINGS };
    if (raw && typeof raw === "object") {
      for (const act of APP_SHORTCUT_ACTIONS) {
        if (Object.prototype.hasOwnProperty.call(raw, act.id) && raw[act.id] !== null && raw[act.id] !== undefined) {
          const norm = normalizeAppShortcutKey(raw[act.id]);
          if (norm !== null) out[act.id] = norm;
        }
      }
    }
    return out;
  }

  function loadLocalAppShortcuts() {
    try {
      const parsed = safeJsonParse(localStorage.getItem(APP_SHORTCUT_STORAGE_KEY) || "null");
      if (parsed && typeof parsed === "object") {
        return {
          enabled: typeof parsed.enabled === "boolean" ? parsed.enabled : true,
          bindings: mergeAppShortcutBindings(parsed.bindings),
          pending: parsed.pending ? {
            ...(typeof parsed.pending.appShortcutsEnabled === "boolean" && { appShortcutsEnabled: parsed.enabled }),
            ...(parsed.pending.resetAppShortcuts ? { resetAppShortcuts: true }
              : parsed.pending.appShortcutBindings && { appShortcutBindings: mergeAppShortcutBindings(parsed.bindings) }),
          } : null,
        };
      }
    } catch {}
    return { enabled: true, bindings: { ...DEFAULT_APP_SHORTCUT_BINDINGS } };
  }

  function saveLocalAppShortcuts(enabled, bindings, pending = null) {
    try {
      localStorage.setItem(
        APP_SHORTCUT_STORAGE_KEY,
        JSON.stringify({ enabled, bindings, pending })
      );
      return true;
    } catch {
      showKpToast(extensionText("shortcutLocalError"), "error");
      return false;
    }
  }

  const _initialLocalShortcuts = loadLocalAppShortcuts();
  let pendingShortcuts = _initialLocalShortcuts.pending;
  let lastShortcutError = "";
  let shortcutWrite = Promise.resolve();
  let _shortcutState = {
    appShortcutsEnabled: _initialLocalShortcuts.enabled,
    appShortcutBindings: _initialLocalShortcuts.bindings,
    unityToggle: { enabled: true, hotkey: "F9", registered: false, registerError: null },
  };
  let _recordingShortcutAction = null;

  function captureShortcutRecording(e) {
    if (!_recordingShortcutAction || document.getElementById("kap-tutorial-modal")) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.key === "Escape") {
      _recordingShortcutAction = null;
      renderAppShortcutEditor();
      return;
    }
    const recorded = keyboardEventToShortcutString(e);
    if (!recorded) return;
    if (isReservedShortcut(recorded)) {
      if (!e.repeat) showKpToast(`${extensionText("shortcutConflict")} (${recorded})`, "error");
      return;
    }
    const actId = _recordingShortcutAction;
    _recordingShortcutAction = null;
    const container = document.getElementById("kp-app-shortcuts-editor");
    const inp = container?.querySelector(`input[data-kp-shortcut-action="${actId}"]`);
    if (inp) inp.value = recorded;
    const recBtn = container?.querySelector(`button[data-kp-shortcut-record="${actId}"]`);
    if (recBtn) recBtn.textContent = extensionText("shortcutRecord");
  }

  function updateAppShortcutSummaryText() {
    const summaryEl = document.getElementById("kp-app-shortcuts-summary");
    if (!summaryEl) return;
    const b = mergeAppShortcutBindings(_shortcutState.appShortcutBindings);
    const disabledTxt = extensionText("shortcutDisabled");
    const fmt = (v) => (v ? v : disabledTxt);
    const searchTxt = [b.search, b.searchAlt].filter(Boolean).join(" / ") || disabledTxt;
    summaryEl.textContent = extensionText("shortcutSummary", {
      search: searchTxt,
      settings: fmt(b.openSettings),
      plugins: fmt(b.openPlugins),
      help: fmt(b.openHelp),
    });
  }

  // React のサイドバー、検索、新規アセットのキー判定に合わせる。
  function isBaseShortcut(key, ctrl, meta) {
    return (key === "b" && (ctrl || meta)) || (ctrl && (key === "f" || key === "n"));
  }

  function isReservedShortcut(binding) {
    const parts = binding.split("+");
    return !parts.includes("Shift") && isBaseShortcut(
      parts.at(-1).toLowerCase(), parts.includes("Ctrl"), parts.includes("Meta")
    );
  }

  function checkShortcutConflicts(bindings) {
    const conflictEl = document.getElementById("kp-app-shortcuts-conflict");
    const usedCount = new Map();
    for (const act of APP_SHORTCUT_ACTIONS) {
      const v = normalizeAppShortcutKey(bindings[act.id]);
      if (v) usedCount.set(v, (usedCount.get(v) || 0) + 1);
    }
    const dups = Array.from(usedCount.keys()).filter(k => usedCount.get(k) > 1 || isReservedShortcut(k));
    const warning = dups.length ? `${extensionText("shortcutConflict")} (${dups.join(", ")})` : "";
    if (conflictEl) {
      conflictEl.textContent = warning;
      conflictEl.style.display = warning ? "block" : "none";
    }
    return warning;
  }

  function renderAppShortcutEditor() {
    const container = document.getElementById("kp-app-shortcuts-editor");
    if (!container) return;
    const bindings = mergeAppShortcutBindings(_shortcutState.appShortcutBindings);
    container.innerHTML = "";
    checkShortcutConflicts(bindings);
    for (const act of APP_SHORTCUT_ACTIONS) {
      const row = document.createElement("div");
      row.style.cssText =
        "display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:6px 8px;border:1px solid var(--border,hsl(240 5.9% 90%));border-radius:8px;font-size:12px;";
      const lbl = document.createElement("span");
      lbl.style.cssText = "font-weight:500;min-width:170px;flex:1;";
      lbl.textContent = extensionText(act.labelKey);

      const right = document.createElement("div");
      right.style.cssText = "display:flex;align-items:center;gap:6px;flex-wrap:wrap;";

      const inp = document.createElement("input");
      inp.type = "text";
      inp.className = "kp-input";
      inp.dataset.kpShortcutAction = act.id;
      inp.value = bindings[act.id] || "";
      inp.placeholder = extensionText("shortcutPlaceholder");
      inp.style.cssText = "width:128px;padding:4px 8px;font-size:12px;font-family:monospace;";

      const recBtn = document.createElement("button");
      recBtn.type = "button";
      recBtn.className = "kp-btn sm secondary";
      recBtn.dataset.kpShortcutRecord = act.id;
      recBtn.textContent = extensionText(_recordingShortcutAction === act.id ? "shortcutRecording" : "shortcutRecord");
      recBtn.onclick = () => {
        if (_recordingShortcutAction === act.id) {
          _recordingShortcutAction = null;
          renderAppShortcutEditor();
          return;
        }
        _recordingShortcutAction = act.id;
        renderAppShortcutEditor();
        const targetInp = container.querySelector(`input[data-kp-shortcut-action="${act.id}"]`);
        if (targetInp) targetInp.focus();
      };

      const clearBtn = document.createElement("button");
      clearBtn.type = "button";
      clearBtn.className = "kp-btn sm";
      clearBtn.textContent = extensionText("shortcutClear");
      clearBtn.onclick = () => {
        _recordingShortcutAction = null;
        inp.value = "";
      };

      const defBtn = document.createElement("button");
      defBtn.type = "button";
      defBtn.className = "kp-btn sm";
      defBtn.textContent = extensionText("shortcutDefault");
      defBtn.title = extensionText("shortcutDefaultTitle", { key: DEFAULT_APP_SHORTCUT_BINDINGS[act.id] });
      defBtn.onclick = () => {
        _recordingShortcutAction = null;
        inp.value = DEFAULT_APP_SHORTCUT_BINDINGS[act.id];
      };

      right.append(inp, recBtn, clearBtn, defBtn);
      row.append(lbl, right);
      container.appendChild(row);
    }
    updateAppShortcutSummaryText();
  }

  function openShortcutHelpModal() {
    const existing = document.getElementById("kp-shortcut-help-dialog");
    if (existing) {
      existing.remove();
      return;
    }
    const dlg = document.createElement("div");
    dlg.id = "kp-shortcut-help-dialog";
    dlg.style.cssText =
      "position:fixed;inset:0;z-index:2147483645;background:rgba(0,0,0,0.55);display:flex;align-items:center;justify-content:center;padding:20px;";
    const box = document.createElement("div");
    box.className = "kp-card";
    box.style.cssText =
      "max-width:520px;width:100%;padding:20px;background:var(--background,#fff);color:var(--foreground,#111);border:1px solid var(--border,#ddd);border-radius:12px;display:flex;flex-direction:column;gap:12px;";

    const head = document.createElement("div");
    head.style.cssText = "display:flex;justify-content:space-between;align-items:center;";
    const title = document.createElement("div");
    title.className = "kp-card-title";
    title.textContent = extensionText("shortcutHelpTitle");
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "kp-btn sm secondary";
    closeBtn.textContent = extensionText("close");
    closeBtn.onclick = () => dlg.remove();
    head.append(title, closeBtn);
    box.appendChild(head);

    const hk = (_shortcutState.unityToggle && _shortcutState.unityToggle.hotkey) || "F9";
    const b = mergeAppShortcutBindings(_shortcutState.appShortcutBindings);
    const disabledTxt = extensionText("shortcutDisabled");
    const rows = [
      [hk, extensionText("shortcutUnityRow")],
      ...APP_SHORTCUT_ACTIONS.map((act) => [b[act.id] || disabledTxt, extensionText(act.labelKey)]),
      ["Esc", extensionText("shortcutEscRow")],
    ];
    const table = document.createElement("div");
    table.style.cssText = "display:flex;flex-direction:column;gap:8px;";
    for (const [keyText, descText] of rows) {
      const r = document.createElement("div");
      r.style.cssText =
        "display:flex;justify-content:space-between;align-items:center;gap:12px;padding:7px 10px;border:1px solid var(--border,#e5e7eb);border-radius:8px;font-size:13px;";
      const kbd = document.createElement("code");
      kbd.style.cssText =
        "padding:2px 8px;border-radius:6px;background:var(--muted,rgba(0,0,0,0.06));font-weight:700;white-space:nowrap;";
      kbd.textContent = keyText;
      const d = document.createElement("span");
      d.textContent = descText;
      r.append(d, kbd);
      table.appendChild(r);
    }
    box.appendChild(table);
    dlg.appendChild(box);
    dlg.addEventListener("click", (e) => {
      if (e.target === dlg) dlg.remove();
    });
    document.body.appendChild(dlg);
  }

  async function updateShortcuts(payload, localOnlyFallback = false) {
    const tgApp = document.getElementById("kp-tg-app-shortcuts");
    const patch = { ...pendingShortcuts, ...payload };
    if (payload?.appShortcutBindings) delete patch.resetAppShortcuts;
    if (payload?.resetAppShortcuts) delete patch.appShortcutBindings;
    const saving = Boolean(payload || pendingShortcuts);
    const epoch = bridgeEpoch;
    try {
      const signal = AbortSignal.timeout(4000);
      let r;
      try {
        r = saving
          ? await _bridgeFetch(`${BRIDGE_URL}/api/shortcuts/config`, {
              method: "POST", headers: { "Content-Type": "application/json" },
              body: JSON.stringify(patch), signal,
            })
          : await _bridgeFetch(`${BRIDGE_URL}/api/shortcuts/status`, { signal });
      } catch (err) {
        if (!localOnlyFallback) throw err;
        const enabled = patch.appShortcutsEnabled ?? _shortcutState.appShortcutsEnabled;
        const bindings = patch.resetAppShortcuts ? { ...DEFAULT_APP_SHORTCUT_BINDINGS }
          : patch.appShortcutBindings || _shortcutState.appShortcutBindings;
        if (!saveLocalAppShortcuts(enabled, bindings, patch)) return;
        pendingShortcuts = patch;
        _shortcutState.appShortcutsEnabled = enabled;
        _shortcutState.appShortcutBindings = bindings;
        renderAppShortcutEditor();
        showKpToast(extensionText("shortcutLocalSaved"), "ok");
        return;
      }
      const data = await r.json();
      if (!r.ok || (saving && !data.ok)) throw new Error(data.error || `HTTP ${r.status}`);
      if (!saving && epoch !== bridgeEpoch) return;
      lastShortcutError = "";
      const enabled = Boolean(data.appShortcutsEnabled);
      const bindings = mergeAppShortcutBindings(data.appShortcutBindings);
      const saved = saveLocalAppShortcuts(enabled, bindings);
      if (saved) pendingShortcuts = null;
      _shortcutState = { ...data, appShortcutsEnabled: enabled, appShortcutBindings: bindings };
      renderAppShortcutEditor();
      if (_bridgeOnline) renderUnityShortcut(data.unityToggle || {});
      if (payload && saved) showKpToast(extensionText("shortcutSaved"), "ok");
    } catch (err) {
      const message = `${extensionText("shortcutSaveError")} (${err.message || err})`;
      if (saving && (payload || message !== lastShortcutError)) showKpToast(message, "error");
      if (saving) lastShortcutError = message;
      const tgUnity = document.getElementById("kp-tg-unity-hotkey");
      if (tgUnity) tgUnity.checked = Boolean(_shortcutState.unityToggle?.enabled);
    } finally {
      if (tgApp) tgApp.checked = _shortcutState.appShortcutsEnabled;
    }
  }

  function refreshShortcutStatus(payload, localOnlyFallback) {
    const warning = payload?.appShortcutBindings && checkShortcutConflicts(payload.appShortcutBindings);
    if (warning) {
      showKpToast(warning, "error");
      return;
    }
    shortcutWrite = shortcutWrite.then(() => updateShortcuts(payload, localOnlyFallback));
    return shortcutWrite;
  }

  function renderUnityShortcut(ut) {
    const badge = document.getElementById("kp-st-unity-hotkey");
    const tgUnity = document.getElementById("kp-tg-unity-hotkey");
    const inputHk = document.getElementById("kp-unity-hotkey-input");
    const errEl = document.getElementById("kp-unity-hotkey-err");
    if (tgUnity) {
      tgUnity.disabled = false;
      tgUnity.checked = Boolean(ut.enabled);
    }
    if (inputHk && document.activeElement !== inputHk) {
      inputHk.value = ut.hotkey || "F9";
    }
    if (badge) {
      if (!ut.enabled) {
        badge.className = "kp-pill muted";
        badge.textContent = "OFF";
      } else if (ut.registerError) {
        badge.className = "kp-pill warn";
        badge.textContent = "登録エラー";
      } else if (ut.registered) {
        badge.className = "kp-pill ok";
        badge.textContent = `有効 (${ut.hotkey || "F9"})`;
      } else {
        badge.className = "kp-pill ok";
        badge.textContent = `設定済 (${ut.hotkey || "F9"})`;
      }
    }
    if (errEl) {
      errEl.textContent = ut.registerError || "";
      errEl.style.display = ut.registerError ? "block" : "none";
    }
  }

  // plus/settings/shortcut-controls.js
  const saveShortcutCfg = (payload, { localOnlyFallback = false } = {}) =>
    refreshShortcutStatus(payload, localOnlyFallback);

  function bindShortcuts() {
    const tgUnityHk = document.getElementById("kp-tg-unity-hotkey");
    const inputUnityHk = document.getElementById("kp-unity-hotkey-input");
    const presetUnityHk = document.getElementById("kp-unity-hotkey-preset");
    const btnApplyHk = document.getElementById("kp-unity-hotkey-apply");
    const btnTestHk = document.getElementById("kp-unity-hotkey-test");
    const tgAppSc = document.getElementById("kp-tg-app-shortcuts");
    const btnScHelp = document.getElementById("kp-open-shortcut-help");
    const btnScSave = document.getElementById("kp-app-shortcuts-save");
    const btnScReset = document.getElementById("kp-app-shortcuts-reset");
    if (presetUnityHk && inputUnityHk) {
      presetUnityHk.onchange = () => {
        if (presetUnityHk.value) {
          inputUnityHk.value = presetUnityHk.value;
          presetUnityHk.value = "";
        }
      };
    }
    if (tgUnityHk) {
      tgUnityHk.onchange = () => saveShortcutCfg({ unityToggleEnabled: tgUnityHk.checked });
    }
    if (btnApplyHk && inputUnityHk) {
      btnApplyHk.onclick = () => saveShortcutCfg({
        unityToggleEnabled: tgUnityHk ? tgUnityHk.checked : true,
        unityToggleHotkey: inputUnityHk.value.trim(),
      });
    }
    if (btnTestHk) {
      btnTestHk.onclick = async () => {
        try {
          const r = await _bridgeFetch(`${BRIDGE_URL}/api/shortcuts/toggle-unity`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: "{}",
          });
          const d = await r.json();
          showKpToast(d.message || (d.ok ? "ウィンドウを切り替えました" : "切替先が見つかりませんでした"), d.ok ? "ok" : "warn");
        } catch (err) {
          showKpToast(`切替テスト失敗: ${err instanceof Error ? err.message : String(err)}`, "error");
        }
      };
    }
    if (tgAppSc) {
      tgAppSc.onchange = () => saveShortcutCfg({ appShortcutsEnabled: tgAppSc.checked }, { localOnlyFallback: true });
    }
    if (btnScHelp) {
      btnScHelp.onclick = () => openShortcutHelpModal();
    }
    if (btnScSave) {
      btnScSave.onclick = () => {
        _recordingShortcutAction = null;
        const container = document.getElementById("kp-app-shortcuts-editor");
        const nextBindings = {};
        if (container) {
          for (const act of APP_SHORTCUT_ACTIONS) {
            const inp = container.querySelector(`input[data-kp-shortcut-action="${act.id}"]`);
            if (!inp) continue;
            const norm = normalizeAppShortcutKey(inp.value);
            if (norm === null) {
              showKpToast(`${extensionText("shortcutInvalid")} (${inp.value})`, "error");
              return;
            }
            nextBindings[act.id] = norm;
          }
        }
        saveShortcutCfg(
          {
            appShortcutsEnabled: tgAppSc ? tgAppSc.checked : true,
            appShortcutBindings: nextBindings,
          },
          { localOnlyFallback: true }
        );
      };
    }
    if (btnScReset) {
      btnScReset.onclick = () => {
        _recordingShortcutAction = null;
        saveShortcutCfg({ resetAppShortcuts: true }, { localOnlyFallback: true });
      };
    }

    if (tgAppSc) tgAppSc.checked = _shortcutState.appShortcutsEnabled;
  }

  function bindWindowEvents() {
    window.addEventListener("resize", () => syncEmbeddedLayout());
    window.addEventListener("keydown", captureShortcutRecording, true);
    window.addEventListener("keydown", (e) => {
      if (document.getElementById("kap-tutorial-modal")) return;
      if (isBaseShortcut(e.key, e.ctrlKey, e.metaKey)) return;

      if (e.key === "Escape") {
        const topDlg =
          document.getElementById("kp-shortcut-help-dialog") ||
          document.getElementById("kp-plugin-uninstall-dialog") ||
          document.getElementById("kp-native-approve-dialog") ||
          document.getElementById("kp-plugin-logs-dialog");
        if (topDlg) {
          topDlg.remove();
          return;
        }
        if (_activePlusView && !findPreferenceSidebar()) closePlusViews();
        return;
      }
      if (!_shortcutState.appShortcutsEnabled) return;
      const ae = document.activeElement;
      const isTyping =
        ae &&
        (ae.tagName === "INPUT" ||
          ae.tagName === "TEXTAREA" ||
          ae.tagName === "SELECT" ||
          ae.isContentEditable);

      const bindings = mergeAppShortcutBindings(_shortcutState.appShortcutBindings);
      if (
        eventMatchesAppShortcut(e, bindings.search, isTyping) ||
        eventMatchesAppShortcut(e, bindings.searchAlt, isTyping)
      ) {
        const searchInput = document.querySelector(
          'input[type="search"], input[placeholder*="検索"], input[placeholder*="Search"], input[placeholder*="search"]'
        );
        if (searchInput && typeof searchInput.focus === "function") {
          e.preventDefault();
          if (_activePlusView) closePlusViews();
          searchInput.focus();
          if (typeof searchInput.select === "function") searchInput.select();
        }
        return;
      }
      if (eventMatchesAppShortcut(e, bindings.openSettings, isTyping)) {
        e.preventDefault();
        openExtensionsModal("settings");
        return;
      }
      if (eventMatchesAppShortcut(e, bindings.openDashboard, isTyping)) {
        e.preventDefault();
        openExtensionsModal("dashboard");
        return;
      }
      if (eventMatchesAppShortcut(e, bindings.openPlugins, isTyping)) {
        e.preventDefault();
        openPluginsView();
        return;
      }
      if (eventMatchesAppShortcut(e, bindings.openHelp, isTyping)) {
        e.preventDefault();
        openShortcutHelpModal();
        return;
      }
    });
  }

  // plus/settings/io.js
  function initExtSettingsIo(syncInputs, saveShortcutCfg) {
    const EXT_IO_SCHEMA = "konoasset-plus-ext-settings";
    const EXT_IO_MAX_BYTES = 512 * 1024;
    // shared/bridge_security/config_keys.rs の USER_CONFIG_KEYS のみを入出力する。
    const BRIDGE_BOOL_KEYS = [
      "booth_auto_mode",
      "booth_auto_register_purchased",
      "booth_capture_unpurchased",
      "auto_flush_on_exit",
      "allow_write_while_running",
      "ui_lang_auto",
    ];
    const BRIDGE_STR_KEYS = ["ui_theme", "ui_lang"];

    // config::language と同じく旧設定の地域コードや中国語の別名も受け付ける。
    function isBridgeLanguage(text) {
      const code = text.toLowerCase().replaceAll("_", "-");
      if (["ja", "en", "ko"].includes(code.split("-")[0])) return true;
      return ["zh", "zh-cn", "zh-sg", "zh-hans", "zh-tw", "zh-hk", "zh-mo", "zh-hant"].includes(code);
    }

    function pickBridgeSettings(raw) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
      const settings = {};
      for (const [key, value] of Object.entries(raw)) {
        if (BRIDGE_BOOL_KEYS.includes(key) && typeof value === "boolean") {
          settings[key] = value;
        } else if (BRIDGE_STR_KEYS.includes(key) && typeof value === "string") {
          const text = value.trim();
          if (!text || value.length > 64) continue;
          if (key === "ui_lang" && !isBridgeLanguage(text)) continue;
          settings[key] = text;
        } else if (key === "watch_extensions" && Array.isArray(value) && value.every((item) => typeof item === "string")) {
          settings[key] = value;
        } else if (key === "max_backups" && Number.isInteger(value) && value >= 1 && value <= 200) {
          settings[key] = value;
        }
      }
      return Object.keys(settings).length ? settings : null;
    }

    const btnExport = document.getElementById("kp-ext-io-export");
    const btnImport = document.getElementById("kp-ext-io-import");
    const fileInput = document.getElementById("kp-ext-io-file");
    const previewBox = document.getElementById("kp-ext-io-preview");
    const previewHead = document.getElementById("kp-ext-io-preview-head");
    const previewDetails = document.getElementById("kp-ext-io-preview-details");
    const rowUi = document.getElementById("kp-ext-io-row-ui");
    const rowCss = document.getElementById("kp-ext-io-row-css");
    const rowBridge = document.getElementById("kp-ext-io-row-bridge");
    const rowPort = document.getElementById("kp-ext-io-row-port");
    const chkUi = document.getElementById("kp-ext-io-chk-ui");
    const chkCss = document.getElementById("kp-ext-io-chk-css");
    const chkBridge = document.getElementById("kp-ext-io-chk-bridge");
    const chkPort = document.getElementById("kp-ext-io-chk-port");
    const lblUi = document.getElementById("kp-ext-io-lbl-ui");
    const lblCss = document.getElementById("kp-ext-io-lbl-css");
    const warnCss = document.getElementById("kp-ext-io-warn-css");
    const lblBridge = document.getElementById("kp-ext-io-lbl-bridge");
    const lblPort = document.getElementById("kp-ext-io-lbl-port");
    const btnApply = document.getElementById("kp-ext-io-apply");
    const btnCancel = document.getElementById("kp-ext-io-cancel");
    const statusEl = document.getElementById("kp-ext-io-status");
    if (!btnExport || !btnImport || !fileInput || !previewBox || !btnApply || !btnCancel) return;

    let pendingImport = null;

    function setIoStatus(text, tone) {
      if (!statusEl) return;
      statusEl.textContent = text || "";
      statusEl.style.display = text ? "block" : "none";
      statusEl.style.color =
        tone === "error" ? "#dc2626" :
        tone === "warn" ? "#d97706" :
        tone === "ok" ? "#059669" : "";
    }

    function parseImportPayload(raw) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
      if (raw.schema !== EXT_IO_SCHEMA || raw.version !== 1) return null;

      const result = {
        exportedAt: typeof raw.exportedAt === "string" ? raw.exportedAt.slice(0, 32) : "",
        uiSettings: null,
        customCss: null,
        bridgeSettings: pickBridgeSettings(raw.bridgeSettings),
        bridgePort: null,
      };

      if (raw.uiSettings && typeof raw.uiSettings === "object" && !Array.isArray(raw.uiSettings)) {
        const src = raw.uiSettings;
        const ui = {};
        if (typeof src.themeEnabled === "boolean") ui.themeEnabled = src.themeEnabled;
        if (typeof src.preset === "string" && Object.prototype.hasOwnProperty.call(PRESETS, src.preset)) {
          ui.preset = src.preset;
        }
        if (src.accentMode === "skyblue" || src.accentMode === "pink") {
          ui.accentMode = src.accentMode;
        }
        if (src.uiLang === "auto" || EXTENSION_LANGS.includes(src.uiLang)) {
          ui.uiLang = src.uiLang;
        }
        if (src.bgImageUrl !== undefined) {
          const safeBg = sanitizeBgUrl(src.bgImageUrl);
          if (safeBg !== null) ui.bgImageUrl = safeBg;
        }
        if (typeof src.bgOpacity === "number" && Number.isFinite(src.bgOpacity)) {
          ui.bgOpacity = Math.max(0, Math.min(0.8, src.bgOpacity));
        }
        if (typeof src.bgBlur === "number" && Number.isFinite(src.bgBlur)) {
          ui.bgBlur = Math.max(0, Math.min(24, Math.round(src.bgBlur)));
        }
        if (src.customCss !== undefined) {
          const safeCss = sanitizeCss(src.customCss);
          if (safeCss !== null && safeCss.trim().length > 0) result.customCss = safeCss;
        }
        if (typeof src.appShortcutsEnabled === "boolean") {
          ui.appShortcutsEnabled = src.appShortcutsEnabled;
        }
        if (src.appShortcuts && typeof src.appShortcuts === "object" && !Array.isArray(src.appShortcuts)) {
          const validIds = new Set(APP_SHORTCUT_ACTIONS.map((a) => a.id));
          const sc = {};
          for (const [k, v] of Object.entries(src.appShortcuts)) {
            if (!validIds.has(k) || typeof v !== "string") continue;
            const norm = normalizeAppShortcutKey(v);
            if (norm !== null) sc[k] = norm;
          }
          if (Object.keys(sc).length > 0) ui.appShortcuts = sc;
        }
        if (Object.keys(ui).length > 0) result.uiSettings = ui;
      }

      if (isValidBridgePort(raw.bridgePort)) {
        result.bridgePort = raw.bridgePort;
      }

      if (!result.uiSettings && result.customCss === null && !result.bridgeSettings && result.bridgePort === null) return null;
      return result;
    }

    function closePreview() {
      pendingImport = null;
      previewBox.style.display = "none";
      fileInput.value = "";
    }

    btnExport.addEventListener("click", async () => {
      const s = loadSettings();
      const uiSettings = {
        themeEnabled: Boolean(s.themeEnabled),
        preset: Object.prototype.hasOwnProperty.call(PRESETS, s.preset) ? s.preset : "default",
        accentMode: s.accentMode === "pink" ? "pink" : "skyblue",
        uiLang: s.uiLang === "auto" || EXTENSION_LANGS.includes(s.uiLang) ? s.uiLang : "auto",
        bgImageUrl: sanitizeBgUrl(s.bgImageUrl) ?? "",
        bgOpacity: typeof s.bgOpacity === "number" && Number.isFinite(s.bgOpacity) ? s.bgOpacity : DEFAULT_SETTINGS.bgOpacity,
        bgBlur: typeof s.bgBlur === "number" && Number.isFinite(s.bgBlur) ? s.bgBlur : DEFAULT_SETTINGS.bgBlur,
        customCss: sanitizeCss(s.customCss) ?? "",
        appShortcutsEnabled: Boolean(_shortcutState.appShortcutsEnabled),
        appShortcuts: mergeAppShortcutBindings(_shortcutState.appShortcutBindings),
      };

      let bridgeSettings = null;
      try {
        const r = await _bridgeFetch(`${BRIDGE_URL}/api/config`);
        if (r.ok) bridgeSettings = pickBridgeSettings(await r.json());
      } catch {
        // Offline: export UI settings and port only.
      }

      const payload = {
        schema: EXT_IO_SCHEMA,
        version: 1,
        exportedAt: new Date().toISOString(),
        uiSettings,
        ...(bridgeSettings ? { bridgeSettings } : {}),
        bridgePort: getBridgePort(),
      };

      const now = new Date();
      const pad = (n) => String(n).padStart(2, "0");
      const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `konoasset-plus-ext-settings-${stamp}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);

      const msg = extensionText(bridgeSettings ? "extSettingsIoExportOk" : "extSettingsIoExportOffline");
      setIoStatus(msg, bridgeSettings ? "ok" : "warn");
      showKpToast(msg, bridgeSettings ? "ok" : "warn");
    });

    btnImport.addEventListener("click", () => {
      fileInput.value = "";
      fileInput.click();
    });

    fileInput.addEventListener("change", async () => {
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      if (file.size > EXT_IO_MAX_BYTES) {
        const errMsg = extensionText("extSettingsIoErrSize");
        setIoStatus(errMsg, "error");
        showKpToast(errMsg, "error");
        fileInput.value = "";
        return;
      }
      try {
        const text = (await file.text()).replace(/^\uFEFF/, "");
        const parsed = parseImportPayload(safeJsonParse(text));
        if (!parsed) {
          const errMsg = extensionText("extSettingsIoErrFormat");
          setIoStatus(errMsg, "error");
          showKpToast(errMsg, "error");
          fileInput.value = "";
          return;
        }
        pendingImport = parsed;
        if (previewHead) {
          previewHead.textContent = extensionText("extSettingsIoPreviewHead", {
            date: parsed.exportedAt ? parsed.exportedAt.replace("T", " ").slice(0, 19) : "-",
          });
        }
        if (rowUi && chkUi && lblUi) {
          const hasUi = Boolean(parsed.uiSettings);
          rowUi.style.display = hasUi ? "flex" : "none";
          chkUi.checked = hasUi;
          lblUi.textContent = extensionText("extSettingsIoOptUi");
        }
        if (rowCss && chkCss && lblCss) {
          const hasCss = typeof parsed.customCss === "string" && parsed.customCss.length > 0;
          rowCss.style.display = hasCss ? "flex" : "none";
          chkCss.checked = false;
          lblCss.textContent = hasCss ? extensionText("extSettingsIoOptCss") : "";
          if (warnCss) warnCss.textContent = hasCss ? extensionText("extSettingsIoWarnCss") : "";
        }
        if (rowBridge && chkBridge && lblBridge) {
          const hasBr = Boolean(parsed.bridgeSettings);
          rowBridge.style.display = hasBr ? "flex" : "none";
          chkBridge.checked = hasBr;
          lblBridge.textContent = extensionText("extSettingsIoOptBridge");
        }
        if (rowPort && chkPort && lblPort) {
          const hasPort = parsed.bridgePort !== null;
          rowPort.style.display = hasPort ? "flex" : "none";
          chkPort.checked = false;
          lblPort.textContent = hasPort
            ? extensionText("extSettingsIoOptPort", { port: parsed.bridgePort })
            : "";
        }
        if (previewDetails) {
          const lines = [];
          if (parsed.uiSettings) {
            lines.push(`UI: ${Object.keys(parsed.uiSettings).join(", ")}`);
          }
          if (typeof parsed.customCss === "string" && parsed.customCss.length > 0) {
            lines.push(`Custom CSS: ${parsed.customCss.length} chars (opt-in)`);
          }
          if (parsed.bridgeSettings) {
            lines.push(`Bridge: ${Object.keys(parsed.bridgeSettings).join(", ")}`);
          }
          if (parsed.bridgePort !== null) {
            lines.push(`Port: ${parsed.bridgePort}`);
          }
          previewDetails.textContent = lines.join("\n");
        }
        previewBox.style.display = "block";
        setIoStatus("", "muted");
      } catch {
        const errMsg = extensionText("extSettingsIoErrFormat");
        setIoStatus(errMsg, "error");
        showKpToast(errMsg, "error");
        fileInput.value = "";
      }
    });

    btnCancel.addEventListener("click", closePreview);

    btnApply.addEventListener("click", async () => {
      if (!pendingImport) return;
      const applyUi = Boolean(chkUi && chkUi.checked && pendingImport.uiSettings);
      const applyCss = Boolean(chkCss && chkCss.checked && typeof pendingImport.customCss === "string" && pendingImport.customCss.length > 0);
      const applyBridge = Boolean(chkBridge && chkBridge.checked && pendingImport.bridgeSettings);
      const applyPort = Boolean(chkPort && chkPort.checked && pendingImport.bridgePort !== null);
      if (!applyUi && !applyCss && !applyBridge && !applyPort) {
        const msg = extensionText("extSettingsIoNoSelection");
        setIoStatus(msg, "warn");
        showKpToast(msg, "warn");
        return;
      }

      btnApply.disabled = true;
      let partialSkipped = false;
      try {
        if (applyUi || applyCss) {
          const merged = Object.assign({}, loadSettings());
          if (applyUi) {
            const ui = pendingImport.uiSettings;
            for (const k of ["themeEnabled", "preset", "accentMode", "uiLang", "bgImageUrl", "bgOpacity", "bgBlur"]) {
              if (Object.prototype.hasOwnProperty.call(ui, k) && ui[k] !== undefined) merged[k] = ui[k];
            }
          }
          if (applyCss) {
            const safeCss = sanitizeCss(pendingImport.customCss);
            if (safeCss !== null) merged.customCss = safeCss;
          }
          const next = sanitizeUiSettings(merged);
          if (saveSettings(next)) {
            syncInputs(next);
            applyTheme(next);
            updateThemeBadge(next);
            applyExtensionLanguage(next);
            publishLanguages(next);
          }
          if (applyUi && (pendingImport.uiSettings.appShortcutsEnabled !== undefined || pendingImport.uiSettings.appShortcuts)) {
            await saveShortcutCfg(
              {
                ...(pendingImport.uiSettings.appShortcutsEnabled !== undefined ? { appShortcutsEnabled: pendingImport.uiSettings.appShortcutsEnabled } : {}),
                ...(pendingImport.uiSettings.appShortcuts ? { appShortcutBindings: pendingImport.uiSettings.appShortcuts } : {}),
              },
              { localOnlyFallback: true }
            );
          }
        }

        if (applyBridge) {
          try {
            const r = await _bridgeFetch(`${BRIDGE_URL}/api/config`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(pendingImport.bridgeSettings),
            });
            if (!r.ok) partialSkipped = true;
          } catch {
            partialSkipped = true;
          }
        }

        if (applyPort && pendingImport.bridgePort !== getBridgePort()) {
          const ipc = getBridgeIpc();
          if (ipc && typeof ipc.setPort === "function") {
            try {
              const res = await ipc.setPort(pendingImport.bridgePort);
              if (!res || !res.ok) partialSkipped = true;
            } catch {
              partialSkipped = true;
            }
          } else {
            partialSkipped = true;
          }
        }

        await refreshBridgeStatus();
        const msg = extensionText(partialSkipped ? "extSettingsIoApplyPartial" : "extSettingsIoApplyOk");
        setIoStatus(msg, partialSkipped ? "warn" : "ok");
        showKpToast(msg, partialSkipped ? "warn" : "ok");
        closePreview();
      } finally {
        btnApply.disabled = false;
      }
    });
  }

  // plus/settings/updater.js
  function bindUpdater() {
    if (window.__kpPlusUpdaterBound) return;
    const cardEl = document.getElementById("kp-plus-updater-card");
    const modeSelect = document.getElementById("kp-plus-updater-mode");
    const checkBtn = document.getElementById("kp-plus-updater-check");
    const statusEl = document.getElementById("kp-plus-updater-status");
    if (!modeSelect || !checkBtn || !statusEl) return;
    window.__kpPlusUpdaterBound = true;

    let busy = false;
    let updaterConfigured = false;
    let lastStatusState = null;

    function toModeValue(autoUpdate, updateChannel) {
      if (autoUpdate === false) return "Disabled";
      return updateChannel === "PreRelease" ? "PreRelease" : "Stable";
    }

    function updateCheckButtonState() {
      if (cardEl) {
        cardEl.dataset.updaterConfigured = updaterConfigured ? "true" : "false";
      }
      if (!updaterConfigured) {
        modeSelect.value = "Disabled";
        modeSelect.disabled = true;
        checkBtn.disabled = true;
        return;
      }
      modeSelect.disabled = busy;
      checkBtn.disabled = busy || modeSelect.value === "Disabled";
    }

    function renderStatus(lang = getActiveUiLang()) {
      if (!lastStatusState) {
        statusEl.textContent = "";
        statusEl.style.display = "none";
        statusEl.style.color = "";
        return;
      }
      const { key, vars, tone } = lastStatusState;
      statusEl.textContent = extensionText(key, lang, vars || null);
      statusEl.style.display = "inline";
      statusEl.style.color =
        tone === "error" ? "#dc2626" :
        tone === "warn" ? "#d97706" :
        tone === "ok" ? "#059669" : "";
    }

    function setStatus(key, vars, tone) {
      lastStatusState = key ? { key, vars: vars || null, tone: tone || "muted" } : null;
      renderStatus();
    }

    window.__kpRenderPlusUpdaterStatus = renderStatus;
    updateCheckButtonState();

    async function syncUpdaterStatus() {
      const ipc = window.__KAP_UPDATER_IPC__;
      if (!ipc || typeof ipc.getStatus !== "function") {
        updaterConfigured = false;
        setStatus("plusUpdaterNotConfigured", { current: "" }, "warn");
        updateCheckButtonState();
        return;
      }
      try {
        const st = await ipc.getStatus();
        updaterConfigured = Boolean(st && st.configured);
        const nextMode = updaterConfigured ? toModeValue(st?.autoUpdate, st?.updateChannel) : "Disabled";
        if (modeSelect.value !== nextMode) {
          modeSelect.value = nextMode;
        }
        if (!updaterConfigured) {
          setStatus("plusUpdaterNotConfigured", { current: st?.currentVersion || "" }, "warn");
        } else if (st && st.updateAvailable && st.availableVersion) {
          setStatus("plusUpdaterUpdateAvailable", { current: st.currentVersion || "", latest: st.availableVersion }, "ok");
        } else if (nextMode === "Disabled") {
          setStatus("plusUpdaterDisabled", null, "muted");
        }
      } catch {
        // Keep existing UI state on transient startup race
      } finally {
        updateCheckButtonState();
      }
    }

    modeSelect.addEventListener("change", async () => {
      if (!updaterConfigured) {
        updateCheckButtonState();
        return;
      }
      const nextMode = modeSelect.value;
      if (nextMode !== "Stable" && nextMode !== "PreRelease" && nextMode !== "Disabled") return;
      const ipc = window.__KAP_UPDATER_IPC__;
      if (!ipc || typeof ipc.setMode !== "function") {
        setStatus("plusUpdaterUnavailable", null, "error");
        return;
      }
      busy = true;
      updateCheckButtonState();
      try {
        const st = await ipc.setMode(nextMode);
        updaterConfigured = Boolean(st && st.configured);
        if (!updaterConfigured) {
          setStatus("plusUpdaterNotConfigured", { current: st?.currentVersion || "" }, "warn");
        } else if (nextMode === "Disabled") {
          setStatus("plusUpdaterDisabled", null, "muted");
        } else if (lastStatusState?.key === "plusUpdaterDisabled") {
          setStatus(null, null, "muted");
        }
      } catch (err) {
        setStatus("plusUpdaterError", { error: String(err?.message || err) }, "error");
        await syncUpdaterStatus();
      } finally {
        busy = false;
        updateCheckButtonState();
      }
    });

    checkBtn.addEventListener("click", async () => {
      if (busy || !updaterConfigured) return;
      const ipc = window.__KAP_UPDATER_IPC__;
      if (!ipc || typeof ipc.checkNow !== "function") {
        setStatus("plusUpdaterUnavailable", null, "error");
        return;
      }
      busy = true;
      updateCheckButtonState();
      setStatus("plusUpdaterChecking", null, "muted");
      try {
        const res = await ipc.checkNow();
        if (!res || typeof res !== "object") {
          setStatus("plusUpdaterError", { error: "Invalid response" }, "error");
        } else if (res.status === "upToDate") {
          setStatus("plusUpdaterUpToDate", { current: res.currentVersion || "" }, "ok");
        } else if (res.status === "updateAvailable") {
          setStatus("plusUpdaterUpdateAvailable", { current: res.currentVersion || "", latest: res.latestVersion || "" }, "ok");
        } else if (res.status === "notConfigured") {
          updaterConfigured = false;
          setStatus("plusUpdaterNotConfigured", { current: res.currentVersion || "" }, "warn");
        } else if (res.status === "disabled") {
          setStatus("plusUpdaterDisabled", null, "muted");
        } else if (res.status === "alreadyChecking") {
          setStatus("plusUpdaterAlreadyChecking", null, "muted");
        } else {
          setStatus("plusUpdaterError", { error: res.message || "Unknown error" }, "error");
        }
      } catch (err) {
        setStatus("plusUpdaterError", { error: String(err?.message || err) }, "error");
      } finally {
        busy = false;
        updateCheckButtonState();
      }
    });

    window.addEventListener("kap:updater-pref-changed", (ev) => {
      const detail = ev?.detail;
      if (!detail || typeof detail !== "object") return;
      const nextMode = updaterConfigured ? toModeValue(detail.autoUpdate, detail.updateChannel) : "Disabled";
      if (modeSelect.value !== nextMode) {
        modeSelect.value = nextMode;
      }
      if (updaterConfigured && nextMode === "Disabled") {
        setStatus("plusUpdaterDisabled", null, "muted");
      } else if (lastStatusState?.key === "plusUpdaterDisabled" && nextMode !== "Disabled") {
        setStatus(null, null, "muted");
      }
      updateCheckButtonState();
    });

    void syncUpdaterStatus();
    setTimeout(() => { void syncUpdaterStatus(); }, 800);
  }

  // plus/settings/tray.js
  function bindTraySettings() {
    if (window.__kpTraySettingsBound) return;
    const closeToggle = document.getElementById("kp-tg-tray-close");
    const startMinToggle = document.getElementById("kp-tg-tray-start-min");
    const winStartupToggle = document.getElementById("kp-tg-tray-win-startup");
    const feedbackEl = document.getElementById("kp-tray-status-feedback");
    if (!closeToggle || !startMinToggle || !winStartupToggle || !feedbackEl) return;
    window.__kpTraySettingsBound = true;

    let busy = false;
    let supported = false;
    let currentState = {
      minimizeToTray: false,
      startMinimized: false,
      launchOnWindowsStartup: false,
    };
    let lastStatus = null;

    function renderStatus(lang = getActiveUiLang()) {
      if (!lastStatus) {
        feedbackEl.textContent = "";
        feedbackEl.style.display = "none";
        feedbackEl.style.color = "";
        return;
      }
      feedbackEl.textContent = extensionText(lastStatus.key, lang, lastStatus.vars || null);
      feedbackEl.style.display = "block";
      feedbackEl.style.color =
        lastStatus.tone === "error" ? "#dc2626" :
        lastStatus.tone === "warn" ? "#d97706" :
        lastStatus.tone === "ok" ? "#059669" : "";
    }

    function setStatus(key, vars, tone) {
      lastStatus = key ? { key, vars: vars || null, tone: tone || "muted" } : null;
      renderStatus();
    }

    function syncControls() {
      const disabled = busy || !supported;
      closeToggle.checked = Boolean(currentState.minimizeToTray);
      startMinToggle.checked = Boolean(currentState.startMinimized);
      winStartupToggle.checked = Boolean(currentState.launchOnWindowsStartup);
      closeToggle.disabled = disabled;
      startMinToggle.disabled = disabled;
      winStartupToggle.disabled = disabled;
    }

    window.__kpRenderTrayStatus = renderStatus;

    async function syncTraySettings() {
      const ipc = getBridgeIpc();
      if (!ipc || typeof ipc.getTraySettings !== "function") {
        supported = false;
        setStatus("trayUnsupported", null, "warn");
        syncControls();
        return;
      }
      try {
        const st = await ipc.getTraySettings();
        supported = Boolean(st && st.supported);
        currentState = {
          minimizeToTray: Boolean(st?.minimizeToTray),
          startMinimized: Boolean(st?.startMinimized),
          launchOnWindowsStartup: Boolean(st?.launchOnWindowsStartup),
        };
        if (!supported) {
          setStatus("trayUnsupported", null, "warn");
        } else if (lastStatus?.key === "trayUnsupported") {
          setStatus(null, null, "muted");
        }
      } catch {
        // Ignore transient startup race
      } finally {
        syncControls();
      }
    }

    window.__kpSyncTraySettings = syncTraySettings;

    async function handleToggleChange() {
      if (busy || !supported) {
        syncControls();
        return;
      }
      const ipc = getBridgeIpc();
      if (!ipc || typeof ipc.setTraySettings !== "function") {
        supported = false;
        setStatus("trayUnsupported", null, "warn");
        syncControls();
        return;
      }
      const next = {
        minimizeToTray: Boolean(closeToggle.checked),
        startMinimized: Boolean(startMinToggle.checked),
        launchOnWindowsStartup: Boolean(winStartupToggle.checked),
      };
      busy = true;
      syncControls();
      try {
        const applied = await ipc.setTraySettings(next);
        supported = Boolean(applied && applied.supported);
        currentState = {
          minimizeToTray: Boolean(applied?.minimizeToTray),
          startMinimized: Boolean(applied?.startMinimized),
          launchOnWindowsStartup: Boolean(applied?.launchOnWindowsStartup),
        };
        setStatus("traySaved", null, "ok");
      } catch (err) {
        setStatus("trayError", { error: String(err?.message || err) }, "error");
        await syncTraySettings();
      } finally {
        busy = false;
        syncControls();
      }
    }

    closeToggle.addEventListener("change", () => { void handleToggleChange(); });
    startMinToggle.addEventListener("change", () => { void handleToggleChange(); });
    winStartupToggle.addEventListener("change", () => { void handleToggleChange(); });

    syncControls();
    void syncTraySettings();
  }

  // plus/ui/sidebar.js
  function injectSettingsMenuItem() {
    if (document.getElementById("kp-settings-nav-btn")) return;
    const found = findSidebarAnchor();
    if (!found) return;
    const { anchor, statBtn, fallback } = found;

    let gapPx = 12;
    if (statBtn && !fallback) {
      const diff = Math.round(anchor.getBoundingClientRect().top - statBtn.getBoundingClientRect().bottom);
      if (diff >= 4 && diff <= 40) gapPx = diff;
    }

    const btn = document.createElement("button");
    btn.id = "kp-settings-nav-btn";
    btn.type = "button";
    btn.className = fallback ? "kp-btn" : anchor.className;
    btn.style.marginTop = fallback ? "8px" : `${gapPx}px`;
    btn.innerHTML = `
      <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24"
           fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"
           stroke-linejoin="round" style="flex-shrink:0;">
        <circle cx="12" cy="12" r="3"></circle>
        <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"></path>
      </svg>
      <span data-kp-label="nav"></span>
    `;
    const navLabelSpan = btn.querySelector('[data-kp-label="nav"]');
    if (navLabelSpan) navLabelSpan.textContent = extensionText("nav");
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      openExtensionsModal("settings");
    });

    const pluginBtn = document.createElement("button");
    pluginBtn.id = "kp-plugins-nav-btn";
    pluginBtn.type = "button";
    pluginBtn.className = fallback ? "kp-btn" : anchor.className;
    pluginBtn.style.marginTop = fallback ? "6px" : `${Math.max(4, gapPx - 2)}px`;
    pluginBtn.innerHTML = `
      <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24"
           fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"
           stroke-linejoin="round" style="flex-shrink:0;">
        <path d="M19.439 7.85c-.049.322.059.648.289.878l1.568 1.568c.47.47.706 1.087.706 1.704s-.235 1.233-.706 1.704l-1.611 1.611a.98.98 0 0 1-.837.276c-.47-.07-.802-.48-.968-.925a2.501 2.501 0 1 0-3.214 3.214c.446.166.855.497.925.968a.979.979 0 0 1-.276.837l-1.61 1.61a2.404 2.404 0 0 1-1.705.707 2.402 2.402 0 0 1-1.704-.706l-1.568-1.568a1.026 1.026 0 0 0-.877-.29c-.493.074-.84.504-1.02.968a2.5 2.5 0 1 1-3.237-3.237c.464-.18.894-.527.967-1.02a1.026 1.026 0 0 0-.289-.877l-1.568-1.568A2.402 2.402 0 0 1 1.998 12c0-.617.236-1.234.706-1.704L4.23 8.77c.24-.24.581-.353.917-.303.515.077.877.528 1.073 1.01a2.5 2.5 0 1 0 3.259-3.259c-.482-.196-.933-.558-1.01-1.073-.05-.336.062-.676.303-.917l1.525-1.525A2.402 2.402 0 0 1 12 1.998c.617 0 1.234.236 1.704.706l1.568 1.568c.23.23.556.338.877.29.493-.074.84-.504 1.02-.968a2.5 2.5 0 1 1 3.237 3.237c-.464.18-.894.527-.967 1.02Z"></path>
      </svg>
      <span data-kp-label="pluginNav"></span>
    `;
    const pluginNavSpan = pluginBtn.querySelector('[data-kp-label="pluginNav"]');
    if (pluginNavSpan) pluginNavSpan.textContent = kpPluginT("plugin.navLabel");
    pluginBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      openPluginsView();
    });

    const pluginSection = document.createElement("div");
    pluginSection.id = "kp-sidebar-plugins-section";
    pluginSection.className = "kp-sidebar-plugins-section";
    pluginSection.style.display = "none";
    pluginSection.innerHTML = `
      <div id="kp-sidebar-plugins-heading" class="kp-sidebar-plugins-heading" data-kp-label="sidebarHeading"></div>
      <div id="kp-sidebar-plugins-list" class="kp-sidebar-plugins-list"></div>
    `;
    const sidebarHeading = pluginSection.querySelector("#kp-sidebar-plugins-heading");
    if (sidebarHeading) sidebarHeading.textContent = kpPluginT("plugin.sidebarHeading");

    if (fallback) {
      anchor.appendChild(btn);
      anchor.appendChild(pluginBtn);
      anchor.appendChild(pluginSection);
    } else {
      const parent = anchor.parentElement;
      if (parent && parent.children.length === 1 && parent.parentElement) {
        const wrap = document.createElement(parent.tagName.toLowerCase());
        wrap.className = parent.className;
        btn.style.marginTop = "0";
        wrap.appendChild(btn);
        const wrapP = document.createElement(parent.tagName.toLowerCase());
        wrapP.className = parent.className;
        pluginBtn.style.marginTop = "0";
        wrapP.appendChild(pluginBtn);
        parent.insertAdjacentElement("afterend", wrap);
        wrap.insertAdjacentElement("afterend", wrapP);
        wrapP.insertAdjacentElement("afterend", pluginSection);
      } else {
        anchor.insertAdjacentElement("afterend", btn);
        btn.insertAdjacentElement("afterend", pluginBtn);
        pluginBtn.insertAdjacentElement("afterend", pluginSection);
      }
    }

    const sidebar = findPreferenceSidebar();
    if (sidebar && typeof ResizeObserver !== "undefined") {
      if (_sidebarResizeObserver) _sidebarResizeObserver.disconnect();
      _sidebarResizeObserver = new ResizeObserver(() => syncEmbeddedLayout());
      _sidebarResizeObserver.observe(sidebar);
    }
    syncEmbeddedLayout();
    renderSidebarPluginItems();
    updateNavActiveStyles();
    if (_bridgeOnline && !_latestPlugins.length) {
      loadEnabledPlugins().catch(() => { /* Offline: keep hidden until bridge connects */ });
    }
  }

  function observeUI() {
    // L-02: Single debounced MutationObserver with retained handles and pagehide cleanup
    let timer = null;
    let themeRafId = null;
    let domObserver = null;
    let themeObserver = null;
    const onMutate = () => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        injectSettingsMenuItem();
        applyBrandElements();
      }, 250);
    };
    const root = document.getElementById("root");
    if (root) {
      domObserver = new MutationObserver(records => {
        if (_activePlusView && records.some(r => r.removedNodes.length > 0) && !document.querySelector("[data-preference-tab]")) {
          closePlusViews();
        }
        if (timer || document.getElementById("kp-settings-nav-btn")) return;
        for (const record of records) {
          for (const node of record.addedNodes) {
            if (node.nodeType === 1 && (node.matches("[data-preference-tab]") || node.querySelector("[data-preference-tab]"))) {
              onMutate();
              return;
            }
          }
        }
      });
      domObserver.observe(root, {childList:true, subtree:true});
    }

    // Dedicated rAF-debounced attribute observer for dark/light mode changes
    themeObserver = new MutationObserver(() => {
      if (themeRafId !== null) return;
      themeRafId = requestAnimationFrame(() => {
        themeRafId = null;
        syncThemeToBridge(loadSettings());
      });
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-theme"],
    });

    window.addEventListener("pagehide", () => {
      if (domObserver) { domObserver.disconnect(); domObserver = null; }
      if (themeObserver) { themeObserver.disconnect(); themeObserver = null; }
      if (timer) { clearTimeout(timer); timer = null; }
      if (themeRafId !== null) { cancelAnimationFrame(themeRafId); themeRafId = null; }
    }, { once: true });

    injectSettingsMenuItem();
    applyBrandElements();
    setTimeout(() => syncThemeToBridge(loadSettings()), 600);
  }

  // plus/ui/tutorial.js
  function openTutorial() {
    const prev = document.getElementById("kap-tutorial-modal");
    if (prev) {
      prev.querySelector("#kap-tut-next")?.focus({ preventScroll: true });
      return;
    }
    const previousFocus = document.activeElement;

    let step = 0;
    let highlightedEl = null;
    let highlightTimer, positionTimer, navigationTimer;

    const curSettings = loadSettings();
    let tutLang = resolveUiLang(curSettings);
    let dict = { ...(TUTORIAL_FALLBACK_LOCALES[tutLang] || TUTORIAL_FALLBACK_LOCALES.ja) };

    const isDark = document.documentElement.classList.contains("dark");
    const bg = isDark ? "#181a20" : "#ffffff";
    const fg = isDark ? "#f1f5f9" : "#0f172a";
    const muted = isDark ? "#94a3b8" : "#475569";
    const border = isDark ? "#334155" : "#e2e8f0";
    const primary = curSettings.themeEnabled && curSettings.accentMode === "skyblue" ? "#0ea5e9" : "#e11d48";

    const clearHighlight = () => {
      clearTimeout(highlightTimer);
      clearTimeout(positionTimer);
      clearTimeout(navigationTimer);
      highlightedEl = null;
    };

    const tr = (key, vars) => {
      let s = dict[key] || (TUTORIAL_FALLBACK_LOCALES.ja && TUTORIAL_FALLBACK_LOCALES.ja[key]) || key;
      if (vars) {
        for (const [k, v] of Object.entries(vars)) {
          s = s.replaceAll(`{${k}}`, String(v));
        }
      }
      return s.replaceAll("{port}", String(getBridgePort()));
    };

    const loadTutLocale = async (lang) => {
      const next = EXTENSION_LANGS.includes(lang) ? lang : "ja";
      tutLang = next;
      dict = { ...(TUTORIAL_FALLBACK_LOCALES[next] || TUTORIAL_FALLBACK_LOCALES.ja) };
      try {
        const res = await _bridgeFetch(`${BRIDGE_URL}/locales/${next}.json`);
        if (res.ok) {
          const remote = await res.json();
          if (!overlay.isConnected || tutLang !== next) return;
          for (const [k, v] of Object.entries(remote)) {
            if (k.startsWith("tut.")) dict[k] = v;
          }
        }
      } catch {
        // Offline fallback dictionary is already loaded
      }
    };

    const overlay = document.createElement("div");
    overlay.id = "kap-tutorial-modal";
    overlay.style.cssText = `
      position:fixed; inset:0; z-index:2147483647; pointer-events:none;
      display:flex; align-items:center; justify-content:center; padding:16px;
      font-family:inherit; background:transparent !important;
      backdrop-filter:none !important; -webkit-backdrop-filter:none !important;
    `;
    const maskCss = `position:fixed; background:rgba(15,23,42,0.44); backdrop-filter:blur(2px); -webkit-backdrop-filter:blur(2px); pointer-events:auto; transition:all 140ms ease;`;
    overlay.innerHTML = `
      <div id="kap-tut-mask-top" style="${maskCss} left:0; top:0; right:0; height:100vh;"></div>
      <div id="kap-tut-mask-bottom" style="${maskCss} left:0; top:100vh; right:0; height:0;"></div>
      <div id="kap-tut-mask-left" style="${maskCss} left:0; top:0; width:0; height:0;"></div>
      <div id="kap-tut-mask-right" style="${maskCss} left:0; top:0; width:0; height:0;"></div>
      <div id="kap-tut-spotlight-ring" style="position:fixed; display:none; pointer-events:none; border:2px solid ${primary}; border-radius:10px; box-shadow:0 0 0 3px rgba(14,165,233,0.22); transition:all 140ms ease;"></div>
      <div id="kap-tut-card" role="dialog" aria-modal="true" aria-labelledby="kap-tut-title" style="position:relative; z-index:2; pointer-events:auto; background:${bg};color:${fg};width:100%;max-width:460px;border-radius:14px;border:1px solid ${border};padding:20px 22px;box-shadow:0 20px 50px rgba(0,0,0,0.32);">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px;">
          <span id="kap-tut-step" style="font-size:11px;font-weight:600;color:${primary};"></span>
          <div style="display:flex;align-items:center;gap:8px;">
            <select id="kap-tut-lang" aria-label="Tutorial Language" style="font-size:11px;padding:3px 6px;border-radius:6px;border:1px solid ${border};background:${bg};color:${fg};">
              <option value="ja">日本語</option>
              <option value="en">English</option>
              <option value="ko">한국어</option>
              <option value="zh-CN">简体中文</option>
              <option value="zh-TW">繁體中文</option>
            </select>
            <button id="kap-tut-skip" style="padding:3px 8px;border-radius:6px;border:1px solid ${border};background:transparent;color:${muted};cursor:pointer;font-size:11px;"></button>
          </div>
        </div>
        <div id="kap-tut-title" style="font-size:15px;font-weight:600;margin-bottom:8px;"></div>
        <div id="kap-tut-body" style="font-size:13px;line-height:1.7;color:${muted};margin-bottom:14px;min-height:68px;"></div>
        <div id="kap-tut-ext-actions" style="display:none;flex-wrap:wrap;gap:6px;margin-bottom:16px;">
          <button type="button" id="kap-tut-ext-copy-url" style="padding:5px 10px;border-radius:7px;border:1px solid ${border};background:transparent;color:${fg};cursor:pointer;font-size:11.5px;"></button>
          <button type="button" id="kap-tut-ext-copy-path" style="padding:5px 10px;border-radius:7px;border:none;background:${primary};color:#fff;font-weight:600;cursor:pointer;font-size:11.5px;"></button>
          <button type="button" id="kap-tut-ext-open-folder" style="padding:5px 10px;border-radius:7px;border:1px solid ${border};background:transparent;color:${fg};cursor:pointer;font-size:11.5px;"></button>
          <button type="button" id="kap-tut-ext-open-guide" style="padding:5px 10px;border-radius:7px;border:1px solid ${border};background:transparent;color:${fg};cursor:pointer;font-size:11.5px;"></button>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <button id="kap-tut-prev" style="padding:7px 12px;border-radius:8px;border:1px solid ${border};background:transparent;color:${fg};cursor:pointer;font-size:12px;"></button>
          <button id="kap-tut-next" style="padding:7px 18px;border-radius:8px;border:none;background:${primary};color:#fff;font-weight:600;cursor:pointer;font-size:12px;"></button>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);

    const maskTop = overlay.querySelector("#kap-tut-mask-top");
    const maskBottom = overlay.querySelector("#kap-tut-mask-bottom");
    const maskLeft = overlay.querySelector("#kap-tut-mask-left");
    const maskRight = overlay.querySelector("#kap-tut-mask-right");
    const spotlightRing = overlay.querySelector("#kap-tut-spotlight-ring");

    const setFullMask = () => {
      maskTop.style.cssText = `${maskCss} left:0; top:0; width:100vw; height:100vh;`;
      maskBottom.style.cssText = `${maskCss} display:none;`;
      maskLeft.style.cssText = `${maskCss} display:none;`;
      maskRight.style.cssText = `${maskCss} display:none;`;
      spotlightRing.style.display = "none";
    };

    const setSpotlightRect = (el) => {
      if (!el?.isConnected || !el.getClientRects().length) {
        setFullMask();
        return;
      }
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) {
        setFullMask();
        return;
      }
      const pad = 8;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const left = Math.max(0, Math.floor(r.left - pad));
      const top = Math.max(0, Math.floor(r.top - pad));
      const right = Math.min(vw, Math.ceil(r.right + pad));
      const bottom = Math.min(vh, Math.ceil(r.bottom + pad));
      const holeW = Math.max(0, right - left);
      const holeH = Math.max(0, bottom - top);
      if (!holeW || !holeH) return setFullMask();

      maskTop.style.cssText = `${maskCss} left:0; top:0; width:${vw}px; height:${top}px;`;
      maskBottom.style.cssText = `${maskCss} left:0; top:${bottom}px; width:${vw}px; height:${Math.max(0, vh - bottom)}px;`;
      maskLeft.style.cssText = `${maskCss} left:0; top:${top}px; width:${left}px; height:${holeH}px;`;
      maskRight.style.cssText = `${maskCss} left:${right}px; top:${top}px; width:${Math.max(0, vw - right)}px; height:${holeH}px;`;

      spotlightRing.style.display = "block";
      spotlightRing.style.left = `${left}px`;
      spotlightRing.style.top = `${top}px`;
      spotlightRing.style.width = `${holeW}px`;
      spotlightRing.style.height = `${holeH}px`;
    };

    const updateSpotlightPosition = () => {
      if (highlightedEl) {
        setSpotlightRect(highlightedEl);
      }
    };

    const onKeyDown = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeTutorial();
      } else if (e.key === "Tab") {
        const controls = [...overlay.querySelectorAll("select, button:not(:disabled)")];
        const index = controls.indexOf(document.activeElement);
        if (index < 0 || (e.shiftKey ? index === 0 : index === controls.length - 1)) {
          e.preventDefault();
          controls[e.shiftKey ? controls.length - 1 : 0].focus();
        }
      }
    };
    const closeTutorial = () => {
      clearHighlight();
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", updateSpotlightPosition);
      window.removeEventListener("scroll", updateSpotlightPosition, true);
      overlay.remove();
      if (previousFocus?.isConnected) previousFocus.focus?.({ preventScroll: true });
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", updateSpotlightPosition);
    window.addEventListener("scroll", updateSpotlightPosition, true);
    for (const m of [maskTop, maskBottom, maskLeft, maskRight]) {
      m.addEventListener("click", closeTutorial);
    }

    const navigateStep = (cfg) => {
      clearHighlight();
      if (cfg.modalTab && modalEl) {
        openExtensionsModal(cfg.modalTab);
      }
      if (cfg.highlight) {
        highlightTimer = setTimeout(() => {
          const rawEl = document.querySelector(cfg.highlight);
          const el = (rawEl && cfg.expandTo && rawEl.closest(cfg.expandTo)) || rawEl;
          if (el?.getClientRects().length) {
            el.scrollIntoView({ behavior: "smooth", block: "center" });
            highlightedEl = el;
            setSpotlightRect(el);
            positionTimer = setTimeout(updateSpotlightPosition, 220);
          } else {
            setFullMask();
          }
        }, 120);
      } else {
        setFullMask();
      }
      if (cfg.dash) {
        const f = document.getElementById("kp-iframe");
        if (f && f.contentWindow) {
          const sendNav = () => {
            try {
              postMessageToBridgeIframe(f, {
                type: "kap-tutorial-navigate",
                group: cfg.dash.group,
                tab: cfg.dash.tab,
                highlight: cfg.dash.highlight,
              });
            } catch {
              // Ignore offline iframe errors
            }
          };
          navigationTimer = setTimeout(sendNav, 250);
        }
      }
    };

    const render = (navigate = true) => {
      if (!overlay.isConnected) return;
      const cfg = TUTORIAL_STEPS[step];
      const langSel = overlay.querySelector("#kap-tut-lang");
      if (langSel) langSel.value = tutLang;
      overlay.querySelector("#kap-tut-step").textContent = tr("tut.stepLabel", {
        current: step + 1,
        total: TUTORIAL_STEPS.length,
      });
      overlay.querySelector("#kap-tut-title").textContent = tr(`tut.${cfg.key}.title`);
      overlay.querySelector("#kap-tut-body").textContent = tr(`tut.${cfg.key}.body`);
      const extActions = overlay.querySelector("#kap-tut-ext-actions");
      if (extActions) {
        extActions.style.display = cfg.key === "s5" ? "flex" : "none";
        if (cfg.key === "s5") {
          overlay.querySelector("#kap-tut-ext-copy-url").textContent = extensionText("browserExtCopyUrl", tutLang);
          overlay.querySelector("#kap-tut-ext-copy-path").textContent = extensionText("browserExtCopyPath", tutLang);
          overlay.querySelector("#kap-tut-ext-open-folder").textContent = extensionText("browserExtOpenFolder", tutLang);
          overlay.querySelector("#kap-tut-ext-open-guide").textContent = extensionText("browserExtOpenGuide", tutLang);
        }
      }
      overlay.querySelector("#kap-tut-skip").textContent = tr("tut.skip");
      const prevBtn = overlay.querySelector("#kap-tut-prev");
      prevBtn.textContent = tr("tut.prev");
      prevBtn.disabled = step === 0;
      prevBtn.style.opacity = step === 0 ? "0.4" : "1";
      overlay.querySelector("#kap-tut-next").textContent =
        step === TUTORIAL_STEPS.length - 1 ? tr("tut.done") : tr("tut.next");

      // Anchor card to bottom-right when navigating behind modal/dashboard, centered on Step 1
      if (cfg.modalTab) {
        overlay.style.alignItems = "flex-end";
        overlay.style.justifyContent = "flex-end";
      } else {
        overlay.style.alignItems = "center";
        overlay.style.justifyContent = "center";
      }
      if (navigate) navigateStep(cfg);
    };

    overlay.querySelector("#kap-tut-lang").addEventListener("change", async (e) => {
      const nextLang = e.target.value;
      changeLanguage(nextLang);
      if (loadSettings().uiLang !== nextLang) {
        e.target.value = tutLang;
        return;
      }
      await loadTutLocale(nextLang);
      render(false);
    });

    overlay.querySelector("#kap-tut-ext-copy-url")?.addEventListener("click", () => handleCopyExtensionsUrl(tutLang));
    overlay.querySelector("#kap-tut-ext-copy-path")?.addEventListener("click", () => handleCopyExtensionPath(tutLang));
    overlay.querySelector("#kap-tut-ext-open-folder")?.addEventListener("click", () => handleOpenExtensionFolder(tutLang));
    overlay.querySelector("#kap-tut-ext-open-guide")?.addEventListener("click", () => handleOpenExtensionGuide(tutLang));

    overlay.querySelector("#kap-tut-skip").onclick = closeTutorial;
    overlay.querySelector("#kap-tut-prev").onclick = () => {
      if (step > 0) {
        step--;
        render();
      }
    };
    overlay.querySelector("#kap-tut-next").onclick = () => {
      if (step < TUTORIAL_STEPS.length - 1) {
        step++;
        render();
      } else {
        const cur = loadSettings();
        cur.onboardingDone = true;
        saveSettings(cur);
        closeTutorial();
      }
    };

    render();
    overlay.querySelector("#kap-tut-next").focus({ preventScroll: true });
    loadTutLocale(tutLang).then(() => render(false));
  }
  window.openKonoAssetsPlusTutorial = openTutorial;

  // plus/ui/extensions.js
  function renderExtensionSetupCard(info, lang = getActiveUiLang()) {
    const badge = document.getElementById("kp-st-browser-ext");
    const pathEl = document.getElementById("kp-ext-dir-path");
    const warnEl = document.getElementById("kp-ext-manifest-warn");
    const btnCopyPath = document.getElementById("kp-ext-copy-path");
    const btnOpenFolder = document.getElementById("kp-ext-open-folder");
    const btnOpenGuide = document.getElementById("kp-ext-open-guide");
    const btnSyncRestart = document.getElementById("kp-ext-sync-restart");
    const btnSaveIds = document.getElementById("kp-ext-save-ids");
    const btnCopyToken = document.getElementById("kp-ext-copy-token");
    if (!badge && !pathEl) return;

    if (!info || !info.ok) {
      if (badge) {
        badge.className = "kp-pill muted";
        badge.textContent = extensionText("offline", lang);
      }
      if (pathEl) pathEl.textContent = extensionText("browserExtPathLoading", lang);
      if (warnEl) warnEl.style.display = "none";
      if (btnCopyPath) btnCopyPath.disabled = true;
      if (btnOpenFolder) btnOpenFolder.disabled = true;
      if (btnOpenGuide) btnOpenGuide.disabled = true;
      if (btnSyncRestart) btnSyncRestart.disabled = true;
      if (btnSaveIds) btnSaveIds.disabled = true;
      if (btnCopyToken) btnCopyToken.disabled = true;
      return;
    }

    const extState = info.browserExtension || {};
    if (badge) {
      if (extState.connected) {
        badge.className = "kp-pill ok";
        badge.textContent = extState.version
          ? extensionText("browserExtConnectedVer", lang, { version: extState.version })
          : extensionText("browserExtConnected", lang);
      } else {
        badge.className = "kp-pill warn";
        badge.textContent = extensionText("browserExtWaiting", lang);
      }
    }
    const manifestOk = Boolean(info.manifestExists);
    if (pathEl) {
      pathEl.textContent = info.extensionDir || extensionText("browserExtPathLoading", lang);
    }
    if (warnEl) {
      warnEl.style.display = manifestOk ? "none" : "block";
      if (!manifestOk) warnEl.textContent = extensionText("browserExtPathMissing", lang);
    }
    if (btnCopyPath) btnCopyPath.disabled = !info.extensionDir;
    if (btnOpenFolder) btnOpenFolder.disabled = !manifestOk;
    if (btnOpenGuide) btnOpenGuide.disabled = !info.guideAvailable;
    if (btnSyncRestart) btnSyncRestart.disabled = false;
    if (btnSaveIds) btnSaveIds.disabled = false;
    if (btnCopyToken) btnCopyToken.disabled = false;
  }

  let _latestAllowedExtensionIdCount = null;

  function renderAllowedExtensionIdsStatus(lang = getActiveUiLang()) {
    const status = document.getElementById("kp-ext-pairing-status");
    if (!status || _latestAllowedExtensionIdCount === null) return;
    status.textContent = _latestAllowedExtensionIdCount > 0
      ? extensionText("browserExtPairingCount", lang, { count: _latestAllowedExtensionIdCount })
      : extensionText("browserExtPairingEmpty", lang);
  }

  async function refreshAllowedExtensionIds(lang = getActiveUiLang()) {
    const input = document.getElementById("kp-ext-allowed-ids");
    if (!input) return;
    try {
      const res = await _bridgeFetch(`${BRIDGE_URL}/api/config`, {
        signal: AbortSignal.timeout(4000),
      });
      if (!res.ok) return;
      const cfg = await res.json();
      const ids = Array.isArray(cfg?.allowed_extension_ids) ? cfg.allowed_extension_ids : [];
      if (document.activeElement !== input) {
        input.value = ids.join(", ");
      }
      _latestAllowedExtensionIdCount = ids.length;
      renderAllowedExtensionIdsStatus(lang);
    } catch {}
  }

  async function handleSaveAllowedExtensionIds(lang = getActiveUiLang()) {
    const input = document.getElementById("kp-ext-allowed-ids");
    if (!input || !_bridgeOnline) return;
    const ids = input.value
      .split(/[,\n\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    try {
      const res = await requireBridgeIpc("updateBridgeConfig").updateBridgeConfig({
        allowed_extension_ids: ids,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      showKpToast(extensionText("browserExtPairingSavedToast", lang, { count: ids.length }), "ok");
      _latestAllowedExtensionIdCount = ids.length;
      renderAllowedExtensionIdsStatus(lang);
      await refreshAllowedExtensionIds(lang);
    } catch (err) {
      showKpToast(
        extensionText("browserExtPairingSaveFailed", lang, { error: err instanceof Error ? err.message : String(err) }),
        "error"
      );
    }
  }

  async function handleCopyBridgeApiToken(lang = getActiveUiLang()) {
    if (!_bridgeOnline) return;
    try {
      const info = await requireBridgeIpc("revealBridgeApiToken").revealBridgeApiToken();
      await navigator.clipboard.writeText(info.apiToken);
      showKpToast(extensionText("browserExtTokenCopiedToast", lang, { port: info.port }), "ok");
    } catch (err) {
      showKpToast(
        extensionText("browserExtTokenCopyFailed", lang, { error: err instanceof Error ? err.message : String(err) }),
        "error"
      );
    }
  }

  async function refreshExtensionSetupInfo() {
    const epoch = bridgeEpoch;
    try {
      const res = await _bridgeFetch(`${BRIDGE_URL}/api/extension/setup-info`, {
        signal: AbortSignal.timeout(4000),
      });
      if (epoch !== bridgeEpoch) return null;
      if (!res.ok) throw new Error(String(res.status));
      const data = await res.json();
      if (epoch !== bridgeEpoch) return null;
      if (!data || data.ok !== true) throw new Error("invalid");
      _latestExtensionSetup = data;
      renderExtensionSetupCard(data);
      void refreshAllowedExtensionIds();
      return data;
    } catch {
      if (epoch !== bridgeEpoch) return null;
      _latestExtensionSetup = null;
      renderExtensionSetupCard(null);
      return null;
    }
  }

  async function handleCopyExtensionPath(lang = getActiveUiLang()) {
    let info = _latestExtensionSetup;
    if (!info?.extensionDir) {
      info = await refreshExtensionSetupInfo();
    }
    if (!info?.extensionDir) {
      showKpToast(extensionText("browserExtActionOffline", lang), "warn");
      return;
    }
    await copyTextWithToast(info.extensionDir, extensionText("browserExtCopiedPath", lang));
  }

  async function handleCopyExtensionsUrl(lang = getActiveUiLang()) {
    await copyTextWithToast("chrome://extensions", extensionText("browserExtCopiedUrl", lang));
  }

  async function handleOpenExtensionFolder(lang = getActiveUiLang()) {
    if (!_bridgeOnline) {
      showKpToast(extensionText("browserExtActionOffline", lang), "warn");
      return;
    }
    try {
      const res = await requireBridgeIpc("openExtensionFolder").openExtensionFolder();
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok !== true) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      showKpToast(extensionText("browserExtOpenedFolder", lang), "ok");
    } catch (err) {
      showKpToast(extensionText("browserExtActionFailed", lang, { error: String(err?.message || err) }), "error");
    }
  }

  async function openExtensionAutoSyncWindow(lang = getActiveUiLang()) {
    const ipc = getBridgeIpc();
    if (!ipc || typeof ipc.openExtensionPairingWindow !== "function") return false;
    const res = await ipc.openExtensionPairingWindow();
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok !== true) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    setTimeout(() => { void refreshExtensionSetupInfo(); }, 3000);
    setTimeout(() => { void refreshExtensionSetupInfo(); }, 8000);
    return true;
  }

  async function handleSyncRestartExtension(lang = getActiveUiLang()) {
    if (!_bridgeOnline) {
      showKpToast(extensionText("browserExtActionOffline", lang), "warn");
      return;
    }
    const btn = document.getElementById("kp-ext-sync-restart");
    if (btn) btn.disabled = true;
    try {
      const ipc = getBridgeIpc();
      if (ipc && typeof ipc.setPort === "function") {
        await ipc.setPort(getBridgePort());
      }
      await openExtensionAutoSyncWindow(lang);
      showKpToast(extensionText("browserExtSyncOpened", lang), "ok");
      await refreshBridgeStatus();
    } catch (err) {
      showKpToast(extensionText("browserExtActionFailed", lang, { error: String(err?.message || err) }), "error");
    } finally {
      if (btn) btn.disabled = !_bridgeOnline;
    }
  }

  async function handleOpenExtensionGuide(lang = getActiveUiLang()) {
    if (!_bridgeOnline) {
      showKpToast(extensionText("browserExtActionOffline", lang), "warn");
      return;
    }
    try {
      const res = await requireBridgeIpc("openExtensionGuide").openExtensionGuide(lang);
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok !== true) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      showKpToast(extensionText("browserExtOpenedGuide", lang), "ok");
    } catch (err) {
      showKpToast(extensionText("browserExtActionFailed", lang, { error: String(err?.message || err) }), "error");
    }
  }

  function updateDashboardOfflineGuide(isOnline) {
    const guide = document.getElementById("kp-dashboard-offline-guide");
    const iframe = document.getElementById("kp-iframe");
    if (!guide || !iframe) return;
    if (isOnline) {
      guide.style.display = "none";
      iframe.style.display = "block";
      const pane = document.getElementById("kp-pane-dashboard");
      if (pane && pane.style.display !== "none" && !iframe.dataset.loaded) {
        if (setVerifiedBridgeIframeSrc(iframe, `/?lang=${encodeURIComponent(getActiveUiLang())}`)) {
          iframe.dataset.loaded = "1";
        }
      }
    } else {
      iframe.style.display = "none";
      guide.style.display = "flex";
    }
  }

  function switchKpTab(tab) {
    if (tab !== "settings" && _recordingShortcutAction) {
      _recordingShortcutAction = null;
      renderAppShortcutEditor();
    }
    document.querySelectorAll(".kp-tab-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.kptab === tab);
    });
    document.getElementById("kp-pane-settings").style.display = tab === "settings" ? "block" : "none";
    document.getElementById("kp-pane-theme").style.display = tab === "theme" ? "block" : "none";
    document.getElementById("kp-pane-dashboard").style.display = tab === "dashboard" ? "flex" : "none";
    if (tab === "dashboard") {
      updateDashboardOfflineGuide(_bridgeOnline);
      if (_bridgeOnline) {
        const f = document.getElementById("kp-iframe");
        if (!f.dataset.loaded && setVerifiedBridgeIframeSrc(f, `/?lang=${encodeURIComponent(getActiveUiLang())}`)) {
          f.dataset.loaded = "1";
        }
      }
    }
  }

  function openExtensionsModal(initialTab = "settings") {
    if (!modalEl) return;
    syncEmbeddedLayout();
    pluginsModal?.classList.remove("open");
    pluginDetailModal?.classList.remove("open");
    hideAllPluginFrames();
    modalEl.classList.add("open");
    _activePlusView = { type: "extensions" };
    updateNavActiveStyles();
    switchKpTab(initialTab);
    refreshBridgeStatus();
    if (typeof window.__kpSyncTraySettings === "function") window.__kpSyncTraySettings();
  }

  function bindNavigation() {
    document.querySelectorAll(".kp-tab-btn").forEach((b) => {
      b.addEventListener("click", () => switchKpTab(b.dataset.kptab));
    });
    ["kp-open-dash-shortcut", "kp-go-dash-1", "kp-go-dash-2", "kp-go-dash-3"].forEach((id) => {
      document.getElementById(id).onclick = () => switchKpTab("dashboard");
    });
    document.getElementById("kp-ext-sync-restart")?.addEventListener("click", () => handleSyncRestartExtension());
    document.getElementById("kp-ext-copy-path")?.addEventListener("click", () => handleCopyExtensionPath());
    document.getElementById("kp-ext-open-folder")?.addEventListener("click", () => handleOpenExtensionFolder());
    document.getElementById("kp-ext-copy-url")?.addEventListener("click", () => handleCopyExtensionsUrl());
    document.getElementById("kp-ext-open-guide")?.addEventListener("click", () => handleOpenExtensionGuide());
    document.getElementById("kp-ext-save-ids")?.addEventListener("click", () => handleSaveAllowedExtensionIds());
    document.getElementById("kp-ext-copy-token")?.addEventListener("click", () => handleCopyBridgeApiToken());
    document.getElementById("kap-open-tut-btn").onclick = openTutorial;
    document.getElementById("kp-refresh-status").onclick = async () => {
      const epoch = bridgeEpoch;
      await refreshBridgeStatus();
      const f = document.getElementById("kp-iframe");
      if (_bridgeOnline && epoch === bridgeEpoch && f.dataset.loaded) f.src = buildVerifiedBridgeUrl(`/?lang=${encodeURIComponent(getActiveUiLang())}`);
    };
    document.getElementById("kp-close").onclick = closePlusViews;
    for (const overlay of [modalEl, pluginsModal, pluginDetailModal]) {
      overlay.addEventListener("click", (e) => {
        if (e.target === overlay && !overlay.classList.contains("kp-embedded")) closePlusViews();
      });
    }
    document.addEventListener("click", (e) => {
      if (!_activePlusView) return;
      const target = e.target;
      if (!(target instanceof Element)) return;
      if (target.closest("[data-preference-tab]") || target.closest('[data-sidebar="header"] button')) {
        closePlusViews();
      }
    }, true);
  }

  // plus/ui/styles.js
  function installStyles() {
    const uiStyle = ensureStyleEl("kp-ui-base-style");
    uiStyle.textContent = `
      .kp-overlay {
        position: fixed; inset: 0; z-index: 2147483100;
        background: rgba(0,0,0,0.45); backdrop-filter: blur(4px);
        display: none; align-items: center; justify-content: center; padding: 18px;
        font-family: inherit;
      }
      .kp-overlay.open { display: flex; }
      .kp-drawer {
        background: var(--background, hsl(0 0% 100%)); color: var(--foreground, hsl(240 10% 3.9%));
        border: 1px solid var(--border, hsl(240 5.9% 90%));
        border-radius: 12px; width: min(1160px, 95vw); height: 90vh;
        display: flex; flex-direction: column; overflow: hidden;
        box-shadow: 0 24px 60px rgba(0,0,0,0.28);
      }
      .kp-header {
        display: flex; justify-content: space-between; align-items: center; gap: 12px;
        padding: 16px 24px; background: var(--background, hsl(0 0% 100%));
        border-bottom: 1px solid var(--border, hsl(240 5.9% 90%)); flex-wrap: wrap;
        flex-shrink: 0;
      }
      .kp-page-title {
        font-size: 20px; font-weight: 600; line-height: 1.3; letter-spacing: -0.01em;
        color: var(--foreground, hsl(240 10% 3.9%));
      }
      .kp-tabs {
        display: inline-flex; align-items: center; gap: 2px; flex-wrap: wrap;
        background: var(--muted, hsl(240 4.8% 95.9%));
        color: var(--muted-foreground, hsl(240 3.8% 46.1%));
        border-radius: var(--radius, 0.5rem);
        padding: 3px;
      }
      .kp-tab-btn {
        background: transparent;
        color: var(--muted-foreground, hsl(240 3.8% 46.1%));
        border: 1px solid transparent;
        border-radius: calc(var(--radius, 0.5rem) - 2px);
        height: 30px; padding: 0 12px; font-size: 13.5px; font-weight: 500;
        cursor: pointer; transition: background-color 0.15s, color 0.15s, box-shadow 0.15s;
        white-space: nowrap;
      }
      .kp-tab-btn:hover { color: var(--foreground, hsl(240 10% 3.9%)); }
      .kp-tab-btn.active {
        background: var(--background, hsl(0 0% 100%));
        color: var(--foreground, hsl(240 10% 3.9%));
        box-shadow: 0 1px 2px rgba(0,0,0,0.06);
      }
      .kp-btn {
        display: inline-flex; align-items: center; justify-content: center; gap: 6px;
        background: var(--background, hsl(0 0% 100%));
        color: var(--foreground, hsl(240 10% 3.9%));
        border: 1px solid var(--border, hsl(240 5.9% 90%));
        border-radius: calc(var(--radius, 0.5rem) - 2px);
        height: 36px; padding: 0 16px; font-size: 14px; font-weight: 500;
        cursor: pointer; white-space: nowrap;
        box-shadow: 0 1px 2px rgba(0,0,0,0.04);
        transition: background-color 0.15s, color 0.15s, opacity 0.15s, border-color 0.15s;
      }
      .kp-btn:hover:not(:disabled) {
        background: var(--accent, hsl(240 4.8% 95.9%));
        color: var(--accent-foreground, hsl(240 5.9% 10%));
      }
      .kp-btn:disabled { opacity: 0.5; pointer-events: none; }
      .kp-btn.primary {
        background: var(--kap-plugin-accent, var(--primary, hsl(346.8 71% 60%)));
        border-color: transparent;
        color: var(--kap-plugin-text, var(--primary-foreground, hsl(355.7 100% 97.3%)));
      }
      .kp-btn.primary:hover:not(:disabled) {
        background: var(--kap-plugin-accent, var(--primary, hsl(346.8 71% 60%)));
        color: var(--kap-plugin-text, var(--primary-foreground, hsl(355.7 100% 97.3%)));
        opacity: 0.9;
      }
      .kp-btn.secondary {
        background: var(--secondary, hsl(240 4.8% 95.9%));
        color: var(--secondary-foreground, hsl(240 5.9% 10%));
        border-color: transparent;
      }
      .kp-btn.secondary:hover:not(:disabled) {
        background: var(--secondary, hsl(240 4.8% 95.9%));
        opacity: 0.85;
      }
      .kp-btn.ghost {
        background: transparent; border-color: transparent; box-shadow: none;
        padding: 0 10px;
      }
      .kp-btn.sm {
        height: 32px; padding: 0 12px; font-size: 13px;
      }
      .kp-btn.destructive-outline:hover:not(:disabled) {
        border-color: var(--destructive, hsl(0 84.2% 60.2%));
        color: var(--destructive, hsl(0 84.2% 60.2%));
        background: transparent;
      }
      .kp-separator {
        height: 1px; width: 100%; background: var(--border, hsl(240 5.9% 90%));
        flex-shrink: 0;
      }
      .kp-settings-stack {
        display: flex; flex-direction: column; gap: 28px;
      }
      .kp-setting-row {
        display: flex; flex-direction: row; justify-content: space-between; align-items: center; gap: 32px;
        width: 100%;
      }
      .kp-setting-row > div:first-child { min-width: 0; flex: 1; }
      .kp-setting-title {
        font-size: 18px; font-weight: 500; line-height: 1.4;
        color: var(--foreground, hsl(240 10% 3.9%));
        display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
      }
      .kp-setting-desc {
        font-size: 14px; line-height: 1.5;
        color: var(--muted-foreground, hsl(240 3.8% 46.1%));
        margin-top: 4px;
      }
      .kp-pill, .kp-badge {
        display: inline-flex; align-items: center; justify-content: center;
        padding: 2px 8px; border-radius: calc(var(--radius, 0.5rem) - 2px);
        font-size: 12px; font-weight: 500; line-height: 1.3; white-space: nowrap;
        border: 1px solid transparent;
      }
      .kp-pill.ok {
        background: var(--secondary, hsl(240 4.8% 95.9%));
        color: #15803d;
        border-color: rgba(21, 128, 61, 0.25);
      }
      .dark .kp-pill.ok { color: #4ade80; border-color: rgba(74, 222, 128, 0.28); }
      .kp-pill.warn {
        background: var(--secondary, hsl(240 4.8% 95.9%));
        color: #b45309;
        border-color: rgba(180, 83, 9, 0.28);
      }
      .dark .kp-pill.warn { color: #fbbf24; border-color: rgba(251, 191, 36, 0.3); }
      .kp-pill.muted, .kp-badge.secondary {
        background: var(--secondary, hsl(240 4.8% 95.9%));
        color: var(--secondary-foreground, hsl(240 5.9% 10%));
      }
      .kp-badge.outline {
        background: transparent;
        color: var(--foreground, hsl(240 10% 3.9%));
        border-color: var(--border, hsl(240 5.9% 90%));
      }
      .kp-badge.medium-risk {
        border-color: rgba(217, 119, 6, 0.45);
        color: #b45309;
        cursor: help;
      }
      .dark .kp-badge.medium-risk { color: #fbbf24; border-color: rgba(251, 191, 36, 0.4); }
      .kp-provenance-warn { color: #b45309; font-size: 11.5px; }
      .dark .kp-provenance-warn { color: #fbbf24; }
      .kp-badge.secondary { cursor: help; }
      .kp-badge.destructive {
        background: var(--destructive, hsl(0 84.2% 60.2%));
        color: var(--destructive-foreground, hsl(0 0% 98%));
      }
      .kp-card {
        background: var(--card, var(--background, hsl(0 0% 100%)));
        color: var(--card-foreground, var(--foreground, hsl(240 10% 3.9%)));
        border: 1px solid var(--border, hsl(240 5.9% 90%));
        border-radius: 12px;
        padding: 16px 20px;
        margin-bottom: 12px;
        display: flex; flex-direction: column; gap: 10px;
        box-shadow: 0 1px 2px rgba(0,0,0,0.04);
      }
      .kp-card-top {
        display: flex; justify-content: space-between; align-items: flex-start; gap: 16px;
      }
      .kp-card-title {
        font-size: 16px; font-weight: 600; line-height: 1.3;
        color: var(--card-foreground, var(--foreground, hsl(240 10% 3.9%)));
      }
      .kp-collapsible-section {
        border: 1px solid var(--border, hsl(240 5.9% 90%));
        border-radius: 12px;
        background: var(--card, var(--background, hsl(0 0% 100%)));
        margin-top: 12px;
        overflow: hidden;
      }
      .kp-collapsible-summary {
        list-style: none;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 12px 18px;
        cursor: pointer;
        user-select: none;
        font-size: 14px;
        font-weight: 600;
        color: var(--card-foreground, var(--foreground, hsl(240 10% 3.9%)));
      }
      .kp-collapsible-summary::-webkit-details-marker { display: none; }
      .kp-collapsible-summary:hover {
        background: var(--accent, rgba(0,0,0,0.03));
      }
      .kp-collapsible-summary-left {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
        min-width: 0;
      }
      .kp-collapsible-chevron {
        display: inline-block;
        font-size: 11px;
        color: var(--muted-foreground, hsl(240 3.8% 46.1%));
        transition: transform 0.15s ease;
      }
      .kp-collapsible-section[open] > .kp-collapsible-summary .kp-collapsible-chevron {
        transform: rotate(90deg);
      }
      .kp-collapsible-body {
        padding: 0 16px 16px 16px;
        display: flex;
        flex-direction: column;
        gap: 12px;
        border-top: 1px solid var(--border, hsl(240 5.9% 90%));
        padding-top: 14px;
      }
      .kp-collapsible-body > .kp-card {
        margin-bottom: 0;
      }
      .kp-plugin-icon-fallback {
        width: 36px; height: 36px; border-radius: 8px; flex-shrink: 0;
        display: flex; align-items: center; justify-content: center;
        background: var(--secondary, hsl(240 4.8% 95.9%));
        color: var(--muted-foreground, hsl(240 3.8% 46.1%));
      }
      .kp-switch {
        position: relative; display: inline-flex; align-items: center;
        width: 32px; height: 18.4px; flex-shrink: 0;
      }
      .kp-switch input { opacity: 0; width: 0; height: 0; position: absolute; }
      .kp-slider {
        position: absolute; cursor: pointer; inset: 0; border-radius: 9999px;
        background: var(--input, hsl(240 5.9% 90%));
        transition: background-color 0.15s;
        box-shadow: inset 0 0 0 1px transparent;
      }
      .kp-slider:before {
        content: ""; position: absolute; height: 16px; width: 16px; left: 1.2px; top: 1.2px;
        background: var(--background, #ffffff); border-radius: 50%;
        transition: transform 0.15s; box-shadow: 0 1px 2px rgba(0,0,0,0.18);
      }
      .dark .kp-slider:before { background: var(--foreground, #f5f5f5); }
      .kp-switch input:checked + .kp-slider {
        background: var(--kap-plugin-accent, var(--primary, hsl(346.8 71% 60%)));
      }
      .kp-switch input:checked + .kp-slider:before {
        transform: translateX(13.6px);
        background: var(--kap-plugin-text, var(--primary-foreground, #ffffff));
      }
      .kp-switch input:disabled + .kp-slider { opacity: 0.5; cursor: not-allowed; }
      .kp-input, .kp-select, .kp-textarea {
        background: var(--background, hsl(0 0% 100%));
        color: var(--foreground, hsl(240 10% 3.9%));
        border: 1px solid var(--input, var(--border, hsl(240 5.9% 90%)));
        border-radius: calc(var(--radius, 0.5rem) - 2px);
        padding: 8px 12px; font-size: 14px; width: 100%; box-sizing: border-box;
        box-shadow: 0 1px 2px rgba(0,0,0,0.04);
      }
      .kp-input, .kp-select { height: 36px; padding-top: 0; padding-bottom: 0; }
      .kp-label {
        font-size: 14px; color: var(--foreground, hsl(240 10% 3.9%));
        margin-bottom: 6px; display: block; font-weight: 500;
      }
      .kp-overlay.kp-embedded {
        position: fixed;
        top: 0;
        right: 0;
        bottom: 0;
        left: var(--kp-sidebar-width, 256px);
        padding: 0;
        background: var(--background, hsl(0 0% 100%));
        backdrop-filter: none;
        z-index: 40;
        align-items: stretch;
        justify-content: stretch;
      }
      .kp-overlay.kp-embedded .kp-drawer {
        width: 100%;
        height: 100%;
        border-radius: 0;
        border: none;
        box-shadow: none;
        background: var(--background, hsl(0 0% 100%));
      }
      .kp-overlay.kp-embedded .kp-header {
        padding: 32px 48px 16px;
        border-bottom: none;
        background: var(--background, hsl(0 0% 100%));
      }
      .kp-overlay.kp-embedded .kp-header-divider {
        margin: 0 48px;
        width: auto;
      }
      .kp-overlay.kp-embedded .kp-pane-body {
        padding: 24px 48px 36px !important;
      }
      .kp-overlay.kp-embedded .kp-modal-only-close {
        display: none;
      }
      body.kp-plus-tab-active [data-preference-tab] {
        background-color: var(--secondary, hsl(240 4.8% 95.9%)) !important;
        color: var(--secondary-foreground, hsl(240 5.9% 10%)) !important;
      }
      #kp-settings-nav-btn.kp-nav-active,
      #kp-plugins-nav-btn.kp-nav-active {
        background-color: var(--kap-plugin-accent, var(--primary, hsl(346.8 71% 60%))) !important;
        color: var(--kap-plugin-text, var(--primary-foreground, hsl(355.7 100% 97.3%))) !important;
      }
      :is([data-slot="sidebar"], [data-sidebar="sidebar"]):has(#kp-sidebar-plugins-section) [data-sidebar="content"] {
        overflow: hidden;
      }
      :is([data-slot="sidebar"], [data-sidebar="sidebar"]):has(#kp-sidebar-plugins-section) [data-sidebar="group"] {
        height: 100%;
        min-height: 0;
        display: flex;
        flex-direction: column;
      }
      :is([data-slot="sidebar"], [data-sidebar="sidebar"]):has(#kp-sidebar-plugins-section) [data-sidebar="group-content"] {
        flex-shrink: 0;
      }
      .kp-sidebar-plugins-section {
        display: flex;
        flex-direction: column;
        flex: 1 1 0;
        gap: 4px;
        padding: 4px 8px 0;
        margin-top: 2px;
        min-height: 120px;
        overflow: hidden;
      }
      .kp-sidebar-plugins-heading {
        font-size: 12px;
        font-weight: 500;
        color: var(--muted-foreground, hsl(240 3.8% 46.1%));
        padding: 6px 8px 2px;
        border-top: 1px solid var(--sidebar-border, var(--border, hsl(240 5.9% 90%)));
        user-select: none;
        flex-shrink: 0;
      }
      .kp-sidebar-plugins-list {
        display: flex;
        flex-direction: column;
        flex: 1 1 0;
        gap: 6px;
        min-height: 0;
        overflow-y: auto;
        padding: 2px 2px 6px 0;
        scrollbar-width: thin;
      }
      .kp-sidebar-plugins-list::-webkit-scrollbar { width: 5px; }
      .kp-sidebar-plugins-list::-webkit-scrollbar-thumb {
        background: var(--border, rgba(148,163,184,0.45));
        border-radius: 999px;
      }
      .kp-sidebar-plugin-item {
        display: flex;
        align-items: center;
        height: 36px;
        min-height: 36px;
        border-radius: 9999px;
        background: var(--secondary, hsl(240 4.8% 95.9%));
        color: var(--secondary-foreground, hsl(240 5.9% 10%));
        padding: 0 8px 0 12px;
        transition: background-color 0.15s, color 0.15s, opacity 0.15s, box-shadow 0.15s;
        position: relative;
        box-shadow: 0 1px 2px rgba(0,0,0,0.04);
      }
      .kp-sidebar-plugin-item:hover { opacity: 0.88; }
      .kp-sidebar-plugin-item.kp-nav-active {
        background: var(--kap-plugin-accent, var(--primary, hsl(346.8 71% 60%)));
        color: var(--kap-plugin-text, var(--primary-foreground, hsl(355.7 100% 97.3%)));
      }
      .kp-sidebar-plugin-item.kp-nav-active:hover { opacity: 0.92; }
      .kp-sidebar-plugin-item.kp-dragging { opacity: 0.45; }
      .kp-sidebar-plugin-item.kp-drop-before { box-shadow: inset 0 2px 0 0 var(--primary, hsl(346.8 71% 60%)); }
      .kp-sidebar-plugin-item.kp-drop-after { box-shadow: inset 0 -2px 0 0 var(--primary, hsl(346.8 71% 60%)); }
      .kp-sidebar-plugin-btn {
        flex: 1;
        min-width: 0;
        height: 100%;
        display: flex;
        align-items: center;
        justify-content: flex-start;
        gap: 8px;
        background: transparent;
        color: inherit;
        border: none;
        padding: 0;
        font-size: 14px;
        font-weight: 500;
        cursor: pointer;
        text-align: left;
      }
      .kp-sidebar-plugin-icon {
        width: 16px;
        height: 16px;
        border-radius: 4px;
        object-fit: cover;
        flex-shrink: 0;
      }
      .kp-sidebar-plugin-svg {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 16px;
        height: 16px;
        flex-shrink: 0;
      }
      .kp-sidebar-plugin-label {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .kp-sidebar-plugin-moves {
        display: flex;
        gap: 2px;
        flex-shrink: 0;
        opacity: 0;
        transition: opacity 0.15s;
      }
      .kp-sidebar-plugin-item:hover .kp-sidebar-plugin-moves,
      .kp-sidebar-plugin-item:focus-within .kp-sidebar-plugin-moves {
        opacity: 1;
      }
      .kp-move-btn {
        width: 20px;
        height: 20px;
        border-radius: 9999px;
        border: none;
        background: rgba(127,127,127,0.16);
        color: inherit;
        font-size: 11px;
        line-height: 1;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        padding: 0;
      }
      .kp-move-btn:hover:not(:disabled) { background: rgba(127,127,127,0.28); }
      .kp-move-btn:disabled { opacity: 0.3; cursor: default; }
      #kp-plugin-frames-layer {
        flex: 1;
        min-height: 420px;
        display: none;
        flex-direction: column;
        border: 1px solid var(--border, hsl(240 5.9% 90%));
        border-radius: 12px;
        overflow: hidden;
        background: var(--card, var(--background, hsl(0 0% 100%)));
        box-shadow: 0 1px 2px rgba(0,0,0,0.04);
      }
    `;
  }

  // plus/ui/settings-modal.js
  function createSettingsModal() {
    modalEl = document.createElement("div");
    modalEl.className = "kp-overlay";
    modalEl.id = "kp-extensions-modal";
    modalEl.innerHTML = `
      <div class="kp-drawer">
        <div class="kp-header" style="flex-direction:column;align-items:stretch;gap:14px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
            <span class="kp-page-title"><span data-kp-label="title"></span></span>
            <div style="display:flex;gap:8px;align-items:center;">
              <button class="kp-btn sm" id="kap-open-tut-btn"><span data-kp-label="tutorial"></span></button>
              <button class="kp-btn sm secondary" id="kp-refresh-status"><span data-kp-label="refresh"></span></button>
              <button class="kp-btn sm kp-modal-only-close" id="kp-close"><span data-kp-label="close"></span></button>
            </div>
          </div>
          <div>
            <div class="kp-tabs" role="tablist">
              <button class="kp-tab-btn active" role="tab" data-kptab="settings"><span data-kp-label="settings"></span></button>
              <button class="kp-tab-btn" role="tab" data-kptab="theme"><span data-kp-label="theme"></span></button>
              <button class="kp-tab-btn" role="tab" data-kptab="dashboard"><span data-kp-label="dashboard"></span></button>
            </div>
          </div>
        </div>
        <div class="kp-separator kp-header-divider"></div>
        <div id="kp-pane-settings" class="kp-pane-body" style="padding:24px 48px;overflow-y:auto;max-width:100%;flex:1;">
          <div class="kp-settings-stack">
            <div id="kp-status-msg" class="kp-setting-desc" style="margin-top:0;"></div>
            <div class="kp-setting-row" style="flex-direction:column;align-items:stretch;gap:10px;">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
                <div style="flex:1;min-width:220px;">
                  <div class="kp-setting-title"><span data-kp-label="bridge"></span> <span id="kp-st-bridge" class="kp-pill muted"></span></div>
                  <div class="kp-setting-desc"><span data-kp-label="bridgeHelp"></span></div>
                </div>
                <button class="kp-btn" id="kp-open-dash-shortcut"><span data-kp-label="openDashboard"></span></button>
              </div>
              <div id="kp-bridge-port-box" style="display:flex;flex-direction:column;gap:6px;padding-top:8px;border-top:1px solid var(--border,rgba(128,128,128,0.2));">
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                  <label for="kp-bridge-port-input" class="kp-setting-desc" style="margin:0;font-weight:600;"><span data-kp-label="bridgePortLabel"></span></label>
                  <input id="kp-bridge-port-input" type="number" step="1" style="width:96px;padding:4px 8px;border-radius:6px;border:1px solid var(--border,hsl(240 5.9% 85%));background:var(--background,#fff);color:inherit;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:13px;" />
                  <button type="button" class="kp-btn sm primary" id="kp-bridge-port-apply"><span data-kp-label="bridgePortApply"></span></button>
                  <button type="button" class="kp-btn sm" id="kp-bridge-port-reset"><span data-kp-label="bridgePortReset"></span></button>
                </div>
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                  <span id="kp-bridge-port-feedback" class="kp-setting-desc" style="margin:0;display:none;"></span>
                  <button type="button" class="kp-btn sm" id="kp-bridge-port-suggest" style="display:none;"></button>
                </div>
                <div id="kp-bridge-port-ext-hint" class="kp-setting-desc" style="margin:0;display:none;color:var(--muted-foreground,#64748b);"></div>
              </div>
            </div>
            <div id="kp-browser-ext-card" class="kp-card" style="margin:6px 0;padding:14px 16px;display:flex;flex-direction:column;gap:10px;">
              <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap;">
                <div style="flex:1;min-width:220px;">
                  <div class="kp-setting-title" style="margin:0;"><span data-kp-label="browserExtTitle"></span> <span id="kp-st-browser-ext" class="kp-pill muted"></span></div>
                  <div class="kp-setting-desc" style="margin-top:2px;"><span data-kp-label="browserExtDesc"></span></div>
                </div>
              </div>
              <div style="display:flex;flex-direction:column;gap:4px;">
                <div class="kp-setting-desc" style="margin:0;font-weight:600;"><span data-kp-label="browserExtPathLabel"></span></div>
                <div id="kp-ext-dir-path" style="font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;padding:7px 10px;border-radius:6px;border:1px solid var(--border,hsl(240 5.9% 90%));background:var(--muted,rgba(0,0,0,0.03));word-break:break-all;user-select:all;"></div>
                <div id="kp-ext-manifest-warn" style="display:none;color:#e11d48;font-size:12px;"></div>
              </div>
              <div style="display:flex;gap:8px;flex-wrap:wrap;">
                <button type="button" class="kp-btn sm primary" id="kp-ext-sync-restart" disabled><span data-kp-label="browserExtSyncRestartBtn"></span></button>
                <button type="button" class="kp-btn sm secondary" id="kp-ext-open-folder" disabled><span data-kp-label="browserExtOpenFolder"></span></button>
                <button type="button" class="kp-btn sm" id="kp-ext-copy-path" disabled><span data-kp-label="browserExtCopyPath"></span></button>
                <button type="button" class="kp-btn sm" id="kp-ext-copy-url"><span data-kp-label="browserExtCopyUrl"></span></button>
                <button type="button" class="kp-btn sm" id="kp-ext-open-guide" disabled><span data-kp-label="browserExtOpenGuide"></span></button>
              </div>
              <div class="kp-setting-desc" style="margin:0;display:flex;flex-direction:column;gap:3px;line-height:1.55;">
                <div data-kp-label="browserExtStep1"></div>
                <div data-kp-label="browserExtStep2"></div>
                <div data-kp-label="browserExtStep3"></div>
              </div>
              <details style="border-top:1px solid var(--border,hsl(240 5.9% 90%));padding-top:8px;">
                <summary class="kp-setting-desc" style="cursor:pointer;font-weight:600;margin:0;"><span data-kp-label="browserExtManualPairing"></span></summary>
                <div style="margin-top:8px;display:flex;flex-direction:column;gap:8px;">
                  <div class="kp-setting-desc" style="margin:0;line-height:1.5;"><span data-kp-label="browserExtManualPairingDesc"></span></div>
                  <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
                    <input type="text" id="kp-ext-allowed-ids" data-kp-placeholder="browserExtAllowedIdsPlaceholder" placeholder="" style="flex:1;min-width:220px;padding:6px 10px;border-radius:6px;border:1px solid var(--border,hsl(240 5.9% 90%));background:var(--background,#fff);color:var(--foreground,inherit);font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;" />
                    <button type="button" class="kp-btn sm primary" id="kp-ext-save-ids" disabled><span data-kp-label="browserExtSaveIdsBtn"></span></button>
                    <button type="button" class="kp-btn sm secondary" id="kp-ext-copy-token" disabled><span data-kp-label="browserExtCopyTokenBtn"></span></button>
                  </div>
                  <div id="kp-ext-pairing-status" class="kp-setting-desc" style="margin:0;font-size:12px;"></div>
                </div>
              </details>
            </div>
            <div id="kp-tray-settings-card" class="kp-card" style="margin:6px 0;padding:14px 16px;display:flex;flex-direction:column;gap:12px;">
              <div>
                <div class="kp-setting-title" style="margin:0;"><span data-kp-label="traySectionTitle"></span></div>
                <div class="kp-setting-desc" style="margin-top:2px;"><span data-kp-label="traySectionDesc"></span></div>
              </div>
              <div class="kp-setting-row" style="padding:4px 0;">
                <div>
                  <div class="kp-setting-title" style="font-size:14px;"><span data-kp-label="trayMinimizeToTray"></span></div>
                  <div class="kp-setting-desc"><span data-kp-label="trayMinimizeToTrayHelp"></span></div>
                </div>
                <label class="kp-switch"><input type="checkbox" id="kp-tg-tray-close" disabled /><span class="kp-slider"></span></label>
              </div>
              <div class="kp-setting-row" style="padding:4px 0;">
                <div>
                  <div class="kp-setting-title" style="font-size:14px;"><span data-kp-label="trayStartMinimized"></span></div>
                  <div class="kp-setting-desc"><span data-kp-label="trayStartMinimizedHelp"></span></div>
                </div>
                <label class="kp-switch"><input type="checkbox" id="kp-tg-tray-start-min" disabled /><span class="kp-slider"></span></label>
              </div>
              <div class="kp-setting-row" style="padding:4px 0;">
                <div>
                  <div class="kp-setting-title" style="font-size:14px;"><span data-kp-label="trayWindowsStartup"></span></div>
                  <div class="kp-setting-desc"><span data-kp-label="trayWindowsStartupHelp"></span></div>
                </div>
                <label class="kp-switch"><input type="checkbox" id="kp-tg-tray-win-startup" disabled /><span class="kp-slider"></span></label>
              </div>
              <div id="kp-tray-status-feedback" class="kp-setting-desc" style="display:none;margin:0;"></div>
            </div>
            <div class="kp-setting-row">
              <div>
                <div class="kp-setting-title"><span data-kp-label="language"></span></div>
                <div class="kp-setting-desc"><span data-kp-label="languageHelp"></span></div>
              </div>
              <select id="kp-ui-lang" class="kp-select" style="width:180px;">
                <option value="auto" data-kp-label="auto"></option>
                <option value="ja">日本語</option>
                <option value="en">English</option>
                <option value="ko">한국어</option>
                <option value="zh-CN">简体中文</option>
                <option value="zh-TW">繁體中文</option>
              </select>
            </div>
            <div class="kp-separator"></div>
            <div class="kp-setting-row">
              <div>
                <div class="kp-setting-title"><span data-kp-label="booth"></span> <span id="kp-st-auto" class="kp-pill muted">-</span></div>
                <div class="kp-setting-desc"><span data-kp-label="boothHelp"></span></div>
              </div>
              <label class="kp-switch"><input type="checkbox" id="kp-tg-auto" disabled /><span class="kp-slider"></span></label>
            </div>
            <div class="kp-setting-row">
              <div>
                <div class="kp-setting-title"><span data-kp-label="register"></span> <span id="kp-st-autoreg" class="kp-pill muted">-</span></div>
                <div class="kp-setting-desc"><span data-kp-label="registerHelp"></span></div>
              </div>
              <label class="kp-switch"><input type="checkbox" id="kp-tg-autoreg" disabled /><span class="kp-slider"></span></label>
            </div>
            <div class="kp-setting-row">
              <div>
                <div class="kp-setting-title"><span data-kp-label="capture"></span> <span id="kp-st-unpurchased" class="kp-pill muted">-</span></div>
                <div class="kp-setting-desc"><span data-kp-label="captureHelp"></span></div>
              </div>
              <label class="kp-switch"><input type="checkbox" id="kp-tg-unpurchased" disabled /><span class="kp-slider"></span></label>
            </div>
            <div class="kp-separator"></div>
            <div class="kp-setting-row">
              <div>
                <div class="kp-setting-title"><span data-kp-label="customTheme"></span> <span id="kp-st-theme" class="kp-pill muted"></span></div>
                <div class="kp-setting-desc"><span data-kp-label="themeHelp"></span></div>
              </div>
              <label class="kp-switch"><input type="checkbox" id="kp-tg-theme" /><span class="kp-slider"></span></label>
            </div>
            <div class="kp-setting-row">
              <div>
                <div class="kp-setting-title"><span data-kp-label="watch"></span> <span id="kp-st-watch" class="kp-pill muted">-</span></div>
                <div class="kp-setting-desc"><span data-kp-label="watchHelp"></span></div>
              </div>
              <button class="kp-btn" id="kp-go-dash-1"><span data-kp-label="details"></span></button>
            </div>
            <div class="kp-setting-row">
              <div>
                <div class="kp-setting-title"><span data-kp-label="unity"></span> <span id="kp-st-unity" class="kp-pill muted">-</span></div>
                <div class="kp-setting-desc"><span data-kp-label="unityHelp"></span></div>
              </div>
              <button class="kp-btn" id="kp-go-dash-2"><span data-kp-label="details"></span></button>
            </div>
            <div class="kp-setting-row">
              <div>
                <div class="kp-setting-title"><span data-kp-label="data"></span> <span id="kp-st-data" class="kp-pill muted">-</span></div>
                <div class="kp-setting-desc"><span data-kp-label="dataHelp"></span></div>
              </div>
              <button class="kp-btn" id="kp-go-dash-3"><span data-kp-label="details"></span></button>
            </div>
            <div id="kp-migration-card" class="kp-card" style="margin:6px 0;padding:14px 16px;display:flex;flex-direction:column;gap:10px;">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
                <div>
                  <div class="kp-setting-title" style="margin:0;">お引っ越し丸ごとバックアップ（設定・ボックス・コーデ・プラグイン設定）</div>
                  <div class="kp-setting-desc" style="margin-top:2px;">最大300個のボックス、コーデ、共有素体・規約メモ、プラグイン設定、テーマを1ファイルに書き出し／復元します（※認証トークン・ローカルパス・アセット本体ファイルは除外）。</div>
                </div>
                <div style="display:flex;gap:8px;flex-wrap:wrap;">
                  <button type="button" class="kp-btn sm primary" id="kp-migration-export-btn">丸ごと書き出し (.json)</button>
                  <label class="kp-btn sm secondary" style="cursor:pointer;display:inline-flex;align-items:center;">
                    <span>ファイルから復元...</span>
                    <input type="file" id="kp-migration-file-input" accept=".json,application/json" style="display:none;" />
                  </label>
                </div>
              </div>
              <div id="kp-migration-preview-box" style="display:none;flex-direction:column;gap:8px;padding:10px 12px;border-radius:8px;border:1px solid var(--border,hsl(240 5.9% 90%));background:var(--muted,rgba(0,0,0,0.03));font-size:12px;">
                <div id="kp-migration-preview-text" style="line-height:1.5;"></div>
                <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end;">
                  <button type="button" class="kp-btn sm" id="kp-migration-cancel-btn"><span data-kp-label="migrationCancel"></span></button>
                  <button type="button" class="kp-btn sm primary" id="kp-migration-import-merge-btn"><span data-kp-label="migrationMerge"></span></button>
                  <button type="button" class="kp-btn sm secondary" id="kp-migration-import-replace-btn"><span data-kp-label="migrationReplace"></span></button>
                </div>
              </div>
            </div>
            <div class="kp-separator"></div>
            <div class="kp-setting-row" style="align-items:flex-start;">
              <div style="flex:1;min-width:220px;">
                <div class="kp-setting-title">Unity ⇔ KonoAsset ワンキー切り替え <span id="kp-st-unity-hotkey" class="kp-pill muted">F9</span></div>
                <div class="kp-setting-desc">PC全体で有効な1キーで、Unity Editor と KonoAsset+Plus のウィンドウを瞬時に切り替えます（F1〜F12単体、または Alt+Q / Ctrl+Shift+U 等を指定可能）。</div>
                <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:8px;">
                  <input id="kp-unity-hotkey-input" class="kp-input" style="width:140px;padding:5px 8px;" value="F9" placeholder="例: F9, Alt+Q" />
                  <select id="kp-unity-hotkey-preset" class="kp-select" style="width:155px;padding:5px 8px;">
                    <option value="">プリセット選択...</option>
                    <option value="F9">F9（おすすめ）</option>
                    <option value="F8">F8</option>
                    <option value="F10">F10</option>
                    <option value="Alt+Q">Alt+Q</option>
                    <option value="Ctrl+Shift+U">Ctrl+Shift+U</option>
                    <option value="Ctrl+Alt+K">Ctrl+Alt+K</option>
                  </select>
                  <button type="button" class="kp-btn sm primary" id="kp-unity-hotkey-apply">適用</button>
                  <button type="button" class="kp-btn sm secondary" id="kp-unity-hotkey-test">今すぐ切替テスト</button>
                </div>
                <div id="kp-unity-hotkey-err" style="display:none;color:#e11d48;font-size:12px;margin-top:6px;"></div>
              </div>
              <label class="kp-switch"><input type="checkbox" id="kp-tg-unity-hotkey" checked /><span class="kp-slider"></span></label>
            </div>
            <div class="kp-setting-row" style="flex-direction:column;align-items:stretch;gap:10px;">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
                <div>
                  <div class="kp-setting-title">アプリ内ショートカットキー</div>
                  <div id="kp-app-shortcuts-summary" class="kp-setting-desc">検索: Ctrl+K / / · Plus設定: Alt+P · プラグイン: Alt+L · 一覧: ?</div>
                </div>
                <div style="display:flex;align-items:center;gap:8px;">
                  <button type="button" class="kp-btn sm" id="kp-open-shortcut-help">一覧</button>
                  <label class="kp-switch"><input type="checkbox" id="kp-tg-app-shortcuts" checked /><span class="kp-slider"></span></label>
                </div>
              </div>
              <div id="kp-app-shortcuts-editor" style="display:flex;flex-direction:column;gap:6px;"></div>
              <div id="kp-app-shortcuts-conflict" style="display:none;color:#d97706;font-size:12px;"></div>
              <div style="display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;">
                <button type="button" class="kp-btn sm" id="kp-app-shortcuts-reset">すべて既定に戻す</button>
                <button type="button" class="kp-btn sm primary" id="kp-app-shortcuts-save">ショートカットを保存</button>
              </div>
            </div>
            <div id="kp-ext-settings-io-card" class="kp-setting-row" style="flex-direction:column;align-items:stretch;gap:10px;">
              <div>
                <div class="kp-setting-title"><span data-kp-label="extSettingsIoTitle"></span></div>
                <div class="kp-setting-desc"><span data-kp-label="extSettingsIoDesc"></span></div>
              </div>
              <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
                <button type="button" class="kp-btn sm secondary" id="kp-ext-io-export"><span data-kp-label="extSettingsIoExport"></span></button>
                <button type="button" class="kp-btn sm secondary" id="kp-ext-io-import"><span data-kp-label="extSettingsIoImport"></span></button>
                <input type="file" id="kp-ext-io-file" accept=".json,application/json" style="display:none;" />
              </div>
              <div id="kp-ext-io-preview" style="display:none;border:1px solid var(--kp-border, rgba(148,163,184,0.35));border-radius:8px;padding:10px 12px;background:rgba(148,163,184,0.08);">
                <div id="kp-ext-io-preview-head" style="font-size:12px;font-weight:600;margin-bottom:8px;"></div>
                <div style="display:flex;flex-direction:column;gap:6px;font-size:12px;">
                  <label id="kp-ext-io-row-ui" style="display:flex;align-items:center;gap:6px;cursor:pointer;">
                    <input type="checkbox" id="kp-ext-io-chk-ui" checked />
                    <span id="kp-ext-io-lbl-ui"></span>
                  </label>
                  <label id="kp-ext-io-row-css" style="display:none;align-items:flex-start;gap:6px;cursor:pointer;">
                    <input type="checkbox" id="kp-ext-io-chk-css" style="margin-top:2px;" />
                    <span>
                      <span id="kp-ext-io-lbl-css"></span>
                      <span id="kp-ext-io-warn-css" style="display:block;font-size:11px;color:#d97706;margin-top:2px;"></span>
                    </span>
                  </label>
                  <label id="kp-ext-io-row-bridge" style="display:flex;align-items:center;gap:6px;cursor:pointer;">
                    <input type="checkbox" id="kp-ext-io-chk-bridge" checked />
                    <span id="kp-ext-io-lbl-bridge"></span>
                  </label>
                  <label id="kp-ext-io-row-port" style="display:none;align-items:center;gap:6px;cursor:pointer;">
                    <input type="checkbox" id="kp-ext-io-chk-port" />
                    <span id="kp-ext-io-lbl-port"></span>
                  </label>
                </div>
                <div id="kp-ext-io-preview-details" style="margin-top:8px;font-size:11px;color:var(--muted, #64748b);white-space:pre-line;"></div>
                <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:10px;">
                  <button type="button" class="kp-btn sm" id="kp-ext-io-cancel"><span data-kp-label="extSettingsIoCancel"></span></button>
                  <button type="button" class="kp-btn sm primary" id="kp-ext-io-apply"><span data-kp-label="extSettingsIoApply"></span></button>
                </div>
              </div>
              <div id="kp-ext-io-status" class="kp-setting-desc" style="display:none;margin:0;"></div>
            </div>
            <div id="kp-plus-updater-card" class="kp-setting-row" style="flex-direction:column;align-items:stretch;gap:10px;">
              <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;">
                <div style="flex:1;min-width:220px;">
                  <div class="kp-setting-title"><span data-kp-label="plusUpdaterTitle"></span></div>
                  <div class="kp-setting-desc"><span data-kp-label="plusUpdaterDesc"></span></div>
                </div>
                <select id="kp-plus-updater-mode" class="kp-select" style="width:auto;min-width:190px;" aria-label="KonoAsset+Plus Auto-Update">
                  <option value="Stable" data-kp-label="plusUpdaterChannelStable"></option>
                  <option value="PreRelease" data-kp-label="plusUpdaterChannelPreRelease"></option>
                  <option value="Disabled" data-kp-label="plusUpdaterChannelDisabled"></option>
                </select>
              </div>
              <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
                <button type="button" class="kp-btn sm secondary" id="kp-plus-updater-check"><span data-kp-label="plusUpdaterCheckNow"></span></button>
                <span id="kp-plus-updater-status" class="kp-setting-desc" style="display:none;margin:0;"></span>
              </div>
            </div>
          </div>
        </div>
        <div id="kp-pane-theme" class="kp-pane-body" style="padding:24px 48px;overflow-y:auto;max-width:760px;display:none;flex:1;">
          <div style="margin-bottom:18px;">
            <label class="kp-label"><span data-kp-label="preset"></span></label>
            <select id="kp-preset" class="kp-select"></select>
          </div>
          <div style="margin-bottom:18px;">
            <label class="kp-label"><span data-kp-label="background"></span></label>
            <input id="kp-bg-url" class="kp-input" placeholder="data:image/png;base64,..." />
            <div id="kp-bg-url-error" role="alert" style="display:none;margin-top:6px;font-size:12px;color:#dc2626;"></div>
          </div>
          <div style="display:flex;gap:16px;margin-bottom:18px;">
            <div style="flex:1;">
              <label class="kp-label"><span data-kp-label="opacity"></span> <span id="kp-op-val"></span></label>
              <input id="kp-bg-op" type="range" min="0" max="0.8" step="0.05" style="width:100%;" />
            </div>
            <div style="flex:1;">
              <label class="kp-label"><span data-kp-label="blur"></span> <span id="kp-blur-val"></span></label>
              <input id="kp-bg-blur" type="range" min="0" max="24" step="1" style="width:100%;" />
            </div>
          </div>
          <div style="margin-bottom:18px;">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
              <label class="kp-label" style="margin-bottom:0;"><span data-kp-label="css"></span></label>
              <button type="button" id="kp-css-reset" class="kp-btn sm">CSS ↺</button>
            </div>
            <textarea id="kp-custom-css" class="kp-textarea" rows="8" style="font-family:monospace;"></textarea>
          </div>
          <div style="display:flex;gap:10px;">
            <button class="kp-btn primary" id="kp-theme-save"><span data-kp-label="save"></span></button>
            <button class="kp-btn secondary" id="kp-theme-reset"><span data-kp-label="reset"></span></button>
          </div>
        </div>
        <div id="kp-pane-dashboard" style="flex:1;display:none;flex-direction:column;">
          <div id="kp-dashboard-offline-guide" style="display:flex;flex:1;align-items:center;justify-content:center;padding:32px;">
            <div class="kp-card" style="max-width:560px;width:100%;padding:24px 28px;display:flex;flex-direction:column;gap:14px;">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;">
                <div class="kp-card-title" style="font-size:16px;"><span data-kp-label="dashOfflineTitle"></span></div>
                <span class="kp-pill warn" data-kp-label="stopped"></span>
              </div>
              <p class="kp-setting-desc" style="margin:0;line-height:1.6;"><span data-kp-label="dashOfflineDesc"></span></p>
              <div style="display:flex;flex-direction:column;gap:8px;padding:12px 14px;border-radius:8px;border:1px solid var(--border,hsl(240 5.9% 90%));background:var(--muted,rgba(0,0,0,0.03));font-size:13px;line-height:1.6;">
                <div data-kp-label="dashOfflineStep1"></div>
                <div data-kp-label="dashOfflineStep2"></div>
                <div data-kp-label="dashOfflineStep3"></div>
              </div>
              <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:4px;">
                <button type="button" class="kp-btn primary" id="kp-dash-retry"><span data-kp-label="refresh"></span></button>
                <button type="button" class="kp-btn secondary" id="kp-dash-open-tutorial"><span data-kp-label="tutorial"></span></button>
              </div>
            </div>
          </div>
          <iframe id="kp-iframe" style="flex:1;display:none;border:none;width:100%;background:var(--background,#fff);"></iframe>
        </div>
      </div>
    `;
    document.body.appendChild(modalEl);
    const initialBridgePort = getBridgePort();
    modalEl.querySelector("#kp-status-msg").textContent = extensionText("checking");
    modalEl.querySelector("#kp-st-bridge").textContent = extensionText("pending");
    const portInput = modalEl.querySelector("#kp-bridge-port-input");
    portInput.min = String(MIN_BRIDGE_PORT);
    portInput.max = String(MAX_BRIDGE_PORT);
    portInput.value = String(initialBridgePort);
    const extHintEl = modalEl.querySelector("#kp-bridge-port-ext-hint");
    extHintEl.style.display = initialBridgePort !== DEFAULT_BRIDGE_PORT ? "block" : "none";
    extHintEl.textContent = extensionText("bridgePortExtSyncHint", { port: initialBridgePort });
    modalEl.querySelector("#kp-st-browser-ext").textContent = extensionText("pending");
    modalEl.querySelector("#kp-ext-dir-path").textContent = extensionText("browserExtPathLoading");
    modalEl.querySelector("#kp-st-theme").textContent = extensionText("unset");
    const presetSelectEl = modalEl.querySelector("#kp-preset");
    for (const k of Object.keys(PRESETS)) {
      const opt = document.createElement("option");
      opt.value = k;
      opt.textContent = presetLabel(k);
      presetSelectEl.appendChild(opt);
    }
  }

  // plus/ui/plugins-modal.js
  function createPluginModals() {
    pluginsModal = document.createElement("div");
    pluginsModal.className = "kp-overlay";
    pluginsModal.id = "kp-plugins-modal";
    pluginsModal.innerHTML = `
      <div class="kp-drawer" role="dialog" aria-modal="true" aria-labelledby="kp-plugins-title">
        <div class="kp-header">
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            <span id="kp-plugins-title" class="kp-page-title" data-kp-plugin-i18n="plugin.tabTitle"></span>
            <span id="kp-plugins-count" class="kp-badge secondary"></span>
          </div>
          <button type="button" class="kp-btn sm kp-modal-only-close" id="kp-plugins-close"><span data-kp-label="close"></span></button>
        </div>
        <div class="kp-separator kp-header-divider"></div>
        <div id="kp-pane-plugins" class="kp-pane-body" style="padding:24px 48px;overflow-y:auto;max-width:100%;flex:1;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:14px;">
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
              <button class="kp-btn primary" id="kp-plugins-install-zip" type="button" data-kp-plugin-i18n="plugin.installZip"></button>
              <button class="kp-btn secondary" id="kp-plugins-install-folder" type="button" data-kp-plugin-i18n="plugin.installFolder"></button>
              <button class="kp-btn" id="kp-plugins-rescan" type="button" data-kp-plugin-i18n="plugin.rescan"></button>
              <button class="kp-btn" id="kp-plugins-open-folder" type="button" data-kp-plugin-i18n="plugin.openFolder"></button>
              <button class="kp-btn" id="kp-plugins-copy-ai-guide" type="button" data-kp-plugin-i18n="plugin.copyAiGuide"></button>
              <input id="kp-plugins-zip-input" type="file" accept=".zip" style="display:none;" />
              <input id="kp-plugins-folder-input" type="file" webkitdirectory multiple style="display:none;" />
            </div>
            <span id="kp-plugins-reload-hint" class="kp-setting-desc" style="margin-top:0;"></span>
          </div>
          <div id="kp-plugins-dir" class="kp-setting-desc" style="margin-top:0;margin-bottom:14px;word-break:break-all;font-size:12.5px;"></div>
          <div id="kp-plugins-list"></div>
          <div id="kp-orphaned-storage-card" class="kp-card" style="display:none;flex-direction:column;gap:8px;margin-top:16px;">
            <div class="kp-card-title" data-kp-plugin-i18n="plugin.orphanedTitle"></div>
            <div class="kp-setting-desc" style="margin-top:0;" data-kp-plugin-i18n="plugin.orphanedDesc"></div>
            <div id="kp-orphaned-storage-list" style="display:flex;flex-direction:column;gap:8px;"></div>
          </div>
          <details id="kp-bundled-pack-section" class="kp-collapsible-section">
            <summary class="kp-collapsible-summary">
              <span class="kp-collapsible-summary-left">
                <span class="kp-collapsible-chevron" aria-hidden="true">▸</span>
                <span data-kp-plugin-i18n="plugin.bundledTitle"></span>
                <span id="kp-bundled-pack-count" class="kp-badge secondary">-</span>
              </span>
            </summary>
            <div class="kp-collapsible-body">
              <div id="kp-bundled-pack-card" class="kp-card" style="margin-bottom:0;">
                <div class="kp-card-top" style="align-items:center;">
                  <div>
                    <div id="kp-bundled-pack-desc" class="kp-setting-desc" style="margin-top:0;" data-kp-plugin-i18n="plugin.bundledPackDesc"></div>
                  </div>
                  <button type="button" class="kp-btn sm primary" id="kp-bundled-install-all" data-kp-plugin-i18n="plugin.bundledInstallAll"></button>
                </div>
                <div id="kp-bundled-pack-list" style="display:flex;flex-direction:column;gap:8px;margin-top:4px;"></div>
              </div>
            </div>
          </details>
          <details id="kp-mcp-advanced-section" class="kp-collapsible-section">
            <summary class="kp-collapsible-summary">
              <span class="kp-collapsible-summary-left">
                <span class="kp-collapsible-chevron" aria-hidden="true">▸</span>
                <span data-kp-plugin-i18n="mcp.sectionSummary"></span>
                <span id="kp-mcp-summary-badge" class="kp-pill muted"></span>
                <span id="kp-rest-summary-badge" class="kp-pill muted"></span>
                <span id="kp-native-summary-badge" class="kp-pill muted"></span>
              </span>
            </summary>
            <div class="kp-collapsible-body">
              <div id="kp-mcp-card" class="kp-card" style="margin-bottom:0;display:flex;flex-direction:column;gap:12px;">
                <div class="kp-card-top" style="align-items:center;">
                  <div>
                    <div class="kp-card-title" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                      <span data-kp-plugin-i18n="plugin.mcpTitle"></span>
                      <span id="kp-mcp-status-badge" class="kp-pill muted">OFF</span>
                    </div>
                    <div class="kp-setting-desc" style="margin-top:2px;" data-kp-plugin-i18n="plugin.mcpDesc"></div>
                  </div>
                  <label class="kp-switch"><input type="checkbox" id="kp-mcp-enabled" /><span class="kp-slider"></span></label>
                </div>
                <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding-top:8px;border-top:1px dashed var(--border,hsl(240 5.9% 90%));">
                  <div>
                    <div style="font-size:12.5px;font-weight:600;display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                      <span data-kp-plugin-i18n="mcp.restTitle"></span>
                      <span id="kp-rest-status-badge" class="kp-pill muted">OFF</span>
                    </div>
                    <div class="kp-setting-desc" style="margin:2px 0 0;font-size:11.5px;" data-kp-plugin-i18n="mcp.restDesc"></div>
                  </div>
                  <label class="kp-switch"><input type="checkbox" id="kp-rest-api-enabled" /><span class="kp-slider"></span></label>
                </div>
                <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding-top:8px;border-top:1px dashed var(--border,hsl(240 5.9% 90%));">
                  <div>
                    <div style="font-size:12px;font-weight:600;" data-kp-plugin-i18n="mcp.r18ManualTitle"></div>
                    <div class="kp-setting-desc" style="margin:2px 0 0;font-size:11.5px;" data-kp-plugin-i18n="mcp.r18ManualDesc"></div>
                  </div>
                  <label class="kp-switch"><input type="checkbox" id="kp-mcp-r18-import-toggle" checked /><span class="kp-slider"></span></label>
                </div>
                <div id="kp-mcp-details" style="display:none;flex-direction:column;gap:10px;padding-top:10px;border-top:1px solid var(--border,hsl(240 5.9% 90%));">
                  <div style="display:flex;gap:12px;flex-wrap:wrap;align-items:center;font-size:12.5px;">
                    <span>MCP: <code id="kp-mcp-endpoint"></code></span>
                    <span>REST API: <code id="kp-mcp-rest-base"></code></span>
                    <span>Bearer: <code id="kp-mcp-token">-</code></span>
                  </div>
                  <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
                    <button type="button" class="kp-btn sm secondary" id="kp-mcp-copy-token" data-kp-plugin-i18n="mcp.copyTokenBtn"></button>
                    <button type="button" class="kp-btn sm secondary" id="kp-mcp-copy-http" data-kp-plugin-i18n="mcp.copyHttpJsonBtn"></button>
                    <button type="button" class="kp-btn sm secondary" id="kp-mcp-copy-stdio" data-kp-plugin-i18n="mcp.copyStdioJsonBtn"></button>
                    <button type="button" class="kp-btn sm secondary" id="kp-mcp-copy-rest" data-kp-plugin-i18n="mcp.copyRestCurlBtn"></button>
                    <button type="button" class="kp-btn sm secondary" id="kp-mcp-copy-openapi" data-kp-plugin-i18n="mcp.copyOpenApiBtn"></button>
                    <button type="button" class="kp-btn sm secondary" id="kp-mcp-copy-ai-prompt" data-kp-plugin-i18n="mcp.copyAiPromptBtn"></button>
                    <button type="button" class="kp-btn sm primary" id="kp-mcp-test-api" data-kp-plugin-i18n="mcp.testApiBtn"></button>
                    <button type="button" class="kp-btn sm" id="kp-mcp-rotate-token" data-kp-plugin-i18n="mcp.rotateTokenBtn"></button>
                    <button type="button" class="kp-btn sm" id="kp-mcp-kill-switch" style="border-color:#e11d48;color:#e11d48;" data-kp-plugin-i18n="mcp.killSwitchBtn"></button>
                  </div>
                  <div id="kp-mcp-test-result" style="display:none;font-size:11.5px;padding:6px 10px;border-radius:6px;border:1px solid var(--border,hsl(240 5.9% 90%));background:var(--muted,rgba(0,0,0,0.03));"></div>
                  <div style="padding:10px 12px;border-radius:8px;border:1px solid var(--border,hsl(240 5.9% 90%));background:var(--muted,rgba(0,0,0,0.03));display:flex;flex-direction:column;gap:8px;">
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
                      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                        <strong style="font-size:12.5px;" data-kp-plugin-i18n="mcp.r18AccessTitle"></strong>
                        <span id="kp-mcp-r18-badge" class="kp-pill ok" data-kp-plugin-i18n="mcp.r18BadgeSafe"></span>
                      </div>
                    </div>
                    <div id="kp-mcp-r18-hint" data-kp-plugin-i18n="mcp.r18LockedSafeMode" class="kp-setting-desc" style="margin:0;font-size:11.5px;line-height:1.5;"></div>
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding-top:6px;border-top:1px dashed var(--border,hsl(240 5.9% 90%));">
                      <div>
                        <div style="font-size:12px;font-weight:600;" data-kp-plugin-i18n="mcp.allowWriteTitle"></div>
                        <div class="kp-setting-desc" style="margin:0;font-size:11.5px;" data-kp-plugin-i18n="mcp.allowWriteDesc"></div>
                      </div>
                      <label class="kp-switch"><input type="checkbox" id="kp-mcp-allow-write" /><span class="kp-slider"></span></label>
                    </div>
                    <div style="display:flex;flex-direction:column;gap:6px;padding-top:6px;border-top:1px dashed var(--border,hsl(240 5.9% 90%));">
                      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;">
                        <div>
                          <div style="font-size:12px;font-weight:600;" data-kp-plugin-i18n="mcp.localTokenTitle"></div>
                          <div class="kp-setting-desc" style="margin:0;font-size:11.5px;" data-kp-plugin-i18n="mcp.localTokenDesc"></div>
                        </div>
                        <label class="kp-switch"><input type="checkbox" id="kp-mcp-local-token-toggle" /><span class="kp-slider"></span></label>
                      </div>
                      <div id="kp-mcp-local-token-box" style="display:none;gap:8px;flex-wrap:wrap;align-items:center;font-size:12px;">
                        <span>Local Full Bearer: <code id="kp-mcp-local-token-val">-</code></span>
                        <button type="button" class="kp-btn sm secondary" id="kp-mcp-copy-local-token" data-kp-plugin-i18n="mcp.localTokenCopyBtn"></button>
                        <button type="button" class="kp-btn sm secondary" id="kp-mcp-copy-local-http" data-kp-plugin-i18n="mcp.localTokenCopyHttpBtn"></button>
                        <button type="button" class="kp-btn sm secondary" id="kp-mcp-copy-local-rest" data-kp-plugin-i18n="mcp.localTokenCopyRestBtn"></button>
                        <button type="button" class="kp-btn sm" id="kp-mcp-rotate-local-token" data-kp-plugin-i18n="mcp.localTokenRotateBtn"></button>
                      </div>
                    </div>
                    <div style="display:flex;flex-direction:column;gap:6px;padding-top:6px;border-top:1px dashed var(--border,hsl(240 5.9% 90%));">
                      <div style="font-size:12px;font-weight:600;" data-kp-plugin-i18n="mcp.r18KeywordsTitle"></div>
                      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
                        <input id="kp-mcp-keywords-input" class="kp-input" style="flex:1;min-width:200px;padding:5px 8px;font-size:12px;" placeholder="r-18, r18, 18禁, nsfw..." />
                        <button type="button" class="kp-btn sm secondary" id="kp-mcp-keywords-save" data-kp-plugin-i18n="mcp.r18KeywordsSaveBtn"></button>
                      </div>
                    </div>
                  </div>
                  <div style="padding:10px 12px;border-radius:8px;border:1px solid var(--border,hsl(240 5.9% 90%));background:var(--muted,rgba(0,0,0,0.02));display:flex;flex-direction:column;gap:6px;">
                    <div style="font-size:12px;font-weight:600;" data-kp-plugin-i18n="mcp.originsTitle"></div>
                    <div class="kp-setting-desc" style="margin:0;font-size:11.5px;" data-kp-plugin-i18n="mcp.originsDesc"></div>
                    <div style="display:flex;gap:8px;align-items:flex-start;flex-wrap:wrap;">
                      <textarea id="kp-mcp-origins-input" class="kp-textarea" rows="2" style="flex:1;min-width:220px;font-family:monospace;font-size:11.5px;padding:6px 8px;" placeholder="http://localhost:3000"></textarea>
                      <button type="button" class="kp-btn sm secondary" id="kp-mcp-origins-save" data-kp-plugin-i18n="mcp.originsSaveBtn"></button>
                    </div>
                  </div>
                  <div style="display:flex;flex-direction:column;gap:6px;">
                    <div class="kp-setting-desc" style="margin-top:0;font-size:12px;" data-kp-plugin-i18n="mcp.restEndpointsTitle"></div>
                    <div id="kp-mcp-rest-endpoints" style="display:flex;gap:6px;flex-wrap:wrap;"></div>
                  </div>
                  <div style="display:flex;flex-direction:column;gap:6px;">
                    <div class="kp-setting-desc" style="margin-top:0;font-size:12px;" data-kp-plugin-i18n="mcp.toolsTitle"></div>
                    <div id="kp-mcp-tools-list" style="display:flex;gap:6px;flex-wrap:wrap;"></div>
                  </div>
                  <div style="padding:10px 12px;border-radius:8px;border:1px solid var(--border,hsl(240 5.9% 90%));background:var(--muted,rgba(0,0,0,0.02));display:flex;flex-direction:column;gap:6px;">
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                      <div>
                        <strong style="font-size:12px;" data-kp-plugin-i18n="mcp.auditTitle"></strong>
                        <span id="kp-mcp-audit-summary" class="kp-setting-desc" style="margin-left:8px;font-size:11.5px;"></span>
                      </div>
                      <div style="display:flex;gap:6px;">
                        <button type="button" class="kp-btn sm secondary" id="kp-mcp-audit-refresh" data-kp-plugin-i18n="mcp.auditRefreshBtn"></button>
                        <button type="button" class="kp-btn sm" id="kp-mcp-audit-clear" data-kp-plugin-i18n="mcp.auditClearBtn"></button>
                      </div>
                    </div>
                    <div id="kp-mcp-audit-list" style="display:flex;flex-direction:column;gap:4px;max-height:170px;overflow-y:auto;"></div>
                  </div>
                </div>
              </div>
              <div id="kp-native-policy-card" class="kp-card" style="margin-bottom:0;">
                <div class="kp-card-top" style="align-items:center;">
                  <div>
                    <div class="kp-card-title" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                      <span data-kp-plugin-i18n="plugin.nativePolicyTitle"></span>
                      <span id="kp-native-policy-badge" class="kp-pill muted">OFF</span>
                    </div>
                    <div class="kp-setting-desc" style="margin-top:2px;" data-kp-plugin-i18n="plugin.nativePolicyDesc"></div>
                  </div>
                  <label class="kp-switch"><input type="checkbox" id="kp-native-policy-toggle" /><span class="kp-slider"></span></label>
                </div>
              </div>
            </div>
          </details>
        </div>
      </div>
    `;
    document.body.appendChild(pluginsModal);
    pluginsModal.querySelectorAll("[data-kp-plugin-i18n]").forEach((el) => {
      const key = el.getAttribute("data-kp-plugin-i18n");
      if (key) el.textContent = kpPluginT(key);
    });
    pluginsModal.querySelector("#kp-mcp-summary-badge").textContent = kpPluginT("mcp.summaryMcp", { state: "OFF" });
    pluginsModal.querySelector("#kp-rest-summary-badge").textContent = kpPluginT("mcp.summaryApi", { state: "OFF" });
    pluginsModal.querySelector("#kp-native-summary-badge").textContent = kpPluginT("mcp.summaryNative", { state: "OFF" });
    pluginsModal.querySelector("#kp-mcp-endpoint").textContent = `${getBridgeUrl()}/mcp`;
    pluginsModal.querySelector("#kp-mcp-rest-base").textContent = `${getBridgeUrl()}/api/v1`;
    pluginsModal.querySelector("#kp-mcp-r18-badge").textContent = kpPluginT("mcp.r18BadgeSafe");
    pluginsModal.querySelector("#kp-mcp-r18-hint").textContent = kpPluginT("mcp.r18HintSafe");
    pluginsModal.querySelector("#kp-mcp-audit-summary").textContent = kpPluginT("mcp.auditSummary", { count: 0, blocked: 0 });
    document.getElementById("kp-plugins-close").onclick = closePlusViews;

    pluginDetailModal = document.createElement("div");
    pluginDetailModal.className = "kp-overlay";
    pluginDetailModal.id = "kp-plugin-detail-modal";
    pluginDetailModal.innerHTML = `
      <div class="kp-drawer" role="region" aria-labelledby="kp-plugin-detail-title">
        <div class="kp-header">
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;min-width:0;">
            <button type="button" class="kp-btn ghost sm" id="kp-plugin-detail-back">← <span data-kp-plugin-i18n="plugin.backToList"></span></button>
            <span id="kp-plugin-detail-title" class="kp-page-title"></span>
            <span id="kp-plugin-detail-version" class="kp-badge secondary" style="display:none;"></span>
          </div>
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            <div id="kp-plugin-detail-actions" style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;"></div>
            <button type="button" class="kp-btn sm kp-modal-only-close" id="kp-plugin-detail-close"><span data-kp-label="close"></span></button>
          </div>
        </div>
        <div class="kp-separator kp-header-divider"></div>
        <div id="kp-pane-plugin-detail" class="kp-pane-body" style="padding:24px 48px;overflow-y:auto;max-width:100%;flex:1;display:flex;flex-direction:column;gap:14px;">
          <div id="kp-plugin-detail-meta" class="kp-setting-desc" style="margin-top:0;"></div>
          <div id="kp-plugin-detail-perms" style="display:flex;gap:6px;flex-wrap:wrap;"></div>
          <pre id="kp-plugin-detail-error" style="display:none;font-size:12.5px;white-space:pre-wrap;margin:0;padding:12px 14px;border-radius:8px;border:1px solid var(--destructive,#ef4444);background:rgba(225,29,72,0.08);color:#e11d48;"></pre>
          <div id="kp-plugin-detail-empty" class="kp-setting-desc" style="display:none;margin-top:0;padding:20px;border:1px dashed var(--border,hsl(240 5.9% 90%));border-radius:12px;"></div>
          <div id="kp-plugin-frames-layer"></div>
        </div>
      </div>
    `;
    document.body.appendChild(pluginDetailModal);
    pluginFramesLayer = document.getElementById("kp-plugin-frames-layer");
    document.getElementById("kp-plugin-detail-back").onclick = openPluginsView;
    document.getElementById("kp-plugin-detail-close").onclick = closePlusViews;
  }

  // plus/startup.js
  function mountUI() {
    const settings = loadSettings();
    if (new URLSearchParams(location.search).has("resetcss")) {
      settings.customCss = "";
      saveSettings(settings);
    }
    const environment = document.createElement("small");
    environment.id = "kp-environment";
    environment.textContent = "Plus · ?";
    environment.style.cssText = "position:fixed;bottom:4px;right:10px;z-index:2147483101;pointer-events:none;font:11px system-ui;color:var(--muted-foreground,#71717a);opacity:0.45;";
    document.body.append(environment);
    applyTheme(settings);
    probeCustomIcon();
    installStyles();
    createSettingsModal();
    createPluginModals();

    const syncInputs = bindThemeControls(settings);
    bindDashboardEvents(settings);
    bindMcpControls();
    bindMigration();
    bindPluginInstall();
    bindBridgePortControls();
    bindNavigation();
    bindShortcuts();
    initExtSettingsIo(syncInputs, saveShortcutCfg);
    bindUpdater();
    bindTraySettings();
    bindWindowEvents();

    renderAppShortcutEditor();
    setPluginBridgeControlsState(false);
    observeUI();
    startBridgePolling();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mountUI);
  } else {
    mountUI();
  }
})();
