  const DEFAULT_BRIDGE_PORT = 18321;
  const RESERVED_TEST_PORT = 18322;
  const MIN_BRIDGE_PORT = 1024;
  const MAX_BRIDGE_PORT = 65535;
  function isBridgePortInRange(p) {
    return Number.isInteger(p) && p >= MIN_BRIDGE_PORT && p <= MAX_BRIDGE_PORT;
  }
  function isValidBridgePort(p) {
    return isBridgePortInRange(p) && p !== RESERVED_TEST_PORT;
  }
  function readInitialBridgePort() {
    const p = Number(window.__KAP_BRIDGE_PORT__);
    if (isValidBridgePort(p)) return p;
    if (typeof window.__KAP_BRIDGE_URL__ === "string") {
      try {
        const parsed = Number(new URL(window.__KAP_BRIDGE_URL__).port);
        if (isValidBridgePort(parsed)) return parsed;
      } catch {}
    }
    return DEFAULT_BRIDGE_PORT;
  }
  // M-06: ポート番号をクロージャ内に保護し、window.__KAP_BRIDGE_PORT__ / URL を読み取り専用化する
  let _bridgePort = readInitialBridgePort();
  try {
    Object.defineProperty(window, "__KAP_BRIDGE_PORT__", {
      get: () => _bridgePort,
      configurable: false,
      enumerable: false,
    });
    Object.defineProperty(window, "__KAP_BRIDGE_URL__", {
      get: getBridgeUrl,
      configurable: false,
      enumerable: false,
    });
  } catch {}
  function getBridgePort() {
    return _bridgePort;
  }
  function getVerifiedBridgeOrigin(candidateOrigin) {
    if (!isValidBridgePort(_bridgePort)) {
      throw new Error("Invalid bridge port");
    }
    const expectedOrigin = `http://127.0.0.1:${_bridgePort}`;
    if (candidateOrigin === undefined || candidateOrigin === null) {
      return expectedOrigin;
    }
    if (typeof candidateOrigin !== "string" || !candidateOrigin) {
      throw new Error("Invalid bridge origin");
    }
    let parsed;
    try {
      parsed = new URL(candidateOrigin);
    } catch {
      throw new Error("Invalid bridge origin");
    }
    const port = Number(parsed.port);
    if (
      parsed.protocol !== "http:" ||
      parsed.hostname !== "127.0.0.1" ||
      !isValidBridgePort(port) ||
      parsed.origin !== expectedOrigin
    ) {
      throw new Error("Invalid bridge origin");
    }
    return expectedOrigin;
  }
  function buildVerifiedBridgeUrl(pathWithQueryAndHash, candidateOrigin) {
    const origin = getVerifiedBridgeOrigin(candidateOrigin);
    if (
      typeof pathWithQueryAndHash !== "string" ||
      !pathWithQueryAndHash.startsWith("/") ||
      pathWithQueryAndHash.startsWith("//") ||
      /[\r\n\0]/.test(pathWithQueryAndHash)
    ) {
      throw new Error("Invalid bridge path");
    }
    const built = new URL(pathWithQueryAndHash, origin);
    if (built.origin !== origin) {
      throw new Error("Invalid bridge origin");
    }
    return built.href;
  }
  function getVerifiedManagedIframeOrigin() {
    const ipc = window.__KAP_BRIDGE_IPC__;
    if (ipc && typeof ipc.getVerifiedOrigin === "function") {
      const managed = ipc.getVerifiedOrigin();
      if (typeof managed !== "string" || !managed) return null;
      try {
        return getVerifiedBridgeOrigin(managed);
      } catch {
        return null;
      }
    }
    try {
      return getVerifiedBridgeOrigin();
    } catch {
      return null;
    }
  }
  function setVerifiedBridgeIframeSrc(iframe, pathWithQueryAndHash) {
    if (!iframe) return false;
    const targetOrigin = getVerifiedManagedIframeOrigin();
    if (!targetOrigin) return false;
    try {
      iframe.src = buildVerifiedBridgeUrl(pathWithQueryAndHash, targetOrigin);
      return true;
    } catch {
      return false;
    }
  }
  function postMessageToBridgeIframe(iframe, payload) {
    if (!iframe || !iframe.contentWindow || !iframe.src) return false;
    const targetOrigin = getVerifiedManagedIframeOrigin();
    if (!targetOrigin) return false;
    try {
      if (new URL(iframe.src).origin !== targetOrigin) return false;
    } catch {
      return false;
    }
    iframe.contentWindow.postMessage(payload, targetOrigin);
    return true;
  }
  try {
    Object.defineProperty(window, "__KAP_VERIFY_BRIDGE_ORIGIN__", {
      value: getVerifiedBridgeOrigin,
      writable: false,
      configurable: false,
      enumerable: false,
    });
    Object.defineProperty(window, "__KAP_BUILD_BRIDGE_URL__", {
      value: buildVerifiedBridgeUrl,
      writable: false,
      configurable: false,
      enumerable: false,
    });
  } catch {}
  function getBridgeUrl() {
    return getVerifiedBridgeOrigin();
  }
  let BRIDGE_URL = getBridgeUrl();
  function syncBridgeEndpointFromGlobals(portOverride) {
    if (isValidBridgePort(portOverride)) {
      _bridgePort = portOverride;
    }
    const nextUrl = getBridgeUrl();
    if (nextUrl !== BRIDGE_URL) {
      BRIDGE_URL = nextUrl;
      const f = document.getElementById("kp-iframe");
      if (f && f.dataset.loaded && !setVerifiedBridgeIframeSrc(f, `/?lang=${encodeURIComponent(getActiveUiLang())}`)) {
        f.removeAttribute("src");
        delete f.dataset.loaded;
      }
      const mcpEl = document.getElementById("kp-mcp-endpoint");
      if (mcpEl && /^http:\/\/127\.0\.0\.1:\d+\/mcp$/.test(mcpEl.textContent || "")) mcpEl.textContent = `${BRIDGE_URL}/mcp`;
      const restEl = document.getElementById("kp-mcp-rest-base");
      if (restEl && /^http:\/\/127\.0\.0\.1:\d+\/api\/v1$/.test(restEl.textContent || "")) restEl.textContent = `${BRIDGE_URL}/api/v1`;
      if (typeof modalEl !== "undefined" && modalEl) {
        try { applyExtensionLanguage(loadSettings()); } catch {}
      }
    }
  }
  if (typeof window.addEventListener === "function") {
    window.addEventListener("kap:bridge-url-changed", (ev) => {
      const p = ev && ev.detail && Number(ev.detail.port);
      syncBridgeEndpointFromGlobals(Number.isInteger(p) ? p : undefined);
    });
  }

  async function _bridgeFetch(url, options = {}) {
    syncBridgeEndpointFromGlobals();
    if (new URL(url).origin !== getVerifiedBridgeOrigin()) throw new Error("Invalid bridge destination");
    const ipc = window.__KAP_BRIDGE_IPC__;
    if (!ipc || typeof ipc.authorizedFetch !== "function") {
      throw new Error("Bridge IPC unavailable");
    }
    return ipc.authorizedFetch(url, options);
  }
  function requireBridgeIpc(method) {
    const ipc = window.__KAP_BRIDGE_IPC__;
    if (!ipc || typeof ipc[method] !== "function") {
      throw new Error(`Dedicated bridge IPC (${method}) unavailable`);
    }
    return ipc;
  }
