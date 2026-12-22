(function (api) {
  api.ui.registerSettingsPanel({
    id: "main",
    title: "MCP Hello Native",
    render(container) {
      const h = document.createElement("h3");
      h.textContent = "MCP Hello Native (Phase 3 Sample)";
      h.style.margin = "0 0 8px";
      const p = document.createElement("p");
      p.textContent =
        "このネイティブプラグインが稼働している間、本体 MCP ハブに 'plugin.mcp-hello-native.echo_greeting' ツールが公開されます。";
      p.style.margin = "0 0 12px";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "kp-btn primary";
      btn.textContent = "動作確認トースト";
      btn.onclick = () => api.toast("MCP Hello Native UI は正常に動作しています", "ok");
      container.append(h, p, btn);
    },
  });
})(api);
