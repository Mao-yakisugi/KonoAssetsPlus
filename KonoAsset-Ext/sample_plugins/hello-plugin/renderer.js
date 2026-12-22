/**
 * Hello Plugin (Sample) for KonoAsset+Plus Plugin Foundation (Phase 1).
 * Runs with a scoped, permission-checked `api` object injected by the host.
 */
(function (api) {
  if (!api || !api.id) return;

  const greetingKey = "greeting";

  api.ui.registerSettingsPanel({
    id: "hello-settings",
    title: "Hello Plugin",
    async render(container) {
      const saved = (await api.storage.get(greetingKey)) || "こんにちは！KonoAsset+Plus プラグイン基盤";
      const lang = api.i18n.getLang();

      const wrap = document.createElement("div");
      wrap.className = "kap-hello-plugin-panel";

      const title = document.createElement("h4");
      title.textContent = `Hello Plugin v${api.version} (${lang})`;
      wrap.appendChild(title);

      const input = document.createElement("input");
      input.type = "text";
      input.value = String(saved);
      input.className = "kap-hello-plugin-input";
      wrap.appendChild(input);

      const row = document.createElement("div");
      row.className = "kap-hello-plugin-row";

      const btnSave = document.createElement("button");
      btnSave.type = "button";
      btnSave.className = "kp-btn primary";
      btnSave.textContent = "保存して通知";
      btnSave.addEventListener("click", async () => {
        const msg = input.value.trim() || "Hello!";
        await api.storage.set(greetingKey, msg);
        api.toast(msg, "ok");
      });

      const btnCount = document.createElement("button");
      btnCount.type = "button";
      btnCount.className = "kp-btn";
      btnCount.textContent = "アセット件数を確認";
      btnCount.addEventListener("click", async () => {
        const assets = await api.assets.list();
        api.toast(`登録アセット数: ${assets.length} 件`, "info");
      });

      row.appendChild(btnSave);
      row.appendChild(btnCount);
      wrap.appendChild(row);
      container.innerHTML = "";
      container.appendChild(wrap);
    },
  });

  api.toast(`Hello Plugin v${api.version} を読み込みました`, "info");
})(api);
