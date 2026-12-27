  function bindUpdater() {
    if (window.__kpPlusUpdaterBound) return;
    const cardEl = document.getElementById("kp-plus-updater-card");
    const modeSelect = document.getElementById("kp-plus-updater-mode");
    const checkBtn = document.getElementById("kp-plus-updater-check");
    const statusEl = document.getElementById("kp-plus-updater-status");
    if (!modeSelect || !checkBtn || !statusEl) return;
    window.__kpPlusUpdaterBound = true;

    let busy = false;
    let updaterConfigured = false;
    let lastStatusState = null;

    function toModeValue(autoUpdate, updateChannel) {
      if (autoUpdate === false) return "Disabled";
      return updateChannel === "PreRelease" ? "PreRelease" : "Stable";
    }

    function updateCheckButtonState() {
      if (cardEl) {
        cardEl.dataset.updaterConfigured = updaterConfigured ? "true" : "false";
      }
      if (!updaterConfigured) {
        modeSelect.value = "Disabled";
        modeSelect.disabled = true;
        checkBtn.disabled = true;
        return;
      }
      modeSelect.disabled = busy;
      checkBtn.disabled = busy || modeSelect.value === "Disabled";
    }

    function renderStatus(lang = getActiveUiLang()) {
      if (!lastStatusState) {
        statusEl.textContent = "";
        statusEl.style.display = "none";
        statusEl.style.color = "";
        return;
      }
      const { key, vars, tone } = lastStatusState;
      statusEl.textContent = extensionText(key, lang, vars || null);
      statusEl.style.display = "inline";
      statusEl.style.color =
        tone === "error" ? "#dc2626" :
        tone === "warn" ? "#d97706" :
        tone === "ok" ? "#059669" : "";
    }

    function setStatus(key, vars, tone) {
      lastStatusState = key ? { key, vars: vars || null, tone: tone || "muted" } : null;
      renderStatus();
    }

    window.__kpRenderPlusUpdaterStatus = renderStatus;
    updateCheckButtonState();

    async function syncUpdaterStatus() {
      const ipc = window.__KAP_UPDATER_IPC__;
      if (!ipc || typeof ipc.getStatus !== "function") {
        updaterConfigured = false;
        setStatus("plusUpdaterNotConfigured", { current: "" }, "warn");
        updateCheckButtonState();
        return;
      }
      try {
        const st = await ipc.getStatus();
        updaterConfigured = Boolean(st && st.configured);
        const nextMode = updaterConfigured ? toModeValue(st?.autoUpdate, st?.updateChannel) : "Disabled";
        if (modeSelect.value !== nextMode) {
          modeSelect.value = nextMode;
        }
        if (!updaterConfigured) {
          setStatus("plusUpdaterNotConfigured", { current: st?.currentVersion || "" }, "warn");
        } else if (st && st.updateAvailable && st.availableVersion) {
          setStatus("plusUpdaterUpdateAvailable", { current: st.currentVersion || "", latest: st.availableVersion }, "ok");
        } else if (nextMode === "Disabled") {
          setStatus("plusUpdaterDisabled", null, "muted");
        }
      } catch {
        // Keep existing UI state on transient startup race
      } finally {
        updateCheckButtonState();
      }
    }

    modeSelect.addEventListener("change", async () => {
      if (!updaterConfigured) {
        updateCheckButtonState();
        return;
      }
      const nextMode = modeSelect.value;
      if (nextMode !== "Stable" && nextMode !== "PreRelease" && nextMode !== "Disabled") return;
      const ipc = window.__KAP_UPDATER_IPC__;
      if (!ipc || typeof ipc.setMode !== "function") {
        setStatus("plusUpdaterUnavailable", null, "error");
        return;
      }
      busy = true;
      updateCheckButtonState();
      try {
        const st = await ipc.setMode(nextMode);
        updaterConfigured = Boolean(st && st.configured);
        if (!updaterConfigured) {
          setStatus("plusUpdaterNotConfigured", { current: st?.currentVersion || "" }, "warn");
        } else if (nextMode === "Disabled") {
          setStatus("plusUpdaterDisabled", null, "muted");
        } else if (lastStatusState?.key === "plusUpdaterDisabled") {
          setStatus(null, null, "muted");
        }
      } catch (err) {
        setStatus("plusUpdaterError", { error: String(err?.message || err) }, "error");
        await syncUpdaterStatus();
      } finally {
        busy = false;
        updateCheckButtonState();
      }
    });

    checkBtn.addEventListener("click", async () => {
      if (busy || !updaterConfigured) return;
      const ipc = window.__KAP_UPDATER_IPC__;
      if (!ipc || typeof ipc.checkNow !== "function") {
        setStatus("plusUpdaterUnavailable", null, "error");
        return;
      }
      busy = true;
      updateCheckButtonState();
      setStatus("plusUpdaterChecking", null, "muted");
      try {
        const res = await ipc.checkNow();
        if (!res || typeof res !== "object") {
          setStatus("plusUpdaterError", { error: "Invalid response" }, "error");
        } else if (res.status === "upToDate") {
          setStatus("plusUpdaterUpToDate", { current: res.currentVersion || "" }, "ok");
        } else if (res.status === "updateAvailable") {
          setStatus("plusUpdaterUpdateAvailable", { current: res.currentVersion || "", latest: res.latestVersion || "" }, "ok");
        } else if (res.status === "notConfigured") {
          updaterConfigured = false;
          setStatus("plusUpdaterNotConfigured", { current: res.currentVersion || "" }, "warn");
        } else if (res.status === "disabled") {
          setStatus("plusUpdaterDisabled", null, "muted");
        } else if (res.status === "alreadyChecking") {
          setStatus("plusUpdaterAlreadyChecking", null, "muted");
        } else {
          setStatus("plusUpdaterError", { error: res.message || "Unknown error" }, "error");
        }
      } catch (err) {
        setStatus("plusUpdaterError", { error: String(err?.message || err) }, "error");
      } finally {
        busy = false;
        updateCheckButtonState();
      }
    });

    window.addEventListener("kap:updater-pref-changed", (ev) => {
      const detail = ev?.detail;
      if (!detail || typeof detail !== "object") return;
      const nextMode = updaterConfigured ? toModeValue(detail.autoUpdate, detail.updateChannel) : "Disabled";
      if (modeSelect.value !== nextMode) {
        modeSelect.value = nextMode;
      }
      if (updaterConfigured && nextMode === "Disabled") {
        setStatus("plusUpdaterDisabled", null, "muted");
      } else if (lastStatusState?.key === "plusUpdaterDisabled" && nextMode !== "Disabled") {
        setStatus(null, null, "muted");
      }
      updateCheckButtonState();
    });

    void syncUpdaterStatus();
    setTimeout(() => { void syncUpdaterStatus(); }, 800);
  }
