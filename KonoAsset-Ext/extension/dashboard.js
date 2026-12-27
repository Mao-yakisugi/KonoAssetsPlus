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
let _tokenResolve = null;
let _tokenReadyPromise = new Promise((resolve) => {
  _tokenResolve = resolve;
});

async function exchangeDashboardCode(code) {
  if (!/^[a-f0-9]{64}$/.test(code)) throw new Error("Invalid exchange code");
  const res = await fetch(API_BASE + "/api/dashboard-session/exchange", {
    method: "POST",
    redirect: "error",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code }),
  });
  const data = res.ok ? await res.json() : null;
  if (data?.ok !== true || data.scope !== "dashboard" ||
      typeof data.sessionToken !== "string" || !/^kap_dash_[a-f0-9]{64}$/.test(data.sessionToken)) {
    throw new Error("Invalid dashboard session");
  }
  _apiToken = data.sessionToken;
  const gate = document.getElementById("kap-token-gate");
  if (gate) gate.remove();
  if (_tokenResolve) {
    const resolve = _tokenResolve;
    _tokenResolve = null;
    resolve(_apiToken);
  }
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
  if (window.parent === window) {
    showExchangeCodePrompt();
  } else {
    setTimeout(() => {
      if (!_apiToken) showExchangeCodePrompt();
    }, 1500);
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
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      _pendingUnityActions.delete(reqId);
      reject(new Error("Unity host action timed out"));
    }, 15000);
    _pendingUnityActions.set(reqId, { resolve, reject, timer });
    window.parent.postMessage(
      { type: "kap-unity-action", requestId: reqId, action, payload, outfitId },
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

function switchTab(tabName, syncUrl = true) {
  const groupName = TAB_TO_GROUP[tabName] || "assets";
  activeTab = tabName;
  updateGroupSubtabs(groupName);
  let activeLabel = "";
  document.querySelectorAll(".tab").forEach((b) => {
    const isAct = b.dataset.tab === tabName;
    b.classList.toggle("active", isAct);
    if (isAct) activeLabel = b.textContent.trim();
  });
  document.querySelectorAll("section.panel").forEach((p) => {
    p.classList.toggle("hidden", p.id !== `tab-${tabName}`);
  });
  const isOrganize = tabName === "organize";
  document.getElementById("sidebar-asset-filters")?.classList.toggle("hidden", !isOrganize);
  document.getElementById("topbar-assets")?.classList.toggle("hidden", !isOrganize);
  const titleEl = document.getElementById("topbar-page-title");
  if (titleEl) {
    titleEl.classList.toggle("hidden", isOrganize);
    if (!isOrganize) titleEl.textContent = activeLabel;
  }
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
  if (token) headers["X-KonoAsset-Token"] = token;
  if (displayedLibraryId) headers["X-KonoAsset-Library-Id"] = displayedLibraryId;
  const res = await fetch(`${base}${path}`, {
    ...fetchOptions,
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

function splitCsv(val) {
  return val
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function esc(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function formatAssetType(assetType) {
  const map = {
    Avatar: "dash.type.avatar",
    AvatarWearable: "dash.type.wearable",
    WorldObject: "dash.type.world",
    OtherAsset: "dash.type.other",
  };
  const fallback = {
    Avatar: "アバター",
    AvatarWearable: "衣装・小物",
    WorldObject: "ワールド",
    OtherAsset: "その他",
  };
  const key = map[assetType];
  if (!key) return String(assetType || "");
  const translated = _t(key);
  return translated && translated !== key ? translated : fallback[assetType];
}

const ALLOWED_ASSET_TYPES = new Set(["Avatar", "AvatarWearable", "WorldObject", "OtherAsset"]);

function safeAssetTypeClass(assetType) {
  return ALLOWED_ASSET_TYPES.has(assetType) ? assetType : "OtherAsset";
}

function domEl(tag, opts = {}, ...children) {
  const el = document.createElement(tag);
  if (opts.className) el.className = opts.className;
  if (opts.id) el.id = opts.id;
  if (opts.text !== undefined) el.textContent = String(opts.text);
  if (opts.type) el.type = opts.type;
  if (opts.value !== undefined) el.value = String(opts.value);
  if (opts.checked !== undefined) el.checked = Boolean(opts.checked);
  if (opts.colSpan !== undefined) el.colSpan = opts.colSpan;
  if (opts.href) el.href = opts.href;
  if (opts.target) el.target = opts.target;
  if (opts.rel) el.rel = opts.rel;
  if (opts.style) el.style.cssText = opts.style;
  if (opts.attrs) {
    for (const [k, v] of Object.entries(opts.attrs)) {
      if (v !== undefined && v !== null) el.setAttribute(k, String(v));
    }
  }
  if (opts.dataset) {
    for (const [k, v] of Object.entries(opts.dataset)) {
      if (v !== undefined && v !== null) el.dataset[k] = String(v);
    }
  }
  for (const ch of children) {
    if (ch === null || ch === undefined || ch === false) continue;
    el.appendChild(typeof ch === "string" ? document.createTextNode(ch) : ch);
  }
  return el;
}

function createBadge(text, variant = "", style = "") {
  return domEl("span", { className: variant ? `badge ${variant}` : "badge", text, style });
}

function createEmptyRow(colSpan, text) {
  return domEl("tr", {}, domEl("td", { colSpan, className: "muted", text }));
}

function svgEl(tag, attrs = {}) {
  const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

function createThumbPlaceholderSvg(assetType) {
  const svg = svgEl("svg", {
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "1.8",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
  });
  if (assetType === "Avatar") {
    svg.appendChild(svgEl("circle", { cx: "12", cy: "8", r: "4" }));
    svg.appendChild(svgEl("path", { d: "M5 20a7 7 0 0 1 14 0" }));
  } else if (assetType === "AvatarWearable") {
    svg.appendChild(svgEl("path", { d: "M12 5a2 2 0 1 1 2 2c0 1.2-2 1.5-2 3" }));
    svg.appendChild(svgEl("path", { d: "M3 18l9-7 9 7a1 1 0 0 1-.6 1.8H3.6A1 1 0 0 1 3 18z" }));
  } else if (assetType === "WorldObject") {
    svg.appendChild(svgEl("circle", { cx: "12", cy: "12", r: "9" }));
    svg.appendChild(svgEl("path", { d: "M3.6 9h16.8M3.6 15h16.8M12 3a13 13 0 0 1 0 18M12 3a13 13 0 0 0 0 18" }));
  } else {
    svg.appendChild(svgEl("path", { d: "M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" }));
    svg.appendChild(svgEl("polyline", { points: "3.27 6.96 12 12.01 20.73 6.96" }));
    svg.appendChild(svgEl("line", { x1: "12", y1: "22.08", x2: "12", y2: "12" }));
  }
  return svg;
}

async function fetchThumbUrl(assetId) {
  if (libraryChanged || !assetId) return null;
  if (thumbUrlCache.has(assetId)) return thumbUrlCache.get(assetId);
  if (thumbPending.has(assetId)) return thumbPending.get(assetId);
  const promise = (async () => {
    try {
      const headers = {};
      const token = await getApiToken();
      if (token) headers["X-KonoAsset-Token"] = token;
      if (displayedLibraryId) headers["X-KonoAsset-Library-Id"] = displayedLibraryId;
      const base = await ensureDynamicApiBase();
      const res = await fetch(`${base}/api/assets/${encodeURIComponent(assetId)}/thumbnail`, { headers });
      if (!res.ok) {
        thumbUrlCache.set(assetId, null);
        return null;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      thumbUrlCache.set(assetId, url);
      return url;
    } catch {
      thumbUrlCache.set(assetId, null);
      return null;
    } finally {
      thumbPending.delete(assetId);
    }
  })();
  thumbPending.set(assetId, promise);
  return promise;
}

function hydrateThumbElement(el) {
  if (!el || el.dataset.thumbLoaded === "1") return;
  const assetId = el.dataset.thumbId;
  if (!assetId) return;
  el.dataset.thumbLoaded = "1";
  fetchThumbUrl(assetId).then((url) => {
    if (!url || !el.isConnected) return;
    const img = document.createElement("img");
    img.src = url;
    img.alt = "";
    img.loading = "lazy";
    el.replaceChildren(img);
  });
}

let thumbObserver = null;
function observeThumbnails(root) {
  if (!root) return;
  const nodes = root.querySelectorAll("[data-thumb-id]");
  if (!nodes.length) return;
  if (typeof IntersectionObserver !== "function") {
    nodes.forEach(hydrateThumbElement);
    return;
  }
  if (!thumbObserver) {
    thumbObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          thumbObserver.unobserve(entry.target);
          hydrateThumbElement(entry.target);
        }
      },
      { rootMargin: "220px" }
    );
  }
  nodes.forEach((el) => {
    const cached = thumbUrlCache.get(el.dataset.thumbId);
    if (cached) {
      hydrateThumbElement(el);
    } else if (cached !== null) {
      thumbObserver.observe(el);
    }
  });
}

function createThumbBoxElement(asset, extraClass = "", openInfoId = "") {
  const hasImg = Boolean(asset?.description?.imageFilename);
  const typeCls = `type-${safeAssetTypeClass(asset?.assetType)}`;
  const dataset = {};
  if (hasImg && asset?.id) dataset.thumbId = asset.id;
  if (openInfoId) dataset.openInfo = openInfoId;
  const cls = ["asset-thumb", typeCls, extraClass].filter(Boolean).join(" ");
  return domEl("div", { className: cls, dataset }, createThumbPlaceholderSvg(asset?.assetType));
}

function createLicenseBadgesFragment(lic) {
  const frag = document.createDocumentFragment();
  if (!lic) {
    const label = _t("dash.lic.unsetFull") !== "dash.lic.unsetFull" ? _t("dash.lic.unsetFull") : _t("dash.lic.unset");
    frag.appendChild(createBadge(label, "warn"));
    return frag;
  }
  const mapTri = { ok: ["OK", "ok"], ng: ["NG", "danger"], conditional: [_t("dash.lic.cond"), "warn"] };
  const mapCred = {
    required: [_t("dash.lic.creditRequired"), "warn"],
    optional: [_t("dash.lic.creditOptional"), "ok"],
    not_required: [_t("dash.lic.creditNone"), "ok"],
  };
  const badges = [];
  if (mapTri[lic.allow_modify]) {
    const [txt, cls] = mapTri[lic.allow_modify];
    badges.push(createBadge(_t("dash.lic.modify", { val: txt }), cls));
  }
  if (mapTri[lic.allow_redistribute]) {
    const [txt, cls] = mapTri[lic.allow_redistribute];
    badges.push(createBadge(_t("dash.lic.redist", { val: txt }), cls));
  }
  if (mapTri[lic.allow_commercial]) {
    const [txt, cls] = mapTri[lic.allow_commercial];
    badges.push(createBadge(_t("dash.lic.commercial", { val: txt }), cls));
  }
  if (mapCred[lic.require_credit]) {
    const [txt, cls] = mapCred[lic.require_credit];
    badges.push(createBadge(txt, cls));
  }
  if (!badges.length) {
    frag.appendChild(createBadge(_t("dash.lic.unset"), "warn"));
  } else {
    badges.forEach((b, i) => {
      if (i > 0) frag.appendChild(document.createTextNode(" "));
      frag.appendChild(b);
    });
  }
  const safeLicenseUrl = safeHttpUrl(lic.license_url);
  if (safeLicenseUrl || lic.notes) {
    const extraDiv = domEl("div", { className: "muted", style: "margin-top:3px;white-space:normal;" });
    if (safeLicenseUrl) {
      extraDiv.appendChild(domEl("a", { href: safeLicenseUrl, target: "_blank", rel: "noopener noreferrer", text: _t("dash.lic.termsLink") }));
    }
    if (safeLicenseUrl && lic.notes) extraDiv.appendChild(document.createTextNode(" / "));
    if (lic.notes) extraDiv.appendChild(document.createTextNode(String(lic.notes)));
    frag.appendChild(extraDiv);
  }
  return frag;
}

// グループタブ・サブタブ切り替え
document.querySelectorAll(".group-tab").forEach((btn) => {
  btn.addEventListener("click", () => switchGroup(btn.dataset.group));
});
document.querySelectorAll(".tab").forEach((btn) => {
  btn.addEventListener("click", () => switchTab(btn.dataset.tab));
});
document.getElementById("btn-mobile-menu")?.addEventListener("click", () => {
  document.getElementById("app-sidebar")?.classList.toggle("open");
  document.getElementById("sidebar-backdrop")?.classList.toggle("open");
});
document.getElementById("sidebar-backdrop")?.addEventListener("click", closeMobileSidebar);
document.getElementById("btn-quick-import")?.addEventListener("click", () => switchTab("booth"));
document.getElementById("btn-toggle-bulk")?.addEventListener("click", () => {
  document.getElementById("bulk-drawer")?.classList.toggle("hidden");
});
document.getElementById("btn-close-bulk")?.addEventListener("click", () => {
  document.getElementById("bulk-drawer")?.classList.add("hidden");
});

function updateBulkToggleLabel() {
  const btn = document.getElementById("btn-toggle-bulk");
  if (!btn) return;
  const count = document.querySelectorAll(".asset-check:checked").length;
  const base = _t("dash.bulk.toggleBtn") !== "dash.bulk.toggleBtn" ? _t("dash.bulk.toggleBtn") : "一括編集";
  btn.textContent = count > 0 ? `${base} (${count})` : base;
}

let assetsViewMode = "list";
let assetsDisplayLimit = 40;
let expandedTagAssetIds = new Set();
let activeModalAssetId = null;
let activeModalCompatItems = [];

function createTagBadgeElement(tag) {
  if (tag.startsWith("genre:")) return createBadge(tag, "pink");
  if (tag.startsWith("素体:")) return createBadge(tag, "blue");
  if (tag.startsWith("元対応:")) return createBadge(tag, "purple");
  return domEl("span", { className: "tag-chip", text: tag });
}

function orderTagsForPreview(tags) {
  const primary = [];
  const internal = [];
  for (const tag of tags || []) {
    if (tag.startsWith("genre:") || tag.startsWith("元対応:") || tag.startsWith("素体:") || tag.startsWith("lic:")) {
      internal.push(tag);
    } else {
      primary.push(tag);
    }
  }
  return [...primary, ...internal];
}

function createCompactTagsElement(assetId, tags) {
  const ordered = orderTagsForPreview(tags);
  if (!ordered.length) return null;
  const isExpanded = expandedTagAssetIds.has(assetId);
  const limit = 4;
  const shown = isExpanded ? ordered : ordered.slice(0, limit);
  const remaining = ordered.length - shown.length;
  const moreLabel = _t("dash.tags.more", { count: remaining });
  const lessLabel = _t("dash.tags.less");
  const row = domEl("div", { className: "tag-row" }, ...shown.map(createTagBadgeElement));
  if (ordered.length > limit) {
    row.appendChild(
      domEl("button", {
        type: "button",
        className: "tag-more-btn",
        dataset: { toggleTags: assetId },
        text: isExpanded
          ? (lessLabel !== "dash.tags.less" ? lessLabel : "閉じる")
          : (moreLabel !== "dash.tags.more" ? moreLabel : `もっと見る (+${remaining})`),
      })
    );
  }
  return row;
}

function formatCompactAvatarsText(avatars) {
  const list = avatars || [];
  if (!list.length) return "";
  if (list.length <= 3) return _t("dash.assets.compat", { list: list.join(", ") });
  const head = list.slice(0, 3).join(", ");
  const rest = list.length - 3;
  const more = _t("dash.assets.compatMore", { list: head, rest });
  return more !== "dash.assets.compatMore" ? more : `対応: ${head} 他${rest}体`;
}

function updateViewToggleButtons() {
  const btnList = document.getElementById("btn-view-list");
  const btnTile = document.getElementById("btn-view-tile");
  if (btnList) btnList.classList.toggle("seg-active", assetsViewMode === "list");
  if (btnTile) btnTile.classList.toggle("seg-active", assetsViewMode === "tile");
  document.getElementById("assets-list-table")?.classList.toggle("hidden", assetsViewMode !== "list");
  document.getElementById("assets-tile-container")?.classList.toggle("hidden", assetsViewMode !== "tile");
}

function assetMatchesAvatarCompat(asset, avatarAsset) {
  if (!avatarAsset || asset.assetType === "Avatar") return false;
  const avExtra = avatarAsset.extra || {};
  const avName = avatarAsset.description?.name || "";
  const queryTags = (avExtra.avatar_compat_tags && avExtra.avatar_compat_tags.length)
    ? avExtra.avatar_compat_tags
    : (avatarAsset.suggestedCompatTags && avatarAsset.suggestedCompatTags.length)
      ? avatarAsset.suggestedCompatTags
      : [avName];
  const desc = asset.description || {};
  const haystack = [
    ...(asset.supportedAvatars || []),
    ...(desc.tags || []),
    desc.name || "",
  ]
    .join(" ")
    .toLowerCase();
  return queryTags.some((t) => t && haystack.includes(t.toLowerCase()));
}

function getAssetRecencyMs(asset) {
  const extra = asset?.extra || {};
  const desc = asset?.description || {};
  const candidates = [
    extra.updated_at ? Date.parse(extra.updated_at) : 0,
    extra.purchase_date ? Date.parse(extra.purchase_date) : 0,
    extra.release_date ? Date.parse(extra.release_date) : 0,
    Number(desc.createdAt || 0),
    Number(desc.publishedAt || 0),
  ];
  return candidates.reduce((best, n) => (Number.isFinite(n) && n > best ? n : best), 0);
}

function getAssetCompletenessScore(asset) {
  const desc = asset?.description || {};
  const extra = asset?.extra || {};
  let score = 0;
  if (asset?.category) score += 20;
  if ((desc.tags || []).length) score += 15 + Math.min(desc.tags.length, 5) * 2;
  if ((asset?.supportedAvatars || []).length) score += 15;
  if (desc.imageFilename) score += 10;
  if (asset?.license) score += 10;
  if (extra.booth_shop_url || desc.boothItemId) score += 5;
  return score;
}

// 関連順スコア（純粋関数）
function computeAssetRelevanceScore(asset, query, refAsset) {
  const desc = asset?.description || {};
  const extra = asset?.extra || {};
  const q = String(query || "").trim().toLowerCase();
  let score = 0;

  // 1) 検索キーワードによるスコアリング
  if (q) {
    const name = String(desc.name || "").toLowerCase();
    const tags = (desc.tags || []).map((t) => String(t).toLowerCase());
    const cat = String(asset?.category || "").toLowerCase();
    const creator = String(desc.creator || "").toLowerCase();
    const avatars = (asset?.supportedAvatars || []).map((a) => String(a).toLowerCase());
    const memoUrl = `${desc.memo || ""} ${extra.booth_shop_url || ""} ${desc.boothItemId || ""}`.toLowerCase();

    if (name === q) score += 120;
    else if (name.startsWith(q)) score += 100;
    else if (name.includes(q)) score += 70;
    if (tags.some((t) => t === q || t.includes(q))) score += 50;
    if (cat.includes(q)) score += 35;
    if (creator.includes(q)) score += 25;
    if (avatars.some((a) => a.includes(q))) score += 20;
    if (memoUrl.includes(q)) score += 10;
  }

  // 2) 基準アバター / アセットによるスコアリング
  if (refAsset) {
    const refExtra = refAsset.extra || {};
    const refDesc = refAsset.description || {};
    const refTags = new Set((refDesc.tags || []).map((t) => String(t).toLowerCase()));
    const refBodyTags = new Set(
      (refDesc.tags || [])
        .filter((t) => String(t).startsWith("素体:"))
        .map((t) => String(t).toLowerCase())
    );
    const assetTags = (desc.tags || []).map((t) => String(t).toLowerCase());
    const refName = String(refDesc.name || "").toLowerCase();

    if (asset.id === refAsset.id) {
      score += 200;
    } else if (refAsset.assetType === "Avatar" && assetMatchesAvatarCompat(asset, refAsset)) {
      score += extra.manual_fit ? 60 : 110;
    } else if (refName && (asset.supportedAvatars || []).some((a) => String(a).toLowerCase().includes(refName))) {
      score += 100;
    }
    if (refBodyTags.size && assetTags.some((t) => refBodyTags.has(t))) {
      score += 45;
    } else if (refExtra.avatar_compat_tags?.length) {
      const refCompatLow = refExtra.avatar_compat_tags.map((t) => String(t).toLowerCase());
      const avHay = `${(asset.supportedAvatars || []).join(" ")} ${assetTags.join(" ")}`.toLowerCase();
      if (refCompatLow.some((t) => t && avHay.includes(t))) score += 45;
    }
    if (refAsset.category && asset.category && refAsset.category === asset.category) {
      score += 25;
    }
    const overlapCount = assetTags.filter((t) => refTags.has(t)).length;
    score += overlapCount * 8;
    if (refDesc.creator && desc.creator && refDesc.creator === desc.creator) {
      score += 12;
    }
  }

  // 3) 検索語も基準も未指定時は情報充実度をベースにする
  if (!q && !refAsset) {
    score += getAssetCompletenessScore(asset);
  }
  return score;
}

function sortAssetsForDisplay(assets, sortMode, query, refAsset) {
  const decorated = assets.map((asset) => ({
    asset,
    score: sortMode === "relevance" ? computeAssetRelevanceScore(asset, query, refAsset) : 0,
    recency: getAssetRecencyMs(asset),
    name: String(asset?.description?.name || ""),
  }));
  decorated.sort((a, b) => {
    if (sortMode === "relevance" && b.score !== a.score) return b.score - a.score;
    if (sortMode === "name") return a.name.localeCompare(b.name);
    if (b.recency !== a.recency) return b.recency - a.recency;
    return a.name.localeCompare(b.name);
  });
  return decorated.map((d) => d.asset);
}

function renderAssetsTable() {
  const tbody = document.getElementById("assets-tbody");
  const tileContainer = document.getElementById("assets-tile-container");
  const mode = document.getElementById("filter-mode").value;
  const typeFilter = document.getElementById("filter-type").value;
  const compatAvatarId = document.getElementById("filter-avatar-compat")?.value || "";
  const includeManualFit = document.getElementById("filter-include-manual-fit")?.checked ?? true;
  const q = document.getElementById("filter-query").value.trim().toLowerCase();
  const sortMode = document.getElementById("sort-mode")?.value || "relevance";
  const refAvatarId = document.getElementById("sort-ref-avatar")?.value || compatAvatarId;

  const compatAvatar = compatAvatarId
    ? allAssetsCache.find((a) => a.id === compatAvatarId)
    : null;
  const refAsset = refAvatarId
    ? allAssetsCache.find((a) => a.id === refAvatarId)
    : null;

  const hintEl = document.getElementById("sort-relevance-hint");
  if (hintEl) {
    hintEl.classList.toggle("hidden", !(sortMode === "relevance" && !q && !refAsset));
  }
  const sortRefBlock = document.getElementById("sort-ref-block");
  if (sortRefBlock) {
    sortRefBlock.classList.toggle("hidden", sortMode !== "relevance");
  }

  updateViewToggleButtons();

  const filteredUnsorted = allAssetsCache.filter((a) => {
    const extra = a.extra || {};
    if (mode === "unclassified" && !(a.missingFields && a.missingFields.length)) return false;
    if (mode === "unlicensed" && a.license) return false;
    if (mode === "manual_fit" && !extra.manual_fit) return false;
    if (typeFilter && a.assetType !== typeFilter) return false;

    if (compatAvatar) {
      if (a.id === compatAvatar.id || a.assetType === "Avatar") return false;
      const isDirectCompat = assetMatchesAvatarCompat(a, compatAvatar);
      const isManualFit = Boolean(extra.manual_fit);
      if (!isDirectCompat && !(includeManualFit && isManualFit)) return false;
    }

    if (q) {
      const desc = a.description || {};
      const hay = [
        desc.name,
        desc.creator,
        a.category,
        ...(desc.tags || []),
        ...(a.supportedAvatars || []),
        extra.booth_shop_url || "",
        extra.release_date || "",
        extra.purchase_date || "",
        desc.boothItemId ? String(desc.boothItemId) : "",
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const filtered = sortAssetsForDisplay(filteredUnsorted, sortMode, q, refAsset);
  const loadMoreWrap = document.getElementById("assets-load-more-wrap");

  if (!filtered.length) {
    const emptyText = _t("dash.assets.empty");
    tbody.replaceChildren(createEmptyRow(6, emptyText));
    if (tileContainer) tileContainer.replaceChildren(domEl("div", { className: "muted", text: emptyText }));
    if (loadMoreWrap) loadMoreWrap.classList.add("hidden");
    updateBulkToggleLabel();
    return;
  }

  const visible = filtered.slice(0, assetsDisplayLimit);

  // リスト表示（案A：左サイドバー型・サムネイル＋折りたたみタグ＋クリーン操作列）
  const listFrag = document.createDocumentFragment();
  for (const a of visible) {
    const desc = a.description || {};
    const extra = a.extra || {};
    const shopUrl = safeHttpUrl(extra.booth_shop_url) || (desc.boothItemId ? safeHttpUrl(`https://booth.pm/ja/items/${desc.boothItemId}`) : "");
    const boothLink = shopUrl
      ? domEl(
          "div",
          { className: "booth-link-row" },
          domEl("span", { className: "booth-icon-dot", text: "B" }),
          domEl("a", { href: shopUrl, target: "_blank", rel: "noopener noreferrer", text: shopUrl.replace(/^https?:\/\//, "") })
        )
      : null;
    const mfBadge = extra.manual_fit ? createBadge(_t("dash.assets.manualFit"), "purple", "margin-top:4px;") : null;
    const catNode = a.category
      ? domEl("strong", { style: "font-size:13px;color:var(--heading);", text: a.category })
      : domEl("span", { className: "muted", text: _t("dash.assets.catUnset") });
    const tagsNode = createCompactTagsElement(a.id, desc.tags || []);
    const avText = formatCompactAvatarsText(a.supportedAvatars || []);
    const avNode = avText ? domEl("div", { className: "muted", style: "margin-top:5px;", text: avText }) : null;
    const tr = domEl(
      "tr",
      { className: "asset-row", dataset: { rowId: a.id } },
      domEl("td", {}, domEl("input", { type: "checkbox", className: "asset-check", value: a.id })),
      domEl(
        "td",
        {},
        domEl("div", { className: "type-label", text: formatAssetType(a.assetType) }),
        createThumbBoxElement(a, "", a.id),
        mfBadge
      ),
      domEl(
        "td",
        {},
        domEl("span", { className: "asset-title-link", dataset: { openInfo: a.id }, text: desc.name || _t("dash.assets.untitled") }),
        desc.creator ? domEl("div", { className: "muted", style: "margin-top:2px;", text: desc.creator }) : null,
        boothLink
      ),
      domEl("td", {}, domEl("div", {}, catNode), tagsNode, avNode),
      domEl("td", {}, createLicenseBadgesFragment(a.license)),
      domEl(
        "td",
        {},
        domEl(
          "div",
          { className: "row-actions" },
          domEl("button", { type: "button", className: "secondary", dataset: { sendUnity: a.id }, text: _t("dash.assets.sendUnityBtn") }),
          domEl("button", { type: "button", className: "icon-chevron", dataset: { openInfo: a.id }, attrs: { "aria-label": _t("dash.assets.infoBtn") }, text: "›" })
        )
      )
    );
    listFrag.appendChild(tr);
  }
  tbody.replaceChildren(listFrag);

  // タイル表示（本家 KonoAsset+Plus カードグリッド踏襲）
  if (tileContainer) {
    const tileFrag = document.createDocumentFragment();
    for (const a of visible) {
      const desc = a.description || {};
      const extra = a.extra || {};
      const pillRow = domEl(
        "div",
        {},
        domEl("span", { className: `type-pill type-${safeAssetTypeClass(a.assetType)}`, text: formatAssetType(a.assetType) }),
        extra.manual_fit ? " " : null,
        extra.manual_fit ? createBadge(_t("dash.assets.manualFit"), "purple") : null
      );
      tileFrag.appendChild(
        domEl(
          "div",
          { className: "tile-card", dataset: { openInfo: a.id } },
          createThumbBoxElement(a, "tile-thumb"),
          domEl(
            "div",
            { className: "tile-body" },
            pillRow,
            domEl("div", { className: "tile-name", text: desc.name || _t("dash.assets.untitled") }),
            domEl("div", { className: "muted", text: desc.creator || "" }),
            domEl("div", { className: "muted", text: a.category || _t("dash.assets.unclassified") })
          )
        )
      );
    }
    tileContainer.replaceChildren(tileFrag);
  }

  observeThumbnails(assetsViewMode === "list" ? tbody : tileContainer);

  if (loadMoreWrap) {
    const remaining = filtered.length - visible.length;
    if (remaining > 0) {
      const step = Math.min(20, remaining);
      const moreBtnLabel = _t("dash.assets.loadMore", { count: step });
      const allBtnLabel = _t("dash.assets.loadAll", { count: remaining });
      const moreBtn = domEl("button", {
        type: "button",
        className: "secondary",
        id: "btn-assets-load-more",
        text: moreBtnLabel !== "dash.assets.loadMore" ? moreBtnLabel : `さらに${step}件を表示`,
      });
      moreBtn.addEventListener("click", () => {
        assetsDisplayLimit += 20;
        renderAssetsTable();
      });
      const nodes = [moreBtn];
      if (remaining > step) {
        const allBtn = domEl("button", {
          type: "button",
          className: "ghost",
          id: "btn-assets-load-all",
          text: allBtnLabel !== "dash.assets.loadAll" ? allBtnLabel : `すべて表示 (残り${remaining}件)`,
        });
        allBtn.addEventListener("click", () => {
          assetsDisplayLimit = filtered.length;
          renderAssetsTable();
        });
        nodes.push(allBtn);
      }
      loadMoreWrap.replaceChildren(...nodes);
      loadMoreWrap.classList.remove("hidden");
    } else {
      loadMoreWrap.classList.add("hidden");
      loadMoreWrap.replaceChildren();
    }
  }

  document.querySelectorAll("[data-open-info]").forEach((el) => {
    el.addEventListener("click", () => openAssetInfoModal(el.dataset.openInfo));
  });

  tbody.querySelectorAll("[data-toggle-tags]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const id = btn.dataset.toggleTags;
      if (expandedTagAssetIds.has(id)) expandedTagAssetIds.delete(id);
      else expandedTagAssetIds.add(id);
      renderAssetsTable();
    });
  });

  tbody.querySelectorAll("tr.asset-row").forEach((tr) => {
    tr.addEventListener("click", (e) => {
      if (e.target.closest("button, a, input, label, select, [data-toggle-tags], [data-send-unity], [data-open-info]")) return;
      const id = tr.dataset.rowId;
      if (id) openAssetInfoModal(id);
    });
  });

  tbody.querySelectorAll(".asset-check").forEach((cb) => {
    cb.addEventListener("change", updateBulkToggleLabel);
  });

  tbody.querySelectorAll("[data-send-unity]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const sel = document.getElementById("unity-asset-select");
      sel.value = btn.dataset.sendUnity;
      switchTab("unity");
      await loadUnityAssetFiles(btn.dataset.sendUnity);
    });
  });
  updateBulkToggleLabel();
}

function populateAvatarSelects() {
  const avatars = allAssetsCache.filter((a) => a.assetType === "Avatar");
  const compatSel = document.getElementById("filter-avatar-compat");
  if (compatSel) {
    const prevCompat = compatSel.value;
    compatSel.replaceChildren(
      domEl("option", { value: "", text: _t("dash.filter.compatAll") }),
      ...avatars.map((a) => domEl("option", { value: a.id, text: _t("dash.assets.compatPrefix", { name: a.description?.name || a.id }) }))
    );
    const desiredCompat = pendingUrlCompat || prevCompat;
    if (desiredCompat && avatars.some((a) => a.id === desiredCompat)) {
      compatSel.value = desiredCompat;
    }
    pendingUrlCompat = null;
  }
  const sortRefSel = document.getElementById("sort-ref-avatar");
  if (sortRefSel) {
    const prevRef = sortRefSel.value;
    sortRefSel.replaceChildren(
      domEl("option", { value: "", text: _t("dash.sort.refAvatarAll") }),
      ...avatars.map((a) => domEl("option", { value: a.id, text: _t("dash.sort.refAvatarPrefix", { name: a.description?.name || a.id }) }))
    );
    const desiredRef = pendingUrlRef || prevRef;
    if (desiredRef && avatars.some((a) => a.id === desiredRef)) {
      sortRefSel.value = desiredRef;
    }
    pendingUrlRef = null;
  }
}

async function loadAssets() {
  const data = await api("/api/assets");
  allAssetsCache = data.items || [];

  // アバター互換性フィルタ & 関連順基準アバターの選択肢を更新
  populateAvatarSelects();

  renderAssetsTable();

  const sel = document.getElementById("unity-asset-select");
  const prev = sel.value;
  const buildAssetOptions = () =>
    allAssetsCache.map((a) => domEl("option", { value: a.id, text: `${a.description?.name || a.id} (${formatAssetType(a.assetType)})` }));
  sel.replaceChildren(...buildAssetOptions());
  if (prev && allAssetsCache.some((a) => a.id === prev)) {
    sel.value = prev;
  }
  const origSel = document.getElementById("orig-asset-select");
  if (origSel) {
    origSel.replaceChildren(...buildAssetOptions());
  }
  if (sel.value) {
    await loadUnityAssetFiles(sel.value);
  }
}

// --- Phase 3: Unity プロジェクトへの受け渡し ---

async function loadUnityProjects() {
  const data = await api("/api/unity/projects");
  unityProjectsCache = data.items || [];
  const listEl = document.getElementById("unity-projects-list");
  const sel = document.getElementById("unity-project-select");

  if (!unityProjectsCache.length) {
    listEl.textContent = _t("dash.unity.noProjects");
    sel.replaceChildren(domEl("option", { value: "", text: _t("dash.unity.noProjectOpt") }));
    return;
  }

  listEl.replaceChildren(
    ...unityProjectsCache.map((p, idx) => {
      const badge = p.isValidUnityProject
        ? createBadge(_t("dash.unity.valid"), "ok")
        : p.exists
          ? createBadge(_t("dash.unity.folderOnly"), "warn")
          : createBadge(_t("dash.unity.missing"), "danger");
      return domEl(
        "div",
        { style: "margin:4px 0;" },
        badge,
        " ",
        domEl("strong", { text: p.name }),
        " ",
        domEl("span", { className: "muted", text: p.path }),
        " ",
        domEl("button", { className: "secondary", style: "padding:2px 8px;font-size:11px;", dataset: { delUproj: idx }, text: _t("dash.backup.deleteBtn") })
      );
    })
  );

  listEl.querySelectorAll("[data-del-uproj]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const idx = Number(btn.dataset.delUproj);
      const next = unityProjectsCache
        .filter((_, i) => i !== idx)
        .map((p) => ({ name: p.name, path: p.path }));
      const hostCall = invokeParentUnityAction("save_projects", { projects: next });
      if (hostCall) {
        await hostCall;
      } else {
        await api("/api/unity/projects", {
          method: "POST",
          body: JSON.stringify({ projects: next }),
        });
      }
      await loadUnityProjects();
    });
  });

  sel.replaceChildren(
    ...unityProjectsCache.map((p, idx) => domEl("option", { value: idx, text: `${p.name} (${p.path})` }))
  );
}

async function loadUnityAssetFiles(assetId) {
  const tbody = document.getElementById("unity-files-tbody");
  const banner = document.getElementById("unity-license-banner");
  if (!assetId) {
    tbody.replaceChildren(createEmptyRow(3, _t("dash.unity.selectAsset")));
    banner.replaceChildren();
    return;
  }
  const data = await api(`/api/unity/assets/${encodeURIComponent(assetId)}/files`);
  banner.replaceChildren(
    domEl("div", { className: "muted" }, _t("dash.unity.licenseCheck"), createLicenseBadgesFragment(data.license))
  );

  if (!data.files.length) {
    tbody.replaceChildren(createEmptyRow(3, _t("dash.unity.noFiles")));
    return;
  }

  tbody.replaceChildren(
    ...data.files.map((f) => {
      const kb = (f.sizeBytes / 1024).toFixed(1);
      return domEl(
        "tr",
        {},
        domEl(
          "td",
          {},
          f.isUnityPackage ? createBadge(".unitypackage", "ok") : null,
          f.isUnityPackage ? " " : null,
          domEl("strong", { text: f.fileName }),
          domEl("div", { className: "muted", text: f.relPath })
        ),
        domEl("td", { className: "muted", text: `${kb} KB` }),
        domEl(
          "td",
          {},
          domEl("button", { dataset: { uCopy: f.relPath }, text: _t("dash.unity.copyBtn") }),
          " ",
          domEl("button", { className: "secondary", dataset: { uOpen: f.relPath }, text: _t("dash.unity.openBtn") })
        )
      );
    })
  );

  tbody.querySelectorAll("[data-u-copy]").forEach((btn) => {
    btn.addEventListener("click", () => sendToUnity(assetId, btn.dataset.uCopy, "copy_to_inbox"));
  });
  tbody.querySelectorAll("[data-u-open]").forEach((btn) => {
    btn.addEventListener("click", () => sendToUnity(assetId, btn.dataset.uOpen, "open_in_unity"));
  });
}

async function sendToUnity(assetId, relPath, mode) {
  const out = document.getElementById("unity-output");
  const projIdx = document.getElementById("unity-project-select").value;
  const proj = unityProjectsCache[Number(projIdx)] || null;
  if (mode === "copy_to_inbox" && !proj) {
    const msg = _t("dash.unity.selectProjectFirst");
    out.textContent = msg;
    showToast(msg, "warn");
    return;
  }
  out.textContent = _t("dash.unity.sending");
  try {
    const payload = {
      assetId,
      relPath,
      mode,
      projectName: proj ? proj.name : "",
      projectPath: proj ? proj.path : "",
      writeLicenseMemo: document.getElementById("unity-write-memo").checked,
    };
    const hostCall = invokeParentUnityAction("send_asset", payload);
    const res = hostCall
      ? await hostCall
      : await api("/api/unity/send", {
          method: "POST",
          body: JSON.stringify(payload),
        });
    const msg = mode === "copy_to_inbox"
      ? _t("dash.unity.copyDone", { path: res.destWindowsPath })
      : _t("dash.unity.openDone", { path: res.launchedWindowsPath });
    out.textContent = msg;
    showToast(msg, "ok");
    await loadUnityHistory();
  } catch (e) {
    const msg = _t("dash.unity.sendError", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
}

async function loadUnityHistory() {
  const tbody = document.getElementById("unity-history-tbody");
  const data = await api("/api/unity/history");
  if (!data.items.length) {
    tbody.replaceChildren(createEmptyRow(4, _t("dash.unity.noHistory")));
    return;
  }
  tbody.replaceChildren(
    ...data.items.map((h) =>
      domEl(
        "tr",
        {},
        domEl("td", { className: "muted", text: h.sent_at }),
        domEl("td", {}, domEl("strong", { text: h.asset_name })),
        domEl("td", { text: h.file_name }),
        domEl("td", { className: "muted" }, createBadge(h.mode), " ", String(h.project_name ?? ""))
      )
    )
  );
}

async function runBulkUpdate(dryRun) {
  const out = document.getElementById("organize-output");
  const ids = Array.from(document.querySelectorAll(".asset-check:checked")).map((c) => c.value);
  if (!ids.length) {
    const msg = _t("dash.bulk.selectFirst");
    out.textContent = msg;
    showToast(msg, "warn");
    return;
  }
  try {
    const res = await api("/api/assets/bulk-update", {
      method: "POST",
      body: JSON.stringify({
        assetIds: ids,
        category: document.getElementById("bulk-category").value,
        addTags: splitCsv(document.getElementById("bulk-tags").value),
        removeTags: splitCsv(document.getElementById("bulk-remove-tags")?.value || ""),
        addSupportedAvatars: splitCsv(document.getElementById("bulk-avatars").value),
        removeSupportedAvatars: splitCsv(document.getElementById("bulk-remove-avatars")?.value || ""),
        dryRun,
      }),
    });
    if (dryRun) {
      out.replaceChildren(
        document.createTextNode(_t("dash.bulk.dryRunResult", { count: res.updatedCount })),
        domEl("pre", { text: JSON.stringify(res.changes, null, 2) })
      );
    } else {
      const msg = _t("dash.bulk.done", { count: res.updatedCount, backup: res.backup?.id || _t("dash.assets.none") });
      out.textContent = msg;
      showToast(msg, "ok");
      await reloadAll();
    }
  } catch (e) {
    const msg = _t("err.generic", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
}

async function runBulkLicense() {
  const out = document.getElementById("organize-output");
  const ids = Array.from(document.querySelectorAll(".asset-check:checked")).map((c) => c.value);
  if (!ids.length) {
    const msg = _t("dash.lic.selectFirst");
    out.textContent = msg;
    showToast(msg, "warn");
    return;
  }
  try {
    const res = await api("/api/licenses/bulk", {
      method: "POST",
      body: JSON.stringify({
        assetIds: ids,
        license: {
          allow_modify: document.getElementById("lic-modify").value,
          allow_redistribute: document.getElementById("lic-redist").value,
          allow_commercial: document.getElementById("lic-commercial").value,
          require_credit: document.getElementById("lic-credit").value,
          license_url: document.getElementById("lic-url").value,
          notes: document.getElementById("lic-notes").value,
        },
        syncToKonoAssetTags: document.getElementById("lic-sync-tags").checked,
      }),
    });
    const msg = _t("dash.lic.done", { count: res.savedCount, synced: res.syncedTagCount });
    out.textContent = msg;
    showToast(msg, "ok");
    await reloadAll();
  } catch (e) {
    const msg = _t("dash.lic.saveError", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
}

// BOOTH 巡回リスト
let boothCrawlCache = [];

function renderBoothCrawlTable() {
  const tbody = document.getElementById("booth-tbody");
  const filter = document.getElementById("booth-list-filter")?.value || "all";
  const items = boothCrawlCache.filter((item) => {
    const lt = item.list_type || "wishlist";
    if (filter === "purchased") return lt === "purchased";
    if (filter === "wishlist") return lt !== "purchased";
    return true;
  });

  if (!items.length) {
    tbody.replaceChildren(createEmptyRow(5, _t("dash.booth.empty")));
    return;
  }
  tbody.replaceChildren(
    ...items.map((item) => {
      const statusClass =
        item.status === "registered" ? "ok" : item.status === "error" ? "danger" : item.status === "fetched" ? "pink" : "warn";
      const listBadge =
        item.list_type === "purchased"
          ? createBadge(_t("dash.booth.purchased"), "ok")
          : createBadge(_t("dash.booth.wishlist"), "warn");
      const dupBadge = item.alreadyInKonoAsset ? createBadge(_t("dash.booth.registered"), "ok") : null;
      const errNote = item.error_message ? domEl("div", { className: "muted", style: "color:var(--danger);", text: item.error_message }) : null;
      const safeItemUrl = safeHttpUrl(item.url);
      const itemLinkNode = safeItemUrl
        ? domEl("a", { href: safeItemUrl, target: "_blank", rel: "noopener noreferrer", text: `#${item.booth_item_id}` })
        : `#${item.booth_item_id}`;
      return domEl(
        "tr",
        {},
        domEl("td", {}, domEl("input", { type: "checkbox", className: "booth-check", value: item.booth_item_id, checked: !item.alreadyInKonoAsset })),
        domEl("td", {}, listBadge, " ", createBadge(item.status, statusClass), dupBadge ? " " : null, dupBadge),
        domEl(
          "td",
          {},
          domEl("strong", { text: item.title || _t("dash.booth.unfetched", { id: item.booth_item_id }) }),
          domEl("div", { className: "muted" }, `${item.creator || ""} `, itemLinkNode),
          errNote
        ),
        domEl("td", { className: "muted", text: `${item.category_hint || "-"} / ${item.price || "-"}` }),
        domEl("td", {}, domEl("button", { className: "secondary", dataset: { delBooth: item.booth_item_id }, text: _t("dash.backup.deleteBtn") }))
      );
    })
  );

  tbody.querySelectorAll("[data-del-booth]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await api(`/api/booth/crawl/${encodeURIComponent(btn.dataset.delBooth)}/delete`, { method: "POST", body: "{}" });
      await loadBoothCrawl();
      await loadHealth();
    });
  });
}

async function loadBoothCrawl() {
  const data = await api("/api/booth/crawl");
  boothCrawlCache = data.items || [];
  renderBoothCrawlTable();
}

async function loadQueue() {
  const tbody = document.getElementById("queue-tbody");
  const data = await api("/api/watcher/queue");
  if (!data.items.length) {
    tbody.replaceChildren(createEmptyRow(4, _t("dash.watcher.empty")));
    return;
  }
  tbody.replaceChildren(
    ...data.items.map((item) => {
      const badgeClass =
        item.status === "duplicate" ? "danger" : item.status === "pending" ? "ok" : "";
      const dupNote = item.duplicate_asset_id
        ? domEl("div", { className: "muted", text: _t("dash.watcher.dupUuid", { id: item.duplicate_asset_id, path: item.duplicate_rel_path }) })
        : null;
      const deeplink = `konoassets-plus://add-asset?path=${encodeURIComponent(item.file_path)}`;
      return domEl(
        "tr",
        {},
        domEl("td", {}, createBadge(item.status, badgeClass)),
        domEl("td", {}, domEl("strong", { text: item.file_name }), domEl("div", { className: "muted", text: item.file_path }), dupNote),
        domEl("td", { className: "muted" }, domEl("code", { text: String(item.sha256 || "").slice(0, 12) })),
        domEl(
          "td",
          {},
          domEl("a", { href: deeplink }, domEl("button", { className: "secondary", text: _t("dash.watcher.sendBtn") })),
          " ",
          domEl("button", { className: "secondary", dataset: { dismiss: item.id }, text: _t("dash.watcher.dismissBtn") })
        )
      );
    })
  );

  tbody.querySelectorAll("[data-dismiss]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await api(`/api/watcher/queue/${encodeURIComponent(btn.dataset.dismiss)}/status`, {
        method: "POST",
        body: JSON.stringify({ status: "dismissed" }),
      });
      await loadQueue();
      await loadHealth();
    });
  });
}

async function loadBackups() {
  const tbody = document.getElementById("backups-tbody");
  const data = await api("/api/backups");
  if (!data.items.length) {
    tbody.replaceChildren(createEmptyRow(5, _t("dash.backup.empty")));
    return;
  }
  tbody.replaceChildren(
    ...data.items.map((b) =>
      domEl(
        "tr",
        {},
        domEl("td", {}, domEl("code", { text: b.id })),
        domEl("td", { className: "muted", text: b.createdAt }),
        domEl("td", { text: b.reason }),
        domEl("td", { className: "muted", text: (b.files || []).join(", ") }),
        domEl(
          "td",
          {},
          domEl("button", { className: "danger", dataset: { kapRole: "restore-backup", restore: b.id }, text: _t("dash.backup.restore") }),
          " ",
          domEl("button", { className: "danger", dataset: { mode: "full", restore: b.id }, text: _t("dash.backup.full") })
        )
      )
    )
  );

  tbody.querySelectorAll("[data-restore]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.restore;
      const mode = btn.dataset.mode || "partial";
      const expectedRemoved = data.items.find(item => item.id === id)?.removedFiles || [];
      const warning = mode === "full" ? _t("dash.backup.warning", { files: expectedRemoved.join(", ") || "—" }) + "\n" : "";
      if (!confirm(warning + _t("dash.backup.restoreConfirm", { id }))) {
        return;
      }
      const out = document.getElementById("backup-output");
      try {
        const res = await api(`/api/backups/${encodeURIComponent(id)}/restore`, { method: "POST", body: JSON.stringify({ mode, expectedRemoved }) });
        const msg = _t("dash.backup.restoreDone", { files: res.restoredFiles.join(", "), safety: res.safetyBackup.id });
        out.textContent = msg;
        showToast(msg, "ok");
        await reloadAll();
      } catch (e) {
        const msg = _t("dash.backup.restoreError", { error: e.message });
        out.textContent = msg;
        showToast(msg, "error");
      }
    });
  });
}

async function loadDashPluginsSummary() {
  const dirEl = document.getElementById("dash-plugins-dir");
  const listEl = document.getElementById("dash-plugins-list");
  if (!dirEl || !listEl) return;
  try {
    const data = await api("/api/plugins");
    dirEl.textContent = data.pluginsDir || "-";
    const items = data.plugins || [];
    if (!items.length) {
      listEl.replaceChildren(domEl("span", { className: "muted", text: _t("dash.plugins.empty") }));
      return;
    }
    listEl.replaceChildren(
      ...items.map((p) => {
        const badge = p.error
          ? createBadge(_t("dash.plugins.errorBadge"), "warn")
          : p.enabled
            ? createBadge(_t("dash.plugins.enabledBadge"), "ok")
            : createBadge(_t("dash.plugins.disabledBadge"));
        return domEl(
          "div",
          { style: "display:flex;justify-content:space-between;align-items:center;gap:8px;padding:6px 0;border-bottom:1px solid var(--border,#e2e8f0);" },
          domEl(
            "div",
            {},
            domEl("strong", { text: p.name || p.id }),
            " ",
            domEl("span", { className: "muted", text: p.version ? "v" + p.version : "" }),
            p.error ? domEl("div", { className: "muted", style: "font-size:11px;", text: p.error }) : null
          ),
          badge
        );
      })
    );
  } catch {
    dirEl.textContent = "-";
    listEl.replaceChildren(domEl("span", { className: "muted", text: _t("dash.plugins.empty") }));
  }
}

document.getElementById("btn-dash-plugins-refresh")?.addEventListener("click", loadDashPluginsSummary);

let savedConfig;
async function loadConfig() {
  const cfg = await api("/api/config");
  savedConfig = cfg;
  if (!_initThemeParam) applyDashboardTheme(cfg.ui_theme || "light");
  document.getElementById("cfg-share").checked = cfg.share_original === true;
  document.getElementById("cfg-share").disabled = !!cfg.libraryManaged;
  document.getElementById("cfg-konoasset-dir").readOnly = !!cfg.libraryManaged;
  document.getElementById("cfg-konoasset-dir").value = cfg.konoasset_data_dir || "";
  document.getElementById("cfg-watch-dirs").value = (cfg.watch_dirs || []).join("\n");
  const cfgUnp = document.getElementById("cfg-capture-unpurchased");
  if (cfgUnp) cfgUnp.checked = Boolean(cfg.booth_capture_unpurchased);
  loadDashPluginsSummary();
}

// イベントリスナー
function resetFilterRender() {
  assetsDisplayLimit = 40;
  syncUrlState();
  renderAssetsTable();
}
document.getElementById("filter-mode").addEventListener("change", resetFilterRender);
document.getElementById("filter-type").addEventListener("change", (e) => {
  const val = e.target.value;
  document.querySelectorAll('input[name="sidebar-type"]').forEach((r) => {
    r.checked = r.value === val;
  });
  resetFilterRender();
});
document.querySelectorAll('input[name="sidebar-type"]').forEach((radio) => {
  radio.addEventListener("change", () => {
    if (!radio.checked) return;
    const sel = document.getElementById("filter-type");
    if (sel) sel.value = radio.value;
    resetFilterRender();
  });
});
document.getElementById("filter-query").addEventListener("input", resetFilterRender);
document.getElementById("sort-mode")?.addEventListener("change", resetFilterRender);
document.getElementById("sort-ref-avatar")?.addEventListener("change", resetFilterRender);

document.getElementById("check-all").addEventListener("change", (e) => {
  document.querySelectorAll(".asset-check").forEach((c) => (c.checked = e.target.checked));
  updateBulkToggleLabel();
});
document.getElementById("btn-bulk-dry").addEventListener("click", () => runBulkUpdate(true));
document.getElementById("btn-bulk-apply").addEventListener("click", () => runBulkUpdate(false));
document.getElementById("btn-lic-apply").addEventListener("click", runBulkLicense);

document.getElementById("btn-lic-preset-vrc").addEventListener("click", () => {
  document.getElementById("lic-modify").value = "ok";
  document.getElementById("lic-redist").value = "ng";
  document.getElementById("lic-commercial").value = "ng";
  document.getElementById("lic-credit").value = "optional";
});
document.getElementById("btn-lic-preset-open").addEventListener("click", () => {
  document.getElementById("lic-modify").value = "ok";
  document.getElementById("lic-redist").value = "ng";
  document.getElementById("lic-commercial").value = "ok";
  document.getElementById("lic-credit").value = "required";
});

document.getElementById("booth-check-all").addEventListener("change", (e) => {
  document.querySelectorAll(".booth-check").forEach((c) => (c.checked = e.target.checked));
});

document.getElementById("btn-booth-add").addEventListener("click", async () => {
  const out = document.getElementById("booth-output");
  const text = document.getElementById("booth-urls-input").value;
  try {
    const res = await api("/api/booth/crawl/add", {
      method: "POST",
      body: JSON.stringify({ text }),
    });
    const msg = _t("dash.booth.added", { count: res.addedCount });
    out.textContent = msg;
    showToast(msg, "ok");
    document.getElementById("booth-urls-input").value = "";
    await loadBoothCrawl();
    await loadHealth();
  } catch (e) {
    const msg = _t("err.generic", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
});

document.getElementById("btn-booth-fetch").addEventListener("click", async () => {
  const out = document.getElementById("booth-output");
  out.textContent = _t("dash.booth.fetching");
  try {
    const res = await api("/api/booth/crawl/fetch", {
      method: "POST",
      body: JSON.stringify({ delaySec: 0.6 }),
    });
    const msg = _t("dash.booth.fetchDone", { ok: res.fetchedCount, err: res.errorCount });
    out.textContent = msg;
    showToast(msg, res.errorCount ? "warn" : "ok");
    await loadBoothCrawl();
  } catch (e) {
    const msg = _t("err.generic", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
});

document.getElementById("btn-booth-backfill-thumbnails")?.addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  const out = document.getElementById("booth-output");
  if (!btn || btn.disabled) return;
  btn.disabled = true;
  const orig = btn.textContent;
  btn.textContent = _t("booth_backfill_thumbnails_running");
  out.textContent = _t("booth_backfill_thumbnails_running");
  try {
    const res = await api("/api/booth/backfill-thumbnails", {
      method: "POST",
      body: JSON.stringify({ delaySec: 0.35 }),
    });
    const msg =
      res.missingCount === 0
        ? _t("booth_backfill_thumbnails_none")
        : _t("booth_backfill_thumbnails_done", {
            updated: res.updatedCount ?? 0,
            failed: res.failedCount ?? 0,
            missing: res.missingCount ?? 0,
          });
    out.textContent = msg;
    showToast(msg, res.failedCount > 0 ? "warn" : "ok");
    await reloadAll();
  } catch (err) {
    const msg = _t("booth_backfill_thumbnails_error", { message: err?.message || String(err) });
    out.textContent = msg;
    showToast(msg, "error");
  } finally {
    btn.disabled = false;
    btn.textContent = orig;
  }
});

document.getElementById("btn-booth-register").addEventListener("click", async () => {
  const out = document.getElementById("booth-output");
  const ids = Array.from(document.querySelectorAll(".booth-check:checked")).map((c) => Number(c.value));
  if (!ids.length) {
    const msg = _t("dash.booth.selectFirst");
    out.textContent = msg;
    showToast(msg, "warn");
    return;
  }
  try {
    const res = await api("/api/booth/crawl/register", {
      method: "POST",
      body: JSON.stringify({
        boothItemIds: ids,
        assetType: document.getElementById("booth-reg-type").value,
        defaultCategory: document.getElementById("booth-reg-category").value,
        defaultTags: splitCsv(document.getElementById("booth-reg-tags").value),
        skipExisting: true,
      }),
    });
    const msg = _t("dash.booth.regDone", {
      added: res.registeredCount,
      skipped: res.skippedExistingCount,
      backup: res.backup?.id || _t("dash.assets.none"),
    });
    out.textContent = msg;
    showToast(msg, "ok");
    await reloadAll();
  } catch (e) {
    const msg = _t("dash.booth.regError", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
});

document.getElementById("btn-hash-scan").addEventListener("click", async () => {
  const out = document.getElementById("watcher-output");
  out.textContent = _t("dash.watcher.hashing");
  try {
    const res = await api("/api/hashes/scan", { method: "POST", body: "{}" });
    const msg = _t("dash.watcher.hashDone", { files: res.indexedFiles, unique: res.uniqueHashes });
    out.textContent = msg;
    showToast(msg, "ok");
  } catch (e) {
    const msg = _t("err.generic", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
});

document.getElementById("btn-watch-scan").addEventListener("click", async () => {
  const out = document.getElementById("watcher-output");
  out.textContent = _t("dash.watcher.scanning");
  try {
    const res = await api("/api/watcher/scan", { method: "POST", body: "{}" });
    const msg = _t("dash.watcher.scanDone", { total: res.scannedFiles, pending: res.pendingCount, dup: res.duplicateCount });
    out.textContent = msg;
    showToast(msg, "ok");
    await loadQueue();
    await loadHealth();
  } catch (e) {
    const msg = _t("err.generic", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
});

document.getElementById("btn-create-backup").addEventListener("click", async () => {
  const out = document.getElementById("backup-output");
  const reason = document.getElementById("backup-reason").value.trim() || "manual";
  try {
    const res = await api("/api/backups", {
      method: "POST",
      body: JSON.stringify({ reason }),
    });
    const msg = _t("dash.backup.created", { id: res.id });
    out.textContent = msg;
    showToast(msg, "ok");
    await loadBackups();
    await loadHealth();
  } catch (e) {
    const msg = _t("err.generic", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
});

document.getElementById("btn-save-config").addEventListener("click", async () => {
  const out = document.getElementById("config-output");
  const watchDirs = document
    .getElementById("cfg-watch-dirs")
    .value.split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  await api("/api/config", {
    method: "POST",
    body: JSON.stringify({
      share_original: document.getElementById("cfg-share").checked,
      konoasset_data_dir: document.getElementById("cfg-konoasset-dir").value.trim(),
      watch_dirs: watchDirs,
      booth_capture_unpurchased: Boolean(document.getElementById("cfg-capture-unpurchased")?.checked),
    }),
  }).catch(err => {
    if (savedConfig) {
      document.getElementById("cfg-share").checked = savedConfig.share_original === true;
      document.getElementById("cfg-konoasset-dir").value = savedConfig.konoasset_data_dir;
      document.getElementById("cfg-watch-dirs").value = savedConfig.watch_dirs.join("\n");
      document.getElementById("cfg-capture-unpurchased").checked = !!savedConfig.booth_capture_unpurchased;
    }
    showToast(err.message, "error");
    throw err;
  });
  const msg = _t("dash.config.saved");
  out.textContent = msg;
  showToast(msg, "ok");
  await reloadAll();
});

document.getElementById("btn-unity-add-proj").addEventListener("click", async () => {
  const name = document.getElementById("unity-proj-name").value.trim();
  const path = document.getElementById("unity-proj-path").value.trim();
  if (!path) return;
  const next = unityProjectsCache.map((p) => ({ name: p.name, path: p.path }));
  next.push({ name: name || path.split("/").pop() || "UnityProject", path });
  const hostCall = invokeParentUnityAction("save_projects", { projects: next });
  if (hostCall) {
    await hostCall;
  } else {
    await api("/api/unity/projects", {
      method: "POST",
      body: JSON.stringify({ projects: next }),
    });
  }
  document.getElementById("unity-proj-name").value = "";
  document.getElementById("unity-proj-path").value = "";
  await loadUnityProjects();
});

document.getElementById("unity-asset-select").addEventListener("change", (e) => {
  loadUnityAssetFiles(e.target.value);
});

// --- カテゴリ自動分別 ---

let autoCatCategories = [];
let autoCatPreviewMap = {};

async function loadAutoCatRules() {
  const data = await api("/api/categorize/rules");
  const rules = data.rules || [];
  autoCatCategories = rules.map((r) => r.category);
  const ta = document.getElementById("autocat-rules-json");
  if (ta) {
    ta.value = JSON.stringify(rules, null, 2);
  }
}

async function loadSharedBodies() {
  const data = await api("/api/shared-bodies");
  const groups = data.groups || [];
  const ta = document.getElementById("shared-bodies-json");
  if (ta) {
    ta.value = JSON.stringify(groups, null, 2);
  }
}

async function runAutoCatPreview() {
  const out = document.getElementById("autocat-output");
  const tbody = document.getElementById("autocat-tbody");
  out.textContent = _t("dash.autocat.running");
  try {
    const onlyUnclassified = document.getElementById("autocat-only-unclassified").checked;
    const res = await api("/api/categorize/preview", {
      method: "POST",
      body: JSON.stringify({ onlyUnclassified }),
    });
    autoCatCategories = res.availableCategories || autoCatCategories;
    autoCatPreviewMap = {};
    const msg = _t("dash.autocat.previewDone", { total: res.totalEvaluated, matched: res.matchedCount });
    out.textContent = msg;
    showToast(msg, "ok");

    if (!res.items.length) {
      tbody.replaceChildren(createEmptyRow(6, _t("dash.autocat.empty")));
      return;
    }

    const frag = document.createDocumentFragment();
    frag.appendChild(
      domEl("datalist", { id: "autocat-cat-list" }, ...autoCatCategories.map((c) => domEl("option", { value: c })))
    );
    for (const item of res.items) {
      autoCatPreviewMap[item.assetId] = item;
      const hasChange = Boolean(item.suggestedCategory && item.suggestedCategory !== item.currentCategory);
      const detailCell = domEl("td");
      if ((item.genreChain || []).length) {
        const chainStrong = domEl("strong", { style: "font-size:12px;" });
        item.genreChain.forEach((g, idx) => {
          if (idx > 0) chainStrong.appendChild(document.createTextNode(" → "));
          chainStrong.appendChild(createBadge(g, "pink"));
        });
        detailCell.appendChild(domEl("div", {}, chainStrong));
      }
      if ((item.detectedAvatars || []).length) {
        const avDiv = domEl("div", {}, domEl("span", { className: "muted", text: _t("dash.autocat.official") }));
        for (const a of item.detectedAvatars) {
          avDiv.appendChild(document.createTextNode(" "));
          avDiv.appendChild(createBadge(a, "ok"));
        }
        detailCell.appendChild(avDiv);
      }
      if ((item.sharedBodyAvatars || []).length) {
        const shDiv = domEl(
          "div",
          {},
          domEl("span", { className: "muted", text: _t("dash.autocat.shared", { groups: (item.expandedBodyGroups || []).join(",") }) })
        );
        for (const a of item.sharedBodyAvatars) {
          shDiv.appendChild(document.createTextNode(" "));
          shDiv.appendChild(createBadge(`+${a}`, "blue"));
        }
        detailCell.appendChild(shDiv);
      }
      if (item.compatibilityNote) {
        const scopeCls = item.compatibilityScope === "head_only" || item.compatibilityScope === "head_adjust" ? "warn" : "muted";
        detailCell.appendChild(domEl("div", { className: scopeCls, style: "font-size:11px;margin-top:2px;", text: item.compatibilityNote }));
      }
      const reasonsDiv = domEl("div");
      if ((item.matchedReasons || []).length) {
        item.matchedReasons.forEach((r, idx) => {
          if (idx > 0) reasonsDiv.appendChild(document.createTextNode(" "));
          reasonsDiv.appendChild(createBadge(r));
        });
      } else {
        reasonsDiv.appendChild(domEl("span", { className: "muted", text: _t("dash.autocat.noMatch") }));
      }
      detailCell.appendChild(reasonsDiv);
      frag.appendChild(
        domEl(
          "tr",
          {},
          domEl("td", {}, domEl("input", { type: "checkbox", className: "autocat-check", value: item.assetId, checked: hasChange })),
          domEl("td", {}, domEl("span", { className: `type-pill type-${safeAssetTypeClass(item.assetType)}`, text: formatAssetType(item.assetType) })),
          domEl("td", {}, domEl("strong", { text: item.name || _t("dash.assets.untitled") }), domEl("div", { className: "muted", text: item.creator || "" })),
          domEl("td", { className: "muted", text: item.currentCategory || _t("dash.autocat.emptyCat") }),
          domEl(
            "td",
            {},
            domEl("input", {
              type: "text",
              className: "autocat-input",
              value: item.suggestedCategory || "",
              style: "width:170px;",
              dataset: { aid: item.assetId },
              attrs: { list: "autocat-cat-list", placeholder: _t("dash.autocat.inputPh") },
            })
          ),
          detailCell
        )
      );
    }
    tbody.replaceChildren(frag);
  } catch (e) {
    const msg = _t("err.generic", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
}

async function applyAutoCat() {
  const out = document.getElementById("autocat-output");
  const applyChain = document.getElementById("autocat-apply-chain").checked;
  const applyAvatars = document.getElementById("autocat-apply-avatars").checked;
  const expandShared = document.getElementById("autocat-expand-shared").checked;
  const assignments = [];
  document.querySelectorAll(".autocat-check:checked").forEach((chk) => {
    const aid = chk.value;
    const input = document.querySelector(`.autocat-input[data-aid="${CSS.escape(aid)}"]`);
    const cat = input ? input.value.trim() : "";
    const meta = autoCatPreviewMap[aid] || {};
    const addTags = applyChain ? (meta.genreChain || []).map((g) => `genre:${g}`) : [];
    if (expandShared && (meta.sharedBodyTags || []).length) {
      meta.sharedBodyTags.forEach((t) => {
        if (!addTags.includes(t)) addTags.push(t);
      });
    }
    const addSupportedAvatars = applyAvatars
      ? expandShared
        ? meta.effectiveAvatars || meta.detectedAvatars || []
        : meta.detectedAvatars || []
      : [];
    if (cat || addTags.length || addSupportedAvatars.length) {
      assignments.push({ assetId: aid, category: cat, addTags, addSupportedAvatars });
    }
  });
  if (!assignments.length) {
    const msg = _t("dash.autocat.nothingToApply");
    out.textContent = msg;
    showToast(msg, "warn");
    return;
  }
  try {
    const res = await api("/api/categorize/apply", {
      method: "POST",
      body: JSON.stringify({ assignments }),
    });
    const msg = _t("dash.autocat.applied", { count: res.updatedCount, backup: res.backup?.id || _t("dash.assets.none") });
    out.textContent = msg;
    showToast(msg, "ok");
    await reloadAll();
    await runAutoCatPreview();
  } catch (e) {
    const msg = _t("dash.autocat.applyError", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
}

document.getElementById("booth-list-filter")?.addEventListener("change", renderBoothCrawlTable);

document.getElementById("autocat-check-all").addEventListener("change", (e) => {
  document.querySelectorAll(".autocat-check").forEach((c) => (c.checked = e.target.checked));
});
document.getElementById("btn-autocat-preview").addEventListener("click", runAutoCatPreview);
document.getElementById("btn-autocat-apply").addEventListener("click", applyAutoCat);

document.getElementById("btn-autocat-save-rules").addEventListener("click", async () => {
  const out = document.getElementById("autocat-rules-output");
  try {
    const parsed = JSON.parse(document.getElementById("autocat-rules-json").value);
    await api("/api/categorize/rules", {
      method: "POST",
      body: JSON.stringify({ rules: parsed }),
    });
    const msg = _t("dash.autocat.rulesSaved");
    out.textContent = msg;
    showToast(msg, "ok");
    await loadAutoCatRules();
  } catch (e) {
    const msg = _t("dash.common.saveError", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
});

document.getElementById("btn-autocat-reset-rules").addEventListener("click", async () => {
  const out = document.getElementById("autocat-rules-output");
  await api("/api/categorize/rules", {
    method: "POST",
    body: JSON.stringify({ reset: true }),
  });
  const msg = _t("dash.autocat.rulesReset");
  out.textContent = msg;
  showToast(msg, "ok");
  await loadAutoCatRules();
});

document.getElementById("btn-shared-bodies-save")?.addEventListener("click", async () => {
  const out = document.getElementById("shared-bodies-output");
  try {
    const parsed = JSON.parse(document.getElementById("shared-bodies-json").value);
    await api("/api/shared-bodies", {
      method: "POST",
      body: JSON.stringify({ groups: parsed }),
    });
    const msg = _t("dash.sharedBodies.saved");
    out.textContent = msg;
    showToast(msg, "ok");
    await loadSharedBodies();
  } catch (e) {
    const msg = _t("dash.common.saveError", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
});

document.getElementById("btn-shared-bodies-reset")?.addEventListener("click", async () => {
  const out = document.getElementById("shared-bodies-output");
  await api("/api/shared-bodies", {
    method: "POST",
    body: JSON.stringify({ reset: true }),
  });
  const msg = _t("dash.sharedBodies.reset");
  out.textContent = msg;
  showToast(msg, "ok");
  await loadSharedBodies();
});

// --- 情報カードモーダル & アバター互換性検索 ---

function renderModalCompatList() {
  const listEl = document.getElementById("modal-compat-list");
  const q = (document.getElementById("modal-compat-search")?.value || "").trim().toLowerCase();
  const filtered = activeModalCompatItems.filter((entry) => {
    if (!q) return true;
    const a = entry.asset || {};
    const d = a.description || {};
    const hay = [d.name, d.creator, a.category, ...(d.tags || []), ...(entry.matchedBy || [])]
      .join(" ")
      .toLowerCase();
    return hay.includes(q);
  });
  if (!filtered.length) {
    listEl.replaceChildren(domEl("div", { className: "muted", text: _t("dash.modal.compatEmpty") }));
    return;
  }
  listEl.replaceChildren(
    ...filtered.map((entry) => {
      const a = entry.asset;
      const d = a.description || {};
      const matchBadge =
        entry.matchType === "manual_fit_only"
          ? createBadge(_t("dash.assets.manualFit"), "purple")
          : entry.matchType === "direct_and_manual"
            ? createBadge(_t("dash.modal.matchBoth"), "ok")
            : createBadge(_t("dash.modal.matchDirect"), "ok");
      return domEl(
        "div",
        { className: "compat-row-card" },
        domEl(
          "div",
          {},
          domEl("strong", { className: "clickable-title", dataset: { jumpInfo: a.id }, text: d.name || _t("dash.assets.untitled") }),
          " ",
          createBadge(a.category || formatAssetType(a.assetType)),
          " ",
          matchBadge,
          domEl("div", { className: "muted", style: "font-size:11px;", text: _t("dash.modal.matchedBy", { list: (entry.matchedBy || []).join(", ") }) })
        ),
        domEl("button", { type: "button", className: "secondary", style: "padding:4px 10px;font-size:12px;", dataset: { jumpInfo: a.id }, text: _t("dash.assets.openBtn") })
      );
    })
  );
  listEl.querySelectorAll("[data-jump-info]").forEach((el) => {
    el.addEventListener("click", () => openAssetInfoModal(el.dataset.jumpInfo));
  });
}

async function loadModalAvatarCompatibility(avatarId) {
  const includeMf = document.getElementById("modal-compat-include-mf")?.checked ?? true;
  const summaryEl = document.getElementById("modal-compat-summary");
  summaryEl.textContent = _t("dash.modal.compatLoading");
  const res = await api(
    `/api/assets/${encodeURIComponent(avatarId)}/compatible?includeManualFit=${includeMf ? "true" : "false"}`
  );
  activeModalCompatItems = res.items || [];
  summaryEl.textContent = _t("dash.modal.compatSummary", {
    tags: (res.queryTags || []).join(", "),
    total: res.totalCount,
    direct: res.directCount,
    mf: res.manualFitOnlyCount,
  });
  renderModalCompatList();
}

async function openAssetInfoModal(assetId) {
  const asset = allAssetsCache.find((a) => a.id === assetId);
  if (!asset) return;
  activeModalAssetId = assetId;
  const desc = asset.description || {};
  const extra = asset.extra || {};

  const modalThumb = document.getElementById("modal-thumb");
  if (modalThumb) {
    modalThumb.className = `asset-thumb asset-thumb-lg type-${safeAssetTypeClass(asset.assetType)}`;
    modalThumb.replaceChildren(createThumbPlaceholderSvg(asset.assetType));
    delete modalThumb.dataset.thumbLoaded;
    if (desc.imageFilename) {
      modalThumb.dataset.thumbId = asset.id;
      hydrateThumbElement(modalThumb);
    } else {
      delete modalThumb.dataset.thumbId;
    }
  }

  const modalBadgesEl = document.getElementById("modal-badges");
  if (modalBadgesEl) {
    const badgeNodes = [
      domEl("span", { className: `type-pill type-${safeAssetTypeClass(asset.assetType)}`, text: formatAssetType(asset.assetType) }),
    ];
    if (extra.manual_fit) {
      badgeNodes.push(document.createTextNode(" "), createBadge(_t("dash.assets.manualFit"), "purple"));
    }
    modalBadgesEl.replaceChildren(...badgeNodes);
  }
  document.getElementById("modal-title").textContent = desc.name || _t("dash.assets.untitled");
  document.getElementById("modal-creator").textContent = desc.creator || "";

  const metaSummaryEl = document.getElementById("modal-meta-summary");
  if (metaSummaryEl) {
    const catRow = domEl(
      "div",
      {},
      domEl("strong", { text: _t("dash.modal.categoryLabel") }),
      " ",
      asset.category ? createBadge(asset.category, "ok") : domEl("span", { className: "muted", text: _t("dash.lic.unset") })
    );
    const tagsRow = domEl("div", { style: "margin-top:4px;" }, domEl("strong", { text: _t("dash.modal.tagsLabel") }), " ");
    if ((desc.tags || []).length) {
      desc.tags.forEach((tag, idx) => {
        if (idx > 0) tagsRow.appendChild(document.createTextNode(" "));
        tagsRow.appendChild(createTagBadgeElement(tag));
      });
    } else {
      tagsRow.appendChild(domEl("span", { className: "muted", text: _t("dash.modal.noTags") }));
    }
    const avRow = domEl("div", { style: "margin-top:4px;" }, domEl("strong", { text: _t("dash.modal.avatarsLabel") }), " ");
    if ((asset.supportedAvatars || []).length) {
      asset.supportedAvatars.forEach((av, idx) => {
        if (idx > 0) avRow.appendChild(document.createTextNode(" "));
        avRow.appendChild(createBadge(av, "ok"));
      });
    } else {
      avRow.appendChild(domEl("span", { className: "muted", text: _t("dash.lic.unset") }));
    }
    const metaNodes = [catRow, tagsRow, avRow];
    if (desc.memo) {
      metaNodes.push(domEl("div", { className: "muted", style: "margin-top:4px;", text: _t("dash.modal.memoLabel", { text: desc.memo }) }));
    }
    metaSummaryEl.replaceChildren(...metaNodes);
  }
  const licenseSummaryEl = document.getElementById("modal-license-summary");
  if (licenseSummaryEl) {
    licenseSummaryEl.replaceChildren(
      domEl("strong", { text: _t("dash.modal.licenseLabel") }),
      document.createTextNode(" "),
      createLicenseBadgesFragment(asset.license)
    );
  }

  document.getElementById("modal-release-date").value = extra.release_date || "";
  document.getElementById("modal-purchase-date").value = extra.purchase_date || "";
  document.getElementById("modal-shop-url").value = extra.booth_shop_url || "";
  document.getElementById("modal-polygon-count").value = extra.polygon_count || "";
  document.getElementById("modal-material-count").value = extra.material_count || "";
  document.getElementById("modal-spec-notes").value = extra.spec_notes || "";
  document.getElementById("modal-manual-fit").checked = Boolean(extra.manual_fit);
  document.getElementById("modal-save-status").textContent = "";

  const isAvatar = asset.assetType === "Avatar";
  document.getElementById("modal-avatar-compat-editor").classList.toggle("hidden", !isAvatar);
  document.getElementById("modal-avatar-compat-section").classList.toggle("hidden", !isAvatar);
  if (isAvatar) {
    const savedTags = extra.avatar_compat_tags || [];
    document.getElementById("modal-compat-tags").value = savedTags.join(", ");
    document.getElementById("modal-compat-search").value = "";
    await loadModalAvatarCompatibility(assetId);
  }

  document.getElementById("asset-info-modal").classList.remove("hidden");
}

document.getElementById("btn-modal-close")?.addEventListener("click", () => {
  document.getElementById("asset-info-modal").classList.add("hidden");
});
document.getElementById("asset-info-modal")?.addEventListener("click", (e) => {
  if (e.target.id === "asset-info-modal") {
    document.getElementById("asset-info-modal").classList.add("hidden");
  }
});

document.getElementById("btn-modal-copy-url")?.addEventListener("click", async () => {
  const url = document.getElementById("modal-shop-url").value.trim();
  if (!url) return;
  await navigator.clipboard.writeText(url);
  const msg = _t("dash.modal.urlCopied");
  document.getElementById("modal-save-status").textContent = msg;
  showToast(msg, "ok");
});

document.getElementById("btn-modal-copy-md")?.addEventListener("click", async () => {
  const url = document.getElementById("modal-shop-url").value.trim();
  const title = document.getElementById("modal-title").textContent || "BOOTH";
  if (!url) return;
  await navigator.clipboard.writeText(`- [${title}](${url})`);
  const msg = _t("dash.modal.mdCopied");
  document.getElementById("modal-save-status").textContent = msg;
  showToast(msg, "ok");
});

document.getElementById("btn-modal-fill-suggested")?.addEventListener("click", () => {
  const asset = allAssetsCache.find((a) => a.id === activeModalAssetId);
  if (!asset) return;
  document.getElementById("modal-compat-tags").value = (asset.suggestedCompatTags || []).join(", ");
});

document.getElementById("btn-modal-save-extra")?.addEventListener("click", async () => {
  if (!activeModalAssetId) return;
  const statusEl = document.getElementById("modal-save-status");
  try {
    const asset = allAssetsCache.find((a) => a.id === activeModalAssetId);
    const payload = {
      release_date: document.getElementById("modal-release-date").value,
      purchase_date: document.getElementById("modal-purchase-date").value,
      booth_shop_url: document.getElementById("modal-shop-url").value.trim(),
      polygon_count: document.getElementById("modal-polygon-count").value.trim(),
      material_count: document.getElementById("modal-material-count").value.trim(),
      spec_notes: document.getElementById("modal-spec-notes").value.trim(),
      manual_fit: document.getElementById("modal-manual-fit").checked,
    };
    if (asset && asset.assetType === "Avatar") {
      payload.avatar_compat_tags = splitCsv(document.getElementById("modal-compat-tags").value);
    }
    await api(`/api/assets/${encodeURIComponent(activeModalAssetId)}/extra`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
    const msg = _t("dash.config.saved");
    statusEl.textContent = msg;
    showToast(msg, "ok");
    await loadAssets();
    if (asset && asset.assetType === "Avatar") {
      await loadModalAvatarCompatibility(activeModalAssetId);
    }
  } catch (e) {
    const msg = _t("dash.common.saveError", { error: e.message });
    statusEl.textContent = msg;
    showToast(msg, "error");
  }
});

document.getElementById("modal-compat-include-mf")?.addEventListener("change", () => {
  if (activeModalAssetId) loadModalAvatarCompatibility(activeModalAssetId);
});
document.getElementById("modal-compat-search")?.addEventListener("input", renderModalCompatList);

document.getElementById("filter-avatar-compat")?.addEventListener("change", resetFilterRender);
document.getElementById("filter-include-manual-fit")?.addEventListener("change", resetFilterRender);
document.getElementById("btn-view-list")?.addEventListener("click", () => {
  assetsViewMode = "list";
  syncUrlState();
  renderAssetsTable();
});
document.getElementById("btn-view-tile")?.addEventListener("click", () => {
  assetsViewMode = "tile";
  syncUrlState();
  renderAssetsTable();
});

// --- VTYLE Shop 一括登録 & Chrome/Edge DL履歴インポート & オリジナルzip移動 ---

let dlScanItemsCache = [];

document.getElementById("btn-vtyle-register")?.addEventListener("click", async () => {
  const out = document.getElementById("vtyle-output");
  const text = document.getElementById("vtyle-urls-input")?.value || "";
  if (!text.trim()) {
    const msg = _t("dash.vtyle.pasteHint");
    out.textContent = msg;
    showToast(msg, "warn");
    return;
  }
  out.textContent = _t("dash.vtyle.fetching");
  try {
    const res = await api("/api/vtyle/register", {
      method: "POST",
      body: JSON.stringify({ text, assetType: "AvatarWearable" }),
    });
    const msg = _t("dash.vtyle.regDone", { added: res.registeredCount, skipped: res.skippedExistingCount });
    out.textContent = msg;
    showToast(msg, "ok");
    document.getElementById("vtyle-urls-input").value = "";
    await reloadAll();
  } catch (e) {
    const msg = _t("err.generic", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
});

document.getElementById("dl-check-all")?.addEventListener("change", (e) => {
  document.querySelectorAll(".dl-check").forEach((c) => (c.checked = e.target.checked));
});

document.getElementById("btn-dl-scan")?.addEventListener("click", async () => {
  const out = document.getElementById("dl-output");
  const dbsEl = document.getElementById("dl-dbs-info");
  const tbody = document.getElementById("dl-tbody");
  out.textContent = _t("dash.dl.scanning");
  try {
    const customPath = (document.getElementById("dl-custom-history")?.value || "").trim();
    const onlyKnownShops = document.getElementById("dl-only-shops")?.checked ?? true;
    const res = await api("/api/downloads/scan", {
      method: "POST",
      body: JSON.stringify({
        historyPaths: customPath ? [customPath] : [],
        onlyKnownShops,
        limit: 200,
      }),
    });
    dlScanItemsCache = res.items || [];
    dbsEl.textContent = _t("dash.dl.dbsInfo", { count: (res.scannedDbs || []).length }) + (res.errors?.length ? ` / ${res.errors.join("; ")}` : "");
    const doneMsg = _t("dash.dl.scanDone", { count: res.totalFound });
    out.textContent = doneMsg;
    showToast(doneMsg, "ok");

    if (!dlScanItemsCache.length) {
      tbody.replaceChildren(createEmptyRow(4, _t("dash.dl.empty")));
      return;
    }

    tbody.replaceChildren(
      ...dlScanItemsCache.map((item, idx) => {
        const shopBadge =
          item.shopType === "booth"
            ? createBadge("BOOTH", "pink")
            : item.shopType === "vtyle"
              ? createBadge("VTYLE", "blue")
              : createBadge(_t("dash.dl.otherShop"));
        const statusBadge = item.alreadyInKonoAsset
          ? createBadge(_t("dash.booth.registered"), "ok")
          : createBadge(_t("dash.dl.unregistered"), "warn");
        const fileBadge = item.fileExists
          ? createBadge(_t("dash.dl.fileExists"), "ok")
          : createBadge(_t("dash.dl.fileMissing"), "danger");
        const safeSrc = safeHttpUrl(item.sourceUrl);
        const srcNode = safeSrc
          ? domEl("a", { href: safeSrc, target: "_blank", rel: "noopener noreferrer", text: safeSrc })
          : String(item.sourceUrl || _t("dash.dl.noUrl"));
        return domEl(
          "tr",
          {},
          domEl("td", {}, domEl("input", { type: "checkbox", className: "dl-check", value: idx, checked: !item.alreadyInKonoAsset })),
          domEl("td", {}, shopBadge, " ", statusBadge, " ", fileBadge),
          domEl("td", {}, domEl("strong", { text: item.fileName }), domEl("div", { className: "muted", text: item.downloadDate || _t("dash.dl.dateUnknown") })),
          domEl("td", { className: "muted", style: "word-break:break-all;" }, srcNode)
        );
      })
    );
  } catch (e) {
    const msg = _t("dash.dl.scanError", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
});

document.getElementById("btn-dl-import")?.addEventListener("click", async () => {
  const out = document.getElementById("dl-output");
  const indices = Array.from(document.querySelectorAll(".dl-check:checked")).map((c) => Number(c.value));
  if (!indices.length) {
    const msg = _t("dash.dl.selectFirst");
    out.textContent = msg;
    showToast(msg, "warn");
    return;
  }
  const entries = indices.map((i) => dlScanItemsCache[i]).filter(Boolean);
  out.textContent = _t("dash.dl.importing");
  try {
    const res = await api("/api/downloads/import", {
      method: "POST",
      body: JSON.stringify({
        entries,
        assetType: "AvatarWearable",
        archiveOriginal: document.getElementById("dl-archive-zip")?.checked ?? true,
        moveOriginal: document.getElementById("dl-move-zip")?.checked ?? false,
      }),
    });
    const msg = _t("dash.dl.importDone", {
      imported: res.importedCount,
      created: res.createdNewCount,
      archived: res.archivedFilesCount,
    });
    out.textContent = msg;
    showToast(msg, "ok");
    await reloadAll();
  } catch (e) {
    const msg = _t("dash.dl.importError", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
});

document.getElementById("btn-orig-archive")?.addEventListener("click", async () => {
  const out = document.getElementById("orig-output");
  const assetId = document.getElementById("orig-asset-select")?.value;
  const srcPath = (document.getElementById("orig-file-path")?.value || "").trim();
  const move = document.getElementById("orig-move-flag")?.checked ?? false;
  if (!assetId || !srcPath) {
    const msg = _t("dash.orig.needArgs");
    out.textContent = msg;
    showToast(msg, "warn");
    return;
  }
  out.textContent = move ? _t("dash.orig.moving") : _t("dash.orig.copying");
  try {
    const res = await api(`/api/assets/${encodeURIComponent(assetId)}/archive-original`, {
      method: "POST",
      body: JSON.stringify({ srcPath, move }),
    });
    const msg = move
      ? _t("dash.orig.doneMove", { path: res.destPath })
      : _t("dash.orig.doneCopy", { path: res.destPath });
    out.textContent = msg;
    showToast(msg, "ok");
    document.getElementById("orig-file-path").value = "";
  } catch (e) {
    const msg = _t("err.generic", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
});

// --- Phase 7: コーデ管理 / アップデートチェッカー / 容量・ポリゴン数 ---

let outfitsCache = [];
let outfitSelectedAssetIds = new Set();

function formatBytesHuman(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function refreshOutfitPickers() {
  const avSel = document.getElementById("outfit-avatar-select");
  if (avSel) {
    const prev = avSel.value;
    const avatars = allAssetsCache.filter((a) => a.assetType === "Avatar");
    avSel.replaceChildren(
      domEl("option", { value: "", text: _t("dash.outfits.selectAvatar") }),
      ...avatars.map((a) => domEl("option", { value: a.id, text: a.description?.name || a.id }))
    );
    if (prev) avSel.value = prev;
  }

  const uSel = document.getElementById("outfit-unity-project-select");
  if (uSel) {
    const prevU = uSel.value;
    if (!unityProjectsCache.length) {
      uSel.replaceChildren(domEl("option", { value: "", text: _t("dash.outfits.noUnityProj") }));
    } else {
      uSel.replaceChildren(
        ...unityProjectsCache.map((p) => domEl("option", { value: p.path, dataset: { name: p.name }, text: p.name || p.path }))
      );
      if (prevU) uSel.value = prevU;
    }
  }
  renderOutfitAssetPicker();
}

function renderOutfitAssetPicker() {
  const box = document.getElementById("outfit-asset-picker");
  const countEl = document.getElementById("outfit-selected-count");
  if (!box) return;
  const q = (document.getElementById("outfit-asset-filter")?.value || "").trim().toLowerCase();
  const candidates = allAssetsCache.filter((a) => {
    if (a.assetType === "Avatar") return false;
    if (!q) return true;
    const hay = `${a.description?.name || ""} ${a.category || ""} ${(a.description?.tags || []).join(" ")}`.toLowerCase();
    return hay.includes(q);
  });

  if (countEl) countEl.textContent = _t("dash.outfits.selectedCount", { count: outfitSelectedAssetIds.size });

  if (!candidates.length) {
    box.replaceChildren(domEl("div", { className: "muted", text: _t("dash.assets.empty") }));
    return;
  }
  box.replaceChildren(
    ...candidates.map((a) => {
      const checked = outfitSelectedAssetIds.has(a.id);
      return domEl(
        "label",
        { className: `outfit-pick-card${checked ? " selected" : ""}` },
        domEl("input", { type: "checkbox", className: "outfit-asset-cb", value: a.id, checked }),
        createThumbBoxElement(a, "asset-thumb-sm"),
        domEl(
          "div",
          { className: "outfit-pick-meta" },
          domEl("span", { className: "outfit-pick-name", text: a.description?.name || a.id }),
          domEl("span", { className: "muted", text: a.category || formatAssetType(a.assetType) })
        )
      );
    })
  );

  observeThumbnails(box);

  box.querySelectorAll(".outfit-asset-cb").forEach((cb) => {
    cb.addEventListener("change", () => {
      if (cb.checked) outfitSelectedAssetIds.add(cb.value);
      else outfitSelectedAssetIds.delete(cb.value);
      cb.closest(".outfit-pick-card")?.classList.toggle("selected", cb.checked);
      if (countEl) countEl.textContent = _t("dash.outfits.selectedCount", { count: outfitSelectedAssetIds.size });
    });
  });
}

document.getElementById("outfit-asset-filter")?.addEventListener("input", renderOutfitAssetPicker);

function resetOutfitForm() {
  document.getElementById("outfit-edit-id").value = "";
  document.getElementById("outfit-name").value = "";
  document.getElementById("outfit-avatar-select").value = "";
  document.getElementById("outfit-notes").value = "";
  outfitSelectedAssetIds = new Set();
  renderOutfitAssetPicker();
}

document.getElementById("btn-outfit-reset")?.addEventListener("click", resetOutfitForm);

document.getElementById("btn-outfit-save")?.addEventListener("click", async () => {
  const out = document.getElementById("outfit-output");
  const name = (document.getElementById("outfit-name")?.value || "").trim();
  if (!name) {
    const msg = _t("dash.outfits.nameRequired");
    out.textContent = msg;
    showToast(msg, "warn");
    return;
  }
  try {
    await api("/api/outfits", {
      method: "POST",
      body: JSON.stringify({
        id: document.getElementById("outfit-edit-id").value.trim(),
        name,
        avatarId: document.getElementById("outfit-avatar-select").value,
        assetIds: Array.from(outfitSelectedAssetIds),
        notes: document.getElementById("outfit-notes").value.trim(),
      }),
    });
    const msg = _t("dash.outfits.saved", { name });
    out.textContent = msg;
    showToast(msg, "ok");
    resetOutfitForm();
    await loadOutfits();
    await loadHealth();
  } catch (e) {
    const msg = _t("dash.common.saveError", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
});

async function loadOutfits() {
  const tbody = document.getElementById("outfits-tbody");
  if (!tbody) return;
  try {
    const res = await api("/api/outfits");
    outfitsCache = res.items || [];
    if (!outfitsCache.length) {
      tbody.replaceChildren(createEmptyRow(3, _t("dash.outfits.empty")));
      return;
    }
    const byId = new Map(allAssetsCache.map((a) => [a.id, a]));
    tbody.replaceChildren(
      ...outfitsCache.map((o) => {
        const avName = byId.get(o.avatar_id)?.description?.name || (o.avatar_id ? o.avatar_id : _t("dash.lic.unset"));
        const cnt = (o.asset_ids || []).length;
        return domEl(
          "tr",
          {},
          domEl("td", {}, domEl("strong", { text: o.name }), o.notes ? domEl("div", { className: "muted", text: o.notes }) : null),
          domEl(
            "td",
            {},
            createBadge(_t("dash.outfits.avatarLabel", { name: avName }), "blue"),
            " ",
            createBadge(_t("dash.outfits.itemsCount", { count: cnt }), "ok")
          ),
          domEl(
            "td",
            {},
            domEl(
              "div",
              { className: "controls", style: "margin:0;" },
              domEl("button", { className: "secondary btn-outfit-credits", dataset: { id: o.id }, text: _t("dash.outfits.creditsBtn") }),
              domEl("button", { className: "pink btn-outfit-unity", dataset: { id: o.id }, text: _t("dash.outfits.unityBtn") }),
              domEl("button", { className: "secondary btn-outfit-edit", dataset: { id: o.id }, text: _t("dash.outfits.editBtn") }),
              domEl("button", { className: "danger btn-outfit-del", dataset: { id: o.id }, text: _t("dash.backup.deleteBtn") })
            )
          )
        );
      })
    );

    tbody.querySelectorAll(".btn-outfit-credits").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const out = document.getElementById("outfit-output");
        try {
          const c = await api(`/api/outfits/${encodeURIComponent(btn.dataset.id)}/credits`);
          document.getElementById("outfit-credits-box").classList.remove("hidden");
          document.getElementById("outfit-credits-pre").textContent = c.markdown || "";
          const warnEl = document.getElementById("outfit-credits-warnings");
          if (warnEl) {
            if ((c.warnings || []).length) {
              const nodes = [];
              c.warnings.forEach((w, idx) => {
                if (idx > 0) nodes.push(document.createTextNode(" "));
                nodes.push(createBadge(`注意: ${w}`, "warn"));
              });
              warnEl.replaceChildren(...nodes);
            } else {
              warnEl.replaceChildren(createBadge(_t("dash.outfits.noLicWarn"), "ok"));
            }
          }
          const msg = _t("dash.outfits.creditsDone", { name: c.outfitName, count: c.itemCount });
          out.textContent = msg;
          showToast(msg, "ok");
        } catch (e) {
          const msg = _t("err.generic", { error: e.message });
          out.textContent = msg;
          showToast(msg, "error");
        }
      });
    });

    tbody.querySelectorAll(".btn-outfit-unity").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const out = document.getElementById("outfit-output");
        const sel = document.getElementById("outfit-unity-project-select");
        const projPath = sel?.value || "";
        const projName = sel?.selectedOptions?.[0]?.dataset?.name || "";
        if (!projPath) {
          const msg = _t("dash.unity.selectProjectFirst");
          out.textContent = msg;
          showToast(msg, "warn");
          return;
        }
        out.textContent = _t("dash.unity.sending");
        try {
          const outfitPayload = { projectPath: projPath, projectName: projName };
          const hostCall = invokeParentUnityAction("send_outfit", outfitPayload, btn.dataset.id);
          const r = hostCall
            ? await hostCall
            : await api(`/api/outfits/${encodeURIComponent(btn.dataset.id)}/send-unity`, {
                method: "POST",
                body: JSON.stringify(outfitPayload),
              });
          const msg = _t("dash.outfits.unityDone", { count: r.copiedFilesCount, dest: r.destWindowsDir || r.destDir });
          out.textContent = msg;
          showToast(msg, "ok");
          await loadUnityHistory();
        } catch (e) {
          const msg = _t("dash.unity.sendError", { error: e.message });
          out.textContent = msg;
          showToast(msg, "error");
        }
      });
    });

    tbody.querySelectorAll(".btn-outfit-edit").forEach((btn) => {
      btn.addEventListener("click", () => {
        const o = outfitsCache.find((x) => x.id === btn.dataset.id);
        if (!o) return;
        document.getElementById("outfit-edit-id").value = o.id;
        document.getElementById("outfit-name").value = o.name || "";
        document.getElementById("outfit-avatar-select").value = o.avatar_id || "";
        document.getElementById("outfit-notes").value = o.notes || "";
        outfitSelectedAssetIds = new Set(o.asset_ids || []);
        renderOutfitAssetPicker();
        document.getElementById("outfit-output").textContent = _t("dash.outfits.editing", { name: o.name });
      });
    });

    tbody.querySelectorAll(".btn-outfit-del").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const o = outfitsCache.find((x) => x.id === btn.dataset.id);
        if (!confirm(_t("dash.outfits.deleteConfirm", { name: o?.name || btn.dataset.id }))) return;
        await api(`/api/outfits/${encodeURIComponent(btn.dataset.id)}/delete`, { method: "POST" });
        await loadOutfits();
        await loadHealth();
      });
    });
  } catch (e) {
    tbody.replaceChildren(createEmptyRow(3, _t("dash.common.loadError", { error: e.message })));
  }
}

document.getElementById("btn-outfit-copy-credits")?.addEventListener("click", async () => {
  const txt = document.getElementById("outfit-credits-pre")?.textContent || "";
  if (!txt) return;
  await navigator.clipboard.writeText(txt);
  const msg = _t("dash.outfits.creditsCopied");
  document.getElementById("outfit-output").textContent = msg;
  showToast(msg, "ok");
});

// --- BOOTH アップデートチェッカー ---

async function loadUpdates() {
  const tbody = document.getElementById("updates-tbody");
  if (!tbody) return;
  try {
    const res = await api("/api/updates");
    const items = res.items || [];
    if (!items.length) {
      tbody.replaceChildren(createEmptyRow(5, _t("dash.updates.empty")));
      return;
    }
    tbody.replaceChildren(
      ...items.map((u) => {
        const badge = u.has_update
          ? createBadge(_t("dash.updates.hasUpdate"), "danger")
          : createBadge(_t("dash.updates.latest"), "ok");
        const url = safeHttpUrl(`https://booth.pm/ja/items/${encodeURIComponent(String(u.booth_item_id ?? ""))}`);
        const boothNode = url
          ? domEl("a", { href: url, target: "_blank", rel: "noopener noreferrer", text: `BOOTH #${u.booth_item_id}` })
          : `BOOTH #${u.booth_item_id}`;
        return domEl(
          "tr",
          {},
          domEl("td", {}, badge),
          domEl("td", {}, domEl("strong", { text: u.asset_name || u.last_title }), domEl("div", { className: "muted" }, boothNode)),
          domEl(
            "td",
            {},
            String(u.update_reason || ""),
            u.last_price ? domEl("div", { className: "muted", text: _t("dash.updates.price", { price: u.last_price }) }) : null
          ),
          domEl("td", { className: "muted", text: (u.last_checked_at || "").slice(0, 19).replace("T", " ") }),
          domEl(
            "td",
            {},
            u.has_update
              ? domEl("button", { className: "secondary btn-update-dismiss", dataset: { bid: u.booth_item_id }, text: _t("dash.updates.dismissBtn") })
              : domEl("span", { className: "muted", text: "-" })
          )
        );
      })
    );

    tbody.querySelectorAll(".btn-update-dismiss").forEach((btn) => {
      btn.addEventListener("click", async () => {
        await api(`/api/updates/${encodeURIComponent(btn.dataset.bid)}/dismiss`, { method: "POST" });
        await loadUpdates();
        await loadHealth();
      });
    });
  } catch (e) {
    tbody.replaceChildren(createEmptyRow(5, _t("dash.common.loadError", { error: e.message })));
  }
}

document.getElementById("btn-updates-check")?.addEventListener("click", async () => {
  const out = document.getElementById("updates-output");
  out.textContent = _t("dash.updates.checking");
  try {
    const res = await api("/api/updates/check", { method: "POST", body: JSON.stringify({}) });
    const msg = _t("dash.updates.checkDone", {
      checked: res.checkedCount,
      found: res.updatesFoundCount,
      specs: res.specsExtractedCount,
    }) + (res.errors?.length ? ` / Error: ${res.errors.length}` : "");
    out.textContent = msg;
    showToast(msg, res.errors?.length ? "warn" : "ok");
    await Promise.all([loadUpdates(), loadAssets(), loadStorageAnalysis(), loadHealth()]);
  } catch (e) {
    const msg = _t("err.generic", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
});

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
  let el = document.getElementById("kap-dash-accent-style");
  if (!el) {
    el = document.createElement("style");
    el.id = "kap-dash-accent-style";
    document.head.appendChild(el);
  }
  const css = effective === "pink"
    ? `:root { --accent: #e11d48 !important; --accent-hover: #be123c !important; --accent-soft: rgba(225, 29, 72, 0.12) !important; --accent-soft-text: #be123c !important; --primary: #e11d48 !important; }
       :root[data-theme="dark"], :root[data-theme="amoled"], :root[data-theme="discord"], :root[data-theme="sakura_dark"], :root[data-theme="cyber"] { --accent-soft: rgba(244, 63, 94, 0.2) !important; --accent-soft-text: #fda4af !important; }`
    : `:root { --accent: #0ea5e9 !important; --accent-hover: #0284c7 !important; --accent-soft: #e0f2fe !important; --accent-soft-text: #0369a1 !important; --primary: #0ea5e9 !important; }
       :root[data-theme="dark"], :root[data-theme="amoled"], :root[data-theme="discord"], :root[data-theme="sakura_dark"], :root[data-theme="cyber"] { --accent-soft: rgba(14, 165, 233, 0.2) !important; --accent-soft-text: #7dd3fc !important; }`;

  if (el.textContent !== css) el.textContent = css;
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
