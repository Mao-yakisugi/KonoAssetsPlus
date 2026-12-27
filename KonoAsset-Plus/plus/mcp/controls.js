  function bindMcpControls() {
    document.getElementById("kp-mcp-enabled")?.addEventListener("change", async (e) => {
      const next = e.target.checked;
      e.target.disabled = true;
      try {
        const res = await requireBridgeIpc("updateMcpConfig").updateMcpConfig({ enabled: next });
        const d = await res.json();
        if (!res.ok || !d.ok) throw new Error(d.error || `HTTP ${res.status}`);
        showKpToast(kpPluginT(next ? "mcp.enabledToast" : "mcp.disabledToast"), next ? "ok" : "info");
      } catch (err) {
        e.target.checked = !next;
        showKpToast(String(err), "error");
      } finally {
        e.target.disabled = false;
        await refreshMcpAndPolicyPanel();
      }
    });
    const REDACTED_TOKEN_PLACEHOLDER = "<REVEAL_OR_ROTATE_TOKEN>";
    async function revealMcpToken(kind) {
      const normalizedKind = kind === "local_full" ? "local_full" : "read_only";
      const ipc = window.__KAP_BRIDGE_IPC__;
      if (!ipc || typeof ipc.revealMcpToken !== "function") {
        throw new Error("Dedicated MCP token reveal IPC unavailable");
      }
      const res = await ipc.revealMcpToken(normalizedKind);
      const d = await res.json();
      if (!res.ok || !d.ok) throw new Error(d.error || `HTTP ${res.status}`);
      const tok = normalizedKind === "local_full" ? String(d.localFullToken || "") : String(d.token || "");
      if (!tok) throw new Error("Token is not available");
      return tok;
    }
    function materializeSnippetText(raw, token) {
      return String(raw).split(REDACTED_TOKEN_PLACEHOLDER).join(token);
    }
    document.getElementById("kp-mcp-copy-http")?.addEventListener("click", async () => {
      const snip = _latestMcpStatus?.clientSnippets?.streamableHttp;
      if (!snip) return;
      try {
        const tok = await revealMcpToken("read_only");
        copyTextWithToast(materializeSnippetText(JSON.stringify(snip, null, 2), tok), kpPluginT("mcp.copiedHttpToast"));
      } catch (err) {
        showKpToast(String(err), "error");
      }
    });
    document.getElementById("kp-mcp-copy-stdio")?.addEventListener("click", async () => {
      const snip = _latestMcpStatus?.clientSnippets?.stdioBridge;
      if (!snip) return;
      try {
        const tok = await revealMcpToken("read_only");
        copyTextWithToast(materializeSnippetText(JSON.stringify(snip, null, 2), tok), kpPluginT("mcp.copiedStdioToast"));
      } catch (err) {
        showKpToast(String(err), "error");
      }
    });
    document.getElementById("kp-mcp-copy-rest")?.addEventListener("click", async () => {
      const curl = _latestMcpStatus?.clientSnippets?.restCurl;
      if (!curl) return;
      try {
        const tok = await revealMcpToken("read_only");
        copyTextWithToast(materializeSnippetText(curl, tok), kpPluginT("mcp.copiedRestToast"));
      } catch (err) {
        showKpToast(String(err), "error");
      }
    });
    document.getElementById("kp-mcp-copy-token")?.addEventListener("click", async () => {
      try {
        const tok = await revealMcpToken("read_only");
        copyTextWithToast(tok, kpPluginT("mcp.copiedTokenToast"));
      } catch (err) {
        showKpToast(String(err), "error");
      }
    });
    document.getElementById("kp-mcp-copy-openapi")?.addEventListener("click", () => {
      const spec = _latestMcpStatus?.clientSnippets?.openapiSpec;
      if (!spec) return;
      copyTextWithToast(JSON.stringify(spec, null, 2), kpPluginT("mcp.copiedOpenApiToast"));
    });
    document.getElementById("kp-mcp-copy-ai-prompt")?.addEventListener("click", () => {
      const prompt = _latestMcpStatus?.clientSnippets?.aiPrompt;
      if (!prompt) return;
      copyTextWithToast(prompt, kpPluginT("mcp.copiedAiPromptToast"));
    });
    document.getElementById("kp-rest-api-enabled")?.addEventListener("change", async (e) => {
      const next = e.target.checked;
      e.target.disabled = true;
      try {
        const res = await requireBridgeIpc("updateMcpConfig").updateMcpConfig({ restApiEnabled: next });
        const d = await res.json();
        if (!res.ok || !d.ok) throw new Error(d.error || `HTTP ${res.status}`);
        showKpToast(kpPluginT(next ? "mcp.restEnabledToast" : "mcp.restDisabledToast"), next ? "ok" : "info");
      } catch (err) {
        e.target.checked = !next;
        showKpToast(String(err), "error");
      } finally {
        e.target.disabled = false;
        await refreshMcpAndPolicyPanel();
      }
    });
    document.getElementById("kp-mcp-r18-import-toggle")?.addEventListener("change", async (e) => {
      const next = e.target.checked;
      e.target.disabled = true;
      try {
        const res = await requireBridgeIpc("updateMcpConfig").updateMcpConfig({ r18ImportEnabled: next });
        const d = await res.json();
        if (!res.ok || !d.ok) throw new Error(d.error || `HTTP ${res.status}`);
        showKpToast(kpPluginT(next ? "mcp.r18ImportOnToast" : "mcp.r18ImportOffToast"), "info");
      } catch (err) {
        e.target.checked = !next;
        showKpToast(String(err), "error");
      } finally {
        e.target.disabled = false;
        await refreshMcpAndPolicyPanel();
      }
    });
    document.getElementById("kp-mcp-test-api")?.addEventListener("click", async () => {
      const box = document.getElementById("kp-mcp-test-result");
      if (!box) return;
      box.style.display = "block";
      box.textContent = kpPluginT("mcp.testRunning");
      try {
        const res = await requireBridgeIpc("testMcpRestStatus").testMcpRestStatus();
        const d = await res.json();
        if (!res.ok) {
          box.textContent = kpPluginT("mcp.testHttpError", {
            status: res.status,
            error: d.error || kpPluginT("mcp.testConnectFailed"),
          });
        } else {
          box.textContent = kpPluginT("mcp.testOk", {
            version: d.version,
            scope: d.tokenScope,
            r18: d.allowSensitive ? kpPluginT("mcp.testAllowed") : kpPluginT("mcp.testBlocked"),
            write: d.allowWrite ? kpPluginT("mcp.testAllowed") : kpPluginT("mcp.testReadOnly"),
          });
        }
      } catch (err) {
        box.textContent = kpPluginT("mcp.testNetError", { error: String(err) });
      } finally {
        await refreshMcpAndPolicyPanel();
      }
    });
    document.getElementById("kp-mcp-origins-save")?.addEventListener("click", async () => {
      const ta = document.getElementById("kp-mcp-origins-input");
      if (!ta) return;
      const origins = ta.value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      try {
        const res = await requireBridgeIpc("updateMcpConfig").updateMcpConfig({ allowedOrigins: origins });
        const d = await res.json();
        if (!res.ok || !d.ok) throw new Error(d.error || `HTTP ${res.status}`);
        showKpToast(kpPluginT("mcp.originsSavedToast", { count: (d.allowedOrigins || []).length }), "ok");
        await refreshMcpAndPolicyPanel();
      } catch (err) {
        showKpToast(String(err), "error");
      }
    });
    document.getElementById("kp-mcp-keywords-save")?.addEventListener("click", async () => {
      const inp = document.getElementById("kp-mcp-keywords-input");
      if (!inp) return;
      const kws = inp.value.split(/[,、\n]/).map((s) => s.trim()).filter(Boolean);
      try {
        const res = await requireBridgeIpc("updateMcpConfig").updateMcpConfig({ sensitiveKeywords: kws });
        const d = await res.json();
        if (!res.ok || !d.ok) throw new Error(d.error || `HTTP ${res.status}`);
        showKpToast(kpPluginT("mcp.keywordsSavedToast", { count: (d.sensitiveKeywords || []).length }), "ok");
        await refreshMcpAndPolicyPanel();
      } catch (err) {
        showKpToast(String(err), "error");
      }
    });
    document.getElementById("kp-mcp-audit-refresh")?.addEventListener("click", () => {
      refreshMcpAndPolicyPanel();
    });
    document.getElementById("kp-mcp-audit-clear")?.addEventListener("click", async () => {
      try {
        const res = await requireBridgeIpc("clearMcpAuditLog").clearMcpAuditLog();
        const d = await res.json();
        if (!res.ok || !d.ok) throw new Error(d.error || `HTTP ${res.status}`);
        showKpToast(kpPluginT("mcp.auditClearedToast"), "info");
        await refreshMcpAndPolicyPanel();
      } catch (err) {
        showKpToast(String(err), "error");
      }
    });
    document.getElementById("kp-mcp-kill-switch")?.addEventListener("click", async () => {
      try {
        const ipc = window.__KAP_BRIDGE_IPC__;
        if (!ipc || typeof ipc.triggerMcpKillSwitch !== "function") {
          throw new Error("Dedicated MCP kill-switch IPC unavailable");
        }
        const res = await ipc.triggerMcpKillSwitch(true);
        const d = await res.json();
        if (!res.ok || !d.ok) throw new Error(d.error || `HTTP ${res.status}`);
        showKpToast(kpPluginT("mcp.killSwitchDoneToast"), "info");
        await refreshMcpAndPolicyPanel();
      } catch (err) {
        showKpToast(String(err), "error");
      }
    });
    document.getElementById("kp-mcp-copy-local-token")?.addEventListener("click", async () => {
      try {
        const lt = await revealMcpToken("local_full");
        copyTextWithToast(lt, kpPluginT("mcp.copiedLocalTokenToast"));
      } catch (err) {
        showKpToast(String(err), "error");
      }
    });
    document.getElementById("kp-mcp-copy-local-rest")?.addEventListener("click", async () => {
      const curl = _latestMcpStatus?.clientSnippets?.localFullRestCurl;
      if (!curl) return;
      try {
        const lt = await revealMcpToken("local_full");
        copyTextWithToast(materializeSnippetText(curl, lt), kpPluginT("mcp.copiedLocalRestToast"));
      } catch (err) {
        showKpToast(String(err), "error");
      }
    });

    document.getElementById("kp-mcp-allow-write")?.addEventListener("change", async (e) => {
      const next = e.target.checked;
      e.target.disabled = true;
      try {
        const res = await requireBridgeIpc("updateMcpConfig").updateMcpConfig({ allowWrite: next });
        const d = await res.json();
        if (!res.ok || !d.ok) throw new Error(d.error || `HTTP ${res.status}`);
        showKpToast(
          kpPluginT(next ? "mcp.allowWriteOnToast" : "mcp.allowWriteOffToast"),
          next ? "ok" : "info"
        );
      } catch (err) {
        e.target.checked = !next;
        showKpToast(String(err), "error");
      } finally {
        e.target.disabled = false;
        await refreshMcpAndPolicyPanel();
      }
    });
    document.getElementById("kp-mcp-local-token-toggle")?.addEventListener("change", async (e) => {
      const next = e.target.checked;
      e.target.disabled = true;
      try {
        const payload = next
          ? { enabled: true, acknowledgedWarning: true }
          : { enabled: false, acknowledgedWarning: false };
        const res = await requireBridgeIpc("manageMcpLocalToken").manageMcpLocalToken(payload);
        const d = await res.json();
        if (!res.ok || !d.ok) throw new Error(d.error || `HTTP ${res.status}`);
        showKpToast(
          kpPluginT(next ? "mcp.localTokenOnToast" : "mcp.localTokenOffToast"),
          next ? "ok" : "info"
        );
      } catch (err) {
        e.target.checked = !next;
        showKpToast(String(err), "error");
      } finally {
        e.target.disabled = false;
        await refreshMcpAndPolicyPanel();
      }
    });
    document.getElementById("kp-mcp-copy-local-http")?.addEventListener("click", async () => {
      const snip = _latestMcpStatus?.clientSnippets?.localFullHttp;
      if (!snip) return;
      try {
        const lt = await revealMcpToken("local_full");
        copyTextWithToast(materializeSnippetText(JSON.stringify(snip, null, 2), lt), kpPluginT("mcp.copiedLocalHttpToast"));
      } catch (err) {
        showKpToast(String(err), "error");
      }
    });
    document.getElementById("kp-mcp-rotate-local-token")?.addEventListener("click", async () => {
      if (!confirm(kpPluginT("mcp.localTokenRotateConfirm"))) return;
      try {
        const res = await requireBridgeIpc("manageMcpLocalToken").manageMcpLocalToken({ rotate: true, acknowledgedWarning: true });
        const d = await res.json();
        if (!res.ok || !d.ok) throw new Error(d.error || `HTTP ${res.status}`);
        showKpToast(kpPluginT("mcp.localTokenRotatedToast"), "ok");
        await refreshMcpAndPolicyPanel();
      } catch (err) {
        showKpToast(String(err), "error");
      }
    });
    document.getElementById("kp-mcp-rotate-token")?.addEventListener("click", async () => {
      if (!confirm(kpPluginT("mcp.rotateTokenConfirm"))) return;
      try {
        const res = await requireBridgeIpc("rotateMcpToken").rotateMcpToken();
        const d = await res.json();
        if (!res.ok || !d.ok) throw new Error(d.error || `HTTP ${res.status}`);
        showKpToast(kpPluginT("mcp.rotatedTokenToast"), "ok");
        await refreshMcpAndPolicyPanel();
      } catch (err) {
        showKpToast(String(err), "error");
      }
    });
    document.getElementById("kp-native-policy-toggle")?.addEventListener("change", async (e) => {
      const next = e.target.checked;
      if (next && !confirm(kpPluginT("plugin.nativePolicyConfirm"))) {
        e.target.checked = false;
        return;
      }
      e.target.disabled = true;
      try {
        const res = await requireBridgeIpc("setNativePluginPolicy").setNativePluginPolicy(next);
        const d = await res.json();
        if (!res.ok || !d.ok) throw new Error(d.error || `HTTP ${res.status}`);
        showKpToast(
          next ? "ネイティブプラグイン実行枠を有効にしました" : "ネイティブプラグイン実行枠を無効化し、全プロセスを停止しました",
          next ? "ok" : "info"
        );
      } catch (err) {
        e.target.checked = !next;
        showKpToast(String(err), "error");
      } finally {
        e.target.disabled = false;
        await refreshPluginsTab(false);
      }
    });
  }
