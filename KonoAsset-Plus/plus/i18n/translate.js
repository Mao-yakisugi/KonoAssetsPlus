  function extensionText(key, lang = getActiveUiLang(), vars = null) {
    let resolvedLang = lang;
    let resolvedVars = vars;
    if (lang && typeof lang === "object") {
      resolvedVars = lang;
      resolvedLang = getActiveUiLang();
    }
    const labels = EXTENSION_LABELS[key];
    let text = labels[EXTENSION_LANGS.indexOf(resolvedLang)] ?? labels[0];
    if (resolvedVars) {
      for (const [k, v] of Object.entries(resolvedVars)) {
        text = text.replaceAll(`{${k}}`, String(v));
      }
    }
    if (key.startsWith("bridgePort")) {
      text = text.replaceAll("{minPort}", String(MIN_BRIDGE_PORT))
        .replaceAll("{maxPort}", String(MAX_BRIDGE_PORT))
        .replaceAll("{defaultPort}", String(DEFAULT_BRIDGE_PORT))
        .replaceAll("{reservedPort}", String(RESERVED_TEST_PORT));
    }
    if (text.includes("{port}")) {
      text = text.replaceAll("{port}", String(getBridgePort()));
    }
    return text;
  }

  function presetLabel(key, lang) {
    const labelKey = PRESETS[key]?.labelKey || key;
    return Object.hasOwn(EXTENSION_LABELS, labelKey) ? extensionText(labelKey, lang) : key;
  }

  function applyExtensionLanguage(s) {
    const lang = resolveUiLang(s);
    document.documentElement.lang = lang;
    for (const panel of [modalEl, pluginsModal, pluginDetailModal]) {
      if (!panel) continue;
      panel.lang = lang;
      panel.querySelectorAll("[data-kp-label]").forEach((el) => {
        el.textContent = extensionText(el.dataset.kpLabel, lang);
      });
      panel.querySelectorAll("[data-kp-placeholder]").forEach((el) => {
        el.setAttribute("placeholder", extensionText(el.dataset.kpPlaceholder, lang));
      });
      panel.querySelectorAll("[data-kp-plugin-i18n]").forEach((el) => {
        const key = el.dataset.kpPluginI18n;
        if (key) el.textContent = kpPluginT(key);
      });
    }
    for (const option of document.getElementById("kp-preset").options) {
      option.textContent = presetLabel(option.value, lang);
    }
    document.getElementById("kp-ui-lang").value = s.uiLang;
    const nav = document.querySelector("#kp-settings-nav-btn span");
    if (nav) nav.textContent = extensionText("nav", lang);
    const pluginNav = document.querySelector("#kp-plugins-nav-btn span");
    if (pluginNav) pluginNav.textContent = kpPluginT("plugin.navLabel");
    document.getElementById("kp-plugins-title").textContent = kpPluginT("plugin.tabTitle");
    const backBtn = document.getElementById("kp-plugin-detail-back");
    if (backBtn) backBtn.textContent = `← ${kpPluginT("plugin.backToList")}`;
    renderSidebarPluginItems();
    if (_activePlusView?.type === "plugin") {
      renderPluginDetailContent(_activePlusView.pluginId);
    }
    renderAppShortcutEditor();
    if (pluginsModal?.classList?.contains("open") && _bridgeOnline) {
      refreshPluginsTab(false);
    } else if (_latestMcpStatus) {
      applyMcpStatusToDom(_latestMcpStatus);
    }
    renderExtensionSetupCard(_latestExtensionSetup, lang);
    if (typeof renderAllowedExtensionIdsStatus === "function") renderAllowedExtensionIdsStatus(lang);
    renderMigrationPreview(lang);
    if (typeof window.__kpRenderPlusUpdaterStatus === "function") window.__kpRenderPlusUpdaterStatus(lang);
    if (typeof window.__kpRenderTrayStatus === "function") window.__kpRenderTrayStatus(lang);
    if (_bridgeOnline && _langSyncUnsynced) renderBridgeStatusMessage(lang);
    updateThemeBadge(s);
  }

  // Only the Plus extension owns the override. Never pass additional codes to Rust.
  const extraLanguages = {};
  function publishLanguages(s) {
    window.kapLanguages = {
      selected: s.uiLang,
      extra: { ...extraLanguages },
      select: changeLanguage,
      setBase(code) {
        if (appLanguage === code) return;
        appLanguage = code;
        const current = loadSettings();
        if (current.uiLang === "auto") renderLanguage(current);
      },
    };
    window.dispatchEvent(new Event("kap-languages"));
  }

  async function loadAppLanguages() {
    await Promise.all(["ko-KR", "zh-TW"].map(async (code) => {
      try {
        const response = await fetch(`/plus-locales/${code}.json`);
        if (!response.ok) return;
        const { language, data } = await response.json();
        if (language === code && data?.["general:button:close"] && Object.values(data).every(v => typeof v === "string" && !v.includes("??"))) {
          extraLanguages[code] = data;
        }
      } catch (error) {
        console.warn("KonoAsset+Plus locale unavailable", code, error);
      }
    }));
    publishLanguages(loadSettings());
  }

  function renderLanguage(s) {
    applyExtensionLanguage(s);
    syncThemeToBridge(s);
    notifyPluginLangListeners();
    if (modalEl.classList.contains("open")) refreshBridgeStatus();
  }

  function changeLanguage(value) {
    if (value !== "auto" && !EXTENSION_LANGS.includes(value)) return;
    const s = loadSettings();
    if (s.uiLang === value) return;
    const previous = s.uiLang;
    s.uiLang = value;
    if (!saveSettings(s, "languageError")) {
      const select = document.getElementById("kp-ui-lang");
      if (select) select.value = previous;
      return;
    }
    publishLanguages(s);
    renderLanguage(s);
  }

  function getActiveUiLang() {
    return resolveUiLang(loadSettings());
  }

  function kpPluginT(key, vars) {
    const lang = getActiveUiLang();
    const dict = PLUGIN_FALLBACK_LOCALES[lang] || PLUGIN_FALLBACK_LOCALES.ja;
    let text = dict[key] || PLUGIN_FALLBACK_LOCALES.ja[key] || key;
    if (vars) {
      for (const [k, v] of Object.entries(vars)) {
        text = text.replaceAll(`{${k}}`, String(v));
      }
    }
    return text;
  }

  function notifyPluginLangListeners() {
    const lang = getActiveUiLang();
    for (const cb of _pluginLangListeners) {
      try {
        cb(lang);
      } catch (err) {
        console.warn("[KAP Plugin] onLangChange listener error:", err);
      }
    }
  }
