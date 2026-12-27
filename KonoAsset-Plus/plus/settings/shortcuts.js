  const APP_SHORTCUT_STORAGE_KEY = "konoasset_plus_app_shortcuts_v1";
  const DEFAULT_APP_SHORTCUT_BINDINGS = Object.freeze({
    search: "Ctrl+K",
    searchAlt: "/",
    openSettings: "Alt+P",
    openDashboard: "Alt+D",
    openPlugins: "Alt+L",
    openHelp: "?",
  });
  const APP_SHORTCUT_ACTIONS = [
    { id: "search", labelKey: "shortcutActionSearch" },
    { id: "searchAlt", labelKey: "shortcutActionSearchAlt" },
    { id: "openSettings", labelKey: "shortcutActionOpenSettings" },
    { id: "openDashboard", labelKey: "shortcutActionOpenDashboard" },
    { id: "openPlugins", labelKey: "shortcutActionOpenPlugins" },
    { id: "openHelp", labelKey: "shortcutActionOpenHelp" },
  ];

  function normalizeAppShortcutKey(raw) {
    const s = String(raw || "").trim();
    if (!s) return "";
    if (s === "+" || s === "?" || s === "/") return s;
    const parts = s.split("+").map((p) => p.trim()).filter(Boolean);
    if (!parts.length) return "";
    const modAliases = {
      ctrl: "Ctrl",
      control: "Ctrl",
      alt: "Alt",
      option: "Alt",
      shift: "Shift",
      meta: "Meta",
      cmd: "Meta",
      win: "Meta",
    };
    const mods = [];
    let mainKey = "";
    for (const part of parts) {
      const low = part.toLowerCase();
      if (modAliases[low]) {
        const canon = modAliases[low];
        if (!mods.includes(canon)) mods.push(canon);
      } else {
        if (mainKey) return null;
        if (part.length === 1) {
          mainKey = /[a-z]/i.test(part) ? part.toUpperCase() : part;
        } else if (/^f([1-9]|1[0-9]|2[0-4])$/i.test(part)) {
          mainKey = part.toUpperCase();
        } else {
          const special = {
            esc: "Escape",
            escape: "Escape",
            space: "Space",
            tab: "Tab",
            enter: "Enter",
            backspace: "Backspace",
            delete: "Delete",
            del: "Delete",
            insert: "Insert",
            ins: "Insert",
            home: "Home",
            end: "End",
            pageup: "PageUp",
            pagedown: "PageDown",
            arrowup: "ArrowUp",
            arrowdown: "ArrowDown",
            arrowleft: "ArrowLeft",
            arrowright: "ArrowRight",
          };
          mainKey = special[low] || part;
        }
      }
    }
    if (!mainKey) return null;
    const order = { Ctrl: 0, Alt: 1, Shift: 2, Meta: 3 };
    mods.sort((a, b) => (order[a] ?? 99) - (order[b] ?? 99));
    return [...mods, mainKey].join("+");
  }

  function keyboardEventToShortcutString(e) {
    const key = String(e.key || "");
    if (!key || key === "Control" || key === "Shift" || key === "Alt" || key === "Meta" || key === "Unidentified") {
      return null;
    }
    if (key === "?" && !e.ctrlKey && !e.altKey && !e.metaKey) return "?";
    if (key === "/" && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) return "/";
    const mods = [];
    if (e.ctrlKey) mods.push("Ctrl");
    if (e.altKey) mods.push("Alt");
    if (e.shiftKey && !(key.length === 1 && !/[a-z0-9]/i.test(key) && mods.length === 0)) {
      mods.push("Shift");
    }
    if (e.metaKey) mods.push("Meta");
    let main = key === " " ? "Space" : key;
    if (main.length === 1 && /[a-z]/i.test(main)) main = main.toUpperCase();
    return normalizeAppShortcutKey([...mods, main].join("+"));
  }

  function eventMatchesAppShortcut(e, binding, isTyping) {
    const norm = normalizeAppShortcutKey(binding);
    if (!norm) return false;
    if (norm === "?" || norm === "/") {
      if (isTyping) return false;
      return e.key === norm && !e.ctrlKey && !e.altKey && !e.metaKey;
    }
    const parts = norm.split("+");
    const main = parts[parts.length - 1];
    const needCtrl = parts.includes("Ctrl");
    const needAlt = parts.includes("Alt");
    const needShift = parts.includes("Shift");
    const needMeta = parts.includes("Meta");
    const hasMod = needCtrl || needAlt || needMeta;
    const isFnKey = /^F([1-9]|1[0-9]|2[0-4])$/i.test(main);
    if (!hasMod && !isFnKey && isTyping) return false;

    const evCtrl = Boolean(e.ctrlKey || (needCtrl && !needMeta && e.metaKey));
    if (needCtrl !== evCtrl) return false;
    if (needAlt !== Boolean(e.altKey)) return false;
    if (needMeta && !e.metaKey) return false;
    if (!needMeta && !needCtrl && e.metaKey) return false;
    if (needShift !== Boolean(e.shiftKey)) return false;

    const evKey = e.key === " " ? "Space" : String(e.key || "");
    if (main.length === 1 && /[A-Z]/.test(main)) {
      return evKey.toUpperCase() === main;
    }
    return evKey.toLowerCase() === main.toLowerCase();
  }

  function mergeAppShortcutBindings(raw) {
    const out = { ...DEFAULT_APP_SHORTCUT_BINDINGS };
    if (raw && typeof raw === "object") {
      for (const act of APP_SHORTCUT_ACTIONS) {
        if (Object.prototype.hasOwnProperty.call(raw, act.id) && raw[act.id] !== null && raw[act.id] !== undefined) {
          const norm = normalizeAppShortcutKey(raw[act.id]);
          if (norm !== null) out[act.id] = norm;
        }
      }
    }
    return out;
  }

  function loadLocalAppShortcuts() {
    try {
      const parsed = safeJsonParse(localStorage.getItem(APP_SHORTCUT_STORAGE_KEY) || "null");
      if (parsed && typeof parsed === "object") {
        return {
          enabled: typeof parsed.enabled === "boolean" ? parsed.enabled : true,
          bindings: mergeAppShortcutBindings(parsed.bindings),
          pending: parsed.pending ? {
            ...(typeof parsed.pending.appShortcutsEnabled === "boolean" && { appShortcutsEnabled: parsed.enabled }),
            ...(parsed.pending.resetAppShortcuts ? { resetAppShortcuts: true }
              : parsed.pending.appShortcutBindings && { appShortcutBindings: mergeAppShortcutBindings(parsed.bindings) }),
          } : null,
        };
      }
    } catch {}
    return { enabled: true, bindings: { ...DEFAULT_APP_SHORTCUT_BINDINGS } };
  }

  function saveLocalAppShortcuts(enabled, bindings, pending = null) {
    try {
      localStorage.setItem(
        APP_SHORTCUT_STORAGE_KEY,
        JSON.stringify({ enabled, bindings, pending })
      );
      return true;
    } catch {
      showKpToast(extensionText("shortcutLocalError"), "error");
      return false;
    }
  }

  const _initialLocalShortcuts = loadLocalAppShortcuts();
  let pendingShortcuts = _initialLocalShortcuts.pending;
  let lastShortcutError = "";
  let shortcutWrite = Promise.resolve();
  let _shortcutState = {
    appShortcutsEnabled: _initialLocalShortcuts.enabled,
    appShortcutBindings: _initialLocalShortcuts.bindings,
    unityToggle: { enabled: true, hotkey: "F9", registered: false, registerError: null },
  };
  let _recordingShortcutAction = null;

  function captureShortcutRecording(e) {
    if (!_recordingShortcutAction || document.getElementById("kap-tutorial-modal")) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.key === "Escape") {
      _recordingShortcutAction = null;
      renderAppShortcutEditor();
      return;
    }
    const recorded = keyboardEventToShortcutString(e);
    if (!recorded) return;
    if (isReservedShortcut(recorded)) {
      if (!e.repeat) showKpToast(`${extensionText("shortcutConflict")} (${recorded})`, "error");
      return;
    }
    const actId = _recordingShortcutAction;
    _recordingShortcutAction = null;
    const container = document.getElementById("kp-app-shortcuts-editor");
    const inp = container?.querySelector(`input[data-kp-shortcut-action="${actId}"]`);
    if (inp) inp.value = recorded;
    const recBtn = container?.querySelector(`button[data-kp-shortcut-record="${actId}"]`);
    if (recBtn) recBtn.textContent = extensionText("shortcutRecord");
  }

  function updateAppShortcutSummaryText() {
    const summaryEl = document.getElementById("kp-app-shortcuts-summary");
    if (!summaryEl) return;
    const b = mergeAppShortcutBindings(_shortcutState.appShortcutBindings);
    const disabledTxt = extensionText("shortcutDisabled");
    const fmt = (v) => (v ? v : disabledTxt);
    const searchTxt = [b.search, b.searchAlt].filter(Boolean).join(" / ") || disabledTxt;
    summaryEl.textContent = extensionText("shortcutSummary", {
      search: searchTxt,
      settings: fmt(b.openSettings),
      plugins: fmt(b.openPlugins),
      help: fmt(b.openHelp),
    });
  }

  // React のサイドバー、検索、新規アセットのキー判定に合わせる。
  function isBaseShortcut(key, ctrl, meta) {
    return (key === "b" && (ctrl || meta)) || (ctrl && (key === "f" || key === "n"));
  }

  function isReservedShortcut(binding) {
    const parts = binding.split("+");
    return !parts.includes("Shift") && isBaseShortcut(
      parts.at(-1).toLowerCase(), parts.includes("Ctrl"), parts.includes("Meta")
    );
  }

  function checkShortcutConflicts(bindings) {
    const conflictEl = document.getElementById("kp-app-shortcuts-conflict");
    const usedCount = new Map();
    for (const act of APP_SHORTCUT_ACTIONS) {
      const v = normalizeAppShortcutKey(bindings[act.id]);
      if (v) usedCount.set(v, (usedCount.get(v) || 0) + 1);
    }
    const dups = Array.from(usedCount.keys()).filter(k => usedCount.get(k) > 1 || isReservedShortcut(k));
    const warning = dups.length ? `${extensionText("shortcutConflict")} (${dups.join(", ")})` : "";
    if (conflictEl) {
      conflictEl.textContent = warning;
      conflictEl.style.display = warning ? "block" : "none";
    }
    return warning;
  }

  function renderAppShortcutEditor() {
    const container = document.getElementById("kp-app-shortcuts-editor");
    if (!container) return;
    const bindings = mergeAppShortcutBindings(_shortcutState.appShortcutBindings);
    container.innerHTML = "";
    checkShortcutConflicts(bindings);
    for (const act of APP_SHORTCUT_ACTIONS) {
      const row = document.createElement("div");
      row.style.cssText =
        "display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:6px 8px;border:1px solid var(--border,hsl(240 5.9% 90%));border-radius:8px;font-size:12px;";
      const lbl = document.createElement("span");
      lbl.style.cssText = "font-weight:500;min-width:170px;flex:1;";
      lbl.textContent = extensionText(act.labelKey);

      const right = document.createElement("div");
      right.style.cssText = "display:flex;align-items:center;gap:6px;flex-wrap:wrap;";

      const inp = document.createElement("input");
      inp.type = "text";
      inp.className = "kp-input";
      inp.dataset.kpShortcutAction = act.id;
      inp.value = bindings[act.id] || "";
      inp.placeholder = extensionText("shortcutPlaceholder");
      inp.style.cssText = "width:128px;padding:4px 8px;font-size:12px;font-family:monospace;";

      const recBtn = document.createElement("button");
      recBtn.type = "button";
      recBtn.className = "kp-btn sm secondary";
      recBtn.dataset.kpShortcutRecord = act.id;
      recBtn.textContent = extensionText(_recordingShortcutAction === act.id ? "shortcutRecording" : "shortcutRecord");
      recBtn.onclick = () => {
        if (_recordingShortcutAction === act.id) {
          _recordingShortcutAction = null;
          renderAppShortcutEditor();
          return;
        }
        _recordingShortcutAction = act.id;
        renderAppShortcutEditor();
        const targetInp = container.querySelector(`input[data-kp-shortcut-action="${act.id}"]`);
        if (targetInp) targetInp.focus();
      };

      const clearBtn = document.createElement("button");
      clearBtn.type = "button";
      clearBtn.className = "kp-btn sm";
      clearBtn.textContent = extensionText("shortcutClear");
      clearBtn.onclick = () => {
        _recordingShortcutAction = null;
        inp.value = "";
      };

      const defBtn = document.createElement("button");
      defBtn.type = "button";
      defBtn.className = "kp-btn sm";
      defBtn.textContent = extensionText("shortcutDefault");
      defBtn.title = extensionText("shortcutDefaultTitle", { key: DEFAULT_APP_SHORTCUT_BINDINGS[act.id] });
      defBtn.onclick = () => {
        _recordingShortcutAction = null;
        inp.value = DEFAULT_APP_SHORTCUT_BINDINGS[act.id];
      };

      right.append(inp, recBtn, clearBtn, defBtn);
      row.append(lbl, right);
      container.appendChild(row);
    }
    updateAppShortcutSummaryText();
  }

  function openShortcutHelpModal() {
    const existing = document.getElementById("kp-shortcut-help-dialog");
    if (existing) {
      existing.remove();
      return;
    }
    const dlg = document.createElement("div");
    dlg.id = "kp-shortcut-help-dialog";
    dlg.style.cssText =
      "position:fixed;inset:0;z-index:2147483645;background:rgba(0,0,0,0.55);display:flex;align-items:center;justify-content:center;padding:20px;";
    const box = document.createElement("div");
    box.className = "kp-card";
    box.style.cssText =
      "max-width:520px;width:100%;padding:20px;background:var(--background,#fff);color:var(--foreground,#111);border:1px solid var(--border,#ddd);border-radius:12px;display:flex;flex-direction:column;gap:12px;";

    const head = document.createElement("div");
    head.style.cssText = "display:flex;justify-content:space-between;align-items:center;";
    const title = document.createElement("div");
    title.className = "kp-card-title";
    title.textContent = extensionText("shortcutHelpTitle");
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "kp-btn sm secondary";
    closeBtn.textContent = extensionText("close");
    closeBtn.onclick = () => dlg.remove();
    head.append(title, closeBtn);
    box.appendChild(head);

    const hk = (_shortcutState.unityToggle && _shortcutState.unityToggle.hotkey) || "F9";
    const b = mergeAppShortcutBindings(_shortcutState.appShortcutBindings);
    const disabledTxt = extensionText("shortcutDisabled");
    const rows = [
      [hk, extensionText("shortcutUnityRow")],
      ...APP_SHORTCUT_ACTIONS.map((act) => [b[act.id] || disabledTxt, extensionText(act.labelKey)]),
      ["Esc", extensionText("shortcutEscRow")],
    ];
    const table = document.createElement("div");
    table.style.cssText = "display:flex;flex-direction:column;gap:8px;";
    for (const [keyText, descText] of rows) {
      const r = document.createElement("div");
      r.style.cssText =
        "display:flex;justify-content:space-between;align-items:center;gap:12px;padding:7px 10px;border:1px solid var(--border,#e5e7eb);border-radius:8px;font-size:13px;";
      const kbd = document.createElement("code");
      kbd.style.cssText =
        "padding:2px 8px;border-radius:6px;background:var(--muted,rgba(0,0,0,0.06));font-weight:700;white-space:nowrap;";
      kbd.textContent = keyText;
      const d = document.createElement("span");
      d.textContent = descText;
      r.append(d, kbd);
      table.appendChild(r);
    }
    box.appendChild(table);
    dlg.appendChild(box);
    dlg.addEventListener("click", (e) => {
      if (e.target === dlg) dlg.remove();
    });
    document.body.appendChild(dlg);
  }

  async function updateShortcuts(payload, localOnlyFallback = false) {
    const tgApp = document.getElementById("kp-tg-app-shortcuts");
    const patch = { ...pendingShortcuts, ...payload };
    if (payload?.appShortcutBindings) delete patch.resetAppShortcuts;
    if (payload?.resetAppShortcuts) delete patch.appShortcutBindings;
    const saving = Boolean(payload || pendingShortcuts);
    const epoch = bridgeEpoch;
    try {
      const signal = AbortSignal.timeout(4000);
      let r;
      try {
        r = saving
          ? await _bridgeFetch(`${BRIDGE_URL}/api/shortcuts/config`, {
              method: "POST", headers: { "Content-Type": "application/json" },
              body: JSON.stringify(patch), signal,
            })
          : await _bridgeFetch(`${BRIDGE_URL}/api/shortcuts/status`, { signal });
      } catch (err) {
        if (!localOnlyFallback) throw err;
        const enabled = patch.appShortcutsEnabled ?? _shortcutState.appShortcutsEnabled;
        const bindings = patch.resetAppShortcuts ? { ...DEFAULT_APP_SHORTCUT_BINDINGS }
          : patch.appShortcutBindings || _shortcutState.appShortcutBindings;
        if (!saveLocalAppShortcuts(enabled, bindings, patch)) return;
        pendingShortcuts = patch;
        _shortcutState.appShortcutsEnabled = enabled;
        _shortcutState.appShortcutBindings = bindings;
        renderAppShortcutEditor();
        showKpToast(extensionText("shortcutLocalSaved"), "ok");
        return;
      }
      const data = await r.json();
      if (!r.ok || (saving && !data.ok)) throw new Error(data.error || `HTTP ${r.status}`);
      if (!saving && epoch !== bridgeEpoch) return;
      lastShortcutError = "";
      const enabled = Boolean(data.appShortcutsEnabled);
      const bindings = mergeAppShortcutBindings(data.appShortcutBindings);
      const saved = saveLocalAppShortcuts(enabled, bindings);
      if (saved) pendingShortcuts = null;
      _shortcutState = { ...data, appShortcutsEnabled: enabled, appShortcutBindings: bindings };
      renderAppShortcutEditor();
      if (_bridgeOnline) renderUnityShortcut(data.unityToggle || {});
      if (payload && saved) showKpToast(extensionText("shortcutSaved"), "ok");
    } catch (err) {
      const message = `${extensionText("shortcutSaveError")} (${err.message || err})`;
      if (saving && (payload || message !== lastShortcutError)) showKpToast(message, "error");
      if (saving) lastShortcutError = message;
      const tgUnity = document.getElementById("kp-tg-unity-hotkey");
      if (tgUnity) tgUnity.checked = Boolean(_shortcutState.unityToggle?.enabled);
    } finally {
      if (tgApp) tgApp.checked = _shortcutState.appShortcutsEnabled;
    }
  }

  function refreshShortcutStatus(payload, localOnlyFallback) {
    const warning = payload?.appShortcutBindings && checkShortcutConflicts(payload.appShortcutBindings);
    if (warning) {
      showKpToast(warning, "error");
      return;
    }
    shortcutWrite = shortcutWrite.then(() => updateShortcuts(payload, localOnlyFallback));
    return shortcutWrite;
  }

  function renderUnityShortcut(ut) {
    const badge = document.getElementById("kp-st-unity-hotkey");
    const tgUnity = document.getElementById("kp-tg-unity-hotkey");
    const inputHk = document.getElementById("kp-unity-hotkey-input");
    const errEl = document.getElementById("kp-unity-hotkey-err");
    if (tgUnity) {
      tgUnity.disabled = false;
      tgUnity.checked = Boolean(ut.enabled);
    }
    if (inputHk && document.activeElement !== inputHk) {
      inputHk.value = ut.hotkey || "F9";
    }
    if (badge) {
      if (!ut.enabled) {
        badge.className = "kp-pill muted";
        badge.textContent = "OFF";
      } else if (ut.registerError) {
        badge.className = "kp-pill warn";
        badge.textContent = "登録エラー";
      } else if (ut.registered) {
        badge.className = "kp-pill ok";
        badge.textContent = `有効 (${ut.hotkey || "F9"})`;
      } else {
        badge.className = "kp-pill ok";
        badge.textContent = `設定済 (${ut.hotkey || "F9"})`;
      }
    }
    if (errEl) {
      errEl.textContent = ut.registerError || "";
      errEl.style.display = ut.registerError ? "block" : "none";
    }
  }
