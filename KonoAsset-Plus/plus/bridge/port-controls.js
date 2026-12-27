  function bindBridgePortControls() {
    const fallbackPort = RESERVED_TEST_PORT + 1;
    const portInput = document.getElementById("kp-bridge-port-input");
    const applyBtn = document.getElementById("kp-bridge-port-apply");
    const resetBtn = document.getElementById("kp-bridge-port-reset");
    const feedbackEl = document.getElementById("kp-bridge-port-feedback");
    const suggestBtn = document.getElementById("kp-bridge-port-suggest");
    const extHintEl = document.getElementById("kp-bridge-port-ext-hint");
    if (!portInput || !applyBtn || !resetBtn || !feedbackEl || !suggestBtn || !extHintEl) return;

    let checkTimer = null;
    let checkSeq = 0;
    let suggestedPortVal = null;
    let busy = false;

    function updateExtHint(port) {
      const show = port !== DEFAULT_BRIDGE_PORT;
      extHintEl.style.display = show ? "block" : "none";
      if (show) extHintEl.textContent = extensionText("bridgePortExtSyncHint", { port });
    }

    function setFeedback(text, tone, suggested = null) {
      feedbackEl.textContent = text || "";
      feedbackEl.style.display = text ? "inline" : "none";
      feedbackEl.style.color =
        tone === "error" ? "#dc2626" :
        tone === "warn" ? "#d97706" :
        tone === "ok" ? "#059669" : "";
      suggestedPortVal = suggested;
      if (suggested) {
        suggestBtn.textContent = extensionText("bridgePortSuggest", { port: suggested });
        suggestBtn.style.display = "inline-flex";
      } else {
        suggestBtn.style.display = "none";
      }
    }

    async function runPortCheck(rawVal) {
      const parsed = Number(rawVal);
      if (!isBridgePortInRange(parsed)) {
        setFeedback(extensionText("bridgePortInvalidRange"), "error", null);
        applyBtn.disabled = true;
        return;
      }
      if (parsed === RESERVED_TEST_PORT) {
        setFeedback(extensionText("bridgePortReserved"), "error", fallbackPort);
        applyBtn.disabled = true;
        return;
      }
      const ipc = getBridgeIpc();
      if (!ipc || typeof ipc.checkPort !== "function") {
        setFeedback("", "muted", null);
        applyBtn.disabled = busy;
        return;
      }
      const seq = ++checkSeq;
      setFeedback(extensionText("bridgePortChecking"), "muted", null);
      try {
        const res = await ipc.checkPort(parsed);
        if (seq !== checkSeq) return;
        if (res.state === "occupiedByOther") {
          setFeedback(extensionText("bridgePortConflict", { port: parsed }), "warn", res.suggestedPort || null);
          applyBtn.disabled = true;
        } else if (res.state === "reservedTestPort") {
          setFeedback(extensionText("bridgePortReserved"), "error", res.suggestedPort || fallbackPort);
          applyBtn.disabled = true;
        } else if (res.state === "invalidRange") {
          setFeedback(extensionText("bridgePortInvalidRange"), "error", null);
          applyBtn.disabled = true;
        } else if (res.state === "occupiedByBridge") {
          setFeedback(extensionText("bridgePortInUseBridge", { port: parsed }), "ok", null);
          applyBtn.disabled = busy;
        } else {
          setFeedback(extensionText("bridgePortFree", { port: parsed }), "ok", null);
          applyBtn.disabled = busy;
        }
      } catch {
        if (seq !== checkSeq) return;
        setFeedback("", "muted", null);
        applyBtn.disabled = busy;
      }
    }

    portInput.addEventListener("input", () => {
      if (checkTimer) clearTimeout(checkTimer);
      checkTimer = setTimeout(() => { void runPortCheck(portInput.value); }, 300);
    });

    suggestBtn.addEventListener("click", () => {
      if (!suggestedPortVal) return;
      portInput.value = String(suggestedPortVal);
      void runPortCheck(portInput.value);
    });

    resetBtn.addEventListener("click", () => {
      portInput.value = String(DEFAULT_BRIDGE_PORT);
      void runPortCheck(portInput.value);
    });

    applyBtn.addEventListener("click", async () => {
      if (busy) return;
      const parsed = Number(portInput.value);
      if (!isBridgePortInRange(parsed)) {
        setFeedback(extensionText("bridgePortInvalidRange"), "error", null);
        return;
      }
      if (parsed === RESERVED_TEST_PORT) {
        setFeedback(extensionText("bridgePortReserved"), "error", fallbackPort);
        return;
      }
      const ipc = getBridgeIpc();
      if (!ipc || typeof ipc.setPort !== "function") return;
      busy = true;
      applyBtn.disabled = true;
      resetBtn.disabled = true;
      setFeedback(extensionText("bridgePortRestarting", { port: parsed }), "muted", null);
      try {
        const res = await ipc.setPort(parsed);
        if (res.ok) {
          syncBridgeEndpointFromGlobals(res.port);
          portInput.value = String(res.port);
          updateExtHint(res.port);
          if (res.errorCode === "EXTERNAL_BRIDGE_RUNNING") {
            setFeedback(extensionText("bridgePortExternalNotice", { port: res.port }), "warn", null);
          } else {
            if (typeof openExtensionAutoSyncWindow === "function") {
              await openExtensionAutoSyncWindow().catch(() => {});
            }
            setFeedback(extensionText("bridgePortSaved", { port: res.port }), "ok", null);
            showKpToast(extensionText("bridgePortSaved", { port: res.port }), "ok");
          }
          await refreshBridgeStatus();
        } else {
          portInput.value = String(res.previousPort);
          updateExtHint(res.previousPort);
          if (res.errorCode === "PORT_IN_USE" || res.errorCode === "ADDR_IN_USE") {
            setFeedback(extensionText("bridgePortConflict", { port: parsed }), "warn", res.suggestedPort || null);
          } else {
            setFeedback(extensionText("bridgePortFailed", { port: res.previousPort }), "error", res.suggestedPort || null);
          }
        }
      } catch {
        setFeedback(extensionText("bridgePortFailed", { port: getBridgePort() }), "error", null);
      } finally {
        busy = false;
        applyBtn.disabled = false;
        resetBtn.disabled = false;
      }
    });

    window.addEventListener("kap:bridge-url-changed", (ev) => {
      const p = ev && ev.detail && Number(ev.detail.port);
      if (isValidBridgePort(p)) {
        if (document.activeElement !== portInput) portInput.value = String(p);
        updateExtHint(p);
      }
    });

    updateExtHint(getBridgePort());
  }
