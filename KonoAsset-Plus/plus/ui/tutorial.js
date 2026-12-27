  function openTutorial() {
    const prev = document.getElementById("kap-tutorial-modal");
    if (prev) {
      prev.querySelector("#kap-tut-next")?.focus({ preventScroll: true });
      return;
    }
    const previousFocus = document.activeElement;

    let step = 0;
    let highlightedEl = null;
    let highlightTimer, positionTimer, navigationTimer;

    const curSettings = loadSettings();
    let tutLang = resolveUiLang(curSettings);
    let dict = { ...(TUTORIAL_FALLBACK_LOCALES[tutLang] || TUTORIAL_FALLBACK_LOCALES.ja) };

    const isDark = document.documentElement.classList.contains("dark");
    const bg = isDark ? "#181a20" : "#ffffff";
    const fg = isDark ? "#f1f5f9" : "#0f172a";
    const muted = isDark ? "#94a3b8" : "#475569";
    const border = isDark ? "#334155" : "#e2e8f0";
    const primary = curSettings.themeEnabled && curSettings.accentMode === "skyblue" ? "#0ea5e9" : "#e11d48";

    const clearHighlight = () => {
      clearTimeout(highlightTimer);
      clearTimeout(positionTimer);
      clearTimeout(navigationTimer);
      highlightedEl = null;
    };

    const tr = (key, vars) => {
      let s = dict[key] || (TUTORIAL_FALLBACK_LOCALES.ja && TUTORIAL_FALLBACK_LOCALES.ja[key]) || key;
      if (vars) {
        for (const [k, v] of Object.entries(vars)) {
          s = s.replaceAll(`{${k}}`, String(v));
        }
      }
      return s.replaceAll("{port}", String(getBridgePort()));
    };

    const loadTutLocale = async (lang) => {
      const next = EXTENSION_LANGS.includes(lang) ? lang : "ja";
      tutLang = next;
      dict = { ...(TUTORIAL_FALLBACK_LOCALES[next] || TUTORIAL_FALLBACK_LOCALES.ja) };
      try {
        const res = await _bridgeFetch(`${BRIDGE_URL}/locales/${next}.json`);
        if (res.ok) {
          const remote = await res.json();
          if (!overlay.isConnected || tutLang !== next) return;
          for (const [k, v] of Object.entries(remote)) {
            if (k.startsWith("tut.")) dict[k] = v;
          }
        }
      } catch {
        // Offline fallback dictionary is already loaded
      }
    };

    const overlay = document.createElement("div");
    overlay.id = "kap-tutorial-modal";
    overlay.style.cssText = `
      position:fixed; inset:0; z-index:2147483647; pointer-events:none;
      display:flex; align-items:center; justify-content:center; padding:16px;
      font-family:inherit; background:transparent !important;
      backdrop-filter:none !important; -webkit-backdrop-filter:none !important;
    `;
    const maskCss = `position:fixed; background:rgba(15,23,42,0.44); backdrop-filter:blur(2px); -webkit-backdrop-filter:blur(2px); pointer-events:auto; transition:all 140ms ease;`;
    overlay.innerHTML = `
      <div id="kap-tut-mask-top" style="${maskCss} left:0; top:0; right:0; height:100vh;"></div>
      <div id="kap-tut-mask-bottom" style="${maskCss} left:0; top:100vh; right:0; height:0;"></div>
      <div id="kap-tut-mask-left" style="${maskCss} left:0; top:0; width:0; height:0;"></div>
      <div id="kap-tut-mask-right" style="${maskCss} left:0; top:0; width:0; height:0;"></div>
      <div id="kap-tut-spotlight-ring" style="position:fixed; display:none; pointer-events:none; border:2px solid ${primary}; border-radius:10px; box-shadow:0 0 0 3px rgba(14,165,233,0.22); transition:all 140ms ease;"></div>
      <div id="kap-tut-card" role="dialog" aria-modal="true" aria-labelledby="kap-tut-title" style="position:relative; z-index:2; pointer-events:auto; background:${bg};color:${fg};width:100%;max-width:460px;border-radius:14px;border:1px solid ${border};padding:20px 22px;box-shadow:0 20px 50px rgba(0,0,0,0.32);">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px;">
          <span id="kap-tut-step" style="font-size:11px;font-weight:600;color:${primary};"></span>
          <div style="display:flex;align-items:center;gap:8px;">
            <select id="kap-tut-lang" aria-label="Tutorial Language" style="font-size:11px;padding:3px 6px;border-radius:6px;border:1px solid ${border};background:${bg};color:${fg};">
              <option value="ja">日本語</option>
              <option value="en">English</option>
              <option value="ko">한국어</option>
              <option value="zh-CN">简体中文</option>
              <option value="zh-TW">繁體中文</option>
            </select>
            <button id="kap-tut-skip" style="padding:3px 8px;border-radius:6px;border:1px solid ${border};background:transparent;color:${muted};cursor:pointer;font-size:11px;"></button>
          </div>
        </div>
        <div id="kap-tut-title" style="font-size:15px;font-weight:600;margin-bottom:8px;"></div>
        <div id="kap-tut-body" style="font-size:13px;line-height:1.7;color:${muted};margin-bottom:14px;min-height:68px;"></div>
        <div id="kap-tut-ext-actions" style="display:none;flex-wrap:wrap;gap:6px;margin-bottom:16px;">
          <button type="button" id="kap-tut-ext-copy-url" style="padding:5px 10px;border-radius:7px;border:1px solid ${border};background:transparent;color:${fg};cursor:pointer;font-size:11.5px;"></button>
          <button type="button" id="kap-tut-ext-copy-path" style="padding:5px 10px;border-radius:7px;border:none;background:${primary};color:#fff;font-weight:600;cursor:pointer;font-size:11.5px;"></button>
          <button type="button" id="kap-tut-ext-open-folder" style="padding:5px 10px;border-radius:7px;border:1px solid ${border};background:transparent;color:${fg};cursor:pointer;font-size:11.5px;"></button>
          <button type="button" id="kap-tut-ext-open-guide" style="padding:5px 10px;border-radius:7px;border:1px solid ${border};background:transparent;color:${fg};cursor:pointer;font-size:11.5px;"></button>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <button id="kap-tut-prev" style="padding:7px 12px;border-radius:8px;border:1px solid ${border};background:transparent;color:${fg};cursor:pointer;font-size:12px;"></button>
          <button id="kap-tut-next" style="padding:7px 18px;border-radius:8px;border:none;background:${primary};color:#fff;font-weight:600;cursor:pointer;font-size:12px;"></button>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);

    const maskTop = overlay.querySelector("#kap-tut-mask-top");
    const maskBottom = overlay.querySelector("#kap-tut-mask-bottom");
    const maskLeft = overlay.querySelector("#kap-tut-mask-left");
    const maskRight = overlay.querySelector("#kap-tut-mask-right");
    const spotlightRing = overlay.querySelector("#kap-tut-spotlight-ring");

    const setFullMask = () => {
      maskTop.style.cssText = `${maskCss} left:0; top:0; width:100vw; height:100vh;`;
      maskBottom.style.cssText = `${maskCss} display:none;`;
      maskLeft.style.cssText = `${maskCss} display:none;`;
      maskRight.style.cssText = `${maskCss} display:none;`;
      spotlightRing.style.display = "none";
    };

    const setSpotlightRect = (el) => {
      if (!el?.isConnected || !el.getClientRects().length) {
        setFullMask();
        return;
      }
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) {
        setFullMask();
        return;
      }
      const pad = 8;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const left = Math.max(0, Math.floor(r.left - pad));
      const top = Math.max(0, Math.floor(r.top - pad));
      const right = Math.min(vw, Math.ceil(r.right + pad));
      const bottom = Math.min(vh, Math.ceil(r.bottom + pad));
      const holeW = Math.max(0, right - left);
      const holeH = Math.max(0, bottom - top);
      if (!holeW || !holeH) return setFullMask();

      maskTop.style.cssText = `${maskCss} left:0; top:0; width:${vw}px; height:${top}px;`;
      maskBottom.style.cssText = `${maskCss} left:0; top:${bottom}px; width:${vw}px; height:${Math.max(0, vh - bottom)}px;`;
      maskLeft.style.cssText = `${maskCss} left:0; top:${top}px; width:${left}px; height:${holeH}px;`;
      maskRight.style.cssText = `${maskCss} left:${right}px; top:${top}px; width:${Math.max(0, vw - right)}px; height:${holeH}px;`;

      spotlightRing.style.display = "block";
      spotlightRing.style.left = `${left}px`;
      spotlightRing.style.top = `${top}px`;
      spotlightRing.style.width = `${holeW}px`;
      spotlightRing.style.height = `${holeH}px`;
    };

    const updateSpotlightPosition = () => {
      if (highlightedEl) {
        setSpotlightRect(highlightedEl);
      }
    };

    const onKeyDown = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeTutorial();
      } else if (e.key === "Tab") {
        const controls = [...overlay.querySelectorAll("select, button:not(:disabled)")];
        const index = controls.indexOf(document.activeElement);
        if (index < 0 || (e.shiftKey ? index === 0 : index === controls.length - 1)) {
          e.preventDefault();
          controls[e.shiftKey ? controls.length - 1 : 0].focus();
        }
      }
    };
    const closeTutorial = () => {
      clearHighlight();
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", updateSpotlightPosition);
      window.removeEventListener("scroll", updateSpotlightPosition, true);
      overlay.remove();
      if (previousFocus?.isConnected) previousFocus.focus?.({ preventScroll: true });
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", updateSpotlightPosition);
    window.addEventListener("scroll", updateSpotlightPosition, true);
    for (const m of [maskTop, maskBottom, maskLeft, maskRight]) {
      m.addEventListener("click", closeTutorial);
    }

    const navigateStep = (cfg) => {
      clearHighlight();
      if (cfg.modalTab && modalEl) {
        openExtensionsModal(cfg.modalTab);
      }
      if (cfg.highlight) {
        highlightTimer = setTimeout(() => {
          const rawEl = document.querySelector(cfg.highlight);
          const el = (rawEl && cfg.expandTo && rawEl.closest(cfg.expandTo)) || rawEl;
          if (el?.getClientRects().length) {
            el.scrollIntoView({ behavior: "smooth", block: "center" });
            highlightedEl = el;
            setSpotlightRect(el);
            positionTimer = setTimeout(updateSpotlightPosition, 220);
          } else {
            setFullMask();
          }
        }, 120);
      } else {
        setFullMask();
      }
      if (cfg.dash) {
        const f = document.getElementById("kp-iframe");
        if (f && f.contentWindow) {
          const sendNav = () => {
            try {
              postMessageToBridgeIframe(f, {
                type: "kap-tutorial-navigate",
                group: cfg.dash.group,
                tab: cfg.dash.tab,
                highlight: cfg.dash.highlight,
              });
            } catch {
              // Ignore offline iframe errors
            }
          };
          navigationTimer = setTimeout(sendNav, 250);
        }
      }
    };

    const render = (navigate = true) => {
      if (!overlay.isConnected) return;
      const cfg = TUTORIAL_STEPS[step];
      const langSel = overlay.querySelector("#kap-tut-lang");
      if (langSel) langSel.value = tutLang;
      overlay.querySelector("#kap-tut-step").textContent = tr("tut.stepLabel", {
        current: step + 1,
        total: TUTORIAL_STEPS.length,
      });
      overlay.querySelector("#kap-tut-title").textContent = tr(`tut.${cfg.key}.title`);
      overlay.querySelector("#kap-tut-body").textContent = tr(`tut.${cfg.key}.body`);
      const extActions = overlay.querySelector("#kap-tut-ext-actions");
      if (extActions) {
        extActions.style.display = cfg.key === "s5" ? "flex" : "none";
        if (cfg.key === "s5") {
          overlay.querySelector("#kap-tut-ext-copy-url").textContent = extensionText("browserExtCopyUrl", tutLang);
          overlay.querySelector("#kap-tut-ext-copy-path").textContent = extensionText("browserExtCopyPath", tutLang);
          overlay.querySelector("#kap-tut-ext-open-folder").textContent = extensionText("browserExtOpenFolder", tutLang);
          overlay.querySelector("#kap-tut-ext-open-guide").textContent = extensionText("browserExtOpenGuide", tutLang);
        }
      }
      overlay.querySelector("#kap-tut-skip").textContent = tr("tut.skip");
      const prevBtn = overlay.querySelector("#kap-tut-prev");
      prevBtn.textContent = tr("tut.prev");
      prevBtn.disabled = step === 0;
      prevBtn.style.opacity = step === 0 ? "0.4" : "1";
      overlay.querySelector("#kap-tut-next").textContent =
        step === TUTORIAL_STEPS.length - 1 ? tr("tut.done") : tr("tut.next");

      // Anchor card to bottom-right when navigating behind modal/dashboard, centered on Step 1
      if (cfg.modalTab) {
        overlay.style.alignItems = "flex-end";
        overlay.style.justifyContent = "flex-end";
      } else {
        overlay.style.alignItems = "center";
        overlay.style.justifyContent = "center";
      }
      if (navigate) navigateStep(cfg);
    };

    overlay.querySelector("#kap-tut-lang").addEventListener("change", async (e) => {
      const nextLang = e.target.value;
      changeLanguage(nextLang);
      if (loadSettings().uiLang !== nextLang) {
        e.target.value = tutLang;
        return;
      }
      await loadTutLocale(nextLang);
      render(false);
    });

    overlay.querySelector("#kap-tut-ext-copy-url")?.addEventListener("click", () => handleCopyExtensionsUrl(tutLang));
    overlay.querySelector("#kap-tut-ext-copy-path")?.addEventListener("click", () => handleCopyExtensionPath(tutLang));
    overlay.querySelector("#kap-tut-ext-open-folder")?.addEventListener("click", () => handleOpenExtensionFolder(tutLang));
    overlay.querySelector("#kap-tut-ext-open-guide")?.addEventListener("click", () => handleOpenExtensionGuide(tutLang));

    overlay.querySelector("#kap-tut-skip").onclick = closeTutorial;
    overlay.querySelector("#kap-tut-prev").onclick = () => {
      if (step > 0) {
        step--;
        render();
      }
    };
    overlay.querySelector("#kap-tut-next").onclick = () => {
      if (step < TUTORIAL_STEPS.length - 1) {
        step++;
        render();
      } else {
        const cur = loadSettings();
        cur.onboardingDone = true;
        saveSettings(cur);
        closeTutorial();
      }
    };

    render();
    overlay.querySelector("#kap-tut-next").focus({ preventScroll: true });
    loadTutLocale(tutLang).then(() => render(false));
  }
  window.openKonoAssetsPlusTutorial = openTutorial;
