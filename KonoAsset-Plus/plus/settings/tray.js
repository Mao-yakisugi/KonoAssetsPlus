  function bindTraySettings() {
    if (window.__kpTraySettingsBound) return;
    const closeToggle = document.getElementById("kp-tg-tray-close");
    const startMinToggle = document.getElementById("kp-tg-tray-start-min");
    const winStartupToggle = document.getElementById("kp-tg-tray-win-startup");
    const feedbackEl = document.getElementById("kp-tray-status-feedback");
    if (!closeToggle || !startMinToggle || !winStartupToggle || !feedbackEl) return;
    window.__kpTraySettingsBound = true;

    let busy = false;
    let supported = false;
    let currentState = {
      minimizeToTray: false,
      startMinimized: false,
      launchOnWindowsStartup: false,
    };
    let lastStatus = null;

    function renderStatus(lang = getActiveUiLang()) {
      if (!lastStatus) {
        feedbackEl.textContent = "";
        feedbackEl.style.display = "none";
        feedbackEl.style.color = "";
        return;
      }
      feedbackEl.textContent = extensionText(lastStatus.key, lang, lastStatus.vars || null);
      feedbackEl.style.display = "block";
      feedbackEl.style.color =
        lastStatus.tone === "error" ? "#dc2626" :
        lastStatus.tone === "warn" ? "#d97706" :
        lastStatus.tone === "ok" ? "#059669" : "";
    }

    function setStatus(key, vars, tone) {
      lastStatus = key ? { key, vars: vars || null, tone: tone || "muted" } : null;
      renderStatus();
    }

    function syncControls() {
      const disabled = busy || !supported;
      closeToggle.checked = Boolean(currentState.minimizeToTray);
      startMinToggle.checked = Boolean(currentState.startMinimized);
      winStartupToggle.checked = Boolean(currentState.launchOnWindowsStartup);
      closeToggle.disabled = disabled;
      startMinToggle.disabled = disabled;
      winStartupToggle.disabled = disabled;
    }

    window.__kpRenderTrayStatus = renderStatus;

    async function syncTraySettings() {
      const ipc = getBridgeIpc();
      if (!ipc || typeof ipc.getTraySettings !== "function") {
        supported = false;
        setStatus("trayUnsupported", null, "warn");
        syncControls();
        return;
      }
      try {
        const st = await ipc.getTraySettings();
        supported = Boolean(st && st.supported);
        currentState = {
          minimizeToTray: Boolean(st?.minimizeToTray),
          startMinimized: Boolean(st?.startMinimized),
          launchOnWindowsStartup: Boolean(st?.launchOnWindowsStartup),
        };
        if (!supported) {
          setStatus("trayUnsupported", null, "warn");
        } else if (lastStatus?.key === "trayUnsupported") {
          setStatus(null, null, "muted");
        }
      } catch {
        // Ignore transient startup race
      } finally {
        syncControls();
      }
    }

    window.__kpSyncTraySettings = syncTraySettings;

    async function handleToggleChange() {
      if (busy || !supported) {
        syncControls();
        return;
      }
      const ipc = getBridgeIpc();
      if (!ipc || typeof ipc.setTraySettings !== "function") {
        supported = false;
        setStatus("trayUnsupported", null, "warn");
        syncControls();
        return;
      }
      const next = {
        minimizeToTray: Boolean(closeToggle.checked),
        startMinimized: Boolean(startMinToggle.checked),
        launchOnWindowsStartup: Boolean(winStartupToggle.checked),
      };
      busy = true;
      syncControls();
      try {
        const applied = await ipc.setTraySettings(next);
        supported = Boolean(applied && applied.supported);
        currentState = {
          minimizeToTray: Boolean(applied?.minimizeToTray),
          startMinimized: Boolean(applied?.startMinimized),
          launchOnWindowsStartup: Boolean(applied?.launchOnWindowsStartup),
        };
        setStatus("traySaved", null, "ok");
      } catch (err) {
        setStatus("trayError", { error: String(err?.message || err) }, "error");
        await syncTraySettings();
      } finally {
        busy = false;
        syncControls();
      }
    }

    closeToggle.addEventListener("change", () => { void handleToggleChange(); });
    startMinToggle.addEventListener("change", () => { void handleToggleChange(); });
    winStartupToggle.addEventListener("change", () => { void handleToggleChange(); });

    syncControls();
    void syncTraySettings();
  }
