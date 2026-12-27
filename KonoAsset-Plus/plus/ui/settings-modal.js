  function createSettingsModal() {
    modalEl = document.createElement("div");
    modalEl.className = "kp-overlay";
    modalEl.id = "kp-extensions-modal";
    modalEl.innerHTML = `
      <div class="kp-drawer">
        <div class="kp-header" style="flex-direction:column;align-items:stretch;gap:14px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
            <span class="kp-page-title"><span data-kp-label="title"></span></span>
            <div style="display:flex;gap:8px;align-items:center;">
              <button class="kp-btn sm" id="kap-open-tut-btn"><span data-kp-label="tutorial"></span></button>
              <button class="kp-btn sm secondary" id="kp-refresh-status"><span data-kp-label="refresh"></span></button>
              <button class="kp-btn sm kp-modal-only-close" id="kp-close"><span data-kp-label="close"></span></button>
            </div>
          </div>
          <div>
            <div class="kp-tabs" role="tablist">
              <button class="kp-tab-btn active" role="tab" data-kptab="settings"><span data-kp-label="settings"></span></button>
              <button class="kp-tab-btn" role="tab" data-kptab="theme"><span data-kp-label="theme"></span></button>
              <button class="kp-tab-btn" role="tab" data-kptab="dashboard"><span data-kp-label="dashboard"></span></button>
            </div>
          </div>
        </div>
        <div class="kp-separator kp-header-divider"></div>
        <div id="kp-pane-settings" class="kp-pane-body" style="padding:24px 48px;overflow-y:auto;max-width:100%;flex:1;">
          <div class="kp-settings-stack">
            <div id="kp-status-msg" class="kp-setting-desc" style="margin-top:0;"></div>
            <div class="kp-setting-row" style="flex-direction:column;align-items:stretch;gap:10px;">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
                <div style="flex:1;min-width:220px;">
                  <div class="kp-setting-title"><span data-kp-label="bridge"></span> <span id="kp-st-bridge" class="kp-pill muted"></span></div>
                  <div class="kp-setting-desc"><span data-kp-label="bridgeHelp"></span></div>
                </div>
                <button class="kp-btn" id="kp-open-dash-shortcut"><span data-kp-label="openDashboard"></span></button>
              </div>
              <div id="kp-bridge-port-box" style="display:flex;flex-direction:column;gap:6px;padding-top:8px;border-top:1px solid var(--border,rgba(128,128,128,0.2));">
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                  <label for="kp-bridge-port-input" class="kp-setting-desc" style="margin:0;font-weight:600;"><span data-kp-label="bridgePortLabel"></span></label>
                  <input id="kp-bridge-port-input" type="number" step="1" style="width:96px;padding:4px 8px;border-radius:6px;border:1px solid var(--border,hsl(240 5.9% 85%));background:var(--background,#fff);color:inherit;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:13px;" />
                  <button type="button" class="kp-btn sm primary" id="kp-bridge-port-apply"><span data-kp-label="bridgePortApply"></span></button>
                  <button type="button" class="kp-btn sm" id="kp-bridge-port-reset"><span data-kp-label="bridgePortReset"></span></button>
                </div>
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                  <span id="kp-bridge-port-feedback" class="kp-setting-desc" style="margin:0;display:none;"></span>
                  <button type="button" class="kp-btn sm" id="kp-bridge-port-suggest" style="display:none;"></button>
                </div>
                <div id="kp-bridge-port-ext-hint" class="kp-setting-desc" style="margin:0;display:none;color:var(--muted-foreground,#64748b);"></div>
              </div>
            </div>
            <div id="kp-browser-ext-card" class="kp-card" style="margin:6px 0;padding:14px 16px;display:flex;flex-direction:column;gap:10px;">
              <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap;">
                <div style="flex:1;min-width:220px;">
                  <div class="kp-setting-title" style="margin:0;"><span data-kp-label="browserExtTitle"></span> <span id="kp-st-browser-ext" class="kp-pill muted"></span></div>
                  <div class="kp-setting-desc" style="margin-top:2px;"><span data-kp-label="browserExtDesc"></span></div>
                </div>
              </div>
              <div style="display:flex;flex-direction:column;gap:4px;">
                <div class="kp-setting-desc" style="margin:0;font-weight:600;"><span data-kp-label="browserExtPathLabel"></span></div>
                <div id="kp-ext-dir-path" style="font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;padding:7px 10px;border-radius:6px;border:1px solid var(--border,hsl(240 5.9% 90%));background:var(--muted,rgba(0,0,0,0.03));word-break:break-all;user-select:all;"></div>
                <div id="kp-ext-manifest-warn" style="display:none;color:#e11d48;font-size:12px;"></div>
              </div>
              <div style="display:flex;gap:8px;flex-wrap:wrap;">
                <button type="button" class="kp-btn sm primary" id="kp-ext-sync-restart" disabled><span data-kp-label="browserExtSyncRestartBtn"></span></button>
                <button type="button" class="kp-btn sm secondary" id="kp-ext-open-folder" disabled><span data-kp-label="browserExtOpenFolder"></span></button>
                <button type="button" class="kp-btn sm" id="kp-ext-copy-path" disabled><span data-kp-label="browserExtCopyPath"></span></button>
                <button type="button" class="kp-btn sm" id="kp-ext-copy-url"><span data-kp-label="browserExtCopyUrl"></span></button>
                <button type="button" class="kp-btn sm" id="kp-ext-open-guide" disabled><span data-kp-label="browserExtOpenGuide"></span></button>
              </div>
              <div class="kp-setting-desc" style="margin:0;display:flex;flex-direction:column;gap:3px;line-height:1.55;">
                <div data-kp-label="browserExtStep1"></div>
                <div data-kp-label="browserExtStep2"></div>
                <div data-kp-label="browserExtStep3"></div>
              </div>
              <details style="border-top:1px solid var(--border,hsl(240 5.9% 90%));padding-top:8px;">
                <summary class="kp-setting-desc" style="cursor:pointer;font-weight:600;margin:0;"><span data-kp-label="browserExtManualPairing"></span></summary>
                <div style="margin-top:8px;display:flex;flex-direction:column;gap:8px;">
                  <div class="kp-setting-desc" style="margin:0;line-height:1.5;"><span data-kp-label="browserExtManualPairingDesc"></span></div>
                  <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
                    <input type="text" id="kp-ext-allowed-ids" data-kp-placeholder="browserExtAllowedIdsPlaceholder" placeholder="" style="flex:1;min-width:220px;padding:6px 10px;border-radius:6px;border:1px solid var(--border,hsl(240 5.9% 90%));background:var(--background,#fff);color:var(--foreground,inherit);font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;" />
                    <button type="button" class="kp-btn sm primary" id="kp-ext-save-ids" disabled><span data-kp-label="browserExtSaveIdsBtn"></span></button>
                    <button type="button" class="kp-btn sm secondary" id="kp-ext-copy-token" disabled><span data-kp-label="browserExtCopyTokenBtn"></span></button>
                  </div>
                  <div id="kp-ext-pairing-status" class="kp-setting-desc" style="margin:0;font-size:12px;"></div>
                </div>
              </details>
            </div>
            <div id="kp-tray-settings-card" class="kp-card" style="margin:6px 0;padding:14px 16px;display:flex;flex-direction:column;gap:12px;">
              <div>
                <div class="kp-setting-title" style="margin:0;"><span data-kp-label="traySectionTitle"></span></div>
                <div class="kp-setting-desc" style="margin-top:2px;"><span data-kp-label="traySectionDesc"></span></div>
              </div>
              <div class="kp-setting-row" style="padding:4px 0;">
                <div>
                  <div class="kp-setting-title" style="font-size:14px;"><span data-kp-label="trayMinimizeToTray"></span></div>
                  <div class="kp-setting-desc"><span data-kp-label="trayMinimizeToTrayHelp"></span></div>
                </div>
                <label class="kp-switch"><input type="checkbox" id="kp-tg-tray-close" disabled /><span class="kp-slider"></span></label>
              </div>
              <div class="kp-setting-row" style="padding:4px 0;">
                <div>
                  <div class="kp-setting-title" style="font-size:14px;"><span data-kp-label="trayStartMinimized"></span></div>
                  <div class="kp-setting-desc"><span data-kp-label="trayStartMinimizedHelp"></span></div>
                </div>
                <label class="kp-switch"><input type="checkbox" id="kp-tg-tray-start-min" disabled /><span class="kp-slider"></span></label>
              </div>
              <div class="kp-setting-row" style="padding:4px 0;">
                <div>
                  <div class="kp-setting-title" style="font-size:14px;"><span data-kp-label="trayWindowsStartup"></span></div>
                  <div class="kp-setting-desc"><span data-kp-label="trayWindowsStartupHelp"></span></div>
                </div>
                <label class="kp-switch"><input type="checkbox" id="kp-tg-tray-win-startup" disabled /><span class="kp-slider"></span></label>
              </div>
              <div id="kp-tray-status-feedback" class="kp-setting-desc" style="display:none;margin:0;"></div>
            </div>
            <div class="kp-setting-row">
              <div>
                <div class="kp-setting-title"><span data-kp-label="language"></span></div>
                <div class="kp-setting-desc"><span data-kp-label="languageHelp"></span></div>
              </div>
              <select id="kp-ui-lang" class="kp-select" style="width:180px;">
                <option value="auto" data-kp-label="auto"></option>
                <option value="ja">日本語</option>
                <option value="en">English</option>
                <option value="ko">한국어</option>
                <option value="zh-CN">简体中文</option>
                <option value="zh-TW">繁體中文</option>
              </select>
            </div>
            <div class="kp-separator"></div>
            <div class="kp-setting-row">
              <div>
                <div class="kp-setting-title"><span data-kp-label="booth"></span> <span id="kp-st-auto" class="kp-pill muted">-</span></div>
                <div class="kp-setting-desc"><span data-kp-label="boothHelp"></span></div>
              </div>
              <label class="kp-switch"><input type="checkbox" id="kp-tg-auto" disabled /><span class="kp-slider"></span></label>
            </div>
            <div class="kp-setting-row">
              <div>
                <div class="kp-setting-title"><span data-kp-label="register"></span> <span id="kp-st-autoreg" class="kp-pill muted">-</span></div>
                <div class="kp-setting-desc"><span data-kp-label="registerHelp"></span></div>
              </div>
              <label class="kp-switch"><input type="checkbox" id="kp-tg-autoreg" disabled /><span class="kp-slider"></span></label>
            </div>
            <div class="kp-setting-row">
              <div>
                <div class="kp-setting-title"><span data-kp-label="capture"></span> <span id="kp-st-unpurchased" class="kp-pill muted">-</span></div>
                <div class="kp-setting-desc"><span data-kp-label="captureHelp"></span></div>
              </div>
              <label class="kp-switch"><input type="checkbox" id="kp-tg-unpurchased" disabled /><span class="kp-slider"></span></label>
            </div>
            <div class="kp-separator"></div>
            <div class="kp-setting-row">
              <div>
                <div class="kp-setting-title"><span data-kp-label="customTheme"></span> <span id="kp-st-theme" class="kp-pill muted"></span></div>
                <div class="kp-setting-desc"><span data-kp-label="themeHelp"></span></div>
              </div>
              <label class="kp-switch"><input type="checkbox" id="kp-tg-theme" /><span class="kp-slider"></span></label>
            </div>
            <div class="kp-setting-row">
              <div>
                <div class="kp-setting-title"><span data-kp-label="watch"></span> <span id="kp-st-watch" class="kp-pill muted">-</span></div>
                <div class="kp-setting-desc"><span data-kp-label="watchHelp"></span></div>
              </div>
              <button class="kp-btn" id="kp-go-dash-1"><span data-kp-label="details"></span></button>
            </div>
            <div class="kp-setting-row">
              <div>
                <div class="kp-setting-title"><span data-kp-label="unity"></span> <span id="kp-st-unity" class="kp-pill muted">-</span></div>
                <div class="kp-setting-desc"><span data-kp-label="unityHelp"></span></div>
              </div>
              <button class="kp-btn" id="kp-go-dash-2"><span data-kp-label="details"></span></button>
            </div>
            <div class="kp-setting-row">
              <div>
                <div class="kp-setting-title"><span data-kp-label="data"></span> <span id="kp-st-data" class="kp-pill muted">-</span></div>
                <div class="kp-setting-desc"><span data-kp-label="dataHelp"></span></div>
              </div>
              <button class="kp-btn" id="kp-go-dash-3"><span data-kp-label="details"></span></button>
            </div>
            <div id="kp-migration-card" class="kp-card" style="margin:6px 0;padding:14px 16px;display:flex;flex-direction:column;gap:10px;">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
                <div>
                  <div class="kp-setting-title" style="margin:0;">お引っ越し丸ごとバックアップ（設定・ボックス・コーデ・プラグイン設定）</div>
                  <div class="kp-setting-desc" style="margin-top:2px;">最大300個のボックス、コーデ、共有素体・規約メモ、プラグイン設定、テーマを1ファイルに書き出し／復元します（※認証トークン・ローカルパス・アセット本体ファイルは除外）。</div>
                </div>
                <div style="display:flex;gap:8px;flex-wrap:wrap;">
                  <button type="button" class="kp-btn sm primary" id="kp-migration-export-btn">丸ごと書き出し (.json)</button>
                  <label class="kp-btn sm secondary" style="cursor:pointer;display:inline-flex;align-items:center;">
                    <span>ファイルから復元...</span>
                    <input type="file" id="kp-migration-file-input" accept=".json,application/json" style="display:none;" />
                  </label>
                </div>
              </div>
              <div id="kp-migration-preview-box" style="display:none;flex-direction:column;gap:8px;padding:10px 12px;border-radius:8px;border:1px solid var(--border,hsl(240 5.9% 90%));background:var(--muted,rgba(0,0,0,0.03));font-size:12px;">
                <div id="kp-migration-preview-text" style="line-height:1.5;"></div>
                <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end;">
                  <button type="button" class="kp-btn sm" id="kp-migration-cancel-btn"><span data-kp-label="migrationCancel"></span></button>
                  <button type="button" class="kp-btn sm primary" id="kp-migration-import-merge-btn"><span data-kp-label="migrationMerge"></span></button>
                  <button type="button" class="kp-btn sm secondary" id="kp-migration-import-replace-btn"><span data-kp-label="migrationReplace"></span></button>
                </div>
              </div>
            </div>
            <div class="kp-separator"></div>
            <div class="kp-setting-row" style="align-items:flex-start;">
              <div style="flex:1;min-width:220px;">
                <div class="kp-setting-title">Unity ⇔ KonoAsset ワンキー切り替え <span id="kp-st-unity-hotkey" class="kp-pill muted">F9</span></div>
                <div class="kp-setting-desc">PC全体で有効な1キーで、Unity Editor と KonoAsset+Plus のウィンドウを瞬時に切り替えます（F1〜F12単体、または Alt+Q / Ctrl+Shift+U 等を指定可能）。</div>
                <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:8px;">
                  <input id="kp-unity-hotkey-input" class="kp-input" style="width:140px;padding:5px 8px;" value="F9" placeholder="例: F9, Alt+Q" />
                  <select id="kp-unity-hotkey-preset" class="kp-select" style="width:155px;padding:5px 8px;">
                    <option value="">プリセット選択...</option>
                    <option value="F9">F9（おすすめ）</option>
                    <option value="F8">F8</option>
                    <option value="F10">F10</option>
                    <option value="Alt+Q">Alt+Q</option>
                    <option value="Ctrl+Shift+U">Ctrl+Shift+U</option>
                    <option value="Ctrl+Alt+K">Ctrl+Alt+K</option>
                  </select>
                  <button type="button" class="kp-btn sm primary" id="kp-unity-hotkey-apply">適用</button>
                  <button type="button" class="kp-btn sm secondary" id="kp-unity-hotkey-test">今すぐ切替テスト</button>
                </div>
                <div id="kp-unity-hotkey-err" style="display:none;color:#e11d48;font-size:12px;margin-top:6px;"></div>
              </div>
              <label class="kp-switch"><input type="checkbox" id="kp-tg-unity-hotkey" checked /><span class="kp-slider"></span></label>
            </div>
            <div class="kp-setting-row" style="flex-direction:column;align-items:stretch;gap:10px;">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
                <div>
                  <div class="kp-setting-title">アプリ内ショートカットキー</div>
                  <div id="kp-app-shortcuts-summary" class="kp-setting-desc">検索: Ctrl+K / / · Plus設定: Alt+P · プラグイン: Alt+L · 一覧: ?</div>
                </div>
                <div style="display:flex;align-items:center;gap:8px;">
                  <button type="button" class="kp-btn sm" id="kp-open-shortcut-help">一覧</button>
                  <label class="kp-switch"><input type="checkbox" id="kp-tg-app-shortcuts" checked /><span class="kp-slider"></span></label>
                </div>
              </div>
              <div id="kp-app-shortcuts-editor" style="display:flex;flex-direction:column;gap:6px;"></div>
              <div id="kp-app-shortcuts-conflict" style="display:none;color:#d97706;font-size:12px;"></div>
              <div style="display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;">
                <button type="button" class="kp-btn sm" id="kp-app-shortcuts-reset">すべて既定に戻す</button>
                <button type="button" class="kp-btn sm primary" id="kp-app-shortcuts-save">ショートカットを保存</button>
              </div>
            </div>
            <div id="kp-ext-settings-io-card" class="kp-setting-row" style="flex-direction:column;align-items:stretch;gap:10px;">
              <div>
                <div class="kp-setting-title"><span data-kp-label="extSettingsIoTitle"></span></div>
                <div class="kp-setting-desc"><span data-kp-label="extSettingsIoDesc"></span></div>
              </div>
              <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
                <button type="button" class="kp-btn sm secondary" id="kp-ext-io-export"><span data-kp-label="extSettingsIoExport"></span></button>
                <button type="button" class="kp-btn sm secondary" id="kp-ext-io-import"><span data-kp-label="extSettingsIoImport"></span></button>
                <input type="file" id="kp-ext-io-file" accept=".json,application/json" style="display:none;" />
              </div>
              <div id="kp-ext-io-preview" style="display:none;border:1px solid var(--kp-border, rgba(148,163,184,0.35));border-radius:8px;padding:10px 12px;background:rgba(148,163,184,0.08);">
                <div id="kp-ext-io-preview-head" style="font-size:12px;font-weight:600;margin-bottom:8px;"></div>
                <div style="display:flex;flex-direction:column;gap:6px;font-size:12px;">
                  <label id="kp-ext-io-row-ui" style="display:flex;align-items:center;gap:6px;cursor:pointer;">
                    <input type="checkbox" id="kp-ext-io-chk-ui" checked />
                    <span id="kp-ext-io-lbl-ui"></span>
                  </label>
                  <label id="kp-ext-io-row-css" style="display:none;align-items:flex-start;gap:6px;cursor:pointer;">
                    <input type="checkbox" id="kp-ext-io-chk-css" style="margin-top:2px;" />
                    <span>
                      <span id="kp-ext-io-lbl-css"></span>
                      <span id="kp-ext-io-warn-css" style="display:block;font-size:11px;color:#d97706;margin-top:2px;"></span>
                    </span>
                  </label>
                  <label id="kp-ext-io-row-bridge" style="display:flex;align-items:center;gap:6px;cursor:pointer;">
                    <input type="checkbox" id="kp-ext-io-chk-bridge" checked />
                    <span id="kp-ext-io-lbl-bridge"></span>
                  </label>
                  <label id="kp-ext-io-row-port" style="display:none;align-items:center;gap:6px;cursor:pointer;">
                    <input type="checkbox" id="kp-ext-io-chk-port" />
                    <span id="kp-ext-io-lbl-port"></span>
                  </label>
                </div>
                <div id="kp-ext-io-preview-details" style="margin-top:8px;font-size:11px;color:var(--muted, #64748b);white-space:pre-line;"></div>
                <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:10px;">
                  <button type="button" class="kp-btn sm" id="kp-ext-io-cancel"><span data-kp-label="extSettingsIoCancel"></span></button>
                  <button type="button" class="kp-btn sm primary" id="kp-ext-io-apply"><span data-kp-label="extSettingsIoApply"></span></button>
                </div>
              </div>
              <div id="kp-ext-io-status" class="kp-setting-desc" style="display:none;margin:0;"></div>
            </div>
            <div id="kp-plus-updater-card" class="kp-setting-row" style="flex-direction:column;align-items:stretch;gap:10px;">
              <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;">
                <div style="flex:1;min-width:220px;">
                  <div class="kp-setting-title"><span data-kp-label="plusUpdaterTitle"></span></div>
                  <div class="kp-setting-desc"><span data-kp-label="plusUpdaterDesc"></span></div>
                </div>
                <select id="kp-plus-updater-mode" class="kp-select" style="width:auto;min-width:190px;" aria-label="KonoAsset+Plus Auto-Update">
                  <option value="Stable" data-kp-label="plusUpdaterChannelStable"></option>
                  <option value="PreRelease" data-kp-label="plusUpdaterChannelPreRelease"></option>
                  <option value="Disabled" data-kp-label="plusUpdaterChannelDisabled"></option>
                </select>
              </div>
              <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
                <button type="button" class="kp-btn sm secondary" id="kp-plus-updater-check"><span data-kp-label="plusUpdaterCheckNow"></span></button>
                <span id="kp-plus-updater-status" class="kp-setting-desc" style="display:none;margin:0;"></span>
              </div>
            </div>
          </div>
        </div>
        <div id="kp-pane-theme" class="kp-pane-body" style="padding:24px 48px;overflow-y:auto;max-width:760px;display:none;flex:1;">
          <div style="margin-bottom:18px;">
            <label class="kp-label"><span data-kp-label="preset"></span></label>
            <select id="kp-preset" class="kp-select"></select>
          </div>
          <div style="margin-bottom:18px;">
            <label class="kp-label"><span data-kp-label="background"></span></label>
            <input id="kp-bg-url" class="kp-input" placeholder="data:image/png;base64,..." />
            <div id="kp-bg-url-error" role="alert" style="display:none;margin-top:6px;font-size:12px;color:#dc2626;"></div>
          </div>
          <div style="display:flex;gap:16px;margin-bottom:18px;">
            <div style="flex:1;">
              <label class="kp-label"><span data-kp-label="opacity"></span> <span id="kp-op-val"></span></label>
              <input id="kp-bg-op" type="range" min="0" max="0.8" step="0.05" style="width:100%;" />
            </div>
            <div style="flex:1;">
              <label class="kp-label"><span data-kp-label="blur"></span> <span id="kp-blur-val"></span></label>
              <input id="kp-bg-blur" type="range" min="0" max="24" step="1" style="width:100%;" />
            </div>
          </div>
          <div style="margin-bottom:18px;">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
              <label class="kp-label" style="margin-bottom:0;"><span data-kp-label="css"></span></label>
              <button type="button" id="kp-css-reset" class="kp-btn sm">CSS ↺</button>
            </div>
            <textarea id="kp-custom-css" class="kp-textarea" rows="8" style="font-family:monospace;"></textarea>
          </div>
          <div style="display:flex;gap:10px;">
            <button class="kp-btn primary" id="kp-theme-save"><span data-kp-label="save"></span></button>
            <button class="kp-btn secondary" id="kp-theme-reset"><span data-kp-label="reset"></span></button>
          </div>
        </div>
        <div id="kp-pane-dashboard" style="flex:1;display:none;flex-direction:column;">
          <div id="kp-dashboard-offline-guide" style="display:flex;flex:1;align-items:center;justify-content:center;padding:32px;">
            <div class="kp-card" style="max-width:560px;width:100%;padding:24px 28px;display:flex;flex-direction:column;gap:14px;">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;">
                <div class="kp-card-title" style="font-size:16px;"><span data-kp-label="dashOfflineTitle"></span></div>
                <span class="kp-pill warn" data-kp-label="stopped"></span>
              </div>
              <p class="kp-setting-desc" style="margin:0;line-height:1.6;"><span data-kp-label="dashOfflineDesc"></span></p>
              <div style="display:flex;flex-direction:column;gap:8px;padding:12px 14px;border-radius:8px;border:1px solid var(--border,hsl(240 5.9% 90%));background:var(--muted,rgba(0,0,0,0.03));font-size:13px;line-height:1.6;">
                <div data-kp-label="dashOfflineStep1"></div>
                <div data-kp-label="dashOfflineStep2"></div>
                <div data-kp-label="dashOfflineStep3"></div>
              </div>
              <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:4px;">
                <button type="button" class="kp-btn primary" id="kp-dash-retry"><span data-kp-label="refresh"></span></button>
                <button type="button" class="kp-btn secondary" id="kp-dash-open-tutorial"><span data-kp-label="tutorial"></span></button>
              </div>
            </div>
          </div>
          <iframe id="kp-iframe" style="flex:1;display:none;border:none;width:100%;background:var(--background,#fff);"></iframe>
        </div>
      </div>
    `;
    document.body.appendChild(modalEl);
    const initialBridgePort = getBridgePort();
    modalEl.querySelector("#kp-status-msg").textContent = extensionText("checking");
    modalEl.querySelector("#kp-st-bridge").textContent = extensionText("pending");
    const portInput = modalEl.querySelector("#kp-bridge-port-input");
    portInput.min = String(MIN_BRIDGE_PORT);
    portInput.max = String(MAX_BRIDGE_PORT);
    portInput.value = String(initialBridgePort);
    const extHintEl = modalEl.querySelector("#kp-bridge-port-ext-hint");
    extHintEl.style.display = initialBridgePort !== DEFAULT_BRIDGE_PORT ? "block" : "none";
    extHintEl.textContent = extensionText("bridgePortExtSyncHint", { port: initialBridgePort });
    modalEl.querySelector("#kp-st-browser-ext").textContent = extensionText("pending");
    modalEl.querySelector("#kp-ext-dir-path").textContent = extensionText("browserExtPathLoading");
    modalEl.querySelector("#kp-st-theme").textContent = extensionText("unset");
    const presetSelectEl = modalEl.querySelector("#kp-preset");
    for (const k of Object.keys(PRESETS)) {
      const opt = document.createElement("option");
      opt.value = k;
      opt.textContent = presetLabel(k);
      presetSelectEl.appendChild(opt);
    }
  }
