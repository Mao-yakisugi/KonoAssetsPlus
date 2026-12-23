# KonoAsset+Plus & KonoAsset-Ext 設定與使用指南（繁體中文）

[日本語](SETUP_GUIDE.ja.md) | [English](SETUP_GUIDE.en.md) | [한국어](SETUP_GUIDE.ko.md) | [简体中文](SETUP_GUIDE.zh-CN.md) | **繁體中文**  
[← 返回 README](README.zh-TW.md)

本指南逐步說明 KonoAsset+Plus 與 KonoAsset-Ext 的初次設定、與原版共存、瀏覽器擴充綁定、盒子分享、R-18 篩選、外部 AI（MCP）整合、整機搬家備份及常見問題排解。

---

## 1. 系統需求與事前準備

- **作業系統**：Windows 10 / 11（64 位元）
- **Python**：無須安裝（Windows 發行版內建獨立執行檔 `KonoAsset-Bridge.exe`，免 Python 即可執行。僅在使用 Python 原生外掛或開發原始碼啟動時需要 Python 3.x）
- **瀏覽器擴充功能**：Google Chrome 或 Microsoft Edge（支援 Manifest V3）
- **事前備份（重要）**：與原版 KonoAsset 共用資料或測試前，務必將原版資料庫資料夾完整複製到其他位置備份。

### 本機連接埠說明
| 用途 | 連接埠 / 網址 | 備註 |
|---|---|---|
| 一般本機橋接 & Web 儀表板 | `http://127.0.0.1:18321` | Plus 本體、瀏覽器擴充、外部 AI 皆連線至此 |
| 隔離測試沙盒 | `http://127.0.0.1:18322` | 僅 `Start_Windows_Test.bat` 使用，不影響正式資料 |

---

## 2. 首次啟動與儲存位置（資料庫）選擇

### 啟動批次檔區分
- **一般啟動（本體 + 橋接）**：`Start_KonoAsset_Plus.bat`
- **停用擴充/橋接僅啟動本體**：`Start_KonoAsset_Plus.bat --no-ext`
- **原始碼開發啟動**：`Start_KonoAsset_Dev.bat`
- **維持原版 KonoAsset，僅用擴充**：`KonoAsset-Ext/Start_Windows.bat`

### 原版 KonoAsset 資料處理（初次精靈）
首次啟動偵測到既有的原版資料庫時，會顯示路徑選擇畫面：

1. **複製為 Plus 專用（安全 · 推薦）**
   - 將資料複製至預設目錄 `%USERPROFILE%\Documents\KonoAssetPlus` 獨立運作，完全不影響原版環境。
2. **與原版共用**
   - 直接讀寫原版資料夾，編輯結果會同步反映在原版中。
   - ⚠️ **重要提醒**：與原版共用期間，**切勿同時啟動或編輯原版 KonoAsset 與 KonoAsset+Plus**。
3. **取消**
   - 不變更任何資料並結束。

> **日後手動搬移資料庫資料夾時**：Plus 專用資料庫內含識別檔案 `.konoasset-plus.uuid`。搬移資料夾時請連同該檔案一併搬移，切勿單獨複製 UUID 檔案到其他資料庫。

---

## 3. 語言設定（5 國語言 · 離線可用）

支援語言：**日本語 / English / 한국어 / 简体中文 / 繁體中文**

1. **桌面本體（KonoAsset+Plus）**：可於初次設定或 **設定 → 一般 → 語言** 選擇（含韓文與繁體中文）。
2. **擴充功能介面**：於 **設定 → 擴充功能 → 顯示語言** 選擇，或選 **「跟隨本體」** 自動同步。
3. 即使停止本機橋接，Plus 本體的翻譯仍可離線正常顯示。

---

## 4. Chrome / Edge 擴充功能與 API Token 設定

亦提供離線圖解指南 → [`extension-setup-guide.html`](extension-setup-guide.html)（5 國語言）

1. 啟動 `Start_KonoAsset_Plus.bat` 或 `KonoAsset-Ext/Start_Windows.bat`。
2. 在瀏覽器開啟 `chrome://extensions`（Edge 為 `edge://extensions`），開啟右上角 **開發人員模式**。
3. 點選 **「載入未封裝項目」**，選擇 `KonoAsset-Ext/extension` 資料夾。
4. 開啟 Web 儀表板（`http://127.0.0.1:18321`），至 **設定** 分頁複製 **API Token**。
5. 貼至擴充功能彈出視窗／設定中的 **API Token** 欄位並點擊欄位外儲存（連線狀態變綠即完成）。

### 主要擷取功能
- **BOOTH / VTYLE 自動匯入**：預設僅擷取已擁有項目（已購／資產庫／禮物），忽略僅瀏覽未購買的頁面。
- **下載紀錄批次匯入**：於儀表板 **下載紀錄** 分頁掃描 Chrome/Edge 下載紀錄，批次匯入 BOOTH/VTYLE 壓縮檔（支援原檔歸檔與復原）。

---

## 5. 盒子（Box）管理與 Discord 壓縮分享碼

保留原版主畫面結構，透過底部狀態列即可操作盒子。

### 建立盒子與加入資產
1. 點擊主畫面右下角狀態列的 **盒子按鈕** 開啟彈出面板。
2. 設定盒子名稱（可選顏色、R-18 標記、對 AI 隱藏標記）並建立。
3. 點擊各資產卡片的 **快速盒子按鈕** 即可一鍵加入或移出。

### 在 Discord 分享盒子（免外部伺服器 · 跨版本相容）
1. 於盒子面板選擇欲分享的盒子，點擊 **「複製分享碼」**。
2. 單行壓縮分享碼（`KAPB:...`）會複製到剪貼簿，直接貼進 Discord 聊天即可傳送；無需外部伺服器且永不失效。
3. 如偏好檔案附件，亦可選擇 **「匯出 JSON」**（`.konoasset-box.json`）。

### 匯入收到的盒子
1. 開啟盒子面板的 **「匯入」**。
2. 下列任一格式皆可直接貼上或選檔，解析器會自動辨識並相容各版本：
   - 短分享碼（`KAPB:...`）
   - 分享 JSON 檔（`.konoasset-box.json`）
   - 純 BOOTH 商品網址清單（例如一行一個網址）
3. 本機已收錄的資產會自動關聯，未登錄的 BOOTH 網址則會列出供核對。

---

## 6. R-18 / 敏感內容篩選

- **主清單一鍵切換**：於盒子面板／篩選列一鍵切換 **「全部顯示 / 隱藏 R-18 / 僅顯示 R-18」**。
- **依盒子保護**：可替敏感盒子個別開啟 **R-18** 與 **對外部 AI 隱藏** 標記。
- **直播／畫面分享前**：先切換為 **隱藏 R-18**，即可立刻隱藏敏感資產與盒子。

---

## 7. 內建 MCP Hub 與外部 REST API（AI 整合）

讓 Claude Desktop、Cursor 或本機 LLM 直接在本機檢索您的資產庫。設定位於 **本體「設定 → 外掛管理」內的 MCP & 外部 REST API 面板**。

### 端點與雙 Token 機制
| 端點 | 協定 | 用途 |
|---|---|---|
| `POST http://127.0.0.1:18321/mcp` | Streamable HTTP MCP (JSON-RPC 2.0) | MCP 相容 AI 用戶端（提供 8 項工具） |
| `GET/POST http://127.0.0.1:18321/api/v1/*` | REST API（含 OpenAPI JSON） | 腳本與自訂整合 |

請求標頭使用 `Authorization: Bearer <Token>`。

1. **標準 Safe Token（推薦供雲端 AI 使用 · 預設）**
   - 強制 **Safe 安全模式**：自動封鎖 R-18 資產與 AI 隱藏盒子，並自動清除本機檔案路徑。
2. **本機 LLM 完整存取 Token（選用 · 需確認警告）**
   - 僅在離線本機 LLM 需要查詢完整資產時再手動啟用。
3. **寫入權限開關（預設關閉）**
   - 預設為唯讀；僅在允許 AI 執行下載匯入（`konoasset.import_downloads` / `POST /api/v1/downloads/import`）時開啟。
4. **稽核日誌與緊急全停（Kill Switch）**
   - 可在面板 **稽核日誌** 檢視所有外部存取紀錄；若有異常，按下 **緊急全停** 立即阻斷所有外部 MCP/REST 流量。

---

## 8. 外掛、自訂主題與 Unity 全域快捷鍵

### 外掛與主題
- **安裝**：於 **設定 → 外掛管理** 拖曳或選擇外掛 ZIP／資料夾（內建主題包可一鍵安裝）。
- **沙盒隔離**：外部外掛的 DOM 與 CSS 皆隔離在專用 iframe 內運作，並顯示權限徽章。
- **解除安裝**：刪除時可選擇保留或完全清除外掛資料。
- **自訂 CSS 導致畫面跑版時**：點擊 **設定 → 擴充功能** 中的 **`CSS ↺`** 按鈕即可重設（開發模式亦可在網址加上 `?resetcss`）。

### Unity ⇔ KonoAsset+Plus 全域快捷鍵
- 開啟 **設定 → 擴充功能 → Unity 快捷鍵** 後，按 **預設 `F9` 鍵** 即可於 Unity 編輯器與 KonoAsset+Plus 之間一鍵來回切換（支援自訂按鍵）。

---

## 9. 整機搬家備份與還原

適合更換電腦或重大更新前的完整備份。

1. **匯出**：至 **設定 → 擴充功能 → 搬家備份** 點選 **匯出**，將盒子、穿搭、授權紀錄、擴充中繼資料、標籤規則與外掛設定打包成單一 JSON 檔。
2. **預覽與還原**：於新電腦載入該檔案，先在 **預覽** 確認筆數與差異，再選擇 **合併還原** 或 **覆寫還原**。
3. **中繼資料多代備份**：核心中繼資料（`avatars.json` 等）可於儀表板 **備份** 分頁進行多代管理與部分／完整還原。

---

## 10. 疑難排解（FAQ）

| 現象 | 主要原因與處理方式 |
|---|---|
| **顯示 `OFFLINE` 或未連接橋接** | 本機橋接（連接埠 `18321`）尚未啟動。請執行 `Start_KonoAsset_Plus.bat` 或 `KonoAsset-Ext/Start_Windows.bat`，再於設定按 **重新連線**。 |
| **瀏覽器擴充出現 `401 Unauthorized`** | API Token 未填寫或已更新。請從儀表板設定重新複製 **API Token** 並貼至擴充功能。 |
| **儀表板操作回傳 `409 Conflict`** | 資料庫路徑剛切換過。請按 `F5` 重新整理瀏覽器以同步最新 `libraryId`。 |
| **連接埠 `18321` 已被佔用** | 已有舊的橋接程序在背景執行。請於工作管理員結束 `KonoAsset-Bridge.exe` 或對應 Python 橋接程序後重啟。 |
| **外部 AI（MCP）搜尋不到部分資產** | Safe 安全模式正正常保護 R-18 資產或「對 AI 隱藏」的盒子。 |
| **資料庫狀態顯示鎖頭圖示** | 原版共用設定或路徑比對失敗。請同時關閉原版與 Plus，再於 Plus **設定 → 一般 → 資料儲存位置** 重新確認。 |
| **想完全停用擴充啟動本體** | 完全關閉程式後執行 `Start_KonoAsset_Plus.bat --no-ext`。 |

---

## 相關文件

- [README（繁體中文）](README.zh-TW.md)
- [原版相容性與升級檢查清單（`compatibility.md`，日文）](compatibility.md)
- [Chrome / Edge 擴充功能圖解安裝指南（`extension-setup-guide.html`）](extension-setup-guide.html)
- [完整原始碼 · API · MCP 總覽地圖（`FILE_MAP.md`）](../FILE_MAP.md)
