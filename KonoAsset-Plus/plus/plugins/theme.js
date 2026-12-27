  const themeLayers = new Map();
  const themeKeys = [
    "--kap-plugin-accent",
    "--kap-plugin-border",
    "--kap-plugin-text",
    "--kap-plugin-sidebar-bg",
    "--kap-plugin-sidebar-text",
    "--kap-plugin-sidebar-accent",
    "--kap-plugin-bg",
    "--kap-plugin-card-bg",
    "--kap-plugin-fg",
    "--kap-plugin-muted-fg",
  ];
  const PLUGIN_FONT_PRESETS = Object.freeze({
    default: "",
    yugothic: '"Yu Gothic UI", "Yu Gothic", "Hiragino Kaku Gothic ProN", sans-serif',
    meiryo: '"Meiryo UI", "Meiryo", "Hiragino Sans", sans-serif',
    bizud: '"BIZ UDPGothic", "BIZ UDGothic", "Yu Gothic UI", sans-serif',
    yumincho: '"Yu Mincho", "Hiragino Mincho ProN", "MS PMincho", serif',
    rounded: '"Hiragino Maru Gothic ProN", "HGMaruGothicMPRO", "Yu Gothic UI", rounded, sans-serif',
    mono: '"Cascadia Mono", "Consolas", "BIZ UDGothic", monospace',
  });
  const PLUGIN_MEDIA_SLOT_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
  const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;

  let _pluginBgCacheKey = "";
  let _pluginBgObjectUrl = "";
  let _pluginBgMediaKind = "";
  let _pluginBgRequestSeq = 0;
  let _pluginFontCacheKey = "";
  let _pluginFontFace = null;
  let _pluginFontFamily = "";
  let _pluginFontRequestSeq = 0;
  let _pluginVideoVisBound = false;

  function _clampNum(val, min, max, fallback) {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  function _clearPluginBgLayer() {
    const layer = document.getElementById("kap-plugin-bg-layer");
    if (layer) {
      const vid = layer.querySelector("video");
      if (vid) {
        try { vid.pause(); vid.removeAttribute("src"); vid.load(); } catch {}
      }
      layer.remove();
    }
    if (_pluginBgObjectUrl) {
      try { URL.revokeObjectURL(_pluginBgObjectUrl); } catch {}
      _pluginBgObjectUrl = "";
    }
    _pluginBgCacheKey = "";
    _pluginBgMediaKind = "";
  }

  function _clearPluginCustomFont() {
    if (_pluginFontFace && document.fonts) {
      try { document.fonts.delete(_pluginFontFace); } catch {}
    }
    _pluginFontFace = null;
    _pluginFontFamily = "";
    _pluginFontCacheKey = "";
  }

  function _ensurePluginBgContainer() {
    let layer = document.getElementById("kap-plugin-bg-layer");
    if (!layer) {
      layer = document.createElement("div");
      layer.id = "kap-plugin-bg-layer";
      layer.setAttribute("aria-hidden", "true");
      layer.style.cssText =
        "position:fixed;inset:0;z-index:0;pointer-events:none;overflow:hidden;";
      const overlay = document.createElement("div");
      overlay.id = "kap-plugin-bg-overlay";
      overlay.style.cssText = "position:absolute;inset:0;pointer-events:none;";
      layer.appendChild(overlay);
      document.body.prepend(layer);
    }
    return layer;
  }

  function _applyPluginBgStyle(cfg) {
    const layer = document.getElementById("kap-plugin-bg-layer");
    if (!layer) return;
    const mediaEl = layer.querySelector("[data-kap-bg-media]");
    const overlay = document.getElementById("kap-plugin-bg-overlay");
    const fit = cfg.bgFit || "cover";
    const opacity = _clampNum(cfg.bgOpacity, 0, 1, 0.35);
    const blur = _clampNum(cfg.bgBlur, 0, 24, 0);
    const brightness = _clampNum(cfg.bgBrightness, 0.3, 1.6, 1.0);
    const saturation = _clampNum(cfg.bgSaturation, 0, 2.0, 1.0);
    const rate = _clampNum(cfg.bgPlaybackRate, 0.25, 2.0, 1.0);
    const scale = blur > 0 ? 1 + Math.min(0.12, blur * 0.005) : 1;
    if (mediaEl) {
      mediaEl.style.objectFit = fit;
      mediaEl.style.opacity = String(opacity);
      mediaEl.style.filter = `blur(${blur}px) brightness(${brightness}) saturate(${saturation})`;
      mediaEl.style.transform = scale > 1 ? `scale(${scale.toFixed(3)})` : "none";
      if (mediaEl.tagName === "VIDEO") {
        try { mediaEl.playbackRate = rate; } catch {}
      }
    }
    if (overlay) {
      const ovColor = cfg.bgOverlayColor && HEX_COLOR_RE.test(cfg.bgOverlayColor)
        ? cfg.bgOverlayColor
        : "#000000";
      const ovOpacity = _clampNum(cfg.bgOverlayOpacity, 0, 0.85, 0);
      overlay.style.backgroundColor = ovColor;
      overlay.style.opacity = String(ovOpacity);
    }
  }

  function _bindPluginVideoVisibility() {
    if (_pluginVideoVisBound) return;
    _pluginVideoVisBound = true;
    document.addEventListener("visibilitychange", () => {
      const vid = document.querySelector("#kap-plugin-bg-layer video");
      if (!vid) return;
      if (document.hidden) {
        try { vid.pause(); } catch {}
      } else {
        try { vid.play().catch(() => {}); } catch {}
      }
    });
  }

  async function _syncPluginBgMedia(cfg) {
    const mode = cfg.bgMode || "none";
    const pid = cfg._pid || "";
    const slot = cfg.bgSlot || "";
    if (mode === "none" || !pid || !slot) {
      _clearPluginBgLayer();
      return;
    }
    const ver = String(cfg.bgVersion || 0);
    const cacheKey = `${pid}|${slot}|${mode}|${ver}`;
    if (_pluginBgCacheKey === cacheKey && document.getElementById("kap-plugin-bg-layer")) {
      _applyPluginBgStyle(cfg);
      return;
    }
    const reqSeq = ++_pluginBgRequestSeq;
    try {
      const res = await _bridgeFetch(
        `${BRIDGE_URL}/api/plugins/${encodeURIComponent(pid)}/media/${encodeURIComponent(slot)}`
      );
      if (reqSeq !== _pluginBgRequestSeq) return;
      if (!res.ok) {
        _clearPluginBgLayer();
        return;
      }
      const blob = await res.blob();
      if (reqSeq !== _pluginBgRequestSeq) return;
      const mime = (blob.type || res.headers.get("Content-Type") || "").toLowerCase();
      const isVideo = mode === "video" || mime.startsWith("video/");
      const objectUrl = URL.createObjectURL(blob);

      const layer = _ensurePluginBgContainer();
      const prev = layer.querySelector("[data-kap-bg-media]");
      if (prev) {
        if (prev.tagName === "VIDEO") {
          try { prev.pause(); prev.removeAttribute("src"); prev.load(); } catch {}
        }
        prev.remove();
      }
      if (_pluginBgObjectUrl) {
        try { URL.revokeObjectURL(_pluginBgObjectUrl); } catch {}
      }
      _pluginBgObjectUrl = objectUrl;
      _pluginBgCacheKey = cacheKey;
      _pluginBgMediaKind = isVideo ? "video" : "image";

      const el = document.createElement(isVideo ? "video" : "img");
      el.setAttribute("data-kap-bg-media", _pluginBgMediaKind);
      el.style.cssText =
        "position:absolute;inset:0;width:100%;height:100%;pointer-events:none;transition:opacity 0.2s,filter 0.15s;";
      if (isVideo) {
        el.muted = true;
        el.defaultMuted = true;
        el.loop = true;
        el.autoplay = true;
        el.playsInline = true;
        el.src = objectUrl;
        _bindPluginVideoVisibility();
      } else {
        el.alt = "";
        el.decoding = "async";
        el.onerror = () => {
          // Fallback to data: URL if an older Tauri CSP blocks blob: in img-src
          if (el.dataset.kapDataFallback || blob.size > 15 * 1024 * 1024) return;
          el.dataset.kapDataFallback = "1";
          const reader = new FileReader();
          reader.onload = () => {
            if (typeof reader.result === "string") el.src = reader.result;
          };
          reader.readAsDataURL(blob);
        };
        el.src = objectUrl;
      }
      const overlay = document.getElementById("kap-plugin-bg-overlay");
      if (overlay) layer.insertBefore(el, overlay);
      else layer.appendChild(el);
      _applyPluginBgStyle(cfg);
      if (isVideo) {
        el.play().catch(() => {});
      }
    } catch {
      if (reqSeq === _pluginBgRequestSeq) _clearPluginBgLayer();
    }
  }

  async function _syncPluginCustomFont(cfg) {
    const pid = cfg._pid || "";
    const slot = cfg.customFontSlot || "";
    if (cfg.fontPreset !== "custom" || !pid || !slot || typeof FontFace === "undefined") {
      _clearPluginCustomFont();
      return "";
    }
    const ver = String(cfg.customFontVersion || 0);
    const cacheKey = `${pid}|${slot}|${ver}`;
    if (_pluginFontCacheKey === cacheKey && _pluginFontFamily) {
      return _pluginFontFamily;
    }
    const reqSeq = ++_pluginFontRequestSeq;
    try {
      const res = await _bridgeFetch(
        `${BRIDGE_URL}/api/plugins/${encodeURIComponent(pid)}/media/${encodeURIComponent(slot)}`
      );
      if (reqSeq !== _pluginFontRequestSeq) return _pluginFontFamily;
      if (!res.ok) {
        _clearPluginCustomFont();
        return "";
      }
      const buf = await res.arrayBuffer();
      if (reqSeq !== _pluginFontRequestSeq) return _pluginFontFamily;
      const safeVer = ver.replace(/[^0-9a-z]/gi, "").slice(-10) || "1";
      const family = `KapCustomFont_${safeVer}`;
      const face = new FontFace(family, buf);
      await face.load();
      if (reqSeq !== _pluginFontRequestSeq) return _pluginFontFamily;
      _clearPluginCustomFont();
      document.fonts.add(face);
      _pluginFontFace = face;
      _pluginFontFamily = family;
      _pluginFontCacheKey = cacheKey;
      return family;
    } catch {
      if (reqSeq === _pluginFontRequestSeq) _clearPluginCustomFont();
      return "";
    }
  }

  function _buildPluginThemeCss(merged, customFontFamily) {
    const rootRules = [];
    const extraCss = [];

    for (const k of themeKeys) {
      if (merged[k]) rootRules.push(`${k}:${merged[k]}`);
    }
    if (merged["--kap-plugin-accent"]) {
      rootRules.push(`--primary:${merged["--kap-plugin-accent"]} !important`);
      rootRules.push(`--ring:${merged["--kap-plugin-accent"]} !important`);
      rootRules.push(`--sidebar-ring:${merged["--kap-plugin-accent"]} !important`);
      rootRules.push(`--kap-accent:${merged["--kap-plugin-accent"]} !important`);
    }
    if (merged["--kap-plugin-text"]) {
      rootRules.push(`--primary-foreground:${merged["--kap-plugin-text"]} !important`);
    }
    if (merged["--kap-plugin-border"]) {
      rootRules.push(`--border:${merged["--kap-plugin-border"]} !important`);
      rootRules.push(`--sidebar-border:${merged["--kap-plugin-border"]} !important`);
    }
    if (merged["--kap-plugin-sidebar-bg"]) {
      rootRules.push(`--sidebar:${merged["--kap-plugin-sidebar-bg"]} !important`);
      rootRules.push(`--sidebar-background:${merged["--kap-plugin-sidebar-bg"]} !important`);
    }
    if (merged["--kap-plugin-sidebar-text"]) {
      rootRules.push(`--sidebar-foreground:${merged["--kap-plugin-sidebar-text"]} !important`);
    }
    if (merged["--kap-plugin-sidebar-accent"]) {
      rootRules.push(`--sidebar-accent:${merged["--kap-plugin-sidebar-accent"]} !important`);
    }
    if (merged["--kap-plugin-bg"]) {
      rootRules.push(`--background:${merged["--kap-plugin-bg"]} !important`);
    }
    if (merged["--kap-plugin-card-bg"]) {
      rootRules.push(`--card:${merged["--kap-plugin-card-bg"]} !important`);
      rootRules.push(`--popover:${merged["--kap-plugin-card-bg"]} !important`);
    }
    if (merged["--kap-plugin-fg"]) {
      rootRules.push(`--foreground:${merged["--kap-plugin-fg"]} !important`);
      rootRules.push(`--card-foreground:${merged["--kap-plugin-fg"]} !important`);
      rootRules.push(`--popover-foreground:${merged["--kap-plugin-fg"]} !important`);
    }
    if (merged["--kap-plugin-muted-fg"]) {
      rootRules.push(`--muted-foreground:${merged["--kap-plugin-muted-fg"]} !important`);
    }

    if (typeof merged.radius === "number") {
      rootRules.push(`--radius:${merged.radius}px !important`);
      extraCss.push(
        `.kp-card, .kp-btn, [class*="rounded-lg"], [class*="rounded-md"], [class*="rounded-xl"] { border-radius: ${merged.radius}px !important; }`
      );
    }

    if (rootRules.length) {
      extraCss.push(`:root, .dark, .light { ${rootRules.join("; ")}; }`);
    }

    const hasBg = merged.bgMode && merged.bgMode !== "none" && merged.bgSlot;
    const surfOp = typeof merged.surfaceOpacity === "number" ? merged.surfaceOpacity : 1;
    const sideOp = typeof merged.sidebarOpacity === "number" ? merged.sidebarOpacity : surfOp;
    const glassBlur = typeof merged.glassBlur === "number" ? merged.glassBlur : 0;
    const tint = merged.surfaceTint && HEX_COLOR_RE.test(merged.surfaceTint) ? merged.surfaceTint : "";
    const mainBgColor = merged["--kap-plugin-bg"] || "";
    const cardBgColor = merged["--kap-plugin-card-bg"] || "";
    const sidebarBgColor = merged["--kap-plugin-sidebar-bg"] || "";
    const sidebarTextColor = merged["--kap-plugin-sidebar-text"] || "";
    const fgColor = merged["--kap-plugin-fg"] || "";
    const mutedFgColor = merged["--kap-plugin-muted-fg"] || "";

    if (mainBgColor && !hasBg) {
      extraCss.push(
        `html, body, #root, #root .bg-background { background-color: ${mainBgColor} !important; }`
      );
    }
    if (fgColor) {
      extraCss.push(
        `body, #root, .kp-card, .kp-drawer { color: ${fgColor} !important; }`
      );
    }
    if (mutedFgColor) {
      extraCss.push(
        `.text-muted-foreground, .kp-setting-desc, .otp-muted { color: ${mutedFgColor} !important; }`
      );
    }
    if (sidebarTextColor) {
      extraCss.push(
        `aside, [data-sidebar], .bg-sidebar, aside button:not(.bg-primary):not(.kp-nav-active), [data-sidebar] button:not(.bg-primary):not(.kp-nav-active), .bg-sidebar button:not(.bg-primary):not(.kp-nav-active), aside a, [data-sidebar] a { color: ${sidebarTextColor} !important; }`
      );
    }

    if (hasBg) {
      const mainPct = Math.round(_clampNum(surfOp, 0.1, 1, 0.82) * 100);
      const rootAlpha = Math.max(0, Math.min(88, Math.round(mainPct * 0.72)));
      const bgBase = tint || mainBgColor || "var(--background, #ffffff)";
      extraCss.push(
        `html, body { background-color: transparent !important; }`,
        `#root { position: relative; z-index: 1; min-height: 100vh; background-color: color-mix(in srgb, ${bgBase} ${rootAlpha}%, transparent) !important; }`,
        `#root .bg-background { background-color: color-mix(in srgb, ${bgBase} ${rootAlpha}%, transparent) !important; }`
      );
    }

    if (surfOp < 0.999 || glassBlur > 0 || tint || cardBgColor || sidebarBgColor) {
      const cardPct = Math.round(_clampNum(surfOp, 0.15, 1, 1) * 100);
      const sidePct = Math.round(_clampNum(sideOp, 0.15, 1, 1) * 100);
      const blurRule = glassBlur > 0
        ? `backdrop-filter: blur(${glassBlur}px) saturate(1.15) !important; -webkit-backdrop-filter: blur(${glassBlur}px) saturate(1.15) !important;`
        : "";
      const cardBase = cardBgColor || tint || "var(--card, #ffffff)";
      const sideBase = sidebarBgColor || tint || "var(--sidebar, var(--card, #ffffff))";
      const cardColor = cardPct < 100
        ? `color-mix(in srgb, ${cardBase} ${cardPct}%, transparent)`
        : cardBase;
      const sideColor = sidePct < 100
        ? `color-mix(in srgb, ${sideBase} ${sidePct}%, transparent)`
        : sideBase;
      if (surfOp < 0.999 || glassBlur > 0 || tint || cardBgColor) {
        extraCss.push(
          `.bg-card, [data-slot="card"], .kp-card, [role="dialog"]:not(#kap-tutorial-modal):not(#kap-tut-card), .bg-popover { background-color: ${cardColor} !important; ${blurRule} }`
        );
      }
      if (surfOp < 0.999 || glassBlur > 0 || tint || sidebarBgColor) {
        extraCss.push(
          `aside, [data-sidebar], .bg-sidebar { background-color: ${sideColor} !important; ${blurRule} }`
        );
      }
    }

    let fontStack = "";
    if (merged.fontPreset === "custom" && customFontFamily) {
      fontStack = `"${customFontFamily}", system-ui, -apple-system, sans-serif`;
    } else if (merged.fontPreset && PLUGIN_FONT_PRESETS[merged.fontPreset]) {
      fontStack = PLUGIN_FONT_PRESETS[merged.fontPreset];
    }
    if (fontStack) {
      extraCss.push(
        `:root { --kap-plugin-font: ${fontStack}; }`,
        `body, #root, #root button, #root input, #root select, #root textarea, #root p, #root span, #root a, #root h1, #root h2, #root h3, #root h4, #root label, #root div { font-family: ${fontStack} !important; }`,
        `code, pre, kbd, samp { font-family: "Cascadia Mono", "Consolas", monospace !important; }`
      );
    }

    if (typeof merged.fontScale === "number" && Math.abs(merged.fontScale - 1) > 0.005) {
      extraCss.push(`html { font-size: ${(16 * merged.fontScale).toFixed(2)}px !important; }`);
    }
    if (typeof merged.letterSpacing === "number" && Math.abs(merged.letterSpacing) > 0.001) {
      extraCss.push(`body, #root { letter-spacing: ${merged.letterSpacing.toFixed(3)}em !important; }`);
    }

    return extraCss.join("\n");
  }

  async function renderPluginTheme() {
    const merged = Object.assign({}, ...themeLayers.values());
    const style = ensureStyleEl("kap-plugin-colors");
    if (!Object.keys(merged).length) {
      style.textContent = "";
      _clearPluginBgLayer();
      _clearPluginCustomFont();
      return;
    }
    // Apply colors / layout immediately so sliders stay responsive
    style.textContent = _buildPluginThemeCss(merged, _pluginFontFamily);
    const [, loadedFont] = await Promise.all([
      _syncPluginBgMedia(merged),
      _syncPluginCustomFont(merged),
    ]);
    // Re-apply CSS after async font load (and verify layer wasn't cleared while awaiting)
    const latest = Object.assign({}, ...themeLayers.values());
    if (!Object.keys(latest).length) {
      style.textContent = "";
      _clearPluginBgLayer();
      _clearPluginCustomFont();
      return;
    }
    style.textContent = _buildPluginThemeCss(latest, loadedFont || _pluginFontFamily);
    document.documentElement.dataset.kapPluginThemeRev = String(Date.now());
  }

  function _validateThemePayload(pid, values) {
    if (!values || typeof values !== "object" || Array.isArray(values)) {
      throw new Error("Theme values must be an object");
    }
    const safe = {};
    let hasAny = false;
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined || value === null || value === "") {
        continue;
      }
      if (themeKeys.includes(key)) {
        if (typeof value !== "string" || !HEX_COLOR_RE.test(value)) {
          throw new Error("Invalid theme color");
        }
        safe[key] = value;
        hasAny = true;
      } else if (key === "bgOverlayColor" || key === "surfaceTint") {
        if (typeof value !== "string" || !HEX_COLOR_RE.test(value)) {
          throw new Error(`Invalid color for ${key}`);
        }
        safe[key] = value;
        hasAny = true;
      } else if (key === "bgMode") {
        if (!["none", "image", "video"].includes(value)) {
          throw new Error("Invalid bgMode");
        }
        safe.bgMode = value;
        hasAny = true;
      } else if (key === "bgSlot" || key === "customFontSlot") {
        if (typeof value !== "string" || !PLUGIN_MEDIA_SLOT_RE.test(value)) {
          throw new Error(`Invalid media slot for ${key}`);
        }
        safe[key] = value;
        hasAny = true;
      } else if (key === "bgVersion" || key === "customFontVersion") {
        const num = Number(value);
        if (!Number.isFinite(num) || num < 0) throw new Error(`Invalid ${key}`);
        safe[key] = Math.floor(num);
        hasAny = true;
      } else if (key === "bgFit") {
        if (!["cover", "contain", "fill"].includes(value)) throw new Error("Invalid bgFit");
        safe.bgFit = value;
        hasAny = true;
      } else if (key === "bgOpacity") {
        safe.bgOpacity = _clampNum(value, 0, 1, 0.35);
        hasAny = true;
      } else if (key === "bgBlur") {
        safe.bgBlur = _clampNum(value, 0, 24, 0);
        hasAny = true;
      } else if (key === "bgBrightness") {
        safe.bgBrightness = _clampNum(value, 0.3, 1.6, 1.0);
        hasAny = true;
      } else if (key === "bgSaturation") {
        safe.bgSaturation = _clampNum(value, 0, 2.0, 1.0);
        hasAny = true;
      } else if (key === "bgPlaybackRate") {
        safe.bgPlaybackRate = _clampNum(value, 0.25, 2.0, 1.0);
        hasAny = true;
      } else if (key === "bgOverlayOpacity") {
        safe.bgOverlayOpacity = _clampNum(value, 0, 0.85, 0);
        hasAny = true;
      } else if (key === "surfaceOpacity") {
        safe.surfaceOpacity = _clampNum(value, 0.15, 1, 1);
        hasAny = true;
      } else if (key === "sidebarOpacity") {
        safe.sidebarOpacity = _clampNum(value, 0.15, 1, 1);
        hasAny = true;
      } else if (key === "glassBlur") {
        safe.glassBlur = _clampNum(value, 0, 24, 0);
        hasAny = true;
      } else if (key === "radius") {
        safe.radius = _clampNum(value, 0, 24, 8);
        hasAny = true;
      } else if (key === "fontPreset") {
        if (typeof value !== "string" || !(value === "custom" || Object.prototype.hasOwnProperty.call(PLUGIN_FONT_PRESETS, value))) {
          throw new Error("Invalid fontPreset");
        }
        safe.fontPreset = value;
        hasAny = true;
      } else if (key === "fontScale") {
        safe.fontScale = _clampNum(value, 0.85, 1.25, 1);
        hasAny = true;
      } else if (key === "letterSpacing") {
        safe.letterSpacing = _clampNum(value, -0.02, 0.12, 0);
        hasAny = true;
      } else {
        throw new Error(`Invalid theme key: ${key}`);
      }
    }
    if (hasAny) safe._pid = pid;
    return safe;
  }
