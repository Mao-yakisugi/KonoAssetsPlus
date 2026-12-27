  function mountUI() {
    const settings = loadSettings();
    if (new URLSearchParams(location.search).has("resetcss")) {
      settings.customCss = "";
      saveSettings(settings);
    }
    const environment = document.createElement("small");
    environment.id = "kp-environment";
    environment.textContent = "Plus · ?";
    environment.style.cssText = "position:fixed;bottom:4px;right:10px;z-index:2147483101;pointer-events:none;font:11px system-ui;color:var(--muted-foreground,#71717a);opacity:0.45;";
    document.body.append(environment);
    applyTheme(settings);
    probeCustomIcon();
    installStyles();
    createSettingsModal();
    createPluginModals();

    const syncInputs = bindThemeControls(settings);
    bindDashboardEvents(settings);
    bindMcpControls();
    bindMigration();
    bindPluginInstall();
    bindBridgePortControls();
    bindNavigation();
    bindShortcuts();
    initExtSettingsIo(syncInputs, saveShortcutCfg);
    bindUpdater();
    bindTraySettings();
    bindWindowEvents();

    renderAppShortcutEditor();
    setPluginBridgeControlsState(false);
    observeUI();
    startBridgePolling();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mountUI);
  } else {
    mountUI();
  }
