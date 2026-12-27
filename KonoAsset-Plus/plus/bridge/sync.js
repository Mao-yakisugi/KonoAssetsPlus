  let _lastSyncedTheme = "";
  let _lastSyncedLang = "";
  let _langSyncRetryKey = "";
  let _langSyncUnsynced = false;
  let _langSyncNotified = false;
  function syncThemeToBridge(s) {
    const theme = getEffectiveThemeName(s);
    const accent = s.themeEnabled && s.accentMode === "skyblue" ? "skyblue" : "pink";
    const lang = resolveUiLang(s);
    const iframe = document.getElementById("kp-iframe");
    if (iframe?.dataset.loaded && iframe.contentWindow) {
      try {
        postMessageToBridgeIframe(iframe, { type: "konoasset-plus-theme", theme });
        postMessageToBridgeIframe(iframe, { type: "konoassets-plus-accent", accent });
        postMessageToBridgeIframe(iframe, { type: "konoassets-plus-lang", lang });
      } catch {}
    }
    if (!_bridgeOnline) return;
    const patch = {};
    if (theme !== _lastSyncedTheme) {
      _lastSyncedTheme = theme;
      patch.ui_theme = theme;
    }
    const languageKey = JSON.stringify([s.uiLang, lang]);
    if (languageKey !== _lastSyncedLang) {
      _lastSyncedLang = languageKey;
      patch.ui_lang_auto = s.uiLang === "auto";
      patch.ui_lang = lang;
    }
    if (Object.keys(patch).length > 0) {
      configWrite = configWrite.then(() => _bridgeFetch(`${BRIDGE_URL}/api/config`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      })).then(response => {
        if (!response.ok) throw new Error(String(response.status));
        if (patch.ui_lang && languageKey === _lastSyncedLang) {
          _langSyncRetryKey = "";
          _langSyncUnsynced = false;
          _langSyncNotified = false;
          renderBridgeStatusMessage(lang);
        }
      }).catch(async () => {
        if (patch.ui_theme === _lastSyncedTheme) _lastSyncedTheme = "";
        if (!patch.ui_lang || languageKey !== _lastSyncedLang) return;
        _lastSyncedLang = "";
        if (!_bridgeOnline) return;
        const retryPatch = { ui_lang_auto: patch.ui_lang_auto, ui_lang: patch.ui_lang };
        if (_langSyncRetryKey !== languageKey) {
          _langSyncRetryKey = languageKey;
          try {
            const retryRes = await _bridgeFetch(`${BRIDGE_URL}/api/config`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(retryPatch),
            });
            if (!retryRes.ok) throw new Error(String(retryRes.status));
            const latest = loadSettings();
            if (JSON.stringify([latest.uiLang, resolveUiLang(latest)]) === languageKey) {
              _lastSyncedLang = languageKey;
              _langSyncRetryKey = "";
              _langSyncUnsynced = false;
              _langSyncNotified = false;
              renderBridgeStatusMessage(resolveUiLang(latest));
            }
            return;
          } catch {}
        }
        if (!_bridgeOnline) return;
        const latest = loadSettings();
        if (JSON.stringify([latest.uiLang, resolveUiLang(latest)]) !== languageKey) return;
        _langSyncUnsynced = true;
        if (!_langSyncNotified) {
          _langSyncNotified = true;
          renderBridgeStatusMessage(resolveUiLang(latest));
        }
      });
    }
  }

  function bindDashboardEvents(settings) {
    for (const [id, key] of [
      ["kp-tg-auto", "booth_auto_mode"],
      ["kp-tg-autoreg", "booth_auto_register_purchased"],
      ["kp-tg-unpurchased", "booth_capture_unpurchased"],
    ]) {
      const input = document.getElementById(id);
      input?.addEventListener("change", async () => {
        const next = input.checked;
        input.disabled = true;
        try {
          const res = await _bridgeFetch(`${BRIDGE_URL}/api/config`, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ [key]: next }),
          });
          if (!res.ok) throw new Error(String(res.status));
        } catch (err) {
          input.checked = !next;
          showKpToast(String(err), "error");
        } finally {
          input.disabled = false;
          await refreshBridgeStatus();
        }
      });
    }

    const elLang = document.getElementById("kp-ui-lang");
    applyExtensionLanguage(settings);
    publishLanguages(settings);
    loadAppLanguages();
    document.getElementById("kp-iframe").addEventListener("load", () => {
      syncThemeToBridge(loadSettings());
    });
    window.addEventListener("focus", async () => {
      await configWrite;
      if (!_lastSyncedLang) return syncThemeToBridge(loadSettings());
      const pending = configWrite;
      try {
        const response = await _bridgeFetch(`${BRIDGE_URL}/api/config`);
        if (!response.ok) return;
        const { ui_lang, ui_lang_auto } = await response.json();
        if (!ui_lang_auto && pending === configWrite && EXTENSION_LANGS.includes(ui_lang) && ui_lang !== getActiveUiLang()) {
          changeLanguage(ui_lang);
        }
      } catch { /* Offline: keep the local choice. */ }
    });
    const _consumedIframeNonces = new Set();
    window.addEventListener("message", (event) => {
      const iframe = document.getElementById("kp-iframe");
      const verifiedOrigin = getVerifiedManagedIframeOrigin();
      if (!iframe || !verifiedOrigin || event.origin !== verifiedOrigin || event.source !== iframe.contentWindow) return;
      try {
        const u = new URL(iframe.src);
        if (u.origin !== verifiedOrigin || (u.pathname !== "/" && u.pathname !== "/dashboard.html")) return;
      } catch {
        return;
      }
      if (event.data?.type === "kap-bridge-ready") {
        const nonce = event.data?.nonce;
        if (typeof nonce !== "string" || !/^[A-Za-z0-9_-]{16,128}$/.test(nonce)) return;
        if (_consumedIframeNonces.has(nonce)) return;
        _consumedIframeNonces.add(nonce);
        if (_consumedIframeNonces.size > 64) {
          const first = _consumedIframeNonces.values().next().value;
          _consumedIframeNonces.delete(first);
        }
        const ipc = getBridgeIpc();
        if (ipc && typeof ipc.authorizeBridgeIframe === "function") {
          const targetWindow = event.source;
          const targetOrigin = verifiedOrigin;
          ipc.authorizeBridgeIframe(iframe, nonce)
            .then((code) => {
              if (
                typeof code === "string" &&
                code.length > 0 &&
                targetWindow &&
                targetWindow === iframe.contentWindow &&
                getVerifiedManagedIframeOrigin() === targetOrigin
              ) {
                targetWindow.postMessage({ type: "kap-bridge-code", code, nonce }, targetOrigin);
              }
            })
            .catch(() => {});
        }
        return;
      }
      if (event.data?.type === "kap-dashboard-language" && EXTENSION_LANGS.includes(event.data.lang)) {
        changeLanguage(event.data.lang);
        return;
      }
      if (event.data?.type === "kap-unity-action") {
        const requestId = typeof event.data.requestId === "string" ? event.data.requestId : "";
        const action = typeof event.data.action === "string" ? event.data.action : "";
        const payload = event.data.payload;
        if (!payload || typeof payload !== "object" || Array.isArray(payload)) return;
        if (!/^[a-f0-9-]{32,36}$/i.test(requestId)) return;
        const targetWindow = event.source;
        const targetOrigin = verifiedOrigin;
        if (!targetWindow) return;
        const reply = (body) => {
          if (targetWindow === iframe.contentWindow && getVerifiedManagedIframeOrigin() === targetOrigin) {
            targetWindow.postMessage({ type: "kap-unity-action-result", requestId, ...body }, targetOrigin);
          }
        };
        (async () => {
          try {
            let res;
            if (action === "save_projects") {
              res = await requireBridgeIpc("saveUnityProjects").saveUnityProjects(payload);
            } else if (action === "send_asset") {
              res = await requireBridgeIpc("sendToUnity").sendToUnity(payload);
            } else if (action === "send_outfit") {
              const outfitId = typeof event.data.outfitId === "string" ? event.data.outfitId : "";
              res = await requireBridgeIpc("sendOutfitToUnity").sendOutfitToUnity(outfitId, payload);
            } else if (action === "save_config") {
              res = await requireBridgeIpc("updateBridgeConfig").updateBridgeConfig(payload);
            } else {
              throw new Error(`Unsupported host action: ${action}`);
            }
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
              reply({ ok: false, status: res.status, error: data.error || `HTTP ${res.status}` });
            } else {
              reply({ ok: true, status: res.status, data });
            }
          } catch (err) {
            reply({ ok: false, status: 500, error: err instanceof Error ? err.message : String(err) });
          }
        })();
      }
    });
    elLang.addEventListener("change", () => changeLanguage(elLang.value));
    document.getElementById("kp-dash-retry")?.addEventListener("click", () => refreshBridgeStatus());
    document.getElementById("kp-dash-open-tutorial")?.addEventListener("click", () => {
      openTutorial();
    });
  }
