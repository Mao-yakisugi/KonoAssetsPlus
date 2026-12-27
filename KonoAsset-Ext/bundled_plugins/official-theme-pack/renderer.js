(function (api) {
  if (!api || !api.id) return;

  const LEGACY_KEY = "selected_preset";
  const STATE_KEY = "theme_studio_v2";
  const BG_SLOT = "bg_media";
  const FONT_SLOT = "custom_font";
  const OTP_I18N = {
    overlayColor: {
      ja: "オーバーレイ色",
      en: "Overlay color",
      ko: "오버레이 색상",
      "zh-CN": "叠加层颜色",
      "zh-TW": "疊加層顏色",
    },
  };
  function otpText(key) {
    let lang = "ja";
    try {
      lang = (api.i18n && typeof api.i18n.getLang === "function" && api.i18n.getLang()) || "ja";
    } catch {}
    const dict = OTP_I18N[key];
    if (!dict) return key;
    return dict[lang] || dict.ja;
  }

  const COLOR_PRESETS = [
    { id: "reset", label: "本体既定", accent: "", border: "", text: "" },
    { id: "sky", label: "スカイブルー", accent: "#0284c7", border: "#7dd3fc", text: "#ffffff" },
    { id: "mint", label: "ミントグリーン", accent: "#059669", border: "#6ee7b7", text: "#ffffff" },
    { id: "lavender", label: "ラベンダー", accent: "#7c3aed", border: "#c4b5fd", text: "#ffffff" },
    { id: "amber", label: "アンバー", accent: "#d97706", border: "#fcd34d", text: "#ffffff" },
    { id: "rose", label: "ローズ", accent: "#e11d48", border: "#fda4af", text: "#ffffff" },
  ];

  const GLASS_PRESETS = [
    { id: "solid", label: "くっきり不透明", surfaceOpacity: 1.0, sidebarOpacity: 1.0, glassBlur: 0, radius: 8 },
    { id: "soft_glass", label: "ふんわりすりガラス", surfaceOpacity: 0.82, sidebarOpacity: 0.78, glassBlur: 10, radius: 12 },
    { id: "clear_glass", label: "クリア透過", surfaceOpacity: 0.62, sidebarOpacity: 0.56, glassBlur: 16, radius: 16 },
  ];

  const FONT_PRESETS = [
    { id: "default", label: "本体標準フォント" },
    { id: "yugothic", label: "游ゴシック（モダン）" },
    { id: "meiryo", label: "メイリオ（くっきり）" },
    { id: "bizud", label: "BIZ UDPゴシック（高視認）" },
    { id: "yumincho", label: "游明朝（明朝体）" },
    { id: "rounded", label: "丸ゴシック系（やわらか）" },
    { id: "mono", label: "等幅フォント（コード風）" },
    { id: "custom", label: "カスタムフォント（手持ちファイル）" },
  ];

  function defaultState() {
    return {
      presetId: "reset",
      accent: "",
      border: "",
      text: "",
      bgMode: "none",
      bgVersion: 0,
      bgFit: "cover",
      bgOpacity: 0.45,
      bgBlur: 0,
      bgBrightness: 1.0,
      bgSaturation: 1.0,
      bgPlaybackRate: 1.0,
      bgOverlayColor: "#000000",
      bgOverlayOpacity: 0.15,
      surfaceOpacity: 1.0,
      sidebarOpacity: 1.0,
      glassBlur: 0,
      surfaceTint: "",
      radius: 8,
      fontPreset: "default",
      customFontVersion: 0,
      fontScale: 1.0,
      letterSpacing: 0,
    };
  }

  let state = defaultState();
  let mediaMap = {};
  let saveTimer = null;

  function isDefaultVisual(st) {
    return (
      !st.accent &&
      !st.border &&
      !st.text &&
      st.bgMode === "none" &&
      st.surfaceOpacity >= 0.999 &&
      st.sidebarOpacity >= 0.999 &&
      st.glassBlur === 0 &&
      !st.surfaceTint &&
      st.radius === 8 &&
      st.fontPreset === "default" &&
      Math.abs(st.fontScale - 1.0) < 0.005 &&
      Math.abs(st.letterSpacing) < 0.001
    );
  }

  function buildThemePayload(st) {
    if (isDefaultVisual(st)) return {};
    const payload = {};
    if (st.accent) payload["--kap-plugin-accent"] = st.accent;
    if (st.border) payload["--kap-plugin-border"] = st.border;
    if (st.text) payload["--kap-plugin-text"] = st.text;

    if (st.bgMode !== "none" && mediaMap[BG_SLOT]) {
      payload.bgMode = st.bgMode;
      payload.bgSlot = BG_SLOT;
      payload.bgVersion = st.bgVersion || mediaMap[BG_SLOT].updatedAt || 1;
      payload.bgFit = st.bgFit;
      payload.bgOpacity = st.bgOpacity;
      payload.bgBlur = st.bgBlur;
      payload.bgBrightness = st.bgBrightness;
      payload.bgSaturation = st.bgSaturation;
      payload.bgPlaybackRate = st.bgPlaybackRate;
      payload.bgOverlayColor = st.bgOverlayColor || "#000000";
      payload.bgOverlayOpacity = st.bgOverlayOpacity;
    } else {
      payload.bgMode = "none";
    }

    payload.surfaceOpacity = st.surfaceOpacity;
    payload.sidebarOpacity = st.sidebarOpacity;
    payload.glassBlur = st.glassBlur;
    if (st.surfaceTint) payload.surfaceTint = st.surfaceTint;
    payload.radius = st.radius;

    if (st.fontPreset === "custom" && mediaMap[FONT_SLOT]) {
      payload.fontPreset = "custom";
      payload.customFontSlot = FONT_SLOT;
      payload.customFontVersion = st.customFontVersion || mediaMap[FONT_SLOT].updatedAt || 1;
    } else {
      payload.fontPreset = st.fontPreset === "custom" ? "default" : st.fontPreset;
    }
    payload.fontScale = st.fontScale;
    payload.letterSpacing = st.letterSpacing;
    return payload;
  }

  async function applyState(immediateSave) {
    await api.theme.set(buildThemePayload(state));
    if (immediateSave) {
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
      await api.storage.set(STATE_KEY, state);
    } else {
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        saveTimer = null;
        api.storage.set(STATE_KEY, state).catch(() => {});
      }, 220);
    }
  }

  function formatBytes(n) {
    const num = Number(n || 0);
    if (num >= 1024 * 1024) return `${(num / (1024 * 1024)).toFixed(1)} MiB`;
    if (num >= 1024) return `${Math.round(num / 1024)} KB`;
    return `${num} B`;
  }

  const STRING_STATE_KEYS = [
    "presetId",
    "accent",
    "border",
    "text",
    "bgMode",
    "bgFit",
    "bgOverlayColor",
    "surfaceTint",
    "fontPreset",
  ];

  const NUMBER_STATE_KEYS = [
    "bgVersion",
    "bgOpacity",
    "bgBlur",
    "bgBrightness",
    "bgSaturation",
    "bgPlaybackRate",
    "bgOverlayOpacity",
    "surfaceOpacity",
    "sidebarOpacity",
    "glassBlur",
    "radius",
    "customFontVersion",
    "fontScale",
    "letterSpacing",
  ];

  const ALLOWED_BG_MODES = new Set(["none", "image", "video"]);
  const ALLOWED_BG_FITS = new Set(["cover", "contain", "fill"]);
  const ALLOWED_FONT_PRESETS = new Set(FONT_PRESETS.map((p) => p.id));

  function sanitizeSavedState(saved) {
    const out = defaultState();
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) return out;
    const has = (k) => Object.prototype.hasOwnProperty.call(saved, k);
    for (const key of STRING_STATE_KEYS) {
      if (!has(key)) continue;
      const val = saved[key];
      if (typeof val !== "string") continue;
      if (key === "bgMode" && !ALLOWED_BG_MODES.has(val)) continue;
      if (key === "bgFit" && !ALLOWED_BG_FITS.has(val)) continue;
      if (key === "fontPreset" && !ALLOWED_FONT_PRESETS.has(val)) continue;
      out[key] = val;
    }
    for (const key of NUMBER_STATE_KEYS) {
      if (!has(key)) continue;
      const val = saved[key];
      if (typeof val === "number" && Number.isFinite(val)) {
        out[key] = val;
      }
    }
    return out;
  }

  async function loadInitialState() {
    try {
      mediaMap = (await api.theme.listMedia()) || {};
    } catch {
      mediaMap = {};
    }
    try {
      const saved = await api.storage.get(STATE_KEY);
      if (saved && typeof saved === "object" && !Array.isArray(saved)) {
        state = sanitizeSavedState(saved);
      } else {
        const legacy = await api.storage.get(LEGACY_KEY);
        const p = COLOR_PRESETS.find((x) => x.id === legacy);
        if (p && p.accent) {
          state = sanitizeSavedState({
            presetId: p.id,
            accent: p.accent,
            border: p.border,
            text: p.text,
          });
        }
      }
      if (state.bgMode !== "none" && !mediaMap[BG_SLOT]) {
        state.bgMode = "none";
      }
      if (state.fontPreset === "custom" && !mediaMap[FONT_SLOT]) {
        state.fontPreset = "default";
      }
      await api.theme.set(buildThemePayload(state));
    } catch (_) {}
  }

  const initPromise = loadInitialState();

  function makeSlider(opts) {
    const field = document.createElement("div");
    field.className = "otp-field";
    const head = document.createElement("div");
    head.className = "otp-field-head";
    const label = document.createElement("span");
    label.textContent = opts.label;
    const valEl = document.createElement("span");
    valEl.className = "otp-val";
    valEl.textContent = opts.format(opts.value);
    head.append(label, valEl);

    const input = document.createElement("input");
    input.type = "range";
    input.className = "otp-range";
    input.min = String(opts.min);
    input.max = String(opts.max);
    input.step = String(opts.step);
    input.value = String(opts.value);
    if (opts.id) input.id = opts.id;
    input.addEventListener("input", () => {
      const v = Number(input.value);
      valEl.textContent = opts.format(v);
      opts.onChange(v);
    });
    field.append(head, input);
    return { field, input, valEl };
  }

  api.ui.registerSettingsPanel({
    id: "theme-pack-panel",
    title: "カスタムテーマスタジオ",
    async render(container) {
      await initPromise;
      try {
        mediaMap = (await api.theme.listMedia()) || {};
      } catch {}

      function draw() {
        const wrap = document.createElement("div");
        wrap.className = "otp-wrap";

        // Header
        const header = document.createElement("div");
        header.className = "otp-header";
        const titleBox = document.createElement("div");
        const h2 = document.createElement("h2");
        h2.className = "otp-title";
        h2.textContent = "カスタムテーマスタジオ";
        const sub = document.createElement("div");
        sub.className = "otp-muted";
        sub.textContent = "配色・静止画/GIF/動画背景・すりガラス透過・角丸・手持ちフォントをリアルタイムにカスタマイズします。";
        titleBox.append(h2, sub);

        const resetBtn = document.createElement("button");
        resetBtn.type = "button";
        resetBtn.className = "otp-btn danger";
        resetBtn.id = "otp-reset-all";
        resetBtn.textContent = "本体既定へ戻す";
        resetBtn.addEventListener("click", async () => {
          state = defaultState();
          await applyState(true);
          api.toast("テーマを本体既定へ戻しました", "info");
          draw();
        });
        header.append(titleBox, resetBtn);
        wrap.appendChild(header);

        // 1. Colors
        const colorCard = document.createElement("section");
        colorCard.className = "otp-card";
        const colorHead = document.createElement("div");
        colorHead.className = "otp-card-head";
        const colorTitle = document.createElement("h3");
        colorTitle.className = "otp-card-title";
        colorTitle.textContent = "1. カラープリセット・カスタム配色";
        colorHead.appendChild(colorTitle);
        colorCard.appendChild(colorHead);

        const grid = document.createElement("div");
        grid.className = "otp-grid";
        COLOR_PRESETS.forEach((p) => {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "otp-swatch" + (state.presetId === p.id ? " active" : "");
          if (state.presetId === p.id && p.accent) btn.style.borderColor = p.accent;
          const dot = document.createElement("span");
          dot.className = "otp-dot";
          dot.style.background = p.accent || "linear-gradient(135deg,#94a3b8,#cbd5e1)";
          const txt = document.createElement("span");
          txt.textContent = p.label;
          btn.append(dot, txt);
          btn.addEventListener("click", async () => {
            state.presetId = p.id;
            state.accent = p.accent;
            state.border = p.border;
            state.text = p.text;
            await applyState(true);
            api.toast(p.accent ? `配色「${p.label}」を適用しました` : "配色を本体既定へ戻しました", "ok");
            draw();
          });
          grid.appendChild(btn);
        });
        colorCard.appendChild(grid);

        const colorPickers = document.createElement("div");
        colorPickers.className = "otp-color-grid";
        [
          { key: "accent", label: "アクセント色", fallback: "#0284c7" },
          { key: "border", label: "枠線色", fallback: "#7dd3fc" },
          { key: "text", label: "ボタン文字色", fallback: "#ffffff" },
        ].forEach((item) => {
          const box = document.createElement("label");
          box.className = "otp-color-item";
          const lbl = document.createElement("span");
          lbl.textContent = item.label;
          const right = document.createElement("span");
          right.className = "otp-row";
          const picker = document.createElement("input");
          picker.type = "color";
          picker.value = state[item.key] || item.fallback;
          picker.addEventListener("input", () => {
            state.presetId = "custom";
            state[item.key] = picker.value;
            applyState(false).catch(() => {});
          });
          const clear = document.createElement("button");
          clear.type = "button";
          clear.className = "otp-btn";
          clear.style.height = "24px";
          clear.style.padding = "0 7px";
          clear.textContent = "解除";
          clear.addEventListener("click", async (e) => {
            e.preventDefault();
            state[item.key] = "";
            await applyState(true);
            draw();
          });
          right.append(picker, clear);
          box.append(lbl, right);
          colorPickers.appendChild(box);
        });
        colorCard.appendChild(colorPickers);
        wrap.appendChild(colorCard);

        // 2. Background Media (Image / GIF / Video)
        const bgCard = document.createElement("section");
        bgCard.className = "otp-card";
        const bgHead = document.createElement("div");
        bgHead.className = "otp-card-head";
        const bgTitle = document.createElement("h3");
        bgTitle.className = "otp-card-title";
        bgTitle.textContent = "2. 背景メディア（静止画・GIF・動画）";
        const bgHint = document.createElement("span");
        bgHint.className = "otp-muted";
        bgHint.textContent = "PNG / JPG / WebP / GIF（最大25 MiB）・MP4 / WebM（最大60 MiB・ミュート自動ループ）";
        bgHead.append(bgTitle, bgHint);
        bgCard.appendChild(bgHead);

        const bgInfo = mediaMap[BG_SLOT] || null;
        const bgBox = document.createElement("div");
        bgBox.className = "otp-media-box";

        const bgLeft = document.createElement("div");
        bgLeft.className = "otp-file-info";
        const bgBadge = document.createElement("span");
        if (bgInfo && state.bgMode !== "none") {
          bgBadge.className = "otp-badge";
          bgBadge.textContent = bgInfo.kind === "video" ? "動画" : (bgInfo.ext === ".gif" ? "GIF" : "画像");
        } else {
          bgBadge.className = "otp-badge neutral";
          bgBadge.textContent = "未設定";
        }
        const bgName = document.createElement("span");
        bgName.className = "otp-filename";
        bgName.id = "otp-bg-filename";
        bgName.textContent = bgInfo
          ? `${bgInfo.filename} (${formatBytes(bgInfo.size)})`
          : "背景メディアはまだ設定されていません";
        bgLeft.append(bgBadge, bgName);

        const bgActions = document.createElement("div");
        bgActions.className = "otp-actions";
        const bgInput = document.createElement("input");
        bgInput.type = "file";
        bgInput.id = "otp-bg-file";
        bgInput.className = "otp-hidden-input";
        bgInput.accept = ".png,.jpg,.jpeg,.webp,.gif,.mp4,.webm,image/*,video/mp4,video/webm";

        const bgPickBtn = document.createElement("button");
        bgPickBtn.type = "button";
        bgPickBtn.className = "otp-btn primary";
        bgPickBtn.textContent = bgInfo ? "ファイルを変更" : "画像 / GIF / 動画を選択";
        bgPickBtn.addEventListener("click", () => bgInput.click());

        bgInput.addEventListener("change", async () => {
          const file = bgInput.files && bgInput.files[0];
          bgInput.value = "";
          if (!file) return;
          bgPickBtn.disabled = true;
          bgPickBtn.textContent = "アップロード中...";
          try {
            const buf = await file.arrayBuffer();
            const res = await api.theme.uploadMedia(BG_SLOT, file.name, new Uint8Array(buf));
            mediaMap[BG_SLOT] = res;
            state.bgMode = res.kind === "video" ? "video" : "image";
            state.bgVersion = res.updatedAt || Date.now();
            if (state.surfaceOpacity >= 0.99) {
              state.surfaceOpacity = 0.84;
              state.sidebarOpacity = 0.8;
              state.glassBlur = 8;
            }
            await applyState(true);
            api.toast(`背景「${res.filename}」を適用しました`, "ok");
            draw();
          } catch (err) {
            api.toast(`読み込み失敗: ${err.message || err}`, "error");
            bgPickBtn.disabled = false;
            bgPickBtn.textContent = bgInfo ? "ファイルを変更" : "画像 / GIF / 動画を選択";
          }
        });
        bgActions.append(bgInput, bgPickBtn);

        if (bgInfo) {
          const toggleBgBtn = document.createElement("button");
          toggleBgBtn.type = "button";
          toggleBgBtn.className = "otp-btn";
          toggleBgBtn.textContent = state.bgMode === "none" ? "背景を表示" : "一時非表示";
          toggleBgBtn.addEventListener("click", async () => {
            state.bgMode = state.bgMode === "none" ? (bgInfo.kind === "video" ? "video" : "image") : "none";
            await applyState(true);
            draw();
          });

          const delBgBtn = document.createElement("button");
          delBgBtn.type = "button";
          delBgBtn.className = "otp-btn danger";
          delBgBtn.textContent = "削除";
          delBgBtn.addEventListener("click", async () => {
            await api.theme.deleteMedia(BG_SLOT);
            delete mediaMap[BG_SLOT];
            state.bgMode = "none";
            await applyState(true);
            api.toast("背景メディアを削除しました", "info");
            draw();
          });
          bgActions.append(toggleBgBtn, delBgBtn);
        }
        bgBox.append(bgLeft, bgActions);
        bgCard.appendChild(bgBox);

        const bgSliders = document.createElement("div");
        bgSliders.className = "otp-sliders";
        bgSliders.append(
          makeSlider({
            id: "otp-bg-opacity",
            label: "背景の不透明度",
            min: 0, max: 1, step: 0.02, value: state.bgOpacity,
            format: (v) => `${Math.round(v * 100)}%`,
            onChange: (v) => { state.bgOpacity = v; applyState(false).catch(() => {}); },
          }).field,
          makeSlider({
            id: "otp-bg-blur",
            label: "背景のぼかし",
            min: 0, max: 24, step: 1, value: state.bgBlur,
            format: (v) => `${v}px`,
            onChange: (v) => { state.bgBlur = v; applyState(false).catch(() => {}); },
          }).field,
          makeSlider({
            id: "otp-bg-brightness",
            label: "背景の明るさ",
            min: 0.3, max: 1.6, step: 0.05, value: state.bgBrightness,
            format: (v) => `${Math.round(v * 100)}%`,
            onChange: (v) => { state.bgBrightness = v; applyState(false).catch(() => {}); },
          }).field,
          makeSlider({
            id: "otp-bg-saturation",
            label: "背景の彩度",
            min: 0, max: 2.0, step: 0.05, value: state.bgSaturation,
            format: (v) => `${Math.round(v * 100)}%`,
            onChange: (v) => { state.bgSaturation = v; applyState(false).catch(() => {}); },
          }).field,
          makeSlider({
            id: "otp-bg-overlay",
            label: "文字視認用オーバーレイ",
            min: 0, max: 0.85, step: 0.02, value: state.bgOverlayOpacity,
            format: (v) => `${Math.round(v * 100)}%`,
            onChange: (v) => { state.bgOverlayOpacity = v; applyState(false).catch(() => {}); },
          }).field
        );
        if (bgInfo && bgInfo.kind === "video") {
          bgSliders.append(
            makeSlider({
              id: "otp-bg-rate",
              label: "動画の再生速度",
              min: 0.25, max: 2.0, step: 0.05, value: state.bgPlaybackRate,
              format: (v) => `${v.toFixed(2)}x`,
              onChange: (v) => { state.bgPlaybackRate = v; applyState(false).catch(() => {}); },
            }).field
          );
        }
        bgCard.appendChild(bgSliders);

        const bgExtraRow = document.createElement("div");
        bgExtraRow.className = "otp-row";
        const fitLabel = document.createElement("label");
        fitLabel.className = "otp-row";
        fitLabel.style.fontSize = "12px";
        fitLabel.textContent = "表示フィット:";
        const fitSelect = document.createElement("select");
        fitSelect.className = "otp-select";
        [
          { v: "cover", t: "画面いっぱい (cover)" },
          { v: "contain", t: "全体を表示 (contain)" },
          { v: "fill", t: "引き伸ばし (fill)" },
        ].forEach((o) => {
          const opt = document.createElement("option");
          opt.value = o.v;
          opt.textContent = o.t;
          if (state.bgFit === o.v) opt.selected = true;
          fitSelect.appendChild(opt);
        });
        fitSelect.addEventListener("change", () => {
          state.bgFit = fitSelect.value;
          applyState(true).catch(() => {});
        });
        fitLabel.appendChild(fitSelect);

        const ovColorLabel = document.createElement("label");
        ovColorLabel.className = "otp-color-item";
        const ovColorText = document.createElement("span");
        ovColorText.textContent = otpText("overlayColor");
        ovColorLabel.appendChild(ovColorText);
        if (api.i18n && typeof api.i18n.onLangChange === "function") {
          api.i18n.onLangChange(() => {
            ovColorText.textContent = otpText("overlayColor");
          });
        }
        const ovPicker = document.createElement("input");
        ovPicker.type = "color";
        ovPicker.value = state.bgOverlayColor || "#000000";
        ovPicker.addEventListener("input", () => {
          state.bgOverlayColor = ovPicker.value;
          applyState(false).catch(() => {});
        });
        ovColorLabel.appendChild(ovPicker);
        bgExtraRow.append(fitLabel, ovColorLabel);
        bgCard.appendChild(bgExtraRow);
        wrap.appendChild(bgCard);

        // 3. Transparency / Glassmorphism / Radius
        const glassCard = document.createElement("section");
        glassCard.className = "otp-card";
        const glassHead = document.createElement("div");
        glassHead.className = "otp-card-head";
        const glassTitle = document.createElement("h3");
        glassTitle.className = "otp-card-title";
        glassTitle.textContent = "3. 透過・すりガラス・角丸";
        const glassBtns = document.createElement("div");
        glassBtns.className = "otp-actions";
        GLASS_PRESETS.forEach((gp) => {
          const b = document.createElement("button");
          b.type = "button";
          b.className = "otp-btn";
          b.textContent = gp.label;
          b.addEventListener("click", async () => {
            state.surfaceOpacity = gp.surfaceOpacity;
            state.sidebarOpacity = gp.sidebarOpacity;
            state.glassBlur = gp.glassBlur;
            state.radius = gp.radius;
            await applyState(true);
            api.toast(`質感「${gp.label}」を適用しました`, "ok");
            draw();
          });
          glassBtns.appendChild(b);
        });
        glassHead.append(glassTitle, glassBtns);
        glassCard.appendChild(glassHead);

        const glassSliders = document.createElement("div");
        glassSliders.className = "otp-sliders";
        glassSliders.append(
          makeSlider({
            id: "otp-surface-opacity",
            label: "カード・背景の不透明度",
            min: 0.15, max: 1.0, step: 0.02, value: state.surfaceOpacity,
            format: (v) => `${Math.round(v * 100)}%`,
            onChange: (v) => { state.surfaceOpacity = v; applyState(false).catch(() => {}); },
          }).field,
          makeSlider({
            id: "otp-sidebar-opacity",
            label: "サイドバーの不透明度",
            min: 0.15, max: 1.0, step: 0.02, value: state.sidebarOpacity,
            format: (v) => `${Math.round(v * 100)}%`,
            onChange: (v) => { state.sidebarOpacity = v; applyState(false).catch(() => {}); },
          }).field,
          makeSlider({
            id: "otp-glass-blur",
            label: "すりガラスぼかし (Blur)",
            min: 0, max: 24, step: 1, value: state.glassBlur,
            format: (v) => `${v}px`,
            onChange: (v) => { state.glassBlur = v; applyState(false).catch(() => {}); },
          }).field,
          makeSlider({
            id: "otp-radius",
            label: "カード・ボタンの角丸",
            min: 0, max: 24, step: 1, value: state.radius,
            format: (v) => `${v}px`,
            onChange: (v) => { state.radius = v; applyState(false).catch(() => {}); },
          }).field
        );
        glassCard.appendChild(glassSliders);

        const tintRow = document.createElement("div");
        tintRow.className = "otp-row";
        const tintBox = document.createElement("label");
        tintBox.className = "otp-color-item";
        const tintLbl = document.createElement("span");
        tintLbl.textContent = "ガラスの色味（任意ティント）";
        const tintRight = document.createElement("span");
        tintRight.className = "otp-row";
        const tintPicker = document.createElement("input");
        tintPicker.type = "color";
        tintPicker.value = state.surfaceTint || "#ffffff";
        tintPicker.addEventListener("input", () => {
          state.surfaceTint = tintPicker.value;
          applyState(false).catch(() => {});
        });
        const tintClear = document.createElement("button");
        tintClear.type = "button";
        tintClear.className = "otp-btn";
        tintClear.style.height = "24px";
        tintClear.style.padding = "0 7px";
        tintClear.textContent = "自動に戻す";
        tintClear.addEventListener("click", async (e) => {
          e.preventDefault();
          state.surfaceTint = "";
          await applyState(true);
          draw();
        });
        tintRight.append(tintPicker, tintClear);
        tintBox.append(tintLbl, tintRight);
        tintRow.appendChild(tintBox);
        glassCard.appendChild(tintRow);
        wrap.appendChild(glassCard);

        // 4. Font & Custom Font File
        const fontCard = document.createElement("section");
        fontCard.className = "otp-card";
        const fontHead = document.createElement("div");
        fontHead.className = "otp-card-head";
        const fontTitle = document.createElement("h3");
        fontTitle.className = "otp-card-title";
        fontTitle.textContent = "4. フォント・手持ちカスタムフォント";
        const fontHint = document.createElement("span");
        fontHint.className = "otp-muted";
        fontHint.textContent = ".ttf / .otf / .woff / .woff2（最大25 MiB）に対応";
        fontHead.append(fontTitle, fontHint);
        fontCard.appendChild(fontHead);

        const fontRow = document.createElement("div");
        fontRow.className = "otp-row";
        const fontSelect = document.createElement("select");
        fontSelect.className = "otp-select";
        fontSelect.id = "otp-font-preset";
        FONT_PRESETS.forEach((fp) => {
          const opt = document.createElement("option");
          opt.value = fp.id;
          opt.textContent = fp.id === "custom" && !mediaMap[FONT_SLOT]
            ? `${fp.label}（ファイル未選択）`
            : fp.label;
          if (state.fontPreset === fp.id) opt.selected = true;
          fontSelect.appendChild(opt);
        });
        fontSelect.addEventListener("change", async () => {
          const next = fontSelect.value;
          if (next === "custom" && !mediaMap[FONT_SLOT]) {
            api.toast("先に下のボタンから手持ちのフォントファイルを選択してください", "info");
            fontSelect.value = state.fontPreset;
            return;
          }
          state.fontPreset = next;
          await applyState(true);
          api.toast("フォント設定を更新しました", "ok");
        });
        fontRow.appendChild(fontSelect);
        fontCard.appendChild(fontRow);

        const fontInfo = mediaMap[FONT_SLOT] || null;
        const fontBox = document.createElement("div");
        fontBox.className = "otp-media-box";
        const fontLeft = document.createElement("div");
        fontLeft.className = "otp-file-info";
        const fontBadge = document.createElement("span");
        fontBadge.className = fontInfo ? "otp-badge" : "otp-badge neutral";
        fontBadge.textContent = fontInfo ? fontInfo.ext.replace(".", "").toUpperCase() : "未登録";
        const fontName = document.createElement("span");
        fontName.className = "otp-filename";
        fontName.id = "otp-font-filename";
        fontName.textContent = fontInfo
          ? `${fontInfo.filename} (${formatBytes(fontInfo.size)})`
          : "手持ちのカスタムフォント (.ttf / .otf / .woff2) を読み込みできます";
        fontLeft.append(fontBadge, fontName);

        const fontActions = document.createElement("div");
        fontActions.className = "otp-actions";
        const fontInput = document.createElement("input");
        fontInput.type = "file";
        fontInput.id = "otp-font-file";
        fontInput.className = "otp-hidden-input";
        fontInput.accept = ".ttf,.otf,.woff,.woff2";

        const fontPickBtn = document.createElement("button");
        fontPickBtn.type = "button";
        fontPickBtn.className = "otp-btn primary";
        fontPickBtn.textContent = fontInfo ? "フォントを変更" : "手持ちフォントを選択";
        fontPickBtn.addEventListener("click", () => fontInput.click());

        fontInput.addEventListener("change", async () => {
          const file = fontInput.files && fontInput.files[0];
          fontInput.value = "";
          if (!file) return;
          fontPickBtn.disabled = true;
          fontPickBtn.textContent = "読み込み中...";
          try {
            const buf = await file.arrayBuffer();
            const res = await api.theme.uploadMedia(FONT_SLOT, file.name, new Uint8Array(buf));
            mediaMap[FONT_SLOT] = res;
            state.fontPreset = "custom";
            state.customFontVersion = res.updatedAt || Date.now();
            await applyState(true);
            api.toast(`カスタムフォント「${res.filename}」を適用しました`, "ok");
            draw();
          } catch (err) {
            api.toast(`フォント読み込み失敗: ${err.message || err}`, "error");
            fontPickBtn.disabled = false;
            fontPickBtn.textContent = fontInfo ? "フォントを変更" : "手持ちフォントを選択";
          }
        });
        fontActions.append(fontInput, fontPickBtn);

        if (fontInfo) {
          const delFontBtn = document.createElement("button");
          delFontBtn.type = "button";
          delFontBtn.className = "otp-btn danger";
          delFontBtn.textContent = "削除";
          delFontBtn.addEventListener("click", async () => {
            await api.theme.deleteMedia(FONT_SLOT);
            delete mediaMap[FONT_SLOT];
            if (state.fontPreset === "custom") state.fontPreset = "default";
            await applyState(true);
            api.toast("カスタムフォントを削除しました", "info");
            draw();
          });
          fontActions.appendChild(delFontBtn);
        }
        fontBox.append(fontLeft, fontActions);
        fontCard.appendChild(fontBox);

        const fontSliders = document.createElement("div");
        fontSliders.className = "otp-sliders";
        fontSliders.append(
          makeSlider({
            id: "otp-font-scale",
            label: "文字サイズ倍率",
            min: 0.85, max: 1.25, step: 0.02, value: state.fontScale,
            format: (v) => `${Math.round(v * 100)}%`,
            onChange: (v) => { state.fontScale = v; applyState(false).catch(() => {}); },
          }).field,
          makeSlider({
            id: "otp-letter-spacing",
            label: "字間（文字間隔）",
            min: -0.02, max: 0.12, step: 0.005, value: state.letterSpacing,
            format: (v) => `${v >= 0 ? "+" : ""}${v.toFixed(3)}em`,
            onChange: (v) => { state.letterSpacing = v; applyState(false).catch(() => {}); },
          }).field
        );
        fontCard.appendChild(fontSliders);
        wrap.appendChild(fontCard);

        container.innerHTML = "";
        container.appendChild(wrap);
      }

      draw();
    },
  });
})(api);
