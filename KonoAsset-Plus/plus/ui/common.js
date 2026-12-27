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
