  function setPluginBridgeControlsState(isOnline) {
    if (_bridgeOnline !== isOnline) bridgeEpoch++;
    if (!isOnline) _pluginsLoadPromise = null;
    _bridgeOnline = isOnline;
    const offlineTitle = `ローカルブリッジ（127.0.0.1:${getBridgePort()}）に未接続のため実行できません`;
    [
      "kp-bundled-install-all",
      "kp-plugins-install-zip",
      "kp-plugins-install-folder",
      "kp-plugins-open-folder",
      "kp-tg-unity-hotkey",
      "kp-unity-hotkey-apply",
      "kp-unity-hotkey-test",
    ].forEach((id) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.disabled = !_bridgeOnline;
      if (!_bridgeOnline) {
        el.title = offlineTitle;
      } else {
        el.removeAttribute("title");
      }
    });
  }

  async function refreshBundledPackPanel() {
    const epoch = bridgeEpoch;
    const listEl = document.getElementById("kp-bundled-pack-list");
    const descEl = document.getElementById("kp-bundled-pack-desc");
    const countEl = document.getElementById("kp-bundled-pack-count");
    const installAllBtn = document.getElementById("kp-bundled-install-all");
    if (!listEl) return;
    try {
      const r = await _bridgeFetch(`${BRIDGE_URL}/api/plugins/bundled`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const pack = await r.json();
      if (epoch !== bridgeEpoch || !_bridgeOnline) return;
      if (descEl) descEl.textContent = kpPluginT("plugin.bundledPackDesc");
      if (countEl) {
        countEl.textContent = extensionText("bundledCount", {
          installed: pack.installedCount || 0,
          total: pack.totalCount || 0,
        });
      }
      listEl.innerHTML = "";
      const items = Array.isArray(pack.items) ? pack.items : [];
      if (!items.length) {
        const empty = document.createElement("div");
        empty.className = "kp-setting-desc";
        empty.textContent = extensionText("bundledEmpty");
        listEl.appendChild(empty);
        return;
      }
      for (const item of items) {
        const localName = getLocalizedPluginName(item);
        const localSummary = getLocalizedPluginSummary(item);
        const localDesc = getLocalizedPluginDesc(item);
        const row = document.createElement("div");
        row.style.cssText =
          "display:flex;justify-content:space-between;align-items:center;gap:10px;padding:8px 10px;border:1px solid var(--border,hsl(240 5.9% 90%));border-radius:8px;flex-wrap:wrap;";
        const left = document.createElement("div");
        left.style.cssText = "min-width:0;flex:1;";
        const head = document.createElement("div");
        head.style.cssText = "display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:13px;font-weight:600;";
        const nameSpan = document.createElement("span");
        nameSpan.textContent = `${localName} v${item.version}`;
        head.appendChild(nameSpan);
        const stBadge = document.createElement("span");
        if (item.installed && item.updateAvailable) {
          stBadge.className = "kp-pill warn";
          stBadge.textContent = extensionText("bundledUpdateAvailable", { version: item.installedVersion });
        } else if (item.installed) {
          stBadge.className = "kp-pill ok";
          stBadge.textContent = extensionText(item.enabled ? "bundledInstalledOn" : "bundledInstalledOff");
        } else {
          stBadge.className = "kp-pill muted";
          stBadge.textContent = extensionText("bundledNotInstalled");
        }
        head.appendChild(stBadge);
        if (!item.installed && item.storageInfo && item.storageInfo.hasData) {
          const dataBadge = document.createElement("span");
          dataBadge.className = "kp-badge secondary";
          dataBadge.textContent = extensionText("bundledDataKept", { count: item.storageInfo.keyCount });
          head.appendChild(dataBadge);
        }
        left.appendChild(head);
        if (localSummary) {
          const summaryEl = document.createElement("div");
          summaryEl.style.cssText = "margin-top:3px;font-size:12.5px;font-weight:600;color:var(--foreground,inherit);line-height:1.45;";
          summaryEl.textContent = localSummary;
          left.appendChild(summaryEl);
        }
        const sub = document.createElement("div");
        sub.className = "kp-setting-desc";
        sub.style.marginTop = "2px";
        sub.textContent = localDesc;
        left.appendChild(sub);

        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = item.installed && !item.updateAvailable ? "kp-btn sm" : "kp-btn sm secondary";
        btn.textContent = item.updateAvailable
          ? extensionText("bundledBtnUpdate")
          : item.installed
          ? extensionText("bundledBtnReinstall")
          : item.storageInfo && item.storageInfo.hasData
          ? extensionText("bundledBtnInstallKeep")
          : extensionText("bundledBtnInstall");
        btn.onclick = async () => {
          if (!_bridgeOnline) return;
          btn.disabled = true;
          try {
            const ir = await requireBridgeIpc("installPluginPackage").installPluginPackage("bundled", {
              pluginIds: [item.id],
              overwrite: true,
            });
            const idata = await ir.json();
            if (!ir.ok || !idata.ok) throw new Error(idata.error || `HTTP ${ir.status}`);
            unloadPlugin(item.id);
            showKpToast(extensionText("bundledInstallDone", { name: localName }), "ok");
            await refreshPluginsTab(false);
          } catch (err) {
            const rawErr = err instanceof Error ? err.message : String(err);
            const friendly = /failed to fetch/i.test(rawErr)
              ? extensionText("bundledOfflineInstall")
              : extensionText("bundledInstallFailed", { error: rawErr });
            showKpToast(friendly, "error");
          } finally {
            btn.disabled = !_bridgeOnline;
          }
        };

        row.append(left, btn);
        listEl.appendChild(row);
      }
    } catch {
      if (epoch !== bridgeEpoch) return;
      if (countEl) countEl.textContent = extensionText("offline");
      if (installAllBtn) installAllBtn.disabled = true;
      listEl.innerHTML = "";
      const off = document.createElement("div");
      off.className = "kp-setting-desc";
      off.style.marginTop = "4px";
      off.textContent = extensionText("bundledOfflineHint");
      listEl.appendChild(off);
    }
  }

  function renderOrphanedStoragePanel(orphanedItems) {
    const card = document.getElementById("kp-orphaned-storage-card");
    const listEl = document.getElementById("kp-orphaned-storage-list");
    if (!card || !listEl) return;
    const items = Array.isArray(orphanedItems) ? orphanedItems : [];
    card.style.display = items.length ? "flex" : "none";
    listEl.innerHTML = "";
    for (const item of items) {
      const row = document.createElement("div");
      row.style.cssText =
        "display:flex;justify-content:space-between;align-items:center;gap:10px;padding:8px 10px;border:1px solid var(--border,hsl(240 5.9% 90%));border-radius:8px;flex-wrap:wrap;";
      const info = document.createElement("div");
      info.style.cssText = "font-size:12.5px;";
      const title = document.createElement("strong");
      title.textContent = getLocalizedPluginName(item.id);
      const meta = document.createElement("span");
      meta.className = "kp-setting-desc";
      meta.style.marginLeft = "8px";
      meta.textContent = `${kpPluginT("plugin.orphanedCount", { count: item.keyCount })} (${formatStorageSize(item.sizeBytes)})` +
        (Array.isArray(item.keysPreview) && item.keysPreview.length ? ` — ${item.keysPreview.join(", ")}` : "");
      info.append(title, meta);

      const purgeBtn = document.createElement("button");
      purgeBtn.type = "button";
      purgeBtn.className = "kp-btn sm destructive-outline";
      purgeBtn.textContent = kpPluginT("plugin.orphanedPurgeBtn");
      purgeBtn.onclick = async () => {
        purgeBtn.disabled = true;
        try {
          const r = await requireBridgeIpc("purgePluginStorage").purgePluginStorage(item.id);
          const d = await r.json();
          if (!r.ok || !d.ok) throw new Error(d.error || `HTTP ${r.status}`);
          showKpToast(kpPluginT("plugin.orphanedPurgeDone", { id: getLocalizedPluginName(item.id) }), "ok");
          await refreshPluginsTab(false);
        } catch (err) {
          purgeBtn.disabled = false;
          showKpToast(kpPluginT("plugin.orphanedPurgeFailed", { error: err instanceof Error ? err.message : String(err) }), "error");
        }
      };

      row.append(info, purgeBtn);
      listEl.appendChild(row);
    }
  }

  function bindPluginInstall() {
    document.getElementById("kp-plugins-rescan")?.addEventListener("click", () => refreshPluginsTab(true));
    document.getElementById("kp-plugins-open-folder")?.addEventListener("click", async () => {
      try {
        const res = await requireBridgeIpc("openPluginsFolder").openPluginsFolder();
        const d = await res.json();
        if (!res.ok || !d.ok) throw new Error(d.error || `HTTP ${res.status}`);
      } catch (err) {
        showKpToast(kpPluginT("plugin.openFolderFailed", { error: err instanceof Error ? err.message : String(err) }), "error");
      }
    });
    const zipInput = document.getElementById("kp-plugins-zip-input");
    const folderInput = document.getElementById("kp-plugins-folder-input");
    document.getElementById("kp-plugins-install-zip")?.addEventListener("click", () => zipInput?.click());
    document.getElementById("kp-plugins-install-folder")?.addEventListener("click", () => folderInput?.click());
    const DEVELOPER_PLUGIN_GUIDE = [
      "# KonoAsset+Plus プラグイン開発者向けガイド（手書き開発 / AI生成 両対応）",
      "- 基本構成: manifest.json, renderer.js, style.css（通常 Sandbox は静的ファイルのみ・外部CDN禁止）",
      "- manifest.json 必須項目: id（^[a-z0-9][a-z0-9_-]{1,48}$）, name, version",
      "- 配布時の推奨項目: author（作者名）, homepage（GitHub または BOOTH の https:// リンク）",
      "  ※ author や GitHub/BOOTH リンクが無くても動作しますが、UI上で「信頼性低め」として注意表示されます",
      "- 許可拡張子 (Sandbox): .js, .css, .png, .jpg, .jpeg, .webp, .svg, .json",
      "- 公開API (renderer.js へ引数 api で注入): api.toast(msg, tone), api.i18n.getLang(), api.i18n.onLangChange(cb), api.storage.get/set, api.ui.registerSettingsPanel({id, title, render}), api.assets.list(), api.dispose(callback)",
      "- セキュリティ: DOM は textContent を使用し XSS を防ぐこと（innerHTML に未信頼データを入れない）",
      "- 補足（AIへ作成を依頼する場合）: 作りたい機能 → （ここに要望を記載）",
    ].join("\n");
    document.getElementById("kp-plugins-copy-ai-guide")?.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(DEVELOPER_PLUGIN_GUIDE);
        showKpToast(kpPluginT("plugin.copyAiGuideDone"), "ok");
      } catch {
        showKpToast(kpPluginT("plugin.copyAiGuideFailed"), "error");
      }
    });
    zipInput?.addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (!file) return;
      try {
        const zipBase64 = arrayBufferToBase64(await file.arrayBuffer());
        const send = (overwrite) =>
          requireBridgeIpc("installPluginPackage").installPluginPackage("zip", {
            zipBase64,
            fileName: file.name,
            overwrite,
          });
        let res = await send(false);
        let d = await res.json();
        if (res.status === 409 && d.conflict) {
          if (!confirm(kpPluginT("plugin.overwriteConfirm", { name: file.name }))) return;
          res = await send(true);
          d = await res.json();
        }
        if (!res.ok || !d.ok) throw new Error(d.error || `HTTP ${res.status}`);
        if (d.id) unloadPlugin(d.id);
        const isLowTrust = d.provenance?.level === "low_trust";
        showKpToast(
          kpPluginT(isLowTrust ? "plugin.installDoneLowTrust" : "plugin.installDone", { name: d.name || d.id }),
          isLowTrust ? "warn" : "ok"
        );
        await refreshPluginsTab(false);
      } catch (err) {
        showKpToast(kpPluginT("plugin.installFailed", { error: err instanceof Error ? err.message : String(err) }), "error");
      }
    });
    folderInput?.addEventListener("change", async (e) => {
      const rawFiles = Array.from(e.target.files || []);
      e.target.value = "";
      if (!rawFiles.length) return;
      try {
        const files = await Promise.all(
          rawFiles.map(async (f) => ({
            path: f.webkitRelativePath || f.name,
            contentBase64: arrayBufferToBase64(await f.arrayBuffer()),
          }))
        );
        const send = (overwrite) => requireBridgeIpc("installPluginPackage").installPluginPackage("files", { files, overwrite });
        let res = await send(false);
        let d = await res.json();
        if (res.status === 409 && d.conflict) {
          const rootName = (rawFiles[0].webkitRelativePath || rawFiles[0].name).split("/")[0];
          if (!confirm(kpPluginT("plugin.overwriteConfirm", { name: rootName }))) return;
          res = await send(true);
          d = await res.json();
        }
        if (!res.ok || !d.ok) throw new Error(d.error || `HTTP ${res.status}`);
        if (d.id) unloadPlugin(d.id);
        const isLowTrust = d.provenance?.level === "low_trust";
        showKpToast(
          kpPluginT(isLowTrust ? "plugin.installDoneLowTrust" : "plugin.installDone", { name: d.name || d.id }),
          isLowTrust ? "warn" : "ok"
        );
        await refreshPluginsTab(false);
      } catch (err) {
        showKpToast(kpPluginT("plugin.installFailed", { error: err instanceof Error ? err.message : String(err) }), "error");
      }
    });

    const btnBundledAll = document.getElementById("kp-bundled-install-all");
    if (btnBundledAll) {
      btnBundledAll.onclick = async () => {
        if (!_bridgeOnline) {
          showKpToast("ローカルブリッジ未接続のため導入できません。接続後に再試行してください。", "warn");
          return;
        }
        btnBundledAll.disabled = true;
        try {
          const r = await requireBridgeIpc("installPluginPackage").installPluginPackage("bundled", { overwrite: true });
          const d = await r.json();
          if (!r.ok || !d.ok) throw new Error(d.error || `HTTP ${r.status}`);
          for (const id of Array.from(frames.keys())) unloadPlugin(id);
          showKpToast(`公式プラグインまとめセットを導入/更新しました（${d.installedCount || 0} 件）`, "ok");
          await refreshPluginsTab(false);
        } catch (err) {
          const rawErr = err instanceof Error ? err.message : String(err);
          const friendly = /failed to fetch/i.test(rawErr)
            ? "ローカルブリッジ未接続のため導入できません。接続後に再試行してください。"
            : `まとめセット導入失敗: ${rawErr}`;
          showKpToast(friendly, "error");
        } finally {
          btnBundledAll.disabled = !_bridgeOnline;
        }
      };
    }
  }
