const API_BASE = location.protocol === "http:" ? location.origin : "http://127.0.0.1:18321";
const API_PORT = (() => {
  try {
    return new URL(API_BASE).port || "18321";
  } catch {
    return "18321";
  }
})();
const ALLOWED_MESSAGE_ORIGINS = new Set([
  API_BASE,
  `http://localhost:${API_PORT}`,
  "tauri://localhost",
  "http://tauri.localhost",
  "https://tauri.localhost",
  location.origin,
]);

let _apiToken = "";
const COOKIE_SESSION_SENTINEL = "__cookie__";
let _tokenResolve = null;
let _tokenReadyPromise = new Promise((resolve) => {
  _tokenResolve = resolve;
});
let _bootstrapAuthStarted = false;

function resolveAuthenticatedToken(token) {
  _apiToken = token;
  const gate = document.getElementById("kap-token-gate");
  if (gate) gate.remove();
  if (_tokenResolve) {
    const resolve = _tokenResolve;
    _tokenResolve = null;
    resolve(_apiToken);
  }
}

function consumeHashExchangeCode() {
  try {
    const rawHash = String(location.hash || "");
    const match = /^#code=([a-f0-9]{64})$/.exec(rawHash);
    if (!match) return "";
    if (typeof history?.replaceState === "function") {
      history.replaceState(null, "", location.pathname + location.search);
    } else {
      location.hash = "";
    }
    return match[1];
  } catch {
    return "";
  }
}

async function checkExistingCookieSession() {
  try {
    const res = await fetch(API_BASE + "/api/dashboard-session/status", {
      method: "GET",
      redirect: "error",
      credentials: "same-origin",
      cache: "no-store",
    });
    if (!res.ok) return false;
    const data = await res.json();
    if (data?.ok === true && data?.authenticated === true) {
      resolveAuthenticatedToken(COOKIE_SESSION_SENTINEL);
      return true;
    }
  } catch {}
  return false;
}

async function exchangeDashboardCode(code) {
  if (!/^[a-f0-9]{64}$/.test(code)) throw new Error("Invalid exchange code");
  const res = await fetch(API_BASE + "/api/dashboard-session/exchange", {
    method: "POST",
    redirect: "error",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code }),
  });
  const data = res.ok ? await res.json() : null;
  if (data?.ok !== true || data.scope !== "dashboard" ||
      typeof data.sessionToken !== "string" || !/^kap_dash_[a-f0-9]{64}$/.test(data.sessionToken)) {
    throw new Error("Invalid dashboard session");
  }
  resolveAuthenticatedToken(data.sessionToken);
}

function resetApiToken(failedToken, errorMessage = "") {
  if (_apiToken && failedToken && _apiToken !== failedToken) return;
  _apiToken = "";
  appOrigin = null;
  if (!_tokenResolve) {
    _tokenReadyPromise = new Promise((resolve) => {
      _tokenResolve = resolve;
    });
  }
  showExchangeCodePrompt(errorMessage);
}

function showExchangeCodePrompt(errorMessage = "") {
  const existing = document.getElementById("kap-token-gate");
  if (existing) {
    if (errorMessage) {
      const errEl = existing.querySelector("[data-kap-token-error]");
      if (errEl) {
        errEl.textContent = errorMessage;
        errEl.style.display = "block";
      }
    }
    return;
  }
  if (_apiToken) return;
  if (!document.body) {
    window.addEventListener("DOMContentLoaded", () => showExchangeCodePrompt(errorMessage), { once: true });
    return;
  }
  const wrap = document.createElement("div");
  wrap.id = "kap-token-gate";
  wrap.style.cssText =
    "position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.72);display:flex;align-items:center;justify-content:center;";
  const form = document.createElement("form");
  form.style.cssText =
    "background:#1e1e24;color:#fff;padding:20px;border-radius:10px;min-width:320px;display:flex;flex-direction:column;gap:10px;font-family:system-ui,sans-serif;";
  const label = document.createElement("label");
  label.textContent = "KonoAsset-Plus の Web 管理画面用ワンタイムコード（30秒間有効）";
  const errEl = document.createElement("div");
  errEl.setAttribute("data-kap-token-error", "1");
  errEl.textContent = errorMessage;
  errEl.style.cssText = `color:#f87171;font-size:12px;display:${errorMessage ? "block" : "none"};`;
  const input = document.createElement("input");
  input.type = "password";
  input.autocomplete = "off";
  input.required = true;
  input.maxLength = 64;
  input.style.cssText = "padding:8px;border-radius:6px;border:1px solid #444;background:#111;color:#fff;";
  const btn = document.createElement("button");
  btn.type = "submit";
  btn.textContent = "Connect";
  btn.style.cssText = "padding:8px 12px;border-radius:6px;border:0;background:#0ea5e9;color:#fff;cursor:pointer;";
  form.append(label, errEl, input, btn);
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const code = input.value.trim();
    input.value = "";
    if (btn.disabled) return;
    btn.disabled = true;
    try {
      await exchangeDashboardCode(code);
    } catch {
      showExchangeCodePrompt("コードが無効か期限切れです。新しいコードを入力してください。");
    } finally {
      btn.disabled = false;
    }
  });
  wrap.append(form);
  document.body.append(wrap);
  input.focus();
}

async function getApiToken() {
  // 拡張機能の Origin には交換権限がないため、ローカルの管理画面で認証する。
  if (location.protocol === "chrome-extension:") {
    location.replace((await ensureDynamicApiBase()) + "/");
    return _tokenReadyPromise;
  }
  if (_apiToken) return _apiToken;
  if (!_bootstrapAuthStarted) {
    _bootstrapAuthStarted = true;
    (async () => {
      const hashCode = consumeHashExchangeCode();
      if (hashCode) {
        try {
          await exchangeDashboardCode(hashCode);
          return;
        } catch {}
      }
      if (await checkExistingCookieSession()) {
        return;
      }
      if (_apiToken) return;
      if (window.parent === window) {
        showExchangeCodePrompt();
      } else {
        setTimeout(() => {
          if (!_apiToken) showExchangeCodePrompt();
        }, 1500);
      }
    })();
  }
  return _tokenReadyPromise;
}

const ALLOWED_HIGHLIGHT_SELECTORS = new Set([
  "#kap-tutorial-target",
  "#settings",
  "#dash-lang-select",
  "#tab-organize",
  "#tab-autocat",
  "#tab-booth",
  "#tab-downloads",
  "#tab-outfits",
  "#tab-unity",
  "#tab-insights",
  "#tab-watcher",
  "#tab-backups",
  "#tab-settings",
  "[data-tab]",
  "[data-group]",
]);

function isAllowedMessageOrigin(origin) {
  if (!origin || origin === "null") return false;
  return ALLOWED_MESSAGE_ORIGINS.has(origin);
}

function safeHttpUrl(raw) {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : "";
  } catch {
    return "";
  }
}

const ALLOWED_DASHBOARD_THEMES = new Set([
  "light",
  "dark",
  "discord",
  "amoled",
  "sakura_dark",
  "sakura_light",
  "cyber",
]);

let _activeApiBase = API_BASE;
let _activeApiPort = API_PORT;
let _apiBaseReadyPromise = null;

async function ensureDynamicApiBase() {
  if (location.protocol !== "chrome-extension:") return _activeApiBase;
  if (!_apiBaseReadyPromise) {
    _apiBaseReadyPromise = (async () => {
      try {
        const portSync = globalThis.KapPortSync;
        if (portSync && typeof portSync.getStoredPort === "function") {
          const port = await portSync.getStoredPort();
          const valid = typeof portSync.isValidPort === "function"
            ? portSync.isValidPort(port)
            : Number.isInteger(Number(port)) && Number(port) >= 1024 && Number(port) <= 65535;
          if (valid) {
            _activeApiPort = String(port);
            _activeApiBase = `http://127.0.0.1:${_activeApiPort}`;
            ALLOWED_MESSAGE_ORIGINS.add(_activeApiBase);
            ALLOWED_MESSAGE_ORIGINS.add(`http://localhost:${_activeApiPort}`);
          }
        }
      } catch {}
      return _activeApiBase;
    })();
  }
  return _apiBaseReadyPromise;
}

function generateAuthHandshakeNonce() {
  const bytes = new Uint8Array(24);
  if (globalThis.crypto && typeof globalThis.crypto.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  return "";
}

function resolveParentTargetOrigin() {
  const candidates = [];
  if (typeof document !== "undefined" && typeof document.referrer === "string" && document.referrer.trim()) {
    try {
      candidates.push(new URL(document.referrer).origin);
    } catch {}
  }
  if (location.ancestorOrigins && location.ancestorOrigins.length > 0) {
    const ancestor = String(location.ancestorOrigins[0] || "").trim();
    if (ancestor) candidates.push(ancestor);
  }
  for (const origin of candidates) {
    if (isAllowedMessageOrigin(origin)) {
      return origin;
    }
  }
  return "";
}

let _authHandshakeNonce = "";
function sendBridgeReadyHandshake() {
  if (location.protocol !== "http:" || !window.parent || window.parent === window) return;
  const targetOrigin = resolveParentTargetOrigin();
  if (!targetOrigin) return;
  const nonce = generateAuthHandshakeNonce();
  if (!nonce) return;
  _authHandshakeNonce = nonce;
  try {
    window.parent.postMessage({ type: "kap-bridge-ready", nonce }, targetOrigin);
  } catch {}
}

function applyDashboardTheme(themeName) {
  if (typeof themeName !== "string") return;
  const normalized = themeName.trim();
  if (!ALLOWED_DASHBOARD_THEMES.has(normalized)) return;
  document.documentElement.dataset.theme = normalized;
  if (typeof applyDashboardAccent === "function") {
    applyDashboardAccent();
  }
}

// URLパラメータ(?theme=...)やKonoAsset+Plus親ウィンドウからのpostMessageで即座にテーマ同期
const _initThemeParam = new URLSearchParams(location.search).get("theme");
if (_initThemeParam) applyDashboardTheme(_initThemeParam);

const _i18n = window.KapI18n;
let appOrigin = null;
const _t = (k, v) => (_i18n ? _i18n.t(k, v) : k);
const _pendingUnityActions = new Map();

function invokeParentUnityAction(action, payload, outfitId) {
  if (window.parent === window || !appOrigin) {
    return null;
  }
  const reqId = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
  const enrichedPayload =
    (action === "send_asset" || action === "send_outfit") &&
    payload &&
    typeof payload === "object" &&
    !Array.isArray(payload) &&
    typeof displayedLibraryId === "string" &&
    displayedLibraryId
      ? { ...payload, libraryId: displayedLibraryId }
      : payload;
  return new Promise((resolve, reject) => {
    // ネイティブ確認ダイアログのユーザー確認時間を見込んで 5 分待機する
    const timer = setTimeout(() => {
      _pendingUnityActions.delete(reqId);
      reject(new Error("Host action timed out"));
    }, 300000);
    _pendingUnityActions.set(reqId, { resolve, reject, timer });
    window.parent.postMessage(
      { type: "kap-unity-action", requestId: reqId, action, payload: enrichedPayload, outfitId },
      appOrigin
    );
  });
}

window.addEventListener("message", (ev) => {
  if (!isAllowedMessageOrigin(ev.origin)) return;
  if (ev.source !== window.parent) return;
  if (ev?.data?.type === "kap-unity-action-result" && typeof ev.data.requestId === "string") {
    if (!appOrigin || ev.origin !== appOrigin) return;
    const pending = _pendingUnityActions.get(ev.data.requestId);
    if (!pending) return;
    _pendingUnityActions.delete(ev.data.requestId);
    clearTimeout(pending.timer);
    if (ev.data.ok) {
      pending.resolve(ev.data.data || {});
    } else {
      pending.reject(new Error(ev.data.error || `HTTP ${ev.data.status || 500}`));
    }
    return;
  }
  if (ev?.data?.type === "kap-bridge-code" && typeof ev.data.code === "string") {
    if (
      typeof ev.data.nonce !== "string" ||
      !_authHandshakeNonce ||
      ev.data.nonce !== _authHandshakeNonce
    ) {
      return;
    }
    if (ev.origin !== resolveParentTargetOrigin()) return;
    _authHandshakeNonce = "";
    exchangeDashboardCode(ev.data.code.trim())
      .then(() => { appOrigin = ev.origin; })
      .catch(() => showExchangeCodePrompt("コードを交換できませんでした。管理画面を開き直してください。"));
    return;
  }
  if (ev?.data?.type === "konoasset-plus-theme" && ev.data.theme) {
    applyDashboardTheme(ev.data.theme);
  } else if (ev?.data?.type === "konoassets-plus-accent" && ev.data.accent) {
    applyDashboardAccent(ev.data.accent);
  } else if (ev?.data?.type === "konoassets-plus-lang" && ev.data.lang && _i18n) {
    _i18n.setLang(ev.data.lang).then((norm) => {
      const sel = document.getElementById("dash-lang-select");
      if (sel) sel.value = norm;
      if (typeof chrome !== "undefined" && chrome?.storage?.local) {
        chrome.storage.local.set({ ui_lang: norm });
      }
    });
  } else if (ev?.data?.type === "kap-tutorial-navigate") {
    if (ev.data.tab && TAB_TO_GROUP[ev.data.tab]) {
      switchTab(ev.data.tab);
    } else if (ev.data.group && GROUP_DEFAULT_TAB[ev.data.group]) {
      switchGroup(ev.data.group);
    }
    if (typeof ev.data.highlight === "string" && ALLOWED_HIGHLIGHT_SELECTORS.has(ev.data.highlight)) {
      const target = document.querySelector(ev.data.highlight);
      if (target) {
        target.scrollIntoView({ behavior: "smooth", block: "center" });
        target.style.outline = "2px solid var(--accent)";
        target.style.outlineOffset = "4px";
        setTimeout(() => {
          target.style.outline = "";
          target.style.outlineOffset = "";
        }, 2400);
      }
    }
  }
});

sendBridgeReadyHandshake();

let allAssetsCache = [];
let unityProjectsCache = [];

const TAB_TO_GROUP = {
  organize: "assets",
  autocat: "assets",
  booth: "import",
  downloads: "import",
  outfits: "outfit_unity",
  unity: "outfit_unity",
  insights: "maintenance",
  watcher: "maintenance",
  backups: "maintenance",
  settings: "settings",
};
const GROUP_DEFAULT_TAB = {
  assets: "organize",
  import: "booth",
  outfit_unity: "outfits",
  maintenance: "insights",
  settings: "settings",
};
let activeGroup = "assets";
let activeTab = "organize";

function showToast(message, type = "info", durationMs = 4200) {
  const container = document.getElementById("kap-toast-container");
  if (!container) return;
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  const msg = document.createElement("span");
  msg.textContent = String(message ?? "");
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "toast-close";
  closeBtn.textContent = "×";
  closeBtn.setAttribute("aria-label", _t("dash.toast.close"));
  const remove = () => {
    el.classList.add("fade-out");
    setTimeout(() => el.remove(), 260);
  };
  closeBtn.addEventListener("click", remove);
  el.append(msg, closeBtn);
  container.appendChild(el);
  if (durationMs > 0) {
    setTimeout(remove, durationMs);
  }
}

function updateGroupSubtabs(groupName) {
  activeGroup = groupName;
  document.querySelectorAll(".group-tab").forEach((g) => {
    g.classList.toggle("active", g.dataset.group === groupName);
  });
}

function closeMobileSidebar() {
  document.getElementById("app-sidebar")?.classList.remove("open");
  document.getElementById("sidebar-backdrop")?.classList.remove("open");
}

function syncUrlState() {
  try {
    const params = new URLSearchParams(location.search);
    const setOrDel = (key, val, defVal = "") => {
      if (val && val !== defVal) params.set(key, val);
      else params.delete(key);
    };
    setOrDel("tab", activeTab, "organize");
    setOrDel("q", document.getElementById("filter-query")?.value.trim() || "");
    setOrDel("mode", document.getElementById("filter-mode")?.value || "all", "all");
    setOrDel("type", document.getElementById("filter-type")?.value || "");
    setOrDel("compat", document.getElementById("filter-avatar-compat")?.value || "");
    const mfEl = document.getElementById("filter-include-manual-fit");
    if (mfEl && !mfEl.checked) params.set("mf", "0");
    else params.delete("mf");
    setOrDel("sort", document.getElementById("sort-mode")?.value || "relevance", "relevance");
    setOrDel("ref", document.getElementById("sort-ref-avatar")?.value || "");
    setOrDel("view", assetsViewMode, "list");
    const qs = params.toString();
    const nextUrl = `${location.pathname}${qs ? `?${qs}` : ""}${location.hash}`;
    history.replaceState(null, "", nextUrl);
  } catch {}
}

let pendingUrlCompat = null;
let pendingUrlRef = null;

function restoreUrlState() {
  try {
    const params = new URLSearchParams(location.search);
    const mode = params.get("mode");
    if (mode && document.getElementById("filter-mode")) {
      document.getElementById("filter-mode").value = mode;
    }
    const type = params.get("type");
    if (type !== null && document.getElementById("filter-type")) {
      document.getElementById("filter-type").value = type;
      document.querySelectorAll('input[name="sidebar-type"]').forEach((r) => {
        r.checked = r.value === type;
      });
    }
    const q = params.get("q");
    if (q !== null && document.getElementById("filter-query")) {
      document.getElementById("filter-query").value = q;
    }
    const mf = params.get("mf");
    if (mf === "0" && document.getElementById("filter-include-manual-fit")) {
      document.getElementById("filter-include-manual-fit").checked = false;
    }
    const sort = params.get("sort");
    if (sort && document.getElementById("sort-mode")) {
      document.getElementById("sort-mode").value = sort;
    }
    const view = params.get("view");
    if (view === "tile" || view === "list") {
      assetsViewMode = view;
    }
    pendingUrlCompat = params.get("compat") || null;
    pendingUrlRef = params.get("ref") || null;
    const tab = params.get("tab");
    if (tab && TAB_TO_GROUP[tab]) {
      switchTab(tab, false);
    }
  } catch {}
}

function updateTopbarPageTitle() {
  const isOrganize = activeTab === "organize";
  const titleEl = document.getElementById("topbar-page-title");
  if (!titleEl) return;
  titleEl.classList.toggle("hidden", isOrganize);
  if (!isOrganize) {
    const activeBtn = document.querySelector(`.tab[data-tab="${activeTab}"]`);
    if (activeBtn) titleEl.textContent = activeBtn.textContent.trim();
  }
}

function switchTab(tabName, syncUrl = true) {
  const groupName = TAB_TO_GROUP[tabName] || "assets";
  activeTab = tabName;
  updateGroupSubtabs(groupName);
  document.querySelectorAll(".tab").forEach((b) => {
    const isAct = b.dataset.tab === tabName;
    b.classList.toggle("active", isAct);
  });
  document.querySelectorAll("section.panel").forEach((p) => {
    p.classList.toggle("hidden", p.id !== `tab-${tabName}`);
  });
  const isOrganize = tabName === "organize";
  document.getElementById("sidebar-asset-filters")?.classList.toggle("hidden", !isOrganize);
  document.getElementById("topbar-assets")?.classList.toggle("hidden", !isOrganize);
  updateTopbarPageTitle();
  closeMobileSidebar();
  if (syncUrl) syncUrlState();
}

function switchGroup(groupName) {
  const targetTab = GROUP_DEFAULT_TAB[groupName] || "organize";
  switchTab(targetTab);
}

let displayedLibraryId = null;
let libraryChanged = false;
const thumbUrlCache = new Map();
const thumbPending = new Map();

function clearThumbCache() {
  for (const url of thumbUrlCache.values()) {
    if (url) URL.revokeObjectURL(url);
  }
  thumbUrlCache.clear();
  thumbPending.clear();
}

function invalidateLibrary(key = "dash.library.changed") {
  if (libraryChanged) return;
  libraryChanged = true;
  clearThumbCache();
  outfitSelectedAssetIds.clear();
  document.querySelectorAll("input:checked").forEach(el => { el.checked = false; });
  document.querySelectorAll("select").forEach(el => { el.selectedIndex = -1; });
  const dialog = document.createElement("dialog");
  const message = document.createElement("p");
  message.textContent = _t(key);
  const reload = document.createElement("button");
  reload.textContent = _t("dash.library.reload");
  reload.onclick = () => location.reload();
  dialog.append(message, reload);
  dialog.oncancel = event => event.preventDefault();
  document.body.append(dialog);
  dialog.showModal();
}

async function api(path, options = {}) {
  if (libraryChanged || (options.method === "POST" && !displayedLibraryId)) {
    throw new Error(_t("dash.library.changed"));
  }
  const base = await ensureDynamicApiBase();
  const { _tokenRetryCount = 0, ...fetchOptions } = options;
  const headers = { "Content-Type": "application/json", ...(fetchOptions.headers || {}) };
  const token = await getApiToken();
  if (token && token !== COOKIE_SESSION_SENTINEL) headers["X-KonoAsset-Token"] = token;
  if (displayedLibraryId) headers["X-KonoAsset-Library-Id"] = displayedLibraryId;
  const res = await fetch(`${base}${path}`, {
    ...fetchOptions,
    credentials: "same-origin",
    headers,
  });
  let data = {};
  try {
    data = await res.json();
  } catch {
    data = {};
  }
  if (res.status === 401 && location.protocol !== "chrome-extension:" && _tokenRetryCount < 3) {
    resetApiToken(token, data.error || "セッションが切れました。新しいコードを入力してください。");
    return api(path, { ...fetchOptions, _tokenRetryCount: _tokenRetryCount + 1 });
  }
  if (data.code === "target_mismatch" || (path === "/api/config" && data.libraryManaged && data.targetMatch === false)) {
    invalidateLibrary("dash.library.mismatch");
    throw new Error(_t("dash.library.mismatch"));
  }
  if (data.code === "library_changed" || (data.libraryId && displayedLibraryId && data.libraryId !== displayedLibraryId)) {
    invalidateLibrary();
    throw new Error(_t("dash.library.changed"));
  }
  if (libraryChanged) throw new Error(_t("dash.library.changed"));
  if (path === "/api/config" && res.ok && data.libraryId) displayedLibraryId ??= data.libraryId;
  if (!res.ok) {
    const msg = _i18n ? _i18n.formatError(res.status, data.error) : (data.error || `HTTP ${res.status}`);
    throw new Error(msg);
  }
  return data;
}

// --- ストレージ容量の見える化 ＆ ポリゴン数・スペック ---

async function reloadAll() {
  await loadConfig();
  await Promise.all([
    loadHealth(),
    loadAssets(),
    loadAutoCatRules(),
    loadSharedBodies(),
    loadUnityProjects(),
    loadUnityHistory(),
    loadBoothCrawl(),
    loadQueue(),
    loadBackups(),
    loadUpdates(),
    loadStorageAnalysis(),
  ]);
  refreshOutfitPickers();
  await loadOutfits();
}

restoreUrlState();
reloadAll();


/* === KonoAsset+Plus Accent Sync & Backup Manager (MV3 CSP-safe) === */
const _KAP_ACCENT_KEY = "konoassets_plus_accent_theme";

function applyDashboardAccent(mode, buttons = document.querySelectorAll("button")) {
  const effective = mode || localStorage.getItem(_KAP_ACCENT_KEY) || "skyblue";
  if (mode) {
    try {
      localStorage.setItem(_KAP_ACCENT_KEY, mode);
    } catch {}
  }
  // CSP (style-src 'self'; style-src-attr 'unsafe-inline') 準拠のため、
  // <style> 要素ではなく :root のインライン CSS 変数でアクセント色を同期する。
  const rootStyle = document.documentElement.style;
  const theme = document.documentElement.dataset.theme || "";
  const isDarkTheme = ["dark", "amoled", "discord", "sakura_dark", "cyber"].includes(theme);
  if (effective === "pink") {
    rootStyle.setProperty("--accent", "#e11d48");
    rootStyle.setProperty("--accent-hover", "#be123c");
    rootStyle.setProperty("--primary", "#e11d48");
    rootStyle.setProperty("--accent-soft", isDarkTheme ? "rgba(244, 63, 94, 0.2)" : "rgba(225, 29, 72, 0.12)");
    rootStyle.setProperty("--accent-soft-text", isDarkTheme ? "#fda4af" : "#be123c");
  } else {
    rootStyle.setProperty("--accent", "#0ea5e9");
    rootStyle.setProperty("--accent-hover", "#0284c7");
    rootStyle.setProperty("--primary", "#0ea5e9");
    rootStyle.setProperty("--accent-soft", isDarkTheme ? "rgba(14, 165, 233, 0.2)" : "#e0f2fe");
    rootStyle.setProperty("--accent-soft-text", isDarkTheme ? "#7dd3fc" : "#0369a1");
  }
  buttons.forEach((btn) => {
    if (btn.classList.contains("tab") || btn.classList.contains("group-tab") || btn.classList.contains("ghost") || btn.classList.contains("secondary")) return;
    if (btn.dataset.kapOrigBg === undefined) {
      const bg = getComputedStyle(btn).backgroundColor;
      const m = bg.match(/\d+/g);
      if (m) {
        const [r, g, b] = m.map(Number);
        if (r > 180 && g < 110 && b > 60) {
          btn.dataset.kapOrigBg = bg;
        }
      }
    }
    if (btn.dataset.kapOrigBg) {
      if (effective === "skyblue") {
        btn.style.setProperty("background", "#0ea5e9", "important");
        btn.style.setProperty("border-color", "#0ea5e9", "important");
        btn.style.setProperty("color", "#ffffff", "important");
      } else {
        btn.style.removeProperty("background");
        btn.style.removeProperty("border-color");
        btn.style.removeProperty("color");
      }
    }
  });
}

function injectKapBackupButtons(buttons) {
  const createBtn = buttons.find(
    (b) => b.id === "btn-create-backup" || b.dataset.kapRole === "create-backup" || b.textContent.trim() === "スナップショット作成"
  );
  if (createBtn && !document.getElementById("kap-prune-backups-btn")) {
    createBtn.dataset.kapRole = "create-backup";
    const pruneBtn = document.createElement("button");
    pruneBtn.type = "button";
    pruneBtn.id = "kap-prune-backups-btn";
    pruneBtn.className = "secondary";
    pruneBtn.setAttribute("data-i18n", "dash.backup.pruneBtn");
    pruneBtn.textContent = _t("dash.backup.pruneBtn");
    pruneBtn.onclick = async () => {
      if (!confirm(_t("dash.backup.pruneConfirm"))) return;
      try {
        const res = await api("/api/backups/prune", {
          method: "POST",
          body: JSON.stringify({ keep: 10 }),
        });
        if (!res.ok) throw new Error(res.error || "prune failed");
        showToast(_t("dash.backup.pruneDone", { deleted: (res.deleted || []).length, kept: res.kept ?? 0 }), "ok");
        await loadBackups();
        await loadHealth();
      } catch (e) {
        showToast(_t("dash.backup.pruneFailed", { error: e.message }), "error");
      }
    };
    createBtn.insertAdjacentElement("afterend", pruneBtn);
  }

  buttons.forEach((btn) => {
    if (btn.dataset.kapRole !== "restore-backup" && btn.textContent.trim() !== "この時点へ復元") return;
    btn.dataset.kapRole = "restore-backup";
    if (btn.parentElement && btn.parentElement.querySelector(".kap-del-backup-btn")) return;
    const tr = btn.closest("tr");
    const bid = tr && tr.cells && tr.cells[0] ? tr.cells[0].textContent.trim() : "";
    if (!bid) return;
    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "secondary kap-del-backup-btn";
    delBtn.style.marginLeft = "6px";
    delBtn.setAttribute("data-i18n", "dash.backup.deleteBtn");
    delBtn.textContent = _t("dash.backup.deleteBtn");
    delBtn.onclick = async () => {
      if (!confirm(_t("dash.backup.deleteConfirm", { id: bid }))) return;
      try {
        const res = await api("/api/backups/delete", {
          method: "POST",
          body: JSON.stringify({ backup_id: bid }),
        });
        if (!res.ok) throw new Error(res.error || "delete failed");
        if (tr) tr.remove();
        showToast(_t("dash.backup.deleteBtn") + ": " + bid, "ok");
        await loadHealth();
      } catch (e) {
        showToast(_t("dash.backup.deleteFailed", { error: e.message }), "error");
      }
    };
    btn.insertAdjacentElement("afterend", delBtn);
  });
}

if (_i18n && typeof _i18n.onChange === "function") {
  _i18n.onChange(() => {
    updateTopbarPageTitle();
    populateAvatarSelects();
    renderAssetsTable();
    renderBoothCrawlTable();
    refreshOutfitPickers();
    loadHealth();
    loadOutfits();
    loadUpdates();
    loadUnityProjects();
    loadUnityHistory();
    loadQueue();
    loadBackups();
  });
}

(async () => {
  const langSel = document.getElementById("dash-lang-select");
  if (_i18n) {
    let initLang = new URLSearchParams(location.search).get("lang") || "";
    if (!initLang) {
      try {
        const cfg = await api("/api/config");
        if (cfg.ui_lang) initLang = cfg.ui_lang;
      } catch {}
    }
    if (!initLang && typeof chrome !== "undefined" && chrome?.storage?.local) {
      initLang = await new Promise((resolve) => {
        chrome.storage.local.get({ ui_lang: "" }, (st) => resolve(st.ui_lang || ""));
      });
    }
    const norm = await _i18n.setLang(initLang || localStorage.getItem("kap-lang") || navigator.language || "ja");
    updateTopbarPageTitle();
    localStorage.setItem("kap-lang", norm);
    if (langSel) {
      langSel.value = norm;
      let selection = 0;
      langSel.addEventListener("change", async (e) => {
        const id = ++selection;
        const next = await _i18n.setLang(e.target.value);
        if (id !== selection) return;
        langSel.value = next;
        localStorage.setItem("kap-lang", next);
        if (window.parent !== window && appOrigin) {
          window.parent.postMessage({ type: "kap-dashboard-language", lang: next }, appOrigin);
        }
        if (typeof chrome !== "undefined" && chrome?.storage?.local) {
          chrome.storage.local.set({ ui_lang: next });
        }
        try {
          await api("/api/config", {
            method: "POST",
            body: JSON.stringify({ ui_lang: next }),
          });
        } catch (err) {
          showToast(_t("dash.common.saveError", { error: err.message }), "error");
        }
      });
      if (window.parent === window) {
        window.addEventListener("focus", async () => {
          const before = langSel.value;
          try {
            const { ui_lang } = await api("/api/config");
            if (ui_lang && ui_lang !== before && langSel.value === before) {
              langSel.value = await _i18n.setLang(ui_lang);
            }
          } catch { /* Preserve the current language while offline. */ }
        });
      }
    }
  }
})();

(() => {
  let scheduled = null;
  const pending = new Set();
  const update = (buttons) => {
    applyDashboardAccent(undefined, buttons);
    injectKapBackupButtons(buttons);
  };
  const schedule = (records) => {
    for (const { target, addedNodes } of records) {
      const owner = target.closest?.("button");
      if (owner) pending.add(owner);
      for (const node of addedNodes) {
        if (node.nodeType !== 1) continue;
        if (node.matches("button")) pending.add(node);
        else node.querySelectorAll("button").forEach(btn => pending.add(btn));
      }
    }
    if (scheduled || !pending.size) return;
    scheduled = setTimeout(() => {
      scheduled = null;
      const buttons = Array.from(pending).filter(btn => btn.isConnected);
      pending.clear();
      if (buttons.length) update(buttons);
    }, 220);
  };
  update(Array.from(document.querySelectorAll("button")));
  new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true });
  window.addEventListener("storage", event => {
    if (event.key === _KAP_ACCENT_KEY || event.key === null) applyDashboardAccent();
  });
})();

document.getElementById("copy-token").onclick = async () => navigator.clipboard.writeText(await getApiToken());
