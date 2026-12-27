# KonoAsset+Plus & KonoAsset-Ext (`v0.2.0`)

[日本語](../README.md) | [English](README.en.md) | [한국어](README.ko.md) | [简体中文](README.zh-CN.md) | **繁體中文**

為原版 [KonoAsset](https://github.com/siloneco/KonoAsset)（MIT License）打造的**非破壞性**非官方擴充與強化專案。  
在不改動原版程式、設定與資產中繼資料格式（`metadata/*.json` v3）的前提下，新增盒子分類、跨版本 Discord 分享碼、本機橋接、瀏覽器擴充功能、內建 MCP Hub 與外掛框架。

> **📘 完整設定與使用指南**  
> 首次啟動、與原版共存／路徑切換、瀏覽器擴充與 API Token、盒子分享、R-18 篩選、外部 AI（MCP）連線、搬家備份與疑難排解，請參閱 **[設定與使用指南（繁體中文）](SETUP_GUIDE.zh-TW.md)**。

---

## 使用注意事項（`v0.2.0`）

- 與原版共用資料或測試前，請務必先將原版資料夾**備份至其他位置**。
- **預設推薦（日常正式使用）為「原版 KonoAsset + 外掛對接擴充（`KonoAsset-Ext` / Addon ZIP）」**。內含改編主程式的 **NSIS 安裝程式（`KonoAsset+Plus`）定位為測試與驗證環境專用**。
- Windows 版內建單一執行檔 **`KonoAsset-Bridge.exe`（Rust）**，**無須安裝 Python 即可執行**。（*僅在使用 Python 原生外掛時需要 Python 3。*）
- 測試期間若與原版共用儲存目錄，**請勿同時啟動或編輯原版 KonoAsset 與 KonoAsset+Plus**。
- 本專案與原版 KonoAsset 開發者無關，為非官方分支與擴充工具。程式碼授權條款請見 [`LICENSE`](../LICENSE) 及 [`KonoAsset-Plus/LICENSE`](../KonoAsset-Plus/LICENSE)（MIT License），應用程式圖示授權條款請見 [`LICENSE (icon)`](../LICENSE%20(icon))（[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)）。

---

## 執行環境與事前準備

| 項目 | 必需 / 選用 | 說明 |
|---|---|---|
| **作業系統** | **必需** | Windows 10 / 11（64 位元）※ macOS / Linux 支援預定於 `v0.3.0` 以後實作 |
| **原版 KonoAsset** | **標準模式必需** | 推薦的 **原版對接模式（Addon ZIP / `KonoAsset-Ext`）** 需搭配官方原版 KonoAsset 使用；僅測試用 **NSIS 安裝版** 內含改編主程式可獨立執行 |
| **Python 3（建議 3.9+）** | **選用（僅 Python 原生外掛需要）** | Windows 發行版內建獨立執行檔 **`KonoAsset-Bridge.exe`，免 Python 即可執行**。僅在使用 Python 原生外掛（`runner: "python"`）、開發原始碼啟動或相容性測試時需要（僅用標準函式庫，免 `pip`） |
| **Chrome / Edge** | 選用 | 使用 BOOTH / VTYLE 自動匯入及下載紀錄批次匯入瀏覽器擴充時需要 |
| **WebView2 Runtime** | 僅測試版主程式必需 | Microsoft Edge WebView2 Runtime（僅啟動測試用 `KonoAsset+Plus` 主程式時需要，Windows 11 內建） |
| **事前備份** | **強烈建議** | 與原版共用資料前，請務必先將原版資料夾完整備份至其他位置 |

> **補充**：`KonoAsset-Ext` 僅於本機監聽 `127.0.0.1:18321`（不對外公開）。因未簽署 Windows 程式碼簽章（Authenticode），首次啟動若出現 Windows SmartScreen 警告，請核對 GitHub Releases 的 `SHA256SUMS.txt` 後點選 **詳細資訊 → 仍要執行**。

---

## 功能截圖一覽

> *以下截圖皆使用開發用虛擬範例資料拍攝。*

1. **盒子（Box）管理與 R-18 一鍵篩選** — 保留原版主畫面配置，從右上角浮動選單即可建立／切換／批次加入盒子並獨立控管 R-18 內容。
   ![盒子管理與 R-18 浮動選單](images/01_top_boxes.png)
2. **跨版本 Discord 分享碼（`KAPB:...`）** — 免外部伺服器，只輸出分享碼與 BOOTH 連結（不含資產本體檔案），接收端會自動配對已購項目。
   ![Discord 分享碼視窗](images/02_box_share_discord.png)
3. **9 款官方內建外掛與內建 MCP Hub** — 內建預設開啟的 AI Safe 安全模式、R-18 封鎖、REST API（`/api/v1/*`）與一鍵 Kill Switch。
   ![外掛與內建 MCP Hub](images/03_plugins_mcp.png)
4. **KonoAsset-Ext Web 儀表板** — 集中操作 BOOTH/VTYLE 自動匯入、重複檔案掃描、`F9` 與 Unity 一鍵切換及整機搬家備份。
   ![KonoAsset-Ext Web 儀表板](images/04_ext_dashboard.png)

---

## 主要功能

### 1. 盒子（Box）管理與跨版本 Discord 分享碼
- 保留原版主畫面配置，從底部狀態列即可建立、切換、排序自訂盒子（收藏分類）。
- 每個資產卡片皆附有快速按鈕，一鍵加入或移出盒子。
- 支援**免外部伺服器的純本機壓縮分享碼（`KAPB:...`）**與 `.konoasset-box.json` 匯出／匯入。只要在 Discord 貼上一行即可分享，不會失效；前後相容解析器能自動吸收版本差異與純 BOOTH 網址清單。

### 2. R-18 / 敏感內容控制與 AI 安全模式
- 支援依盒子與依資產標記 R-18，主清單一鍵切換（全部顯示 / 隱藏 R-18 / 僅顯示 R-18）。
- 外部 AI（MCP / REST API）預設啟用 **Safe 安全模式**，自動封鎖 R-18 資產與對 AI 隱藏的盒子，並自動清除本機檔案路徑。

### 3. 內建 MCP Hub 與外部 REST API（`/mcp`, `/api/v1/*`）
- 支援 Claude Desktop、Cursor、本機 LLM 等外部 AI 搜尋資產、查詢相容服裝、產生穿搭 Credit 與取得資料庫統計。
- 內建雙 Bearer Token 認證（標準 Safe Token／本機 LLM 完整存取 Token）、寫入操作明確開關、CORS 白名單、稽核日誌與**一鍵緊急全停（Kill Switch）**。

### 4. KonoAsset-Ext（本機橋接 · Web 儀表板 · Chrome / Edge 擴充功能）
- **BOOTH / VTYLE 自動匯入**：預設僅擷取已擁有項目（已購／資產庫／禮物），排除單純瀏覽的未購買頁面；亦支援從 Chrome / Edge 下載紀錄批次匯入。
- **整理與維護**：規則自動分類、共通素體相容展開、SHA-256 重複檔案偵測、資料夾自動監控、多代中繼資料備份與部分／完整還原。
- **VRChat / Unity 整合**：穿搭管理與 Credit 輸出、`KonoAsset_Inbox` 傳送至 Unity，以及 **Windows 全域快捷鍵（預設 `F9`）在 Unity 與 KonoAsset+Plus 間一鍵來回切換**。
- **整機搬家備份**：將盒子、穿搭、授權紀錄、標籤規則與外掛設定匯出成單一檔案，換機時可預覽後安全還原。

### 5. 外掛框架與 5 國語言支援
- 沙盒外掛系統（ZIP／資料夾安裝、內建主題包、權限標示、解除安裝時可選擇保留資料）。
- 本體與擴充全面支援 **5 國語言（日本語 / English / 한국어 / 简体中文 / 繁體中文）**；即使停止本機橋接，Plus 本體翻譯仍可離線運作。

---

## 部署方式與套件選擇

| 方式 / 套件 | 定位 | 說明 |
|---|---|---|
| **A. 原版對接模式**（`KonoAsset-Ext` / **Addon ZIP**） | **預設推薦（日常使用）** | 維持官方原版 KonoAsset 與資料夾完全不變，橫向掛載 `KonoAsset-Ext`（本機橋接、Web 儀表板、Chrome / Edge 擴充、MCP 與外掛），可安全跟隨原版更新 |
| **B. 內含改編主程式**（`KonoAsset+Plus` / **NSIS 安裝程式**） | **測試與驗證專用** | 用於體驗需要改動主程式介面的功能（主畫面盒子列、R-18 一鍵篩選、主題等）之測試環境套件。使用獨立應用程式 ID（`dev.konoassets.plus.app`），建議首次啟動選擇 **「複製為 Plus 專用」** 或於隔離測試資料夾中使用 |

---

## 快速開始（Windows）

### 1. 啟動標準模式（原版 KonoAsset + 對接擴充）
- 繼續使用官方原版 KonoAsset，僅啟動本機橋接：
  - 一般啟動（對接原版資料）：`KonoAsset-Ext/Start_Windows.bat`（連接埠 `18321`，儀表板 `http://127.0.0.1:18321`）
  - 隔離測試沙盒（不接觸正式資料）：`KonoAsset-Ext/Start_Windows_Test.bat`（連接埠 `18322`）

### 2. 連接 Chrome / Edge 瀏覽器擴充功能
1. 開啟 `chrome://extensions`（Edge 為 `edge://extensions`）並開啟 **開發人員模式**。
2. 點選「載入未封裝項目」，選擇 `KonoAsset-Ext/extension`。
3. 開啟儀表板（`http://127.0.0.1:18321`），於設定頁複製 **API Token** 並貼至擴充功能的 API Token 欄位。
4. 圖解離線安裝指南：[`docs/extension-setup-guide.html`](extension-setup-guide.html)（5 國語言 · 支援離線）。

### 3. 啟動測試與驗證版（NSIS 安裝程式 `KonoAsset+Plus`）
- 測試版主程式 + 擴充：`Start_KonoAsset_Plus.bat`（停用擴充：`Start_KonoAsset_Plus.bat --no-ext`）
- 原始碼開發啟動：`Start_KonoAsset_Dev.bat`

### 4. 開發建置與測試（開發者）
```powershell
# 桌面版開發啟動 / 正式建置
cd KonoAsset-Plus
pnpm install
pnpm tauri dev
# pnpm tauri build

# 擴充與工作流程驗證測試（Python unittest）
cd ..\KonoAsset-Ext
python -m unittest discover -s tests -v

# Rust 橋接單元與相容測試
cd rust-bridge
cargo test --locked
```

---

## 文件一覽

| 文件 | 內容 |
|---|---|
| **[發行說明（`v0.2.0` · 5 國語言）](RELEASE_NOTES_v0.2.md)** | 相較 `v0.1` 之變更（使用者／開發者視角）、舊 Beta 撤回公告與 `v0.3+` macOS/Linux 路線圖 |
| **[設定與使用指南（繁體中文）](SETUP_GUIDE.zh-TW.md)** | 初次設定、資料庫共存、瀏覽器擴充、盒子分享、R-18、MCP/AI 連線、搬家備份、FAQ |
| [`docs/compatibility.md`](compatibility.md) | 原版相容性、資料庫 UUID 管理、舊版移轉與升級檢查清單（日文） |
| [`docs/extension-setup-guide.html`](extension-setup-guide.html) | Chrome / Edge 擴充功能圖解安裝指南（5 國語言 · 離線） |
| [`docs/plugin-mcp-hybrid-design.md`](plugin-mcp-hybrid-design.md) | 外掛與內建 MCP Hub 架構設計書（日文） |
| [`FILE_MAP.md`](../FILE_MAP.md) | 完整原始碼檔案地圖、HTTP API 清單、MCP 工具與 Rust Crate 索引 |
| [`KonoAsset-Ext/sample_plugins/AI_PLUGIN_DEV_GUIDE.md`](../KonoAsset-Ext/sample_plugins/AI_PLUGIN_DEV_GUIDE.md) | 外掛作者與 AI 助理開發規格書 |

---

## 注意事項

- `KonoAsset-Ext/Start_KonoAsset_Ext.bat` 僅供 WSL 開發環境使用。Windows 日常使用請執行 `Start_KonoAsset_Plus.bat` 或 `KonoAsset-Ext/Start_Windows.bat`。
- `plugin_data/`、`plugin_data_test/`、`test_konoasset_data/`、`*.sqlite3` 等執行階段資料已透過 `.gitignore` 排除。請勿向他人分享設定檔或 API Token。

---

## 再散佈與修改政策及授權條款

- **自由再散佈與修改**：**只要不侵害或妨礙原版 KonoAsset、圖示原作者、各資產作者及各平台之權利、授權或使用條款，無須事先許可即可自由修改、分支、二次公開與再散佈。**
  - 再散佈或修改時請遵守以下 3 點：① 保留 `LICENSE`（MIT）；② 使用或改編隨附圖示時依 `LICENSE (icon)`（CC BY 4.0）標示原作者與修改說明；③ 明確標註為非官方分支，避免使用者誤向原版作者詢問。
- **程式碼**：[MIT License](../LICENSE)（原版 [KonoAsset](https://github.com/siloneco/KonoAsset) Copyright (c) 2025 siloneco and other contributors / KonoAsset+Plus & KonoAsset-Ext Copyright (c) 2026 contributors）。
- **應用程式圖示**：[Creative Commons Attribution 4.0 International (CC BY 4.0)](https://creativecommons.org/licenses/by/4.0/)（完整條款見 [`LICENSE (icon)`](../LICENSE%20(icon))）。
  - 原作者：Copyright (c) 2025 Jan_kumaVRC, siloneco, Raifa21, pukorufu and other contributors（原專案：[siloneco/KonoAsset](https://github.com/siloneco/KonoAsset)）。
  - 修改說明：改編自原版 KonoAsset 圖示，變更為藍色漸層配色並於右上角加上「＋」徽章。
  - 本非官方分支與修改後圖示均不代表原作者或原版 KonoAsset 之背書或官方關係。
