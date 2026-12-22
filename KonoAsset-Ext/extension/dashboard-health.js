async function loadHealth() {
  const pathEl = document.getElementById("header-path");
  const statusEl = document.getElementById("header-status");
  try {
    const h = await api("/api/stats");
    pathEl.textContent = "[" + h.environment + "] " + _t("dash.health.dataPath", { path: h.konoassetDataDir });
    const lockBadge = h.konoassetRunning !== false
      ? `<span class="badge danger">${esc(_t("dash.health.running"))}</span>`
      : `<span class="badge ok">${esc(_t("dash.health.stopped"))}</span>`;
    statusEl.innerHTML =
      `${lockBadge} ` +
      `<span class="badge">${esc(_t("dash.health.assets", { count: h.counts.assets }))}</span> ` +
      `<span class="badge warn">${esc(_t("dash.health.unclassified", { count: h.counts.unclassified }))}</span> ` +
      `<span class="badge pink">${esc(_t("dash.health.booth", { count: h.counts.boothCrawlTotal }))}</span> ` +
      `<span class="badge blue">${esc(_t("dash.health.outfits", { count: h.counts.outfits || 0 }))}</span> ` +
      (h.counts.updatesAvailable ? `<span class="badge danger">${esc(_t("dash.health.updates", { count: h.counts.updatesAvailable }))}</span> ` : "") +
      `<span class="badge ok">${esc(_t("dash.health.licensed", { count: h.counts.licensedAssets }))}</span>`;
  } catch (e) {
    pathEl.textContent = "[" + h.environment + "] " + _t("dash.health.disconnectedMsg", { error: e.message });
    statusEl.innerHTML = `<span class="badge danger">${esc(_t("dash.health.disconnectedBadge"))}</span>`;
  }
}
