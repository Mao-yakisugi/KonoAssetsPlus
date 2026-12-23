# KonoAsset+Plus & KonoAsset-Ext Setup & Configuration Guide (English)

[日本語](SETUP_GUIDE.ja.md) | **English** | [한국어](SETUP_GUIDE.ko.md) | [简体中文](SETUP_GUIDE.zh-CN.md) | [繁體中文](SETUP_GUIDE.zh-TW.md)  
[← Back to README](README.en.md)

This guide walks you through initial setup, upstream KonoAsset coexistence, browser extension pairing, Box sharing, R-18 Safe Mode, external AI (MCP) integration, migration backups, and troubleshooting.

---

## 1. Requirements & Preparation

- **OS**: Windows 10 / 11 (64-bit)
- **Python**: Not required (Windows distributions bundle the standalone `KonoAsset-Bridge.exe` binary and run without Python. Python 3.x is only needed for Python-based native plugins or running from source during development)
- **Browser Extension**: Google Chrome or Microsoft Edge (Manifest V3)
- **Backup First (Important)**: Before sharing or testing with your existing upstream KonoAsset data, copy your entire upstream library folder to a separate backup location.

### Local Ports Used
| Purpose | Port / URL | Notes |
|---|---|---|
| Production Bridge & Web Dashboard | `http://127.0.0.1:18321` | Used by KonoAsset+Plus, browser extension, and MCP/REST clients |
| Isolated Test Sandbox | `http://127.0.0.1:18322` | Used only by `Start_Windows_Test.bat`; never touches live data |

---

## 2. First Launch & Library Storage Selection

### Choosing a Launcher
- **Normal Launch (App + Bridge)**: `Start_KonoAsset_Plus.bat`
- **Launch App Without Extension/Bridge**: `Start_KonoAsset_Plus.bat --no-ext`
- **Development Launch from Source**: `Start_KonoAsset_Dev.bat`
- **Extension Only (Keep Upstream KonoAsset)**: `KonoAsset-Ext/Start_Windows.bat`

### Handling Existing Upstream KonoAsset Data
On first launch, if an upstream KonoAsset library is detected, you will be asked how to proceed:

1. **Copy for Plus (Recommended / Safest)**
   - Copies your library into the default `%USERPROFILE%\Documents\KonoAssetPlus` folder so you can test and use Plus independently without touching upstream files.
2. **Share with Upstream**
   - Reads and writes your existing upstream folder directly. Edits appear in both apps.
   - ⚠️ **Critical Rule**: When sharing a library, **never run or edit upstream KonoAsset and KonoAsset+Plus at the same time**.
3. **Cancel**
   - Exits without changing any files or settings.

> **Moving your library folder later**: Plus-only libraries contain a `.konoasset-plus.uuid` identifier file. Always move the entire folder including this file, and never copy the UUID file alone into another library.

---

## 3. Language Settings (5 Languages & Offline Support)

Supported languages: **Japanese / English / Korean / Simplified Chinese / Traditional Chinese**

1. **Desktop App (KonoAsset+Plus)**: Choose your language during Initial Setup or under **Preferences → General → Language** (includes Korean and Traditional Chinese).
2. **Extension UI**: Under **Preferences → Extension → Display Language**, select any language or choose **Follow App** to sync automatically.
3. Plus translations continue to work offline even when the local bridge is stopped.

---

## 4. Chrome / Edge Extension & API Token Setup

An illustrated offline guide is also available: [`extension-setup-guide.html`](extension-setup-guide.html) (5 languages).

1. Start `Start_KonoAsset_Plus.bat` or `KonoAsset-Ext/Start_Windows.bat`.
2. Open `chrome://extensions` (or `edge://extensions`) and toggle **Developer mode** ON.
3. Click **Load unpacked** and select `KonoAsset-Ext/extension`.
4. Open the Web Dashboard (`http://127.0.0.1:18321`), go to **Settings**, and copy the **API Token**.
5. Paste the token into the extension's **API Token** input field and click outside the field to save (verify the status turns green/connected).

### Main Capture Features
- **BOOTH / VTYLE Capture**: Captures owned items (purchased / library / gifts) by default and skips unpurchased browse pages.
- **Browser Download History Import**: Use the Dashboard's **Downloads** tab to scan Chrome/Edge download history and batch-import BOOTH/VTYLE archives (with original file archiving & Undo).

---

## 5. Asset Boxes & Discord Short Share Codes

Boxes are integrated into the bottom status bar without altering the upstream Top view layout.

### Creating & Assigning Boxes
1. Click the **Box button** on the bottom-right status bar to open the Box popover.
2. Create a Box with a name (plus optional color, R-18 flag, and Hide-from-AI flag).
3. Click the **Quick Box button** on any asset card to add or remove it in one click.

### Sharing a Box on Discord (Serverless & Version-Independent)
1. Select the Box in the popover and click **Copy Share Code**.
2. A single compressed line (`KAPB:...`) is copied to your clipboard — paste it directly into Discord. No external server is used, so codes never expire.
3. You can also export a `.konoasset-box.json` file if you prefer file attachments.

### Importing a Received Box
1. Open **Import** in the Box popover.
2. Paste or load any of the following formats — the parser auto-detects and normalizes them across versions:
   - Short share code (`KAPB:...`)
   - Legacy or newer share JSON (`.konoasset-box.json`)
   - Plain list of BOOTH item URLs (e.g., one URL per line)
3. Already-owned assets in your library are linked automatically, and missing BOOTH URLs are listed for review.

---

## 6. R-18 / Sensitive Filtering

- **Main View Filter**: Switch between **All / Hide R-18 / R-18 Only** in one click from the Box popover/filter controls.
- **Per-Box Protection**: Mark sensitive Boxes as **R-18** and/or **Hide from AI**.
- **Streaming & Screen Sharing**: Toggle **Hide R-18** before sharing your screen to immediately conceal sensitive assets and Boxes.

---

## 7. Built-in MCP Hub & External REST API (AI Integration)

Connect Claude Desktop, Cursor, or local LLMs locally to search and manage your library. Configure everything in **Preferences → Plugin Manager → MCP & External REST API**.

### Endpoints & Dual-Token Security
| Endpoint | Protocol | Purpose |
|---|---|---|
| `POST http://127.0.0.1:18321/mcp` | Streamable HTTP MCP (JSON-RPC 2.0) | External MCP clients (8 tools exposed) |
| `GET/POST http://127.0.0.1:18321/api/v1/*` | REST API (OpenAPI JSON included) | Scripts & custom integrations |

Pass the token via `Authorization: Bearer <token>`.

1. **Standard Safe Token (Recommended for Cloud AI — Default)**
   - Enforces **Safe Mode**: blocks R-18 assets and AI-hidden Boxes, and automatically scrubs local filesystem paths.
2. **Local LLM Full-Access Token (Optional — Requires Explicit Confirmation)**
   - Enable only if you want an offline/local LLM to query the full library.
3. **Write Permission Toggle (OFF by Default)**
   - Read-only by default. Enable write access only if you allow AI clients to trigger download imports (`konoasset.import_downloads` / `POST /api/v1/downloads/import`).
4. **Audit Log & Emergency Kill Switch**
   - Review every external request in the **Audit Log**, or click **Emergency Stop** to immediately block all external MCP/REST traffic.

---

## 8. Plugins, Custom Themes & Unity Hotkey

### Plugins & Themes
- **Install**: Open **Preferences → Plugin Manager** and drop or select a plugin ZIP/folder (or install the bundled theme pack in one click).
- **Sandboxing**: Plugin DOM and CSS run inside isolated iframes with clear permission badges.
- **Uninstall**: Choose whether to keep or remove plugin settings/storage when uninstalling.
- **Broken Custom CSS Recovery**: Click **`CSS ↺`** in **Preferences → Extension** to reset custom CSS (in dev mode, appending `?resetcss` to the URL also resets it).

### Unity ⇔ KonoAsset+Plus Global Hotkey
- Enable **Unity Hotkey** in **Preferences → Extension** to toggle instantly between Unity Editor and KonoAsset+Plus with a single key press (default: **`F9`**, customizable).

---

## 9. Full Migration Backup & Restore

Use this when moving to a new PC or before a major upgrade.

1. **Export**: Open **Preferences → Extension → Migration Backup** and click **Export**. Boxes, outfits, licenses, extended metadata, tag rules, and plugin settings are packed into one JSON bundle.
2. **Preview & Restore**: On the target PC, load the bundle, inspect counts in **Preview**, and choose **Merge** or **Overwrite**.
3. **Metadata Versioned Backups**: For core asset metadata (`avatars.json`, etc.), use the Dashboard's **Backups** tab for versioned snapshots and partial/full restore.

---

## 10. Troubleshooting (FAQ)

| Symptom | Cause & Solution |
|---|---|
| **Shows `OFFLINE` / Bridge disconnected** | The local bridge (port `18321`) is not running. Launch `Start_KonoAsset_Plus.bat` or `KonoAsset-Ext/Start_Windows.bat`, then click **Reconnect** in Settings. |
| **Extension returns `401 Unauthorized`** | API Token is missing or outdated. Copy the current **API Token** from Dashboard Settings and paste it into the extension. |
| **Dashboard action returns `409 Conflict`** | The active library folder changed. Reload the browser tab (`F5`) to sync the new `libraryId`. |
| **Port `18321` already in use** | Another bridge process is still running. End existing `KonoAsset-Bridge.exe` / Python bridge processes in Task Manager and relaunch. |
| **External AI (MCP) hides some assets** | Safe Mode is intentionally blocking R-18 assets or AI-hidden Boxes. |
| **Lock icon appears on library status** | Library path / share verification failed. Close both upstream KonoAsset and KonoAsset+Plus, then re-verify the folder in Plus **Preferences → General → Data Directory**. |
| **Need to launch without extensions** | Exit the app completely and run `Start_KonoAsset_Plus.bat --no-ext`. |

---

## Related Documents

- [README (English)](README.en.md)
- [Upstream Compatibility & Upgrade Checklist (`compatibility.md`, Japanese)](compatibility.md)
- [Chrome / Edge Extension Illustrated Guide (`extension-setup-guide.html`)](extension-setup-guide.html)
- [Full Source File, API & MCP Map (`FILE_MAP.md`)](../FILE_MAP.md)
