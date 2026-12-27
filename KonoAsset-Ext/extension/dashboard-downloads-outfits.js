// --- VTYLE Shop 一括登録 & Chrome/Edge DL履歴インポート & オリジナルzip移動 ---

let dlScanItemsCache = [];

document.getElementById("btn-vtyle-register")?.addEventListener("click", async () => {
  const out = document.getElementById("vtyle-output");
  const text = document.getElementById("vtyle-urls-input")?.value || "";
  if (!text.trim()) {
    const msg = _t("dash.vtyle.pasteHint");
    out.textContent = msg;
    showToast(msg, "warn");
    return;
  }
  out.textContent = _t("dash.vtyle.fetching");
  try {
    const res = await api("/api/vtyle/register", {
      method: "POST",
      body: JSON.stringify({ text, assetType: "AvatarWearable" }),
    });
    const msg = _t("dash.vtyle.regDone", { added: res.registeredCount, skipped: res.skippedExistingCount });
    out.textContent = msg;
    showToast(msg, "ok");
    document.getElementById("vtyle-urls-input").value = "";
    await reloadAll();
  } catch (e) {
    const msg = _t("err.generic", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
});

document.getElementById("dl-check-all")?.addEventListener("change", (e) => {
  document.querySelectorAll(".dl-check").forEach((c) => (c.checked = e.target.checked));
});

document.getElementById("btn-dl-scan")?.addEventListener("click", async () => {
  const out = document.getElementById("dl-output");
  const dbsEl = document.getElementById("dl-dbs-info");
  const tbody = document.getElementById("dl-tbody");
  out.textContent = _t("dash.dl.scanning");
  try {
    const customPath = (document.getElementById("dl-custom-history")?.value || "").trim();
    const onlyKnownShops = document.getElementById("dl-only-shops")?.checked ?? true;
    const res = await api("/api/downloads/scan", {
      method: "POST",
      body: JSON.stringify({
        historyPaths: customPath ? [customPath] : [],
        onlyKnownShops,
        limit: 200,
      }),
    });
    dlScanItemsCache = res.items || [];
    dbsEl.textContent = _t("dash.dl.dbsInfo", { count: (res.scannedDbs || []).length }) + (res.errors?.length ? ` / ${res.errors.join("; ")}` : "");
    const doneMsg = _t("dash.dl.scanDone", { count: res.totalFound });
    out.textContent = doneMsg;
    showToast(doneMsg, "ok");

    if (!dlScanItemsCache.length) {
      tbody.replaceChildren(createEmptyRow(4, _t("dash.dl.empty")));
      return;
    }

    tbody.replaceChildren(
      ...dlScanItemsCache.map((item, idx) => {
        const shopBadge =
          item.shopType === "booth"
            ? createBadge("BOOTH", "pink")
            : item.shopType === "vtyle"
              ? createBadge("VTYLE", "blue")
              : createBadge(_t("dash.dl.otherShop"));
        const statusBadge = item.alreadyInKonoAsset
          ? createBadge(_t("dash.booth.registered"), "ok")
          : createBadge(_t("dash.dl.unregistered"), "warn");
        const fileBadge = item.fileExists
          ? createBadge(_t("dash.dl.fileExists"), "ok")
          : createBadge(_t("dash.dl.fileMissing"), "danger");
        const safeSrc = safeHttpUrl(item.sourceUrl);
        const srcNode = safeSrc
          ? domEl("a", { href: safeSrc, target: "_blank", rel: "noopener noreferrer", text: safeSrc })
          : String(item.sourceUrl || _t("dash.dl.noUrl"));
        return domEl(
          "tr",
          {},
          domEl("td", {}, domEl("input", { type: "checkbox", className: "dl-check", value: idx, checked: !item.alreadyInKonoAsset })),
          domEl("td", {}, shopBadge, " ", statusBadge, " ", fileBadge),
          domEl("td", {}, domEl("strong", { text: item.fileName }), domEl("div", { className: "muted", text: item.downloadDate || _t("dash.dl.dateUnknown") })),
          domEl("td", { className: "muted", style: "word-break:break-all;" }, srcNode)
        );
      })
    );
  } catch (e) {
    const msg = _t("dash.dl.scanError", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
});

document.getElementById("btn-dl-import")?.addEventListener("click", async () => {
  const out = document.getElementById("dl-output");
  const indices = Array.from(document.querySelectorAll(".dl-check:checked")).map((c) => Number(c.value));
  if (!indices.length) {
    const msg = _t("dash.dl.selectFirst");
    out.textContent = msg;
    showToast(msg, "warn");
    return;
  }
  const entries = indices.map((i) => dlScanItemsCache[i]).filter(Boolean);
  out.textContent = _t("dash.dl.importing");
  try {
    const res = await api("/api/downloads/import", {
      method: "POST",
      body: JSON.stringify({
        entries,
        assetType: "AvatarWearable",
        archiveOriginal: document.getElementById("dl-archive-zip")?.checked ?? true,
        moveOriginal: document.getElementById("dl-move-zip")?.checked ?? false,
      }),
    });
    const msg = _t("dash.dl.importDone", {
      imported: res.importedCount,
      created: res.createdNewCount,
      archived: res.archivedFilesCount,
    });
    out.textContent = msg;
    showToast(msg, "ok");
    await reloadAll();
  } catch (e) {
    const msg = _t("dash.dl.importError", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
});

document.getElementById("btn-orig-archive")?.addEventListener("click", async () => {
  const out = document.getElementById("orig-output");
  const assetId = document.getElementById("orig-asset-select")?.value;
  const srcPath = (document.getElementById("orig-file-path")?.value || "").trim();
  const move = document.getElementById("orig-move-flag")?.checked ?? false;
  if (!assetId || !srcPath) {
    const msg = _t("dash.orig.needArgs");
    out.textContent = msg;
    showToast(msg, "warn");
    return;
  }
  out.textContent = move ? _t("dash.orig.moving") : _t("dash.orig.copying");
  try {
    const res = await api(`/api/assets/${encodeURIComponent(assetId)}/archive-original`, {
      method: "POST",
      body: JSON.stringify({ srcPath, move }),
    });
    const msg = move
      ? _t("dash.orig.doneMove", { path: res.destPath })
      : _t("dash.orig.doneCopy", { path: res.destPath });
    out.textContent = msg;
    showToast(msg, "ok");
    document.getElementById("orig-file-path").value = "";
  } catch (e) {
    const msg = _t("err.generic", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
});

// --- Phase 7: コーデ管理 / アップデートチェッカー / 容量・ポリゴン数 ---

let outfitsCache = [];
let outfitSelectedAssetIds = new Set();

function formatBytesHuman(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function refreshOutfitPickers() {
  const avSel = document.getElementById("outfit-avatar-select");
  if (avSel) {
    const prev = avSel.value;
    const avatars = allAssetsCache.filter((a) => a.assetType === "Avatar");
    avSel.replaceChildren(
      domEl("option", { value: "", text: _t("dash.outfits.selectAvatar") }),
      ...avatars.map((a) => domEl("option", { value: a.id, text: a.description?.name || a.id }))
    );
    if (prev) avSel.value = prev;
  }

  const uSel = document.getElementById("outfit-unity-project-select");
  if (uSel) {
    const prevU = uSel.value;
    if (!unityProjectsCache.length) {
      uSel.replaceChildren(domEl("option", { value: "", text: _t("dash.outfits.noUnityProj") }));
    } else {
      uSel.replaceChildren(
        ...unityProjectsCache.map((p) => domEl("option", { value: p.path, dataset: { name: p.name }, text: p.name || p.path }))
      );
      if (prevU) uSel.value = prevU;
    }
  }
  renderOutfitAssetPicker();
}

function renderOutfitAssetPicker() {
  const box = document.getElementById("outfit-asset-picker");
  const countEl = document.getElementById("outfit-selected-count");
  if (!box) return;
  const q = (document.getElementById("outfit-asset-filter")?.value || "").trim().toLowerCase();
  const candidates = allAssetsCache.filter((a) => {
    if (a.assetType === "Avatar") return false;
    if (!q) return true;
    const hay = `${a.description?.name || ""} ${a.category || ""} ${(a.description?.tags || []).join(" ")}`.toLowerCase();
    return hay.includes(q);
  });

  if (countEl) countEl.textContent = _t("dash.outfits.selectedCount", { count: outfitSelectedAssetIds.size });

  if (!candidates.length) {
    box.replaceChildren(domEl("div", { className: "muted", text: _t("dash.assets.empty") }));
    return;
  }
  box.replaceChildren(
    ...candidates.map((a) => {
      const checked = outfitSelectedAssetIds.has(a.id);
      return domEl(
        "label",
        { className: `outfit-pick-card${checked ? " selected" : ""}` },
        domEl("input", { type: "checkbox", className: "outfit-asset-cb", value: a.id, checked }),
        createThumbBoxElement(a, "asset-thumb-sm"),
        domEl(
          "div",
          { className: "outfit-pick-meta" },
          domEl("span", { className: "outfit-pick-name", text: a.description?.name || a.id }),
          domEl("span", { className: "muted", text: a.category || formatAssetType(a.assetType) })
        )
      );
    })
  );

  observeThumbnails(box);

  box.querySelectorAll(".outfit-asset-cb").forEach((cb) => {
    cb.addEventListener("change", () => {
      if (cb.checked) outfitSelectedAssetIds.add(cb.value);
      else outfitSelectedAssetIds.delete(cb.value);
      cb.closest(".outfit-pick-card")?.classList.toggle("selected", cb.checked);
      if (countEl) countEl.textContent = _t("dash.outfits.selectedCount", { count: outfitSelectedAssetIds.size });
    });
  });
}

document.getElementById("outfit-asset-filter")?.addEventListener("input", renderOutfitAssetPicker);

function resetOutfitForm() {
  document.getElementById("outfit-edit-id").value = "";
  document.getElementById("outfit-name").value = "";
  document.getElementById("outfit-avatar-select").value = "";
  document.getElementById("outfit-notes").value = "";
  outfitSelectedAssetIds = new Set();
  renderOutfitAssetPicker();
}

document.getElementById("btn-outfit-reset")?.addEventListener("click", resetOutfitForm);

document.getElementById("btn-outfit-save")?.addEventListener("click", async () => {
  const out = document.getElementById("outfit-output");
  const name = (document.getElementById("outfit-name")?.value || "").trim();
  if (!name) {
    const msg = _t("dash.outfits.nameRequired");
    out.textContent = msg;
    showToast(msg, "warn");
    return;
  }
  try {
    await api("/api/outfits", {
      method: "POST",
      body: JSON.stringify({
        id: document.getElementById("outfit-edit-id").value.trim(),
        name,
        avatarId: document.getElementById("outfit-avatar-select").value,
        assetIds: Array.from(outfitSelectedAssetIds),
        notes: document.getElementById("outfit-notes").value.trim(),
      }),
    });
    const msg = _t("dash.outfits.saved", { name });
    out.textContent = msg;
    showToast(msg, "ok");
    resetOutfitForm();
    await loadOutfits();
    await loadHealth();
  } catch (e) {
    const msg = _t("dash.common.saveError", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
});

async function loadOutfits() {
  const tbody = document.getElementById("outfits-tbody");
  if (!tbody) return;
  try {
    const res = await api("/api/outfits");
    outfitsCache = res.items || [];
    if (!outfitsCache.length) {
      tbody.replaceChildren(createEmptyRow(3, _t("dash.outfits.empty")));
      return;
    }
    const byId = new Map(allAssetsCache.map((a) => [a.id, a]));
    tbody.replaceChildren(
      ...outfitsCache.map((o) => {
        const avName = byId.get(o.avatar_id)?.description?.name || (o.avatar_id ? o.avatar_id : _t("dash.lic.unset"));
        const cnt = (o.asset_ids || []).length;
        return domEl(
          "tr",
          {},
          domEl("td", {}, domEl("strong", { text: o.name }), o.notes ? domEl("div", { className: "muted", text: o.notes }) : null),
          domEl(
            "td",
            {},
            createBadge(_t("dash.outfits.avatarLabel", { name: avName }), "blue"),
            " ",
            createBadge(_t("dash.outfits.itemsCount", { count: cnt }), "ok")
          ),
          domEl(
            "td",
            {},
            domEl(
              "div",
              { className: "controls", style: "margin:0;" },
              domEl("button", { className: "secondary btn-outfit-credits", dataset: { id: o.id }, text: _t("dash.outfits.creditsBtn") }),
              domEl("button", { className: "pink btn-outfit-unity", dataset: { id: o.id }, text: _t("dash.outfits.unityBtn") }),
              domEl("button", { className: "secondary btn-outfit-edit", dataset: { id: o.id }, text: _t("dash.outfits.editBtn") }),
              domEl("button", { className: "danger btn-outfit-del", dataset: { id: o.id }, text: _t("dash.backup.deleteBtn") })
            )
          )
        );
      })
    );

    tbody.querySelectorAll(".btn-outfit-credits").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const out = document.getElementById("outfit-output");
        try {
          const c = await api(`/api/outfits/${encodeURIComponent(btn.dataset.id)}/credits`);
          document.getElementById("outfit-credits-box").classList.remove("hidden");
          document.getElementById("outfit-credits-pre").textContent = c.markdown || "";
          const warnEl = document.getElementById("outfit-credits-warnings");
          if (warnEl) {
            if ((c.warnings || []).length) {
              const nodes = [];
              c.warnings.forEach((w, idx) => {
                if (idx > 0) nodes.push(document.createTextNode(" "));
                nodes.push(createBadge(`注意: ${w}`, "warn"));
              });
              warnEl.replaceChildren(...nodes);
            } else {
              warnEl.replaceChildren(createBadge(_t("dash.outfits.noLicWarn"), "ok"));
            }
          }
          const msg = _t("dash.outfits.creditsDone", { name: c.outfitName, count: c.itemCount });
          out.textContent = msg;
          showToast(msg, "ok");
        } catch (e) {
          const msg = _t("err.generic", { error: e.message });
          out.textContent = msg;
          showToast(msg, "error");
        }
      });
    });

    tbody.querySelectorAll(".btn-outfit-unity").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const out = document.getElementById("outfit-output");
        const sel = document.getElementById("outfit-unity-project-select");
        const projPath = sel?.value || "";
        const projName = sel?.selectedOptions?.[0]?.dataset?.name || "";
        if (!projPath) {
          const msg = _t("dash.unity.selectProjectFirst");
          out.textContent = msg;
          showToast(msg, "warn");
          return;
        }
        out.textContent = _t("dash.unity.sending");
        try {
          const outfitPayload = { projectPath: projPath, projectName: projName };
          const hostCall = invokeParentUnityAction("send_outfit", outfitPayload, btn.dataset.id);
          const r = hostCall
            ? await hostCall
            : await api(`/api/outfits/${encodeURIComponent(btn.dataset.id)}/send-unity`, {
                method: "POST",
                body: JSON.stringify(outfitPayload),
              });
          const msg = _t("dash.outfits.unityDone", { count: r.copiedFilesCount, dest: r.destWindowsDir || r.destDir });
          out.textContent = msg;
          showToast(msg, "ok");
          await loadUnityHistory();
        } catch (e) {
          const msg = _t("dash.unity.sendError", { error: e.message });
          out.textContent = msg;
          showToast(msg, "error");
        }
      });
    });

    tbody.querySelectorAll(".btn-outfit-edit").forEach((btn) => {
      btn.addEventListener("click", () => {
        const o = outfitsCache.find((x) => x.id === btn.dataset.id);
        if (!o) return;
        document.getElementById("outfit-edit-id").value = o.id;
        document.getElementById("outfit-name").value = o.name || "";
        document.getElementById("outfit-avatar-select").value = o.avatar_id || "";
        document.getElementById("outfit-notes").value = o.notes || "";
        outfitSelectedAssetIds = new Set(o.asset_ids || []);
        renderOutfitAssetPicker();
        document.getElementById("outfit-output").textContent = _t("dash.outfits.editing", { name: o.name });
      });
    });

    tbody.querySelectorAll(".btn-outfit-del").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const o = outfitsCache.find((x) => x.id === btn.dataset.id);
        if (!confirm(_t("dash.outfits.deleteConfirm", { name: o?.name || btn.dataset.id }))) return;
        await api(`/api/outfits/${encodeURIComponent(btn.dataset.id)}/delete`, { method: "POST" });
        await loadOutfits();
        await loadHealth();
      });
    });
  } catch (e) {
    tbody.replaceChildren(createEmptyRow(3, _t("dash.common.loadError", { error: e.message })));
  }
}

document.getElementById("btn-outfit-copy-credits")?.addEventListener("click", async () => {
  const txt = document.getElementById("outfit-credits-pre")?.textContent || "";
  if (!txt) return;
  await navigator.clipboard.writeText(txt);
  const msg = _t("dash.outfits.creditsCopied");
  document.getElementById("outfit-output").textContent = msg;
  showToast(msg, "ok");
});

// --- BOOTH アップデートチェッカー ---

async function loadUpdates() {
  const tbody = document.getElementById("updates-tbody");
  if (!tbody) return;
  try {
    const res = await api("/api/updates");
    const items = res.items || [];
    if (!items.length) {
      tbody.replaceChildren(createEmptyRow(5, _t("dash.updates.empty")));
      return;
    }
    tbody.replaceChildren(
      ...items.map((u) => {
        const badge = u.has_update
          ? createBadge(_t("dash.updates.hasUpdate"), "danger")
          : createBadge(_t("dash.updates.latest"), "ok");
        const url = safeHttpUrl(`https://booth.pm/ja/items/${encodeURIComponent(String(u.booth_item_id ?? ""))}`);
        const boothNode = url
          ? domEl("a", { href: url, target: "_blank", rel: "noopener noreferrer", text: `BOOTH #${u.booth_item_id}` })
          : `BOOTH #${u.booth_item_id}`;
        return domEl(
          "tr",
          {},
          domEl("td", {}, badge),
          domEl("td", {}, domEl("strong", { text: u.asset_name || u.last_title }), domEl("div", { className: "muted" }, boothNode)),
          domEl(
            "td",
            {},
            String(u.update_reason || ""),
            u.last_price ? domEl("div", { className: "muted", text: _t("dash.updates.price", { price: u.last_price }) }) : null
          ),
          domEl("td", { className: "muted", text: (u.last_checked_at || "").slice(0, 19).replace("T", " ") }),
          domEl(
            "td",
            {},
            u.has_update
              ? domEl("button", { className: "secondary btn-update-dismiss", dataset: { bid: u.booth_item_id }, text: _t("dash.updates.dismissBtn") })
              : domEl("span", { className: "muted", text: "-" })
          )
        );
      })
    );

    tbody.querySelectorAll(".btn-update-dismiss").forEach((btn) => {
      btn.addEventListener("click", async () => {
        await api(`/api/updates/${encodeURIComponent(btn.dataset.bid)}/dismiss`, { method: "POST" });
        await loadUpdates();
        await loadHealth();
      });
    });
  } catch (e) {
    tbody.replaceChildren(createEmptyRow(5, _t("dash.common.loadError", { error: e.message })));
  }
}

document.getElementById("btn-updates-check")?.addEventListener("click", async () => {
  const out = document.getElementById("updates-output");
  out.textContent = _t("dash.updates.checking");
  try {
    const res = await api("/api/updates/check", { method: "POST", body: JSON.stringify({}) });
    const msg = _t("dash.updates.checkDone", {
      checked: res.checkedCount,
      found: res.updatesFoundCount,
      specs: res.specsExtractedCount,
    }) + (res.errors?.length ? ` / Error: ${res.errors.length}` : "");
    out.textContent = msg;
    showToast(msg, res.errors?.length ? "warn" : "ok");
    await Promise.all([loadUpdates(), loadAssets(), loadStorageAnalysis(), loadHealth()]);
  } catch (e) {
    const msg = _t("err.generic", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
});
