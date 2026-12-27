async function loadStorageAnalysis() {
  const cards = document.getElementById("storage-summary-cards");
  const tbody = document.getElementById("storage-tbody");
  if (!cards || !tbody) return;
  const muted = text => domEl("div", { className: "muted", text });
  const message = text => domEl("tr", {}, domEl("td", { className: "muted", colSpan: 4, text }));
  const summary = (label, bytes, footer, warn = false) => domEl("div",
    { className: "subpanel", style: "margin:0;" }, muted(_t("dash.storage." + label)),
    domEl("strong", { style: warn ? "font-size:18px;color:var(--warn);" : "font-size:18px;", text: formatBytesHuman(bytes) }),
    footer == null ? null : muted(footer));
  try {
    const s = await api("/api/storage/analyze?topN=30");
    cards.replaceChildren(
      summary("total", s.totalBytes, s.assetCount),
      summary("extracted", s.extractedBytes),
      summary("originals", s.originalsBytes),
      summary("psd", s.psdBytes),
      summary("dupSavings", s.duplicateSavingsBytes, _t("dash.storage.dupGroups", { count: s.duplicateGroupCount }), true)
    );
    const rows = (s.topAssets || []).map(r => {
      const specs = [];
      if (r.polygonCount) specs.push(domEl("span", { className: "badge blue", text: "△ " + r.polygonCount }));
      if (r.materialCount) specs.push(domEl("span", { className: "badge purple", text: "Mat: " + r.materialCount }));
      if (r.specNotes) specs.push(muted(r.specNotes));
      if (!specs.length) specs.push(domEl("span", { className: "muted", text: _t("dash.storage.noSpecs") }));
      const title = domEl("span", { className: "clickable-title storage-open-modal", dataset: { id: r.assetId } },
        domEl("strong", { text: r.name }));
      title.addEventListener("click", () => openAssetInfoModal(r.assetId));
      const category = r.category || (typeof formatAssetType === "function" ? formatAssetType(r.assetType) : r.assetType);
      return domEl("tr", {},
        domEl("td", {}, title, muted((category ?? "") + " / " + (r.creator ?? ""))),
        domEl("td", {}, domEl("strong", { text: formatBytesHuman(r.totalBytes) }), muted(r.fileCount + " files")),
        domEl("td", { className: "muted" },
          _t("dash.storage.extracted") + ": " + formatBytesHuman(r.extractedBytes), domEl("br"),
          _t("dash.storage.originals") + ": " + formatBytesHuman(r.originalsBytes) + " / PSD: " + formatBytesHuman(r.psdBytes)),
        domEl("td", {}, ...specs));
    });
    tbody.replaceChildren(...(rows.length ? rows : [message(_t("dash.storage.empty"))]));
  } catch (e) {
    tbody.replaceChildren(message(_t("dash.common.loadError", { error: e.message })));
  }
}

document.getElementById("btn-storage-refresh")?.addEventListener("click", loadStorageAnalysis);

