// This script runs only in an opaque-origin sandbox.
(() => {
  const nonce = document.currentScript.nonce;
  // CSP と同じアプリオリジンおよびフレーム自身の配信元だけを許可する。
  const parentOrigins = new Set((document.currentScript.dataset?.parentOrigins || "").split(" ").filter(Boolean));
  const loopbackRe = /^http:\/\/(?:127\.0\.0\.1|localhost)(?::[0-9]+)?$/;
  if (typeof location !== "undefined" && location) {
    if (loopbackRe.test(location.origin)) {
      parentOrigins.add(location.origin);
    }
    if (typeof location.href === "string" && typeof URL === "function") {
      try {
        const selfOrigin = new URL(location.href).origin;
        if (loopbackRe.test(selfOrigin)) parentOrigins.add(selfOrigin);
      } catch {}
    }
  }
  const rawHash = (typeof location !== "undefined" && location && typeof location.hash === "string") ? location.hash : "";
  const hashBody = rawHash.replace(/^#/, "");
  const sepIdx = hashBody.indexOf("&");
  const expectedToken = decodeURIComponent(sepIdx >= 0 ? hashBody.slice(0, sepIdx) : hashBody);
  const claimedParentOrigin = sepIdx >= 0 ? decodeURIComponent(hashBody.slice(sepIdx + 1)) : "";
  if (rawHash && typeof history !== "undefined" && history && typeof history.replaceState === "function") {
    try {
      history.replaceState(null, "", `${location.pathname || ""}${location.search || ""}`);
    } catch {}
  }
  let activePort = null;

  async function bootstrapPlugin(port, initData) {
    if (!initData || typeof initData !== "object" || !expectedToken) return;
    if (activePort && activePort !== port) {
      try { activePort.close(); } catch {}
    }
    activePort = port;
    if (typeof window.removeEventListener === "function") {
      window.removeEventListener("message", onInitMessage);
    }
    const {id, version, permissions, renderer, css} = initData;
    let lang = initData.lang;
    const pending = new Map(), listeners = new Set(), cleanup = new Set();
    const allowedPermissions = new Set(Array.isArray(permissions) ? permissions : []);
    const hasPermission = Set.prototype.has;
    let serial = 0;
    function requirePermission(permission) {
      if (!hasPermission.call(allowedPermissions, permission)) throw new Error("Permission denied: " + permission);
    }
    function request(op, ...args) {
      requirePermission({
        toast:"toast",
        list:"assets:read",
        fetchBoothTags:"assets:read",
        bulkUpdate:"assets:write",
        get:"storage",
        set:"storage",
        theme:"theme",
        themeUploadMedia:"theme",
        themeListMedia:"theme",
        themeDeleteMedia:"theme",
        panel:"ui:settings",
      }[op]);
      return new Promise((resolve, reject) => {
        const seq = ++serial;
        pending.set(seq, {resolve, reject});
        port.postMessage({op, args, seq});
      });
    }
    function applyHostThemeVars(themeVars) {
      if (!themeVars || typeof themeVars !== "object") return;
      const root = document.documentElement;
      for (const [k, v] of Object.entries(themeVars)) {
        if (k.startsWith("--") && typeof v === "string") {
          root.style.setProperty(k, v);
        }
      }
      if (themeVars["--kap-color-scheme"]) {
        root.style.colorScheme = themeVars["--kap-color-scheme"];
      }
    }
    port.onmessage = ({data}) => {
      if (data.op === "dispose") {
        for (const cb of cleanup) { try { cb(); } catch {} }
        port.postMessage({op:"disposed"});
        port.close();
      } else if (data.op === "language") {
        lang = data.lang;
        for (const cb of listeners) { try { cb(lang); } catch {} }
      } else if (data.op === "theme") {
        applyHostThemeVars(data.hostTheme);
      } else {
        const task = pending.get(data.seq);
        pending.delete(data.seq);
        if (data.error) task?.reject(new Error(data.error));
        else task?.resolve(data.value);
      }
    };
    const panels = [];
    window.api = Object.freeze({
      id, version, permissions:Object.freeze(permissions),
      dispose(cb) { if (typeof cb === "function") cleanup.add(cb); },
      toast(message,tone) { return request("toast",String(message),tone); },
      i18n:{
        getLang(){ requirePermission("i18n"); return lang; },
        onLangChange(cb){ requirePermission("i18n"); listeners.add(cb); return () => listeners.delete(cb); },
      },
      storage:{ get:key=>request("get",key), set:(key,value)=>request("set",key,value) },
      theme:Object.freeze({
        set:values=>request("theme",values),
        uploadMedia:(slot,filename,data)=>{
          const bytes = data instanceof Uint8Array
            ? data
            : (data instanceof ArrayBuffer ? new Uint8Array(data) : data);
          return request("themeUploadMedia",String(slot),String(filename),bytes);
        },
        listMedia:()=>request("themeListMedia"),
        deleteMedia:slot=>request("themeDeleteMedia",String(slot)),
      }),
      assets:{
        list:()=>request("list"),
        fetchBoothTags:boothItemIds=>request("fetchBoothTags",boothItemIds),
        bulkUpdate:payload=>request("bulkUpdate",payload),
      },
      ui:{
        registerSettingsPanel(panel){
          requirePermission("ui:settings");
          const box = document.createElement("section");
          document.body.append(box);
          const ready = Promise.resolve(panel.render(box)).then(() => request("panel"));
          panels.push(ready);
          return ready;
        },
        copyText(text){
          requirePermission("ui:settings");
          return request("copyText", String(text ?? ""));
        },
        downloadFile(filename, content){
          requirePermission("ui:settings");
          return request("downloadFile", String(filename ?? ""), String(content ?? ""));
        },
      },
    });
    const baseStyle = document.createElement("style");
    baseStyle.nonce = nonce;
    const themeVars = initData.hostTheme || {};
    applyHostThemeVars(themeVars);
    baseStyle.textContent =
      ":root{--radius:0.5rem;}" +
      "html,body{margin:0;padding:0;background:transparent;color:var(--foreground,hsl(240 10% 3.9%));font-family:system-ui,-apple-system,'Segoe UI',sans-serif;font-size:14px;line-height:1.5;}" +
      "body{padding:20px;box-sizing:border-box;}" +
      ".kp-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:36px;padding:0 16px;background:var(--background,#fff);color:var(--foreground,hsl(240 10% 3.9%));border:1px solid var(--border,hsl(240 5.9% 90%));border-radius:calc(var(--radius) - 2px);font-size:14px;font-weight:500;cursor:pointer;box-shadow:0 1px 2px rgba(0,0,0,0.04);transition:background-color 0.15s,opacity 0.15s;}" +
      ".kp-btn.secondary{background:var(--secondary,hsl(240 4.8% 95.9%));color:var(--secondary-foreground,hsl(240 5.9% 10%));border-color:transparent;}" +
      ".kp-btn.primary{background:var(--kap-plugin-accent,var(--primary,hsl(346.8 71% 60%)));border-color:transparent;color:var(--kap-plugin-text,var(--primary-foreground,hsl(355.7 100% 97.3%)));}" +
      ".kp-btn:hover{opacity:0.9;}";
    document.head.append(baseStyle);
    const style = document.createElement("style");
    style.nonce = nonce;
    style.textContent = css;
    document.head.append(style);
    // 1. 先にハンドシェイク成立のみ通知し、初期化中の RPC (storage/assets/panel) を受付可能にする
    port.postMessage({op:"handshake_ok", handshakeToken: expectedToken});
    if (css && hasPermission.call(allowedPermissions, "theme")) {
      const style = getComputedStyle(document.documentElement);
      const values = {};
      for (const key of ["--kap-plugin-accent", "--kap-plugin-border", "--kap-plugin-text"]) {
        const value = style.getPropertyValue(key).trim();
        if (value) values[key] = value;
      }
      panels.push(window.api.theme.set(values));
    }
    const script = document.createElement("script");
    script.nonce = nonce;
    script.textContent = renderer;
    let initFailed = false;
    window.addEventListener("error", e => {
      initFailed = true;
      port.postMessage({op:"error", message:e.message || "Plugin script error"});
    });
    document.body.append(script);
    try {
      await Promise.all(panels);
      if (!initFailed) {
        // 2. renderer 実行および全パネル登録が完了してから ready を通知する
        port.postMessage({op:"ready", handshakeToken: expectedToken});
      }
    } catch (err) {
      port.postMessage({op:"error",message:String(err)});
    }
  }

  const onInitMessage = async event => {
    if (activePort) return;
    if (window.parent === window || event.source !== window.parent) return;
    if (!parentOrigins.has(event.origin) || !event.ports?.[0]) return;
    if (!event.data || typeof event.data !== "object") return;
    if (!expectedToken) return;
    await bootstrapPlugin(event.ports[0], event.data);
  };
  window.addEventListener("message", onInitMessage);

  // F-03: 明示された親オリジンが許可リストに一致する場合、子側から明示オリジン宛てに
  // handshakeToken と MessagePort を送信して二段階ハンドシェイクを開始する（"*" 未使用）。
  if (
    window.parent !== window &&
    expectedToken &&
    claimedParentOrigin &&
    parentOrigins.has(claimedParentOrigin) &&
    typeof MessageChannel === "function" &&
    typeof window.parent.postMessage === "function"
  ) {
    const channel = new MessageChannel();
    channel.port1.onmessage = (event) => {
      if (activePort) return;
      if (!event?.data || typeof event.data !== "object") return;
      void bootstrapPlugin(channel.port1, event.data);
    };
    window.parent.postMessage(
      { type: "kap-plugin-frame-hello", handshakeToken: expectedToken },
      claimedParentOrigin,
      [channel.port2],
    );
  }
})();
