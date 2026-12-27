  function installStyles() {
    const uiStyle = ensureStyleEl("kp-ui-base-style");
    uiStyle.textContent = `
      .kp-overlay {
        position: fixed; inset: 0; z-index: 2147483100;
        background: rgba(0,0,0,0.45); backdrop-filter: blur(4px);
        display: none; align-items: center; justify-content: center; padding: 18px;
        font-family: inherit;
      }
      .kp-overlay.open { display: flex; }
      .kp-drawer {
        background: var(--background, hsl(0 0% 100%)); color: var(--foreground, hsl(240 10% 3.9%));
        border: 1px solid var(--border, hsl(240 5.9% 90%));
        border-radius: 12px; width: min(1160px, 95vw); height: 90vh;
        display: flex; flex-direction: column; overflow: hidden;
        box-shadow: 0 24px 60px rgba(0,0,0,0.28);
      }
      .kp-header {
        display: flex; justify-content: space-between; align-items: center; gap: 12px;
        padding: 16px 24px; background: var(--background, hsl(0 0% 100%));
        border-bottom: 1px solid var(--border, hsl(240 5.9% 90%)); flex-wrap: wrap;
        flex-shrink: 0;
      }
      .kp-page-title {
        font-size: 20px; font-weight: 600; line-height: 1.3; letter-spacing: -0.01em;
        color: var(--foreground, hsl(240 10% 3.9%));
      }
      .kp-tabs {
        display: inline-flex; align-items: center; gap: 2px; flex-wrap: wrap;
        background: var(--muted, hsl(240 4.8% 95.9%));
        color: var(--muted-foreground, hsl(240 3.8% 46.1%));
        border-radius: var(--radius, 0.5rem);
        padding: 3px;
      }
      .kp-tab-btn {
        background: transparent;
        color: var(--muted-foreground, hsl(240 3.8% 46.1%));
        border: 1px solid transparent;
        border-radius: calc(var(--radius, 0.5rem) - 2px);
        height: 30px; padding: 0 12px; font-size: 13.5px; font-weight: 500;
        cursor: pointer; transition: background-color 0.15s, color 0.15s, box-shadow 0.15s;
        white-space: nowrap;
      }
      .kp-tab-btn:hover { color: var(--foreground, hsl(240 10% 3.9%)); }
      .kp-tab-btn.active {
        background: var(--background, hsl(0 0% 100%));
        color: var(--foreground, hsl(240 10% 3.9%));
        box-shadow: 0 1px 2px rgba(0,0,0,0.06);
      }
      .kp-btn {
        display: inline-flex; align-items: center; justify-content: center; gap: 6px;
        background: var(--background, hsl(0 0% 100%));
        color: var(--foreground, hsl(240 10% 3.9%));
        border: 1px solid var(--border, hsl(240 5.9% 90%));
        border-radius: calc(var(--radius, 0.5rem) - 2px);
        height: 36px; padding: 0 16px; font-size: 14px; font-weight: 500;
        cursor: pointer; white-space: nowrap;
        box-shadow: 0 1px 2px rgba(0,0,0,0.04);
        transition: background-color 0.15s, color 0.15s, opacity 0.15s, border-color 0.15s;
      }
      .kp-btn:hover:not(:disabled) {
        background: var(--accent, hsl(240 4.8% 95.9%));
        color: var(--accent-foreground, hsl(240 5.9% 10%));
      }
      .kp-btn:disabled { opacity: 0.5; pointer-events: none; }
      .kp-btn.primary {
        background: var(--kap-plugin-accent, var(--primary, hsl(346.8 71% 60%)));
        border-color: transparent;
        color: var(--kap-plugin-text, var(--primary-foreground, hsl(355.7 100% 97.3%)));
      }
      .kp-btn.primary:hover:not(:disabled) {
        background: var(--kap-plugin-accent, var(--primary, hsl(346.8 71% 60%)));
        color: var(--kap-plugin-text, var(--primary-foreground, hsl(355.7 100% 97.3%)));
        opacity: 0.9;
      }
      .kp-btn.secondary {
        background: var(--secondary, hsl(240 4.8% 95.9%));
        color: var(--secondary-foreground, hsl(240 5.9% 10%));
        border-color: transparent;
      }
      .kp-btn.secondary:hover:not(:disabled) {
        background: var(--secondary, hsl(240 4.8% 95.9%));
        opacity: 0.85;
      }
      .kp-btn.ghost {
        background: transparent; border-color: transparent; box-shadow: none;
        padding: 0 10px;
      }
      .kp-btn.sm {
        height: 32px; padding: 0 12px; font-size: 13px;
      }
      .kp-btn.destructive-outline:hover:not(:disabled) {
        border-color: var(--destructive, hsl(0 84.2% 60.2%));
        color: var(--destructive, hsl(0 84.2% 60.2%));
        background: transparent;
      }
      .kp-separator {
        height: 1px; width: 100%; background: var(--border, hsl(240 5.9% 90%));
        flex-shrink: 0;
      }
      .kp-settings-stack {
        display: flex; flex-direction: column; gap: 28px;
      }
      .kp-setting-row {
        display: flex; flex-direction: row; justify-content: space-between; align-items: center; gap: 32px;
        width: 100%;
      }
      .kp-setting-row > div:first-child { min-width: 0; flex: 1; }
      .kp-setting-title {
        font-size: 18px; font-weight: 500; line-height: 1.4;
        color: var(--foreground, hsl(240 10% 3.9%));
        display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
      }
      .kp-setting-desc {
        font-size: 14px; line-height: 1.5;
        color: var(--muted-foreground, hsl(240 3.8% 46.1%));
        margin-top: 4px;
      }
      .kp-pill, .kp-badge {
        display: inline-flex; align-items: center; justify-content: center;
        padding: 2px 8px; border-radius: calc(var(--radius, 0.5rem) - 2px);
        font-size: 12px; font-weight: 500; line-height: 1.3; white-space: nowrap;
        border: 1px solid transparent;
      }
      .kp-pill.ok {
        background: var(--secondary, hsl(240 4.8% 95.9%));
        color: #15803d;
        border-color: rgba(21, 128, 61, 0.25);
      }
      .dark .kp-pill.ok { color: #4ade80; border-color: rgba(74, 222, 128, 0.28); }
      .kp-pill.warn {
        background: var(--secondary, hsl(240 4.8% 95.9%));
        color: #b45309;
        border-color: rgba(180, 83, 9, 0.28);
      }
      .dark .kp-pill.warn { color: #fbbf24; border-color: rgba(251, 191, 36, 0.3); }
      .kp-pill.muted, .kp-badge.secondary {
        background: var(--secondary, hsl(240 4.8% 95.9%));
        color: var(--secondary-foreground, hsl(240 5.9% 10%));
      }
      .kp-badge.outline {
        background: transparent;
        color: var(--foreground, hsl(240 10% 3.9%));
        border-color: var(--border, hsl(240 5.9% 90%));
      }
      .kp-badge.medium-risk {
        border-color: rgba(217, 119, 6, 0.45);
        color: #b45309;
        cursor: help;
      }
      .dark .kp-badge.medium-risk { color: #fbbf24; border-color: rgba(251, 191, 36, 0.4); }
      .kp-provenance-warn { color: #b45309; font-size: 11.5px; }
      .dark .kp-provenance-warn { color: #fbbf24; }
      .kp-badge.secondary { cursor: help; }
      .kp-badge.destructive {
        background: var(--destructive, hsl(0 84.2% 60.2%));
        color: var(--destructive-foreground, hsl(0 0% 98%));
      }
      .kp-card {
        background: var(--card, var(--background, hsl(0 0% 100%)));
        color: var(--card-foreground, var(--foreground, hsl(240 10% 3.9%)));
        border: 1px solid var(--border, hsl(240 5.9% 90%));
        border-radius: 12px;
        padding: 16px 20px;
        margin-bottom: 12px;
        display: flex; flex-direction: column; gap: 10px;
        box-shadow: 0 1px 2px rgba(0,0,0,0.04);
      }
      .kp-card-top {
        display: flex; justify-content: space-between; align-items: flex-start; gap: 16px;
      }
      .kp-card-title {
        font-size: 16px; font-weight: 600; line-height: 1.3;
        color: var(--card-foreground, var(--foreground, hsl(240 10% 3.9%)));
      }
      .kp-collapsible-section {
        border: 1px solid var(--border, hsl(240 5.9% 90%));
        border-radius: 12px;
        background: var(--card, var(--background, hsl(0 0% 100%)));
        margin-top: 12px;
        overflow: hidden;
      }
      .kp-collapsible-summary {
        list-style: none;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 12px 18px;
        cursor: pointer;
        user-select: none;
        font-size: 14px;
        font-weight: 600;
        color: var(--card-foreground, var(--foreground, hsl(240 10% 3.9%)));
      }
      .kp-collapsible-summary::-webkit-details-marker { display: none; }
      .kp-collapsible-summary:hover {
        background: var(--accent, rgba(0,0,0,0.03));
      }
      .kp-collapsible-summary-left {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
        min-width: 0;
      }
      .kp-collapsible-chevron {
        display: inline-block;
        font-size: 11px;
        color: var(--muted-foreground, hsl(240 3.8% 46.1%));
        transition: transform 0.15s ease;
      }
      .kp-collapsible-section[open] > .kp-collapsible-summary .kp-collapsible-chevron {
        transform: rotate(90deg);
      }
      .kp-collapsible-body {
        padding: 0 16px 16px 16px;
        display: flex;
        flex-direction: column;
        gap: 12px;
        border-top: 1px solid var(--border, hsl(240 5.9% 90%));
        padding-top: 14px;
      }
      .kp-collapsible-body > .kp-card {
        margin-bottom: 0;
      }
      .kp-plugin-icon-fallback {
        width: 36px; height: 36px; border-radius: 8px; flex-shrink: 0;
        display: flex; align-items: center; justify-content: center;
        background: var(--secondary, hsl(240 4.8% 95.9%));
        color: var(--muted-foreground, hsl(240 3.8% 46.1%));
      }
      .kp-switch {
        position: relative; display: inline-flex; align-items: center;
        width: 32px; height: 18.4px; flex-shrink: 0;
      }
      .kp-switch input { opacity: 0; width: 0; height: 0; position: absolute; }
      .kp-slider {
        position: absolute; cursor: pointer; inset: 0; border-radius: 9999px;
        background: var(--input, hsl(240 5.9% 90%));
        transition: background-color 0.15s;
        box-shadow: inset 0 0 0 1px transparent;
      }
      .kp-slider:before {
        content: ""; position: absolute; height: 16px; width: 16px; left: 1.2px; top: 1.2px;
        background: var(--background, #ffffff); border-radius: 50%;
        transition: transform 0.15s; box-shadow: 0 1px 2px rgba(0,0,0,0.18);
      }
      .dark .kp-slider:before { background: var(--foreground, #f5f5f5); }
      .kp-switch input:checked + .kp-slider {
        background: var(--kap-plugin-accent, var(--primary, hsl(346.8 71% 60%)));
      }
      .kp-switch input:checked + .kp-slider:before {
        transform: translateX(13.6px);
        background: var(--kap-plugin-text, var(--primary-foreground, #ffffff));
      }
      .kp-switch input:disabled + .kp-slider { opacity: 0.5; cursor: not-allowed; }
      .kp-input, .kp-select, .kp-textarea {
        background: var(--background, hsl(0 0% 100%));
        color: var(--foreground, hsl(240 10% 3.9%));
        border: 1px solid var(--input, var(--border, hsl(240 5.9% 90%)));
        border-radius: calc(var(--radius, 0.5rem) - 2px);
        padding: 8px 12px; font-size: 14px; width: 100%; box-sizing: border-box;
        box-shadow: 0 1px 2px rgba(0,0,0,0.04);
      }
      .kp-input, .kp-select { height: 36px; padding-top: 0; padding-bottom: 0; }
      .kp-label {
        font-size: 14px; color: var(--foreground, hsl(240 10% 3.9%));
        margin-bottom: 6px; display: block; font-weight: 500;
      }
      .kp-overlay.kp-embedded {
        position: fixed;
        top: 0;
        right: 0;
        bottom: 0;
        left: var(--kp-sidebar-width, 256px);
        padding: 0;
        background: var(--background, hsl(0 0% 100%));
        backdrop-filter: none;
        z-index: 40;
        align-items: stretch;
        justify-content: stretch;
      }
      .kp-overlay.kp-embedded .kp-drawer {
        width: 100%;
        height: 100%;
        border-radius: 0;
        border: none;
        box-shadow: none;
        background: var(--background, hsl(0 0% 100%));
      }
      .kp-overlay.kp-embedded .kp-header {
        padding: 32px 48px 16px;
        border-bottom: none;
        background: var(--background, hsl(0 0% 100%));
      }
      .kp-overlay.kp-embedded .kp-header-divider {
        margin: 0 48px;
        width: auto;
      }
      .kp-overlay.kp-embedded .kp-pane-body {
        padding: 24px 48px 36px !important;
      }
      .kp-overlay.kp-embedded .kp-modal-only-close {
        display: none;
      }
      body.kp-plus-tab-active [data-preference-tab] {
        background-color: var(--secondary, hsl(240 4.8% 95.9%)) !important;
        color: var(--secondary-foreground, hsl(240 5.9% 10%)) !important;
      }
      #kp-settings-nav-btn.kp-nav-active,
      #kp-plugins-nav-btn.kp-nav-active {
        background-color: var(--kap-plugin-accent, var(--primary, hsl(346.8 71% 60%))) !important;
        color: var(--kap-plugin-text, var(--primary-foreground, hsl(355.7 100% 97.3%))) !important;
      }
      :is([data-slot="sidebar"], [data-sidebar="sidebar"]):has(#kp-sidebar-plugins-section) [data-sidebar="content"] {
        overflow: hidden;
      }
      :is([data-slot="sidebar"], [data-sidebar="sidebar"]):has(#kp-sidebar-plugins-section) [data-sidebar="group"] {
        height: 100%;
        min-height: 0;
        display: flex;
        flex-direction: column;
      }
      :is([data-slot="sidebar"], [data-sidebar="sidebar"]):has(#kp-sidebar-plugins-section) [data-sidebar="group-content"] {
        flex-shrink: 0;
      }
      .kp-sidebar-plugins-section {
        display: flex;
        flex-direction: column;
        flex: 1 1 0;
        gap: 4px;
        padding: 4px 8px 0;
        margin-top: 2px;
        min-height: 120px;
        overflow: hidden;
      }
      .kp-sidebar-plugins-heading {
        font-size: 12px;
        font-weight: 500;
        color: var(--muted-foreground, hsl(240 3.8% 46.1%));
        padding: 6px 8px 2px;
        border-top: 1px solid var(--sidebar-border, var(--border, hsl(240 5.9% 90%)));
        user-select: none;
        flex-shrink: 0;
      }
      .kp-sidebar-plugins-list {
        display: flex;
        flex-direction: column;
        flex: 1 1 0;
        gap: 6px;
        min-height: 0;
        overflow-y: auto;
        padding: 2px 2px 6px 0;
        scrollbar-width: thin;
      }
      .kp-sidebar-plugins-list::-webkit-scrollbar { width: 5px; }
      .kp-sidebar-plugins-list::-webkit-scrollbar-thumb {
        background: var(--border, rgba(148,163,184,0.45));
        border-radius: 999px;
      }
      .kp-sidebar-plugin-item {
        display: flex;
        align-items: center;
        height: 36px;
        min-height: 36px;
        border-radius: 9999px;
        background: var(--secondary, hsl(240 4.8% 95.9%));
        color: var(--secondary-foreground, hsl(240 5.9% 10%));
        padding: 0 8px 0 12px;
        transition: background-color 0.15s, color 0.15s, opacity 0.15s, box-shadow 0.15s;
        position: relative;
        box-shadow: 0 1px 2px rgba(0,0,0,0.04);
      }
      .kp-sidebar-plugin-item:hover { opacity: 0.88; }
      .kp-sidebar-plugin-item.kp-nav-active {
        background: var(--kap-plugin-accent, var(--primary, hsl(346.8 71% 60%)));
        color: var(--kap-plugin-text, var(--primary-foreground, hsl(355.7 100% 97.3%)));
      }
      .kp-sidebar-plugin-item.kp-nav-active:hover { opacity: 0.92; }
      .kp-sidebar-plugin-item.kp-dragging { opacity: 0.45; }
      .kp-sidebar-plugin-item.kp-drop-before { box-shadow: inset 0 2px 0 0 var(--primary, hsl(346.8 71% 60%)); }
      .kp-sidebar-plugin-item.kp-drop-after { box-shadow: inset 0 -2px 0 0 var(--primary, hsl(346.8 71% 60%)); }
      .kp-sidebar-plugin-btn {
        flex: 1;
        min-width: 0;
        height: 100%;
        display: flex;
        align-items: center;
        justify-content: flex-start;
        gap: 8px;
        background: transparent;
        color: inherit;
        border: none;
        padding: 0;
        font-size: 14px;
        font-weight: 500;
        cursor: pointer;
        text-align: left;
      }
      .kp-sidebar-plugin-icon {
        width: 16px;
        height: 16px;
        border-radius: 4px;
        object-fit: cover;
        flex-shrink: 0;
      }
      .kp-sidebar-plugin-svg {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 16px;
        height: 16px;
        flex-shrink: 0;
      }
      .kp-sidebar-plugin-label {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .kp-sidebar-plugin-moves {
        display: flex;
        gap: 2px;
        flex-shrink: 0;
        opacity: 0;
        transition: opacity 0.15s;
      }
      .kp-sidebar-plugin-item:hover .kp-sidebar-plugin-moves,
      .kp-sidebar-plugin-item:focus-within .kp-sidebar-plugin-moves {
        opacity: 1;
      }
      .kp-move-btn {
        width: 20px;
        height: 20px;
        border-radius: 9999px;
        border: none;
        background: rgba(127,127,127,0.16);
        color: inherit;
        font-size: 11px;
        line-height: 1;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        padding: 0;
      }
      .kp-move-btn:hover:not(:disabled) { background: rgba(127,127,127,0.28); }
      .kp-move-btn:disabled { opacity: 0.3; cursor: default; }
      #kp-plugin-frames-layer {
        flex: 1;
        min-height: 420px;
        display: none;
        flex-direction: column;
        border: 1px solid var(--border, hsl(240 5.9% 90%));
        border-radius: 12px;
        overflow: hidden;
        background: var(--card, var(--background, hsl(0 0% 100%)));
        box-shadow: 0 1px 2px rgba(0,0,0,0.04);
      }
    `;
  }
