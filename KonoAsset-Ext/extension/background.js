

/* === KonoAsset+Plus Realtime Download Auto-Link & Bridge Presence === */
(() => {
  const BRIDGE_URL = "http://127.0.0.1:18321";
  const TARGET_EXT_RE = /\.(zip|unitypackage|rar|7z|psd|blend|fbx)$/i;

  async function pingBridgePresence() {
    try {
      const { api_token } = await chrome.storage.local.get({ api_token: "" });
      const manifest = chrome.runtime?.getManifest ? chrome.runtime.getManifest() : {};
      const ua = typeof navigator !== "undefined" ? String(navigator.userAgent || "") : "";
      const browser = /\bEdg\//i.test(ua) ? "Edge" : /\bChrome\//i.test(ua) ? "Chrome" : "Chromium";
      const headers = { "Content-Type": "application/json" };
      if (api_token) headers["X-KonoAsset-Token"] = String(api_token).trim();
      await fetch(`${BRIDGE_URL}/api/extension/ping`, {
        method: "POST",
        redirect: "error",
        headers,
        body: JSON.stringify({
          version: String(manifest.version_name || manifest.version || ""),
          browser,
        }),
      });
    } catch {
      // Bridge offline or not yet started; ignore quietly.
    }
  }

  chrome.runtime?.onInstalled?.addListener(() => { pingBridgePresence(); });
  chrome.runtime?.onStartup?.addListener(() => { pingBridgePresence(); });
  pingBridgePresence();

  if (!chrome.downloads || !chrome.downloads.onChanged) return;

  // 記録するのは開始時の登録先だけ。完了時の別ライブラリには結び直さない。
  const resolving = new Map();
  const keyFor = id => "kap.download.library." + id;
  chrome.downloads.onCreated.addListener(item => {
    if (!/(booth\.pm|vtyle\.com)/i.test([item.referrer, item.url, item.finalUrl].join(" "))) return;
    const lookup = (async () => {
      const {api_token} = await chrome.storage.local.get({api_token:""});
      const res = await fetch(`${BRIDGE_URL}/api/config`, {
        headers: {"X-KonoAsset-Token": api_token.trim()}, redirect: "error",
      });
      if (!res.ok) throw new Error(String(res.status));
      const cfg = await res.json();
      if (!cfg.libraryId || (cfg.libraryManaged && !cfg.targetMatch)) throw new Error("target");
      await chrome.storage.session.set({[keyFor(item.id)]:cfg.libraryId});
    })().catch(() => chrome.storage.session.set({[keyFor(item.id)]:false})).finally(() => resolving.delete(item.id));
    resolving.set(item.id,lookup);
  });

  chrome.downloads.onChanged.addListener(async delta => {
    if (!["complete","interrupted"].includes(delta.state?.current)) return;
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
      const url = item.finalUrl || item.url || "";
      if (!/(booth\.pm|vtyle\.com)/i.test(ref + " " + url)) return;
      try {
        if (!libraryId) throw new Error("Library unavailable");
        const st = await chrome.storage.local.get({ dl_link_mode: "copy", api_token: "" });
        const headers = { "Content-Type": "application/json" };
        if (st.api_token) headers["X-KonoAsset-Token"] = String(st.api_token).trim();
        headers["X-KonoAsset-Library-Id"] = libraryId;
        const response = await fetch(`${BRIDGE_URL}/api/downloads/auto-link`, {
          method: "POST", redirect: "error",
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
        await chrome.storage.local.set({downloadLinkFailed: true});
        await chrome.action.setBadgeText({text: "!"});
      }
    });
  });
})();

chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  if (sender.id !== chrome.runtime.id || msg.type !== "kap-request") return;
  if (!["/api/config", "/api/booth/auto-capture", "/api/vtyle/register"].includes(msg.path)) return;
  const read = msg.path === "/api/config";
  (async () => {
    const {api_token} = await chrome.storage.local.get({api_token:""});
    const res = await fetch("http://127.0.0.1:18321" + msg.path, {
      method: read ? "GET" : "POST",
      headers: {"Content-Type":"application/json", "X-KonoAsset-Token":api_token,
        ...(msg.libraryId ? {"X-KonoAsset-Library-Id":msg.libraryId} : {})},
      body: read ? undefined : msg.body,
    });
    respond({status:res.status, text:await res.text()});
  })().catch(() => respond({status:0}));
  return true;
});
