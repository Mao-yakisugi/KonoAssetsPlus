// --- カテゴリ自動分別 ---

let autoCatCategories = [];
let autoCatPreviewMap = {};

async function loadAutoCatRules() {
  const data = await api("/api/categorize/rules");
  const rules = data.rules || [];
  autoCatCategories = rules.map((r) => r.category);
  const ta = document.getElementById("autocat-rules-json");
  if (ta) {
    ta.value = JSON.stringify(rules, null, 2);
  }
}

async function loadSharedBodies() {
  const data = await api("/api/shared-bodies");
  const groups = data.groups || [];
  const ta = document.getElementById("shared-bodies-json");
  if (ta) {
    ta.value = JSON.stringify(groups, null, 2);
  }
}

async function runAutoCatPreview() {
  const out = document.getElementById("autocat-output");
  const tbody = document.getElementById("autocat-tbody");
  out.textContent = _t("dash.autocat.running");
  try {
    const onlyUnclassified = document.getElementById("autocat-only-unclassified").checked;
    const res = await api("/api/categorize/preview", {
      method: "POST",
      body: JSON.stringify({ onlyUnclassified }),
    });
    autoCatCategories = res.availableCategories || autoCatCategories;
    autoCatPreviewMap = {};
    const msg = _t("dash.autocat.previewDone", { total: res.totalEvaluated, matched: res.matchedCount });
    out.textContent = msg;
    showToast(msg, "ok");

    if (!res.items.length) {
      tbody.replaceChildren(createEmptyRow(6, _t("dash.autocat.empty")));
      return;
    }

    const frag = document.createDocumentFragment();
    frag.appendChild(
      domEl("datalist", { id: "autocat-cat-list" }, ...autoCatCategories.map((c) => domEl("option", { value: c })))
    );
    for (const item of res.items) {
      autoCatPreviewMap[item.assetId] = item;
      const hasChange = Boolean(item.suggestedCategory && item.suggestedCategory !== item.currentCategory);
      const detailCell = domEl("td");
      if ((item.genreChain || []).length) {
        const chainStrong = domEl("strong", { style: "font-size:12px;" });
        item.genreChain.forEach((g, idx) => {
          if (idx > 0) chainStrong.appendChild(document.createTextNode(" → "));
          chainStrong.appendChild(createBadge(g, "pink"));
        });
        detailCell.appendChild(domEl("div", {}, chainStrong));
      }
      if ((item.detectedAvatars || []).length) {
        const avDiv = domEl("div", {}, domEl("span", { className: "muted", text: _t("dash.autocat.official") }));
        for (const a of item.detectedAvatars) {
          avDiv.appendChild(document.createTextNode(" "));
          avDiv.appendChild(createBadge(a, "ok"));
        }
        detailCell.appendChild(avDiv);
      }
      if ((item.sharedBodyAvatars || []).length) {
        const shDiv = domEl(
          "div",
          {},
          domEl("span", { className: "muted", text: _t("dash.autocat.shared", { groups: (item.expandedBodyGroups || []).join(",") }) })
        );
        for (const a of item.sharedBodyAvatars) {
          shDiv.appendChild(document.createTextNode(" "));
          shDiv.appendChild(createBadge(`+${a}`, "blue"));
        }
        detailCell.appendChild(shDiv);
      }
      if (item.compatibilityNote) {
        const scopeCls = item.compatibilityScope === "head_only" || item.compatibilityScope === "head_adjust" ? "warn" : "muted";
        detailCell.appendChild(domEl("div", { className: scopeCls, style: "font-size:11px;margin-top:2px;", text: item.compatibilityNote }));
      }
      const reasonsDiv = domEl("div");
      if ((item.matchedReasons || []).length) {
        item.matchedReasons.forEach((r, idx) => {
          if (idx > 0) reasonsDiv.appendChild(document.createTextNode(" "));
          reasonsDiv.appendChild(createBadge(r));
        });
      } else {
        reasonsDiv.appendChild(domEl("span", { className: "muted", text: _t("dash.autocat.noMatch") }));
      }
      detailCell.appendChild(reasonsDiv);
      frag.appendChild(
        domEl(
          "tr",
          {},
          domEl("td", {}, domEl("input", { type: "checkbox", className: "autocat-check", value: item.assetId, checked: hasChange })),
          domEl("td", {}, domEl("span", { className: `type-pill type-${safeAssetTypeClass(item.assetType)}`, text: formatAssetType(item.assetType) })),
          domEl("td", {}, domEl("strong", { text: item.name || _t("dash.assets.untitled") }), domEl("div", { className: "muted", text: item.creator || "" })),
          domEl("td", { className: "muted", text: item.currentCategory || _t("dash.autocat.emptyCat") }),
          domEl(
            "td",
            {},
            domEl("input", {
              type: "text",
              className: "autocat-input",
              value: item.suggestedCategory || "",
              style: "width:170px;",
              dataset: { aid: item.assetId },
              attrs: { list: "autocat-cat-list", placeholder: _t("dash.autocat.inputPh") },
            })
          ),
          detailCell
        )
      );
    }
    tbody.replaceChildren(frag);
  } catch (e) {
    const msg = _t("err.generic", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
}

async function applyAutoCat() {
  const out = document.getElementById("autocat-output");
  const applyChain = document.getElementById("autocat-apply-chain").checked;
  const applyAvatars = document.getElementById("autocat-apply-avatars").checked;
  const expandShared = document.getElementById("autocat-expand-shared").checked;
  const assignments = [];
  document.querySelectorAll(".autocat-check:checked").forEach((chk) => {
    const aid = chk.value;
    const input = document.querySelector(`.autocat-input[data-aid="${CSS.escape(aid)}"]`);
    const cat = input ? input.value.trim() : "";
    const meta = autoCatPreviewMap[aid] || {};
    const addTags = applyChain ? (meta.genreChain || []).map((g) => `genre:${g}`) : [];
    if (expandShared && (meta.sharedBodyTags || []).length) {
      meta.sharedBodyTags.forEach((t) => {
        if (!addTags.includes(t)) addTags.push(t);
      });
    }
    const addSupportedAvatars = applyAvatars
      ? expandShared
        ? meta.effectiveAvatars || meta.detectedAvatars || []
        : meta.detectedAvatars || []
      : [];
    if (cat || addTags.length || addSupportedAvatars.length) {
      assignments.push({ assetId: aid, category: cat, addTags, addSupportedAvatars });
    }
  });
  if (!assignments.length) {
    const msg = _t("dash.autocat.nothingToApply");
    out.textContent = msg;
    showToast(msg, "warn");
    return;
  }
  try {
    const res = await api("/api/categorize/apply", {
      method: "POST",
      body: JSON.stringify({ assignments }),
    });
    const msg = _t("dash.autocat.applied", { count: res.updatedCount, backup: res.backup?.id || _t("dash.assets.none") });
    out.textContent = msg;
    showToast(msg, "ok");
    await reloadAll();
    await runAutoCatPreview();
  } catch (e) {
    const msg = _t("dash.autocat.applyError", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
}

document.getElementById("booth-list-filter")?.addEventListener("change", renderBoothCrawlTable);

document.getElementById("autocat-check-all").addEventListener("change", (e) => {
  document.querySelectorAll(".autocat-check").forEach((c) => (c.checked = e.target.checked));
});
document.getElementById("btn-autocat-preview").addEventListener("click", runAutoCatPreview);
document.getElementById("btn-autocat-apply").addEventListener("click", applyAutoCat);

document.getElementById("btn-autocat-save-rules").addEventListener("click", async () => {
  const out = document.getElementById("autocat-rules-output");
  try {
    const parsed = JSON.parse(document.getElementById("autocat-rules-json").value);
    await api("/api/categorize/rules", {
      method: "POST",
      body: JSON.stringify({ rules: parsed }),
    });
    const msg = _t("dash.autocat.rulesSaved");
    out.textContent = msg;
    showToast(msg, "ok");
    await loadAutoCatRules();
  } catch (e) {
    const msg = _t("dash.common.saveError", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
});

document.getElementById("btn-autocat-reset-rules").addEventListener("click", async () => {
  const out = document.getElementById("autocat-rules-output");
  await api("/api/categorize/rules", {
    method: "POST",
    body: JSON.stringify({ reset: true }),
  });
  const msg = _t("dash.autocat.rulesReset");
  out.textContent = msg;
  showToast(msg, "ok");
  await loadAutoCatRules();
});

document.getElementById("btn-shared-bodies-save")?.addEventListener("click", async () => {
  const out = document.getElementById("shared-bodies-output");
  try {
    const parsed = JSON.parse(document.getElementById("shared-bodies-json").value);
    await api("/api/shared-bodies", {
      method: "POST",
      body: JSON.stringify({ groups: parsed }),
    });
    const msg = _t("dash.sharedBodies.saved");
    out.textContent = msg;
    showToast(msg, "ok");
    await loadSharedBodies();
  } catch (e) {
    const msg = _t("dash.common.saveError", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
});

document.getElementById("btn-shared-bodies-reset")?.addEventListener("click", async () => {
  const out = document.getElementById("shared-bodies-output");
  await api("/api/shared-bodies", {
    method: "POST",
    body: JSON.stringify({ reset: true }),
  });
  const msg = _t("dash.sharedBodies.reset");
  out.textContent = msg;
  showToast(msg, "ok");
  await loadSharedBodies();
});

// --- 情報カードモーダル & アバター互換性検索 ---

function renderModalCompatList() {
  const listEl = document.getElementById("modal-compat-list");
  const q = (document.getElementById("modal-compat-search")?.value || "").trim().toLowerCase();
  const filtered = activeModalCompatItems.filter((entry) => {
    if (!q) return true;
    const a = entry.asset || {};
    const d = a.description || {};
    const hay = [d.name, d.creator, a.category, ...(d.tags || []), ...(entry.matchedBy || [])]
      .join(" ")
      .toLowerCase();
    return hay.includes(q);
  });
  if (!filtered.length) {
    listEl.replaceChildren(domEl("div", { className: "muted", text: _t("dash.modal.compatEmpty") }));
    return;
  }
  listEl.replaceChildren(
    ...filtered.map((entry) => {
      const a = entry.asset;
      const d = a.description || {};
      const matchBadge =
        entry.matchType === "manual_fit_only"
          ? createBadge(_t("dash.assets.manualFit"), "purple")
          : entry.matchType === "direct_and_manual"
            ? createBadge(_t("dash.modal.matchBoth"), "ok")
            : createBadge(_t("dash.modal.matchDirect"), "ok");
      return domEl(
        "div",
        { className: "compat-row-card" },
        domEl(
          "div",
          {},
          domEl("strong", { className: "clickable-title", dataset: { jumpInfo: a.id }, text: d.name || _t("dash.assets.untitled") }),
          " ",
          createBadge(a.category || formatAssetType(a.assetType)),
          " ",
          matchBadge,
          domEl("div", { className: "muted", style: "font-size:11px;", text: _t("dash.modal.matchedBy", { list: (entry.matchedBy || []).join(", ") }) })
        ),
        domEl("button", { type: "button", className: "secondary", style: "padding:4px 10px;font-size:12px;", dataset: { jumpInfo: a.id }, text: _t("dash.assets.openBtn") })
      );
    })
  );
  listEl.querySelectorAll("[data-jump-info]").forEach((el) => {
    el.addEventListener("click", () => openAssetInfoModal(el.dataset.jumpInfo));
  });
}

async function loadModalAvatarCompatibility(avatarId) {
  const includeMf = document.getElementById("modal-compat-include-mf")?.checked ?? true;
  const summaryEl = document.getElementById("modal-compat-summary");
  summaryEl.textContent = _t("dash.modal.compatLoading");
  const res = await api(
    `/api/assets/${encodeURIComponent(avatarId)}/compatible?includeManualFit=${includeMf ? "true" : "false"}`
  );
  activeModalCompatItems = res.items || [];
  summaryEl.textContent = _t("dash.modal.compatSummary", {
    tags: (res.queryTags || []).join(", "),
    total: res.totalCount,
    direct: res.directCount,
    mf: res.manualFitOnlyCount,
  });
  renderModalCompatList();
}

async function openAssetInfoModal(assetId) {
  const asset = allAssetsCache.find((a) => a.id === assetId);
  if (!asset) return;
  activeModalAssetId = assetId;
  const desc = asset.description || {};
  const extra = asset.extra || {};

  const modalThumb = document.getElementById("modal-thumb");
  if (modalThumb) {
    modalThumb.className = `asset-thumb asset-thumb-lg type-${safeAssetTypeClass(asset.assetType)}`;
    modalThumb.replaceChildren(createThumbPlaceholderSvg(asset.assetType));
    delete modalThumb.dataset.thumbLoaded;
    if (desc.imageFilename) {
      modalThumb.dataset.thumbId = asset.id;
      hydrateThumbElement(modalThumb);
    } else {
      delete modalThumb.dataset.thumbId;
    }
  }

  const modalBadgesEl = document.getElementById("modal-badges");
  if (modalBadgesEl) {
    const badgeNodes = [
      domEl("span", { className: `type-pill type-${safeAssetTypeClass(asset.assetType)}`, text: formatAssetType(asset.assetType) }),
    ];
    if (extra.manual_fit) {
      badgeNodes.push(document.createTextNode(" "), createBadge(_t("dash.assets.manualFit"), "purple"));
    }
    modalBadgesEl.replaceChildren(...badgeNodes);
  }
  document.getElementById("modal-title").textContent = desc.name || _t("dash.assets.untitled");
  document.getElementById("modal-creator").textContent = desc.creator || "";

  const metaSummaryEl = document.getElementById("modal-meta-summary");
  if (metaSummaryEl) {
    const catRow = domEl(
      "div",
      {},
      domEl("strong", { text: _t("dash.modal.categoryLabel") }),
      " ",
      asset.category ? createBadge(asset.category, "ok") : domEl("span", { className: "muted", text: _t("dash.lic.unset") })
    );
    const tagsRow = domEl("div", { style: "margin-top:4px;" }, domEl("strong", { text: _t("dash.modal.tagsLabel") }), " ");
    if ((desc.tags || []).length) {
      desc.tags.forEach((tag, idx) => {
        if (idx > 0) tagsRow.appendChild(document.createTextNode(" "));
        tagsRow.appendChild(createTagBadgeElement(tag));
      });
    } else {
      tagsRow.appendChild(domEl("span", { className: "muted", text: _t("dash.modal.noTags") }));
    }
    const avRow = domEl("div", { style: "margin-top:4px;" }, domEl("strong", { text: _t("dash.modal.avatarsLabel") }), " ");
    if ((asset.supportedAvatars || []).length) {
      asset.supportedAvatars.forEach((av, idx) => {
        if (idx > 0) avRow.appendChild(document.createTextNode(" "));
        avRow.appendChild(createBadge(av, "ok"));
      });
    } else {
      avRow.appendChild(domEl("span", { className: "muted", text: _t("dash.lic.unset") }));
    }
    const metaNodes = [catRow, tagsRow, avRow];
    if (desc.memo) {
      metaNodes.push(domEl("div", { className: "muted", style: "margin-top:4px;", text: _t("dash.modal.memoLabel", { text: desc.memo }) }));
    }
    metaSummaryEl.replaceChildren(...metaNodes);
  }
  const licenseSummaryEl = document.getElementById("modal-license-summary");
  if (licenseSummaryEl) {
    licenseSummaryEl.replaceChildren(
      domEl("strong", { text: _t("dash.modal.licenseLabel") }),
      document.createTextNode(" "),
      createLicenseBadgesFragment(asset.license)
    );
  }

  document.getElementById("modal-release-date").value = extra.release_date || "";
  document.getElementById("modal-purchase-date").value = extra.purchase_date || "";
  document.getElementById("modal-shop-url").value = extra.booth_shop_url || "";
  document.getElementById("modal-polygon-count").value = extra.polygon_count || "";
  document.getElementById("modal-material-count").value = extra.material_count || "";
  document.getElementById("modal-spec-notes").value = extra.spec_notes || "";
  document.getElementById("modal-manual-fit").checked = Boolean(extra.manual_fit);
  document.getElementById("modal-save-status").textContent = "";

  const isAvatar = asset.assetType === "Avatar";
  document.getElementById("modal-avatar-compat-editor").classList.toggle("hidden", !isAvatar);
  document.getElementById("modal-avatar-compat-section").classList.toggle("hidden", !isAvatar);
  if (isAvatar) {
    const savedTags = extra.avatar_compat_tags || [];
    document.getElementById("modal-compat-tags").value = savedTags.join(", ");
    document.getElementById("modal-compat-search").value = "";
    await loadModalAvatarCompatibility(assetId);
  }

  document.getElementById("asset-info-modal").classList.remove("hidden");
}

document.getElementById("btn-modal-close")?.addEventListener("click", () => {
  document.getElementById("asset-info-modal").classList.add("hidden");
});
document.getElementById("asset-info-modal")?.addEventListener("click", (e) => {
  if (e.target.id === "asset-info-modal") {
    document.getElementById("asset-info-modal").classList.add("hidden");
  }
});

document.getElementById("btn-modal-copy-url")?.addEventListener("click", async () => {
  const url = document.getElementById("modal-shop-url").value.trim();
  if (!url) return;
  await navigator.clipboard.writeText(url);
  const msg = _t("dash.modal.urlCopied");
  document.getElementById("modal-save-status").textContent = msg;
  showToast(msg, "ok");
});

document.getElementById("btn-modal-copy-md")?.addEventListener("click", async () => {
  const url = document.getElementById("modal-shop-url").value.trim();
  const title = document.getElementById("modal-title").textContent || "BOOTH";
  if (!url) return;
  await navigator.clipboard.writeText(`- [${title}](${url})`);
  const msg = _t("dash.modal.mdCopied");
  document.getElementById("modal-save-status").textContent = msg;
  showToast(msg, "ok");
});

document.getElementById("btn-modal-fill-suggested")?.addEventListener("click", () => {
  const asset = allAssetsCache.find((a) => a.id === activeModalAssetId);
  if (!asset) return;
  document.getElementById("modal-compat-tags").value = (asset.suggestedCompatTags || []).join(", ");
});

document.getElementById("btn-modal-save-extra")?.addEventListener("click", async () => {
  if (!activeModalAssetId) return;
  const statusEl = document.getElementById("modal-save-status");
  try {
    const asset = allAssetsCache.find((a) => a.id === activeModalAssetId);
    const payload = {
      release_date: document.getElementById("modal-release-date").value,
      purchase_date: document.getElementById("modal-purchase-date").value,
      booth_shop_url: document.getElementById("modal-shop-url").value.trim(),
      polygon_count: document.getElementById("modal-polygon-count").value.trim(),
      material_count: document.getElementById("modal-material-count").value.trim(),
      spec_notes: document.getElementById("modal-spec-notes").value.trim(),
      manual_fit: document.getElementById("modal-manual-fit").checked,
    };
    if (asset && asset.assetType === "Avatar") {
      payload.avatar_compat_tags = splitCsv(document.getElementById("modal-compat-tags").value);
    }
    await api(`/api/assets/${encodeURIComponent(activeModalAssetId)}/extra`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
    const msg = _t("dash.config.saved");
    statusEl.textContent = msg;
    showToast(msg, "ok");
    await loadAssets();
    if (asset && asset.assetType === "Avatar") {
      await loadModalAvatarCompatibility(activeModalAssetId);
    }
  } catch (e) {
    const msg = _t("dash.common.saveError", { error: e.message });
    statusEl.textContent = msg;
    showToast(msg, "error");
  }
});

document.getElementById("modal-compat-include-mf")?.addEventListener("change", () => {
  if (activeModalAssetId) loadModalAvatarCompatibility(activeModalAssetId);
});
document.getElementById("modal-compat-search")?.addEventListener("input", renderModalCompatList);

document.getElementById("filter-avatar-compat")?.addEventListener("change", resetFilterRender);
document.getElementById("filter-include-manual-fit")?.addEventListener("change", resetFilterRender);
document.getElementById("btn-view-list")?.addEventListener("click", () => {
  assetsViewMode = "list";
  syncUrlState();
  renderAssetsTable();
});
document.getElementById("btn-view-tile")?.addEventListener("click", () => {
  assetsViewMode = "tile";
  syncUrlState();
  renderAssetsTable();
});
