  let _latestMcpStatus = null;

  function renderMcpAuditLogs(logs, stats) {
    const listEl = document.getElementById("kp-mcp-audit-list");
    const sumEl = document.getElementById("kp-mcp-audit-summary");
    const items = Array.isArray(logs) ? logs : [];
    const r18Blocked = stats?.r18BlockedRecent ?? items.filter((x) => x.r18Blocked).length;
    if (sumEl) {
      sumEl.textContent = kpPluginT("mcp.auditSummary", { count: items.length, blocked: r18Blocked });
    }
    if (!listEl) return;
    listEl.innerHTML = "";
    if (!items.length) {
      const empty = document.createElement("div");
      empty.className = "kp-setting-desc";
      empty.style.margin = "0";
      empty.textContent = kpPluginT("mcp.auditEmpty");
      listEl.appendChild(empty);
      return;
    }
    for (const row of items.slice(0, 30)) {
      const line = document.createElement("div");
      line.style.cssText =
        "display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:11.5px;padding:4px 8px;border-radius:6px;background:var(--background,#fff);border:1px solid var(--border,rgba(0,0,0,0.08));";
      const t = String(row.at || "").slice(11, 19) || "-";
      const okStatus = Number(row.status) >= 200 && Number(row.status) < 300;
      const chBadge = document.createElement("span");
      chBadge.className = "kp-badge outline";
      chBadge.textContent = String(row.channel || "rest").toUpperCase();
      const stBadge = document.createElement("span");
      stBadge.className = okStatus ? "kp-pill ok" : "kp-pill warn";
      stBadge.textContent = String(row.status || "-");
      const actSpan = document.createElement("code");
      actSpan.textContent = String(row.action || "-");
      const scopeSpan = document.createElement("span");
      scopeSpan.className = "kp-setting-desc";
      scopeSpan.style.margin = "0";
      scopeSpan.textContent = `${t} · ${row.tokenScope || "none"}${row.detail ? " · " + row.detail : ""}`;
      const r18Tag = document.createElement("span");
      r18Tag.className = row.r18Blocked ? "kp-pill ok" : "kp-pill warn";
      r18Tag.style.marginLeft = "auto";
      r18Tag.textContent = row.r18Blocked ? kpPluginT("mcp.auditR18Blocked") : kpPluginT("mcp.auditR18Allowed");
      line.append(chBadge, stBadge, actSpan, scopeSpan, r18Tag);
      listEl.appendChild(line);
    }
  }

  function applyMcpStatusToDom(st) {
    const mcpToggle = document.getElementById("kp-mcp-enabled");
    const restToggle = document.getElementById("kp-rest-api-enabled");
    const mcpStatusBadge = document.getElementById("kp-mcp-status-badge");
    const restStatusBadge = document.getElementById("kp-rest-status-badge");
    const mcpSummaryBadge = document.getElementById("kp-mcp-summary-badge");
    const restSummaryBadge = document.getElementById("kp-rest-summary-badge");
    const mcpDetailsBox = document.getElementById("kp-mcp-details");
    const mcpEndpointEl = document.getElementById("kp-mcp-endpoint");
    const mcpTokenEl = document.getElementById("kp-mcp-token");
    const mcpToolsList = document.getElementById("kp-mcp-tools-list");
    const restEndpointsList = document.getElementById("kp-mcp-rest-endpoints");
    const nativeToggle = document.getElementById("kp-native-policy-toggle");
    const nativeBadge = document.getElementById("kp-native-policy-badge");
    const nativeSummaryBadge = document.getElementById("kp-native-summary-badge");
    if (!mcpToggle || !nativeToggle || !st) return;

    const anyExternalOn = Boolean(st.enabled) || Boolean(st.restApiEnabled);
    mcpToggle.disabled = false;
    mcpToggle.checked = Boolean(st.enabled);
    if (restToggle) {
      restToggle.disabled = false;
      restToggle.checked = Boolean(st.restApiEnabled);
    }
    if (mcpStatusBadge) {
      mcpStatusBadge.textContent = st.enabled ? `ON · ${st.endpoint}` : "OFF";
      mcpStatusBadge.className = st.enabled ? "kp-pill ok" : "kp-pill muted";
    }
    if (restStatusBadge) {
      restStatusBadge.textContent = st.restApiEnabled ? `ON · ${st.restApiBase}` : "OFF";
      restStatusBadge.className = st.restApiEnabled ? "kp-pill ok" : "kp-pill muted";
    }
    if (mcpSummaryBadge) {
      mcpSummaryBadge.textContent = kpPluginT("mcp.summaryMcp", { state: st.enabled ? "ON" : "OFF" });
      mcpSummaryBadge.className = st.enabled ? "kp-pill ok" : "kp-pill muted";
    }
    if (restSummaryBadge) {
      restSummaryBadge.textContent = kpPluginT("mcp.summaryApi", { state: st.restApiEnabled ? "ON" : "OFF" });
      restSummaryBadge.className = st.restApiEnabled ? "kp-pill ok" : "kp-pill muted";
    }
    if (mcpDetailsBox) mcpDetailsBox.style.display = anyExternalOn ? "flex" : "none";
    if (mcpEndpointEl) mcpEndpointEl.textContent = st.endpoint || `${BRIDGE_URL}/mcp`;
    const restBaseEl = document.getElementById("kp-mcp-rest-base");
    if (restBaseEl) restBaseEl.textContent = st.restApiBase || `${BRIDGE_URL}/api/v1`;
    if (mcpTokenEl) {
      const preview = String(st.tokenPreview || "");
      const tok = String(st.token || "");
      const configured = Boolean(st.tokenConfigured || preview || tok);
      mcpTokenEl.textContent = preview || (tok ? `${tok.slice(0, 6)}••••••••${tok.slice(-4)}` : "-");
      mcpTokenEl.title = configured ? "Token configured" : "";
    }
    const r18ImportToggle = document.getElementById("kp-mcp-r18-import-toggle");
    if (r18ImportToggle) {
      r18ImportToggle.disabled = false;
      r18ImportToggle.checked = Boolean(st.r18ImportEnabled !== false);
    }
    const writeToggle = document.getElementById("kp-mcp-allow-write");
    if (writeToggle) {
      writeToggle.disabled = false;
      writeToggle.checked = Boolean(st.allowWrite);
    }
    const r18Badge = document.getElementById("kp-mcp-r18-badge");
    const r18Hint = document.getElementById("kp-mcp-r18-hint");
    if (r18Badge) {
      r18Badge.textContent = kpPluginT("mcp.r18BadgeSafe");
      r18Badge.className = "kp-pill ok";
    }
    if (r18Hint) r18Hint.textContent = kpPluginT("mcp.r18LockedSafeMode");
    const localTokToggle = document.getElementById("kp-mcp-local-token-toggle");
    const localTokBox = document.getElementById("kp-mcp-local-token-box");
    const localTokVal = document.getElementById("kp-mcp-local-token-val");
    if (localTokToggle) {
      localTokToggle.disabled = false;
      localTokToggle.checked = Boolean(st.localFullTokenEnabled);
    }
    if (localTokBox) {
      localTokBox.style.display = st.localFullTokenEnabled ? "flex" : "none";
    }
    if (localTokVal) {
      const preview = String(st.localFullTokenPreview || "");
      const lt = String(st.localFullToken || "");
      localTokVal.textContent = preview || (lt ? `${lt.slice(0, 10)}••••••••${lt.slice(-4)}` : "-");
    }
    const originsInput = document.getElementById("kp-mcp-origins-input");
    if (originsInput && document.activeElement !== originsInput) {
      originsInput.value = Array.isArray(st.allowedOrigins) ? st.allowedOrigins.join("\n") : "";
    }
    const kwsInput = document.getElementById("kp-mcp-keywords-input");
    if (kwsInput && document.activeElement !== kwsInput) {
      kwsInput.value = Array.isArray(st.sensitiveKeywords) ? st.sensitiveKeywords.join(", ") : "";
    }
    if (restEndpointsList) {
      restEndpointsList.innerHTML = "";
      const eps = Array.isArray(st.restEndpoints) ? st.restEndpoints : [];
      for (const ep of eps) {
        const chip = document.createElement("span");
        chip.className = ep.write ? "kp-badge outline" : "kp-badge secondary";
        chip.textContent = `${ep.method} /api/v1${ep.path}`;
        chip.title = ep.summary || "";
        restEndpointsList.appendChild(chip);
      }
    }
    if (mcpToolsList) {
      mcpToolsList.innerHTML = "";
      const tools = Array.isArray(st.tools) ? st.tools : [];
      for (const t of tools) {
        const chip = document.createElement("span");
        chip.className = t.source === "core" ? "kp-badge secondary" : "kp-badge outline";
        chip.textContent = t.name;
        chip.title = t.description || t.name;
        mcpToolsList.appendChild(chip);
      }
    }
    renderMcpAuditLogs(st.auditLogs, st.auditStats);
    nativeToggle.disabled = false;
    nativeToggle.checked = Boolean(st.allowNativePlugins);
    if (nativeBadge) {
      nativeBadge.textContent = st.allowNativePlugins
        ? kpPluginT("mcp.nativeRunning", { count: st.runningNativeCount || 0 })
        : "OFF";
      nativeBadge.className = st.allowNativePlugins ? "kp-pill ok" : "kp-pill muted";
    }
    if (nativeSummaryBadge) {
      nativeSummaryBadge.textContent = kpPluginT("mcp.summaryNative", {
        state: st.allowNativePlugins ? `ON (${st.runningNativeCount || 0})` : "OFF",
      });
      nativeSummaryBadge.className = st.allowNativePlugins ? "kp-pill ok" : "kp-pill muted";
    }
  }

  async function refreshMcpAndPolicyPanel() {
    const mcpToggle = document.getElementById("kp-mcp-enabled");
    const restToggle = document.getElementById("kp-rest-api-enabled");
    const mcpStatusBadge = document.getElementById("kp-mcp-status-badge");
    const mcpSummaryBadge = document.getElementById("kp-mcp-summary-badge");
    const restSummaryBadge = document.getElementById("kp-rest-summary-badge");
    const nativeToggle = document.getElementById("kp-native-policy-toggle");
    const nativeSummaryBadge = document.getElementById("kp-native-summary-badge");
    if (!mcpToggle || !nativeToggle) return;

    try {
      const res = await _bridgeFetch(`${BRIDGE_URL}/api/mcp/status`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const st = await res.json();
      _latestMcpStatus = st;
      applyMcpStatusToDom(st);
    } catch {
      mcpToggle.disabled = true;
      if (restToggle) restToggle.disabled = true;
      nativeToggle.disabled = true;
      if (mcpStatusBadge) {
        mcpStatusBadge.textContent = "OFFLINE";
        mcpStatusBadge.className = "kp-pill muted";
      }
      if (mcpSummaryBadge) {
        mcpSummaryBadge.textContent = kpPluginT("mcp.summaryMcp", { state: "OFFLINE" });
        mcpSummaryBadge.className = "kp-pill muted";
      }
      if (restSummaryBadge) {
        restSummaryBadge.textContent = kpPluginT("mcp.summaryApi", { state: "OFF" });
        restSummaryBadge.className = "kp-pill muted";
      }
      if (nativeSummaryBadge) {
        nativeSummaryBadge.textContent = kpPluginT("mcp.summaryNative", { state: "OFF" });
        nativeSummaryBadge.className = "kp-pill muted";
      }
    }
  }
