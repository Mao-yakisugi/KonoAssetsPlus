async function loadStorageAnalysis() {
  const cards = document.getElementById("storage-summary-cards");
  const tbody = document.getElementById("storage-tbody");
  if (!cards || !tbody) return;
  try {
    const s = await api("/api/storage/analyze?topN=30");
    cards.innerHTML = `
      <div class="subpanel" style="margin:0;"><div class="muted">${esc(_t("dash.storage.total"))}</div><strong style="font-size:18px;">${esc(formatBytesHuman(s.totalBytes))}</strong><div class="muted">${esc(s.assetCount)}</div></div>
      <div class="subpanel" style="margin:0;"><div class="muted">${esc(_t("dash.storage.extracted"))}</div><strong style="font-size:18px;">${esc(formatBytesHuman(s.extractedBytes))}</strong></div>
      <div class="subpanel" style="margin:0;"><div class="muted">${esc(_t("dash.storage.originals"))}</div><strong style="font-size:18px;">${esc(formatBytesHuman(s.originalsBytes))}</strong></div>
      <div class="subpanel" style="margin:0;"><div class="muted">${esc(_t("dash.storage.psd"))}</div><strong style="font-size:18px;">${esc(formatBytesHuman(s.psdBytes))}</strong></div>
      <div class="subpanel" style="margin:0;"><div class="muted">${esc(_t("dash.storage.dupSavings"))}</div><strong style="font-size:18px;color:var(--warn);">${esc(formatBytesHuman(s.duplicateSavingsBytes))}</strong><div class="muted">${esc(_t("dash.storage.dupGroups", { count: s.duplicateGroupCount }))}</div></div>
    `;
    const rows = s.topAssets || [];
    if (!rows.length) {
      tbody.innerHTML = `<tr><td colspan="4" class="muted">${esc(_t("dash.storage.empty"))}</td></tr>`;
      return;
    }
    tbody.innerHTML = rows
      .map((r) => {
        const specs = [];
        if (r.polygonCount) specs.push(`<span class="badge blue">△ ${esc(r.polygonCount)}</span>`);
        if (r.materialCount) specs.push(`<span class="badge purple">Mat: ${esc(r.materialCount)}</span>`);
        if (r.specNotes) specs.push(`<div class="muted">${esc(r.specNotes)}</div>`);
        return `
          <tr>
            <td>
              <span class="clickable-title storage-open-modal" data-id="${esc(r.assetId)}"><strong>${esc(r.name)}</strong></span>
              <div class="muted">${esc(r.category || (typeof formatAssetType === "function" ? formatAssetType(r.assetType) : r.assetType))} / ${esc(r.creator)}</div>
            </td>
            <td><strong>${esc(formatBytesHuman(r.totalBytes))}</strong><div class="muted">${esc(r.fileCount)} files</div></td>
            <td class="muted">
              ${esc(_t("dash.storage.extracted"))}: ${esc(formatBytesHuman(r.extractedBytes))}<br/>
              ${esc(_t("dash.storage.originals"))}: ${esc(formatBytesHuman(r.originalsBytes))} / PSD: ${esc(formatBytesHuman(r.psdBytes))}
            </td>
            <td>${specs.length ? specs.join(" ") : `<span class="muted">${esc(_t("dash.storage.noSpecs"))}</span>`}</td>
          </tr>
        `;
      })
      .join("");

    tbody.querySelectorAll(".storage-open-modal").forEach((el) => {
      el.addEventListener("click", () => openAssetInfoModal(el.dataset.id));
    });
  } catch (e) {
    tbody.innerHTML = `<tr><td colspan="4" class="muted">${esc(_t("dash.common.loadError", { error: e.message }))}</td></tr>`;
  }
}

document.getElementById("btn-storage-refresh")?.addEventListener("click", loadStorageAnalysis);

