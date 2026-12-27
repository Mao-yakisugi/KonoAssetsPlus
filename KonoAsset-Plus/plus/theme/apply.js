  function getEffectiveThemeName(s) {
    if (s && s.themeEnabled && s.preset && s.preset !== "default" && s.preset !== "original_pink") {
      return s.preset;
    }
    const isDark =
      document.documentElement.classList.contains("dark") ||
      document.body.classList.contains("dark");
    return isDark ? "dark" : "light";
  }

  function ensureStyleEl(id) {
    const head = document.head || document.documentElement;
    if (!head) return null;
    let el = document.getElementById(id);
    if (!el) {
      el = document.createElement("style");
      el.id = id;
      head.appendChild(el);
    }
    return el;
  }

  function applyTheme(s) {
    const themeEl = ensureStyleEl("konoasset-plus-theme");
    const accentEl = ensureStyleEl("kap-skyblue-default-style");
    const customPresetActive =
      s.themeEnabled && s.preset && s.preset !== "default" && s.preset !== "original_pink";

    if (themeEl) {
      if (!s.themeEnabled) {
        themeEl.textContent = "";
      } else {
        const presetCss = (PRESETS[s.preset] && PRESETS[s.preset].css) || "";
        const safeBg = sanitizeCssImageUrl(s.bgImageUrl);
        const opacity = Math.min(0.95, Math.max(0, Number(s.bgOpacity ?? 0.25)));
        const blur = Math.min(32, Math.max(0, Number(s.bgBlur ?? 6)));
        const bgCss = safeBg
          ? `body::before { content:""; position:fixed; inset:0; z-index:0; background-image:url("${safeBg}"); background-size:cover; background-position:center; opacity:${opacity}; filter:blur(${blur}px); pointer-events:none; }`
          : "";
        const safeCustomCss = sanitizeCss(s.customCss || "") ?? "";
        themeEl.textContent = `${presetCss}\n${bgCss}\n${safeCustomCss}`;
      }
    }

    if (accentEl) {
      const skyActive = Boolean(s.themeEnabled) && !customPresetActive && s.accentMode === "skyblue";
      const nextAccentCss = skyActive ? SKY_CSS : "";
      if (accentEl.textContent !== nextAccentCss) {
        accentEl.textContent = nextAccentCss;
      }
    }

    syncThemeToBridge(s);
  }

  window.setKonoassetsPlusAccent = (mode) => {
    const s = loadSettings();
    const isPink = mode === "pink";
    s.accentMode = isPink ? "pink" : "skyblue";
    s.preset = isPink ? "original_pink" : "default";
    s.themeEnabled = !isPink || Boolean(s.bgImageUrl) || Boolean((s.customCss || "").trim());
    if (saveSettings(s)) applyTheme(s);
  };

  function updateThemeBadge(s) {
    const b = document.getElementById("kp-st-theme");
    const tg = document.getElementById("kp-tg-theme");
    if (!b || !tg) return;
    tg.checked = Boolean(s.themeEnabled);
    if (s.themeEnabled && s.preset === "default" && !s.customCss && !s.bgImageUrl) {
      b.className = "kp-pill ok";
      b.textContent = extensionText("default");
    } else if (s.themeEnabled && s.preset !== "original_pink") {
      b.className = "kp-pill ok";
      b.textContent = `${extensionText("configured")} (${presetLabel(s.preset)})`;
    } else if (s.themeEnabled && (s.customCss || s.bgImageUrl)) {
      b.className = "kp-pill ok";
      b.textContent = `${extensionText("configured")} (${extensionText("customCss")})`;
    } else {
      b.className = "kp-pill muted";
      b.textContent = extensionText("original_pink");
    }
  }
