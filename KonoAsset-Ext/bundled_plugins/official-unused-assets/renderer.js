(function (api) {
  if (!api || !api.id) return;

  const STORAGE_KEY = "official_unused_assets_ignore_v1";
  const MAX_BYTES = 240 * 1024;
  const MAX_IGNORED = 1000;
  const LANGS = ["ja", "en", "ko", "zh-CN", "zh-TW"];
  const I18N = {
    ja: {
      title: "未使用・整理候補診断",
      sub: "未設定項目・類似名/同一 BOOTH ID 重複・長期未メモ放置を読み取り専用で診断します。",
      daysLabel: "放置日数閾値",
      rescan: "再診断",
      copyMd: "Markdown出力コピー",
      clearIgnore: "除外解除",
      ignore: "整理済み(除外)",
      total: "総アセット",
      candidates: "整理候補",
      dups: "重複疑い",
      stale: "長期放置",
      empty: "整理候補はありません。",
      copied: "診断レポートをコピーしました",
      limitErr: "容量上限(256KB)を超えるため保存できません",
      ignoreLimitErr: "除外上限(1,000件)に達しているため追加できません。不要な除外を解除してから再試行してください。",
      loadErr: "読込に失敗しました",
      loadSettingsErr: "設定の読み込みに失敗しました。既存の除外設定を保護するため保存を停止しています。再読み込みしてください。",
      saveErr: "設定の保存に失敗しました。",
      retry: "再読み込み",
      rTag: "タグ未設定",
      rCat: "カテゴリ未設定",
      rMemo: "メモ未設定",
      rAvatar: "対応アバター未設定",
      rDupBooth: "同一BOOTH ID重複",
      rDupName: "類似名重複候補",
      rStale: "長期メモ未記入",
    },
    en: {
      title: "Unused & Cleanup Diagnostics",
      sub: "Non-destructive scan for missing metadata, duplicate candidates, and stale assets.",
      daysLabel: "Stale threshold (days)",
      rescan: "Rescan",
      copyMd: "Copy Markdown Report",
      clearIgnore: "Clear Ignores",
      ignore: "Ignore",
      total: "Total",
      candidates: "Candidates",
      dups: "Duplicates",
      stale: "Stale",
      empty: "No cleanup candidates found.",
      copied: "Copied diagnostics report",
      limitErr: "Cannot save: exceeds 256KB limit",
      ignoreLimitErr: "Cannot ignore more than 1,000 assets. Clear existing ignores before adding more.",
      loadErr: "Load failed",
      loadSettingsErr: "Failed to load saved settings. Saving is disabled to protect existing ignores. Please reload.",
      saveErr: "Failed to save settings.",
      retry: "Reload",
      rTag: "No tags",
      rCat: "No category",
      rMemo: "No memo",
      rAvatar: "No supported avatars",
      rDupBooth: "Duplicate BOOTH ID",
      rDupName: "Similar name candidate",
      rStale: "Old & no memo",
    },
    ko: {
      title: "미사용·정리 후보 진단",
      sub: "누락된 메타데이터, 중복 후보, 장기 방치 항목을 읽기 전용으로 진단합니다.",
      daysLabel: "방치 기준(일)",
      rescan: "재진단",
      copyMd: "Markdown 복사",
      clearIgnore: "제외 초기화",
      ignore: "제외",
      total: "전체",
      candidates: "후보",
      dups: "중복 의심",
      stale: "장기 방치",
      empty: "정리 후보가 없습니다.",
      copied: "리포트를 복사했습니다",
      limitErr: "256KB 한도 초과",
      ignoreLimitErr: "제외 항목은 최대 1,000개까지 저장할 수 있습니다.",
      loadErr: "불러오기 실패",
      loadSettingsErr: "설정을 불러오지 못했습니다. 기존 제외 설정을 보호하기 위해 저장이 중지되었습니다. 다시 불러와 주세요.",
      saveErr: "설정 저장에 실패했습니다.",
      retry: "다시 불러오기",
      rTag: "태그 없음",
      rCat: "카테고리 없음",
      rMemo: "메모 없음",
      rAvatar: "대응 아바타 없음",
      rDupBooth: "동일 BOOTH ID",
      rDupName: "유사 이름 중복",
      rStale: "장기 메모 미기입",
    },
    "zh-CN": {
      title: "未使用与整理候选诊断",
      sub: "只读检测缺失信息、疑似重复及长期无备注资源。",
      daysLabel: "放置天数阈值",
      rescan: "重新诊断",
      copyMd: "复制 Markdown 报告",
      clearIgnore: "清除忽略",
      ignore: "忽略",
      total: "总数",
      candidates: "候选",
      dups: "疑似重复",
      stale: "长期放置",
      empty: "没有整理候选。",
      copied: "已复制诊断报告",
      limitErr: "超过 256KB 上限",
      ignoreLimitErr: "忽略列表已达到上限（1,000 项），无法继续添加。",
      loadErr: "加载失败",
      loadSettingsErr: "加载设置失败。为保护已有忽略列表已禁用保存，请重新加载。",
      saveErr: "保存设置失败。",
      retry: "重新加载",
      rTag: "无标签",
      rCat: "无分类",
      rMemo: "无备注",
      rAvatar: "无支持模型",
      rDupBooth: "重复 BOOTH ID",
      rDupName: "相似名称候选",
      rStale: "长期无备注",
    },
    "zh-TW": {
      title: "未使用與整理候選診斷",
      sub: "唯讀偵測缺漏資訊、疑似重複及長期無備註資源。",
      daysLabel: "放置天數閾值",
      rescan: "重新診斷",
      copyMd: "複製 Markdown 報告",
      clearIgnore: "清除忽略",
      ignore: "忽略",
      total: "總數",
      candidates: "候選",
      dups: "疑似重複",
      stale: "長期放置",
      empty: "沒有整理候選。",
      copied: "已複製診斷報告",
      limitErr: "超過 256KB 上限",
      ignoreLimitErr: "忽略清單已達上限（1,000 項），無法繼續新增。",
      loadErr: "載入失敗",
      loadSettingsErr: "載入設定失敗。為保護既有忽略清單已停用儲存，請重新載入。",
      saveErr: "儲存設定失敗。",
      retry: "重新載入",
      rTag: "無標籤",
      rCat: "無分類",
      rMemo: "無備註",
      rAvatar: "無支援模型",
      rDupBooth: "重複 BOOTH ID",
      rDupName: "相似名稱候選",
      rStale: "長期無備註",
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
  function normName(s) {
    return String(s || "").toLowerCase().replace(/[\s_\-\[\]()（）【】]/g, "");
  }

  let unsubLang = null;
  if (api.dispose) {
    api.dispose(() => { if (typeof unsubLang === "function") { unsubLang(); unsubLang = null; } });
  }

  api.ui.registerSettingsPanel({
    id: "unused-assets-panel",
    title: I18N[getLang()].title,
    async render(container) {
      let lang = getLang();
      let items = [];
      let staleDays = 180;
      let ignored = [];
      let settingsLoaded = false;
      let settingsError = false;
      let busy = false;

      async function loadSettings() {
        try {
          const saved = await api.storage.get(STORAGE_KEY);
          if (saved === undefined || saved === null) {
            ignored = [];
            staleDays = 180;
          } else if (saved && typeof saved === "object" && !Array.isArray(saved)) {
            if (saved.ignored !== undefined && (!Array.isArray(saved.ignored) || !saved.ignored.every((x) => typeof x === "string"))) {
              throw new Error("Invalid ignored list");
            }
            if (saved.staleDays !== undefined && (typeof saved.staleDays !== "number" || !Number.isFinite(saved.staleDays) || saved.staleDays <= 0)) {
              throw new Error("Invalid staleDays");
            }
            ignored = Array.isArray(saved.ignored) ? saved.ignored.slice() : [];
            staleDays = typeof saved.staleDays === "number" ? saved.staleDays : 180;
          } else {
            throw new Error("Invalid settings format");
          }
          settingsLoaded = true;
          settingsError = false;
          return true;
        } catch {
          settingsLoaded = false;
          settingsError = true;
          return false;
        }
      }

      async function saveIgnore(t, nextIgnored, nextDays) {
        if (!settingsLoaded || settingsError) {
          api.toast(t.loadSettingsErr, "error");
          return false;
        }
        if (nextIgnored.length > MAX_IGNORED) {
          api.toast(t.ignoreLimitErr, "error");
          return false;
        }
        const data = { ignored: nextIgnored.slice(), staleDays: nextDays };
        if (utf8Bytes(JSON.stringify(data)) > MAX_BYTES) { api.toast(t.limitErr, "error"); return false; }
        busy = true;
        try {
          await api.storage.set(STORAGE_KEY, data);
          ignored = nextIgnored.slice();
          staleDays = nextDays;
          return true;
        } catch {
          api.toast(t.saveErr, "error");
          return false;
        } finally {
          busy = false;
        }
      }

      async function load() {
        try {
          const list = await api.assets.list();
          items = Array.isArray(list) ? list : [];
        } catch {
          items = [];
          api.toast(I18N[lang].loadErr, "error");
        }
      }

      function diagnose(t) {
        const ignoreSet = new Set(ignored);
        const boothCounts = new Map();
        const nameCounts = new Map();
        const nowMs = Date.now();

        items.forEach((a) => {
          const d = (a && a.description) || {};
          if (d.boothItemId != null && String(d.boothItemId).trim()) {
            const bid = String(d.boothItemId).trim();
            boothCounts.set(bid, (boothCounts.get(bid) || 0) + 1);
          }
          const nn = normName(d.name || (a && a.name));
          if (nn.length >= 2) nameCounts.set(nn, (nameCounts.get(nn) || 0) + 1);
        });

        let dupCount = 0;
        let staleCount = 0;
        const rows = [];

        items.forEach((a) => {
          const id = String((a && a.id) || "");
          if (!id || ignoreSet.has(id)) return;
          const d = (a && a.description) || {};
          const type = String((a && a.assetType) || "Other");
          const tags = Array.isArray(d.tags) ? d.tags : [];
          const avatars = Array.isArray(a && a.supportedAvatars) ? a.supportedAvatars : [];
          const cat = String((a && a.category) || "").trim();
          const memo = String(d.memo || "").trim();
          const reasons = [];
          let score = 0;

          if (!tags.length) { reasons.push(t.rTag); score += 20; }
          if (type !== "Avatar" && !cat) { reasons.push(t.rCat); score += 15; }
          if (type === "AvatarWearable" && !avatars.length) { reasons.push(t.rAvatar); score += 20; }
          if (!memo) { reasons.push(t.rMemo); score += 10; }

          const bid = d.boothItemId != null ? String(d.boothItemId).trim() : "";
          const nn = normName(d.name || (a && a.name));
          let isDup = false;
          if (bid && (boothCounts.get(bid) || 0) > 1) { reasons.push(t.rDupBooth); score += 35; isDup = true; }
          else if (nn.length >= 2 && (nameCounts.get(nn) || 0) > 1) { reasons.push(t.rDupName); score += 25; isDup = true; }
          if (isDup) dupCount++;

          const createdRaw = (a && (a.createdAt || d.createdAt)) || 0;
          const createdMs = typeof createdRaw === "number" ? (createdRaw < 1e12 ? createdRaw * 1000 : createdRaw) : Date.parse(String(createdRaw || ""));
          if (!memo && Number.isFinite(createdMs) && createdMs > 0) {
            const ageDays = (nowMs - createdMs) / 86400000;
            if (ageDays >= staleDays) { reasons.push(t.rStale + " (" + Math.floor(ageDays) + "d)"); score += 30; staleCount++; }
          }

          if (score > 0) rows.push({ id, name: String(d.name || id), score, reasons });
        });

        rows.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
        return { rows, dupCount, staleCount };
      }

      function draw() {
        const t = I18N[lang];
        const { rows, dupCount, staleCount } = diagnose(t);
        container.textContent = "";
        const wrap = el("div", "oua-wrap");
        wrap.append(el("h3", "oua-title", t.title), el("p", "oua-sub", t.sub));

        if (settingsError) {
          const banner = el("div", "oua-banner oua-error");
          banner.setAttribute && banner.setAttribute("role", "alert");
          banner.appendChild(el("span", "oua-banner-text", t.loadSettingsErr));
          const bRetry = el("button", "oua-btn", t.retry);
          bRetry.type = "button";
          bRetry.disabled = busy;
          bRetry.addEventListener("click", async () => {
            if (busy) return;
            busy = true;
            try {
              await loadSettings();
            } finally {
              busy = false;
            }
            draw();
          });
          banner.appendChild(bRetry);
          wrap.appendChild(banner);
        }

        const stats = el("div", "oua-stats");
        [[t.total, items.length], [t.candidates, rows.length], [t.dups, dupCount], [t.stale, staleCount]].forEach(([lbl, num]) => {
          const box = el("div", "oua-stat");
          box.append(el("div", "oua-num", String(num)), el("div", "oua-lbl", lbl));
          stats.appendChild(box);
        });
        wrap.appendChild(stats);

        const canWrite = settingsLoaded && !settingsError && !busy;
        const ctrl = el("div", "oua-controls");
        ctrl.appendChild(el("span", "", t.daysLabel));
        const dIn = el("input", "oua-input"); dIn.type = "number"; dIn.min = "1"; dIn.value = String(staleDays);
        dIn.disabled = !canWrite;
        dIn.addEventListener("change", async () => {
          if (!settingsLoaded || settingsError || busy) {
            dIn.value = String(staleDays);
            api.toast(t.loadSettingsErr, "error");
            return;
          }
          const nextDays = Math.max(1, Number(dIn.value) || 180);
          await saveIgnore(t, ignored, nextDays);
          draw();
        });
        const bScan = el("button", "oua-btn primary", t.rescan); bScan.type = "button";
        bScan.addEventListener("click", async () => { await load(); draw(); });
        const bMd = el("button", "oua-btn", t.copyMd); bMd.type = "button";
        bMd.addEventListener("click", async () => {
          const md = ["# " + t.title, "", ...rows.map((r) => "- **[" + r.score + "]** " + r.name + " — " + r.reasons.join(", "))].join("\n");
          try {
            if (api.ui?.copyText) await api.ui.copyText(md);
            else await navigator.clipboard.writeText(md);
            api.toast(t.copied, "ok");
          } catch { api.toast("Copy failed", "error"); }
        });
        const bClr = el("button", "oua-btn", t.clearIgnore + " (" + ignored.length + ")"); bClr.type = "button";
        bClr.disabled = !canWrite;
        bClr.addEventListener("click", async () => {
          if (!settingsLoaded || settingsError || busy) { api.toast(t.loadSettingsErr, "error"); return; }
          await saveIgnore(t, [], staleDays);
          draw();
        });
        ctrl.append(dIn, bScan, bMd, bClr);
        wrap.appendChild(ctrl);

        const listEl = el("div", "oua-list");
        if (!rows.length) {
          listEl.appendChild(el("div", "oua-sub", t.empty));
        } else {
          rows.slice(0, 100).forEach((r) => {
            const row = el("div", "oua-item");
            const left = el("div", "");
            left.append(el("span", "oua-score", String(r.score)), el("strong", "", r.name), el("div", "oua-reasons", r.reasons.join(" / ")));
            const btn = el("button", "oua-btn", t.ignore); btn.type = "button";
            btn.disabled = !canWrite;
            btn.addEventListener("click", async () => {
              if (!settingsLoaded || settingsError || busy) { api.toast(t.loadSettingsErr, "error"); return; }
              if (ignored.includes(r.id)) return;
              if (ignored.length >= MAX_IGNORED) {
                api.toast(t.ignoreLimitErr, "error");
                return;
              }
              const nextIgnored = ignored.concat([r.id]);
              await saveIgnore(t, nextIgnored, staleDays);
              draw();
            });
            row.append(left, btn);
            listEl.appendChild(row);
          });
        }
        wrap.appendChild(listEl);
        container.appendChild(wrap);
      }

      if (typeof unsubLang === "function") unsubLang();
      unsubLang = api.i18n && api.i18n.onLangChange ? api.i18n.onLangChange((next) => {
        lang = LANGS.includes(next) ? next : "en";
        draw();
      }) : null;

      await loadSettings();
      await load();
      draw();
    },
  });
})(api);
