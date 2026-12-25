async function loadHealth() {
  const pathEl = document.getElementById("header-path");
  const statusEl = document.getElementById("header-status");
  try {
    const h = await api("/api/stats");
    const fullPath = h.konoassetDataDir || "";
    pathEl.textContent = fullPath;
    pathEl.title = fullPath;
    const lockBadge = h.konoassetRunning !== false
      ? `<span class="badge warn">${esc(_t("dash.health.running"))}</span>`
      : `<span class="badge ok">${esc(_t("dash.health.stopped"))}</span>`;
    statusEl.innerHTML =
      `${lockBadge}` +
      `<span class="badge">${esc(_t("dash.health.assets", { count: h.counts.assets }))}</span>` +
      (h.counts.updatesAvailable ? `<span class="badge danger">${esc(_t("dash.health.updates", { count: h.counts.updatesAvailable }))}</span>` : "");
  } catch (e) {
    pathEl.textContent = _t("dash.health.disconnectedMsg", { error: e.message });
    pathEl.title = pathEl.textContent;
    statusEl.innerHTML = `<span class="badge danger">${esc(_t("dash.health.disconnectedBadge"))}</span>`;
  }
}
