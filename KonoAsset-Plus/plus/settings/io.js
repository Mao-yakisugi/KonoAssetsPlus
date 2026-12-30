  function initExtSettingsIo(syncInputs, saveShortcutCfg) {
    const EXT_IO_SCHEMA = "konoasset-plus-ext-settings";
    const EXT_IO_MAX_BYTES = 512 * 1024;
    // shared/bridge_security/config_keys.rs の USER_CONFIG_KEYS のみを入出力する。
    const BRIDGE_BOOL_KEYS = [
      "booth_auto_mode",
      "booth_auto_register_purchased",
      "booth_capture_unpurchased",
      "auto_flush_on_exit",
      "allow_write_while_running",
      "ui_lang_auto",
    ];
    const BRIDGE_STR_KEYS = ["ui_theme", "ui_lang"];

    // config::language と同じく旧設定の地域コードや中国語の別名も受け付ける。
    function isBridgeLanguage(text) {
      const code = text.toLowerCase().replaceAll("_", "-");
      if (["ja", "en", "ko"].includes(code.split("-")[0])) return true;
      return ["zh", "zh-cn", "zh-sg", "zh-hans", "zh-tw", "zh-hk", "zh-mo", "zh-hant"].includes(code);
    }

    function pickBridgeSettings(raw) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
      const settings = {};
      for (const [key, value] of Object.entries(raw)) {
        if (BRIDGE_BOOL_KEYS.includes(key) && typeof value === "boolean") {
          settings[key] = value;
        } else if (BRIDGE_STR_KEYS.includes(key) && typeof value === "string") {
          const text = value.trim();
          if (!text || value.length > 64) continue;
          if (key === "ui_lang" && !isBridgeLanguage(text)) continue;
          settings[key] = text;
        } else if (key === "watch_extensions" && Array.isArray(value) && value.every((item) => typeof item === "string")) {
          settings[key] = value;
        } else if (key === "max_backups" && Number.isInteger(value) && value >= 1 && value <= 200) {
          settings[key] = value;
        }
      }
      return Object.keys(settings).length ? settings : null;
    }

    const btnExport = document.getElementById("kp-ext-io-export");
    const btnImport = document.getElementById("kp-ext-io-import");
    const fileInput = document.getElementById("kp-ext-io-file");
    const previewBox = document.getElementById("kp-ext-io-preview");
    const previewHead = document.getElementById("kp-ext-io-preview-head");
    const previewDetails = document.getElementById("kp-ext-io-preview-details");
    const rowUi = document.getElementById("kp-ext-io-row-ui");
    const rowCss = document.getElementById("kp-ext-io-row-css");
    const rowBridge = document.getElementById("kp-ext-io-row-bridge");
    const rowPort = document.getElementById("kp-ext-io-row-port");
    const chkUi = document.getElementById("kp-ext-io-chk-ui");
    const chkCss = document.getElementById("kp-ext-io-chk-css");
    const chkBridge = document.getElementById("kp-ext-io-chk-bridge");
    const chkPort = document.getElementById("kp-ext-io-chk-port");
    const lblUi = document.getElementById("kp-ext-io-lbl-ui");
    const lblCss = document.getElementById("kp-ext-io-lbl-css");
    const warnCss = document.getElementById("kp-ext-io-warn-css");
    const lblBridge = document.getElementById("kp-ext-io-lbl-bridge");
    const lblPort = document.getElementById("kp-ext-io-lbl-port");
    const btnApply = document.getElementById("kp-ext-io-apply");
    const btnCancel = document.getElementById("kp-ext-io-cancel");
    const statusEl = document.getElementById("kp-ext-io-status");
    if (!btnExport || !btnImport || !fileInput || !previewBox || !btnApply || !btnCancel) return;

    let pendingImport = null;

    function setIoStatus(text, tone) {
      if (!statusEl) return;
      statusEl.textContent = text || "";
      statusEl.style.display = text ? "block" : "none";
      statusEl.style.color =
        tone === "error" ? "#dc2626" :
        tone === "warn" ? "#d97706" :
        tone === "ok" ? "#059669" : "";
    }

    function parseImportPayload(raw) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
      if (raw.schema !== EXT_IO_SCHEMA || raw.version !== 1) return null;

      const result = {
        exportedAt: typeof raw.exportedAt === "string" ? raw.exportedAt.slice(0, 32) : "",
        uiSettings: null,
        customCss: null,
        bridgeSettings: pickBridgeSettings(raw.bridgeSettings),
        bridgePort: null,
      };

      if (raw.uiSettings && typeof raw.uiSettings === "object" && !Array.isArray(raw.uiSettings)) {
        const src = raw.uiSettings;
        const ui = {};
        if (typeof src.themeEnabled === "boolean") ui.themeEnabled = src.themeEnabled;
        if (typeof src.preset === "string" && Object.prototype.hasOwnProperty.call(PRESETS, src.preset)) {
          ui.preset = src.preset;
        }
        if (src.accentMode === "skyblue" || src.accentMode === "pink") {
          ui.accentMode = src.accentMode;
        }
        if (src.uiLang === "auto" || EXTENSION_LANGS.includes(src.uiLang)) {
          ui.uiLang = src.uiLang;
        }
        if (src.bgImageUrl !== undefined) {
          const safeBg = sanitizeBgUrl(src.bgImageUrl);
          if (safeBg !== null) ui.bgImageUrl = safeBg;
        }
        if (typeof src.bgOpacity === "number" && Number.isFinite(src.bgOpacity)) {
          ui.bgOpacity = Math.max(0, Math.min(0.8, src.bgOpacity));
        }
        if (typeof src.bgBlur === "number" && Number.isFinite(src.bgBlur)) {
          ui.bgBlur = Math.max(0, Math.min(24, Math.round(src.bgBlur)));
        }
        if (src.customCss !== undefined) {
          const safeCss = sanitizeCss(src.customCss);
          if (safeCss !== null && safeCss.trim().length > 0) result.customCss = safeCss;
        }
        if (typeof src.appShortcutsEnabled === "boolean") {
          ui.appShortcutsEnabled = src.appShortcutsEnabled;
        }
        if (src.appShortcuts && typeof src.appShortcuts === "object" && !Array.isArray(src.appShortcuts)) {
          const validIds = new Set(APP_SHORTCUT_ACTIONS.map((a) => a.id));
          const sc = {};
          for (const [k, v] of Object.entries(src.appShortcuts)) {
            if (!validIds.has(k) || typeof v !== "string") continue;
            const norm = normalizeAppShortcutKey(v);
            if (norm !== null) sc[k] = norm;
          }
          if (Object.keys(sc).length > 0) ui.appShortcuts = sc;
        }
        if (Object.keys(ui).length > 0) result.uiSettings = ui;
      }

      if (isValidBridgePort(raw.bridgePort)) {
        result.bridgePort = raw.bridgePort;
      }

      if (!result.uiSettings && result.customCss === null && !result.bridgeSettings && result.bridgePort === null) return null;
      return result;
    }

    function closePreview() {
      pendingImport = null;
      previewBox.style.display = "none";
      fileInput.value = "";
    }

    btnExport.addEventListener("click", async () => {
      const s = loadSettings();
      const uiSettings = {
        themeEnabled: Boolean(s.themeEnabled),
        preset: Object.prototype.hasOwnProperty.call(PRESETS, s.preset) ? s.preset : "default",
        accentMode: s.accentMode === "pink" ? "pink" : "skyblue",
        uiLang: s.uiLang === "auto" || EXTENSION_LANGS.includes(s.uiLang) ? s.uiLang : "auto",
        bgImageUrl: sanitizeBgUrl(s.bgImageUrl) ?? "",
        bgOpacity: typeof s.bgOpacity === "number" && Number.isFinite(s.bgOpacity) ? s.bgOpacity : DEFAULT_SETTINGS.bgOpacity,
        bgBlur: typeof s.bgBlur === "number" && Number.isFinite(s.bgBlur) ? s.bgBlur : DEFAULT_SETTINGS.bgBlur,
        customCss: sanitizeCss(s.customCss) ?? "",
        appShortcutsEnabled: Boolean(_shortcutState.appShortcutsEnabled),
        appShortcuts: mergeAppShortcutBindings(_shortcutState.appShortcutBindings),
      };

      let bridgeSettings = null;
      try {
        const r = await _bridgeFetch(`${BRIDGE_URL}/api/config`);
        if (r.ok) bridgeSettings = pickBridgeSettings(await r.json());
      } catch {
        // Offline: export UI settings and port only.
      }

      const payload = {
        schema: EXT_IO_SCHEMA,
        version: 1,
        exportedAt: new Date().toISOString(),
        uiSettings,
        ...(bridgeSettings ? { bridgeSettings } : {}),
        bridgePort: getBridgePort(),
      };

      const now = new Date();
      const pad = (n) => String(n).padStart(2, "0");
      const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `konoasset-plus-ext-settings-${stamp}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);

      const msg = extensionText(bridgeSettings ? "extSettingsIoExportOk" : "extSettingsIoExportOffline");
      setIoStatus(msg, bridgeSettings ? "ok" : "warn");
      showKpToast(msg, bridgeSettings ? "ok" : "warn");
    });

    btnImport.addEventListener("click", () => {
      fileInput.value = "";
      fileInput.click();
    });

    fileInput.addEventListener("change", async () => {
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      if (file.size > EXT_IO_MAX_BYTES) {
        const errMsg = extensionText("extSettingsIoErrSize");
        setIoStatus(errMsg, "error");
        showKpToast(errMsg, "error");
        fileInput.value = "";
        return;
      }
      try {
        const text = (await file.text()).replace(/^\uFEFF/, "");
        const parsed = parseImportPayload(safeJsonParse(text));
        if (!parsed) {
          const errMsg = extensionText("extSettingsIoErrFormat");
          setIoStatus(errMsg, "error");
          showKpToast(errMsg, "error");
          fileInput.value = "";
          return;
        }
        pendingImport = parsed;
        if (previewHead) {
          previewHead.textContent = extensionText("extSettingsIoPreviewHead", {
            date: parsed.exportedAt ? parsed.exportedAt.replace("T", " ").slice(0, 19) : "-",
          });
        }
        if (rowUi && chkUi && lblUi) {
          const hasUi = Boolean(parsed.uiSettings);
          rowUi.style.display = hasUi ? "flex" : "none";
          chkUi.checked = hasUi;
          lblUi.textContent = extensionText("extSettingsIoOptUi");
        }
        if (rowCss && chkCss && lblCss) {
          const hasCss = typeof parsed.customCss === "string" && parsed.customCss.length > 0;
          rowCss.style.display = hasCss ? "flex" : "none";
          chkCss.checked = false;
          lblCss.textContent = hasCss ? extensionText("extSettingsIoOptCss") : "";
          if (warnCss) warnCss.textContent = hasCss ? extensionText("extSettingsIoWarnCss") : "";
        }
        if (rowBridge && chkBridge && lblBridge) {
          const hasBr = Boolean(parsed.bridgeSettings);
          rowBridge.style.display = hasBr ? "flex" : "none";
          chkBridge.checked = hasBr;
          lblBridge.textContent = extensionText("extSettingsIoOptBridge");
        }
        if (rowPort && chkPort && lblPort) {
          const hasPort = parsed.bridgePort !== null;
          rowPort.style.display = hasPort ? "flex" : "none";
          chkPort.checked = false;
          lblPort.textContent = hasPort
            ? extensionText("extSettingsIoOptPort", { port: parsed.bridgePort })
            : "";
        }
        if (previewDetails) {
          const lines = [];
          if (parsed.uiSettings) {
            lines.push(`UI: ${Object.keys(parsed.uiSettings).join(", ")}`);
          }
          if (typeof parsed.customCss === "string" && parsed.customCss.length > 0) {
            lines.push(`Custom CSS: ${parsed.customCss.length} chars (opt-in)`);
          }
          if (parsed.bridgeSettings) {
            lines.push(`Bridge: ${Object.keys(parsed.bridgeSettings).join(", ")}`);
          }
          if (parsed.bridgePort !== null) {
            lines.push(`Port: ${parsed.bridgePort}`);
          }
          previewDetails.textContent = lines.join("\n");
        }
        previewBox.style.display = "block";
        setIoStatus("", "muted");
      } catch {
        const errMsg = extensionText("extSettingsIoErrFormat");
        setIoStatus(errMsg, "error");
        showKpToast(errMsg, "error");
        fileInput.value = "";
      }
    });

    btnCancel.addEventListener("click", closePreview);

    btnApply.addEventListener("click", async () => {
      if (!pendingImport) return;
      const applyUi = Boolean(chkUi && chkUi.checked && pendingImport.uiSettings);
      const applyCss = Boolean(chkCss && chkCss.checked && typeof pendingImport.customCss === "string" && pendingImport.customCss.length > 0);
      const applyBridge = Boolean(chkBridge && chkBridge.checked && pendingImport.bridgeSettings);
      const applyPort = Boolean(chkPort && chkPort.checked && pendingImport.bridgePort !== null);
      if (!applyUi && !applyCss && !applyBridge && !applyPort) {
        const msg = extensionText("extSettingsIoNoSelection");
        setIoStatus(msg, "warn");
        showKpToast(msg, "warn");
        return;
      }

      btnApply.disabled = true;
      let partialSkipped = false;
      try {
        if (applyUi || applyCss) {
          const merged = Object.assign({}, loadSettings());
          if (applyUi) {
            const ui = pendingImport.uiSettings;
            for (const k of ["themeEnabled", "preset", "accentMode", "uiLang", "bgImageUrl", "bgOpacity", "bgBlur"]) {
              if (Object.prototype.hasOwnProperty.call(ui, k) && ui[k] !== undefined) merged[k] = ui[k];
            }
          }
          if (applyCss) {
            const safeCss = sanitizeCss(pendingImport.customCss);
            if (safeCss !== null) merged.customCss = safeCss;
          }
          const next = sanitizeUiSettings(merged);
          if (saveSettings(next)) {
            syncInputs(next);
            applyTheme(next);
            updateThemeBadge(next);
            applyExtensionLanguage(next);
            publishLanguages(next);
          }
          if (applyUi && (pendingImport.uiSettings.appShortcutsEnabled !== undefined || pendingImport.uiSettings.appShortcuts)) {
            await saveShortcutCfg(
              {
                ...(pendingImport.uiSettings.appShortcutsEnabled !== undefined ? { appShortcutsEnabled: pendingImport.uiSettings.appShortcutsEnabled } : {}),
                ...(pendingImport.uiSettings.appShortcuts ? { appShortcutBindings: pendingImport.uiSettings.appShortcuts } : {}),
              },
              { localOnlyFallback: true }
            );
          }
        }

        if (applyBridge) {
          try {
            const r = await _bridgeFetch(`${BRIDGE_URL}/api/config`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(pendingImport.bridgeSettings),
            });
            if (!r.ok) partialSkipped = true;
          } catch {
            partialSkipped = true;
          }
        }

        if (applyPort && pendingImport.bridgePort !== getBridgePort()) {
          const ipc = getBridgeIpc();
          if (ipc && typeof ipc.setPort === "function") {
            try {
              const res = await ipc.setPort(pendingImport.bridgePort);
              if (!res || !res.ok) partialSkipped = true;
            } catch {
              partialSkipped = true;
            }
          } else {
            partialSkipped = true;
          }
        }

        await refreshBridgeStatus();
        const msg = extensionText(partialSkipped ? "extSettingsIoApplyPartial" : "extSettingsIoApplyOk");
        setIoStatus(msg, partialSkipped ? "warn" : "ok");
        showKpToast(msg, partialSkipped ? "warn" : "ok");
        closePreview();
      } finally {
        btnApply.disabled = false;
      }
    });
  }
