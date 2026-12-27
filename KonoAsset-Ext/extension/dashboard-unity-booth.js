// --- Phase 3: Unity プロジェクトへの受け渡し ---

async function loadUnityProjects() {
  const data = await api("/api/unity/projects");
  unityProjectsCache = data.items || [];
  const listEl = document.getElementById("unity-projects-list");
  const sel = document.getElementById("unity-project-select");

  if (!unityProjectsCache.length) {
    listEl.textContent = _t("dash.unity.noProjects");
    sel.replaceChildren(domEl("option", { value: "", text: _t("dash.unity.noProjectOpt") }));
    return;
  }

  listEl.replaceChildren(
    ...unityProjectsCache.map((p, idx) => {
      const badge = p.isValidUnityProject
        ? createBadge(_t("dash.unity.valid"), "ok")
        : p.exists
          ? createBadge(_t("dash.unity.folderOnly"), "warn")
          : createBadge(_t("dash.unity.missing"), "danger");
      return domEl(
        "div",
        { style: "margin:4px 0;" },
        badge,
        " ",
        domEl("strong", { text: p.name }),
        " ",
        domEl("span", { className: "muted", text: p.path }),
        " ",
        domEl("button", { className: "secondary", style: "padding:2px 8px;font-size:11px;", dataset: { delUproj: idx }, text: _t("dash.backup.deleteBtn") })
      );
    })
  );

  listEl.querySelectorAll("[data-del-uproj]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const idx = Number(btn.dataset.delUproj);
      const next = unityProjectsCache
        .filter((_, i) => i !== idx)
        .map((p) => ({ name: p.name, path: p.path }));
      const hostCall = invokeParentUnityAction("save_projects", { projects: next });
      if (!hostCall) {
        const msg = "Unity プロジェクトの削除は KonoAsset+Plus アプリ内の管理画面から実行してください";
        const out = document.getElementById("unity-output");
        if (out) out.textContent = msg;
        showToast(msg, "warn");
        return;
      }
      try {
        await hostCall;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const out = document.getElementById("unity-output");
        if (out) out.textContent = msg;
        showToast(msg, "error");
        return;
      }
      await loadUnityProjects();
    });
  });

  sel.replaceChildren(
    ...unityProjectsCache.map((p, idx) => domEl("option", { value: idx, text: `${p.name} (${p.path})` }))
  );
}

async function loadUnityAssetFiles(assetId) {
  const tbody = document.getElementById("unity-files-tbody");
  const banner = document.getElementById("unity-license-banner");
  if (!assetId) {
    tbody.replaceChildren(createEmptyRow(3, _t("dash.unity.selectAsset")));
    banner.replaceChildren();
    return;
  }
  const data = await api(`/api/unity/assets/${encodeURIComponent(assetId)}/files`);
  banner.replaceChildren(
    domEl("div", { className: "muted" }, _t("dash.unity.licenseCheck"), createLicenseBadgesFragment(data.license))
  );

  if (!data.files.length) {
    tbody.replaceChildren(createEmptyRow(3, _t("dash.unity.noFiles")));
    return;
  }

  tbody.replaceChildren(
    ...data.files.map((f) => {
      const kb = (f.sizeBytes / 1024).toFixed(1);
      return domEl(
        "tr",
        {},
        domEl(
          "td",
          {},
          f.isUnityPackage ? createBadge(".unitypackage", "ok") : null,
          f.isUnityPackage ? " " : null,
          domEl("strong", { text: f.fileName }),
          domEl("div", { className: "muted", text: f.relPath })
        ),
        domEl("td", { className: "muted", text: `${kb} KB` }),
        domEl(
          "td",
          {},
          domEl("button", { dataset: { uCopy: f.relPath }, text: _t("dash.unity.copyBtn") }),
          " ",
          domEl("button", { className: "secondary", dataset: { uOpen: f.relPath }, text: _t("dash.unity.openBtn") })
        )
      );
    })
  );

  tbody.querySelectorAll("[data-u-copy]").forEach((btn) => {
    btn.addEventListener("click", () => sendToUnity(assetId, btn.dataset.uCopy, "copy_to_inbox"));
  });
  tbody.querySelectorAll("[data-u-open]").forEach((btn) => {
    btn.addEventListener("click", () => sendToUnity(assetId, btn.dataset.uOpen, "open_in_unity"));
  });
}

async function sendToUnity(assetId, relPath, mode) {
  const out = document.getElementById("unity-output");
  const projIdx = document.getElementById("unity-project-select").value;
  const proj = unityProjectsCache[Number(projIdx)] || null;
  if (mode === "copy_to_inbox" && !proj) {
    const msg = _t("dash.unity.selectProjectFirst");
    out.textContent = msg;
    showToast(msg, "warn");
    return;
  }
  out.textContent = _t("dash.unity.sending");
  try {
    const payload = {
      assetId,
      relPath,
      mode,
      projectName: proj ? proj.name : "",
      projectPath: proj ? proj.path : "",
      writeLicenseMemo: document.getElementById("unity-write-memo").checked,
    };
    const hostCall = invokeParentUnityAction("send_asset", payload);
    if (!hostCall) {
      throw new Error("Unity への送信は KonoAsset+Plus アプリ内の管理画面から実行してください");
    }
    const res = await hostCall;
    const msg = mode === "copy_to_inbox"
      ? _t("dash.unity.copyDone", { path: res.destWindowsPath })
      : _t("dash.unity.openDone", { path: res.launchedWindowsPath });
    out.textContent = msg;
    showToast(msg, "ok");
    await loadUnityHistory();
  } catch (e) {
    const msg = _t("dash.unity.sendError", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
}

async function loadUnityHistory() {
  const tbody = document.getElementById("unity-history-tbody");
  const data = await api("/api/unity/history");
  if (!data.items.length) {
    tbody.replaceChildren(createEmptyRow(4, _t("dash.unity.noHistory")));
    return;
  }
  tbody.replaceChildren(
    ...data.items.map((h) =>
      domEl(
        "tr",
        {},
        domEl("td", { className: "muted", text: h.sent_at }),
        domEl("td", {}, domEl("strong", { text: h.asset_name })),
        domEl("td", { text: h.file_name }),
        domEl("td", { className: "muted" }, createBadge(h.mode), " ", String(h.project_name ?? ""))
      )
    )
  );
}

// BOOTH 巡回リスト
let boothCrawlCache = [];

function renderBoothCrawlTable() {
  const tbody = document.getElementById("booth-tbody");
  const filter = document.getElementById("booth-list-filter")?.value || "all";
  const items = boothCrawlCache.filter((item) => {
    const lt = item.list_type || "wishlist";
    if (filter === "purchased") return lt === "purchased";
    if (filter === "wishlist") return lt !== "purchased";
    return true;
  });

  if (!items.length) {
    tbody.replaceChildren(createEmptyRow(5, _t("dash.booth.empty")));
    return;
  }
  tbody.replaceChildren(
    ...items.map((item) => {
      const statusClass =
        item.status === "registered" ? "ok" : item.status === "error" ? "danger" : item.status === "fetched" ? "pink" : "warn";
      const listBadge =
        item.list_type === "purchased"
          ? createBadge(_t("dash.booth.purchased"), "ok")
          : createBadge(_t("dash.booth.wishlist"), "warn");
      const dupBadge = item.alreadyInKonoAsset ? createBadge(_t("dash.booth.registered"), "ok") : null;
      const errNote = item.error_message ? domEl("div", { className: "muted", style: "color:var(--danger);", text: item.error_message }) : null;
      const safeItemUrl = safeHttpUrl(item.url);
      const itemLinkNode = safeItemUrl
        ? domEl("a", { href: safeItemUrl, target: "_blank", rel: "noopener noreferrer", text: `#${item.booth_item_id}` })
        : `#${item.booth_item_id}`;
      return domEl(
        "tr",
        {},
        domEl("td", {}, domEl("input", { type: "checkbox", className: "booth-check", value: item.booth_item_id, checked: !item.alreadyInKonoAsset })),
        domEl("td", {}, listBadge, " ", createBadge(item.status, statusClass), dupBadge ? " " : null, dupBadge),
        domEl(
          "td",
          {},
          domEl("strong", { text: item.title || _t("dash.booth.unfetched", { id: item.booth_item_id }) }),
          domEl("div", { className: "muted" }, `${item.creator || ""} `, itemLinkNode),
          errNote
        ),
        domEl("td", { className: "muted", text: `${item.category_hint || "-"} / ${item.price || "-"}` }),
        domEl("td", {}, domEl("button", { className: "secondary", dataset: { delBooth: item.booth_item_id }, text: _t("dash.backup.deleteBtn") }))
      );
    })
  );

  tbody.querySelectorAll("[data-del-booth]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await api(`/api/booth/crawl/${encodeURIComponent(btn.dataset.delBooth)}/delete`, { method: "POST", body: "{}" });
      await loadBoothCrawl();
      await loadHealth();
    });
  });
}

async function loadBoothCrawl() {
  const data = await api("/api/booth/crawl");
  boothCrawlCache = data.items || [];
  renderBoothCrawlTable();
}

async function loadQueue() {
  const tbody = document.getElementById("queue-tbody");
  const data = await api("/api/watcher/queue");
  if (!data.items.length) {
    tbody.replaceChildren(createEmptyRow(4, _t("dash.watcher.empty")));
    return;
  }
  tbody.replaceChildren(
    ...data.items.map((item) => {
      const badgeClass =
        item.status === "duplicate" ? "danger" : item.status === "pending" ? "ok" : "";
      const dupNote = item.duplicate_asset_id
        ? domEl("div", { className: "muted", text: _t("dash.watcher.dupUuid", { id: item.duplicate_asset_id, path: item.duplicate_rel_path }) })
        : null;
      const deeplink = `konoassets-plus://add-asset?path=${encodeURIComponent(item.file_path)}`;
      return domEl(
        "tr",
        {},
        domEl("td", {}, createBadge(item.status, badgeClass)),
        domEl("td", {}, domEl("strong", { text: item.file_name }), domEl("div", { className: "muted", text: item.file_path }), dupNote),
        domEl("td", { className: "muted" }, domEl("code", { text: String(item.sha256 || "").slice(0, 12) })),
        domEl(
          "td",
          {},
          domEl("a", { href: deeplink }, domEl("button", { className: "secondary", text: _t("dash.watcher.sendBtn") })),
          " ",
          domEl("button", { className: "secondary", dataset: { dismiss: item.id }, text: _t("dash.watcher.dismissBtn") })
        )
      );
    })
  );

  tbody.querySelectorAll("[data-dismiss]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await api(`/api/watcher/queue/${encodeURIComponent(btn.dataset.dismiss)}/status`, {
        method: "POST",
        body: JSON.stringify({ status: "dismissed" }),
      });
      await loadQueue();
      await loadHealth();
    });
  });
}

async function loadBackups() {
  const tbody = document.getElementById("backups-tbody");
  const data = await api("/api/backups");
  if (!data.items.length) {
    tbody.replaceChildren(createEmptyRow(5, _t("dash.backup.empty")));
    return;
  }
  tbody.replaceChildren(
    ...data.items.map((b) =>
      domEl(
        "tr",
        {},
        domEl("td", {}, domEl("code", { text: b.id })),
        domEl("td", { className: "muted", text: b.createdAt }),
        domEl("td", { text: b.reason }),
        domEl("td", { className: "muted", text: (b.files || []).join(", ") }),
        domEl(
          "td",
          {},
          domEl("button", { className: "danger", dataset: { kapRole: "restore-backup", restore: b.id }, text: _t("dash.backup.restore") }),
          " ",
          domEl("button", { className: "danger", dataset: { mode: "full", restore: b.id }, text: _t("dash.backup.full") })
        )
      )
    )
  );

  tbody.querySelectorAll("[data-restore]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.restore;
      const mode = btn.dataset.mode || "partial";
      const expectedRemoved = data.items.find(item => item.id === id)?.removedFiles || [];
      const warning = mode === "full" ? _t("dash.backup.warning", { files: expectedRemoved.join(", ") || "—" }) + "\n" : "";
      if (!confirm(warning + _t("dash.backup.restoreConfirm", { id }))) {
        return;
      }
      const out = document.getElementById("backup-output");
      try {
        const res = await api(`/api/backups/${encodeURIComponent(id)}/restore`, { method: "POST", body: JSON.stringify({ mode, expectedRemoved }) });
        const msg = _t("dash.backup.restoreDone", { files: res.restoredFiles.join(", "), safety: res.safetyBackup.id });
        out.textContent = msg;
        showToast(msg, "ok");
        await reloadAll();
      } catch (e) {
        const msg = _t("dash.backup.restoreError", { error: e.message });
        out.textContent = msg;
        showToast(msg, "error");
      }
    });
  });
}

async function loadDashPluginsSummary() {
  const dirEl = document.getElementById("dash-plugins-dir");
  const listEl = document.getElementById("dash-plugins-list");
  if (!dirEl || !listEl) return;
  try {
    const data = await api("/api/plugins");
    dirEl.textContent = data.pluginsDir || "-";
    const items = data.plugins || [];
    if (!items.length) {
      listEl.replaceChildren(domEl("span", { className: "muted", text: _t("dash.plugins.empty") }));
      return;
    }
    listEl.replaceChildren(
      ...items.map((p) => {
        const badge = p.error
          ? createBadge(_t("dash.plugins.errorBadge"), "warn")
          : p.enabled
            ? createBadge(_t("dash.plugins.enabledBadge"), "ok")
            : createBadge(_t("dash.plugins.disabledBadge"));
        return domEl(
          "div",
          { style: "display:flex;justify-content:space-between;align-items:center;gap:8px;padding:6px 0;border-bottom:1px solid var(--border,#e2e8f0);" },
          domEl(
            "div",
            {},
            domEl("strong", { text: p.name || p.id }),
            " ",
            domEl("span", { className: "muted", text: p.version ? "v" + p.version : "" }),
            p.error ? domEl("div", { className: "muted", style: "font-size:11px;", text: p.error }) : null
          ),
          badge
        );
      })
    );
  } catch {
    dirEl.textContent = "-";
    listEl.replaceChildren(domEl("span", { className: "muted", text: _t("dash.plugins.empty") }));
  }
}

document.getElementById("btn-dash-plugins-refresh")?.addEventListener("click", loadDashPluginsSummary);

let savedConfig;
async function loadConfig() {
  const cfg = await api("/api/config");
  savedConfig = cfg;
  if (!_initThemeParam) applyDashboardTheme(cfg.ui_theme || "light");
  document.getElementById("cfg-share").checked = cfg.share_original === true;
  document.getElementById("cfg-share").disabled = !!cfg.libraryManaged;
  document.getElementById("cfg-konoasset-dir").readOnly = !!cfg.libraryManaged;
  document.getElementById("cfg-konoasset-dir").value = cfg.konoasset_data_dir || "";
  document.getElementById("cfg-watch-dirs").value = (cfg.watch_dirs || []).join("\n");
  const cfgUnp = document.getElementById("cfg-capture-unpurchased");
  if (cfgUnp) cfgUnp.checked = Boolean(cfg.booth_capture_unpurchased);
  loadDashPluginsSummary();
}

document.getElementById("booth-check-all").addEventListener("change", (e) => {
  document.querySelectorAll(".booth-check").forEach((c) => (c.checked = e.target.checked));
});

document.getElementById("btn-booth-add").addEventListener("click", async () => {
  const out = document.getElementById("booth-output");
  const text = document.getElementById("booth-urls-input").value;
  try {
    const res = await api("/api/booth/crawl/add", {
      method: "POST",
      body: JSON.stringify({ text }),
    });
    const msg = _t("dash.booth.added", { count: res.addedCount });
    out.textContent = msg;
    showToast(msg, "ok");
    document.getElementById("booth-urls-input").value = "";
    await loadBoothCrawl();
    await loadHealth();
  } catch (e) {
    const msg = _t("err.generic", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
});

document.getElementById("btn-booth-fetch").addEventListener("click", async () => {
  const out = document.getElementById("booth-output");
  out.textContent = _t("dash.booth.fetching");
  try {
    const res = await api("/api/booth/crawl/fetch", {
      method: "POST",
      body: JSON.stringify({ delaySec: 0.6 }),
    });
    const msg = _t("dash.booth.fetchDone", { ok: res.fetchedCount, err: res.errorCount });
    out.textContent = msg;
    showToast(msg, res.errorCount ? "warn" : "ok");
    await loadBoothCrawl();
  } catch (e) {
    const msg = _t("err.generic", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
});

document.getElementById("btn-booth-backfill-thumbnails")?.addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  const out = document.getElementById("booth-output");
  if (!btn || btn.disabled) return;
  btn.disabled = true;
  const orig = btn.textContent;
  btn.textContent = _t("booth_backfill_thumbnails_running");
  out.textContent = _t("booth_backfill_thumbnails_running");
  try {
    const res = await api("/api/booth/backfill-thumbnails", {
      method: "POST",
      body: JSON.stringify({ delaySec: 0.35 }),
    });
    const msg =
      res.missingCount === 0
        ? _t("booth_backfill_thumbnails_none")
        : _t("booth_backfill_thumbnails_done", {
            updated: res.updatedCount ?? 0,
            failed: res.failedCount ?? 0,
            missing: res.missingCount ?? 0,
          });
    out.textContent = msg;
    showToast(msg, res.failedCount > 0 ? "warn" : "ok");
    await reloadAll();
  } catch (err) {
    const msg = _t("booth_backfill_thumbnails_error", { message: err?.message || String(err) });
    out.textContent = msg;
    showToast(msg, "error");
  } finally {
    btn.disabled = false;
    btn.textContent = orig;
  }
});

document.getElementById("btn-booth-register").addEventListener("click", async () => {
  const out = document.getElementById("booth-output");
  const ids = Array.from(document.querySelectorAll(".booth-check:checked")).map((c) => Number(c.value));
  if (!ids.length) {
    const msg = _t("dash.booth.selectFirst");
    out.textContent = msg;
    showToast(msg, "warn");
    return;
  }
  try {
    const res = await api("/api/booth/crawl/register", {
      method: "POST",
      body: JSON.stringify({
        boothItemIds: ids,
        assetType: document.getElementById("booth-reg-type").value,
        defaultCategory: document.getElementById("booth-reg-category").value,
        defaultTags: splitCsv(document.getElementById("booth-reg-tags").value),
        skipExisting: true,
      }),
    });
    const msg = _t("dash.booth.regDone", {
      added: res.registeredCount,
      skipped: res.skippedExistingCount,
      backup: res.backup?.id || _t("dash.assets.none"),
    });
    out.textContent = msg;
    showToast(msg, "ok");
    await reloadAll();
  } catch (e) {
    const msg = _t("dash.booth.regError", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
});

document.getElementById("btn-hash-scan").addEventListener("click", async () => {
  const out = document.getElementById("watcher-output");
  out.textContent = _t("dash.watcher.hashing");
  try {
    const res = await api("/api/hashes/scan", { method: "POST", body: "{}" });
    const msg = _t("dash.watcher.hashDone", { files: res.indexedFiles, unique: res.uniqueHashes });
    out.textContent = msg;
    showToast(msg, "ok");
  } catch (e) {
    const msg = _t("err.generic", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
});

document.getElementById("btn-watch-scan").addEventListener("click", async () => {
  const out = document.getElementById("watcher-output");
  out.textContent = _t("dash.watcher.scanning");
  try {
    const res = await api("/api/watcher/scan", { method: "POST", body: "{}" });
    const msg = _t("dash.watcher.scanDone", { total: res.scannedFiles, pending: res.pendingCount, dup: res.duplicateCount });
    out.textContent = msg;
    showToast(msg, "ok");
    await loadQueue();
    await loadHealth();
  } catch (e) {
    const msg = _t("err.generic", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
});

document.getElementById("btn-create-backup").addEventListener("click", async () => {
  const out = document.getElementById("backup-output");
  const reason = document.getElementById("backup-reason").value.trim() || "manual";
  try {
    const res = await api("/api/backups", {
      method: "POST",
      body: JSON.stringify({ reason }),
    });
    const msg = _t("dash.backup.created", { id: res.id });
    out.textContent = msg;
    showToast(msg, "ok");
    await loadBackups();
    await loadHealth();
  } catch (e) {
    const msg = _t("err.generic", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
});

document.getElementById("btn-save-config").addEventListener("click", async () => {
  const out = document.getElementById("config-output");
  const watchDirs = document
    .getElementById("cfg-watch-dirs")
    .value.split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  const nextShare = document.getElementById("cfg-share").checked;
  const nextDataDir = document.getElementById("cfg-konoasset-dir").value.trim();
  const nextCapture = Boolean(document.getElementById("cfg-capture-unpurchased")?.checked);

  const prevWatchDirs = Array.isArray(savedConfig?.watch_dirs) ? savedConfig.watch_dirs : [];
  const privilegedChanged =
    !savedConfig ||
    nextShare !== (savedConfig.share_original === true) ||
    nextDataDir !== String(savedConfig.konoasset_data_dir || "") ||
    JSON.stringify(watchDirs) !== JSON.stringify(prevWatchDirs);

  const restoreInputs = () => {
    if (savedConfig) {
      document.getElementById("cfg-share").checked = savedConfig.share_original === true;
      document.getElementById("cfg-konoasset-dir").value = savedConfig.konoasset_data_dir || "";
      document.getElementById("cfg-watch-dirs").value = (savedConfig.watch_dirs || []).join("\n");
      document.getElementById("cfg-capture-unpurchased").checked = !!savedConfig.booth_capture_unpurchased;
    }
  };

  try {
    if (privilegedChanged) {
      const hostCall = invokeParentUnityAction("save_config", {
        share_original: nextShare,
        konoasset_data_dir: nextDataDir,
        watch_dirs: watchDirs,
        booth_capture_unpurchased: nextCapture,
      });
      if (!hostCall) {
        throw new Error("フォルダや共有設定の変更は KonoAsset+Plus アプリ内の管理画面から保存してください");
      }
      await hostCall;
    } else {
      await api("/api/config", {
        method: "POST",
        body: JSON.stringify({
          booth_capture_unpurchased: nextCapture,
        }),
      });
    }
  } catch (err) {
    restoreInputs();
    const errMsg = err instanceof Error ? err.message : String(err);
    out.textContent = errMsg;
    showToast(errMsg, "error");
    return;
  }
  const msg = _t("dash.config.saved");
  out.textContent = msg;
  showToast(msg, "ok");
  await reloadAll();
});

document.getElementById("btn-unity-add-proj").addEventListener("click", async () => {
  const out = document.getElementById("unity-output");
  const name = document.getElementById("unity-proj-name").value.trim();
  const path = document.getElementById("unity-proj-path").value.trim();
  if (!path) return;
  const next = unityProjectsCache.map((p) => ({ name: p.name, path: p.path }));
  const tail = path.replace(/[\\/]+$/, "").split(/[\\/]/).pop();
  const defaultName = tail && !/^[A-Za-z]:$/.test(tail) ? tail : "";
  next.push({ name: name || defaultName || "UnityProject", path });
  const hostCall = invokeParentUnityAction("save_projects", { projects: next });
  if (!hostCall) {
    const msg = "Unity プロジェクトの追加・削除は KonoAsset+Plus アプリ内の管理画面から実行してください";
    if (out) out.textContent = msg;
    showToast(msg, "warn");
    return;
  }
  try {
    await hostCall;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (out) out.textContent = msg;
    showToast(msg, "error");
    return;
  }
  document.getElementById("unity-proj-name").value = "";
  document.getElementById("unity-proj-path").value = "";
  await loadUnityProjects();
});

document.getElementById("unity-asset-select").addEventListener("change", (e) => {
  loadUnityAssetFiles(e.target.value);
});
