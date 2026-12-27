  function renderExtensionSetupCard(info, lang = getActiveUiLang()) {
    const badge = document.getElementById("kp-st-browser-ext");
    const pathEl = document.getElementById("kp-ext-dir-path");
    const warnEl = document.getElementById("kp-ext-manifest-warn");
    const btnCopyPath = document.getElementById("kp-ext-copy-path");
    const btnOpenFolder = document.getElementById("kp-ext-open-folder");
    const btnOpenGuide = document.getElementById("kp-ext-open-guide");
    const btnSyncRestart = document.getElementById("kp-ext-sync-restart");
    const btnSaveIds = document.getElementById("kp-ext-save-ids");
    const btnCopyToken = document.getElementById("kp-ext-copy-token");
    if (!badge && !pathEl) return;

    if (!info || !info.ok) {
      if (badge) {
        badge.className = "kp-pill muted";
        badge.textContent = extensionText("offline", lang);
      }
      if (pathEl) pathEl.textContent = extensionText("browserExtPathLoading", lang);
      if (warnEl) warnEl.style.display = "none";
      if (btnCopyPath) btnCopyPath.disabled = true;
      if (btnOpenFolder) btnOpenFolder.disabled = true;
      if (btnOpenGuide) btnOpenGuide.disabled = true;
      if (btnSyncRestart) btnSyncRestart.disabled = true;
      if (btnSaveIds) btnSaveIds.disabled = true;
      if (btnCopyToken) btnCopyToken.disabled = true;
      return;
    }

    const extState = info.browserExtension || {};
    if (badge) {
      if (extState.connected) {
        badge.className = "kp-pill ok";
        badge.textContent = extState.version
          ? extensionText("browserExtConnectedVer", lang, { version: extState.version })
          : extensionText("browserExtConnected", lang);
      } else {
        badge.className = "kp-pill warn";
        badge.textContent = extensionText("browserExtWaiting", lang);
      }
    }
    const manifestOk = Boolean(info.manifestExists);
    if (pathEl) {
      pathEl.textContent = info.extensionDir || extensionText("browserExtPathLoading", lang);
    }
    if (warnEl) {
      warnEl.style.display = manifestOk ? "none" : "block";
      if (!manifestOk) warnEl.textContent = extensionText("browserExtPathMissing", lang);
    }
    if (btnCopyPath) btnCopyPath.disabled = !info.extensionDir;
    if (btnOpenFolder) btnOpenFolder.disabled = !manifestOk;
    if (btnOpenGuide) btnOpenGuide.disabled = !info.guideAvailable;
    if (btnSyncRestart) btnSyncRestart.disabled = false;
    if (btnSaveIds) btnSaveIds.disabled = false;
    if (btnCopyToken) btnCopyToken.disabled = false;
  }

  let _latestAllowedExtensionIdCount = null;

  function renderAllowedExtensionIdsStatus(lang = getActiveUiLang()) {
    const status = document.getElementById("kp-ext-pairing-status");
    if (!status || _latestAllowedExtensionIdCount === null) return;
    status.textContent = _latestAllowedExtensionIdCount > 0
      ? extensionText("browserExtPairingCount", lang, { count: _latestAllowedExtensionIdCount })
      : extensionText("browserExtPairingEmpty", lang);
  }

  async function refreshAllowedExtensionIds(lang = getActiveUiLang()) {
    const input = document.getElementById("kp-ext-allowed-ids");
    if (!input) return;
    try {
      const res = await _bridgeFetch(`${BRIDGE_URL}/api/config`, {
        signal: AbortSignal.timeout(4000),
      });
      if (!res.ok) return;
      const cfg = await res.json();
      const ids = Array.isArray(cfg?.allowed_extension_ids) ? cfg.allowed_extension_ids : [];
      if (document.activeElement !== input) {
        input.value = ids.join(", ");
      }
      _latestAllowedExtensionIdCount = ids.length;
      renderAllowedExtensionIdsStatus(lang);
    } catch {}
  }

  async function handleSaveAllowedExtensionIds(lang = getActiveUiLang()) {
    const input = document.getElementById("kp-ext-allowed-ids");
    if (!input || !_bridgeOnline) return;
    const ids = input.value
      .split(/[,\n\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    try {
      const res = await requireBridgeIpc("updateBridgeConfig").updateBridgeConfig({
        allowed_extension_ids: ids,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      showKpToast(extensionText("browserExtPairingSavedToast", lang, { count: ids.length }), "ok");
      _latestAllowedExtensionIdCount = ids.length;
      renderAllowedExtensionIdsStatus(lang);
      await refreshAllowedExtensionIds(lang);
    } catch (err) {
      showKpToast(
        extensionText("browserExtPairingSaveFailed", lang, { error: err instanceof Error ? err.message : String(err) }),
        "error"
      );
    }
  }

  async function handleCopyBridgeApiToken(lang = getActiveUiLang()) {
    if (!_bridgeOnline) return;
    try {
      const info = await requireBridgeIpc("revealBridgeApiToken").revealBridgeApiToken();
      await navigator.clipboard.writeText(info.apiToken);
      showKpToast(extensionText("browserExtTokenCopiedToast", lang, { port: info.port }), "ok");
    } catch (err) {
      showKpToast(
        extensionText("browserExtTokenCopyFailed", lang, { error: err instanceof Error ? err.message : String(err) }),
        "error"
      );
    }
  }

  async function refreshExtensionSetupInfo() {
    const epoch = bridgeEpoch;
    try {
      const res = await _bridgeFetch(`${BRIDGE_URL}/api/extension/setup-info`, {
        signal: AbortSignal.timeout(4000),
      });
      if (epoch !== bridgeEpoch) return null;
      if (!res.ok) throw new Error(String(res.status));
      const data = await res.json();
      if (epoch !== bridgeEpoch) return null;
      if (!data || data.ok !== true) throw new Error("invalid");
      _latestExtensionSetup = data;
      renderExtensionSetupCard(data);
      void refreshAllowedExtensionIds();
      return data;
    } catch {
      if (epoch !== bridgeEpoch) return null;
      _latestExtensionSetup = null;
      renderExtensionSetupCard(null);
      return null;
    }
  }

  async function handleCopyExtensionPath(lang = getActiveUiLang()) {
    let info = _latestExtensionSetup;
    if (!info?.extensionDir) {
      info = await refreshExtensionSetupInfo();
    }
    if (!info?.extensionDir) {
      showKpToast(extensionText("browserExtActionOffline", lang), "warn");
      return;
    }
    await copyTextWithToast(info.extensionDir, extensionText("browserExtCopiedPath", lang));
  }

  async function handleCopyExtensionsUrl(lang = getActiveUiLang()) {
    await copyTextWithToast("chrome://extensions", extensionText("browserExtCopiedUrl", lang));
  }

  async function handleOpenExtensionFolder(lang = getActiveUiLang()) {
    if (!_bridgeOnline) {
      showKpToast(extensionText("browserExtActionOffline", lang), "warn");
      return;
    }
    try {
      const res = await requireBridgeIpc("openExtensionFolder").openExtensionFolder();
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok !== true) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      showKpToast(extensionText("browserExtOpenedFolder", lang), "ok");
    } catch (err) {
      showKpToast(extensionText("browserExtActionFailed", lang, { error: String(err?.message || err) }), "error");
    }
  }

  async function openExtensionAutoSyncWindow(lang = getActiveUiLang()) {
    const ipc = getBridgeIpc();
    if (!ipc || typeof ipc.openExtensionPairingWindow !== "function") return false;
    const res = await ipc.openExtensionPairingWindow();
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok !== true) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    setTimeout(() => { void refreshExtensionSetupInfo(); }, 3000);
    setTimeout(() => { void refreshExtensionSetupInfo(); }, 8000);
    return true;
  }

  async function handleSyncRestartExtension(lang = getActiveUiLang()) {
    if (!_bridgeOnline) {
      showKpToast(extensionText("browserExtActionOffline", lang), "warn");
      return;
    }
    const btn = document.getElementById("kp-ext-sync-restart");
    if (btn) btn.disabled = true;
    try {
      const ipc = getBridgeIpc();
      if (ipc && typeof ipc.setPort === "function") {
        await ipc.setPort(getBridgePort());
      }
      await openExtensionAutoSyncWindow(lang);
      showKpToast(extensionText("browserExtSyncOpened", lang), "ok");
      await refreshBridgeStatus();
    } catch (err) {
      showKpToast(extensionText("browserExtActionFailed", lang, { error: String(err?.message || err) }), "error");
    } finally {
      if (btn) btn.disabled = !_bridgeOnline;
    }
  }

  async function handleOpenExtensionGuide(lang = getActiveUiLang()) {
    if (!_bridgeOnline) {
      showKpToast(extensionText("browserExtActionOffline", lang), "warn");
      return;
    }
    try {
      const res = await requireBridgeIpc("openExtensionGuide").openExtensionGuide(lang);
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok !== true) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      showKpToast(extensionText("browserExtOpenedGuide", lang), "ok");
    } catch (err) {
      showKpToast(extensionText("browserExtActionFailed", lang, { error: String(err?.message || err) }), "error");
    }
  }

  function updateDashboardOfflineGuide(isOnline) {
    const guide = document.getElementById("kp-dashboard-offline-guide");
    const iframe = document.getElementById("kp-iframe");
    if (!guide || !iframe) return;
    if (isOnline) {
      guide.style.display = "none";
      iframe.style.display = "block";
      const pane = document.getElementById("kp-pane-dashboard");
      if (pane && pane.style.display !== "none" && !iframe.dataset.loaded) {
        if (setVerifiedBridgeIframeSrc(iframe, `/?lang=${encodeURIComponent(getActiveUiLang())}`)) {
          iframe.dataset.loaded = "1";
        }
      }
    } else {
      iframe.style.display = "none";
      guide.style.display = "flex";
    }
  }

  function switchKpTab(tab) {
    if (tab !== "settings" && _recordingShortcutAction) {
      _recordingShortcutAction = null;
      renderAppShortcutEditor();
    }
    document.querySelectorAll(".kp-tab-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.kptab === tab);
    });
    document.getElementById("kp-pane-settings").style.display = tab === "settings" ? "block" : "none";
    document.getElementById("kp-pane-theme").style.display = tab === "theme" ? "block" : "none";
    document.getElementById("kp-pane-dashboard").style.display = tab === "dashboard" ? "flex" : "none";
    if (tab === "dashboard") {
      updateDashboardOfflineGuide(_bridgeOnline);
      if (_bridgeOnline) {
        const f = document.getElementById("kp-iframe");
        if (!f.dataset.loaded && setVerifiedBridgeIframeSrc(f, `/?lang=${encodeURIComponent(getActiveUiLang())}`)) {
          f.dataset.loaded = "1";
        }
      }
    }
  }

  function openExtensionsModal(initialTab = "settings") {
    if (!modalEl) return;
    syncEmbeddedLayout();
    pluginsModal?.classList.remove("open");
    pluginDetailModal?.classList.remove("open");
    hideAllPluginFrames();
    modalEl.classList.add("open");
    _activePlusView = { type: "extensions" };
    updateNavActiveStyles();
    switchKpTab(initialTab);
    refreshBridgeStatus();
    if (typeof window.__kpSyncTraySettings === "function") window.__kpSyncTraySettings();
  }

  function bindNavigation() {
    document.querySelectorAll(".kp-tab-btn").forEach((b) => {
      b.addEventListener("click", () => switchKpTab(b.dataset.kptab));
    });
    ["kp-open-dash-shortcut", "kp-go-dash-1", "kp-go-dash-2", "kp-go-dash-3"].forEach((id) => {
      document.getElementById(id).onclick = () => switchKpTab("dashboard");
    });
    document.getElementById("kp-ext-sync-restart")?.addEventListener("click", () => handleSyncRestartExtension());
    document.getElementById("kp-ext-copy-path")?.addEventListener("click", () => handleCopyExtensionPath());
    document.getElementById("kp-ext-open-folder")?.addEventListener("click", () => handleOpenExtensionFolder());
    document.getElementById("kp-ext-copy-url")?.addEventListener("click", () => handleCopyExtensionsUrl());
    document.getElementById("kp-ext-open-guide")?.addEventListener("click", () => handleOpenExtensionGuide());
    document.getElementById("kp-ext-save-ids")?.addEventListener("click", () => handleSaveAllowedExtensionIds());
    document.getElementById("kp-ext-copy-token")?.addEventListener("click", () => handleCopyBridgeApiToken());
    document.getElementById("kap-open-tut-btn").onclick = openTutorial;
    document.getElementById("kp-refresh-status").onclick = async () => {
      const epoch = bridgeEpoch;
      await refreshBridgeStatus();
      const f = document.getElementById("kp-iframe");
      if (_bridgeOnline && epoch === bridgeEpoch && f.dataset.loaded) f.src = buildVerifiedBridgeUrl(`/?lang=${encodeURIComponent(getActiveUiLang())}`);
    };
    document.getElementById("kp-close").onclick = closePlusViews;
    for (const overlay of [modalEl, pluginsModal, pluginDetailModal]) {
      overlay.addEventListener("click", (e) => {
        if (e.target === overlay && !overlay.classList.contains("kp-embedded")) closePlusViews();
      });
    }
    document.addEventListener("click", (e) => {
      if (!_activePlusView) return;
      const target = e.target;
      if (!(target instanceof Element)) return;
      if (target.closest("[data-preference-tab]") || target.closest('[data-sidebar="header"] button')) {
        closePlusViews();
      }
    }, true);
  }
