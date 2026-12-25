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
  const {port1:port, port2} = new MessageChannel();
  let disposed = false;
  let hasPanel = false;
  let frameReady = false;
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
    if (disposed || !frameReady) return;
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
    ["panel",() => {
      if (!plugin.permissions.includes("ui:settings")) throw new Error("Permission denied");
      hasPanel = true;
      onPanel(showFrame, frame);
    }],
  ]);
  const withLang = plugin.permissions.includes("i18n");
  const off = withLang && api.i18n.onLangChange(lang=>port.postMessage({op:"language",lang}));
  function remove() {
    if (themeObserver) { themeObserver.disconnect(); themeObserver = null; }
    port.close();
    if (dialog) dialog.remove();
    else frame.remove();
  }
  return {
    frame,
    hasPanel: () => hasPanel,
    show: showFrame,
    hide: hideFrame,
    start(renderer, css) {
      return new Promise((resolve,reject) => {
        const timer = setTimeout(()=>reject(new Error("Plugin timeout")),5000);
        port.onmessage = async ({data}) => {
          if (disposed) {
            if (data?.op === "disposed") remove();
            return;
          }
          const {op,args,seq} = data || {};
          if (op === "ready" || op === "error") {
            clearTimeout(timer);
            if (op === "error") reject(new Error(data.message));
            else resolve();
            return;
          }
          try {
            if (!operations.has(op)) throw new Error("Unknown operation");
            const value = await operations.get(op)(...args);
            port.postMessage({seq,value});
          } catch (err) {
            port.postMessage({seq,error:String(err)});
          }
        };
        const handshakeToken =
          typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
            ? crypto.randomUUID()
            : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
        frame.onload = () => {
          frame.onload = null;
          if (!disposed) {
            frameReady = true;
            const hostTheme = computeHostTheme();
            frame.contentWindow.postMessage({
              id:plugin.id, version:plugin.version, permissions:plugin.permissions,
              renderer, css, lang:withLang ? getLang() : undefined, hostTheme,
              handshakeToken,
            },"*",[port2]);
          }
        };
        frame.src = `${bridge}/plugin-frame#${encodeURIComponent(handshakeToken)}`;
        if (embedded) hostContainer.append(frame);
        else document.body.append(dialog);
      });
    },
    dispose() {
      disposed = true;
      if (off) off();
      if (dialog && dialog.open) dialog.close();
      port.postMessage({op:"dispose"});
      setTimeout(remove,100);
    },
  };
};
