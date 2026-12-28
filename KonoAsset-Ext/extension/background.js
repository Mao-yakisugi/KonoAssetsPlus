importScripts("port_sync.js");

/* === KonoAsset+Plus Realtime Download Auto-Link & Bridge Presence === */
const PORT_SYNC = globalThis.KapPortSync;
const SYNC_COOLDOWN_MS = 2000;
let syncInFlight = null;
let lastSyncAt = 0;
let checkedThisWake = false;

async function syncBridgePort({ force = false, bypassCooldown = false } = {}) {
  const now = Date.now();
  if (syncInFlight) return syncInFlight;
  if (!force && !bypassCooldown && checkedThisWake && now - lastSyncAt < SYNC_COOLDOWN_MS) {
    const port = await PORT_SYNC.getStoredPort();
    return { port, healthy: false, switched: false, source: "cooldown" };
  }
  syncInFlight = (async () => {
    try {
      const res = await PORT_SYNC.resolveBridgePort({ force: Boolean(force) });
      lastSyncAt = Date.now();
      checkedThisWake = true;
      return res;
    } finally {
      syncInFlight = null;
    }
  })();
  return syncInFlight;
}

async function getBridgePort() {
  if (!checkedThisWake) {
    const res = await syncBridgePort({ force: false });
    return res.port;
  }
  return PORT_SYNC.getStoredPort();
}

function extractRequestToken(headers) {
  if (!headers || typeof headers !== "object") return "";
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === "x-konoasset-token") {
      return typeof v === "string" ? v.trim() : "";
    }
  }
  return "";
}

const ALLOWED_DOWNLOAD_DOMAINS = ["booth.pm", "vtyle.com"];

function isAllowedDownloadUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return false;
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
  const host = parsed.hostname.toLowerCase();
  return ALLOWED_DOWNLOAD_DOMAINS.some(
    (domain) => host === domain || host.endsWith("." + domain)
  );
}

function hasAllowedDownloadSource(item) {
  return [item?.referrer, item?.finalUrl, item?.url].some(isAllowedDownloadUrl);
}

async function ensurePortAuthForRequest(port, token) {
  if (typeof PORT_SYNC.ensureAuthenticatedPort !== "function") return false;
  return PORT_SYNC.ensureAuthenticatedPort(port, token);
}

async function fetchBridgeWithResync(path, options = {}) {
  const reqOptions = { ...options, redirect: "error" };
  reqOptions.credentials = "omit";
  const token = extractRequestToken(reqOptions.headers);
  let port = await getBridgePort();
  // F-01 / F-06: トークン未設定時でも対象ポートが正規 konoasset-bridge であることを確認し、
  // トークン設定時は HMAC チャレンジ合格を必須として他ローカルサービスへの誤送信を防ぐ。
  if (!(await ensurePortAuthForRequest(port, token))) {
    const res = await syncBridgePort({ force: false, bypassCooldown: true });
    if (!res.healthy || !(await ensurePortAuthForRequest(res.port, token))) {
      throw new Error("Bridge authentication verification failed");
    }
    port = res.port;
  }
  const base = `http://127.0.0.1:${port}`;
  try {
    return await fetch(base + path, reqOptions);
  } catch (err) {
    if (typeof PORT_SYNC.clearAuthenticatedPorts === "function") {
      PORT_SYNC.clearAuthenticatedPorts(port);
    }
    const res = await syncBridgePort({ force: false, bypassCooldown: true });
    const nextBase = `http://127.0.0.1:${res.port}`;
    if (res.healthy && nextBase !== base && (await ensurePortAuthForRequest(res.port, token))) {
      return await fetch(nextBase + path, reqOptions);
    }
    throw err;
  }
}

chrome.storage?.onChanged?.addListener((changes, areaName) => {
  if (areaName !== "local") return;
  if (changes.api_token || changes.bridge_port) {
    if (typeof PORT_SYNC.clearAuthenticatedPorts === "function") {
      PORT_SYNC.clearAuthenticatedPorts();
    }
  }
});

const OFFICIAL_EXTENSION_ID = "mkbmfgiodgebomknolkageifhimohlak";
let autoPairInFlight = null;

function isLegacyExtensionId() {
  return Boolean(chrome?.runtime?.id && chrome.runtime.id !== OFFICIAL_EXTENSION_ID);
}

async function performAutoPairExtension() {
  if (autoPairInFlight) return autoPairInFlight;
  autoPairInFlight = (async () => {
    if (isLegacyExtensionId()) {
      return { ok: false, reason: "legacy_id", extId: chrome.runtime.id };
    }
    try {
      let port = await PORT_SYNC.getStoredPort();
      if (!(await ensurePortAuthForRequest(port, ""))) {
        const res = await PORT_SYNC.resolveBridgePort({ force: false, ignoreStoredToken: true });
        if (!res.healthy || !(await ensurePortAuthForRequest(res.port, ""))) {
          return { ok: false, reason: "offline", port: res.port };
        }
        port = res.port;
      }
      const res = await fetch(`http://127.0.0.1:${port}/api/extension/pairing/claim`, {
        method: "POST",
        redirect: "error",
        credentials: "omit",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      if (!res.ok) {
        return { ok: false, reason: res.status === 403 ? "not_listening" : "http_error", status: res.status, port };
      }
      const data = await res.json();
      if (data?.ok === true && typeof data.apiToken === "string" && data.apiToken.trim()) {
        const token = data.apiToken.trim();
        await chrome.storage.local.set({ api_token: token });
        if (typeof PORT_SYNC.clearAuthenticatedPorts === "function") {
          PORT_SYNC.clearAuthenticatedPorts();
        }
        return { ok: true, port };
      }
      return { ok: false, reason: "invalid_response", port };
    } catch {
      return { ok: false, reason: "network_error" };
    } finally {
      autoPairInFlight = null;
    }
  })();
  return autoPairInFlight;
}

(() => {
  const TARGET_EXT_RE = /\.(zip|unitypackage|rar|7z|psd|blend|fbx)$/i;

  async function tryAutoPairExtension() {
    const res = await performAutoPairExtension();
    return Boolean(res?.ok);
  }

  async function sendBridgePing(apiToken, manifest, browser) {
    const headers = { "Content-Type": "application/json" };
    if (apiToken) headers["X-KonoAsset-Token"] = String(apiToken).trim();
    return fetchBridgeWithResync("/api/extension/ping", {
      method: "POST",
      redirect: "error",
      headers,
      body: JSON.stringify({
        version: String(manifest.version_name || manifest.version || ""),
        browser,
      }),
    });
  }

  async function pingBridgePresence({ forceSync = false } = {}) {
    try {
      if (forceSync) await syncBridgePort({ force: false, bypassCooldown: true });
      let { api_token } = await chrome.storage.local.get({ api_token: "" });
      if (!api_token) {
        if (await tryAutoPairExtension()) {
          ({ api_token } = await chrome.storage.local.get({ api_token: "" }));
        }
      }
      const manifest = chrome.runtime?.getManifest ? chrome.runtime.getManifest() : {};
      const ua = typeof navigator !== "undefined" ? String(navigator.userAgent || "") : "";
      const browser = /\bEdg\//i.test(ua) ? "Edge" : /\bChrome\//i.test(ua) ? "Chrome" : "Chromium";
      let needRePair = false;
      try {
        const res = await sendBridgePing(api_token, manifest, browser);
        if (res.status === 401) needRePair = true;
      } catch (err) {
        // 旧トークン残存時は HMAC 検証失敗で例外となるため、自動ペアリングを試みる
        if (api_token || String(err?.message || "").includes("authentication")) {
          needRePair = true;
        }
      }
      if (needRePair && (await tryAutoPairExtension())) {
        const next = await chrome.storage.local.get({ api_token: "" });
        if (next.api_token) {
          await sendBridgePing(next.api_token, manifest, browser);
        }
      }
    } catch {
      // Bridge offline or not yet started; ignore quietly.
    }
  }

  chrome.runtime?.onInstalled?.addListener(() => { void pingBridgePresence({ forceSync: true }); });
  chrome.runtime?.onStartup?.addListener(() => { void pingBridgePresence({ forceSync: true }); });
  void pingBridgePresence({ forceSync: false });

  if (!chrome.downloads || !chrome.downloads.onChanged) return;

  // 記録するのは開始時の登録先だけ。完了時の別ライブラリには結び直さない。
  const resolving = new Map();
  const keyFor = id => "kap.download.library." + id;
  chrome.downloads.onCreated.addListener(item => {
    if (!hasAllowedDownloadSource(item)) return;
    const lookup = (async () => {
      const { api_token } = await chrome.storage.local.get({ api_token: "" });
      const res = await fetchBridgeWithResync("/api/config", {
        headers: { "X-KonoAsset-Token": api_token.trim() },
        redirect: "error",
      });
      if (!res.ok) throw new Error(String(res.status));
      const cfg = await res.json();
      if (!cfg.libraryId || (cfg.libraryManaged && !cfg.targetMatch)) throw new Error("target");
      await chrome.storage.session.set({ [keyFor(item.id)]: cfg.libraryId });
    })().catch(() => chrome.storage.session.set({ [keyFor(item.id)]: false })).finally(() => resolving.delete(item.id));
    resolving.set(item.id, lookup);
  });

  chrome.downloads.onChanged.addListener(async delta => {
    if (!["complete", "interrupted"].includes(delta.state?.current)) return;
    await resolving.get(delta.id);
    const key = keyFor(delta.id);
    const libraryId = (await chrome.storage.session.get(key))[key];
    if (libraryId === undefined) return;
    await chrome.storage.session.remove(key);
    if (delta.state.current !== "complete") return;
    chrome.downloads.search({ id: delta.id }, async (items) => {
      const item = items && items[0];
      if (!item || !item.filename || !TARGET_EXT_RE.test(item.filename)) return;
      const ref = item.referrer || "";
      if (!hasAllowedDownloadSource(item)) return;
      try {
        if (!libraryId) throw new Error("Library unavailable");
        const st = await chrome.storage.local.get({ dl_link_mode: "copy", api_token: "" });
        const headers = { "Content-Type": "application/json" };
        if (st.api_token) headers["X-KonoAsset-Token"] = String(st.api_token).trim();
        headers["X-KonoAsset-Library-Id"] = libraryId;
        const response = await fetchBridgeWithResync("/api/downloads/auto-link", {
          method: "POST",
          redirect: "error",
          headers,
          body: JSON.stringify({
            filename: item.filename,
            referrer: ref.split(/[?#]/)[0].match(/https:\/\/(?:[\w-]+\.)?booth\.pm\/(?:[a-z]{2}\/)?items\/\d+/i)?.[0] || "",
            mode: st.dl_link_mode === "move" ? "move" : "copy",
          }),
        });
        if (!response.ok || (await response.json()).ok !== true) {
          throw new Error("HTTP " + response.status);
        }
      } catch (e) {
        console.warn("[KonoAsset+Plus] auto-link failed:", e);
        await chrome.storage.local.set({ downloadLinkFailed: true });
        await chrome.action.setBadgeText({ text: "!" });
      }
    });
  });
})();

function canForcePortSync(sender) {
  const root = chrome.runtime.getURL("");
  return (sender.url === root + "popup.html" || sender.url === root + "dashboard.html")
    && (sender.frameId === undefined || sender.frameId === 0)
    && (!sender.tab || sender.tab.url === sender.url);
}

chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  if (sender.id !== chrome.runtime.id || !msg) return;
  if (msg.type === "SYNC_BRIDGE_PORT") {
    if (msg.force && (msg.force !== true || !canForcePortSync(sender))) return;
    syncBridgePort({ force: msg.force === true })
      .then((res) => respond(res))
      .catch(() => respond({ port: PORT_SYNC.DEFAULT_PORT, healthy: false, switched: false, source: "error" }));
    return true;
  }
  if (msg.type === "AUTO_PAIR_EXTENSION") {
    if (!canForcePortSync(sender)) return;
    performAutoPairExtension()
      .then((res) => respond(res))
      .catch(() => respond({ ok: false, reason: "network_error" }));
    return true;
  }
  if (msg.type !== "kap-request") return;
  if (!["/api/config", "/api/booth/auto-capture", "/api/vtyle/register"].includes(msg.path)) return;
  const read = msg.path === "/api/config";
  (async () => {
    const { api_token } = await chrome.storage.local.get({ api_token: "" });
    const res = await fetchBridgeWithResync(msg.path, {
      method: read ? "GET" : "POST",
      redirect: "error",
      headers: {
        "Content-Type": "application/json",
        "X-KonoAsset-Token": api_token,
        ...(msg.libraryId ? { "X-KonoAsset-Library-Id": msg.libraryId } : {}),
      },
      body: read ? undefined : msg.body,
    });
    respond({ status: res.status, text: await res.text() });
  })().catch(() => respond({ status: 0 }));
  return true;
});
