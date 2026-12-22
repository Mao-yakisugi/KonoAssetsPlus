const API_BASE = "http://127.0.0.1:18321";
const BOOTH_RE = /^https?:\/\/(?:[a-zA-Z0-9-]+\.)?booth\.pm\/(?:[a-z]{2}\/)?items\/\d+/;
const i18n = window.KapI18n;
const t = (k, v) => (i18n ? i18n.t(k, v) : k);

let currentBoothUrl = null;
let lastHealthData = null;

async function getApiToken() {
  if (chrome?.storage?.local) {
    return new Promise((resolve) => {
      chrome.storage.local.get({ api_token: "" }, (st) => resolve(String(st.api_token || "").trim()));
    });
  }
  try {
    return String(localStorage.getItem("kap_api_token") || "").trim();
  } catch {
    return "";
  }
}

let displayedLibraryId;
async function bridgeFetch(url, options = {}) {
  const token = await getApiToken();
  const headers = { ...(options.headers || {}) };
  if (token) headers["X-KonoAsset-Token"] = token;
  if (displayedLibraryId) headers["X-KonoAsset-Library-Id"] = displayedLibraryId;
  const res = await fetch(url, { ...options, headers });
  if (res.status === 409) {
    const {code} = await res.clone().json();
    if (code === "target_mismatch") throw new Error(t("dash.library.mismatch"));
    if (code === "library_changed") throw new Error(t("dash.library.changed"));
  }
  return res;
}

function renderStatusCard(data) {
  const card = document.getElementById("status-card");
  if (!card) return;
  if (!data) {
    card.innerHTML = `<div class="status-ng">${t("popup.disconnected")}</div><div>${t("popup.startHint")}</div>`;
    return;
  }
  const runBadge = data.konoassetRunning !== false
    ? `<span class="status-ng">${t("popup.runningLocked")}</span>`
    : `<span class="status-ok">${t("popup.stoppedWritable")}</span>`;
  card.innerHTML = `
    <div class="row"><span>${t("popup.bridge")}</span><span class="status-ok">${t("popup.connected")}</span></div>
    <div class="row"><span>${t("popup.konoasset")}</span>${runBadge}</div>
    <div class="row"><span>${t("popup.assets")}</span><span>${t("popup.assetsCount", { total: data.counts.assets, unclassified: data.counts.unclassified })}</span></div>
    <div class="row"><span>${t("popup.boothList")}</span><span>${t("popup.itemsCount", { count: data.counts.boothCrawlTotal })}</span></div>
    <div class="row"><span>${t("popup.licensed")}</span><span>${t("popup.itemsCount", { count: data.counts.licensedAssets })}</span></div>
  `;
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

async function refreshHealth() {
  try {
    const [hRes, cRes] = await Promise.all([
      bridgeFetch(`${API_BASE}/api/stats`),
      bridgeFetch(`${API_BASE}/api/config`),
    ]);
    if (!hRes.ok || !cRes.ok) throw new Error("Bridge unavailable");
    const data = await hRes.json();
    const cfg = await cRes.json();
    displayedLibraryId ??= cfg.libraryId;
    lastHealthData = data;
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
  } catch {
    lastHealthData = null;
    const stored = await getStoredLang();
    const fallback = stored || navigator.language || "ja";
    if (i18n) {
      const norm = await i18n.setLang(fallback);
      document.getElementById("opt-lang").value = norm;
    }
    renderStatusCard(null);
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
    else throw new Error(i18n ? i18n.formatError(res.status) : `HTTP ${res.status}`);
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
  renderStatusCard(lastHealthData);
  const cb = document.getElementById("kap-dl-mode-toggle");
  if (cb) renderDlModeLabel(cb.checked ? "move" : "copy");
  try {
    const response = await bridgeFetch(`${API_BASE}/api/config`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ui_lang: applied }),
    });
    if (request !== languageRequest) return;
    if (!response.ok) throw new Error(String(response.status));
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

document.getElementById("open-dashboard").addEventListener("click", () => {
  if (chrome?.tabs?.create) {
    chrome.tabs.create({ url: `${API_BASE}/` });
  } else {
    window.open(`${API_BASE}/`, "_blank");
  }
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
    await bridgeFetch(`${API_BASE}/api/hashes/scan`, { method: "POST" });
    const res = await bridgeFetch(`${API_BASE}/api/watcher/scan`, { method: "POST" });
    const data = await res.json();
    msg.textContent = t("popup.scanDone", { pending: data.pendingCount, duplicate: data.duplicateCount });
    refreshHealth();
  } catch (e) {
    msg.textContent = t("popup.commError", { error: e.message });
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
    renderStatusCard(lastHealthData);
    const cb = document.getElementById("kap-dl-mode-toggle");
    if (cb) renderDlModeLabel(cb.checked ? "move" : "copy");
  });
}

(async () => {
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

document.getElementById("api-token").addEventListener("change", async event => {
  await chrome.storage.local.set({api_token: event.target.value.trim()});
  event.target.value = "";
  await refreshHealth();
});
