  function injectSettingsMenuItem() {
    if (document.getElementById("kp-settings-nav-btn")) return;
    const found = findSidebarAnchor();
    if (!found) return;
    const { anchor, statBtn, fallback } = found;

    let gapPx = 12;
    if (statBtn && !fallback) {
      const diff = Math.round(anchor.getBoundingClientRect().top - statBtn.getBoundingClientRect().bottom);
      if (diff >= 4 && diff <= 40) gapPx = diff;
    }

    const btn = document.createElement("button");
    btn.id = "kp-settings-nav-btn";
    btn.type = "button";
    btn.className = fallback ? "kp-btn" : anchor.className;
    btn.style.marginTop = fallback ? "8px" : `${gapPx}px`;
    btn.innerHTML = `
      <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24"
           fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"
           stroke-linejoin="round" style="flex-shrink:0;">
        <circle cx="12" cy="12" r="3"></circle>
        <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"></path>
      </svg>
      <span data-kp-label="nav"></span>
    `;
    const navLabelSpan = btn.querySelector('[data-kp-label="nav"]');
    if (navLabelSpan) navLabelSpan.textContent = extensionText("nav");
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      openExtensionsModal("settings");
    });

    const pluginBtn = document.createElement("button");
    pluginBtn.id = "kp-plugins-nav-btn";
    pluginBtn.type = "button";
    pluginBtn.className = fallback ? "kp-btn" : anchor.className;
    pluginBtn.style.marginTop = fallback ? "6px" : `${Math.max(4, gapPx - 2)}px`;
    pluginBtn.innerHTML = `
      <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24"
           fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"
           stroke-linejoin="round" style="flex-shrink:0;">
        <path d="M19.439 7.85c-.049.322.059.648.289.878l1.568 1.568c.47.47.706 1.087.706 1.704s-.235 1.233-.706 1.704l-1.611 1.611a.98.98 0 0 1-.837.276c-.47-.07-.802-.48-.968-.925a2.501 2.501 0 1 0-3.214 3.214c.446.166.855.497.925.968a.979.979 0 0 1-.276.837l-1.61 1.61a2.404 2.404 0 0 1-1.705.707 2.402 2.402 0 0 1-1.704-.706l-1.568-1.568a1.026 1.026 0 0 0-.877-.29c-.493.074-.84.504-1.02.968a2.5 2.5 0 1 1-3.237-3.237c.464-.18.894-.527.967-1.02a1.026 1.026 0 0 0-.289-.877l-1.568-1.568A2.402 2.402 0 0 1 1.998 12c0-.617.236-1.234.706-1.704L4.23 8.77c.24-.24.581-.353.917-.303.515.077.877.528 1.073 1.01a2.5 2.5 0 1 0 3.259-3.259c-.482-.196-.933-.558-1.01-1.073-.05-.336.062-.676.303-.917l1.525-1.525A2.402 2.402 0 0 1 12 1.998c.617 0 1.234.236 1.704.706l1.568 1.568c.23.23.556.338.877.29.493-.074.84-.504 1.02-.968a2.5 2.5 0 1 1 3.237 3.237c-.464.18-.894.527-.967 1.02Z"></path>
      </svg>
      <span data-kp-label="pluginNav"></span>
    `;
    const pluginNavSpan = pluginBtn.querySelector('[data-kp-label="pluginNav"]');
    if (pluginNavSpan) pluginNavSpan.textContent = kpPluginT("plugin.navLabel");
    pluginBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      openPluginsView();
    });

    const pluginSection = document.createElement("div");
    pluginSection.id = "kp-sidebar-plugins-section";
    pluginSection.className = "kp-sidebar-plugins-section";
    pluginSection.style.display = "none";
    pluginSection.innerHTML = `
      <div id="kp-sidebar-plugins-heading" class="kp-sidebar-plugins-heading" data-kp-label="sidebarHeading"></div>
      <div id="kp-sidebar-plugins-list" class="kp-sidebar-plugins-list"></div>
    `;
    const sidebarHeading = pluginSection.querySelector("#kp-sidebar-plugins-heading");
    if (sidebarHeading) sidebarHeading.textContent = kpPluginT("plugin.sidebarHeading");

    if (fallback) {
      anchor.appendChild(btn);
      anchor.appendChild(pluginBtn);
      anchor.appendChild(pluginSection);
    } else {
      const parent = anchor.parentElement;
      if (parent && parent.children.length === 1 && parent.parentElement) {
        const wrap = document.createElement(parent.tagName.toLowerCase());
        wrap.className = parent.className;
        btn.style.marginTop = "0";
        wrap.appendChild(btn);
        const wrapP = document.createElement(parent.tagName.toLowerCase());
        wrapP.className = parent.className;
        pluginBtn.style.marginTop = "0";
        wrapP.appendChild(pluginBtn);
        parent.insertAdjacentElement("afterend", wrap);
        wrap.insertAdjacentElement("afterend", wrapP);
        wrapP.insertAdjacentElement("afterend", pluginSection);
      } else {
        anchor.insertAdjacentElement("afterend", btn);
        btn.insertAdjacentElement("afterend", pluginBtn);
        pluginBtn.insertAdjacentElement("afterend", pluginSection);
      }
    }

    const sidebar = findPreferenceSidebar();
    if (sidebar && typeof ResizeObserver !== "undefined") {
      if (_sidebarResizeObserver) _sidebarResizeObserver.disconnect();
      _sidebarResizeObserver = new ResizeObserver(() => syncEmbeddedLayout());
      _sidebarResizeObserver.observe(sidebar);
    }
    syncEmbeddedLayout();
    renderSidebarPluginItems();
    updateNavActiveStyles();
    if (_bridgeOnline && !_latestPlugins.length) {
      loadEnabledPlugins().catch(() => { /* Offline: keep hidden until bridge connects */ });
    }
  }

  function observeUI() {
    // L-02: Single debounced MutationObserver with retained handles and pagehide cleanup
    let timer = null;
    let themeRafId = null;
    let domObserver = null;
    let themeObserver = null;
    const onMutate = () => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        injectSettingsMenuItem();
        applyBrandElements();
      }, 250);
    };
    const root = document.getElementById("root");
    if (root) {
      domObserver = new MutationObserver(records => {
        if (_activePlusView && records.some(r => r.removedNodes.length > 0) && !document.querySelector("[data-preference-tab]")) {
          closePlusViews();
        }
        if (timer || document.getElementById("kp-settings-nav-btn")) return;
        for (const record of records) {
          for (const node of record.addedNodes) {
            if (node.nodeType === 1 && (node.matches("[data-preference-tab]") || node.querySelector("[data-preference-tab]"))) {
              onMutate();
              return;
            }
          }
        }
      });
      domObserver.observe(root, {childList:true, subtree:true});
    }

    // Dedicated rAF-debounced attribute observer for dark/light mode changes
    themeObserver = new MutationObserver(() => {
      if (themeRafId !== null) return;
      themeRafId = requestAnimationFrame(() => {
        themeRafId = null;
        syncThemeToBridge(loadSettings());
      });
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-theme"],
    });

    window.addEventListener("pagehide", () => {
      if (domObserver) { domObserver.disconnect(); domObserver = null; }
      if (themeObserver) { themeObserver.disconnect(); themeObserver = null; }
      if (timer) { clearTimeout(timer); timer = null; }
      if (themeRafId !== null) { cancelAnimationFrame(themeRafId); themeRafId = null; }
    }, { once: true });

    injectSettingsMenuItem();
    applyBrandElements();
    setTimeout(() => syncThemeToBridge(loadSettings()), 600);
  }
