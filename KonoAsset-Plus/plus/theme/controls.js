  function bindThemeControls(settings) {
    const elPreset = document.getElementById("kp-preset");
    const elBgUrl = document.getElementById("kp-bg-url");
    const elBgOp = document.getElementById("kp-bg-op");
    const elBgBlur = document.getElementById("kp-bg-blur");
    const elOpVal = document.getElementById("kp-op-val");
    const elBlurVal = document.getElementById("kp-blur-val");
    const elCss = document.getElementById("kp-custom-css");
    const tgTheme = document.getElementById("kp-tg-theme");

    function syncInputs(s) {
      elPreset.value = s.preset || "default";
      elBgUrl.value = s.bgImageUrl || "";
      elBgOp.value = String(s.bgOpacity ?? 0.25);
      elBgBlur.value = String(s.bgBlur ?? 6);
      elOpVal.textContent = elBgOp.value;
      elBlurVal.textContent = elBgBlur.value;
      elCss.value = s.customCss || "";
      updateThemeBadge(s);
    }

    function readInputs(forceEnable) {
      let preset = elPreset.value;
      const bgImageUrl = elBgUrl.value.trim();
      const customCss = elCss.value;
      if (forceEnable === true && preset === "original_pink" && !bgImageUrl && !customCss.trim()) {
        preset = "default";
        elPreset.value = "default";
      }
      const accentMode = preset === "default" ? "skyblue" : "pink";
      const enabled =
        forceEnable !== undefined
          ? forceEnable
          : preset !== "original_pink" || Boolean(bgImageUrl) || Boolean(customCss.trim());
      return Object.assign(loadSettings(), {
        themeEnabled: enabled,
        preset,
        accentMode,
        bgImageUrl,
        bgOpacity: Number(elBgOp.value),
        bgBlur: Number(elBgBlur.value),
        customCss,
      });
    }

    syncInputs(settings);

    const elBgUrlError = document.getElementById("kp-bg-url-error");
    const validateBgUrlInput = () => {
      const rawBg = elBgUrl.value.trim();
      const valid = !rawBg || sanitizeBgUrl(rawBg) !== null;
      if (elBgUrlError) {
        if (valid) {
          elBgUrlError.style.display = "none";
          elBgUrlError.textContent = "";
        } else {
          elBgUrlError.style.display = "block";
          elBgUrlError.textContent = extensionText("bgUrlInvalid");
        }
      }
      elBgUrl.setAttribute("aria-invalid", valid ? "false" : "true");
      return valid;
    };

    const liveUpdate = (forceEnable) => {
      if (!validateBgUrlInput()) return false;
      const s = readInputs(forceEnable);
      elOpVal.textContent = String(s.bgOpacity);
      elBlurVal.textContent = String(s.bgBlur);
      if (!saveSettings(s)) return false;
      applyTheme(s);
      updateThemeBadge(s);
      return true;
    };

    document.getElementById("kp-css-reset").onclick = () => { elCss.value = ""; liveUpdate(); };
    [elPreset, elBgUrl, elBgOp, elBgBlur, elCss].forEach((el) => el.addEventListener("input", () => liveUpdate()));
    elPreset.addEventListener("change", () => liveUpdate());
    tgTheme.addEventListener("change", () => liveUpdate(tgTheme.checked));
    document.getElementById("kp-theme-save").onclick = () => {
      if (!validateBgUrlInput()) {
        showKpToast(extensionText("bgUrlInvalid"), "error");
        return;
      }
      if (!liveUpdate()) return;
      if (!modalEl.classList.contains("kp-embedded")) closePlusViews();
    };
    document.getElementById("kp-theme-reset").onclick = () => {
      const { onboardingDone, uiLang } = loadSettings();
      const def = { ...DEFAULT_SETTINGS, onboardingDone, uiLang };
      if (!saveSettings(def)) return;
      syncInputs(def);
      applyTheme(def);
    };
    return syncInputs;
  }
