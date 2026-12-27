  let _bridgeStatusBaseText = "";
  let _bridgeOnline = false;
  let bridgeEpoch = 0;
  let bridgeRequest = 0;
  let bridgeChecking = false;
  let bridgeTarget;
  function trackBridgeTarget(config) {
    const target = JSON.stringify([config.libraryId, config.targetMatch]);
    if (_bridgeOnline && bridgeTarget !== undefined && bridgeTarget !== target) {
      window.dispatchEvent(new CustomEvent("kap:bridge-target-changed"));
    }
    bridgeTarget = target;
  }
  let configWrite = Promise.resolve();
  function renderBridgeStatusMessage(lang = getActiveUiLang()) {
    const msg = document.getElementById("kp-status-msg");
    if (!msg || !_bridgeOnline) return;
    if (_langSyncUnsynced) {
      const note = extensionText("languageUnsynced", lang);
      msg.textContent = _bridgeStatusBaseText ? `${_bridgeStatusBaseText} / ${note}` : note;
      msg.dataset.kpLangUnsynced = "1";
    } else {
      if (_bridgeStatusBaseText) msg.textContent = _bridgeStatusBaseText;
      delete msg.dataset.kpLangUnsynced;
    }
  }

  async function refreshBridgeStatus(poll = false) {
    if (poll && bridgeChecking) return;
    const badgeBridge = document.getElementById("kp-st-bridge");
    const badgeWatch = document.getElementById("kp-st-watch");
    const badgeUnity = document.getElementById("kp-st-unity");
    const badgeData = document.getElementById("kp-st-data");
    const badgeAuto = document.getElementById("kp-st-auto");
    const badgeAutoReg = document.getElementById("kp-st-autoreg");
    const badgeUnp = document.getElementById("kp-st-unpurchased");
    const tgAuto = document.getElementById("kp-tg-auto");
    const tgAutoReg = document.getElementById("kp-tg-autoreg");
    const tgUnp = document.getElementById("kp-tg-unpurchased");
    const msg = document.getElementById("kp-status-msg");
    if (!badgeBridge) return;

    const request = ++bridgeRequest;
    bridgeChecking = true;
    const environment = document.getElementById("kp-environment");
    try {
      const signal = AbortSignal.timeout(4000);
      if (poll && _bridgeOnline) {
        const res = await _bridgeFetch(`${BRIDGE_URL}/api/config?view=connection`, { signal });
        if (!res.ok) throw new Error(String(res.status));
        const config = await res.json();
        if (request !== bridgeRequest) return;
        environment.textContent = config.environment + (config.targetMatch ? "" : " · LOCKED");
        trackBridgeTarget(config);
        if (pendingShortcuts) refreshShortcutStatus();
        if (modalEl?.classList?.contains("open")) refreshExtensionSetupInfo();
        return;
      }
      const [hRes, cRes] = await Promise.all([
        _bridgeFetch(`${BRIDGE_URL}/api/health`, { signal }),
        _bridgeFetch(`${BRIDGE_URL}/api/config`, { signal }),
      ]);
      if (!hRes.ok || !cRes.ok) throw new Error("Bridge unavailable");
      const h = await hRes.json();
      if (h.ok !== true) throw new Error("Bridge unavailable");
      const c = await cRes.json();
      if (request !== bridgeRequest) return;
      environment.textContent = c.environment + (c.targetMatch ? "" : " · LOCKED");
      trackBridgeTarget(c);

      badgeBridge.className = "kp-pill ok";
      badgeBridge.textContent = `${extensionText("connected")} (v${h.version || "1.0.0"})`;
      tgAuto.disabled = false;
      tgAutoReg.disabled = false;
      if (tgUnp) tgUnp.disabled = false;
      tgAuto.checked = Boolean(c.booth_auto_mode);
      tgAutoReg.checked = Boolean(c.booth_auto_register_purchased);
      if (tgUnp) tgUnp.checked = Boolean(c.booth_capture_unpurchased);
      badgeAuto.className = c.booth_auto_mode ? "kp-pill ok" : "kp-pill muted";
      badgeAuto.textContent = extensionText(c.booth_auto_mode ? "on" : "off");
      badgeAutoReg.className = c.booth_auto_register_purchased ? "kp-pill ok" : "kp-pill muted";
      badgeAutoReg.textContent = extensionText(c.booth_auto_register_purchased ? "on" : "off");
      if (badgeUnp) {
        badgeUnp.className = c.booth_capture_unpurchased ? "kp-pill warn" : "kp-pill muted";
        badgeUnp.textContent = extensionText(c.booth_capture_unpurchased ? "on" : "off");
      }

      const wCount = (c.watch_dirs || []).length;
      badgeWatch.className = wCount ? "kp-pill ok" : "kp-pill warn";
      badgeWatch.textContent = wCount ? `${extensionText("folders")}: ${wCount}` : extensionText("unset");

      const uCount = (c.unity_projects || []).length;
      badgeUnity.className = uCount ? "kp-pill ok" : "kp-pill warn";
      badgeUnity.textContent = uCount ? `${extensionText("projects")}: ${uCount}` : extensionText("unset");

      const hasData = Boolean(c.konoasset_data_dir && c.targetMatch);
      badgeData.className = hasData ? "kp-pill ok" : "kp-pill warn";
      badgeData.textContent = extensionText(hasData ? "configured" : "unset");
      _bridgeStatusBaseText = hasData
        ? `${extensionText("linked")}: ${c.konoasset_data_dir}`
        : extensionText("setFolder");
      if (!_bridgeOnline) {
        const frame = document.getElementById("kp-iframe");
        if (frame?.dataset.loaded) frame.src = buildVerifiedBridgeUrl(`/?lang=${encodeURIComponent(getActiveUiLang())}`);
        setPluginBridgeControlsState(true);
        updateDashboardOfflineGuide(true);
        renderBridgeStatusMessage();
        syncThemeToBridge(loadSettings());
        for (const id of frames.keys()) unloadPlugin(id);
        if (_activePlusView?.type === "plugins") refreshPluginsTab(false);
        else loadEnabledPlugins().catch(() => { /* Retry when the plugin view opens. */ });
        window.dispatchEvent(new CustomEvent("kap:bridge-online"));
      } else {
        renderBridgeStatusMessage();
      }
      refreshShortcutStatus();
      if (modalEl?.classList?.contains("open")) refreshExtensionSetupInfo();
    } catch {
      if (request !== bridgeRequest) return;
      const wasOnline = _bridgeOnline;
      _latestExtensionSetup = null;
      renderExtensionSetupCard(null);
      environment.textContent = "Plus · OFFLINE";
      setPluginBridgeControlsState(false);
      updateDashboardOfflineGuide(false);
      badgeBridge.className = "kp-pill warn";
      badgeBridge.textContent = extensionText("stopped");
      [badgeAuto, badgeAutoReg, badgeUnp, badgeWatch, badgeUnity, badgeData].filter(Boolean).forEach((b) => {
        b.className = "kp-pill muted";
        b.textContent = extensionText("offline");
      });
      tgAuto.disabled = true;
      tgAutoReg.disabled = true;
      if (tgUnp) tgUnp.disabled = true;
      _bridgeStatusBaseText = "";
      _langSyncRetryKey = "";
      _langSyncUnsynced = false;
      _langSyncNotified = false;
      delete msg.dataset.kpLangUnsynced;
      msg.textContent = extensionText("offlineHelp");
      if (wasOnline) window.dispatchEvent(new CustomEvent("kap:bridge-offline"));
    } finally {
      if (request === bridgeRequest) bridgeChecking = false;
    }
  }
