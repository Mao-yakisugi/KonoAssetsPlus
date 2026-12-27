/* KonoAsset-Ext automatic bridge port discovery & sync (MV3 classic script)
 * Security note (H-02 / manifest.json host_permissions constraint):
 * - Chrome Manifest V3 match patterns do not support port-range restrictions, and users
 *   can dynamically move the local bridge port across 1024..=65535 (excluding 18322).
 * - Alternative defenses enforced by rust-bridge: (1) explicit extension ID allowlist
 *   (`allowed_extension_ids`), (2) mandatory `X-KonoAsset-Token` for API endpoints,
 *   (3) strict `Host` loopback + active port match verification, and (4) `service === "konoasset-bridge"`
 *   verification during port probing below.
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

  function isValidPort(port) {
    const p = Number(port);
    return Number.isInteger(p) && p >= 1024 && p <= 65535 && p !== RESERVED_PORT;
  }

  async function verifyBridgePort(port, timeoutMs = HEALTH_TIMEOUT_MS, externalSignal = null) {
    if (!isValidPort(port)) return false;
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
      const res = await fetch(`http://127.0.0.1:${port}/api/health`, {
        method: "GET",
        cache: "no-store",
        redirect: "error",
        credentials: "omit",
        signal: ctrl.signal,
      });
      if (!res.ok) return false;
      const data = await res.json();
      return Boolean(
        data &&
          data.ok === true &&
          data.service === "konoasset-bridge",
      );
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
      if (externalSignal) externalSignal.removeEventListener("abort", onAbort);
    }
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

  async function probeFallbackPorts(excludeSet = new Set()) {
    const candidates = FALLBACK_PORTS.filter((p) => isValidPort(p) && !excludeSet.has(p));
    if (!candidates.length) return null;
    const controllers = candidates.map(() => new AbortController());
    const tasks = candidates.map((port, idx) =>
      verifyBridgePort(port, PROBE_TIMEOUT_MS, controllers[idx].signal).then((ok) => {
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

  async function resolveBridgePort({ force = false, allowProbe = false } = {}) {
    const storedPort = await getStoredPort();

    // 1. 現在設定されているポートが健全ならそのまま維持（手動上書きを保護）
    if (await verifyBridgePort(storedPort, HEALTH_TIMEOUT_MS)) {
      return { port: storedPort, healthy: true, switched: false, source: "stored" };
    }

    // 2. KonoAsset+Plus が同期した bridge_port.json を確認
    const filePort = await readPortFromFile();
    if (filePort !== null && filePort !== storedPort && (await verifyBridgePort(filePort, HEALTH_TIMEOUT_MS))) {
      await setStoredPort(filePort);
      return { port: filePort, healthy: true, switched: true, source: "file" };
    }

    // 3. 18320–18332 の並列ポート探索はユーザーの明示的な再探索（force / allowProbe）時のみ実行
    if (force || allowProbe) {
      const checked = new Set([storedPort]);
      if (filePort !== null) checked.add(filePort);
      const probed = await probeFallbackPorts(checked);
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
    readPortFromFile,
    getStoredPort,
    setStoredPort,
    resolveBridgePort,
  };
})();
