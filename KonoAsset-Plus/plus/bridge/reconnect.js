  function startBridgePolling() {
    const interval = 5000;
    let retry = interval;
    let reconnectTimer = null;
    let reconnectInFlight = false;
    let pendingReconnect = false;
    function scheduleReconnect(delay) {
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = null;
      if (document.hidden) return;
      reconnectTimer = setTimeout(reconnect, delay);
    }
    async function reconnect() {
      reconnectTimer = null;
      if (document.hidden) return;
      if (reconnectInFlight) {
        pendingReconnect = true;
        return;
      }
      reconnectInFlight = true;
      try {
        await refreshBridgeStatus(true);
      } finally {
        reconnectInFlight = false;
        if (pendingReconnect && !document.hidden) {
          pendingReconnect = false;
          retry = interval;
          scheduleReconnect(0);
        } else {
          pendingReconnect = false;
          const nextDelay = _bridgeOnline ? interval : retry;
          retry = _bridgeOnline ? interval : Math.min(60000, retry * 2);
          scheduleReconnect(nextDelay);
        }
      }
    }
    if (typeof document.addEventListener === "function") {
      document.addEventListener("visibilitychange", () => {
        if (document.hidden) {
          if (reconnectTimer) {
            clearTimeout(reconnectTimer);
            reconnectTimer = null;
          }
        } else {
          retry = interval;
          if (reconnectInFlight) {
            pendingReconnect = true;
          } else {
            scheduleReconnect(0);
          }
        }
      });
    }
    scheduleReconnect(800);
  }
