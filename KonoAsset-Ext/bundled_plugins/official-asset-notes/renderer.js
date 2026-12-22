(function (api) {
  if (!api || !api.id) return;
  const KEY = "entries_v1";

  api.ui.registerSettingsPanel({
    id: "asset-notes-panel",
    title: "アセット辞書・メモ帳",
    async render(container) {
      let entries = (await api.storage.get(KEY)) || [];
      if (!Array.isArray(entries)) entries = [];
      let assets = [];
      try {
        assets = (await api.assets.list()) || [];
      } catch (_) {
        assets = [];
      }

      const wrap = document.createElement("div");
      wrap.className = "oan-wrap";

      const form = document.createElement("div");
      form.className = "oan-card";

      const title = document.createElement("strong");
      title.textContent = "改変数値・辞書エントリの登録";
      form.appendChild(title);

      const keyInput = document.createElement("input");
      keyInput.className = "oan-input";
      keyInput.placeholder = "項目名（例: シェーダー設定 / アバター名 / 調整数値）";
      form.appendChild(keyInput);

      if (assets.length > 0) {
        const sel = document.createElement("select");
        sel.className = "oan-select";
        const defOpt = document.createElement("option");
        defOpt.value = "";
        defOpt.textContent = "（任意）ライブラリのアセット名から入力補助...";
        sel.appendChild(defOpt);
        assets.slice(0, 80).forEach((a) => {
          const opt = document.createElement("option");
          const name = (a && a.description && a.description.name) || a.name || a.id || "";
          opt.value = name;
          opt.textContent = name;
          sel.appendChild(opt);
        });
        sel.addEventListener("change", () => {
          if (sel.value) keyInput.value = sel.value;
        });
        form.appendChild(sel);
      }

      const valInput = document.createElement("textarea");
      valInput.className = "oan-textarea";
      valInput.placeholder = "数値・メモ・注意事項（例: lilToon 影色 0.35 / PB Radius 0.04）";
      form.appendChild(valInput);

      const addRow = document.createElement("div");
      addRow.className = "oan-row";
      const saveBtn = document.createElement("button");
      saveBtn.type = "button";
      saveBtn.className = "oan-btn primary";
      saveBtn.textContent = "保存";
      addRow.appendChild(saveBtn);

      const countSpan = document.createElement("span");
      countSpan.className = "oan-muted";
      addRow.appendChild(countSpan);
      form.appendChild(addRow);

      const filterInput = document.createElement("input");
      filterInput.className = "oan-input";
      filterInput.placeholder = "登録済みメモを絞り込み...";

      const listEl = document.createElement("div");
      listEl.className = "oan-wrap";

      function drawList() {
        const q = filterInput.value.trim().toLowerCase();
        countSpan.textContent = `登録件数: ${entries.length} 件`;
        listEl.innerHTML = "";
        const filtered = entries.filter((e) => {
          if (!q) return true;
          return (
            String(e.title || "").toLowerCase().includes(q) ||
            String(e.body || "").toLowerCase().includes(q)
          );
        });
        if (!filtered.length) {
          const empty = document.createElement("div");
          empty.className = "oan-muted";
          empty.textContent = entries.length ? "一致するメモがありません。" : "まだ登録されたメモ・辞書はありません。";
          listEl.appendChild(empty);
          return;
        }
        filtered.forEach((item) => {
          const card = document.createElement("div");
          card.className = "oan-item";

          const head = document.createElement("div");
          head.className = "oan-row";
          head.style.justifyContent = "space-between";
          const hTitle = document.createElement("strong");
          hTitle.textContent = item.title || "(無題)";
          const delBtn = document.createElement("button");
          delBtn.type = "button";
          delBtn.className = "oan-btn";
          delBtn.textContent = "削除";
          delBtn.addEventListener("click", async () => {
            entries = entries.filter((x) => x.id !== item.id);
            await api.storage.set(KEY, entries);
            api.toast("メモを削除しました", "info");
            drawList();
          });
          head.append(hTitle, delBtn);

          const body = document.createElement("div");
          body.style.whiteSpace = "pre-wrap";
          body.style.fontSize = "13px";
          body.textContent = item.body || "";

          const meta = document.createElement("div");
          meta.className = "oan-muted";
          meta.textContent = item.updatedAt ? `更新: ${item.updatedAt}` : "";

          card.append(head, body, meta);
          listEl.appendChild(card);
        });
      }

      saveBtn.addEventListener("click", async () => {
        const t = keyInput.value.trim();
        const b = valInput.value.trim();
        if (!t || !b) {
          api.toast("項目名と内容を入力してください", "warn");
          return;
        }
        const now = new Date().toLocaleString();
        const existingIdx = entries.findIndex((e) => e.title === t);
        if (existingIdx >= 0) {
          entries[existingIdx] = { ...entries[existingIdx], body: b, updatedAt: now };
        } else {
          entries.unshift({ id: String(Date.now()), title: t, body: b, updatedAt: now });
        }
        await api.storage.set(KEY, entries);
        keyInput.value = "";
        valInput.value = "";
        api.toast("辞書・メモを保存しました", "ok");
        drawList();
      });

      filterInput.addEventListener("input", drawList);

      wrap.append(form, filterInput, listEl);
      container.innerHTML = "";
      container.appendChild(wrap);
      drawList();
    },
  });
})(api);
