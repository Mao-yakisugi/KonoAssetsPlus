(function (api) {
  if (!api || !api.id) return;

  const STORAGE_KEY = "official_license_credits_prefs_v1";
  const MAX_BYTES = 240 * 1024;
  const LANGS = ["ja", "en", "ko", "zh-CN", "zh-TW"];
  const I18N = {
    ja: {
      title: "ライセンス・クレジット出力",
      sub: "登録アセットを種別・タグ・規約条件で絞り込み、各形式でクレジットを出力します。",
      search: "名前・作者・タグで検索...",
      allTypes: "すべての種別",
      allTags: "すべてのタグ",
      commercial: "商用OK",
      modify: "改変OK",
      redist: "再配布OK",
      credit: "クレジット必須",
      fmtMd: "Markdown一覧",
      fmtTxt: "テキスト箇条書き",
      fmtVrc: "VRChat/動画概要欄",
      fmtCsv: "CSV",
      header: "カスタムヘッダー",
      footer: "カスタムフッター",
      save: "設定保存",
      reload: "再読込",
      copy: "コピー",
      dl: "ダウンロード",
      count: "該当",
      empty: "対象アセットはありません。",
      copied: "クレジットをコピーしました",
      copyErr: "コピーに失敗しました",
      saved: "設定を保存しました",
      limitErr: "容量上限(256KB)を超えるため保存できません",
      loadErr: "アセット読込に失敗しました",
      loadPrefsErr: "設定の読み込みに失敗しました。既存の設定を保護するため保存を停止しています。再読み込みしてください。",
      saveErr: "設定の保存に失敗しました。",
      retry: "再読み込み",
      dlOk: "ダウンロードを開始しました",
      dHeader: "## Credits",
      dFooter: "制作者の皆様に感謝します。",
      col: ["アセット名", "作者", "種別", "URL", "ライセンス条件"],
      flg: { c: "商用OK", m: "改変OK", r: "再配布OK", cr: "クレジット必須" },
    },
    en: {
      title: "License & Credits Exporter",
      sub: "Filter assets by type, tag, and license terms, then export credits.",
      search: "Search name, creator, tag...",
      allTypes: "All types",
      allTags: "All tags",
      commercial: "Commercial OK",
      modify: "Modify OK",
      redist: "Redistribute OK",
      credit: "Credit required",
      fmtMd: "Markdown List",
      fmtTxt: "Plain Text Bullets",
      fmtVrc: "VRChat / Video Credits",
      fmtCsv: "CSV",
      header: "Custom Header",
      footer: "Custom Footer",
      save: "Save Prefs",
      reload: "Reload",
      copy: "Copy",
      dl: "Download",
      count: "Matches",
      empty: "No matching assets.",
      copied: "Copied credits",
      copyErr: "Copy failed",
      saved: "Saved preferences",
      limitErr: "Cannot save: exceeds 256KB limit",
      loadErr: "Failed to load assets",
      loadPrefsErr: "Failed to load saved preferences. Saving is disabled to protect existing settings. Please reload.",
      saveErr: "Failed to save preferences.",
      retry: "Reload",
      dlOk: "Download started",
      dHeader: "## Credits",
      dFooter: "Thanks to all creators!",
      col: ["Name", "Creator", "Type", "URL", "License Terms"],
      flg: { c: "Commercial OK", m: "Modify OK", r: "Redistribute OK", cr: "Credit Required" },
    },
    ko: {
      title: "라이선스·크레딧 내보내기",
      sub: "에셋을 유형·태그·약관 조건으로 필터링하여 크레딧을 출력합니다.",
      search: "이름·제작자·태그 검색...",
      allTypes: "모든 유형",
      allTags: "모든 태그",
      commercial: "상업OK",
      modify: "수정OK",
      redist: "재배포OK",
      credit: "크레딧 필수",
      fmtMd: "Markdown 목록",
      fmtTxt: "텍스트 목록",
      fmtVrc: "VRChat/영상 설명란",
      fmtCsv: "CSV",
      header: "사용자 헤더",
      footer: "사용자 푸터",
      save: "설정 저장",
      reload: "새로고침",
      copy: "복사",
      dl: "다운로드",
      count: "일치",
      empty: "해당 에셋이 없습니다.",
      copied: "크레딧을 복사했습니다",
      copyErr: "복사 실패",
      saved: "설정을 저장했습니다",
      limitErr: "256KB 한도 초과로 저장할 수 없습니다",
      loadErr: "에셋 불러오기 실패",
      loadPrefsErr: "설정을 불러오지 못했습니다. 기존 설정을 보호하기 위해 저장이 중지되었습니다. 다시 불러와 주세요.",
      saveErr: "설정 저장에 실패했습니다.",
      retry: "다시 불러오기",
      dlOk: "다운로드를 시작했습니다",
      dHeader: "## Credits",
      dFooter: "제작자분들께 감사드립니다.",
      col: ["에셋 이름", "제작자", "유형", "URL", "라이선스 조건"],
      flg: { c: "상업OK", m: "수정OK", r: "재배포OK", cr: "크레딧 필수" },
    },
    "zh-CN": {
      title: "许可证与署名导出",
      sub: "按类型、标签与协议筛选资源并导出署名列表。",
      search: "搜索名称、作者、标签...",
      allTypes: "所有类型",
      allTags: "所有标签",
      commercial: "允许商用",
      modify: "允许修改",
      redist: "允许再分发",
      credit: "须署名",
      fmtMd: "Markdown 列表",
      fmtTxt: "纯文本列表",
      fmtVrc: "VRChat/视频简介",
      fmtCsv: "CSV",
      header: "自定义页眉",
      footer: "自定义页脚",
      save: "保存设置",
      reload: "重新加载",
      copy: "复制",
      dl: "下载",
      count: "匹配",
      empty: "没有匹配的资源。",
      copied: "已复制署名列表",
      copyErr: "复制失败",
      saved: "已保存设置",
      limitErr: "超过 256KB 上限，无法保存",
      loadErr: "加载资源失败",
      loadPrefsErr: "加载设置失败。为保护已有设置已禁用保存，请重新加载。",
      saveErr: "保存设置失败。",
      retry: "重新加载",
      dlOk: "已开始下载",
      dHeader: "## Credits",
      dFooter: "感谢所有创作者。",
      col: ["名称", "作者", "类型", "URL", "许可条件"],
      flg: { c: "允许商用", m: "允许修改", r: "允许再分发", cr: "须署名" },
    },
    "zh-TW": {
      title: "授權與署名匯出",
      sub: "依類型、標籤與條款篩選資源並匯出署名清單。",
      search: "搜尋名稱、作者、標籤...",
      allTypes: "所有類型",
      allTags: "所有標籤",
      commercial: "允許商用",
      modify: "允許修改",
      redist: "允許再散布",
      credit: "須署名",
      fmtMd: "Markdown 清單",
      fmtTxt: "純文字清單",
      fmtVrc: "VRChat/影片說明欄",
      fmtCsv: "CSV",
      header: "自訂頁首",
      footer: "自訂頁尾",
      save: "儲存設定",
      reload: "重新載入",
      copy: "複製",
      dl: "下載",
      count: "符合",
      empty: "沒有符合的資源。",
      copied: "已複製署名清單",
      copyErr: "複製失敗",
      saved: "已儲存設定",
      limitErr: "超過 256KB 上限，無法儲存",
      loadErr: "載入資源失敗",
      loadPrefsErr: "載入設定失敗。為保護既有設定已停用儲存，請重新載入。",
      saveErr: "儲存設定失敗。",
      retry: "重新載入",
      dlOk: "已開始下載",
      dHeader: "## Credits",
      dFooter: "感謝所有創作者。",
      col: ["名稱", "作者", "類型", "URL", "授權條件"],
      flg: { c: "允許商用", m: "允許修改", r: "允許再散布", cr: "須署名" },
    },
  };

  function getLang() {
    const raw = api.i18n && api.i18n.getLang ? api.i18n.getLang() : "ja";
    return LANGS.includes(raw) ? raw : "en";
  }
  function utf8Bytes(str) {
    return typeof TextEncoder !== "undefined"
      ? new TextEncoder().encode(str).length
      : unescape(encodeURIComponent(str)).length;
  }
  function safeUrl(raw) {
    if (typeof raw !== "string") return "";
    const s = raw.trim();
    if (!s) return "";
    try {
      const u = new URL(s);
      return u.protocol === "https:" || u.protocol === "http:" ? u.href : "";
    } catch {
      return "";
    }
  }
  function csvCell(v) {
    const s = String(v == null ? "" : v);
    const safe = /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
    return '"' + safe.replace(/"/g, '""') + '"';
  }
  function normalize(a) {
    const d = (a && a.description) || {};
    const ex = (a && a.extra) || {};
    const lic = (a && a.license) || {};
    const boothId = d.boothItemId != null && /^\d+$/.test(String(d.boothItemId).trim())
      ? String(d.boothItemId).trim()
      : "";
    const url = safeUrl(ex.booth_shop_url || d.url || (a && a.url) || "")
      || (boothId ? "https://booth.pm/ja/items/" + boothId : "");
    return {
      id: String((a && a.id) || ""),
      name: String(d.name || (a && a.name) || "Untitled"),
      creator: String(d.creator || (a && a.creator) || ""),
      type: String((a && a.assetType) || "Other"),
      tags: Array.isArray(d.tags) ? d.tags.filter((x) => typeof x === "string") : [],
      url,
      price: a && a.meta && a.meta.price != null ? a.meta.price : null,
      lic: {
        commercial: lic.allow_commercial === "ok",
        modify: lic.allow_modify === "ok",
        redist: lic.allow_redistribute === "ok",
        credit: lic.require_credit === "required",
        raw: lic,
      },
    };
  }
  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  let unsubLang = null;
  if (api.dispose) {
    api.dispose(() => {
      if (typeof unsubLang === "function") {
        unsubLang();
        unsubLang = null;
      }
    });
  }

  api.ui.registerSettingsPanel({
    id: "license-credits-panel",
    title: I18N[getLang()].title,
    async render(container) {
      let lang = getLang();
      let items = [];
      let prefs = { format: "markdown", header: I18N[lang].dHeader, footer: I18N[lang].dFooter };
      const filters = { q: "", type: "", tag: "", commercial: false, modify: false, redist: false, credit: false };
      let prefsLoaded = false;
      let prefsError = false;
      let busy = false;

      async function loadPrefs() {
        try {
          const saved = await api.storage.get(STORAGE_KEY);
          if (saved === undefined || saved === null) {
            prefs = { format: "markdown", header: I18N[lang].dHeader, footer: I18N[lang].dFooter };
          } else if (saved && typeof saved === "object" && !Array.isArray(saved)) {
            const next = { format: "markdown", header: I18N[lang].dHeader, footer: I18N[lang].dFooter };
            if (saved.format !== undefined) {
              if (!["markdown", "text", "vrc", "csv"].includes(saved.format)) throw new Error("Invalid format");
              next.format = saved.format;
            }
            if (saved.header !== undefined) {
              if (typeof saved.header !== "string") throw new Error("Invalid header");
              next.header = saved.header;
            }
            if (saved.footer !== undefined) {
              if (typeof saved.footer !== "string") throw new Error("Invalid footer");
              next.footer = saved.footer;
            }
            prefs = next;
          } else {
            throw new Error("Invalid prefs format");
          }
          prefsLoaded = true;
          prefsError = false;
          return true;
        } catch {
          prefsLoaded = false;
          prefsError = true;
          return false;
        }
      }

      async function reloadAssets() {
        try {
          const list = await api.assets.list();
          items = (Array.isArray(list) ? list : []).map(normalize);
        } catch {
          items = [];
          api.toast(I18N[lang].loadErr, "error");
        }
      }

      function filtered() {
        const q = filters.q.trim().toLowerCase();
        return items.filter((a) => {
          if (filters.type && a.type !== filters.type) return false;
          if (filters.tag && !a.tags.includes(filters.tag)) return false;
          if (filters.commercial && !a.lic.commercial) return false;
          if (filters.modify && !a.lic.modify) return false;
          if (filters.redist && !a.lic.redist) return false;
          if (filters.credit && !a.lic.credit) return false;
          if (q && !(a.name + " " + a.creator + " " + a.tags.join(" ")).toLowerCase().includes(q)) return false;
          return true;
        });
      }

      function licLabel(a, t) {
        const parts = [];
        if (a.lic.commercial) parts.push(t.flg.c);
        if (a.lic.modify) parts.push(t.flg.m);
        if (a.lic.redist) parts.push(t.flg.r);
        if (a.lic.credit) parts.push(t.flg.cr);
        return parts.join(" / ") || "-";
      }

      function formatOutput(list, t) {
        if (prefs.format === "csv") {
          const rows = [t.col.map(csvCell).join(",")];
          list.forEach((a) => rows.push([a.name, a.creator, a.type, a.url, licLabel(a, t)].map(csvCell).join(",")));
          return rows.join("\n");
        }
        const out = [];
        if (prefs.header.trim()) out.push(prefs.header.trim());
        if (!list.length) {
          out.push(t.empty);
        } else if (prefs.format === "markdown") {
          list.forEach((a) => {
            const label = a.url ? "[" + a.name + "](" + a.url + ")" : a.name;
            out.push("- " + label + (a.creator ? " by " + a.creator : "") + " (" + licLabel(a, t) + ")");
          });
        } else if (prefs.format === "text") {
          list.forEach((a) => out.push("• " + a.name + (a.creator ? " / " + a.creator : "") + (a.url ? " " + a.url : "")));
        } else {
          list.forEach((a) => out.push((a.creator ? a.creator + " - " : "") + a.name + (a.url ? " " + a.url : "")));
        }
        if (prefs.footer.trim()) out.push("", prefs.footer.trim());
        return out.join("\n");
      }

      let outArea = null;
      let badge = null;
      function updateOutput() {
        const t = I18N[lang];
        const list = filtered();
        if (badge) badge.textContent = t.count + ": " + list.length;
        if (outArea) outArea.value = formatOutput(list, t);
      }

      function draw() {
        const t = I18N[lang];
        container.textContent = "";
        const wrap = el("div", "olc-wrap");
        wrap.append(el("h3", "olc-title", t.title), el("p", "olc-sub", t.sub));

        if (prefsError) {
          const banner = el("div", "olc-banner olc-error");
          banner.setAttribute && banner.setAttribute("role", "alert");
          banner.appendChild(el("span", "olc-banner-text", t.loadPrefsErr));
          const bRetry = el("button", "olc-btn", t.retry);
          bRetry.type = "button";
          bRetry.disabled = busy;
          bRetry.addEventListener("click", async () => {
            if (busy) return;
            busy = true;
            try {
              await loadPrefs();
            } finally {
              busy = false;
            }
            draw();
          });
          banner.appendChild(bRetry);
          wrap.appendChild(banner);
        }

        const grid = el("div", "olc-grid");
        const qIn = el("input", "olc-input");
        qIn.type = "search";
        qIn.placeholder = t.search;
        qIn.value = filters.q;
        qIn.addEventListener("input", () => { filters.q = qIn.value; updateOutput(); });

        const typeSel = el("select", "olc-select");
        const oAllType = el("option", "", t.allTypes); oAllType.value = ""; typeSel.appendChild(oAllType);
        Array.from(new Set(items.map((a) => a.type))).sort().forEach((tp) => {
          const o = el("option", "", tp); o.value = tp; typeSel.appendChild(o);
        });
        typeSel.value = filters.type;
        typeSel.addEventListener("change", () => { filters.type = typeSel.value; updateOutput(); });

        const tagSel = el("select", "olc-select");
        const oAllTag = el("option", "", t.allTags); oAllTag.value = ""; tagSel.appendChild(oAllTag);
        Array.from(new Set(items.flatMap((a) => a.tags))).sort().forEach((tg) => {
          const o = el("option", "", tg); o.value = tg; tagSel.appendChild(o);
        });
        tagSel.value = filters.tag;
        tagSel.addEventListener("change", () => { filters.tag = tagSel.value; updateOutput(); });

        const fmtSel = el("select", "olc-select");
        [["markdown", t.fmtMd], ["text", t.fmtTxt], ["vrc", t.fmtVrc], ["csv", t.fmtCsv]].forEach(([v, lbl]) => {
          const o = el("option", "", lbl); o.value = v; fmtSel.appendChild(o);
        });
        fmtSel.value = prefs.format;
        fmtSel.addEventListener("change", () => { prefs.format = fmtSel.value; updateOutput(); });

        grid.append(qIn, typeSel, tagSel, fmtSel);
        wrap.appendChild(grid);

        const flags = el("div", "olc-flags");
        [["commercial", t.commercial], ["modify", t.modify], ["redist", t.redist], ["credit", t.credit]].forEach(([k, lbl]) => {
          const l = el("label", "olc-check");
          const cb = el("input"); cb.type = "checkbox"; cb.checked = filters[k];
          cb.addEventListener("change", () => { filters[k] = cb.checked; updateOutput(); });
          l.append(cb, el("span", "", lbl));
          flags.appendChild(l);
        });
        badge = el("span", "olc-badge", "");
        flags.appendChild(badge);
        wrap.appendChild(flags);

        const hf = el("div", "olc-grid");
        const hF = el("label", "olc-field"); hF.append(el("span", "", t.header));
        const hIn = el("input", "olc-input"); hIn.value = prefs.header;
        hIn.addEventListener("input", () => { prefs.header = hIn.value; updateOutput(); });
        hF.appendChild(hIn);
        const fF = el("label", "olc-field"); fF.append(el("span", "", t.footer));
        const fIn = el("input", "olc-input"); fIn.value = prefs.footer;
        fIn.addEventListener("input", () => { prefs.footer = fIn.value; updateOutput(); });
        fF.appendChild(fIn);
        hf.append(hF, fF);
        wrap.appendChild(hf);

        const acts = el("div", "olc-actions");
        const bReload = el("button", "olc-btn", t.reload); bReload.type = "button";
        bReload.addEventListener("click", async () => { await reloadAssets(); draw(); });

        const bSave = el("button", "olc-btn", t.save); bSave.type = "button";
        bSave.disabled = !prefsLoaded || prefsError || busy;
        bSave.addEventListener("click", async () => {
          if (!prefsLoaded || prefsError || busy) { api.toast(t.loadPrefsErr, "error"); return; }
          const raw = JSON.stringify(prefs);
          if (utf8Bytes(raw) > MAX_BYTES) { api.toast(t.limitErr, "error"); return; }
          busy = true;
          try {
            await api.storage.set(STORAGE_KEY, prefs);
            api.toast(t.saved, "ok");
          } catch {
            api.toast(t.saveErr, "error");
          } finally {
            busy = false;
          }
        });

        const bCopy = el("button", "olc-btn primary", t.copy); bCopy.type = "button";
        bCopy.addEventListener("click", async () => {
          try {
            if (api.ui?.copyText) await api.ui.copyText(outArea.value);
            else await navigator.clipboard.writeText(outArea.value);
            api.toast(t.copied, "ok");
          } catch { api.toast(t.copyErr, "error"); }
        });

        const bDl = el("button", "olc-btn", t.dl); bDl.type = "button";
        bDl.addEventListener("click", async () => {
          const ext = prefs.format === "csv" ? "csv" : prefs.format === "markdown" ? "md" : "txt";
          try {
            if (api.ui?.downloadFile) {
              await api.ui.downloadFile("credits." + ext, outArea.value);
            } else {
              const blob = new Blob([outArea.value], { type: "text/plain;charset=utf-8" });
              const u = URL.createObjectURL(blob);
              const a = document.createElement("a"); a.href = u; a.download = "credits." + ext; a.click();
              setTimeout(() => URL.revokeObjectURL(u), 1000);
            }
            api.toast(t.dlOk, "ok");
          } catch { api.toast("Download failed", "error"); }
        });
        acts.append(bReload, bSave, bCopy, bDl);
        wrap.appendChild(acts);

        outArea = el("textarea", "olc-textarea");
        outArea.readOnly = true;
        wrap.appendChild(outArea);

        container.appendChild(wrap);
        updateOutput();
      }

      if (typeof unsubLang === "function") unsubLang();
      unsubLang = api.i18n && api.i18n.onLangChange ? api.i18n.onLangChange((next) => {
        lang = LANGS.includes(next) ? next : "en";
        draw();
      }) : null;

      await loadPrefs();
      await reloadAssets();
      draw();
    },
  });
})(api);
