(function (api) {
  if (!api || !api.id) return;

  const STORAGE_KEY = "official_site_templates_custom_v1";
  const MAX_BYTES = 240 * 1024;
  const LANGS = ["ja", "en", "ko", "zh-CN", "zh-TW"];
  const BUILTIN = [
    { id: "gumroad", label: "Gumroad", hosts: ["gumroad.com"], currency: "USD", category: "衣装" },
    { id: "payhip", label: "Payhip", hosts: ["payhip.com"], currency: "USD", category: "衣装" },
    { id: "jinxxy", label: "Jinxxy", hosts: ["jinxxy.com"], currency: "USD", category: "衣装" },
    { id: "sketchfab", label: "Sketchfab", hosts: ["sketchfab.com"], currency: "USD", category: "ワールド" },
    { id: "fantia", label: "Fantia", hosts: ["fantia.jp"], currency: "JPY", category: "衣装" },
    { id: "itch", label: "itch.io", hosts: ["itch.io"], currency: "USD", category: "ツール" },
  ];
  const I18N = {
    ja: {
      title: "他サイト登録テンプレート",
      sub: "BOOTH/VTYLE 以外の配布 URL を自動判別し、?query/#hash を除いた正規化登録 JSON を生成します。",
      urlLabel: "配布ページ URL",
      detect: "自動判別",
      name: "アセット名",
      creator: "作者",
      price: "価格（数値・任意）",
      currency: "通貨",
      category: "推奨カテゴリ",
      copy: "JSONコピー",
      customTitle: "カスタムテンプレート追加",
      customId: "サイトID (例: myshop)",
      customHost: "ドメイン (例: myshop.example)",
      addTpl: "テンプレート追加",
      saved: "カスタムテンプレートを保存しました",
      deleted: "削除しました",
      detected: "サイトを判別しました: ",
      unknown: "未登録ドメインのため custom として生成します",
      badUrl: "有効な http/https URL を入力してください",
      badTpl: "IDとドメインを入力してください",
      limitErr: "容量上限(256KB)を超えるため保存できません",
      loadErr: "カスタムテンプレートの読み込みに失敗しました。既存データを保護するため保存を停止しています。再読み込みしてください。",
      saveErr: "カスタムテンプレートの保存に失敗しました。",
      retry: "再読み込み",
      copied: "登録 JSON をコピーしました",
    },
    en: {
      title: "External Site Templates",
      sub: "Detect non-BOOTH/VTYLE distribution URLs and generate normalized JSON payloads.",
      urlLabel: "Distribution Page URL",
      detect: "Auto-detect",
      name: "Asset Name",
      creator: "Creator",
      price: "Price (optional)",
      currency: "Currency",
      category: "Category",
      copy: "Copy JSON",
      customTitle: "Add Custom Site Template",
      customId: "Site ID (e.g. myshop)",
      customHost: "Host (e.g. myshop.example)",
      addTpl: "Add Template",
      saved: "Saved custom template",
      deleted: "Deleted template",
      detected: "Detected site: ",
      unknown: "Unrecognized host; using custom",
      badUrl: "Enter a valid http/https URL",
      badTpl: "Enter both site ID and host",
      limitErr: "Cannot save: exceeds 256KB limit",
      loadErr: "Failed to load custom templates. Saving is disabled to protect existing data. Please reload.",
      saveErr: "Failed to save custom templates.",
      retry: "Reload",
      copied: "Copied JSON payload",
    },
    ko: {
      title: "타 사이트 등록 템플릿",
      sub: "BOOTH/VTYLE 외 배포 URL을 자동 판별해 정규화된 등록 JSON을 생성합니다.",
      urlLabel: "배포 페이지 URL",
      detect: "자동 판별",
      name: "에셋 이름",
      creator: "제작자",
      price: "가격(선택)",
      currency: "통화",
      category: "카테고리",
      copy: "JSON 복사",
      customTitle: "사용자 템플릿 추가",
      customId: "사이트 ID",
      customHost: "도메인",
      addTpl: "템플릿 추가",
      saved: "저장했습니다",
      deleted: "삭제했습니다",
      detected: "감지된 사이트: ",
      unknown: "미등록 도메인입니다 (custom)",
      badUrl: "유효한 http/https URL을 입력하세요",
      badTpl: "ID와 도메인을 입력하세요",
      limitErr: "256KB 한도 초과",
      loadErr: "사용자 템플릿을 불러오지 못했습니다. 기존 데이터를 보호하기 위해 저장이 중지되었습니다. 다시 불러와 주세요.",
      saveErr: "사용자 템플릿 저장에 실패했습니다.",
      retry: "다시 불러오기",
      copied: "JSON을 복사했습니다",
    },
    "zh-CN": {
      title: "其他站点注册模板",
      sub: "自动识别非 BOOTH/VTYLE 链接并生成去除参数的通用注册 JSON。",
      urlLabel: "发布页面 URL",
      detect: "自动识别",
      name: "资源名称",
      creator: "作者",
      price: "价格（可选）",
      currency: "货币",
      category: "推荐分类",
      copy: "复制 JSON",
      customTitle: "添加自定义站点模板",
      customId: "站点 ID",
      customHost: "域名",
      addTpl: "添加模板",
      saved: "已保存自定义模板",
      deleted: "已删除",
      detected: "已识别站点：",
      unknown: "未识别域名，按 custom 处理",
      badUrl: "请输入有效的 http/https URL",
      badTpl: "请输入站点 ID 和域名",
      limitErr: "超过 256KB 上限",
      loadErr: "加载自定义模板失败。为保护已有数据已禁用保存，请重新加载。",
      saveErr: "保存自定义模板失败。",
      retry: "重新加载",
      copied: "已复制 JSON",
    },
    "zh-TW": {
      title: "其他站點註冊範本",
      sub: "自動辨識非 BOOTH/VTYLE 連結並產生去除參數的通用註冊 JSON。",
      urlLabel: "發佈頁面 URL",
      detect: "自動辨識",
      name: "資源名稱",
      creator: "作者",
      price: "價格（選填）",
      currency: "貨幣",
      category: "建議分類",
      copy: "複製 JSON",
      customTitle: "新增自訂站點範本",
      customId: "站點 ID",
      customHost: "網域",
      addTpl: "新增範本",
      saved: "已儲存自訂範本",
      deleted: "已刪除",
      detected: "已辨識站點：",
      unknown: "未辨識網域，改用 custom",
      badUrl: "請輸入有效的 http/https URL",
      badTpl: "請輸入站點 ID 與網域",
      limitErr: "超過 256KB 上限",
      loadErr: "載入自訂範本失敗。為保護既有資料已停用儲存，請重新載入。",
      saveErr: "儲存自訂範本失敗。",
      retry: "重新載入",
      copied: "已複製 JSON",
    },
  };

  function getLang() {
    const raw = api.i18n && api.i18n.getLang ? api.i18n.getLang() : "ja";
    return LANGS.includes(raw) ? raw : "en";
  }
  function utf8Bytes(s) {
    return typeof TextEncoder !== "undefined" ? new TextEncoder().encode(s).length : unescape(encodeURIComponent(s)).length;
  }
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }
  function cleanUrl(raw) {
    try {
      const u = new URL(String(raw || "").trim());
      if (u.protocol !== "https:" && u.protocol !== "http:") return null;
      u.search = "";
      u.hash = "";
      return u;
    } catch {
      return null;
    }
  }

  let unsubLang = null;
  if (api.dispose) {
    api.dispose(() => { if (typeof unsubLang === "function") { unsubLang(); unsubLang = null; } });
  }

  api.ui.registerSettingsPanel({
    id: "site-templates-panel",
    title: I18N[getLang()].title,
    async render(container) {
      let lang = getLang();
      let customTemplates = [];
      let templatesLoaded = false;
      let templatesError = false;
      let busy = false;

      async function loadTemplates() {
        try {
          const saved = await api.storage.get(STORAGE_KEY);
          if (saved === undefined || saved === null) {
            customTemplates = [];
          } else if (
            Array.isArray(saved) &&
            saved.every(
              (x) =>
                x &&
                typeof x === "object" &&
                !Array.isArray(x) &&
                typeof x.id === "string" &&
                x.id.trim() !== "" &&
                Array.isArray(x.hosts) &&
                x.hosts.every((h) => typeof h === "string")
            )
          ) {
            customTemplates = saved.slice();
          } else {
            throw new Error("Invalid custom templates format");
          }
          templatesLoaded = true;
          templatesError = false;
          return true;
        } catch {
          templatesLoaded = false;
          templatesError = true;
          return false;
        }
      }

      const form = { url: "", source: "gumroad", name: "", creator: "", price: "", currency: "USD", category: "" };
      const manualEdited = { currency: false, category: false };

      function allTemplates() {
        return BUILTIN.concat(customTemplates);
      }
      function matchTemplate(host) {
        const h = host.toLowerCase();
        return allTemplates().find((tpl) => tpl.hosts.some((dom) => h === dom.toLowerCase() || h.endsWith("." + dom.toLowerCase()))) || null;
      }
      function buildPayload() {
        const parsed = cleanUrl(form.url);
        const canonical = parsed ? parsed.href : "";
        const priceNum = form.price.trim() !== "" && Number.isFinite(Number(form.price)) ? Number(form.price) : null;
        return {
          assetType: "OtherAsset",
          category: form.category.trim(),
          description: {
            name: form.name.trim() || "Untitled External Asset",
            creator: form.creator.trim(),
            boothItemId: null,
            tags: ["shop:" + (form.source || "custom")],
          },
          url: canonical,
          meta: {
            source: form.source || "custom",
            price: priceNum,
            currency: form.currency.trim().toUpperCase() || null,
          },
        };
      }

      async function persistCustom(t, nextTemplates) {
        if (!templatesLoaded || templatesError) {
          api.toast(t.loadErr, "error");
          return false;
        }
        if (utf8Bytes(JSON.stringify(nextTemplates)) > MAX_BYTES) {
          api.toast(t.limitErr, "error");
          return false;
        }
        busy = true;
        try {
          await api.storage.set(STORAGE_KEY, nextTemplates);
          customTemplates = nextTemplates.slice();
          return true;
        } catch {
          api.toast(t.saveErr, "error");
          return false;
        } finally {
          busy = false;
        }
      }

      let outArea = null;
      function refreshOut() {
        if (outArea) outArea.value = JSON.stringify(buildPayload(), null, 2);
      }

      function draw() {
        const t = I18N[lang];
        container.textContent = "";
        const wrap = el("div", "ost-wrap");
        wrap.append(el("h3", "ost-title", t.title), el("p", "ost-sub", t.sub));

        if (templatesError) {
          const banner = el("div", "ost-banner ost-error");
          banner.setAttribute && banner.setAttribute("role", "alert");
          banner.appendChild(el("span", "ost-banner-text", t.loadErr));
          const bRetry = el("button", "ost-btn", t.retry);
          bRetry.type = "button";
          bRetry.disabled = busy;
          bRetry.addEventListener("click", async () => {
            if (busy) return;
            busy = true;
            try {
              await loadTemplates();
            } finally {
              busy = false;
            }
            draw();
          });
          banner.appendChild(bRetry);
          wrap.appendChild(banner);
        }

        const canWrite = templatesLoaded && !templatesError && !busy;
        const chips = el("div", "ost-chips");
        BUILTIN.forEach((tpl) => chips.appendChild(el("span", "ost-chip", tpl.label + " (" + tpl.hosts[0] + ")")));
        customTemplates.forEach((tpl, idx) => {
          const ch = el("span", "ost-chip", tpl.label + " (" + tpl.hosts[0] + ")");
          const del = el("button", "ost-btn danger", "×");
          del.type = "button";
          del.style.padding = "0 5px";
          del.disabled = !canWrite;
          del.addEventListener("click", async () => {
            if (!templatesLoaded || templatesError || busy) { api.toast(t.loadErr, "error"); return; }
            const next = customTemplates.slice();
            next.splice(idx, 1);
            if (await persistCustom(t, next)) { api.toast(t.deleted, "ok"); draw(); }
          });
          ch.appendChild(del);
          chips.appendChild(ch);
        });
        wrap.appendChild(chips);

        const urlF = el("label", "ost-field"); urlF.append(el("span", "", t.urlLabel));
        const urlIn = el("input", "ost-input"); urlIn.value = form.url;
        urlIn.placeholder = "https://creator.gumroad.com/l/sample-outfit?ref=share";
        urlIn.addEventListener("input", () => { form.url = urlIn.value; refreshOut(); });
        urlF.appendChild(urlIn);
        wrap.appendChild(urlF);

        const bDetect = el("button", "ost-btn primary", t.detect); bDetect.type = "button";
        bDetect.addEventListener("click", () => {
          const u = cleanUrl(urlIn.value);
          if (!u) { api.toast(t.badUrl, "warn"); return; }
          form.url = u.href;
          const m = matchTemplate(u.hostname);
          if (m) {
            form.source = m.id;
            if (!manualEdited.currency) form.currency = m.currency || "USD";
            if (!manualEdited.category) form.category = m.category || "";
            api.toast(t.detected + m.label, "ok");
          } else {
            form.source = "custom";
            api.toast(t.unknown, "info");
          }
          draw();
        });

        const grid = el("div", "ost-grid");
        const addF = (lbl, key) => {
          const f = el("label", "ost-field"); f.append(el("span", "", lbl));
          const i = el("input", "ost-input"); i.value = form[key];
          i.addEventListener("input", () => {
            form[key] = i.value;
            if (key === "currency" || key === "category") {
              manualEdited[key] = i.value.trim() !== "";
            }
            refreshOut();
          });
          f.appendChild(i); grid.appendChild(f);
        };
        addF(t.name, "name");
        addF(t.creator, "creator");
        addF(t.price, "price");
        addF(t.currency, "currency");
        addF(t.category, "category");
        wrap.appendChild(grid);

        const bCopy = el("button", "ost-btn", t.copy); bCopy.type = "button";
        bCopy.addEventListener("click", async () => {
          try {
            if (api.ui?.copyText) await api.ui.copyText(outArea.value);
            else await navigator.clipboard.writeText(outArea.value);
            api.toast(t.copied, "ok");
          } catch { api.toast("Copy failed", "error"); }
        });
        const act = el("div", "ost-actions"); act.append(bDetect, bCopy);
        wrap.appendChild(act);

        outArea = el("textarea", "ost-textarea"); outArea.readOnly = true;
        wrap.appendChild(outArea);

        // Custom template form
        wrap.appendChild(el("strong", "", t.customTitle));
        const cg = el("div", "ost-grid");
        const idIn = el("input", "ost-input"); idIn.placeholder = t.customId;
        const hIn = el("input", "ost-input"); hIn.placeholder = t.customHost;
        const bAdd = el("button", "ost-btn", t.addTpl); bAdd.type = "button";
        bAdd.disabled = !canWrite;
        bAdd.addEventListener("click", async () => {
          if (!templatesLoaded || templatesError || busy) { api.toast(t.loadErr, "error"); return; }
          const id = idIn.value.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "");
          const host = hIn.value.trim().toLowerCase().replace(/^https?:\/\//, "").split("/")[0];
          if (!id || !host) { api.toast(t.badTpl, "warn"); return; }
          const next = customTemplates.filter((x) => x.id !== id);
          next.push({ id, label: id, hosts: [host], currency: "USD", category: "" });
          if (await persistCustom(t, next)) { api.toast(t.saved, "ok"); draw(); }
        });
        cg.append(idIn, hIn, bAdd);
        wrap.appendChild(cg);

        container.appendChild(wrap);
        refreshOut();
      }

      if (typeof unsubLang === "function") unsubLang();
      unsubLang = api.i18n && api.i18n.onLangChange ? api.i18n.onLangChange((next) => {
        lang = LANGS.includes(next) ? next : "en";
        draw();
      }) : null;

      await loadTemplates();
      draw();
    },
  });
})(api);
