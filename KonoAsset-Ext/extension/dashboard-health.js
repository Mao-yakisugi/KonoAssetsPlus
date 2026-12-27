async function loadHealth() {
  const pathEl = document.getElementById("header-path");
  const statusEl = document.getElementById("header-status");
  try {
    const h = await api("/api/stats");
    const fullPath = h.konoassetDataDir || "";
    pathEl.textContent = fullPath;
    pathEl.title = fullPath;
    const running = h.konoassetRunning !== false;
    const badges = [
      domEl("span", { className: running ? "badge warn" : "badge ok",
        text: _t(running ? "dash.health.running" : "dash.health.stopped") }),
      domEl("span", { className: "badge", text: _t("dash.health.assets", { count: h.counts.assets }) }),
    ];
    if (h.counts.updatesAvailable) badges.push(domEl("span", { className: "badge danger",
      text: _t("dash.health.updates", { count: h.counts.updatesAvailable }) }));
    statusEl.replaceChildren(...badges);
  } catch (e) {
    pathEl.textContent = _t("dash.health.disconnectedMsg", { error: e.message });
    pathEl.title = pathEl.textContent;
    statusEl.replaceChildren(domEl("span", { className: "badge danger", text: _t("dash.health.disconnectedBadge") }));
  }
}
