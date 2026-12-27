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
    return dict ? (dict[lang] || dict.ja) : key;
  }

  const COLOR_PRESETS = [
    {
      id: "reset",
      label: "本体既定",
      accent: "", border: "", text: "",
      sidebarBg: "", sidebarText: "", sidebarAccent: "",
      bg: "", cardBg: "", fg: "", mutedFg: "",
    },
    {
      id: "sky",
      label: "スカイブルー",
      accent: "#0284c7", border: "#7dd3fc", text: "#ffffff",
      sidebarBg: "#f0f9ff", sidebarText: "#0f172a", sidebarAccent: "#e0f2fe",
      bg: "#ffffff", cardBg: "#ffffff", fg: "#0f172a", mutedFg: "#475569",
    },
    {
      id: "mint",
      label: "ミントグリーン",
      accent: "#059669", border: "#6ee7b7", text: "#ffffff",
      sidebarBg: "#ecfdf5", sidebarText: "#064e3b", sidebarAccent: "#d1fae5",
      bg: "#f8fffc", cardBg: "#ffffff", fg: "#0f172a", mutedFg: "#475569",
    },
    {
      id: "lavender",
      label: "ラベンダー",
      accent: "#7c3aed", border: "#c4b5fd", text: "#ffffff",
      sidebarBg: "#f5f3ff", sidebarText: "#2e1065", sidebarAccent: "#ede9fe",
      bg: "#fcfbff", cardBg: "#ffffff", fg: "#1e1b4b", mutedFg: "#5b557a",
    },
    {
      id: "amber",
      label: "アンバー",
      accent: "#d97706", border: "#fcd34d", text: "#ffffff",
      sidebarBg: "#fffbeb", sidebarText: "#451a03", sidebarAccent: "#fef3c7",
      bg: "#fffdf7", cardBg: "#ffffff", fg: "#292524", mutedFg: "#78716c",
    },
    {
      id: "rose",
      label: "ローズ",
      accent: "#e11d48", border: "#fda4af", text: "#ffffff",
      sidebarBg: "#fff1f2", sidebarText: "#4c0519", sidebarAccent: "#ffe4e6",
      bg: "#fffafa", cardBg: "#ffffff", fg: "#1f2937", mutedFg: "#6b7280",
    },
    {
      id: "cream",
      label: "クリームノート",
      accent: "#b45309", border: "#e7d5b8", text: "#ffffff",
      sidebarBg: "#f5ede0", sidebarText: "#3b2f2f", sidebarAccent: "#eadcc6",
      bg: "#fbf8f1", cardBg: "#fffdf9", fg: "#2d2420", mutedFg: "#72645a",
    },
    {
      id: "midnight",
      label: "ミッドナイトダーク",
      accent: "#38bdf8", border: "#334155", text: "#082f49",
      sidebarBg: "#0f172a", sidebarText: "#e2e8f0", sidebarAccent: "#1e293b",
      bg: "#0b1120", cardBg: "#111827", fg: "#f1f5f9", mutedFg: "#94a3b8",
    },
    {
      id: "forest_dark",
      label: "フォレストダーク",
      accent: "#34d399", border: "#26463b", text: "#022c22",
      sidebarBg: "#0b1d17", sidebarText: "#d1fae5", sidebarAccent: "#133027",
      bg: "#081410", cardBg: "#0f241d", fg: "#ecfdf5", mutedFg: "#86b5a5",
    },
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

  const COLOR_PICKER_GROUPS = [
    {
      title: "基本カラー（アクセント・枠線）",
      items: [
        { key: "accent", label: "アクセント色", fallback: "#0284c7" },
        { key: "text", label: "ボタン文字色", fallback: "#ffffff" },
        { key: "border", label: "枠線色", fallback: "#7dd3fc" },
      ],
    },
    {
      title: "左サイドバー",
      items: [
        { key: "sidebarBg", label: "サイドバー背景色", fallback: "#f0f9ff" },
        { key: "sidebarText", label: "サイドバー文字色", fallback: "#0f172a" },
        { key: "sidebarAccent", label: "サイドバー選択/ホバー色", fallback: "#e0f2fe" },
      ],
    },
    {
      title: "画面背景・文字色",
      items: [
        { key: "bg", label: "メイン背景色", fallback: "#ffffff" },
        { key: "cardBg", label: "カード・枠内背景色", fallback: "#ffffff" },
        { key: "fg", label: "通常文字色", fallback: "#111827" },
        { key: "mutedFg", label: "説明・補助文字色", fallback: "#64748b" },
      ],
    },
  ];

  const COLOR_STATE_KEYS = [
    "accent",
    "border",
    "text",
    "sidebarBg",
    "sidebarText",
    "sidebarAccent",
    "bg",
    "cardBg",
    "fg",
    "mutedFg",
  ];

  const BG_FIT_OPTIONS = [
    { v: "cover", t: "画面いっぱい (cover)" },
    { v: "contain", t: "全体を表示 (contain)" },
    { v: "fill", t: "引き伸ばし (fill)" },
  ];

  const STRING_STATE_KEYS = [
    "presetId",
    ...COLOR_STATE_KEYS,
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

  // --- State & persistence ---

  function defaultState() {
    return {
      presetId: "reset",
      accent: "",
      border: "",
      text: "",
      sidebarBg: "",
      sidebarText: "",
      sidebarAccent: "",
      bg: "",
      cardBg: "",
      fg: "",
      mutedFg: "",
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
  let unsubLang = null;

  if (typeof api.dispose === "function") {
    api.dispose(() => {
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
      if (typeof unsubLang === "function") {
        unsubLang();
        unsubLang = null;
      }
    });
  }

  function isDefaultVisual(st) {
    return (
      COLOR_STATE_KEYS.every((k) => !st[k]) &&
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
    if (st.sidebarBg) payload["--kap-plugin-sidebar-bg"] = st.sidebarBg;
    if (st.sidebarText) payload["--kap-plugin-sidebar-text"] = st.sidebarText;
    if (st.sidebarAccent) payload["--kap-plugin-sidebar-accent"] = st.sidebarAccent;
    if (st.bg) payload["--kap-plugin-bg"] = st.bg;
    if (st.cardBg) payload["--kap-plugin-card-bg"] = st.cardBg;
    if (st.fg) payload["--kap-plugin-fg"] = st.fg;
    if (st.mutedFg) payload["--kap-plugin-muted-fg"] = st.mutedFg;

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

  // FIND-05: ホワイトリスト抽出でプロトタイプ汚染 (__proto__/constructor/prototype) と未知キーを遮断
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
      if (typeof val === "number" && Number.isFinite(val)) out[key] = val;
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
          state = sanitizeSavedState({ presetId: p.id, accent: p.accent, border: p.border, text: p.text });
        }
      }
      if (state.bgMode !== "none" && !mediaMap[BG_SLOT]) state.bgMode = "none";
      if (state.fontPreset === "custom" && !mediaMap[FONT_SLOT]) state.fontPreset = "default";
      await api.theme.set(buildThemePayload(state));
    } catch {}
  }

  const initPromise = loadInitialState();

  // --- Lightweight DOM helpers (no innerHTML sinks) ---

  function el(tag, props, ...children) {
    const node = document.createElement(tag);
    if (props) {
      for (const [key, val] of Object.entries(props)) {
        if (val === undefined || val === null) continue;
        if (key === "className") node.className = val;
        else if (key === "text") node.textContent = val;
        else if (key === "style") {
          for (const [sk, sv] of Object.entries(val)) node.style[sk] = sv;
        } else if (key.startsWith("on") && typeof val === "function") {
          node.addEventListener(key.slice(2).toLowerCase(), val);
        } else {
          node[key] = val;
        }
      }
    }
    for (const child of children) {
      if (child === undefined || child === null || child === false) continue;
      node.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
    }
    return node;
  }

  function clearEl(node) {
    if (typeof node.replaceChildren === "function") node.replaceChildren();
    else while (node.firstChild) node.removeChild(node.firstChild);
  }

  function makeCard(titleText, rightNode, ...bodyNodes) {
    return el("section", { className: "otp-card" },
      el("div", { className: "otp-card-head" },
        el("h3", { className: "otp-card-title", text: titleText }),
        rightNode || null
      ),
      ...bodyNodes
    );
  }

  function makeSlider(opts) {
    const valEl = el("span", { className: "otp-val", text: opts.format(opts.value) });
    const input = el("input", {
      type: "range",
      className: "otp-range",
      min: String(opts.min),
      max: String(opts.max),
      step: String(opts.step),
      value: String(opts.value),
      id: opts.id,
      onInput: () => {
        const v = Number(input.value);
        valEl.textContent = opts.format(v);
        opts.onChange(v);
      },
    });
    return el("div", { className: "otp-field" },
      el("div", { className: "otp-field-head" }, el("span", { text: opts.label }), valEl),
      input
    );
  }

  function makeClearableColorItem(labelText, value, clearLabel, onInput, onClear) {
    const picker = el("input", { type: "color", value, onInput: () => onInput(picker.value) });
    const clearBtn = el("button", {
      type: "button",
      className: "otp-btn",
      style: { height: "24px", padding: "0 7px" },
      text: clearLabel,
      onClick: async (e) => {
        e.preventDefault();
        await onClear();
      },
    });
    return el("label", { className: "otp-color-item" },
      el("span", { text: labelText }),
      el("span", { className: "otp-row" }, picker, clearBtn)
    );
  }

  // --- Section builders ---

  function buildHeaderSection(draw) {
    return el("div", { className: "otp-header" },
      el("div", null,
        el("h2", { className: "otp-title", text: "カスタムテーマスタジオ" }),
        el("div", {
          className: "otp-muted",
          text: "配色・静止画/GIF/動画背景・すりガラス透過・角丸・手持ちフォントをリアルタイムにカスタマイズします。",
        })
      ),
      el("button", {
        type: "button",
        className: "otp-btn danger",
        id: "otp-reset-all",
        text: "本体既定へ戻す",
        onClick: async () => {
          state = defaultState();
          await applyState(true);
          api.toast("テーマを本体既定へ戻しました", "info");
          draw();
        },
      })
    );
  }

  function buildColorSection(draw) {
    const grid = el("div", { className: "otp-grid" });
    for (const p of COLOR_PRESETS) {
      const btn = el("button", {
        type: "button",
        className: "otp-swatch" + (state.presetId === p.id ? " active" : ""),
        style: state.presetId === p.id && p.accent ? { borderColor: p.accent } : undefined,
        onClick: async () => {
          state.presetId = p.id;
          for (const k of COLOR_STATE_KEYS) {
            state[k] = p[k] || "";
          }
          await applyState(true);
          api.toast(p.accent ? `配色「${p.label}」を適用しました` : "配色を本体既定へ戻しました", "ok");
          draw();
        },
      },
        el("span", { className: "otp-dot", style: { background: p.accent || "linear-gradient(135deg,#94a3b8,#cbd5e1)" } }),
        el("span", { text: p.label })
      );
      grid.appendChild(btn);
    }

    const groupNodes = COLOR_PICKER_GROUPS.map((group) => {
      const pickers = el("div", { className: "otp-color-grid" });
      for (const item of group.items) {
        pickers.appendChild(
          makeClearableColorItem(
            item.label,
            state[item.key] || item.fallback,
            "解除",
            (val) => {
              state.presetId = "custom";
              state[item.key] = val;
              applyState(false).catch(() => {});
            },
            async () => {
              state[item.key] = "";
              await applyState(true);
              draw();
            }
          )
        );
      }
      return el("div", { className: "otp-color-group" },
        el("div", { className: "otp-subhead", text: group.title }),
        pickers
      );
    });

    return makeCard(
      "1. カラープリセット・カスタム配色（サイドバー・背景・文字色対応）",
      el("span", { className: "otp-muted", text: "各パーツを自由に組み合わせてオリジナルテーマを作れます" }),
      grid,
      ...groupNodes
    );
  }

  function buildBackgroundSection(draw, setOvColorTextEl) {
    const bgInfo = mediaMap[BG_SLOT] || null;
    const isActive = Boolean(bgInfo && state.bgMode !== "none");
    const badgeText = isActive
      ? (bgInfo.kind === "video" ? "動画" : (bgInfo.ext === ".gif" ? "GIF" : "画像"))
      : (bgInfo ? "一時非表示" : "未設定");

    const bgInput = el("input", {
      type: "file",
      id: "otp-bg-file",
      className: "otp-hidden-input",
      accept: ".png,.jpg,.jpeg,.webp,.gif,.mp4,.webm,image/*,video/mp4,video/webm",
    });
    const bgPickBtn = el("button", {
      type: "button",
      className: "otp-btn primary",
      text: bgInfo ? "ファイルを変更" : "画像 / GIF / 動画を選択",
      onClick: () => bgInput.click(),
    });
    bgInput.addEventListener("change", async () => {
      const file = bgInput.files && bgInput.files[0];
      bgInput.value = "";
      if (!file) return;
      bgPickBtn.disabled = true;
      bgPickBtn.textContent = "アップロード中...";
      try {
        const res = await api.theme.uploadMedia(BG_SLOT, file.name, new Uint8Array(await file.arrayBuffer()));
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

    const bgActions = el("div", { className: "otp-actions" }, bgInput, bgPickBtn);
    if (bgInfo) {
      bgActions.append(
        el("button", {
          type: "button",
          className: "otp-btn",
          text: state.bgMode === "none" ? "背景を表示" : "一時非表示",
          onClick: async () => {
            state.bgMode = state.bgMode === "none" ? (bgInfo.kind === "video" ? "video" : "image") : "none";
            await applyState(true);
            draw();
          },
        }),
        el("button", {
          type: "button",
          className: "otp-btn danger",
          text: "削除",
          onClick: async () => {
            await api.theme.deleteMedia(BG_SLOT);
            delete mediaMap[BG_SLOT];
            state.bgMode = "none";
            await applyState(true);
            api.toast("背景メディアを削除しました", "info");
            draw();
          },
        })
      );
    }

    const bgBox = el("div", { className: "otp-media-box" },
      el("div", { className: "otp-file-info" },
        el("span", { className: isActive ? "otp-badge" : "otp-badge neutral", text: badgeText }),
        el("span", {
          className: "otp-filename",
          id: "otp-bg-filename",
          text: bgInfo ? `${bgInfo.filename} (${formatBytes(bgInfo.size)})` : "背景メディアはまだ設定されていません",
        })
      ),
      bgActions
    );

    const pct = (v) => `${Math.round(v * 100)}%`;
    const bgSliders = el("div", { className: "otp-sliders" },
      makeSlider({ id: "otp-bg-opacity", label: "背景の不透明度", min: 0, max: 1, step: 0.02, value: state.bgOpacity, format: pct, onChange: (v) => { state.bgOpacity = v; applyState(false).catch(() => {}); } }),
      makeSlider({ id: "otp-bg-blur", label: "背景のぼかし", min: 0, max: 24, step: 1, value: state.bgBlur, format: (v) => `${v}px`, onChange: (v) => { state.bgBlur = v; applyState(false).catch(() => {}); } }),
      makeSlider({ id: "otp-bg-brightness", label: "背景の明るさ", min: 0.3, max: 1.6, step: 0.05, value: state.bgBrightness, format: pct, onChange: (v) => { state.bgBrightness = v; applyState(false).catch(() => {}); } }),
      makeSlider({ id: "otp-bg-saturation", label: "背景の彩度", min: 0, max: 2.0, step: 0.05, value: state.bgSaturation, format: pct, onChange: (v) => { state.bgSaturation = v; applyState(false).catch(() => {}); } }),
      makeSlider({ id: "otp-bg-overlay", label: "文字視認用オーバーレイ", min: 0, max: 0.85, step: 0.02, value: state.bgOverlayOpacity, format: pct, onChange: (v) => { state.bgOverlayOpacity = v; applyState(false).catch(() => {}); } }),
      bgInfo && bgInfo.kind === "video"
        ? makeSlider({ id: "otp-bg-rate", label: "動画の再生速度", min: 0.25, max: 2.0, step: 0.05, value: state.bgPlaybackRate, format: (v) => `${v.toFixed(2)}x`, onChange: (v) => { state.bgPlaybackRate = v; applyState(false).catch(() => {}); } })
        : null
    );

    const fitSelect = el("select", {
      className: "otp-select",
      onChange: () => { state.bgFit = fitSelect.value; applyState(true).catch(() => {}); },
    });
    for (const o of BG_FIT_OPTIONS) {
      fitSelect.appendChild(el("option", { value: o.v, text: o.t, selected: state.bgFit === o.v }));
    }

    const ovColorText = el("span", { text: otpText("overlayColor") });
    setOvColorTextEl(ovColorText);
    const ovPicker = el("input", {
      type: "color",
      value: state.bgOverlayColor || "#000000",
      onInput: () => { state.bgOverlayColor = ovPicker.value; applyState(false).catch(() => {}); },
    });

    const bgExtraRow = el("div", { className: "otp-row" },
      el("label", { className: "otp-row", style: { fontSize: "12px" } }, "表示フィット:", fitSelect),
      el("label", { className: "otp-color-item" }, ovColorText, ovPicker)
    );

    return makeCard(
      "2. 背景メディア（静止画・GIF・動画）",
      el("span", { className: "otp-muted", text: "PNG / JPG / WebP / GIF（最大25 MiB）・MP4 / WebM（最大60 MiB・ミュート自動ループ）" }),
      bgBox,
      bgSliders,
      bgExtraRow
    );
  }

  function buildGlassSection(draw) {
    const glassBtns = el("div", { className: "otp-actions" });
    for (const gp of GLASS_PRESETS) {
      glassBtns.appendChild(
        el("button", {
          type: "button",
          className: "otp-btn",
          text: gp.label,
          onClick: async () => {
            state.surfaceOpacity = gp.surfaceOpacity;
            state.sidebarOpacity = gp.sidebarOpacity;
            state.glassBlur = gp.glassBlur;
            state.radius = gp.radius;
            await applyState(true);
            api.toast(`質感「${gp.label}」を適用しました`, "ok");
            draw();
          },
        })
      );
    }

    const pct = (v) => `${Math.round(v * 100)}%`;
    const glassSliders = el("div", { className: "otp-sliders" },
      makeSlider({ id: "otp-surface-opacity", label: "カード・背景の不透明度", min: 0.15, max: 1.0, step: 0.02, value: state.surfaceOpacity, format: pct, onChange: (v) => { state.surfaceOpacity = v; applyState(false).catch(() => {}); } }),
      makeSlider({ id: "otp-sidebar-opacity", label: "サイドバーの不透明度", min: 0.15, max: 1.0, step: 0.02, value: state.sidebarOpacity, format: pct, onChange: (v) => { state.sidebarOpacity = v; applyState(false).catch(() => {}); } }),
      makeSlider({ id: "otp-glass-blur", label: "すりガラスぼかし (Blur)", min: 0, max: 24, step: 1, value: state.glassBlur, format: (v) => `${v}px`, onChange: (v) => { state.glassBlur = v; applyState(false).catch(() => {}); } }),
      makeSlider({ id: "otp-radius", label: "カード・ボタンの角丸", min: 0, max: 24, step: 1, value: state.radius, format: (v) => `${v}px`, onChange: (v) => { state.radius = v; applyState(false).catch(() => {}); } })
    );

    const tintRow = el("div", { className: "otp-row" },
      makeClearableColorItem(
        "ガラスの色味（任意ティント）",
        state.surfaceTint || "#ffffff",
        "自動に戻す",
        (val) => { state.surfaceTint = val; applyState(false).catch(() => {}); },
        async () => { state.surfaceTint = ""; await applyState(true); draw(); }
      )
    );

    return makeCard("3. 透過・すりガラス・角丸", glassBtns, glassSliders, tintRow);
  }

  function buildFontSection(draw) {
    const fontSelect = el("select", {
      className: "otp-select",
      id: "otp-font-preset",
      onChange: async () => {
        const next = fontSelect.value;
        if (next === "custom" && !mediaMap[FONT_SLOT]) {
          api.toast("先に下のボタンから手持ちのフォントファイルを選択してください", "info");
          fontSelect.value = state.fontPreset;
          return;
        }
        state.fontPreset = next;
        await applyState(true);
        api.toast("フォント設定を更新しました", "ok");
      },
    });
    for (const fp of FONT_PRESETS) {
      fontSelect.appendChild(
        el("option", {
          value: fp.id,
          text: fp.id === "custom" && !mediaMap[FONT_SLOT] ? `${fp.label}（ファイル未選択）` : fp.label,
          selected: state.fontPreset === fp.id,
        })
      );
    }

    const fontInfo = mediaMap[FONT_SLOT] || null;
    const fontInput = el("input", {
      type: "file",
      id: "otp-font-file",
      className: "otp-hidden-input",
      accept: ".ttf,.otf,.woff,.woff2",
    });
    const fontPickBtn = el("button", {
      type: "button",
      className: "otp-btn primary",
      text: fontInfo ? "フォントを変更" : "手持ちフォントを選択",
      onClick: () => fontInput.click(),
    });
    fontInput.addEventListener("change", async () => {
      const file = fontInput.files && fontInput.files[0];
      fontInput.value = "";
      if (!file) return;
      fontPickBtn.disabled = true;
      fontPickBtn.textContent = "読み込み中...";
      try {
        const res = await api.theme.uploadMedia(FONT_SLOT, file.name, new Uint8Array(await file.arrayBuffer()));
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

    const fontActions = el("div", { className: "otp-actions" }, fontInput, fontPickBtn);
    if (fontInfo) {
      fontActions.appendChild(
        el("button", {
          type: "button",
          className: "otp-btn danger",
          text: "削除",
          onClick: async () => {
            await api.theme.deleteMedia(FONT_SLOT);
            delete mediaMap[FONT_SLOT];
            if (state.fontPreset === "custom") state.fontPreset = "default";
            await applyState(true);
            api.toast("カスタムフォントを削除しました", "info");
            draw();
          },
        })
      );
    }

    const fontBox = el("div", { className: "otp-media-box" },
      el("div", { className: "otp-file-info" },
        el("span", { className: fontInfo ? "otp-badge" : "otp-badge neutral", text: fontInfo ? fontInfo.ext.replace(".", "").toUpperCase() : "未登録" }),
        el("span", {
          className: "otp-filename",
          id: "otp-font-filename",
          text: fontInfo ? `${fontInfo.filename} (${formatBytes(fontInfo.size)})` : "手持ちのカスタムフォント (.ttf / .otf / .woff2) を読み込みできます",
        })
      ),
      fontActions
    );

    const fontSliders = el("div", { className: "otp-sliders" },
      makeSlider({ id: "otp-font-scale", label: "文字サイズ倍率", min: 0.85, max: 1.25, step: 0.02, value: state.fontScale, format: (v) => `${Math.round(v * 100)}%`, onChange: (v) => { state.fontScale = v; applyState(false).catch(() => {}); } }),
      makeSlider({ id: "otp-letter-spacing", label: "字間（文字間隔）", min: -0.02, max: 0.12, step: 0.005, value: state.letterSpacing, format: (v) => `${v >= 0 ? "+" : ""}${v.toFixed(3)}em`, onChange: (v) => { state.letterSpacing = v; applyState(false).catch(() => {}); } })
    );

    return makeCard(
      "4. フォント・手持ちカスタムフォント",
      el("span", { className: "otp-muted", text: ".ttf / .otf / .woff / .woff2（最大25 MiB）に対応" }),
      el("div", { className: "otp-row" }, fontSelect),
      fontBox,
      fontSliders
    );
  }

  // --- Panel entry ---

  api.ui.registerSettingsPanel({
    id: "theme-pack-panel",
    title: "カスタムテーマスタジオ",
    async render(container) {
      await initPromise;
      try {
        mediaMap = (await api.theme.listMedia()) || {};
      } catch {}

      let ovColorTextEl = null;
      if (typeof unsubLang === "function") {
        unsubLang();
        unsubLang = null;
      }
      if (api.i18n && typeof api.i18n.onLangChange === "function") {
        unsubLang = api.i18n.onLangChange(() => {
          if (ovColorTextEl) ovColorTextEl.textContent = otpText("overlayColor");
        });
      }

      function draw() {
        const wrap = el("div", { className: "otp-wrap" },
          buildHeaderSection(draw),
          buildColorSection(draw),
          buildBackgroundSection(draw, (node) => { ovColorTextEl = node; }),
          buildGlassSection(draw),
          buildFontSection(draw)
        );
        clearEl(container);
        container.appendChild(wrap);
      }

      draw();
    },
  });
})(api);
