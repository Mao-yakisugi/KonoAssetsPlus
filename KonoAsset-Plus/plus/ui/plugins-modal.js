  function createPluginModals() {
    pluginsModal = document.createElement("div");
    pluginsModal.className = "kp-overlay";
    pluginsModal.id = "kp-plugins-modal";
    pluginsModal.innerHTML = `
      <div class="kp-drawer" role="dialog" aria-modal="true" aria-labelledby="kp-plugins-title">
        <div class="kp-header">
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            <span id="kp-plugins-title" class="kp-page-title" data-kp-plugin-i18n="plugin.tabTitle"></span>
            <span id="kp-plugins-count" class="kp-badge secondary"></span>
          </div>
          <button type="button" class="kp-btn sm kp-modal-only-close" id="kp-plugins-close"><span data-kp-label="close"></span></button>
        </div>
        <div class="kp-separator kp-header-divider"></div>
        <div id="kp-pane-plugins" class="kp-pane-body" style="padding:24px 48px;overflow-y:auto;max-width:100%;flex:1;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:14px;">
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
              <button class="kp-btn primary" id="kp-plugins-install-zip" type="button" data-kp-plugin-i18n="plugin.installZip"></button>
              <button class="kp-btn secondary" id="kp-plugins-install-folder" type="button" data-kp-plugin-i18n="plugin.installFolder"></button>
              <button class="kp-btn" id="kp-plugins-rescan" type="button" data-kp-plugin-i18n="plugin.rescan"></button>
              <button class="kp-btn" id="kp-plugins-open-folder" type="button" data-kp-plugin-i18n="plugin.openFolder"></button>
              <button class="kp-btn" id="kp-plugins-copy-ai-guide" type="button" data-kp-plugin-i18n="plugin.copyAiGuide"></button>
              <input id="kp-plugins-zip-input" type="file" accept=".zip" style="display:none;" />
              <input id="kp-plugins-folder-input" type="file" webkitdirectory multiple style="display:none;" />
            </div>
            <span id="kp-plugins-reload-hint" class="kp-setting-desc" style="margin-top:0;"></span>
          </div>
          <div id="kp-plugins-dir" class="kp-setting-desc" style="margin-top:0;margin-bottom:14px;word-break:break-all;font-size:12.5px;"></div>
          <div id="kp-plugins-list"></div>
          <div id="kp-orphaned-storage-card" class="kp-card" style="display:none;flex-direction:column;gap:8px;margin-top:16px;">
            <div class="kp-card-title" data-kp-plugin-i18n="plugin.orphanedTitle"></div>
            <div class="kp-setting-desc" style="margin-top:0;" data-kp-plugin-i18n="plugin.orphanedDesc"></div>
            <div id="kp-orphaned-storage-list" style="display:flex;flex-direction:column;gap:8px;"></div>
          </div>
          <details id="kp-bundled-pack-section" class="kp-collapsible-section">
            <summary class="kp-collapsible-summary">
              <span class="kp-collapsible-summary-left">
                <span class="kp-collapsible-chevron" aria-hidden="true">▸</span>
                <span data-kp-plugin-i18n="plugin.bundledTitle"></span>
                <span id="kp-bundled-pack-count" class="kp-badge secondary">-</span>
              </span>
            </summary>
            <div class="kp-collapsible-body">
              <div id="kp-bundled-pack-card" class="kp-card" style="margin-bottom:0;">
                <div class="kp-card-top" style="align-items:center;">
                  <div>
                    <div id="kp-bundled-pack-desc" class="kp-setting-desc" style="margin-top:0;" data-kp-plugin-i18n="plugin.bundledPackDesc"></div>
                  </div>
                  <button type="button" class="kp-btn sm primary" id="kp-bundled-install-all" data-kp-plugin-i18n="plugin.bundledInstallAll"></button>
                </div>
                <div id="kp-bundled-pack-list" style="display:flex;flex-direction:column;gap:8px;margin-top:4px;"></div>
              </div>
            </div>
          </details>
          <details id="kp-mcp-advanced-section" class="kp-collapsible-section">
            <summary class="kp-collapsible-summary">
              <span class="kp-collapsible-summary-left">
                <span class="kp-collapsible-chevron" aria-hidden="true">▸</span>
                <span data-kp-plugin-i18n="mcp.sectionSummary"></span>
                <span id="kp-mcp-summary-badge" class="kp-pill muted"></span>
                <span id="kp-rest-summary-badge" class="kp-pill muted"></span>
                <span id="kp-native-summary-badge" class="kp-pill muted"></span>
              </span>
            </summary>
            <div class="kp-collapsible-body">
              <div id="kp-mcp-card" class="kp-card" style="margin-bottom:0;display:flex;flex-direction:column;gap:12px;">
                <div class="kp-card-top" style="align-items:center;">
                  <div>
                    <div class="kp-card-title" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                      <span data-kp-plugin-i18n="plugin.mcpTitle"></span>
                      <span id="kp-mcp-status-badge" class="kp-pill muted">OFF</span>
                    </div>
                    <div class="kp-setting-desc" style="margin-top:2px;" data-kp-plugin-i18n="plugin.mcpDesc"></div>
                  </div>
                  <label class="kp-switch"><input type="checkbox" id="kp-mcp-enabled" /><span class="kp-slider"></span></label>
                </div>
                <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding-top:8px;border-top:1px dashed var(--border,hsl(240 5.9% 90%));">
                  <div>
                    <div style="font-size:12.5px;font-weight:600;display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                      <span data-kp-plugin-i18n="mcp.restTitle"></span>
                      <span id="kp-rest-status-badge" class="kp-pill muted">OFF</span>
                    </div>
                    <div class="kp-setting-desc" style="margin:2px 0 0;font-size:11.5px;" data-kp-plugin-i18n="mcp.restDesc"></div>
                  </div>
                  <label class="kp-switch"><input type="checkbox" id="kp-rest-api-enabled" /><span class="kp-slider"></span></label>
                </div>
                <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding-top:8px;border-top:1px dashed var(--border,hsl(240 5.9% 90%));">
                  <div>
                    <div style="font-size:12px;font-weight:600;" data-kp-plugin-i18n="mcp.r18ManualTitle"></div>
                    <div class="kp-setting-desc" style="margin:2px 0 0;font-size:11.5px;" data-kp-plugin-i18n="mcp.r18ManualDesc"></div>
                  </div>
                  <label class="kp-switch"><input type="checkbox" id="kp-mcp-r18-import-toggle" checked /><span class="kp-slider"></span></label>
                </div>
                <div id="kp-mcp-details" style="display:none;flex-direction:column;gap:10px;padding-top:10px;border-top:1px solid var(--border,hsl(240 5.9% 90%));">
                  <div style="display:flex;gap:12px;flex-wrap:wrap;align-items:center;font-size:12.5px;">
                    <span>MCP: <code id="kp-mcp-endpoint"></code></span>
                    <span>REST API: <code id="kp-mcp-rest-base"></code></span>
                    <span>Bearer: <code id="kp-mcp-token">-</code></span>
                  </div>
                  <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
                    <button type="button" class="kp-btn sm secondary" id="kp-mcp-copy-token" data-kp-plugin-i18n="mcp.copyTokenBtn"></button>
                    <button type="button" class="kp-btn sm secondary" id="kp-mcp-copy-http" data-kp-plugin-i18n="mcp.copyHttpJsonBtn"></button>
                    <button type="button" class="kp-btn sm secondary" id="kp-mcp-copy-stdio" data-kp-plugin-i18n="mcp.copyStdioJsonBtn"></button>
                    <button type="button" class="kp-btn sm secondary" id="kp-mcp-copy-rest" data-kp-plugin-i18n="mcp.copyRestCurlBtn"></button>
                    <button type="button" class="kp-btn sm secondary" id="kp-mcp-copy-openapi" data-kp-plugin-i18n="mcp.copyOpenApiBtn"></button>
                    <button type="button" class="kp-btn sm secondary" id="kp-mcp-copy-ai-prompt" data-kp-plugin-i18n="mcp.copyAiPromptBtn"></button>
                    <button type="button" class="kp-btn sm primary" id="kp-mcp-test-api" data-kp-plugin-i18n="mcp.testApiBtn"></button>
                    <button type="button" class="kp-btn sm" id="kp-mcp-rotate-token" data-kp-plugin-i18n="mcp.rotateTokenBtn"></button>
                    <button type="button" class="kp-btn sm" id="kp-mcp-kill-switch" style="border-color:#e11d48;color:#e11d48;" data-kp-plugin-i18n="mcp.killSwitchBtn"></button>
                  </div>
                  <div id="kp-mcp-test-result" style="display:none;font-size:11.5px;padding:6px 10px;border-radius:6px;border:1px solid var(--border,hsl(240 5.9% 90%));background:var(--muted,rgba(0,0,0,0.03));"></div>
                  <div style="padding:10px 12px;border-radius:8px;border:1px solid var(--border,hsl(240 5.9% 90%));background:var(--muted,rgba(0,0,0,0.03));display:flex;flex-direction:column;gap:8px;">
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
                      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                        <strong style="font-size:12.5px;" data-kp-plugin-i18n="mcp.r18AccessTitle"></strong>
                        <span id="kp-mcp-r18-badge" class="kp-pill ok" data-kp-plugin-i18n="mcp.r18BadgeSafe"></span>
                      </div>
                    </div>
                    <div id="kp-mcp-r18-hint" data-kp-plugin-i18n="mcp.r18LockedSafeMode" class="kp-setting-desc" style="margin:0;font-size:11.5px;line-height:1.5;"></div>
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding-top:6px;border-top:1px dashed var(--border,hsl(240 5.9% 90%));">
                      <div>
                        <div style="font-size:12px;font-weight:600;" data-kp-plugin-i18n="mcp.allowWriteTitle"></div>
                        <div class="kp-setting-desc" style="margin:0;font-size:11.5px;" data-kp-plugin-i18n="mcp.allowWriteDesc"></div>
                      </div>
                      <label class="kp-switch"><input type="checkbox" id="kp-mcp-allow-write" /><span class="kp-slider"></span></label>
                    </div>
                    <div style="display:flex;flex-direction:column;gap:6px;padding-top:6px;border-top:1px dashed var(--border,hsl(240 5.9% 90%));">
                      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;">
                        <div>
                          <div style="font-size:12px;font-weight:600;" data-kp-plugin-i18n="mcp.localTokenTitle"></div>
                          <div class="kp-setting-desc" style="margin:0;font-size:11.5px;" data-kp-plugin-i18n="mcp.localTokenDesc"></div>
                        </div>
                        <label class="kp-switch"><input type="checkbox" id="kp-mcp-local-token-toggle" /><span class="kp-slider"></span></label>
                      </div>
                      <div id="kp-mcp-local-token-box" style="display:none;gap:8px;flex-wrap:wrap;align-items:center;font-size:12px;">
                        <span>Local Full Bearer: <code id="kp-mcp-local-token-val">-</code></span>
                        <button type="button" class="kp-btn sm secondary" id="kp-mcp-copy-local-token" data-kp-plugin-i18n="mcp.localTokenCopyBtn"></button>
                        <button type="button" class="kp-btn sm secondary" id="kp-mcp-copy-local-http" data-kp-plugin-i18n="mcp.localTokenCopyHttpBtn"></button>
                        <button type="button" class="kp-btn sm secondary" id="kp-mcp-copy-local-rest" data-kp-plugin-i18n="mcp.localTokenCopyRestBtn"></button>
                        <button type="button" class="kp-btn sm" id="kp-mcp-rotate-local-token" data-kp-plugin-i18n="mcp.localTokenRotateBtn"></button>
                      </div>
                    </div>
                    <div style="display:flex;flex-direction:column;gap:6px;padding-top:6px;border-top:1px dashed var(--border,hsl(240 5.9% 90%));">
                      <div style="font-size:12px;font-weight:600;" data-kp-plugin-i18n="mcp.r18KeywordsTitle"></div>
                      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
                        <input id="kp-mcp-keywords-input" class="kp-input" style="flex:1;min-width:200px;padding:5px 8px;font-size:12px;" placeholder="r-18, r18, 18禁, nsfw..." />
                        <button type="button" class="kp-btn sm secondary" id="kp-mcp-keywords-save" data-kp-plugin-i18n="mcp.r18KeywordsSaveBtn"></button>
                      </div>
                    </div>
                  </div>
                  <div style="padding:10px 12px;border-radius:8px;border:1px solid var(--border,hsl(240 5.9% 90%));background:var(--muted,rgba(0,0,0,0.02));display:flex;flex-direction:column;gap:6px;">
                    <div style="font-size:12px;font-weight:600;" data-kp-plugin-i18n="mcp.originsTitle"></div>
                    <div class="kp-setting-desc" style="margin:0;font-size:11.5px;" data-kp-plugin-i18n="mcp.originsDesc"></div>
                    <div style="display:flex;gap:8px;align-items:flex-start;flex-wrap:wrap;">
                      <textarea id="kp-mcp-origins-input" class="kp-textarea" rows="2" style="flex:1;min-width:220px;font-family:monospace;font-size:11.5px;padding:6px 8px;" placeholder="http://localhost:3000"></textarea>
                      <button type="button" class="kp-btn sm secondary" id="kp-mcp-origins-save" data-kp-plugin-i18n="mcp.originsSaveBtn"></button>
                    </div>
                  </div>
                  <div style="display:flex;flex-direction:column;gap:6px;">
                    <div class="kp-setting-desc" style="margin-top:0;font-size:12px;" data-kp-plugin-i18n="mcp.restEndpointsTitle"></div>
                    <div id="kp-mcp-rest-endpoints" style="display:flex;gap:6px;flex-wrap:wrap;"></div>
                  </div>
                  <div style="display:flex;flex-direction:column;gap:6px;">
                    <div class="kp-setting-desc" style="margin-top:0;font-size:12px;" data-kp-plugin-i18n="mcp.toolsTitle"></div>
                    <div id="kp-mcp-tools-list" style="display:flex;gap:6px;flex-wrap:wrap;"></div>
                  </div>
                  <div style="padding:10px 12px;border-radius:8px;border:1px solid var(--border,hsl(240 5.9% 90%));background:var(--muted,rgba(0,0,0,0.02));display:flex;flex-direction:column;gap:6px;">
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                      <div>
                        <strong style="font-size:12px;" data-kp-plugin-i18n="mcp.auditTitle"></strong>
                        <span id="kp-mcp-audit-summary" class="kp-setting-desc" style="margin-left:8px;font-size:11.5px;"></span>
                      </div>
                      <div style="display:flex;gap:6px;">
                        <button type="button" class="kp-btn sm secondary" id="kp-mcp-audit-refresh" data-kp-plugin-i18n="mcp.auditRefreshBtn"></button>
                        <button type="button" class="kp-btn sm" id="kp-mcp-audit-clear" data-kp-plugin-i18n="mcp.auditClearBtn"></button>
                      </div>
                    </div>
                    <div id="kp-mcp-audit-list" style="display:flex;flex-direction:column;gap:4px;max-height:170px;overflow-y:auto;"></div>
                  </div>
                </div>
              </div>
              <div id="kp-native-policy-card" class="kp-card" style="margin-bottom:0;">
                <div class="kp-card-top" style="align-items:center;">
                  <div>
                    <div class="kp-card-title" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                      <span data-kp-plugin-i18n="plugin.nativePolicyTitle"></span>
                      <span id="kp-native-policy-badge" class="kp-pill muted">OFF</span>
                    </div>
                    <div class="kp-setting-desc" style="margin-top:2px;" data-kp-plugin-i18n="plugin.nativePolicyDesc"></div>
                  </div>
                  <label class="kp-switch"><input type="checkbox" id="kp-native-policy-toggle" /><span class="kp-slider"></span></label>
                </div>
              </div>
            </div>
          </details>
        </div>
      </div>
    `;
    document.body.appendChild(pluginsModal);
    pluginsModal.querySelectorAll("[data-kp-plugin-i18n]").forEach((el) => {
      const key = el.getAttribute("data-kp-plugin-i18n");
      if (key) el.textContent = kpPluginT(key);
    });
    pluginsModal.querySelector("#kp-mcp-summary-badge").textContent = kpPluginT("mcp.summaryMcp", { state: "OFF" });
    pluginsModal.querySelector("#kp-rest-summary-badge").textContent = kpPluginT("mcp.summaryApi", { state: "OFF" });
    pluginsModal.querySelector("#kp-native-summary-badge").textContent = kpPluginT("mcp.summaryNative", { state: "OFF" });
    pluginsModal.querySelector("#kp-mcp-endpoint").textContent = `${getBridgeUrl()}/mcp`;
    pluginsModal.querySelector("#kp-mcp-rest-base").textContent = `${getBridgeUrl()}/api/v1`;
    pluginsModal.querySelector("#kp-mcp-r18-badge").textContent = kpPluginT("mcp.r18BadgeSafe");
    pluginsModal.querySelector("#kp-mcp-r18-hint").textContent = kpPluginT("mcp.r18HintSafe");
    pluginsModal.querySelector("#kp-mcp-audit-summary").textContent = kpPluginT("mcp.auditSummary", { count: 0, blocked: 0 });
    document.getElementById("kp-plugins-close").onclick = closePlusViews;

    pluginDetailModal = document.createElement("div");
    pluginDetailModal.className = "kp-overlay";
    pluginDetailModal.id = "kp-plugin-detail-modal";
    pluginDetailModal.innerHTML = `
      <div class="kp-drawer" role="region" aria-labelledby="kp-plugin-detail-title">
        <div class="kp-header">
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;min-width:0;">
            <button type="button" class="kp-btn ghost sm" id="kp-plugin-detail-back">← <span data-kp-plugin-i18n="plugin.backToList"></span></button>
            <span id="kp-plugin-detail-title" class="kp-page-title"></span>
            <span id="kp-plugin-detail-version" class="kp-badge secondary" style="display:none;"></span>
          </div>
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            <div id="kp-plugin-detail-actions" style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;"></div>
            <button type="button" class="kp-btn sm kp-modal-only-close" id="kp-plugin-detail-close"><span data-kp-label="close"></span></button>
          </div>
        </div>
        <div class="kp-separator kp-header-divider"></div>
        <div id="kp-pane-plugin-detail" class="kp-pane-body" style="padding:24px 48px;overflow-y:auto;max-width:100%;flex:1;display:flex;flex-direction:column;gap:14px;">
          <div id="kp-plugin-detail-meta" class="kp-setting-desc" style="margin-top:0;"></div>
          <div id="kp-plugin-detail-perms" style="display:flex;gap:6px;flex-wrap:wrap;"></div>
          <pre id="kp-plugin-detail-error" style="display:none;font-size:12.5px;white-space:pre-wrap;margin:0;padding:12px 14px;border-radius:8px;border:1px solid var(--destructive,#ef4444);background:rgba(225,29,72,0.08);color:#e11d48;"></pre>
          <div id="kp-plugin-detail-empty" class="kp-setting-desc" style="display:none;margin-top:0;padding:20px;border:1px dashed var(--border,hsl(240 5.9% 90%));border-radius:12px;"></div>
          <div id="kp-plugin-frames-layer"></div>
        </div>
      </div>
    `;
    document.body.appendChild(pluginDetailModal);
    pluginFramesLayer = document.getElementById("kp-plugin-frames-layer");
    document.getElementById("kp-plugin-detail-back").onclick = openPluginsView;
    document.getElementById("kp-plugin-detail-close").onclick = closePlusViews;
  }
