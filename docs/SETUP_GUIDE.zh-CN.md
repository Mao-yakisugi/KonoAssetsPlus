# KonoAsset+Plus & KonoAsset-Ext 设置与使用指南（简体中文）

[日本語](SETUP_GUIDE.ja.md) | [English](SETUP_GUIDE.en.md) | [한국어](SETUP_GUIDE.ko.md) | **简体中文** | [繁體中文](SETUP_GUIDE.zh-TW.md)  
[← 返回 README](README.zh-CN.md)

本指南按步骤介绍 KonoAsset+Plus 与 KonoAsset-Ext 的初次配置、与原版共存、浏览器扩展绑定、盒子分享、R-18 过滤、外部 AI（MCP）接入、迁移备份及常见问题排查。

---

## 1. 运行要求与准备工作

- **操作系统**：Windows 10 / 11（64 位）
- **Python**：无需安装（Windows 分发版内置独立二进制 `KonoAsset-Bridge.exe`，免 Python 即可运行。仅在使用 Python 原生插件或开发源码启动时需要 Python 3.x）
- **浏览器扩展**：Google Chrome 或 Microsoft Edge（支持 Manifest V3）
- **提前备份（重要）**：在与原版 KonoAsset 共享数据或测试前，请务必将原版库文件夹完整复制到其他目录做备份。

### 本地端口说明
| 用途 | 端口 / 地址 | 说明 |
|---|---|---|
| 常规本地桥接 & Web 仪表盘 | `http://127.0.0.1:18321` | Plus 本体、浏览器扩展、外部 AI 均连接此端口 |
| 独立测试沙箱 | `http://127.0.0.1:18322` | 仅 `Start_Windows_Test.bat` 使用，不触碰正式数据 |

---

## 2. 首次启动与库存储路径选择

### 启动脚本区分
- **常规启动（本体 + 桥接）**：`Start_KonoAsset_Plus.bat`
- **不启用扩展/桥接仅启动本体**：`Start_KonoAsset_Plus.bat --no-ext`
- **源码开发启动**：`Start_KonoAsset_Dev.bat`
- **保持原版 KonoAsset，仅用扩展**：`KonoAsset-Ext/Start_Windows.bat`

### 原版 KonoAsset 数据的处理（首次向导）
首次启动检测到已有原版库时，会出现路径选择界面：

1. **复制为 Plus 专用（安全 · 推荐）**
   - 将数据复制到默认目录 `%USERPROFILE%\Documents\KonoAssetPlus` 独立运行，不影响原版数据，适合安全试用。
2. **与原版共享**
   - 直接读写原版文件夹，修改会同步体现在原版中。
   - ⚠️ **重要提醒**：与原版共享期间，**绝对不要同时启动或编辑原版 KonoAsset 与 KonoAsset+Plus**。
3. **取消**
   - 不做任何修改并退出。

> **日后手动移动库文件夹时**：Plus 专用库中包含标识文件 `.konoasset-plus.uuid`。移动目录时请连同该文件一起移动，切勿仅把 UUID 文件单独复制到另一个库中。

---

## 3. 语言设置（5 种语言 · 支持离线）

支持语言：**日本語 / English / 한국어 / 简体中文 / 繁體中文**

1. **桌面本体（KonoAsset+Plus）**：在首次引导或 **设置 → 常规 → 语言** 中选择（含韩语、繁体中文）。
2. **扩展界面**：在 **设置 → 扩展功能 → 显示语言** 中可单独指定，选 **“跟随本体”** 则自动同步。
3. 即使停止本地桥接，Plus 本体的多语言翻译依然可以离线运行。

---

## 4. Chrome / Edge 扩展与 API Token 配置

同时提供图文离线向导 → [`extension-setup-guide.html`](extension-setup-guide.html)（5 种语言）

1. 启动 `Start_KonoAsset_Plus.bat` 或 `KonoAsset-Ext/Start_Windows.bat`。
2. 在浏览器打开 `chrome://extensions`（Edge 为 `edge://extensions`），开启右上角 **开发者模式**。
3. 点击 **“加载已解压的扩展程序”**，选择 `KonoAsset-Ext/extension` 目录。
4. 打开 Web 仪表盘（`http://127.0.0.1:18321`），在 **设置** 页复制 **API Token**。
5. 将其粘贴到浏览器扩展弹窗/设置的 **API Token** 输入框中，点击输入框外保存（连接状态变为绿色即成功）。

### 常用抓取功能
- **BOOTH / VTYLE 自动导入**：默认仅采集已拥有项目（已购 / 仓库 / 礼物），忽略仅浏览未购买页面。
- **下载历史批量导入**：在仪表盘 **下载记录** 标签页扫描 Chrome/Edge 下载记录，一键导入 BOOTH/VTYLE 压缩包（支持原始文件归档与撤销）。

---

## 5. 盒子（Box）管理与 Discord 压缩分享码

在不破坏原版主界面布局的前提下，可通过底部状态栏操作盒子。

### 创建盒子与添加资产
1. 点击主界面右下角状态栏中的 **盒子按钮** 打开弹出面板。
2. 设置盒子名称（可选颜色、R-18 标记、对 AI 隐藏标记）并创建。
3. 点击任意资产卡片上的 **快捷盒子按钮** 即可一键加入或移出盒子。

### 在 Discord 中分享盒子（免外部服务器 · 跨版本兼容）
1. 在盒子面板中选中目标盒子，点击 **“复制分享码”**。
2. 单行压缩分享码（`KAPB:...`）会复制到剪贴板，直接粘贴到 Discord 聊天即可发送；不依赖外部服务器，永不失效。
3. 若偏好文件附件，也可点击 **“导出 JSON”**（`.konoasset-box.json`）。

### 导入收到的盒子
1. 打开盒子面板的 **“导入”**。
2. 以下任意格式均可直接粘贴或选择文件，解析器会自动识别并兼容新旧版本：
   - 短分享码（`KAPB:...`）
   - 分享 JSON 文件（`.konoasset-box.json`）
   - 纯 BOOTH 商品链接列表（如每行一条 URL）
3. 库中已存在的资产会自动关联，未收录的 BOOTH 链接会列出来供核对。

---

## 6. R-18 / 敏感内容过滤

- **主列表一键切换**：在盒子面板/过滤区一键切换 **“全部显示 / 隐藏 R-18 / 仅显示 R-18”**。
- **按盒子保护**：可为敏感盒子单独设置 **R-18** 和 **对外部 AI 隐藏** 标记。
- **直播与屏幕共享**：共享屏幕前切换为 **隐藏 R-18**，即可立刻隐藏敏感资产与盒子。

---

## 7. 内置 MCP Hub 与外部 REST API（AI 接入）

支持 Claude Desktop、Cursor、本地 LLM 等在纯本地环境下检索资产库。相关配置位于 **本体“设置 → 插件管理”中的 MCP & 外部 REST API 面板**。

### 接口与双 Token 机制
| 接口地址 | 协议 | 用途 |
|---|---|---|
| `POST http://127.0.0.1:18321/mcp` | Streamable HTTP MCP (JSON-RPC 2.0) | MCP 客户端接入（公开 8 个工具） |
| `GET/POST http://127.0.0.1:18321/api/v1/*` | REST API（内置 OpenAPI JSON） | 脚本与自定义工具集成 |

请求头使用 `Authorization: Bearer <Token>`。

1. **标准 Safe Token（推荐用于云端 AI · 默认）**
   - 强制 **Safe 安全模式**：自动拦截 R-18 资产和对 AI 隐藏的盒子，并脱敏本地路径信息。
2. **本地 LLM 完整访问 Token（可选 · 需二次确认）**
   - 仅当需要离线本地 LLM 检索全部内容时再手动开启。
3. **写入权限开关（默认关闭）**
   - 默认只读；仅在允许 AI 执行下载导入（`konoasset.import_downloads` / `POST /api/v1/downloads/import`）时再开启。
4. **审计日志与一键紧急全停（Kill Switch）**
   - 可在面板 **审计日志** 中查看所有外部请求记录；如有异常点击 **紧急全停** 立即阻断所有外部 MCP/REST 访问。

---

## 8. 插件、自定义主题与 Unity 全局快捷键

### 插件与主题
- **安装**：在 **设置 → 插件管理** 中拖入或选择插件 ZIP / 文件夹（内置主题包支持一键安装）。
- **沙箱隔离**：外部插件的 DOM 与 CSS 运行在独立 iframe 中，并明确展示所需权限徽章。
- **卸载**：卸载时可选择保留或彻底清除插件数据。
- **自定义 CSS 导致界面错乱时**：点击 **设置 → 扩展功能** 中的 **`CSS ↺`** 按钮即可重置（开发模式也可在地址后附加 `?resetcss`）。

### Unity ⇔ KonoAsset+Plus 一键切换
- 开启 **设置 → 扩展功能 → Unity 快捷键** 后，按 **默认 `F9` 键** 即可在 Unity 编辑器与 KonoAsset+Plus 之间瞬时切换（支持改键）。

---

## 9. 整机迁移备份与恢复

适用于更换电脑或大版本升级前的数据备份。

1. **导出**：进入 **设置 → 扩展功能 → 迁移备份** 点击 **导出**，将盒子、穿搭、许可、扩展元数据、标签词典与插件配置打包为单个 JSON 文件。
2. **预览与恢复**：在新电脑载入该文件，先通过 **预览** 核对数量与差异，再选择 **合并恢复** 或 **覆盖恢复**。
3. **元数据多代备份**：核心元数据（`avatars.json` 等）可在仪表盘 **备份** 标签页进行多代管理与部分/完整恢复。

---

## 10. 常见问题排查（FAQ）

| 现象 | 原因与解决方法 |
|---|---|
| **显示 `OFFLINE` 或未连接桥接** | 本地桥接（端口 `18321`）未运行。请启动 `Start_KonoAsset_Plus.bat` 或 `KonoAsset-Ext/Start_Windows.bat`，并在设置中点击 **重新连接**。 |
| **浏览器扩展报错 `401 Unauthorized`** | API Token 未填写或已重置。请从仪表盘设置重新复制 **API Token** 粘贴至扩展中。 |
| **仪表盘操作返回 `409 Conflict`** | 库目录刚刚切换过。按 `F5` 刷新浏览器以同步最新 `libraryId`。 |
| **端口 `18321` 被占用** | 已有旧的桥接进程在后台运行。请在任务管理器结束 `KonoAsset-Bridge.exe` 或对应 Python 进程后重试。 |
| **外部 AI（MCP）搜不到部分资产** | Safe 安全模式正在正常过滤 R-18 资产或“对 AI 隐藏”的盒子。 |
| **库状态出现锁图标** | 原版共享或路径校验失败。请同时关闭原版与 Plus，再于 Plus **设置 → 常规 → 数据目录** 重新确认。 |
| **想完全禁用扩展启动本体** | 完全退出程序后执行 `Start_KonoAsset_Plus.bat --no-ext`。 |

---

## 相关文档

- [README（简体中文）](README.zh-CN.md)
- [原版兼容性与升级核对表（`compatibility.md`，日文）](compatibility.md)
- [Chrome / Edge 扩展图文安装指南（`extension-setup-guide.html`）](extension-setup-guide.html)
- [源码文件 · API · MCP 总览地图（`FILE_MAP.md`）](../FILE_MAP.md)
