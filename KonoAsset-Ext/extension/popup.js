const DEFAULT_BRIDGE_PORT = 18321;
const RESERVED_TEST_PORT = 18322;
const OFFICIAL_EXTENSION_ID = "mkbmfgiodgebomknolkageifhimohlak";
let API_BASE = `http://127.0.0.1:${DEFAULT_BRIDGE_PORT}`;
const BOOTH_RE = /^https?:\/\/(?:[a-zA-Z0-9-]+\.)?booth\.pm\/(?:[a-z]{2}\/)?items\/\d+/;
const i18n = window.KapI18n;
const t = (k, v) => (i18n ? i18n.t(k, v) : k);

let currentBoothUrl = null;
let lastHealthData = null;
let lastHealthState = null;

function normalizeBridgePort(value) {
  const p = Number(value);
  if (Number.isInteger(p) && p >= 1024 && p <= 65535 && p !== RESERVED_TEST_PORT) return p;
  return null;
}

async function loadBridgePort() {
  let raw = DEFAULT_BRIDGE_PORT;
  if (chrome?.storage?.local) {
    raw = await new Promise((resolve) => {
      chrome.storage.local.get({ bridge_port: DEFAULT_BRIDGE_PORT }, (st) => resolve(st.bridge_port));
    });
  } else {
    try { raw = localStorage.getItem("kap_bridge_port") || DEFAULT_BRIDGE_PORT; } catch {}
  }
  const port = normalizeBridgePort(raw) || DEFAULT_BRIDGE_PORT;
  API_BASE = `http://127.0.0.1:${port}`;
  const input = document.getElementById("kap-bridge-port");
  if (input) input.value = String(port);
  return port;
}

async function saveBridgePort(port) {
  API_BASE = `http://127.0.0.1:${port}`;
  displayedLibraryId = undefined;
  if (chrome?.storage?.local) {
    await new Promise((resolve) => chrome.storage.local.set({ bridge_port: port }, resolve));
  }
  try { localStorage.setItem("kap_bridge_port", String(port)); } catch {}
}

async function getApiToken() {
  if (chrome?.storage?.local) {
    return new Promise((resolve) => {
      chrome.storage.local.get({ api_token: "" }, (st) => resolve(String(st.api_token || "").trim()));
    });
  }
  return "";
}

let displayedLibraryId;
async function bridgeFetch(url, options = {}) {
  const token = await getApiToken();
  if (token && window.KapPortSync?.ensureAuthenticatedPort) {
    let targetPort = null;
    try {
      targetPort = Number(new URL(url).port);
    } catch {}
    if (!targetPort || !(await window.KapPortSync.ensureAuthenticatedPort(targetPort, token))) {
      const err = new Error("Bridge authentication verification failed");
      err.code = "AUTH_VERIFY_FAILED";
      throw err;
    }
  }
  const headers = { ...(options.headers || {}) };
  if (token) headers["X-KonoAsset-Token"] = token;
  if (displayedLibraryId) headers["X-KonoAsset-Library-Id"] = displayedLibraryId;
  const res = await fetch(url, { ...options, headers, credentials: "omit" });
  if (res.status === 409) {
    const {code} = await res.clone().json();
    if (code === "target_mismatch") throw new Error(t("dash.library.mismatch"));
    if (code === "library_changed") throw new Error(t("dash.library.changed"));
  }
  return res;
}

function renderStatusCard(data, state = null) {
  const card = document.getElementById("status-card");
  if (!card) return;
  const element = (tag, text, className = "") => {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = text;
    return node;
  };
  if (!data) {
    if (state?.status === "auth_required") {
      card.replaceChildren(
        element("div", t("popup.authRequired"), "status-ng"),
        element("div", t("popup.authRequiredHint")),
      );
      return;
    }
    if (state?.status === "server_error") {
      const httpStatus = state.httpStatus || 500;
      card.replaceChildren(
        element("div", t("popup.serverError", { status: httpStatus }), "status-ng"),
        element("div", t("popup.serverErrorHint", { status: httpStatus })),
      );
      return;
    }
    card.replaceChildren(element("div", t("popup.disconnected"), "status-ng"), element("div", t("popup.startHint")));
    return;
  }
  const row = (label, value, className) => {
    const group = element("div", "", "row");
    group.append(element("span", t(label)), element("span", value, className));
    return group;
  };
  const running = data.konoassetRunning !== false;
  const counts = data.counts || {};
  card.replaceChildren(
    row("popup.bridge", t("popup.connected"), "status-ok"),
    row("popup.konoasset", t(running ? "popup.runningLocked" : "popup.stoppedWritable"), running ? "status-ng" : "status-ok"),
    row("popup.assets", t("popup.assetsCount", { total: Number(counts.assets) || 0, unclassified: Number(counts.unclassified) || 0 })),
    row("popup.boothList", t("popup.itemsCount", { count: Number(counts.boothCrawlTotal) || 0 })),
    row("popup.licensed", t("popup.itemsCount", { count: Number(counts.licensedAssets) || 0 })),
  );
}

function renderDlModeLabel(mode) {
  const label = document.getElementById("kap-dl-mode-label");
  if (label) {
    label.textContent = mode === "move" ? t("popup.dlModeMove") : t("popup.dlModeCopy");
  }
}

async function getStoredLang() {
  if (chrome?.storage?.local) {
    return new Promise((resolve) => {
      chrome.storage.local.get({ ui_lang: "" }, (st) => resolve(st.ui_lang || ""));
    });
  }
  try {
    return localStorage.getItem("kap_ui_lang") || "";
  } catch {
    return "";
  }
}

function storeLang(lang) {
  if (chrome?.storage?.local) {
    chrome.storage.local.set({ ui_lang: lang });
  }
  try {
    localStorage.setItem("kap_ui_lang", lang);
  } catch {}
}

let autoPairPollTimer = null;
let autoPairInFlight = false;
let lastAutoPairFailureReason = null;

function isLegacyExtensionId() {
  return Boolean(typeof chrome !== "undefined" && chrome?.runtime?.id && chrome.runtime.id !== OFFICIAL_EXTENSION_ID);
}

function updatePairGuideCopy() {
  const titleEl = document.getElementById("kap-pair-guide-title");
  const bodyEl = document.getElementById("kap-pair-guide-text");
  const retryBtn = document.getElementById("kap-auto-pair-retry");
  const legacy = isLegacyExtensionId();
  if (titleEl) {
    titleEl.dataset.i18n = legacy ? "popup.pairGuideLegacyTitle" : "popup.pairGuideTitle";
    titleEl.textContent = t(titleEl.dataset.i18n);
  }
  if (bodyEl) {
    bodyEl.dataset.i18n = legacy ? "popup.pairGuideLegacyBody" : "popup.pairGuideBody";
    bodyEl.textContent = legacy
      ? t("popup.pairGuideLegacyBody", { id: chrome.runtime.id })
      : t("popup.pairGuideBody");
  }
  if (retryBtn) {
    retryBtn.classList.toggle("hidden", legacy);
  }
}

function setPairGuideVisible(visible) {
  const card = document.getElementById("kap-pair-guide-card");
  if (!card) return;
  if (visible) updatePairGuideCopy();
  card.classList.toggle("hidden", !visible);
  if (visible && !isLegacyExtensionId() && !autoPairPollTimer) {
    autoPairPollTimer = setInterval(() => {
      void tryAutoPairFromPopup(false);
    }, 2500);
  } else if ((!visible || isLegacyExtensionId()) && autoPairPollTimer) {
    clearInterval(autoPairPollTimer);
    autoPairPollTimer = null;
  }
}

async function tryAutoPairFromPopup(showMessage = false) {
  const msg = document.getElementById("msg");
  if (isLegacyExtensionId()) {
    updatePairGuideCopy();
    if (showMessage && msg) {
      msg.textContent = t("popup.autoPairLegacyId", { id: chrome.runtime.id });
    }
    return false;
  }
  if (autoPairInFlight) return false;
  autoPairInFlight = true;
  try {
    let result = null;
    try {
      if (chrome?.runtime?.sendMessage) {
        result = await chrome.runtime.sendMessage({ type: "AUTO_PAIR_EXTENSION" });
      }
    } catch {}
    if (!result) {
      let targetPort = null;
      try { targetPort = Number(new URL(API_BASE).port); } catch {}
      if (window.KapPortSync?.ensureAuthenticatedPort && targetPort) {
        let ok = await window.KapPortSync.ensureAuthenticatedPort(targetPort, "");
        if (!ok && window.KapPortSync.resolveBridgePort) {
          const resolved = await window.KapPortSync.resolveBridgePort({ force: false, ignoreStoredToken: true });
          if (resolved?.healthy && resolved.port) {
            targetPort = resolved.port;
            API_BASE = `http://127.0.0.1:${targetPort}`;
            const input = document.getElementById("kap-bridge-port");
            if (input && document.activeElement !== input) input.value = String(targetPort);
            ok = true;
          }
        }
        if (!ok) {
          result = { ok: false, reason: "offline" };
        }
      }
      if (!result) {
        const res = await fetch(`${API_BASE}/api/extension/pairing/claim`, {
          method: "POST",
          redirect: "error",
          credentials: "omit",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        });
        if (!res.ok) {
          result = { ok: false, reason: res.status === 403 ? "not_listening" : "http_error" };
        } else {
          const data = await res.json();
          if (data?.ok === true && typeof data.apiToken === "string" && data.apiToken.trim()) {
            const token = data.apiToken.trim();
            if (chrome?.storage?.local) {
              await new Promise((resolve) => chrome.storage.local.set({ api_token: token }, resolve));
            }
            result = { ok: true, port: targetPort };
          } else {
            result = { ok: false, reason: "invalid_response" };
          }
        }
      }
    }
    if (result?.ok) {
      if (result.port && normalizeBridgePort(result.port)) {
        API_BASE = `http://127.0.0.1:${result.port}`;
        const input = document.getElementById("kap-bridge-port");
        if (input && document.activeElement !== input) input.value = String(result.port);
      }
      const savedToken = await getApiToken();
      const tokenInput = document.getElementById("kap-bridge-token");
      if (tokenInput && savedToken) tokenInput.value = savedToken;
      if (window.KapPortSync?.clearAuthenticatedPorts) {
        window.KapPortSync.clearAuthenticatedPorts();
      }
      displayedLibraryId = undefined;
      const verified = await refreshHealth({ skipAutoPair: true });
      if (verified?.ok) {
        lastAutoPairFailureReason = null;
        if (msg) msg.textContent = t("popup.autoPairSuccess");
        return true;
      }
      lastAutoPairFailureReason = verified?.reason === "offline" ? "offline" : "verify_failed";
      if (verified?.reason === "auth") {
        setPairGuideVisible(true);
        if (msg) msg.textContent = t("popup.autoPairVerifyFailed");
      } else if (verified?.reason === "server_error") {
        setPairGuideVisible(false);
        if (msg) msg.textContent = t("popup.serverErrorHint", { status: verified.status || 500 });
      } else {
        setPairGuideVisible(false);
        if (msg) msg.textContent = t("popup.autoPairOffline");
      }
      return false;
    }
    lastAutoPairFailureReason = result?.reason || "not_listening";
    if (showMessage && msg) {
      if (result?.reason === "legacy_id") {
        msg.textContent = t("popup.autoPairLegacyId", { id: chrome?.runtime?.id || "" });
      } else if (result?.reason === "offline") {
        msg.textContent = t("popup.autoPairOffline");
      } else {
        msg.textContent = t("popup.autoPairNotListening");
      }
    }
  } catch {
    lastAutoPairFailureReason = "offline";
    if (showMessage && msg) {
      msg.textContent = t("popup.autoPairOffline");
    }
  } finally {
    autoPairInFlight = false;
  }
  return false;
}

async function applyDisconnectedState(statusInfo) {
  lastHealthData = null;
  lastHealthState = statusInfo;
  const stored = await getStoredLang();
  const fallback = stored || navigator.language || "ja";
  if (i18n) {
    const norm = await i18n.setLang(fallback);
    document.getElementById("opt-lang").value = norm;
  }
  renderStatusCard(null, statusInfo);
}

async function refreshHealth({ skipAutoPair = false } = {}) {
  let autoPairAttempted = false;
  try {
    const [hRes, cRes] = await Promise.all([
      bridgeFetch(`${API_BASE}/api/stats`),
      bridgeFetch(`${API_BASE}/api/config`),
    ]);
    if (hRes.status === 401 || cRes.status === 401) {
      if (!skipAutoPair && !autoPairAttempted) {
        autoPairAttempted = true;
        if (await tryAutoPairFromPopup(false)) {
          return { ok: true };
        }
      }
      setPairGuideVisible(true);
      await applyDisconnectedState({ status: "auth_required", httpStatus: 401 });
      return { ok: false, reason: "auth", status: 401 };
    }
    if (!hRes.ok || !cRes.ok) {
      const errStatus = !hRes.ok ? hRes.status : cRes.status;
      setPairGuideVisible(false);
      await applyDisconnectedState({ status: "server_error", httpStatus: errStatus });
      return { ok: false, reason: "server_error", status: errStatus };
    }
    setPairGuideVisible(false);
    const data = await hRes.json();
    const cfg = await cRes.json();
    displayedLibraryId ??= cfg.libraryId;
    lastHealthData = data;
    lastHealthState = null;
    document.documentElement.dataset.theme = cfg.ui_theme || "light";
    if (i18n && cfg.ui_lang) {
      const norm = await i18n.setLang(cfg.ui_lang);
      document.getElementById("opt-lang").value = norm;
      storeLang(norm);
    }
    document.getElementById("opt-auto-mode").checked = Boolean(cfg.booth_auto_mode);
    document.getElementById("opt-auto-reg").checked = Boolean(cfg.booth_auto_register_purchased);
    document.getElementById("opt-capture-unpurchased").checked = Boolean(cfg.booth_capture_unpurchased);
    document.getElementById("opt-auto-flush").checked = cfg.auto_flush_on_exit !== false;
    document.getElementById("opt-allow-running").checked = Boolean(cfg.allow_write_while_running);
    renderStatusCard(data);
    try {
      const manifest = chrome?.runtime?.getManifest ? chrome.runtime.getManifest() : {};
      const browser = /\bEdg\//i.test(navigator.userAgent || "") ? "Edge" : "Chrome";
      bridgeFetch(`${API_BASE}/api/extension/ping`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          version: String(manifest.version_name || manifest.version || ""),
          browser,
        }),
      }).catch(() => {});
    } catch {}
    return { ok: true };
  } catch (err) {
    if (err?.code === "AUTH_VERIFY_FAILED") {
      if (!skipAutoPair && !autoPairAttempted) {
        autoPairAttempted = true;
        if (await tryAutoPairFromPopup(false)) {
          return { ok: true };
        }
        if (lastAutoPairFailureReason === "offline") {
          setPairGuideVisible(false);
          await applyDisconnectedState({ status: "offline" });
          return { ok: false, reason: "offline" };
        }
      }
      setPairGuideVisible(true);
      await applyDisconnectedState({ status: "auth_required", httpStatus: 401 });
      return { ok: false, reason: "auth", status: 401 };
    }
    setPairGuideVisible(false);
    await applyDisconnectedState({ status: "offline" });
    return { ok: false, reason: "offline" };
  }
}

async function saveAutoModeSettings(event) {
  const msg = document.getElementById("msg");
  try {
    const res = await bridgeFetch(`${API_BASE}/api/config`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        booth_auto_mode: document.getElementById("opt-auto-mode").checked,
        booth_auto_register_purchased: document.getElementById("opt-auto-reg").checked,
        booth_capture_unpurchased: document.getElementById("opt-capture-unpurchased").checked,
        auto_flush_on_exit: document.getElementById("opt-auto-flush").checked,
        allow_write_while_running: document.getElementById("opt-allow-running").checked,
      }),
    });
    if (res.ok) msg.textContent = t("popup.savedSettings");
    else {
      if (res.status === 401) void refreshHealth();
      throw new Error(i18n ? i18n.formatError(res.status) : `HTTP ${res.status}`);
    }
  } catch (e) {
    if (event?.target) event.target.checked = !event.target.checked;
    msg.textContent = t("popup.saveError", { error: e.message });
  }
}

let languageRequest = 0;
async function onLangChange(e) {
  const request = ++languageRequest;
  const lang = i18n ? i18n.normalizeLang(e.target.value) : e.target.value;
  const applied = i18n ? await i18n.setLang(lang) : lang;
  if (request !== languageRequest) return;
  e.target.value = applied;
  storeLang(applied);
  renderStatusCard(lastHealthData, lastHealthState);
  updatePairGuideCopy();
  const cb = document.getElementById("kap-dl-mode-toggle");
  if (cb) renderDlModeLabel(cb.checked ? "move" : "copy");
  try {
    const response = await bridgeFetch(`${API_BASE}/api/config`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ui_lang: applied }),
    });
    if (request !== languageRequest) return;
    if (!response.ok) {
      if (response.status === 401) void refreshHealth();
      throw new Error(String(response.status));
    }
    document.getElementById("msg").textContent = t("popup.savedSettings");
  } catch (err) {
    if (request === languageRequest) document.getElementById("msg").textContent = t("popup.saveError", {error:err.message});
  }
}

document.getElementById("opt-lang").addEventListener("change", onLangChange);
document.getElementById("opt-auto-mode").addEventListener("change", saveAutoModeSettings);
document.getElementById("opt-auto-reg").addEventListener("change", saveAutoModeSettings);
document.getElementById("opt-capture-unpurchased").addEventListener("change", saveAutoModeSettings);
document.getElementById("opt-auto-flush").addEventListener("change", saveAutoModeSettings);
document.getElementById("opt-allow-running").addEventListener("change", saveAutoModeSettings);

async function detectActiveBoothTab() {
  if (!chrome?.tabs?.query) return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.url && BOOTH_RE.test(tab.url)) {
    currentBoothUrl = tab.url;
    document.getElementById("btn-add-booth-tab").classList.remove("hidden");
  }
}

document.getElementById("btn-add-booth-tab").addEventListener("click", async () => {
  const msg = document.getElementById("msg");
  if (!currentBoothUrl) return;
  msg.textContent = t("popup.addingBooth");
  try {
    const res = await bridgeFetch(`${API_BASE}/api/booth/crawl/add`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ urls: [currentBoothUrl] }),
    });
    const data = await res.json();
    msg.textContent = res.ok
      ? t("popup.addedBooth", { count: data.addedCount })
      : (i18n ? i18n.formatError(res.status, data.error) : data.error);
    refreshHealth();
  } catch (e) {
    msg.textContent = t("popup.commError", { error: e.message });
  }
});

document.getElementById("open-dashboard").addEventListener("click", async () => {
  let targetUrl = `${API_BASE}/`;
  try {
    const res = await bridgeFetch(`${API_BASE}/api/extension/dashboard-code`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    if (res.ok) {
      const data = await res.json();
      if (data?.ok === true && typeof data.code === "string" && /^[a-f0-9]{64}$/.test(data.code)) {
        targetUrl = `${API_BASE}/#code=${data.code}`;
      }
    }
  } catch {}
  if (chrome?.tabs?.create) {
    chrome.tabs.create({ url: targetUrl });
  } else {
    window.open(targetUrl, "_blank", "noopener,noreferrer");
  }
});

document.getElementById("kap-auto-pair-retry")?.addEventListener("click", () => {
  void tryAutoPairFromPopup(true);
});

document.getElementById("btn-backup").addEventListener("click", async () => {
  const msg = document.getElementById("msg");
  msg.textContent = t("popup.creatingBackup");
  try {
    const res = await bridgeFetch(`${API_BASE}/api/backups`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason: "popup_manual" }),
    });
    const data = await res.json();
    msg.textContent = res.ok
      ? t("popup.backupDone", { id: data.id })
      : (i18n ? i18n.formatError(res.status, data.error) : data.error);
    refreshHealth();
  } catch (e) {
    msg.textContent = t("popup.commError", { error: e.message });
  }
});

document.getElementById("btn-scan").addEventListener("click", async () => {
  const msg = document.getElementById("msg");
  msg.textContent = t("popup.scanning");
  try {
    const hashRes = await bridgeFetch(`${API_BASE}/api/hashes/scan`, { method: "POST" });
    if (!hashRes.ok) {
      if (hashRes.status === 401) void refreshHealth();
      const hashErr = await hashRes.json().catch(() => ({}));
      throw new Error(hashErr.error || `Hash scan failed (${hashRes.status})`);
    }
    const res = await bridgeFetch(`${API_BASE}/api/watcher/scan`, { method: "POST" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 401) void refreshHealth();
      throw new Error(data.error || `Watcher scan failed (${res.status})`);
    }
    msg.textContent = t("popup.scanDone", { pending: data.pendingCount ?? 0, duplicate: data.duplicateCount ?? 0 });
    refreshHealth();
  } catch (e) {
    msg.textContent = t("popup.commError", { error: e.message });
  }
});

document.getElementById("btn-backfill-thumbnails")?.addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  const msg = document.getElementById("msg");
  if (!btn || btn.disabled) return;
  btn.disabled = true;
  const orig = btn.textContent;
  btn.textContent = t("booth_backfill_thumbnails_running");
  msg.textContent = t("booth_backfill_thumbnails_running");
  try {
    const res = await bridgeFetch(`${API_BASE}/api/booth/backfill-thumbnails`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ delaySec: 0.35 }),
    });
    const data = await res.json();
    if (!res.ok) {
      if (res.status === 401) void refreshHealth();
      throw new Error(i18n ? i18n.formatError(res.status, data.error) : (data.error || `HTTP ${res.status}`));
    }
    msg.textContent =
      data.missingCount === 0
        ? t("booth_backfill_thumbnails_none")
        : t("booth_backfill_thumbnails_done", {
            updated: data.updatedCount ?? 0,
            failed: data.failedCount ?? 0,
            missing: data.missingCount ?? 0,
          });
    refreshHealth();
  } catch (err) {
    msg.textContent = t("booth_backfill_thumbnails_error", { message: err?.message || String(err) });
  } finally {
    btn.disabled = false;
    btn.textContent = orig;
  }
});

(() => {
  const cb = document.getElementById("kap-dl-mode-toggle");
  if (!cb || !chrome?.storage?.local) return;
  const render = (mode) => {
    cb.checked = mode === "move";
    renderDlModeLabel(mode);
  };
  chrome.storage.local.get({ dl_link_mode: "copy" }, (st) => render(st.dl_link_mode));
  cb.addEventListener("change", () => {
    const mode = cb.checked ? "move" : "copy";
    chrome.storage.local.set({ dl_link_mode: mode }, () => render(mode));
  });
})();

if (i18n) {
  i18n.onChange(() => {
    renderStatusCard(lastHealthData, lastHealthState);
    updatePairGuideCopy();
    const cb = document.getElementById("kap-dl-mode-toggle");
    if (cb) renderDlModeLabel(cb.checked ? "move" : "copy");
  });
}

if (typeof chrome !== "undefined" && chrome?.storage?.onChanged) {
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local" || !changes.api_token) return;
    const nextToken = String(changes.api_token.newValue || "").trim();
    const tokenInput = document.getElementById("kap-bridge-token");
    if (tokenInput && document.activeElement !== tokenInput) {
      tokenInput.value = nextToken;
    }
    if (window.KapPortSync?.clearAuthenticatedPorts) {
      window.KapPortSync.clearAuthenticatedPorts();
    }
    if (nextToken && !lastHealthData) {
      displayedLibraryId = undefined;
      void refreshHealth({ skipAutoPair: true });
    }
  });
}

(() => {
  const extIdInput = document.getElementById("kap-ext-id-display");
  const extIdCopyBtn = document.getElementById("kap-ext-id-copy");
  const tokenInput = document.getElementById("kap-bridge-token");
  const tokenSaveBtn = document.getElementById("kap-bridge-token-save");
  const msg = document.getElementById("msg");
  if (extIdInput && typeof chrome !== "undefined" && chrome?.runtime?.id) {
    extIdInput.value = chrome.runtime.id;
  }
  extIdCopyBtn?.addEventListener("click", async () => {
    const id = extIdInput?.value?.trim();
    if (!id) return;
    try {
      await navigator.clipboard.writeText(id);
      if (msg) msg.textContent = t("popup.extIdCopied");
    } catch {
      if (msg) msg.textContent = t("popup.extIdCopyFailed");
    }
  });
  if (tokenInput) {
    getApiToken().then((saved) => {
      if (saved) tokenInput.value = saved;
    });
  }
  tokenSaveBtn?.addEventListener("click", async () => {
    const token = String(tokenInput?.value || "").trim();
    if (chrome?.storage?.local) {
      await new Promise((resolve) => chrome.storage.local.set({ api_token: token }, resolve));
    }
    if (window.KapPortSync?.clearAuthenticatedPorts) {
      window.KapPortSync.clearAuthenticatedPorts();
    }
    displayedLibraryId = undefined;
    if (msg) msg.textContent = token ? t("popup.tokenSaved") : t("popup.tokenCleared");
    await refreshHealth();
  });
})();

(() => {
  const input = document.getElementById("kap-bridge-port");
  const saveBtn = document.getElementById("kap-bridge-port-save");
  const resetBtn = document.getElementById("kap-bridge-port-reset");
  if (!input || !saveBtn || !resetBtn) return;
  const apply = async (raw) => {
    const msg = document.getElementById("msg");
    const port = normalizeBridgePort(raw);
    if (!port) {
      if (msg) msg.textContent = t("popup.bridgePortInvalid");
      return;
    }
    await saveBridgePort(port);
    input.value = String(port);
    if (msg) msg.textContent = t("popup.bridgePortSaved", { port });
    await refreshHealth();
  };
  saveBtn.addEventListener("click", () => { void apply(input.value); });
  resetBtn.addEventListener("click", () => { void apply(DEFAULT_BRIDGE_PORT); });
})();

(async () => {
  await loadBridgePort();
  const input = document.getElementById("kap-bridge-port");
  let syncRes = null;
  try {
    if (chrome?.runtime?.sendMessage) {
      syncRes = await chrome.runtime.sendMessage({ type: "SYNC_BRIDGE_PORT", force: false });
    }
  } catch {}
  if (!syncRes && window.KapPortSync) {
    syncRes = await window.KapPortSync.resolveBridgePort({ force: false });
  }
  if (syncRes && syncRes.port && normalizeBridgePort(syncRes.port)) {
    API_BASE = `http://127.0.0.1:${syncRes.port}`;
    if (input && document.activeElement !== input) {
      input.value = String(syncRes.port);
    }
    if (syncRes.switched) {
      displayedLibraryId = undefined;
    }
  }
  const stored = await getStoredLang();
  if (i18n) {
    const norm = await i18n.setLang(stored || navigator.language || "ja");
    document.getElementById("opt-lang").value = norm;
  }
  await refreshHealth();
  detectActiveBoothTab();
  if (chrome?.storage?.local && (await chrome.storage.local.get("downloadLinkFailed")).downloadLinkFailed) {
    const message = document.createElement("p");
    message.setAttribute("role", "alert");
    message.textContent = t("popup.link.failed");
    document.body.prepend(message);
    await chrome.storage.local.remove("downloadLinkFailed");
    await chrome.action.setBadgeText({text: ""});
  }
})();
