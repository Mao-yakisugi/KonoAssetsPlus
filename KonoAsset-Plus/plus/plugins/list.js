  function renderSidebarPluginItems() {
    const section = document.getElementById("kp-sidebar-plugins-section");
    const listEl = document.getElementById("kp-sidebar-plugins-list");
    const headingEl = document.getElementById("kp-sidebar-plugins-heading");
    if (!section || !listEl) return;
    if (headingEl) headingEl.textContent = kpPluginT("plugin.sidebarHeading");

    const activePlugins = sortPluginsByOrder(
      _latestPlugins.filter((p) => p.enabled && !p.error)
    );
    listEl.innerHTML = "";
    if (!activePlugins.length) {
      section.style.display = "none";
      return;
    }
    section.style.display = "flex";

    let draggingId = null;
    activePlugins.forEach((p, idx) => {
      const item = document.createElement("div");
      item.className = "kp-sidebar-plugin-item";
      item.dataset.pluginId = p.id;
      item.draggable = true;
      const sidebarPluginName = getLocalizedPluginName(p);
      item.title = `${sidebarPluginName} (${kpPluginT("plugin.dragToReorder")})`;
      if (_activePlusView?.type === "plugin" && _activePlusView.pluginId === p.id) {
        item.classList.add("kp-nav-active");
      }

      const mainBtn = document.createElement("button");
      mainBtn.type = "button";
      mainBtn.className = "kp-sidebar-plugin-btn";

      if (p.icon) {
        const img = document.createElement("img");
        img.alt = "";
        img.className = "kp-sidebar-plugin-icon";
        const encodedIcon = String(p.icon).split("/").map((seg) => encodeURIComponent(seg)).join("/");
        _bridgeFetch(`${BRIDGE_URL}/api/plugins/${encodeURIComponent(p.id)}/files/${encodedIcon}`)
          .then((r) => (r.ok ? r.blob() : Promise.reject()))
          .then((blob) => {
            const reader = new FileReader();
            reader.onload = () => { img.src = reader.result; };
            reader.readAsDataURL(blob);
          })
          .catch(() => img.remove());
        mainBtn.appendChild(img);
      } else {
        const iconSpan = document.createElement("span");
        iconSpan.className = "kp-sidebar-plugin-svg";
        iconSpan.setAttribute("aria-hidden", "true");
        iconSpan.innerHTML = PUZZLE_ICON_SVG;
        mainBtn.appendChild(iconSpan);
      }

      const label = document.createElement("span");
      label.className = "kp-sidebar-plugin-label";
      label.textContent = sidebarPluginName;
      mainBtn.appendChild(label);

      mainBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        openPluginDetailView(p.id);
      });
      item.appendChild(mainBtn);

      const moveBox = document.createElement("div");
      moveBox.className = "kp-sidebar-plugin-moves";

      const upBtn = document.createElement("button");
      upBtn.type = "button";
      upBtn.className = "kp-move-btn";
      upBtn.title = kpPluginT("plugin.moveUp");
      upBtn.setAttribute("aria-label", kpPluginT("plugin.moveUp"));
      upBtn.textContent = "↑";
      upBtn.disabled = idx === 0;
      upBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        moveEnabledPluginByDelta(p.id, -1);
      });

      const downBtn = document.createElement("button");
      downBtn.type = "button";
      downBtn.className = "kp-move-btn";
      downBtn.title = kpPluginT("plugin.moveDown");
      downBtn.setAttribute("aria-label", kpPluginT("plugin.moveDown"));
      downBtn.textContent = "↓";
      downBtn.disabled = idx === activePlugins.length - 1;
      downBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        moveEnabledPluginByDelta(p.id, 1);
      });

      moveBox.appendChild(upBtn);
      moveBox.appendChild(downBtn);
      item.appendChild(moveBox);

      item.addEventListener("dragstart", (e) => {
        draggingId = p.id;
        item.classList.add("kp-dragging");
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", p.id);
        }
      });
      item.addEventListener("dragover", (e) => {
        e.preventDefault();
        if (!draggingId || draggingId === p.id) return;
        const rect = item.getBoundingClientRect();
        const after = e.clientY > rect.top + rect.height / 2;
        item.classList.toggle("kp-drop-before", !after);
        item.classList.toggle("kp-drop-after", after);
      });
      item.addEventListener("dragleave", () => {
        item.classList.remove("kp-drop-before", "kp-drop-after");
      });
      item.addEventListener("drop", (e) => {
        e.preventDefault();
        const sourceId = draggingId || e.dataTransfer?.getData("text/plain");
        const rect = item.getBoundingClientRect();
        const after = e.clientY > rect.top + rect.height / 2;
        item.classList.remove("kp-drop-before", "kp-drop-after");
        if (sourceId && sourceId !== p.id) {
          reorderEnabledPlugin(sourceId, p.id, after ? "after" : "before");
        }
      });
      item.addEventListener("dragend", () => {
        draggingId = null;
        item.classList.remove("kp-dragging");
        listEl.querySelectorAll(".kp-drop-before,.kp-drop-after").forEach((el) => {
          el.classList.remove("kp-drop-before", "kp-drop-after");
        });
      });

      listEl.appendChild(item);
    });
  }

  async function refreshPluginsTab(doRescan = false) {
    const epoch = bridgeEpoch;
    const listEl = document.getElementById("kp-plugins-list");
    const countEl = document.getElementById("kp-plugins-count");
    const dirEl = document.getElementById("kp-plugins-dir");
    const btnRescan = document.getElementById("kp-plugins-rescan");
    const btnOpen = document.getElementById("kp-plugins-open-folder");
    const hintEl = document.getElementById("kp-plugins-reload-hint");
    if (!listEl) return;

    if (btnRescan) btnRescan.textContent = kpPluginT("plugin.rescan");
    if (btnOpen) btnOpen.textContent = kpPluginT("plugin.openFolder");
    if (hintEl) hintEl.textContent = kpPluginT("plugin.reloadHint");
    const btnZip = document.getElementById("kp-plugins-install-zip");
    const btnDir = document.getElementById("kp-plugins-install-folder");
    if (btnZip) btnZip.textContent = kpPluginT("plugin.installZip");
    if (btnDir) btnDir.textContent = kpPluginT("plugin.installFolder");
    const btnAiGuide = document.getElementById("kp-plugins-copy-ai-guide");
    if (btnAiGuide) btnAiGuide.textContent = kpPluginT("plugin.copyAiGuide");

    try {
      const res = doRescan
        ? await _bridgeFetch(`${BRIDGE_URL}/api/plugins/rescan`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })
        : await _bridgeFetch(`${BRIDGE_URL}/api/plugins`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (epoch !== bridgeEpoch || !_bridgeOnline) return;
      const plugins = Array.isArray(data.plugins) ? data.plugins : [];
      _latestPlugins = plugins;
      window.__kapAllowNativePlugins = Boolean(data.allowNativePlugins);
      for (const id of frames.keys()) {
        if (doRescan || !plugins.some(p => p.id === id && p.enabled && !p.error)) unloadPlugin(id);
      }
      for (const p of plugins) {
        if (p.enabled && !p.error && !frames.has(p.id)) await mountSinglePlugin(p);
      }
      renderSidebarPluginItems();
      if (dirEl) dirEl.textContent = `${kpPluginT("plugin.folderLabel")} ${data.pluginsDir || "-"}`;
      if (countEl) countEl.textContent = kpPluginT("plugin.enabledCount", { count: data.enabledCount || 0 });
      refreshMcpAndPolicyPanel();
      refreshBundledPackPanel();
      renderOrphanedStoragePanel(data.orphanedStorage || []);

      if (doRescan) {
        showKpToast(kpPluginT("plugin.rescanDone", { total: plugins.length, enabled: data.enabledCount || 0 }), "ok");
      }

      listEl.innerHTML = "";
      if (!plugins.length) {
        const empty = document.createElement("div");
        empty.className = "kp-setting-desc";
        empty.style.padding = "18px 0";
        empty.textContent = kpPluginT("plugin.empty");
        listEl.appendChild(empty);
        return;
      }

      for (const p of plugins) {
        const runtimeErr = _pluginRuntimeErrors.get(p.id) || "";
        const errMsg = p.error || runtimeErr;
        const card = document.createElement("div");
        card.className = "kp-card";

        const top = document.createElement("div");
        top.className = "kp-card-top";

        const left = document.createElement("div");
        left.style.cssText = "display:flex;gap:12px;align-items:flex-start;min-width:0;";

        if (p.icon) {
          const img = document.createElement("img");
          const encodedIcon = String(p.icon).split("/").map((seg) => encodeURIComponent(seg)).join("/");
          _bridgeFetch(`${BRIDGE_URL}/api/plugins/${encodeURIComponent(p.id)}/files/${encodedIcon}`)
            .then(r => r.ok ? r.blob() : Promise.reject()).then(blob => {
              const reader = new FileReader();
              reader.onload = () => { img.src = reader.result; };
              reader.readAsDataURL(blob);
            }).catch(() => img.remove());
          img.alt = getLocalizedPluginName(p);
          img.style.cssText = "width:36px;height:36px;border-radius:8px;object-fit:cover;flex-shrink:0;";
          left.appendChild(img);
        } else {
          const iconFallback = document.createElement("div");
          iconFallback.className = "kp-plugin-icon-fallback";
          iconFallback.innerHTML = PUZZLE_ICON_SVG;
          left.appendChild(iconFallback);
        }

        const meta = document.createElement("div");
        meta.style.minWidth = "0";
        const titleRow = document.createElement("div");
        titleRow.style.cssText = "display:flex;align-items:center;gap:8px;flex-wrap:wrap;";
        const nameEl = document.createElement("span");
        nameEl.className = "kp-card-title";
        nameEl.textContent = getLocalizedPluginName(p);
        titleRow.appendChild(nameEl);
        if (p.version) {
          const verEl = document.createElement("span");
          verEl.className = "kp-badge secondary";
          verEl.textContent = `v${p.version}`;
          titleRow.appendChild(verEl);
        }
        const trustBadge = document.createElement("span");
        if (p.runtime === "native") {
          const procRunning = Boolean(p.process && p.process.running);
          if (p.trustStatus === "tampered") {
            trustBadge.className = "kp-badge destructive";
            trustBadge.textContent = kpPluginT("plugin.trustNativeTampered");
          } else if (procRunning) {
            trustBadge.className = "kp-pill ok";
            trustBadge.textContent = `${kpPluginT("plugin.trustNativeRunning")} (PID ${p.process.pid})`;
          } else if (p.trustStatus === "native_disabled") {
            trustBadge.className = "kp-badge secondary";
            trustBadge.textContent = kpPluginT("plugin.trustNativeDisabled");
          } else if (p.trustStatus === "approved") {
            trustBadge.className = "kp-badge outline medium-risk";
            trustBadge.textContent = kpPluginT("plugin.trustNativeApproved");
          } else {
            trustBadge.className = "kp-badge outline medium-risk";
            trustBadge.textContent = kpPluginT("plugin.trustNativeUnapproved");
          }
        } else {
          trustBadge.className = "kp-badge secondary";
          trustBadge.textContent = kpPluginT("plugin.trustSandbox");
        }
        titleRow.appendChild(trustBadge);
        const prov = getPluginProvenanceInfo(p);
        if (!errMsg) {
          if (prov.level === "official") {
            const offBadge = document.createElement("span");
            offBadge.className = "kp-badge secondary";
            offBadge.textContent = kpPluginT("plugin.provenanceOfficial");
            titleRow.appendChild(offBadge);
          } else if (prov.level === "low_trust") {
            const lowBadge = document.createElement("span");
            lowBadge.className = "kp-badge outline medium-risk";
            lowBadge.textContent = `注意: ${kpPluginT("plugin.provenanceLowTrust")}`;
            if (prov.reasonText) {
              lowBadge.title = kpPluginT("plugin.provenanceLowTrustHint", { reasons: prov.reasonText });
            }
            titleRow.appendChild(lowBadge);
          }
        }
        if (errMsg) {
          const errBadge = document.createElement("span");
          errBadge.className = "kp-badge destructive";
          errBadge.textContent = kpPluginT("plugin.errorBadge");
          titleRow.appendChild(errBadge);
        }
        meta.appendChild(titleRow);

        const authorRow = document.createElement("div");
        authorRow.className = "kp-setting-desc";
        authorRow.style.cssText = "margin-top:2px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;";
        const authorSpan = document.createElement("span");
        authorSpan.textContent = p.author
          ? `${kpPluginT("plugin.authorPrefix")} ${p.author}`
          : `${kpPluginT("plugin.authorPrefix")} ${kpPluginT("plugin.authorUnknown")}`;
        authorRow.appendChild(authorSpan);
        if (prov.safeHomepage) {
          authorRow.appendChild(createSourceLinkEl(prov.safeHomepage, prov.sourceLabel));
        }
        meta.appendChild(authorRow);

        if (!errMsg && prov.level === "low_trust" && prov.reasonText) {
          const lowHint = document.createElement("div");
          lowHint.className = "kp-setting-desc kp-provenance-warn";
          lowHint.style.marginTop = "2px";
          lowHint.textContent = `注意: ${kpPluginT("plugin.provenanceLowTrustHint", { reasons: prov.reasonText })}`;
          meta.appendChild(lowHint);
        }
        const localCardSummary = getLocalizedPluginSummary(p);
        if (localCardSummary) {
          const summaryEl = document.createElement("div");
          summaryEl.style.cssText = "margin-top:3px;font-size:12.5px;font-weight:600;color:var(--foreground,inherit);line-height:1.45;";
          summaryEl.textContent = localCardSummary;
          meta.appendChild(summaryEl);
        }
        const localCardDesc = getLocalizedPluginDesc(p);
        if (localCardDesc) {
          const descEl = document.createElement("div");
          descEl.className = "kp-setting-desc";
          descEl.style.marginTop = "2px";
          descEl.textContent = localCardDesc;
          meta.appendChild(descEl);
        }
        left.appendChild(meta);
        top.appendChild(left);

        const right = document.createElement("div");
        right.style.cssText = "display:flex;align-items:center;gap:8px;flex-shrink:0;";
        const panels = _pluginSettingsPanels.get(p.id) || [];
        if (p.enabled && !errMsg) {
          const setBtn = document.createElement("button");
          setBtn.type = "button";
          setBtn.className = "kp-btn sm secondary";
          setBtn.textContent = panels.length ? kpPluginT("plugin.openSettings") : kpPluginT("plugin.openItem");
          setBtn.onclick = () => openPluginSettingsDialog(p);
          right.appendChild(setBtn);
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
            if (!data.allowNativePlugins) {
              chk.checked = false;
              showKpToast(kpPluginT("plugin.nativeDisabledToast"), "warn");
              return;
            }
            if (p.trustStatus !== "approved") {
              chk.checked = false;
              openNativeApprovalModal(p, () => refreshPluginsTab(false));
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
              showKpToast(kpPluginT("plugin.enabledToast", { name: getLocalizedPluginName(p) }), "ok");
            } else {
              unloadPlugin(p.id);
              showKpToast(kpPluginT("plugin.disabledToast", { name: getLocalizedPluginName(p) }), "info");
            }
            await refreshPluginsTab(false);
          } catch (err) {
            chk.checked = !next;
            showKpToast(kpPluginT("plugin.loadFailed", { error: err instanceof Error ? err.message : String(err) }), "error");
          }
        });
        const slider = document.createElement("span");
        slider.className = "kp-slider";
        if (!p.error && p.runtime === "native") {
          const logsBtn = document.createElement("button");
          logsBtn.type = "button";
          logsBtn.className = "kp-btn sm";
          logsBtn.textContent = kpPluginT("plugin.viewLogs");
          logsBtn.onclick = () => openPluginLogsModal(p);
          right.appendChild(logsBtn);
          if (p.process && p.process.running) {
            const killBtn = document.createElement("button");
            killBtn.type = "button";
            killBtn.className = "kp-btn sm destructive-outline";
            killBtn.textContent = kpPluginT("plugin.stopProcess");
            killBtn.onclick = async () => {
              try {
                const r = await _bridgeFetch(`${BRIDGE_URL}/api/plugins/${encodeURIComponent(p.id)}/stop`, {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: "{}",
                });
                if (!r.ok) throw new Error(`HTTP ${r.status}`);
                showKpToast(kpPluginT("plugin.stoppedToast", { name: p.name || p.id }), "info");
                await refreshPluginsTab(false);
              } catch (err) {
                showKpToast(kpPluginT("plugin.loadFailed", { error: err instanceof Error ? err.message : String(err) }), "error");
              }
            };
            right.appendChild(killBtn);
          }
        }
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
          right.appendChild(openOneBtn);

          const rmBtn = document.createElement("button");
          rmBtn.type = "button";
          rmBtn.className = "kp-btn sm destructive-outline";
          rmBtn.textContent = kpPluginT("plugin.uninstall");
          rmBtn.onclick = () => {
            openPluginUninstallModal(p, async () => {
              await refreshPluginsTab(false);
            });
          };
          right.appendChild(rmBtn);
        }

        sw.appendChild(chk);
        sw.appendChild(slider);
        right.appendChild(sw);
        top.appendChild(right);
        card.appendChild(top);

        if (Array.isArray(p.permissions) && p.permissions.length) {
          const detailMap = new Map(
            (Array.isArray(p.permissionDetails) ? p.permissionDetails : []).map((d) => [d.id, d])
          );
          const permRow = document.createElement("div");
          permRow.style.cssText = "display:flex;gap:6px;flex-wrap:wrap;";
          for (const perm of p.permissions) {
            permRow.appendChild(createPermBadgeEl(perm, detailMap));
          }
          card.appendChild(permRow);
        }

        if (errMsg) {
          const det = document.createElement("details");
          const sum = document.createElement("summary");
          sum.style.cssText = "font-size:11px;cursor:pointer;color:#e11d48;";
          sum.textContent = kpPluginT("plugin.errorDetails");
          const pre = document.createElement("pre");
          pre.style.cssText = "font-size:11px;white-space:pre-wrap;margin:6px 0 0;padding:8px;border-radius:6px;background:rgba(225,29,72,0.08);";
          pre.textContent = errMsg;
          det.appendChild(sum);
          det.appendChild(pre);
          card.appendChild(det);
        }

        listEl.appendChild(card);
      }
    } catch {
      if (epoch !== bridgeEpoch) return;
      refreshBundledPackPanel();
      refreshMcpAndPolicyPanel();
      if (countEl) countEl.textContent = kpPluginT("plugin.enabledCount", { count: 0 });
      if (dirEl) dirEl.textContent = "";
      listEl.innerHTML = "";
      const off = document.createElement("div");
      off.className = "kp-setting-desc";
      off.style.padding = "14px 0";
      off.textContent = kpPluginT("plugin.bridgeOffline", { port: getBridgePort() });
      listEl.appendChild(off);
    }
  }
