(function (api) {
  if (!api || !api.id) return;

  const STORAGE_KEY = "official_update_diff_snapshots_v1";
  const MAX_BYTES = 240 * 1024;
  const MAX_SNAPSHOTS = 6;
  const LANGS = ["ja", "en", "ko", "zh-CN", "zh-TW"];
  const I18N = {
    ja: {
      title: "更新差分ビュー",
      sub: "ライブラリ構成スナップショットを世代保存し、追加・削除・変更の差分を色分け表示します。",
      saveSnap: "現在をスナップショット保存",
      oldLabel: "旧スナップショット",
      newLabel: "比較先",
      current: "現在のライブラリ",
      compare: "差分比較",
      copyMd: "差分Markdownコピー",
      manualTitle: "手動ファイルリスト比較（改行区切り）",
      manualOld: "旧ファイル一覧",
      manualNew: "新ファイル一覧",
      manualCmp: "リスト差分比較",
      saved: "スナップショットを保存しました",
      limitErr: "容量上限(256KB)のため古い世代を削除して調整してください",
      noSnap: "スナップショットが未保存です",
      copied: "差分 Markdown をコピーしました",
      noDiff: "差分はありません。",
      added: "追加",
      removed: "削除",
      changed: "変更",
      retry: "再読み込み",
      loadHistoryErr: "履歴の読み込みに失敗しました。既存履歴を保護するため保存を停止しています。再読み込みしてください。",
      loadAssetsErr: "現在のライブラリ一覧の取得に失敗しました。再試行してください。",
      saveErr: "スナップショットの保存に失敗しました。",
    },
    en: {
      title: "Update Diff View",
      sub: "Save library snapshots and inspect added, removed, and changed items.",
      saveSnap: "Save Current Snapshot",
      oldLabel: "Old Snapshot",
      newLabel: "Compare With",
      current: "Current Library",
      compare: "Compare",
      copyMd: "Copy Diff Markdown",
      manualTitle: "Manual File List Diff (one per line)",
      manualOld: "Old files",
      manualNew: "New files",
      manualCmp: "Diff Lists",
      saved: "Snapshot saved",
      limitErr: "Storage limit (256KB) reached",
      noSnap: "No snapshots saved yet",
      copied: "Copied diff Markdown",
      noDiff: "No differences found.",
      added: "Added",
      removed: "Removed",
      changed: "Changed",
      retry: "Reload",
      loadHistoryErr: "Failed to load snapshot history. Saving is disabled to protect existing snapshots. Please reload.",
      loadAssetsErr: "Failed to load the current asset list. Please try again.",
      saveErr: "Failed to save snapshot.",
    },
    ko: {
      title: "업데이트 차이 보기",
      sub: "라이브러리 스냅샷을 저장하고 추가·삭제·변경 차이를 비교합니다.",
      saveSnap: "현재 스냅샷 저장",
      oldLabel: "이전 스냅샷",
      newLabel: "비교 대상",
      current: "현재 라이브러리",
      compare: "비교",
      copyMd: "Markdown 복사",
      manualTitle: "수동 파일 목록 비교(줄바꿈 구분)",
      manualOld: "이전 파일 목록",
      manualNew: "새 파일 목록",
      manualCmp: "목록 비교",
      saved: "스냅샷을 저장했습니다",
      limitErr: "256KB 한도에 도달했습니다",
      noSnap: "저장된 스냅샷이 없습니다",
      copied: "차이 Markdown을 복사했습니다",
      noDiff: "차이가 없습니다.",
      added: "추가",
      removed: "삭제",
      changed: "변경",
      retry: "다시 불러오기",
      loadHistoryErr: "스냅샷 기록을 불러오지 못했습니다. 기존 기록을 보호하기 위해 저장이 중지되었습니다. 다시 불러와 주세요.",
      loadAssetsErr: "현재 라이브러리 목록을 불러오지 못했습니다. 다시 시도해 주세요.",
      saveErr: "스냅샷 저장에 실패했습니다.",
    },
    "zh-CN": {
      title: "更新差异视图",
      sub: "保存资源库快照，颜色区分新增、删除与变更项目。",
      saveSnap: "保存当前快照",
      oldLabel: "旧快照",
      newLabel: "对比目标",
      current: "当前资源库",
      compare: "对比差异",
      copyMd: "复制差异 Markdown",
      manualTitle: "手动文件列表对比（每行一项）",
      manualOld: "旧文件列表",
      manualNew: "新文件列表",
      manualCmp: "对比列表",
      saved: "已保存快照",
      limitErr: "已达到 256KB 存储上限",
      noSnap: "尚未保存快照",
      copied: "已复制差异 Markdown",
      noDiff: "没有差异。",
      added: "新增",
      removed: "删除",
      changed: "变更",
      retry: "重新加载",
      loadHistoryErr: "加载快照历史失败。为保护已有历史已禁用保存，请重新加载。",
      loadAssetsErr: "获取当前资源库列表失败，请重试。",
      saveErr: "保存快照失败。",
    },
    "zh-TW": {
      title: "更新差異檢視",
      sub: "儲存資源庫快照，顏色區分新增、刪除與變更項目。",
      saveSnap: "儲存目前快照",
      oldLabel: "舊快照",
      newLabel: "比對目標",
      current: "目前資源庫",
      compare: "比對差異",
      copyMd: "複製差異 Markdown",
      manualTitle: "手動檔案清單比對（每行一項）",
      manualOld: "舊檔案清單",
      manualNew: "新檔案清單",
      manualCmp: "比對清單",
      saved: "已儲存快照",
      limitErr: "已達 256KB 儲存上限",
      noSnap: "尚未儲存快照",
      copied: "已複製差異 Markdown",
      noDiff: "沒有差異。",
      added: "新增",
      removed: "刪除",
      changed: "變更",
      retry: "重新載入",
      loadHistoryErr: "載入快照歷史失敗。為保護既有歷史已停用儲存，請重新載入。",
      loadAssetsErr: "取得目前資源庫清單失敗，請重試。",
      saveErr: "儲存快照失敗。",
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
  function makeEntry(a) {
    const d = (a && a.description) || {};
    return {
      id: String((a && a.id) || ""),
      name: String(d.name || (a && a.name) || ""),
      cat: String((a && a.category) || ""),
      tags: Array.isArray(d.tags) ? d.tags.slice().sort() : [],
      avatars: Array.isArray(a && a.supportedAvatars) ? a.supportedAvatars.slice().sort() : [],
      ver: String((a && a.meta && a.meta.version) || ""),
    };
  }
  function computeAssetDiff(oldArr, newArr) {
    const oldMap = new Map(oldArr.map((x) => [x.id, x]));
    const newMap = new Map(newArr.map((x) => [x.id, x]));
    const added = [];
    const removed = [];
    const changed = [];
    newMap.forEach((nv, id) => {
      const ov = oldMap.get(id);
      if (!ov) { added.push("+ " + (nv.name || id)); return; }
      const changes = [];
      if (ov.name !== nv.name) changes.push("name: " + ov.name + " -> " + nv.name);
      if (ov.cat !== nv.cat) changes.push("cat: " + ov.cat + " -> " + nv.cat);
      if (ov.ver !== nv.ver) changes.push("ver: " + ov.ver + " -> " + nv.ver);
      if (ov.tags.join("|") !== nv.tags.join("|")) changes.push("tags");
      if (ov.avatars.join("|") !== nv.avatars.join("|")) changes.push("avatars");
      if (changes.length) changed.push("~ " + (nv.name || id) + " (" + changes.join(", ") + ")");
    });
    oldMap.forEach((ov, id) => { if (!newMap.has(id)) removed.push("- " + (ov.name || id)); });
    return { added, removed, changed };
  }
  function computeLineDiff(oldText, newText) {
    const oldSet = new Set(String(oldText || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean));
    const newSet = new Set(String(newText || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean));
    const added = [];
    const removed = [];
    newSet.forEach((l) => { if (!oldSet.has(l)) added.push("+ " + l); });
    oldSet.forEach((l) => { if (!newSet.has(l)) removed.push("- " + l); });
    return { added, removed, changed: [] };
  }

  let unsubLang = null;
  if (api.dispose) {
    api.dispose(() => { if (typeof unsubLang === "function") { unsubLang(); unsubLang = null; } });
  }

  api.ui.registerSettingsPanel({
    id: "update-diff-view-panel",
    title: I18N[getLang()].title,
    async render(container) {
      let lang = getLang();
      let snapshots = [];
      let historyLoaded = false;
      let historyError = false;
      let currentAssets = [];
      let assetsLoaded = false;
      let assetsError = false;
      let bannerKey = "";
      let busy = false;
      let selectedOld = "0";
      let selectedNew = "CURRENT";
      let lastDiff = { added: [], removed: [], changed: [] };
      let manualOldText = "";
      let manualNewText = "";

      async function loadSnapshots() {
        try {
          const saved = await api.storage.get(STORAGE_KEY);
          if (saved === undefined || saved === null) {
            snapshots = [];
          } else if (Array.isArray(saved)) {
            snapshots = saved.filter((s) => s && typeof s.at === "string" && Array.isArray(s.items));
          } else {
            throw new Error("Invalid snapshot storage format");
          }
          historyLoaded = true;
          historyError = false;
          if (bannerKey === "loadHistoryErr") bannerKey = "";
          return true;
        } catch {
          historyLoaded = false;
          historyError = true;
          bannerKey = "loadHistoryErr";
          return false;
        }
      }

      async function reload() {
        try {
          const list = await api.assets.list();
          if (!Array.isArray(list)) {
            throw new Error("Invalid assets list response");
          }
          currentAssets = list.map(makeEntry);
          assetsLoaded = true;
          assetsError = false;
          if (bannerKey === "loadAssetsErr") bannerKey = "";
          return true;
        } catch {
          assetsLoaded = false;
          assetsError = true;
          if (!historyError) bannerKey = "loadAssetsErr";
          return false;
        }
      }

      async function saveSnapshot(t) {
        if (busy) return false;
        if (!historyLoaded || historyError) {
          bannerKey = "loadHistoryErr";
          api.toast(t.loadHistoryErr, "error");
          return false;
        }
        busy = true;
        try {
          const assetsOk = await reload();
          if (!assetsOk || !assetsLoaded) {
            bannerKey = "loadAssetsErr";
            api.toast(t.loadAssetsErr, "error");
            return false;
          }
          const snap = { at: new Date().toISOString(), items: currentAssets.slice() };
          const next = [snap].concat(snapshots).slice(0, MAX_SNAPSHOTS);
          while (next.length > 0 && utf8Bytes(JSON.stringify(next)) > MAX_BYTES) next.pop();
          if (!next.length) { api.toast(t.limitErr, "error"); return false; }
          try {
            await api.storage.set(STORAGE_KEY, next);
          } catch {
            bannerKey = "saveErr";
            api.toast(t.saveErr, "error");
            return false;
          }
          snapshots = next;
          if (bannerKey === "saveErr") bannerKey = "";
          api.toast(t.saved + " (" + snapshots.length + ")", "ok");
          return true;
        } finally {
          busy = false;
        }
      }

      function renderDiffBox(box, diff, t) {
        box.textContent = "";
        if (!diff.added.length && !diff.removed.length && !diff.changed.length) {
          box.appendChild(el("div", "oud-sub", t.noDiff));
          return;
        }
        diff.added.forEach((l) => box.appendChild(el("div", "oud-row oud-add", l)));
        diff.changed.forEach((l) => box.appendChild(el("div", "oud-row oud-mod", l)));
        diff.removed.forEach((l) => box.appendChild(el("div", "oud-row oud-del", l)));
      }

      function draw() {
        const t = I18N[lang];
        container.textContent = "";
        const wrap = el("div", "oud-wrap");
        wrap.append(el("h3", "oud-title", t.title), el("p", "oud-sub", t.sub));

        const activeBannerKey = historyError ? "loadHistoryErr" : (bannerKey || (assetsError ? "loadAssetsErr" : ""));
        if (activeBannerKey && t[activeBannerKey]) {
          const banner = el("div", "oud-banner oud-error");
          banner.setAttribute && banner.setAttribute("role", "alert");
          banner.appendChild(el("span", "oud-banner-text", t[activeBannerKey]));
          const bRetry = el("button", "oud-btn", t.retry);
          bRetry.type = "button";
          bRetry.disabled = busy;
          bRetry.addEventListener("click", async () => {
            if (busy) return;
            busy = true;
            try {
              const histOk = (!historyLoaded || historyError) ? await loadSnapshots() : true;
              const assetsOk = await reload();
              if (histOk && assetsOk && bannerKey === "saveErr") bannerKey = "";
            } finally {
              busy = false;
            }
            draw();
          });
          banner.appendChild(bRetry);
          wrap.appendChild(banner);
        }

        const topAct = el("div", "oud-actions");
        const bSave = el("button", "oud-btn primary", t.saveSnap);
        bSave.type = "button";
        bSave.disabled = !historyLoaded || historyError || busy;
        bSave.addEventListener("click", async () => { await saveSnapshot(t); draw(); });
        const bMd = el("button", "oud-btn", t.copyMd); bMd.type = "button";
        bMd.addEventListener("click", async () => {
          const md = [
            "# " + t.title,
            "## " + t.added + " (" + lastDiff.added.length + ")",
            ...lastDiff.added,
            "## " + t.changed + " (" + lastDiff.changed.length + ")",
            ...lastDiff.changed,
            "## " + t.removed + " (" + lastDiff.removed.length + ")",
            ...lastDiff.removed,
          ].join("\n");
          try {
            if (api.ui?.copyText) await api.ui.copyText(md);
            else await navigator.clipboard.writeText(md);
            api.toast(t.copied, "ok");
          } catch { api.toast("Copy failed", "error"); }
        });
        topAct.append(bSave, bMd);
        wrap.appendChild(topAct);

        const grid = el("div", "oud-grid");
        const oldSel = el("select", "oud-select");
        const newSel = el("select", "oud-select");
        const curOpt = el("option", "", t.current); curOpt.value = "CURRENT"; newSel.appendChild(curOpt);
        snapshots.forEach((s, i) => {
          const lbl = s.at.replace("T", " ").slice(0, 19) + " (" + s.items.length + ")";
          const o1 = el("option", "", lbl); o1.value = String(i); oldSel.appendChild(o1);
          const o2 = el("option", "", lbl); o2.value = String(i); newSel.appendChild(o2);
        });
        if (snapshots.length > 0) {
          const maxIdx = snapshots.length - 1;
          const oldIdx = Math.min(Math.max(Number(selectedOld) || 0, 0), maxIdx);
          selectedOld = String(oldIdx);
          oldSel.value = selectedOld;
          if (selectedNew !== "CURRENT") {
            const newIdx = Math.min(Math.max(Number(selectedNew) || 0, 0), maxIdx);
            selectedNew = String(newIdx);
          }
          newSel.value = selectedNew;
        } else {
          selectedOld = "0";
          selectedNew = "CURRENT";
          newSel.value = "CURRENT";
        }
        oldSel.addEventListener("change", () => { selectedOld = oldSel.value; });
        newSel.addEventListener("change", () => { selectedNew = newSel.value; });
        const f1 = el("label", "oud-field"); f1.append(el("span", "", t.oldLabel), oldSel);
        const f2 = el("label", "oud-field"); f2.append(el("span", "", t.newLabel), newSel);
        grid.append(f1, f2);
        wrap.appendChild(grid);

        const diffBox = el("div", "oud-diff");
        const bCmp = el("button", "oud-btn", t.compare); bCmp.type = "button";
        bCmp.addEventListener("click", async () => {
          if (busy) return;
          if (!historyLoaded || historyError) {
            bannerKey = "loadHistoryErr";
            api.toast(t.loadHistoryErr, "error");
            draw();
            return;
          }
          if (!snapshots.length) { api.toast(t.noSnap, "warn"); return; }
          const targetNew = newSel.value;
          const oldSnap = snapshots[Number(oldSel.value) || 0];
          if (!oldSnap) { api.toast(t.noSnap, "warn"); return; }
          let newItems;
          if (targetNew === "CURRENT") {
            busy = true;
            let assetsOk = false;
            try {
              assetsOk = await reload();
            } finally {
              busy = false;
            }
            if (!assetsOk || !assetsLoaded) {
              bannerKey = "loadAssetsErr";
              api.toast(t.loadAssetsErr, "error");
              draw();
              return;
            }
            newItems = currentAssets;
          } else {
            const newSnap = snapshots[Number(targetNew) || 0];
            if (!newSnap) { api.toast(t.noSnap, "warn"); return; }
            newItems = newSnap.items;
          }
          lastDiff = computeAssetDiff(oldSnap.items, newItems);
          draw();
        });
        wrap.appendChild(bCmp);

        wrap.appendChild(el("strong", "", t.manualTitle));
        const mg = el("div", "oud-grid");
        const mOld = el("textarea", "oud-textarea"); mOld.placeholder = t.manualOld; mOld.value = manualOldText;
        mOld.addEventListener("input", () => { manualOldText = mOld.value; });
        const mNew = el("textarea", "oud-textarea"); mNew.placeholder = t.manualNew; mNew.value = manualNewText;
        mNew.addEventListener("input", () => { manualNewText = mNew.value; });
        mg.append(mOld, mNew);
        wrap.appendChild(mg);

        const bMCmp = el("button", "oud-btn", t.manualCmp); bMCmp.type = "button";
        bMCmp.addEventListener("click", () => {
          lastDiff = computeLineDiff(manualOldText, manualNewText);
          renderDiffBox(diffBox, lastDiff, t);
        });
        wrap.append(bMCmp, diffBox);

        container.appendChild(wrap);
        renderDiffBox(diffBox, lastDiff, t);
      }

      if (typeof unsubLang === "function") unsubLang();
      unsubLang = api.i18n && api.i18n.onLangChange ? api.i18n.onLangChange((next) => {
        lang = LANGS.includes(next) ? next : "en";
        draw();
      }) : null;

      await loadSnapshots();
      await reload();
      draw();
    },
  });
})(api);
