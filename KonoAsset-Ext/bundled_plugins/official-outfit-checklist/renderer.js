(function (api) {
  if (!api || !api.id) return;
  const KEY = "checklist_v1";
  const DEFAULT_ITEMS = [
    { id: "pb", text: "PhysBone / Collider の設定・干渉を確認", done: false },
    { id: "shader", text: "lilToon / シェーダーの影・リムライト設定を確認", done: false },
    { id: "tex", text: "テクスチャサイズ・VRAM 容量を確認", done: false },
    { id: "expr", text: "表情・衣装トグルの動作確認（Gesture Manager）", done: false },
    { id: "credit", text: "使用アセットの規約・クレジット表記を確認", done: false },
  ];

  api.ui.registerSettingsPanel({
    id: "outfit-checklist-panel",
    title: "VRChat 改変チェックリスト",
    async render(container) {
      let items = await api.storage.get(KEY);
      if (!Array.isArray(items) || !items.length) {
        items = DEFAULT_ITEMS.map((x) => ({ ...x }));
      }

      const wrap = document.createElement("div");
      wrap.className = "ooc-wrap";

      const addRow = document.createElement("div");
      addRow.className = "ooc-row";
      const input = document.createElement("input");
      input.className = "ooc-input";
      input.placeholder = "独自のチェック項目を追加...";
      const addBtn = document.createElement("button");
      addBtn.type = "button";
      addBtn.className = "ooc-btn primary";
      addBtn.textContent = "追加";
      const resetBtn = document.createElement("button");
      resetBtn.type = "button";
      resetBtn.className = "ooc-btn";
      resetBtn.textContent = "チェック全解除";
      addRow.append(input, addBtn, resetBtn);

      const listEl = document.createElement("div");
      listEl.className = "ooc-wrap";

      async function saveAndDraw() {
        await api.storage.set(KEY, items);
        draw();
      }

      function draw() {
        listEl.innerHTML = "";
        items.forEach((it) => {
          const row = document.createElement("div");
          row.className = "ooc-item";

          const lbl = document.createElement("label");
          lbl.className = "ooc-label";
          const chk = document.createElement("input");
          chk.type = "checkbox";
          chk.checked = Boolean(it.done);
          chk.addEventListener("change", async () => {
            it.done = chk.checked;
            await saveAndDraw();
          });
          const span = document.createElement("span");
          span.textContent = it.text;
          if (it.done) span.className = "ooc-done";
          lbl.append(chk, span);

          const del = document.createElement("button");
          del.type = "button";
          del.className = "ooc-btn";
          del.textContent = "×";
          del.addEventListener("click", async () => {
            items = items.filter((x) => x.id !== it.id);
            await saveAndDraw();
          });

          row.append(lbl, del);
          listEl.appendChild(row);
        });
      }

      addBtn.addEventListener("click", async () => {
        const text = input.value.trim();
        if (!text) return;
        items.push({ id: `custom-${Date.now()}`, text, done: false });
        input.value = "";
        await saveAndDraw();
        api.toast("チェック項目を追加しました", "ok");
      });

      resetBtn.addEventListener("click", async () => {
        items = items.map((x) => ({ ...x, done: false }));
        await saveAndDraw();
        api.toast("チェックを全解除しました", "info");
      });

      wrap.append(addRow, listEl);
      container.innerHTML = "";
      container.appendChild(wrap);
      draw();
    },
  });
})(api);
