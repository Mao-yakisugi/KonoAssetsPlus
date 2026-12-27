  function openPluginSettingsDialog(plugin) {
    if (pluginDetailModal) {
      openPluginDetailView(plugin.id);
      return;
    }
    _pluginSettingsPanels.get(plugin.id)?.[0]?.();
  }

  function getSafeHttpsUrl(raw) {
    const s = String(raw || "").trim();
    if (!s || !/^https:\/\//i.test(s)) return "";
    try {
      const u = new URL(s);
      if (u.protocol !== "https:" || !u.hostname || !u.hostname.includes(".")) return "";
      return u.href;
    } catch {
      return "";
    }
  }

  function classifySourceKind(urlStr) {
    if (!urlStr) return "";
    try {
      const host = new URL(urlStr).hostname.toLowerCase();
      if (host === "github.com" || host.endsWith(".github.io")) return "github";
      if (host === "booth.pm" || host.endsWith(".booth.pm")) return "booth";
      return "web";
    } catch {
      return "";
    }
  }

  function getPluginProvenanceInfo(p) {
    const safeHomepage = getSafeHttpsUrl(p?.homepage);
    const prov = p?.provenance && typeof p.provenance === "object" ? p.provenance : null;
    const official = Boolean(prov ? prov.official : false);
    const hasAuthor = Boolean(prov ? prov.hasAuthor : String(p?.author || "").trim());
    const sourceKind = String(prov?.sourceKind || p?.sourceKind || classifySourceKind(safeHomepage));
    const isPreferredSource = Boolean(
      prov ? prov.isPreferredSource : sourceKind === "github" || sourceKind === "booth"
    );
    let level = prov?.level;
    let missing = Array.isArray(prov?.missing) ? prov.missing.slice() : [];
    if (!level) {
      if (official) {
        level = "official";
        missing = [];
      } else {
        missing = [];
        if (!hasAuthor) missing.push("author");
        if (!safeHomepage) missing.push("homepage");
        else if (!isPreferredSource) missing.push("github_or_booth");
        level = hasAuthor && isPreferredSource ? "standard" : "low_trust";
      }
    }
    const reasonLabels = missing.map((code) => {
      if (code === "author") return kpPluginT("plugin.provenanceMissingAuthor");
      if (code === "homepage") return kpPluginT("plugin.provenanceMissingHomepage");
      if (code === "github_or_booth") return kpPluginT("plugin.provenanceNonStandardSource");
      return code;
    });
    const sourceLabel =
      sourceKind === "github"
        ? kpPluginT("plugin.sourceLinkGithub")
        : sourceKind === "booth"
        ? kpPluginT("plugin.sourceLinkBooth")
        : kpPluginT("plugin.sourceLinkWeb");
    return {
      level,
      official,
      hasAuthor,
      safeHomepage,
      sourceKind,
      sourceLabel,
      missing,
      reasonText: reasonLabels.join(" / "),
    };
  }

  function createSourceLinkEl(safeHomepage, sourceLabel) {
    const a = document.createElement("a");
    a.href = safeHomepage;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.textContent = sourceLabel;
    a.title = safeHomepage;
    a.style.cssText =
      "color:var(--primary,hsl(200 85% 45%));text-decoration:underline;text-underline-offset:2px;font-weight:500;";
    return a;
  }

  function renderPluginDetailContent(pluginId) {
    const p = _latestPlugins.find((x) => x.id === pluginId);
    const titleEl = document.getElementById("kp-plugin-detail-title");
    const verEl = document.getElementById("kp-plugin-detail-version");
    const metaEl = document.getElementById("kp-plugin-detail-meta");
    const actionsEl = document.getElementById("kp-plugin-detail-actions");
    const permsEl = document.getElementById("kp-plugin-detail-perms");
    const errorEl = document.getElementById("kp-plugin-detail-error");
    const emptyEl = document.getElementById("kp-plugin-detail-empty");
    const backBtn = document.getElementById("kp-plugin-detail-back");
    if (backBtn) backBtn.textContent = `← ${kpPluginT("plugin.backToList")}`;
    if (!titleEl || !metaEl || !actionsEl || !permsEl || !errorEl || !emptyEl) return;

    hideAllPluginFrames();
    if (!p) {
      openPluginsView();
      return;
    }

    const runtimeErr = _pluginRuntimeErrors.get(p.id) || "";
    const errMsg = p.error || runtimeErr;
    titleEl.textContent = getLocalizedPluginName(p);
    if (verEl) {
      verEl.textContent = p.version ? `v${p.version}` : "";
      verEl.style.display = p.version ? "inline-block" : "none";
    }

    const prov = getPluginProvenanceInfo(p);
    metaEl.innerHTML = "";
    const authorText = p.author
      ? `${kpPluginT("plugin.authorPrefix")} ${p.author}`
      : `${kpPluginT("plugin.authorPrefix")} ${kpPluginT("plugin.authorUnknown")}`;
    const authorSpan = document.createElement("span");
    authorSpan.textContent = authorText;
    metaEl.appendChild(authorSpan);
    if (prov.safeHomepage) {
      metaEl.appendChild(document.createTextNode(" · "));
      metaEl.appendChild(createSourceLinkEl(prov.safeHomepage, prov.sourceLabel));
    }
    if (prov.level === "low_trust" && prov.reasonText) {
      metaEl.appendChild(document.createTextNode(" · "));
      const warnSpan = document.createElement("span");
      warnSpan.className = "kp-badge outline medium-risk";
      warnSpan.textContent = `${kpPluginT("plugin.provenanceLowTrust")} (${prov.reasonText})`;
      metaEl.appendChild(warnSpan);
    }
    const localDetailSummary = getLocalizedPluginSummary(p);
    if (localDetailSummary) {
      const summaryDiv = document.createElement("div");
      summaryDiv.style.cssText = "margin-top:5px;font-size:13px;font-weight:600;color:var(--foreground,inherit);line-height:1.45;";
      summaryDiv.textContent = localDetailSummary;
      metaEl.appendChild(summaryDiv);
    }
    const localDetailDesc = getLocalizedPluginDesc(p);
    if (localDetailDesc) {
      const descDiv = document.createElement("div");
      descDiv.style.marginTop = "4px";
      descDiv.textContent = localDetailDesc;
      metaEl.appendChild(descDiv);
    }

    actionsEl.innerHTML = "";
    if (!p.error) {
      const openOneBtn = document.createElement("button");
      openOneBtn.type = "button";
      openOneBtn.className = "kp-btn sm";
      openOneBtn.textContent = kpPluginT("plugin.openPluginFolder");
      openOneBtn.onclick = async () => {
        try {
          const r = await requireBridgeIpc("openPluginFolder").openPluginFolder(p.id);
          const d = await r.json();
          if (!r.ok || !d.ok) throw new Error(d.error || `HTTP ${r.status}`);
        } catch (err) {
          showKpToast(kpPluginT("plugin.openFolderFailed", { error: err instanceof Error ? err.message : String(err) }), "error");
        }
      };
      actionsEl.appendChild(openOneBtn);

      const rmBtn = document.createElement("button");
      rmBtn.type = "button";
      rmBtn.className = "kp-btn sm destructive-outline";
      rmBtn.textContent = kpPluginT("plugin.uninstall");
      rmBtn.onclick = () => {
        openPluginUninstallModal(p, async () => {
          await refreshPluginsTab(false);
          openPluginsView();
        });
      };
      actionsEl.appendChild(rmBtn);
    }

    const sw = document.createElement("label");
    sw.className = "kp-switch";
    const chk = document.createElement("input");
    chk.type = "checkbox";
    chk.checked = Boolean(p.enabled);
    chk.disabled = Boolean(p.error);
    chk.addEventListener("change", async (e) => {
      const next = e.target.checked;
      if (next && p.runtime === "native") {
        if (!window.__kapAllowNativePlugins) {
          chk.checked = false;
          showKpToast(kpPluginT("plugin.nativeDisabledToast"), "warn");
          return;
        }
        if (p.trustStatus !== "approved") {
          chk.checked = false;
          openNativeApprovalModal(p, async () => {
            await refreshPluginsTab(false);
            renderPluginDetailContent(p.id);
          });
          return;
        }
      }
      try {
        const tr = await requireBridgeIpc("togglePlugin").togglePlugin(p.id, next);
        if (!tr.ok) {
          const errData = await tr.json().catch(() => ({}));
          throw new Error(errData.error || `HTTP ${tr.status}`);
        }
        if (next) {
          await mountSinglePlugin(p);
          showKpToast(kpPluginT("plugin.enabledToast", { name: p.name || p.id }), "ok");
        } else {
          unloadPlugin(p.id);
          showKpToast(kpPluginT("plugin.disabledToast", { name: p.name || p.id }), "info");
        }
        await refreshPluginsTab(false);
        if (next) renderPluginDetailContent(p.id);
        else openPluginsView();
      } catch (err) {
        chk.checked = !next;
        showKpToast(kpPluginT("plugin.loadFailed", { error: err instanceof Error ? err.message : String(err) }), "error");
      }
    });
    const slider = document.createElement("span");
    slider.className = "kp-slider";
    sw.appendChild(chk);
    sw.appendChild(slider);
    actionsEl.appendChild(sw);

    permsEl.innerHTML = "";
    if (Array.isArray(p.permissions) && p.permissions.length) {
      const detailMap = new Map(
        (Array.isArray(p.permissionDetails) ? p.permissionDetails : []).map((d) => [d.id, d])
      );
      for (const perm of p.permissions) {
        permsEl.appendChild(createPermBadgeEl(perm, detailMap));
      }
    }

    if (errMsg) {
      errorEl.style.display = "block";
      errorEl.textContent = `${kpPluginT("plugin.errorDetails")}: ${errMsg}`;
    } else {
      errorEl.style.display = "none";
      errorEl.textContent = "";
    }

    const frameEntry = frames.get(p.id);
    const hasEmbeddedPanel = Boolean(p.enabled && !errMsg && frameEntry?.hasPanel?.());
    if (hasEmbeddedPanel) {
      emptyEl.style.display = "none";
      if (pluginFramesLayer) pluginFramesLayer.style.display = "flex";
      frameEntry.show();
    } else {
      if (pluginFramesLayer) pluginFramesLayer.style.display = "none";
      emptyEl.style.display = "block";
      emptyEl.textContent = kpPluginT("plugin.noPanelHint");
    }
  }

  function openPluginDetailView(pluginId) {
    if (!pluginDetailModal) return;
    syncEmbeddedLayout();
    modalEl?.classList.remove("open");
    pluginsModal?.classList.remove("open");
    pluginDetailModal.classList.add("open");
    _activePlusView = { type: "plugin", pluginId };
    updateNavActiveStyles();
    renderPluginDetailContent(pluginId);
  }

  function openPluginsView() {
    if (!pluginsModal) return;
    _recordingShortcutAction = null;
    syncEmbeddedLayout();
    modalEl?.classList.remove("open");
    pluginDetailModal?.classList.remove("open");
    hideAllPluginFrames();
    pluginsModal.classList.add("open");
    _activePlusView = { type: "plugins" };
    updateNavActiveStyles();
    refreshPluginsTab(false);
  }
