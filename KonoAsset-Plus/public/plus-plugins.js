// Exchange only scoped operations with each isolated plugin.
window.kapPluginFrame = function (plugin, api, bridge, getLang, onPanel, hostContainer) {
  const embedded = Boolean(hostContainer);
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts");
  frame.dataset.pluginFrameId = plugin.id;
  frame.hidden = true;
  frame.title = plugin.name;
  let dialog = null;
  if (embedded) {
    frame.style.cssText = "width:100%;height:100%;min-height:420px;border:0;background:transparent;display:none;";
  } else {
    frame.style.cssText = "width:min(460px,85vw);height:60vh;border:0;background:white";
    dialog = document.createElement("dialog");
    const close = document.createElement("button");
    close.textContent = "×";
    close.onclick = () => dialog.close();
    dialog.append(close, frame);
  }
  const RESERVED_TEST_PORT = 18322;
  function verifyPluginBridgeOrigin(rawOrigin) {
    if (typeof window !== "undefined" && typeof window.__KAP_VERIFY_BRIDGE_ORIGIN__ === "function") {
      return window.__KAP_VERIFY_BRIDGE_ORIGIN__(rawOrigin);
    }
    if (typeof rawOrigin !== "string" || !rawOrigin) {
      throw new Error("Invalid bridge origin");
    }
    const parsed = new URL(rawOrigin);
    const port = Number(parsed.port);
    if (
      parsed.protocol !== "http:" ||
      parsed.hostname !== "127.0.0.1" ||
      !Number.isInteger(port) ||
      port < 1024 ||
      port > 65535 ||
      port === RESERVED_TEST_PORT
    ) {
      throw new Error("Invalid bridge origin");
    }
    const expectedPort = typeof window !== "undefined" ? Number(window.__KAP_BRIDGE_PORT__) : NaN;
    if (
      Number.isInteger(expectedPort) &&
      expectedPort >= 1024 &&
      expectedPort <= 65535 &&
      expectedPort !== RESERVED_TEST_PORT &&
      port !== expectedPort
    ) {
      throw new Error("Bridge origin port mismatch");
    }
    return `http://127.0.0.1:${port}`;
  }
  const verifiedBridgeOrigin = verifyPluginBridgeOrigin(bridge);
  let port = null;
  let disposed = false;
  let hasPanel = false;
  let frameReady = false;
  let handshakeVerified = false;
  let removeHelloListener = null;
  function computeHostTheme() {
    const rootStyle = getComputedStyle(document.documentElement);
    const isColor = (v) => /^(#|rgb|hsl|oklch|oklab)/i.test(v);
    const pick = (name, fallback) => {
      const v = rootStyle.getPropertyValue(name).trim();
      return isColor(v) ? v : fallback;
    };
    const isDark = document.documentElement.classList.contains("dark") || document.body.classList.contains("dark");
    return {
      "--kap-color-scheme": isDark ? "dark" : "light",
      "--background": pick("--background", isDark ? "hsl(20 14.3% 4.1%)" : "hsl(0 0% 100%)"),
      "--foreground": pick("--foreground", isDark ? "hsl(0 0% 95%)" : "hsl(240 10% 3.9%)"),
      "--card": pick("--card", isDark ? "hsl(24 9.8% 10%)" : "hsl(0 0% 100%)"),
      "--card-foreground": pick("--card-foreground", isDark ? "hsl(0 0% 95%)" : "hsl(240 10% 3.9%)"),
      "--muted": pick("--muted", isDark ? "hsl(0 0% 15%)" : "hsl(240 4.8% 95.9%)"),
      "--muted-foreground": pick("--muted-foreground", isDark ? "hsl(240 5% 64.9%)" : "hsl(240 3.8% 46.1%)"),
      "--secondary": pick("--secondary", isDark ? "hsl(240 3.7% 15.9%)" : "hsl(240 4.8% 95.9%)"),
      "--secondary-foreground": pick("--secondary-foreground", isDark ? "hsl(0 0% 98%)" : "hsl(240 5.9% 10%)"),
      "--border": pick("--border", isDark ? "hsl(240 3.7% 15.9%)" : "hsl(240 5.9% 90%)"),
      "--input": pick("--input", isDark ? "hsl(240 3.7% 15.9%)" : "hsl(240 5.9% 90%)"),
      "--primary": pick("--kap-plugin-accent", pick("--primary", isDark ? "hsl(346.8 50.2% 49.8%)" : "hsl(346.8 71% 60%)")),
      "--primary-foreground": pick("--kap-plugin-text", pick("--primary-foreground", "hsl(355.7 100% 97.3%)")),
    };
  }
  function pushHostTheme() {
    if (disposed || !frameReady || !handshakeVerified) return;
    try { port.postMessage({ op: "theme", hostTheme: computeHostTheme() }); } catch {}
  }
  let themeObserver = null;
  if (typeof MutationObserver !== "undefined") {
    themeObserver = new MutationObserver(() => pushHostTheme());
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "style", "data-kap-plugin-theme-rev"],
    });
  }
  function showFrame() {
    frame.hidden = false;
    pushHostTheme();
    if (embedded) {
      frame.style.display = "block";
    } else if (dialog && !dialog.open) {
      dialog.showModal();
    }
  }
  function hideFrame() {
    frame.hidden = true;
    if (embedded) {
      frame.style.display = "none";
    } else if (dialog && dialog.open) {
      dialog.close();
    }
  }
  const operations = new Map([
    ["theme",api.theme.set],
    ["themeUploadMedia",api.theme.uploadMedia],
    ["themeListMedia",api.theme.listMedia],
    ["themeDeleteMedia",api.theme.deleteMedia],
    ["toast",api.toast], ["list",api.assets.list],
    ["fetchBoothTags",api.assets.fetchBoothTags], ["bulkUpdate",api.assets.bulkUpdate],
    ["get",api.storage.get], ["set",api.storage.set],
    ["copyText", (...a) => {
      if (!api.ui?.copyText) throw new Error("Clipboard API unavailable");
      return api.ui.copyText(...a);
    }],
    ["downloadFile", (...a) => {
      if (!api.ui?.downloadFile) throw new Error("Download API unavailable");
      return api.ui.downloadFile(...a);
    }],
    ["panel",() => {
      if (!plugin.permissions.includes("ui:settings")) throw new Error("Permission denied");
      hasPanel = true;
      onPanel(showFrame, frame);
    }],
  ]);
  const withLang = plugin.permissions.includes("i18n");
  const off = withLang && api.i18n.onLangChange(lang => {
    if (!disposed && handshakeVerified && port) port.postMessage({ op: "language", lang });
  });
  function remove() {
    if (removeHelloListener) { removeHelloListener(); removeHelloListener = null; }
    if (themeObserver) { themeObserver.disconnect(); themeObserver = null; }
    if (port) { try { port.close(); } catch {} port = null; }
    if (dialog) dialog.remove();
    else frame.remove();
  }
  function disposeFrame() {
    if (disposed) return;
    disposed = true;
    handshakeVerified = false;
    if (removeHelloListener) { removeHelloListener(); removeHelloListener = null; }
    if (off) off();
    if (dialog && dialog.open) dialog.close();
    if (port) {
      try { port.postMessage({ op: "dispose" }); } catch {}
      setTimeout(remove, 100);
    } else {
      remove();
    }
  }
  return {
    frame,
    hasPanel: () => hasPanel,
    show: showFrame,
    hide: hideFrame,
    start(renderer, css) {
      return new Promise((resolve, reject) => {
        let settled = false;
        const resolveOnce = () => {
          if (settled) return;
          settled = true;
          resolve();
        };
        const rejectOnce = (err) => {
          if (settled) return;
          settled = true;
          reject(err);
        };
        const timer = setTimeout(() => {
          disposeFrame();
          rejectOnce(new Error("Plugin timeout"));
        }, 15000);
        let handshakeToken;
        try {
          if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
            handshakeToken = crypto.randomUUID();
          } else if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
            const bytes = new Uint8Array(16);
            crypto.getRandomValues(bytes);
            handshakeToken = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
          } else {
            throw new Error("CSPRNG is unavailable; aborting plugin launch");
          }
        } catch (err) {
          clearTimeout(timer);
          disposeFrame();
          rejectOnce(err instanceof Error ? err : new Error(String(err)));
          return;
        }
        const parentOrigin =
          typeof window !== "undefined" &&
          window.location &&
          typeof window.location.origin === "string" &&
          window.location.origin !== "null"
            ? window.location.origin
            : "";
        const hashPayload = parentOrigin
          ? `${encodeURIComponent(handshakeToken)}&${encodeURIComponent(parentOrigin)}`
          : encodeURIComponent(handshakeToken);
        const frameUrl = typeof window !== "undefined" && typeof window.__KAP_BUILD_BRIDGE_URL__ === "function"
          ? window.__KAP_BUILD_BRIDGE_URL__(`/plugin-frame#${hashPayload}`, verifiedBridgeOrigin)
          : `${verifiedBridgeOrigin}/plugin-frame#${hashPayload}`;

        let initSent = false;
        const attachPort = (channelPort) => {
          port = channelPort;
          port.onmessage = async ({ data }) => {
            if (disposed) {
              if (data?.op === "disposed") remove();
              return;
            }
            const { op, args, seq } = data || {};
            if (op === "handshake_ok") {
              if (typeof data?.handshakeToken !== "string" || data.handshakeToken !== handshakeToken) {
                clearTimeout(timer);
                disposeFrame();
                rejectOnce(new Error("Plugin handshake token mismatch"));
                return;
              }
              handshakeVerified = true;
              frameReady = true;
              return;
            }
            if (op === "ready") {
              clearTimeout(timer);
              if (typeof data?.handshakeToken !== "string" || data.handshakeToken !== handshakeToken) {
                disposeFrame();
                rejectOnce(new Error("Plugin handshake token mismatch"));
                return;
              }
              handshakeVerified = true;
              frameReady = true;
              pushHostTheme();
              resolveOnce();
              return;
            }
            if (op === "error") {
              clearTimeout(timer);
              if (!settled) {
                disposeFrame();
                rejectOnce(new Error(data?.message || "Plugin error"));
              }
              return;
            }
            if (!handshakeVerified) {
              if (seq !== undefined) {
                try { port.postMessage({ seq, error: "Error: Handshake not verified" }); } catch {}
              }
              return;
            }
            try {
              if (!operations.has(op)) throw new Error("Unknown operation");
              const callArgs = Array.isArray(args) ? args : [];
              const value = await operations.get(op)(...callArgs);
              port.postMessage({ seq, value });
            } catch (err) {
              port.postMessage({ seq, error: String(err) });
            }
          };
        };

        // F-03: ワイルドカード "*" 送信を廃止し、子フレームから明示親オリジン宛てに送られる
        // handshakeToken + MessagePort を event.source / frame.src 検証のうえで受理する二段階ハンドシェイク。
        const onChildHello = (event) => {
          if (disposed || initSent) return;
          if (!event || event.source !== frame.contentWindow) return;
          if (event.origin !== "null" && event.origin !== verifiedBridgeOrigin) return;
          const data = event.data;
          if (!data || typeof data !== "object" || data.type !== "kap-plugin-frame-hello") return;
          if (typeof data.handshakeToken !== "string" || data.handshakeToken !== handshakeToken) {
            clearTimeout(timer);
            disposeFrame();
            rejectOnce(new Error("Plugin handshake token mismatch"));
            return;
          }
          const receivedPort = event.ports && event.ports[0];
          if (!receivedPort) return;
          try {
            if (frame.src !== frameUrl || new URL(frame.src).origin !== verifiedBridgeOrigin) {
              throw new Error("Plugin frame URL mismatch");
            }
            initSent = true;
            if (removeHelloListener) { removeHelloListener(); removeHelloListener = null; }
            attachPort(receivedPort);
            const hostTheme = computeHostTheme();
            const init = {
              id: plugin.id, version: plugin.version, permissions: plugin.permissions,
              renderer, css, lang: withLang ? getLang() : undefined, hostTheme,
            };
            port.postMessage(init);
            frameReady = true;
          } catch (err) {
            clearTimeout(timer);
            disposeFrame();
            rejectOnce(err);
          }
        };
        if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
          window.addEventListener("message", onChildHello);
          removeHelloListener = () => {
            if (typeof window.removeEventListener === "function") {
              window.removeEventListener("message", onChildHello);
            }
          };
        }
        frame.src = frameUrl;
        if (embedded) hostContainer.append(frame);
        else document.body.append(dialog);
      });
    },
    dispose: disposeFrame,
  };
};
