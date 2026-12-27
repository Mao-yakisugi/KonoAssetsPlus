  const saveShortcutCfg = (payload, { localOnlyFallback = false } = {}) =>
    refreshShortcutStatus(payload, localOnlyFallback);

  function bindShortcuts() {
    const tgUnityHk = document.getElementById("kp-tg-unity-hotkey");
    const inputUnityHk = document.getElementById("kp-unity-hotkey-input");
    const presetUnityHk = document.getElementById("kp-unity-hotkey-preset");
    const btnApplyHk = document.getElementById("kp-unity-hotkey-apply");
    const btnTestHk = document.getElementById("kp-unity-hotkey-test");
    const tgAppSc = document.getElementById("kp-tg-app-shortcuts");
    const btnScHelp = document.getElementById("kp-open-shortcut-help");
    const btnScSave = document.getElementById("kp-app-shortcuts-save");
    const btnScReset = document.getElementById("kp-app-shortcuts-reset");
    if (presetUnityHk && inputUnityHk) {
      presetUnityHk.onchange = () => {
        if (presetUnityHk.value) {
          inputUnityHk.value = presetUnityHk.value;
          presetUnityHk.value = "";
        }
      };
    }
    if (tgUnityHk) {
      tgUnityHk.onchange = () => saveShortcutCfg({ unityToggleEnabled: tgUnityHk.checked });
    }
    if (btnApplyHk && inputUnityHk) {
      btnApplyHk.onclick = () => saveShortcutCfg({
        unityToggleEnabled: tgUnityHk ? tgUnityHk.checked : true,
        unityToggleHotkey: inputUnityHk.value.trim(),
      });
    }
    if (btnTestHk) {
      btnTestHk.onclick = async () => {
        try {
          const r = await _bridgeFetch(`${BRIDGE_URL}/api/shortcuts/toggle-unity`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: "{}",
          });
          const d = await r.json();
          showKpToast(d.message || (d.ok ? "ウィンドウを切り替えました" : "切替先が見つかりませんでした"), d.ok ? "ok" : "warn");
        } catch (err) {
          showKpToast(`切替テスト失敗: ${err instanceof Error ? err.message : String(err)}`, "error");
        }
      };
    }
    if (tgAppSc) {
      tgAppSc.onchange = () => saveShortcutCfg({ appShortcutsEnabled: tgAppSc.checked }, { localOnlyFallback: true });
    }
    if (btnScHelp) {
      btnScHelp.onclick = () => openShortcutHelpModal();
    }
    if (btnScSave) {
      btnScSave.onclick = () => {
        _recordingShortcutAction = null;
        const container = document.getElementById("kp-app-shortcuts-editor");
        const nextBindings = {};
        if (container) {
          for (const act of APP_SHORTCUT_ACTIONS) {
            const inp = container.querySelector(`input[data-kp-shortcut-action="${act.id}"]`);
            if (!inp) continue;
            const norm = normalizeAppShortcutKey(inp.value);
            if (norm === null) {
              showKpToast(`${extensionText("shortcutInvalid")} (${inp.value})`, "error");
              return;
            }
            nextBindings[act.id] = norm;
          }
        }
        saveShortcutCfg(
          {
            appShortcutsEnabled: tgAppSc ? tgAppSc.checked : true,
            appShortcutBindings: nextBindings,
          },
          { localOnlyFallback: true }
        );
      };
    }
    if (btnScReset) {
      btnScReset.onclick = () => {
        _recordingShortcutAction = null;
        saveShortcutCfg({ resetAppShortcuts: true }, { localOnlyFallback: true });
      };
    }

    if (tgAppSc) tgAppSc.checked = _shortcutState.appShortcutsEnabled;
  }

  function bindWindowEvents() {
    window.addEventListener("resize", () => syncEmbeddedLayout());
    window.addEventListener("keydown", captureShortcutRecording, true);
    window.addEventListener("keydown", (e) => {
      if (document.getElementById("kap-tutorial-modal")) return;
      if (isBaseShortcut(e.key, e.ctrlKey, e.metaKey)) return;

      if (e.key === "Escape") {
        const topDlg =
          document.getElementById("kp-shortcut-help-dialog") ||
          document.getElementById("kp-plugin-uninstall-dialog") ||
          document.getElementById("kp-native-approve-dialog") ||
          document.getElementById("kp-plugin-logs-dialog");
        if (topDlg) {
          topDlg.remove();
          return;
        }
        if (_activePlusView && !findPreferenceSidebar()) closePlusViews();
        return;
      }
      if (!_shortcutState.appShortcutsEnabled) return;
      const ae = document.activeElement;
      const isTyping =
        ae &&
        (ae.tagName === "INPUT" ||
          ae.tagName === "TEXTAREA" ||
          ae.tagName === "SELECT" ||
          ae.isContentEditable);

      const bindings = mergeAppShortcutBindings(_shortcutState.appShortcutBindings);
      if (
        eventMatchesAppShortcut(e, bindings.search, isTyping) ||
        eventMatchesAppShortcut(e, bindings.searchAlt, isTyping)
      ) {
        const searchInput = document.querySelector(
          'input[type="search"], input[placeholder*="検索"], input[placeholder*="Search"], input[placeholder*="search"]'
        );
        if (searchInput && typeof searchInput.focus === "function") {
          e.preventDefault();
          if (_activePlusView) closePlusViews();
          searchInput.focus();
          if (typeof searchInput.select === "function") searchInput.select();
        }
        return;
      }
      if (eventMatchesAppShortcut(e, bindings.openSettings, isTyping)) {
        e.preventDefault();
        openExtensionsModal("settings");
        return;
      }
      if (eventMatchesAppShortcut(e, bindings.openDashboard, isTyping)) {
        e.preventDefault();
        openExtensionsModal("dashboard");
        return;
      }
      if (eventMatchesAppShortcut(e, bindings.openPlugins, isTyping)) {
        e.preventDefault();
        openPluginsView();
        return;
      }
      if (eventMatchesAppShortcut(e, bindings.openHelp, isTyping)) {
        e.preventDefault();
        openShortcutHelpModal();
        return;
      }
    });
  }
