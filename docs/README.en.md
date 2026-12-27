# KonoAsset+Plus & KonoAsset-Ext (`v0.2.0`)

[日本語](../README.md) | **English** | [한국어](README.ko.md) | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md)

An unofficial, **non-destructive** extension and enhanced fork for [KonoAsset](https://github.com/siloneco/KonoAsset) (MIT License).  
Without altering the upstream KonoAsset app, its settings, or its `metadata/*.json` (v3) data format, this project adds Asset Boxes, version-independent Discord share codes, a local HTTP bridge, a Chrome/Edge extension, a built-in MCP hub & REST API, and a plugin framework.

> **📘 Full Setup & Configuration Guide**  
> For step-by-step instructions covering first-run setup, sharing/copying libraries with upstream KonoAsset, browser extension & API tokens, Box sharing, R-18 Safe Mode, external AI (MCP) connections, full migration backups, and troubleshooting, see **[Setup & Configuration Guide (English)](SETUP_GUIDE.en.md)**.

---

## Release Notes & Notice (`v0.2.0`)

- Always **create a separate backup** of your upstream KonoAsset folder before sharing or testing with real data.
- **Recommended for daily use**: **Upstream KonoAsset + docked `KonoAsset-Ext` (Addon ZIP)**. The bundled modified desktop app (**NSIS installer** for `KonoAsset+Plus`) is positioned for **testing and evaluation environments**.
- On Windows, the bundled single binary **`KonoAsset-Bridge.exe` (Rust)** runs **without installing Python**. *(Python 3 is required only if you use Python-based native plugins.)*
- If you share a library folder with upstream KonoAsset during testing, **never run or edit upstream KonoAsset and KonoAsset+Plus at the same time**.
- This is an unofficial fork/extension unaffiliated with the upstream KonoAsset developer. Code is licensed under the MIT License ([`LICENSE`](../LICENSE), [`KonoAsset-Plus/LICENSE`](../KonoAsset-Plus/LICENSE)), and the app icon is licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) ([`LICENSE (icon)`](../LICENSE%20(icon))).

---

## Requirements & Prerequisites

| Requirement | Status | Details |
|---|---|---|
| **OS** | **Required** | Windows 10 / 11 (64-bit) — *macOS / Linux support planned for `v0.3.0+`* |
| **Upstream KonoAsset** | **Required (Standard Mode)** | The recommended **docked mode (Addon ZIP / `KonoAsset-Ext`)** attaches alongside official upstream KonoAsset. Only the test-oriented **NSIS installer** bundles the modified app executable for standalone testing |
| **Python 3 (3.9+ recommended)** | **Optional (Python native plugins only)** | Windows distributions bundle the standalone **`KonoAsset-Bridge.exe`**, so **no Python installation is required**. Python 3 is only needed for Python-based native plugins (`runner: "python"`), running from source during development, or compatibility tests (standard library only — no `pip` packages) |
| **Chrome / Edge** | Optional | Required only if you use the browser extension for BOOTH / VTYLE auto-import |
| **WebView2 Runtime** | Required for Test App Only | Microsoft Edge WebView2 Runtime (needed only for the test `KonoAsset+Plus` desktop app; pre-installed on Windows 11) |
| **Backup** | **Strongly Recommended** | Always back up your upstream KonoAsset folder to another location before sharing data |

> **Notes**
> - **Local port**: `KonoAsset-Ext` listens locally on `127.0.0.1:18321` only (not exposed externally).
> - **Windows SmartScreen**: Because Windows Authenticode code signing is not applied, Windows may show a SmartScreen warning on first launch. Verify the file against `SHA256SUMS.txt` on GitHub Releases and choose **More info → Run anyway**.

---

## Feature Tour (Screenshots)

> *All screenshots below were captured with synthetic dummy data.*

### 1. Asset Boxes & One-Click R-18 Controls
Preserve the clean upstream Top view while managing custom Boxes, bulk assignment, separate R-18 Boxes, and one-click R-18 hiding from the corner popover.

![KonoAsset+Plus Top View with Box & R-18 Popover](images/01_top_boxes.png)

### 2. Version-Independent Discord Share Codes (`KAPB:...`)
Export serverless share codes and BOOTH URL lists (**no asset files are included**). Recipients automatically match owned assets while keeping unowned items as a handy URL list.

![Box Share Modal with Discord Share Code](images/02_box_share_discord.png)

### 3. 9 Official Bundled Plugins & Built-in MCP Hub
Includes 9 sandboxed official plugins plus a built-in MCP Hub & REST API (`/api/v1/*`) for Claude Desktop, Cursor, or local LLMs, protected by **Safe Mode (ON by default)** and a **one-click Emergency Kill Switch**.

![Plugins & Built-in MCP Hub Settings](images/03_plugins_mcp.png)

### 4. KonoAsset-Ext Web Dashboard
Manage BOOTH/VTYLE auto-import, browser download history import, duplicate scanning, outfit credits, **`F9` global hotkey switching between Unity and KonoAsset+Plus**, and full migration bundles from `http://127.0.0.1:18321`.

![KonoAsset-Ext Web Dashboard](images/04_ext_dashboard.png)

---

## Key Features

### 1. Asset Boxes & Version-Independent Discord Share Codes
- Create, switch, and reorder custom Boxes (collections) directly from the bottom status bar while preserving the familiar upstream Top view layout.
- Add or remove assets from Boxes in one click via the quick button on each asset card.
- **Serverless, local-only compressed share codes (`KAPB:...`)** and `.konoasset-box.json` export/import. Paste a single line into Discord to share a Box — no external server or link rot. The forward/backward-compatible parser absorbs version differences and even plain BOOTH URL lists.

### 2. R-18 / Sensitive Controls & AI Safe Mode
- Manage R-18 flags per Box and per asset, with one-click filtering on the main view (All / Hide R-18 / R-18 Only).
- **Safe Mode (ON by default)** for external AI (MCP / REST API) automatically blocks R-18 assets and AI-hidden Boxes, and scrubs local filesystem paths before returning results.

### 3. Built-in MCP Hub & External REST API (`/mcp`, `/api/v1/*`)
- Connect external AI clients (Claude Desktop, Cursor, local LLMs, etc.) to search assets, find avatar-compatible outfits, generate outfit credits, and inspect library statistics.
- Includes dual Bearer tokens (Standard Safe token vs. Local LLM full-access token), explicit write-permission toggle, CORS allowlist, audit log viewer, and a **one-click Emergency Kill Switch**.

### 4. KonoAsset-Ext (Local Bridge, Web Dashboard & Browser Extension)
- **BOOTH / VTYLE Auto-Import**: Captures owned items (purchased / library / gifts) by default while ignoring unpurchased browse pages, plus batch import from Chrome/Edge download history.
- **Organization & Maintenance**: Rule-based auto-categorization, shared base-body compatibility expansion, SHA-256 duplicate finder, watched folder queue, and versioned metadata backups with partial/full restore.
- **VRChat / Unity Workflow**: Outfit management & credit generator, Unity transfer via `KonoAsset_Inbox`, and a **Windows global hotkey (default `F9`) to toggle instantly between Unity and KonoAsset+Plus**.
- **Full Migration Bundle**: Export Boxes, outfits, licenses, tag rules, and plugin settings into a single portable bundle and restore on another PC with preview.

### 5. Plugin System & 5-Language Support
- Sandboxed plugin system (ZIP/folder install, bundled theme pack, permission badges, and keep/remove data on uninstall).
- Full 5-language UI (**Japanese / English / Korean / Simplified Chinese / Traditional Chinese**). Plus translations work offline even when the local bridge is stopped.

---

## Deployment Modes & Choosing a Package

| Mode / Package | Role | Overview |
|---|---|---|
| **A. Docked with Upstream** (`KonoAsset-Ext` / **Addon ZIP**) | **Recommended (Daily Use)** | Keeps official upstream KonoAsset and its data untouched while docking `KonoAsset-Ext` (local bridge, Web Dashboard, Chrome/Edge extension, MCP, plugins) alongside it. Tracks upstream updates safely without modifying the app |
| **B. Bundled Modified App** (`KonoAsset+Plus` / **NSIS Installer**) | **Testing / Evaluation Only** | Test-environment build for trying UI-level features (Top-view Box bar, one-click R-18 filter, themes, etc.). Runs under a separate App ID (`dev.konoassets.plus.app`); use **Copy for Plus** or an isolated test folder to protect live data |

---

## Quick Start (Windows)

### 1. Launch Standard Mode (Upstream KonoAsset + Docked Extension)
- Keep using official upstream KonoAsset as usual and launch only the companion bridge:
  - Normal bridge (live library): `KonoAsset-Ext/Start_Windows.bat` (port `18321`, Dashboard `http://127.0.0.1:18321`)
  - Isolated test sandbox (never touches live data): `KonoAsset-Ext/Start_Windows_Test.bat` (port `18322`)

### 2. Connect the Chrome / Edge Extension
1. Open `chrome://extensions` (or `edge://extensions`) and enable **Developer mode**.
2. Click **Load unpacked** and select `KonoAsset-Ext/extension`.
3. Open the Dashboard (`http://127.0.0.1:18321`), copy the **API Token** in Settings, and paste it into the extension's API Token field.
4. Illustrated offline guide: [`docs/extension-setup-guide.html`](extension-setup-guide.html) (5 languages).

### 3. Launch Test / Evaluation Build (NSIS Installer `KonoAsset+Plus`)
- Bundled test app + bridge: `Start_KonoAsset_Plus.bat` (use `Start_KonoAsset_Plus.bat --no-ext` to disable the bridge)
- Dev launch from source: `Start_KonoAsset_Dev.bat`

### 4. Build & Run Tests (Developers)
```powershell
# Desktop app dev / production build
cd KonoAsset-Plus
pnpm install
pnpm tauri dev
# pnpm tauri build

# Extension & workflow verification tests (Python unittest)
cd ..\KonoAsset-Ext
python -m unittest discover -s tests -v

# Rust bridge unit & compatibility tests
cd rust-bridge
cargo test --locked
```

---

## Documentation

| Document | Description |
|---|---|
| **[Release Notes (`v0.2.0`, 5 Languages)](RELEASE_NOTES_v0.2.md)** | User & developer changelog from `v0.1`, v0.1 beta withdrawal notice, and `v0.3+` macOS/Linux roadmap |
| **[Setup & Configuration Guide (English)](SETUP_GUIDE.en.md)** | First-run setup, library coexistence, browser extension, Box sharing, R-18, MCP/AI, migration, FAQ |
| [`docs/compatibility.md`](compatibility.md) | Upstream compatibility, library UUIDs, legacy migration, and upgrade checklist (Japanese) |
| [`docs/extension-setup-guide.html`](extension-setup-guide.html) | Illustrated Chrome/Edge extension setup guide (5 languages, offline) |
| [`docs/plugin-mcp-hybrid-design.md`](plugin-mcp-hybrid-design.md) | Hybrid plugin & built-in MCP hub architecture (Japanese) |
| [`FILE_MAP.md`](../FILE_MAP.md) | Complete source file map, HTTP API table, MCP tools, and Rust crate index |
| [`KonoAsset-Ext/sample_plugins/AI_PLUGIN_DEV_GUIDE.md`](../KonoAsset-Ext/sample_plugins/AI_PLUGIN_DEV_GUIDE.md) | Single-page specification for plugin authors and AI assistants |

---

## Notes

- `KonoAsset-Ext/Start_KonoAsset_Ext.bat` is intended for WSL development environments. On Windows, use `Start_KonoAsset_Plus.bat` or `KonoAsset-Ext/Start_Windows.bat`.
- Runtime files (`plugin_data/`, `plugin_data_test/`, `test_konoasset_data/`, `*.sqlite3`) are excluded via `.gitignore`. Never share your `config.json` or API tokens publicly.

---

## Redistribution, Modification Policy & License

- **Free to Redistribute & Modify**: **You are free to redistribute, modify, fork, and republish this project without prior permission, as long as you do not infringe upon or interfere with the rights, licenses, or terms of other rights holders** (upstream KonoAsset, icon creators, VRChat asset creators, and platforms).
  - When redistributing or modifying, please keep:
    1. The bundled **`LICENSE` (MIT License)**
    2. **`LICENSE (icon)` (CC BY 4.0)** with attribution and modification notice if you use/adapt the bundled icon
    3. Clear unofficial fork labeling so users do not mistake it for official KonoAsset or contact the upstream author
- **Code**: [MIT License](../LICENSE) (Original [KonoAsset](https://github.com/siloneco/KonoAsset) Copyright (c) 2025 siloneco and other contributors / KonoAsset+Plus & KonoAsset-Ext Copyright (c) 2026 contributors).
- **App Icon**: [Creative Commons Attribution 4.0 International (CC BY 4.0)](https://creativecommons.org/licenses/by/4.0/) (see [`LICENSE (icon)`](../LICENSE%20(icon))).
  - Original creators: Copyright (c) 2025 Jan_kumaVRC, siloneco, Raifa21, pukorufu and other contributors (source: [siloneco/KonoAsset](https://github.com/siloneco/KonoAsset)).
  - Modifications: Adapted from the original KonoAsset icon with a blue gradient color scheme and an added "+" badge in the top-right corner.
  - This unofficial fork and adapted icon are not endorsed by or affiliated with the original creators or upstream KonoAsset.
