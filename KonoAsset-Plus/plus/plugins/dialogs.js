  const PUZZLE_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;"><path d="M19.439 7.85c-.049.322.059.648.289.878l1.568 1.568c.47.47.706 1.087.706 1.704s-.235 1.233-.706 1.704l-1.611 1.611a.98.98 0 0 1-.837.276c-.47-.07-.802-.48-.968-.925a2.501 2.501 0 1 0-3.214 3.214c.446.166.855.497.925.968a.979.979 0 0 1-.276.837l-1.61 1.61a2.404 2.404 0 0 1-1.705.707 2.402 2.402 0 0 1-1.704-.706l-1.568-1.568a1.026 1.026 0 0 0-.877-.29c-.493.074-.84.504-1.02.968a2.5 2.5 0 1 1-3.237-3.237c.464-.18.894-.527.967-1.02a1.026 1.026 0 0 0-.289-.877l-1.568-1.568A2.402 2.402 0 0 1 1.998 12c0-.617.236-1.234.706-1.704L4.23 8.77c.24-.24.581-.353.917-.303.515.077.877.528 1.073 1.01a2.5 2.5 0 1 0 3.259-3.259c-.482-.196-.933-.558-1.01-1.073-.05-.336.062-.676.303-.917l1.525-1.525A2.402 2.402 0 0 1 12 1.998c.617 0 1.234.236 1.704.706l1.568 1.568c.23.23.556.338.877.29.493-.074.84-.504 1.02-.968a2.5 2.5 0 1 1 3.237 3.237c-.464.18-.894.527-.967 1.02Z"></path></svg>`;

  function createPermBadgeEl(perm, detailMap) {
    const det = detailMap.get(perm);
    const risk = det ? det.risk : "low";
    const riskLabel =
      risk === "critical"
        ? kpPluginT("plugin.riskCritical")
        : risk === "high"
          ? kpPluginT("plugin.riskHigh")
          : risk === "medium"
            ? kpPluginT("plugin.riskMedium")
            : kpPluginT("plugin.riskLow");
    const descText = kpPluginT(det?.descKey || `plugin.permDesc.${perm}`);
    const badge = document.createElement("span");
    badge.className =
      risk === "critical" || risk === "high"
        ? "kp-badge destructive"
        : risk === "medium"
          ? "kp-badge outline medium-risk"
          : "kp-badge secondary";
    badge.textContent = perm;
    badge.title = `[${riskLabel}] ${descText}`;
    return badge;
  }

  function openNativeApprovalModal(plugin, onApproved) {
    const existing = document.getElementById("kp-native-approve-dialog");
    if (existing) existing.remove();
    const dlg = document.createElement("div");
    dlg.id = "kp-native-approve-dialog";
    dlg.style.cssText =
      "position:fixed;inset:0;z-index:2147483645;background:rgba(0,0,0,0.55);display:flex;align-items:center;justify-content:center;padding:20px;";

    const box = document.createElement("div");
    box.className = "kp-card";
    box.style.cssText =
      "max-width:560px;width:100%;max-height:85vh;overflow-y:auto;padding:22px;background:var(--background,#fff);color:var(--foreground,#111);border:1px solid var(--border,#ddd);border-radius:12px;box-shadow:0 20px 50px rgba(0,0,0,0.28);display:flex;flex-direction:column;gap:14px;";

    const title = document.createElement("div");
    title.className = "kp-page-title";
    title.style.fontSize = "17px";
    title.textContent = `ネイティブプラグインの実行許可: ${plugin.name || plugin.id}`;
    box.appendChild(title);

    const prov = getPluginProvenanceInfo(plugin);
    const warn = document.createElement("div");
    warn.style.cssText =
      "padding:10px 12px;border-radius:8px;border:1px solid rgba(234,88,12,0.45);background:rgba(234,88,12,0.09);font-size:12.5px;line-height:1.5;";
    const baseWarn =
      plugin.trustStatus === "tampered"
        ? "注意: 以前の許可からファイル内容または権限が変更されています。変更内容を確認のうえ再許可してください。"
        : "注意: このプラグインはあなたの PC 上でローカルプログラムを実行します。信頼できる開発者のものだけ許可してください。";
    warn.textContent =
      prov.level === "low_trust" && prov.reasonText
        ? `${baseWarn}\n注意: ${kpPluginT("plugin.provenanceLowTrustHint", { reasons: prov.reasonText })}`
        : baseWarn;
    box.appendChild(warn);

    const infoPre = document.createElement("pre");
    infoPre.style.cssText =
      "margin:0;padding:10px 12px;border-radius:8px;background:var(--muted,rgba(0,0,0,0.05));font-size:12px;white-space:pre-wrap;word-break:break-all;";
    const cmdPreview = plugin.backend?.commandPreview || "-";
    const hashShort = plugin.contentHash ? `${plugin.contentHash.slice(0, 27)}…` : "-";
    infoPre.textContent =
      `ID: ${plugin.id} (v${plugin.version || "-"})\n` +
      `作者: ${plugin.author || kpPluginT("plugin.authorUnknown")}\n` +
      `配布元: ${prov.safeHomepage || "なし（未確認）"}\n` +
      `実行コマンド: ${cmdPreview}\n` +
      `SHA-256: ${hashShort}`;
    infoPre.title = plugin.contentHash || "";
    box.appendChild(infoPre);

    const permWrap = document.createElement("div");
    permWrap.style.cssText = "display:flex;gap:6px;flex-wrap:wrap;";
    const detailMap = new Map(
      (Array.isArray(plugin.permissionDetails) ? plugin.permissionDetails : []).map((d) => [d.id, d])
    );
    for (const perm of plugin.permissions || []) {
      permWrap.appendChild(createPermBadgeEl(perm, detailMap));
    }
    box.appendChild(permWrap);

    const mkCheck = (labelText) => {
      const lbl = document.createElement("label");
      lbl.style.cssText = "display:flex;gap:8px;align-items:flex-start;font-size:12.5px;cursor:pointer;";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.style.marginTop = "2px";
      const sp = document.createElement("span");
      sp.textContent = labelText;
      lbl.append(cb, sp);
      return { lbl, cb };
    };
    const c1 = mkCheck("このプラグインの作成元を信頼し、PC 上でプログラムが実行されることを理解しました。");
    const c2 = mkCheck("ファイルが変更された場合は自動停止し、再許可が必要になることを確認しました。");
    box.append(c1.lbl, c2.lbl);

    const actions = document.createElement("div");
    actions.style.cssText = "display:flex;justify-content:flex-end;gap:10px;margin-top:4px;";
    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "kp-btn secondary";
    cancelBtn.textContent = "キャンセル";
    cancelBtn.onclick = () => dlg.remove();

    const okBtn = document.createElement("button");
    okBtn.type = "button";
    okBtn.className = "kp-btn primary";
    okBtn.disabled = true;
    okBtn.textContent = kpPluginT("plugin.approveBtn");
    const syncDisabled = () => {
      okBtn.disabled = !(c1.cb.checked && c2.cb.checked);
    };
    c1.cb.onchange = syncDisabled;
    c2.cb.onchange = syncDisabled;

    okBtn.onclick = async () => {
      okBtn.disabled = true;
      try {
        const res = await requireBridgeIpc("approvePlugin").approvePlugin(
          plugin.id,
          plugin.contentHash,
          plugin.permissions || [],
          true
        );
        const data = await res.json();
        if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
        dlg.remove();
        showKpToast(kpPluginT("plugin.approvedToast", { name: plugin.name || plugin.id }), "ok");
        if (onApproved) await onApproved();
      } catch (err) {
        okBtn.disabled = false;
        showKpToast(kpPluginT("plugin.loadFailed", { error: err instanceof Error ? err.message : String(err) }), "error");
      }
    };

    actions.append(cancelBtn, okBtn);
    box.appendChild(actions);
    dlg.appendChild(box);
    dlg.addEventListener("click", (e) => {
      if (e.target === dlg) dlg.remove();
    });
    document.body.appendChild(dlg);
  }

  async function openPluginLogsModal(plugin) {
    const existing = document.getElementById("kp-plugin-logs-dialog");
    if (existing) existing.remove();
    const dlg = document.createElement("div");
    dlg.id = "kp-plugin-logs-dialog";
    dlg.style.cssText =
      "position:fixed;inset:0;z-index:2147483645;background:rgba(0,0,0,0.55);display:flex;align-items:center;justify-content:center;padding:20px;";
    const box = document.createElement("div");
    box.className = "kp-card";
    box.style.cssText =
      "max-width:680px;width:100%;max-height:80vh;padding:20px;background:var(--background,#fff);color:var(--foreground,#111);border:1px solid var(--border,#ddd);border-radius:12px;display:flex;flex-direction:column;gap:12px;";
    const head = document.createElement("div");
    head.style.cssText = "display:flex;justify-content:space-between;align-items:center;gap:10px;";
    const title = document.createElement("div");
    title.className = "kp-card-title";
    title.textContent = `プロセスログ: ${plugin.name || plugin.id}`;
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "kp-btn sm secondary";
    closeBtn.textContent = kpPluginT("plugin.closeSettings");
    closeBtn.onclick = () => dlg.remove();
    head.append(title, closeBtn);
    const pre = document.createElement("pre");
    pre.style.cssText =
      "margin:0;padding:12px;border-radius:8px;background:var(--muted,rgba(0,0,0,0.06));font-size:12px;line-height:1.45;overflow:auto;max-height:55vh;white-space:pre-wrap;";
    pre.textContent = "読み込み中...";
    box.append(head, pre);
    dlg.appendChild(box);
    dlg.addEventListener("click", (e) => {
      if (e.target === dlg) dlg.remove();
    });
    document.body.appendChild(dlg);
    try {
      const r = await _bridgeFetch(`${BRIDGE_URL}/api/plugins/${encodeURIComponent(plugin.id)}/logs`);
      const d = await r.json();
      const lines = Array.isArray(d.logs) ? d.logs : [];
      pre.textContent = lines.length ? lines.join("\n") : "(ログはまだありません)";
    } catch (err) {
      pre.textContent = `ログ取得失敗: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  function formatStorageSize(bytes) {
    const n = Number(bytes || 0);
    if (n < 1024) return `${n} B`;
    return `${(n / 1024).toFixed(1)} KB`;
  }

  function openPluginUninstallModal(plugin, onDone) {
    const existing = document.getElementById("kp-plugin-uninstall-dialog");
    if (existing) existing.remove();

    const dlg = document.createElement("div");
    dlg.id = "kp-plugin-uninstall-dialog";
    dlg.style.cssText =
      "position:fixed;inset:0;z-index:2147483645;background:rgba(0,0,0,0.55);display:flex;align-items:center;justify-content:center;padding:20px;";

    const box = document.createElement("div");
    box.className = "kp-card";
    box.style.cssText =
      "max-width:520px;width:100%;padding:20px;background:var(--background,#fff);color:var(--foreground,#111);border:1px solid var(--border,#ddd);border-radius:12px;display:flex;flex-direction:column;gap:14px;";

    const title = document.createElement("div");
    title.className = "kp-card-title";
    title.textContent = `${kpPluginT("plugin.uninstallTitle")}: ${plugin.name || plugin.id}`;
    box.appendChild(title);

    const desc = document.createElement("div");
    desc.className = "kp-setting-desc";
    desc.style.marginTop = "0";
    desc.textContent =
      "登録した数値・辞書・メモなどの保存データを残してプラグイン本体だけ削除するか、保存データごと完全に削除するか選べます。";
    box.appendChild(desc);

    const st = plugin.storageInfo || { hasData: false, keyCount: 0, sizeBytes: 0, keysPreview: [] };
    const infoBox = document.createElement("div");
    infoBox.style.cssText =
      "padding:10px 12px;border-radius:8px;background:var(--muted,rgba(0,0,0,0.05));font-size:12.5px;display:flex;flex-direction:column;gap:4px;";
    const stHead = document.createElement("strong");
    stHead.textContent = st.hasData
      ? `保存データあり: ${st.keyCount} 項目 (${formatStorageSize(st.sizeBytes)})`
      : "保存データ: なし（プラグイン本体のみ存在）";
    infoBox.appendChild(stHead);
    if (st.hasData && Array.isArray(st.keysPreview) && st.keysPreview.length) {
      const keysLine = document.createElement("div");
      keysLine.className = "kp-setting-desc";
      keysLine.style.marginTop = "0";
      keysLine.textContent = `保存キー: ${st.keysPreview.join(", ")}`;
      infoBox.appendChild(keysLine);
    }
    box.appendChild(infoBox);

    const actions = document.createElement("div");
    actions.style.cssText = "display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;margin-top:4px;";

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "kp-btn sm";
    cancelBtn.textContent = "キャンセル";
    cancelBtn.onclick = () => dlg.remove();

    async function doUninstall(deleteStorage) {
      keepBtn.disabled = true;
      purgeBtn.disabled = true;
      try {
        const r = await requireBridgeIpc("uninstallPlugin").uninstallPlugin(
          plugin.id,
          Boolean(deleteStorage)
        );
        const d = await r.json();
        if (!r.ok || !d.ok) throw new Error(d.error || `HTTP ${r.status}`);
        unloadPlugin(plugin.id);
        dlg.remove();
        showKpToast(
          kpPluginT(deleteStorage ? "plugin.uninstallPurgedDone" : "plugin.uninstallDone", {
            name: plugin.name || plugin.id,
          }),
          "ok"
        );
        if (typeof onDone === "function") await onDone(d);
      } catch (err) {
        keepBtn.disabled = false;
        purgeBtn.disabled = false;
        showKpToast(
          kpPluginT("plugin.loadFailed", { error: err instanceof Error ? err.message : String(err) }),
          "error"
        );
      }
    }

    const keepBtn = document.createElement("button");
    keepBtn.type = "button";
    keepBtn.id = "kp-uninstall-keep-data-btn";
    keepBtn.className = "kp-btn sm primary";
    keepBtn.textContent = kpPluginT("plugin.uninstallKeepBtn");
    keepBtn.onclick = () => doUninstall(false);

    const purgeBtn = document.createElement("button");
    purgeBtn.type = "button";
    purgeBtn.id = "kp-uninstall-purge-all-btn";
    purgeBtn.className = "kp-btn sm destructive-outline";
    purgeBtn.textContent = kpPluginT("plugin.uninstallPurgeBtn");
    purgeBtn.onclick = () => doUninstall(true);

    actions.append(cancelBtn, keepBtn, purgeBtn);
    box.appendChild(actions);
    dlg.appendChild(box);
    dlg.addEventListener("click", (e) => {
      if (e.target === dlg) dlg.remove();
    });
    document.body.appendChild(dlg);
  }
