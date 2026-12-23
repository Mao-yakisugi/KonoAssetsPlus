(function (api) {
  if (!api || !api.id) return;

  api.ui.registerSettingsPanel({
    id: "library-insights-panel",
    title: "ライブラリ整理チェッカー",
    async render(container) {
      const wrap = document.createElement("div");
      wrap.className = "oli-wrap";

      const refreshBtn = document.createElement("button");
      refreshBtn.type = "button";
      refreshBtn.className = "oli-btn";
      refreshBtn.textContent = "最新状態を再集計";

      const statsEl = document.createElement("div");
      statsEl.className = "oli-stats";

      const missingListEl = document.createElement("div");
      missingListEl.className = "oli-list";

      async function load() {
        let items = [];
        try {
          items = (await api.assets.list()) || [];
        } catch (err) {
          api.toast(`読み込みに失敗しました: ${err}`, "error");
          return;
        }
        let noTags = 0;
        let noCat = 0;
        let noMemo = 0;
        const sampleMissing = [];
        const byType = {};

        items.forEach((a) => {
          const t = String(a.assetType || "Other");
          byType[t] = (byType[t] || 0) + 1;
          const desc = a.description || {};
          const tags = Array.isArray(desc.tags) ? desc.tags : [];
          const cat = String(a.category || "").trim();
          const memo = String(desc.memo || "").trim();
          const lacks = [];
          if (!tags.length) { noTags++; lacks.push("タグなし"); }
          if (t !== "Avatar" && !cat) { noCat++; lacks.push("カテゴリなし"); }
          if (!memo) { noMemo++; }
          if (lacks.length && sampleMissing.length < 12) {
            sampleMissing.push(`${desc.name || a.id}（${lacks.join("・")}）`);
          }
        });

        statsEl.innerHTML = "";
        const cards = [
          ["総アセット数", String(items.length)],
          ["タグ未設定", String(noTags)],
          ["カテゴリ未設定", String(noCat)],
          ["メモ未記入", String(noMemo)],
          ...Object.entries(byType).map(([k, v]) => [`種別: ${k}`, String(v)]),
        ];
        cards.forEach(([label, num]) => {
          const box = document.createElement("div");
          box.className = "oli-stat";
          const nEl = document.createElement("div");
          nEl.className = "oli-num";
          nEl.textContent = num;
          const lEl = document.createElement("div");
          lEl.className = "oli-lbl";
          lEl.textContent = label;
          box.append(nEl, lEl);
          statsEl.appendChild(box);
        });

        missingListEl.innerHTML = "";
        const heading = document.createElement("strong");
        heading.textContent = sampleMissing.length
          ? "整理おすすめアセット（先頭12件）"
          : "タグ・カテゴリ未設定のアセットはありません！";
        missingListEl.appendChild(heading);

        sampleMissing.forEach((line) => {
          const row = document.createElement("div");
          row.className = "oli-row";
          row.textContent = line;
          missingListEl.appendChild(row);
        });
      }

      refreshBtn.addEventListener("click", async () => {
        await load();
        api.toast("ライブラリ集計を更新しました", "ok");
      });

      const bonusDetails = document.createElement("details");
      bonusDetails.className = "oli-bonus";
      const bonusSummary = document.createElement("summary");
      bonusSummary.className = "oli-bonus-summary";
      bonusSummary.textContent = "おまけ：VRChat 改変チェックリスト（必要なときだけ開く）";
      bonusDetails.appendChild(bonusSummary);

      const CHECKLIST_KEY = "bonus_vrc_checklist_v1";
      const DEFAULT_CHECK_ITEMS = [
        { id: "pb", text: "PhysBone / Collider の設定・干渉を確認", done: false },
        { id: "shader", text: "lilToon / シェーダーの影・リムライト設定を確認", done: false },
        { id: "tex", text: "テクスチャサイズ・VRAM 容量を確認", done: false },
        { id: "expr", text: "表情・衣装トグルの動作確認（Gesture Manager）", done: false },
        { id: "credit", text: "使用アセットの規約・クレジット表記を確認", done: false },
      ];

      const bonusBody = document.createElement("div");
      bonusBody.className = "oli-bonus-body";

      const checkRow = document.createElement("div");
      checkRow.className = "oli-check-controls";
      const checkInput = document.createElement("input");
      checkInput.className = "oli-check-input";
      checkInput.placeholder = "独自のチェック項目を追加...";
      const checkAddBtn = document.createElement("button");
      checkAddBtn.type = "button";
      checkAddBtn.className = "oli-btn oli-btn-sub";
      checkAddBtn.textContent = "追加";
      const checkResetBtn = document.createElement("button");
      checkResetBtn.type = "button";
      checkResetBtn.className = "oli-btn oli-btn-sub";
      checkResetBtn.textContent = "全解除";
      checkRow.append(checkInput, checkAddBtn, checkResetBtn);

      const checkListEl = document.createElement("div");
      checkListEl.className = "oli-list";

      let checkItems = [];
      try {
        const stored = api.storage ? await api.storage.get(CHECKLIST_KEY) : null;
        checkItems = Array.isArray(stored) && stored.length
          ? stored
          : DEFAULT_CHECK_ITEMS.map((x) => ({ ...x }));
      } catch (_) {
        checkItems = DEFAULT_CHECK_ITEMS.map((x) => ({ ...x }));
      }

      async function saveAndDrawChecklist() {
        if (api.storage) {
          await api.storage.set(CHECKLIST_KEY, checkItems);
        }
        drawChecklist();
      }

      function drawChecklist() {
        checkListEl.innerHTML = "";
        checkItems.forEach((it) => {
          const row = document.createElement("div");
          row.className = "oli-check-item";

          const lbl = document.createElement("label");
          lbl.className = "oli-check-label";
          const chk = document.createElement("input");
          chk.type = "checkbox";
          chk.checked = Boolean(it.done);
          chk.addEventListener("change", async () => {
            it.done = chk.checked;
            await saveAndDrawChecklist();
          });
          const span = document.createElement("span");
          span.textContent = it.text;
          if (it.done) span.className = "oli-check-done";
          lbl.append(chk, span);

          const del = document.createElement("button");
          del.type = "button";
          del.className = "oli-btn oli-btn-sub";
          del.textContent = "×";
          del.addEventListener("click", async () => {
            checkItems = checkItems.filter((x) => x.id !== it.id);
            await saveAndDrawChecklist();
          });

          row.append(lbl, del);
          checkListEl.appendChild(row);
        });
      }

      checkAddBtn.addEventListener("click", async () => {
        const text = checkInput.value.trim();
        if (!text) return;
        checkItems.push({ id: `custom-${Date.now()}`, text, done: false });
        checkInput.value = "";
        await saveAndDrawChecklist();
        api.toast("チェック項目を追加しました", "ok");
      });

      checkResetBtn.addEventListener("click", async () => {
        checkItems = checkItems.map((x) => ({ ...x, done: false }));
        await saveAndDrawChecklist();
        api.toast("チェックを全解除しました", "info");
      });

      bonusBody.append(checkRow, checkListEl);
      bonusDetails.appendChild(bonusBody);
      drawChecklist();

      wrap.append(refreshBtn, statsEl, missingListEl, bonusDetails);
      container.innerHTML = "";
      container.appendChild(wrap);
      await load();
    },
  });
})(api);
