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

      wrap.append(refreshBtn, statsEl, missingListEl);
      container.innerHTML = "";
      container.appendChild(wrap);
      await load();
    },
  });
})(api);
