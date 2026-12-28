/* KonoAsset-Ext automatic bridge port discovery & sync (MV3 classic script)
 * Security note (H-02 / F-01 / manifest.json host_permissions constraint):
 * - Chrome Manifest V3 match patterns do not support port-range restrictions, and users
 *   can dynamically move the local bridge port across 1024..=65535 (excluding 18322).
 * - Alternative defenses enforced by rust-bridge & extension:
 *   (1) explicit extension ID allowlist (`allowed_extension_ids`),
 *   (2) mandatory `X-KonoAsset-Token` for API endpoints,
 *   (3) strict `Host` loopback + active port match verification, and
 *   (4) F-01: when `api_token` is configured, `verifyBridgePort` requires an HMAC-SHA256
 *       challenge-response proof bound to `(nonce, port)` before sending `X-KonoAsset-Token`.
 */
(() => {
  const root = typeof globalThis !== "undefined" ? globalThis : self;
  if (root.KapPortSync) return;

  const DEFAULT_PORT = 18321;
  const RESERVED_PORT = 18322;
  const FALLBACK_PORTS = [
    18321, 18320, 18323, 18324, 18325, 18326, 18327, 18328, 18329, 18330, 18331, 18332,
  ];
  const HEALTH_TIMEOUT_MS = 400;
  const PROBE_TIMEOUT_MS = 300;
  const AUTH_CACHE_TTL_MS = 30000;
  const HEALTH_CHALLENGE_PREFIX = "konoasset-bridge-health-v1";
  const authenticatedPorts = new Map();

  function isValidPort(port) {
    const p = Number(port);
    return Number.isInteger(p) && p >= 1024 && p <= 65535 && p !== RESERVED_PORT;
  }

  function constantTimeEqual(a, b) {
    if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length || a.length === 0) {
      return false;
    }
    let diff = 0;
    for (let i = 0; i < a.length; i += 1) {
      diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    }
    return diff === 0;
  }

  function generateChallengeNonce() {
    const cryptoObj = typeof crypto !== "undefined" ? crypto : root.crypto;
    if (!cryptoObj || typeof cryptoObj.getRandomValues !== "function") return null;
    const bytes = new Uint8Array(16);
    cryptoObj.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }

  async function computeHealthChallengeProof(apiToken, nonce, port) {
    const cryptoObj = typeof crypto !== "undefined" ? crypto : root.crypto;
    if (!cryptoObj?.subtle || typeof TextEncoder === "undefined") return null;
    const enc = new TextEncoder();
    const key = await cryptoObj.subtle.importKey(
      "raw",
      enc.encode(apiToken),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const sig = await cryptoObj.subtle.sign(
      "HMAC",
      key,
      enc.encode(`${HEALTH_CHALLENGE_PREFIX}:${nonce}:${port}`),
    );
    return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
  }

  async function getStoredApiToken() {
    if (typeof chrome !== "undefined" && chrome?.storage?.local) {
      try {
        const st = await chrome.storage.local.get({ api_token: "" });
        return typeof st?.api_token === "string" ? st.api_token.trim() : "";
      } catch {
        return "";
      }
    }
    return "";
  }

  function markPortAuthenticated(port, apiToken) {
    authenticatedPorts.set(Number(port), { token: apiToken, verifiedAt: Date.now() });
  }

  function clearAuthenticatedPorts(port = null) {
    if (port === null) {
      authenticatedPorts.clear();
    } else {
      authenticatedPorts.delete(Number(port));
    }
  }

  function isPortAuthenticatedCached(port, apiToken) {
    const entry = authenticatedPorts.get(Number(port));
    if (!entry) return false;
    if (Date.now() - entry.verifiedAt > AUTH_CACHE_TTL_MS) {
      authenticatedPorts.delete(Number(port));
      return false;
    }
    if (!apiToken) {
      return entry.token === "" || typeof entry.token === "string";
    }
    return constantTimeEqual(entry.token, apiToken);
  }

  async function verifyBridgePort(port, timeoutMs = HEALTH_TIMEOUT_MS, externalSignal = null, options = {}) {
    if (!isValidPort(port)) return false;
    const token =
      options && Object.prototype.hasOwnProperty.call(options, "apiToken")
        ? String(options.apiToken || "").trim()
        : await getStoredApiToken();
    let nonce = null;
    if (token) {
      nonce = generateChallengeNonce();
      if (!nonce) {
        clearAuthenticatedPorts(port);
        return false;
      }
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    const onAbort = () => ctrl.abort();
    if (externalSignal) {
      if (externalSignal.aborted) {
        clearTimeout(timer);
        return false;
      }
      externalSignal.addEventListener("abort", onAbort, { once: true });
    }
    try {
      const url = nonce
        ? `http://127.0.0.1:${port}/api/health?challenge=${encodeURIComponent(nonce)}`
        : `http://127.0.0.1:${port}/api/health`;
      const res = await fetch(url, {
        method: "GET",
        cache: "no-store",
        redirect: "error",
        credentials: "omit",
        signal: ctrl.signal,
      });
      if (!res.ok) {
        clearAuthenticatedPorts(port);
        return false;
      }
      const data = await res.json();
      if (!data || data.ok !== true || data.service !== "konoasset-bridge") {
        clearAuthenticatedPorts(port);
        return false;
      }
      if (token) {
        if (typeof data.challengeProof !== "string" || !/^[0-9a-f]{64}$/i.test(data.challengeProof)) {
          clearAuthenticatedPorts(port);
          return false;
        }
        const expected = await computeHealthChallengeProof(token, nonce, port);
        if (!expected || !constantTimeEqual(data.challengeProof.toLowerCase(), expected)) {
          clearAuthenticatedPorts(port);
          return false;
        }
        markPortAuthenticated(port, token);
      } else {
        markPortAuthenticated(port, "");
      }
      return true;
    } catch {
      clearAuthenticatedPorts(port);
      return false;
    } finally {
      clearTimeout(timer);
      if (externalSignal) externalSignal.removeEventListener("abort", onAbort);
    }
  }

  async function ensureAuthenticatedPort(port, apiToken, timeoutMs = HEALTH_TIMEOUT_MS) {
    if (!isValidPort(port)) return false;
    const token = String(apiToken || "").trim();
    if (isPortAuthenticatedCached(port, token)) return true;
    return verifyBridgePort(port, timeoutMs, null, { apiToken: token });
  }

  async function readPortFromFile() {
    if (typeof chrome === "undefined" || !chrome?.runtime?.getURL) return null;
    try {
      const res = await fetch(chrome.runtime.getURL("bridge_port.json"), {
        cache: "no-store",
        redirect: "error",
      });
      if (!res.ok) return null;
      const data = await res.json();
      const port = Number(data?.port);
      return isValidPort(port) ? port : null;
    } catch {
      return null;
    }
  }

  async function probeFallbackPorts(excludeSet = new Set(), verifyOptions = {}) {
    const candidates = FALLBACK_PORTS.filter((p) => isValidPort(p) && !excludeSet.has(p));
    if (!candidates.length) return null;
    const controllers = candidates.map(() => new AbortController());
    const tasks = candidates.map((port, idx) =>
      verifyBridgePort(port, PROBE_TIMEOUT_MS, controllers[idx].signal, verifyOptions).then((ok) => {
        if (ok) return port;
        throw new Error("not_bridge");
      }),
    );
    try {
      const found = await Promise.any(tasks);
      controllers.forEach((c) => {
        try { c.abort(); } catch {}
      });
      return found;
    } catch {
      return null;
    }
  }

  async function getStoredPort() {
    if (typeof chrome !== "undefined" && chrome?.storage?.local) {
      const st = await chrome.storage.local.get({ bridge_port: DEFAULT_PORT });
      const p = Number(st.bridge_port);
      return isValidPort(p) ? p : DEFAULT_PORT;
    }
    try {
      const p = Number(localStorage.getItem("kap_bridge_port"));
      return isValidPort(p) ? p : DEFAULT_PORT;
    } catch {
      return DEFAULT_PORT;
    }
  }

  async function setStoredPort(port) {
    if (!isValidPort(port)) return;
    if (typeof chrome !== "undefined" && chrome?.storage?.local) {
      await chrome.storage.local.set({ bridge_port: port });
    }
    try {
      localStorage.setItem("kap_bridge_port", String(port));
    } catch {}
  }

  async function resolveBridgePort({ force = false, allowProbe = false, ignoreStoredToken = false } = {}) {
    const storedPort = await getStoredPort();
    const verifyOptions = ignoreStoredToken ? { apiToken: "" } : {};

    // 1. 現在設定されているポートが健全ならそのまま維持（手動上書きを保護）
    if (await verifyBridgePort(storedPort, HEALTH_TIMEOUT_MS, null, verifyOptions)) {
      return { port: storedPort, healthy: true, switched: false, source: "stored" };
    }

    // 2. KonoAsset+Plus が同期した bridge_port.json を確認
    const filePort = await readPortFromFile();
    if (
      filePort !== null
      && filePort !== storedPort
      && (await verifyBridgePort(filePort, HEALTH_TIMEOUT_MS, null, verifyOptions))
    ) {
      await setStoredPort(filePort);
      return { port: filePort, healthy: true, switched: true, source: "file" };
    }

    // 3. 18320–18332 の並列ポート探索はユーザーの明示的な再探索（force / allowProbe）時のみ実行
    if (force || allowProbe) {
      const checked = new Set([storedPort]);
      if (filePort !== null) checked.add(filePort);
      const probed = await probeFallbackPorts(checked, verifyOptions);
      if (probed !== null) {
        await setStoredPort(probed);
        return { port: probed, healthy: true, switched: probed !== storedPort, source: "probe" };
      }
    }

    return { port: storedPort, healthy: false, switched: false, source: "none" };
  }

  root.KapPortSync = {
    DEFAULT_PORT,
    RESERVED_PORT,
    isValidPort,
    verifyBridgePort,
    ensureAuthenticatedPort,
    clearAuthenticatedPorts,
    readPortFromFile,
    getStoredPort,
    setStoredPort,
    resolveBridgePort,
  };
})();
