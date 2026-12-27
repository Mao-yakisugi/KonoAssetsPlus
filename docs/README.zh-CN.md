# KonoAsset+Plus & KonoAsset-Ext (`v0.2.0`)

[日本語](../README.md) | [English](README.en.md) | [한국어](README.ko.md) | **简体中文** | [繁體中文](README.zh-TW.md)

面向原版 [KonoAsset](https://github.com/siloneco/KonoAsset)（MIT License）的**非破坏性**非官方扩展与增强项目。  
无需改动原版程序、设置或资产元数据格式（`metadata/*.json` v3），即可叠加盒子分类、跨版本 Discord 分享码、本地桥接、浏览器扩展、内置 MCP Hub 与插件框架。

> **📘 详细设置与使用指南**  
> 首次启动、与原版共存/路径切换、浏览器扩展与 API Token、盒子分享、R-18 过滤、外部 AI（MCP）接入、整机迁移备份及常见问题，请参阅 **[设置与使用指南（简体中文）](SETUP_GUIDE.zh-CN.md)**。

---

## 使用注意事项（`v0.2.0`）

- 在与原版共享数据或测试前，请务必先将原版文件夹**备份到其他位置**。
- **默认推荐（日常正式使用）为「原版 KonoAsset + 外挂对接扩展（`KonoAsset-Ext` / Addon ZIP）」**。内置修改版主程序的 **NSIS 安装包（`KonoAsset+Plus`）定位于测试与验证环境**。
- Windows 版内置单一二进制文件 **`KonoAsset-Bridge.exe`（Rust）**，**无需安装 Python 即可运行**。（*仅在使用 Python 原生插件时需要 Python 3。*）
- 测试期间若与原版共享存储目录，**切勿同时启动或编辑原版 KonoAsset 与 KonoAsset+Plus**。
- 本项目与原版 KonoAsset 开发者无关，属于非官方分支及扩展工具。代码许可证请见 [`LICENSE`](../LICENSE) 与 [`KonoAsset-Plus/LICENSE`](../KonoAsset-Plus/LICENSE)（MIT License），应用图标许可证请见 [`LICENSE (icon)`](../LICENSE%20(icon))（[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)）。

---

## 运行环境与事前准备

| 项目 | 必需 / 可选 | 说明 |
|---|---|---|
| **操作系统** | **必需** | Windows 10 / 11（64 位）※ macOS / Linux 支持计划于 `v0.3.0` 及以后实现 |
| **原版 KonoAsset** | **标准模式必需** | 推荐的 **原版对接模式（Addon ZIP / `KonoAsset-Ext`）** 需搭配官方原版 KonoAsset 使用；仅测试用 **NSIS 安装版** 内置修改版主程序可独立运行 |
| **Python 3（推荐 3.9+）** | **可选（仅 Python 原生插件需要）** | Windows 分发版内置独立可执行文件 **`KonoAsset-Bridge.exe`，免 Python 即可运行**。仅在使用 Python 原生插件（`runner: "python"`）、开发源码运行或兼容性测试时需要（仅依赖标准库，无需 `pip`） |
| **Chrome / Edge** | 可选 | 使用 BOOTH / VTYLE 自动导入及下载历史批量导入浏览器扩展时需要 |
| **WebView2 Runtime** | 仅测试版主程序必需 | Microsoft Edge WebView2 Runtime（仅启动测试用 `KonoAsset+Plus` 主程序时需要，Windows 11 内置） |
| **事前备份** | **强烈建议** | 与原版共享数据前，请先将原版文件夹完整备份到其他位置 |

> **提示**：`KonoAsset-Ext` 仅在本机监听 `127.0.0.1:18321`（不对外开放）。由于未进行 Windows 代码签名（Authenticode），首次运行如遇 Windows SmartScreen 提示，请在核对 GitHub Releases 中的 `SHA256SUMS.txt` 后点击 **更多信息 → 仍要运行**。

---

## 功能截图一览

> *以下截图均使用开发用虚拟示例数据拍摄。*

1. **盒子（Box）管理与 R-18 一键过滤** — 保留原版主界面布局，通过右上角浮层即可新建/切换/批量加入盒子并独立管理 R-18 内容。
   ![盒子管理与 R-18 浮层](images/01_top_boxes.png)
2. **跨版本 Discord 分享码（`KAPB:...`）** — 无需外部服务器，仅导出分享码与 BOOTH 链接（不含资产本体文件），接收端自动匹配已购项目。
   ![Discord 分享码弹窗](images/02_box_share_discord.png)
3. **9 款官方内置插件与内置 MCP Hub** — 支持默认开启的 AI Safe 安全模式、R-18 屏蔽、REST API（`/api/v1/*`）与一键 Kill Switch。
   ![插件与内置 MCP Hub](images/03_plugins_mcp.png)
4. **KonoAsset-Ext Web 仪表盘** — 集中管理 BOOTH/VTYLE 自动导入、重复文件扫描、`F9` 与 Unity 一键切换及整机迁移备份。
   ![KonoAsset-Ext Web 仪表盘](images/04_ext_dashboard.png)

---

## 核心功能

### 1. 盒子（Box）管理与跨版本 Discord 分享码
- 在保持原版主界面布局的前提下，从底部状态栏直接创建、切换、排序自定义盒子（收藏夹）。
- 每个资产卡片均提供快捷按钮，一键加入或移出盒子。
- 支持**无需外部服务器的纯本地压缩分享码（`KAPB:...`）**以及 `.konoasset-box.json` 导出/导入。只需往 Discord 粘贴一行即可分享，无链接失效风险，前后向兼容解析器还能自动吸收版本差异及纯 BOOTH 链接列表。

### 2. R-18 / 敏感内容控制与 AI 安全模式
- 支持按盒子和按资产标记 R-18，主列表一键切换过滤（全部显示 / 隐藏 R-18 / 仅显示 R-18）。
- 面向外部 AI（MCP / REST API）默认开启 **Safe 安全模式**：自动屏蔽 R-18 资产及对 AI 隐藏的盒子，并自动脱敏本地文件路径。

### 3. 内置 MCP Hub 与外部 REST API（`/mcp`, `/api/v1/*`）
- 支持 Claude Desktop、Cursor、本地 LLM 等外部 AI 搜索资产、查找兼容服装、生成穿搭 Credit 与获取库统计。
- 提供双通道 Bearer 认证（标准 Safe Token / 本地 LLM 完整访问 Token）、写入操作显式开关、CORS 白名单、审计日志以及**一键紧急全停（Kill Switch）**。

### 4. KonoAsset-Ext（本地桥接 · Web 仪表盘 · Chrome / Edge 扩展）
- **BOOTH / VTYLE 自动导入**：默认仅抓取已拥有项目（已购 / 仓库 / 礼物），自动忽略仅浏览未购买页面；支持从 Chrome / Edge 下载记录批量导入。
- **整理与维护**：规则自动分类、共通素体兼容展开、SHA-256 重复文件扫描、文件夹监控队列、多代元数据备份与部分/完整恢复。
- **VRChat / Unity 协同**：穿搭管理与 Credit 生成、`KonoAsset_Inbox` 发送至 Unity，以及 **Windows 全局快捷键（默认 `F9`）在 Unity 与 KonoAsset+Plus 间一键切换**。
- **整机迁移备份**：将盒子、穿搭、许可信息、标签规则与插件配置打包为单个文件，支持预览并迁移到新电脑。

### 5. 插件体系与 5 语言支持
- 沙箱插件系统（ZIP / 文件夹安装、内置主题包、权限标识、卸载时可选保留数据）。
- 本体与扩展全面支持 **5 种语言（日本語 / English / 한국어 / 简体中文 / 繁體中文）**；即使关闭本地桥接，Plus 本体翻译仍可离线工作。

---

## 部署方式与发行包选择

| 方式 / 发行包 | 定位 | 说明 |
|---|---|---|
| **A. 原版对接模式**（`KonoAsset-Ext` / **Addon ZIP**） | **默认推荐（日常使用）** | 保持官方原版 KonoAsset 与数据目录完全不变，挂载 `KonoAsset-Ext`（本地桥接、Web 仪表盘、Chrome / Edge 扩展、MCP 与插件），可安全跟随原版更新 |
| **B. 内置修改版主程序**（`KonoAsset+Plus` / **NSIS 安装包**） | **测试与验证专用** | 用于体验需要改动主程序界面的功能（主页盒子栏、R-18 一键过滤、主题等）的测试环境发行包。采用独立应用 ID（`dev.konoassets.plus.app`），建议首次启动选择 **“复制为 Plus 专用”** 或在隔离测试目录中使用 |

---

## 快速上手（Windows）

### 1. 启动标准模式（原版 KonoAsset + 对接扩展）
- 继续使用官方原版 KonoAsset，仅启动本地桥接：
  - 常规启动（对接原版数据）：`KonoAsset-Ext/Start_Windows.bat`（端口 `18321`，仪表盘 `http://127.0.0.1:18321`）
  - 隔离测试沙箱（不触碰正式数据）：`KonoAsset-Ext/Start_Windows_Test.bat`（端口 `18322`）

### 2. 连接 Chrome / Edge 浏览器扩展
1. 打开 `chrome://extensions`（Edge 为 `edge://extensions`）并开启 **开发者模式**。
2. 点击「加载已解压的扩展程序」，选择 `KonoAsset-Ext/extension`。
3. 打开仪表盘（`http://127.0.0.1:18321`），在设置页复制 **API Token** 并粘贴到扩展的 API Token 输入框中。
4. 图文离线安装指南：[`docs/extension-setup-guide.html`](extension-setup-guide.html)（5 语言 · 支持离线）。

### 3. 启动测试与验证版（NSIS 安装包 `KonoAsset+Plus`）
- 测试版主程序 + 扩展：`Start_KonoAsset_Plus.bat`（禁用扩展：`Start_KonoAsset_Plus.bat --no-ext`）
- 源码开发启动：`Start_KonoAsset_Dev.bat`

### 4. 开发构建与测试（开发者）
```powershell
# 桌面端开发运行 / 正式构建
cd KonoAsset-Plus
pnpm install
pnpm tauri dev
# pnpm tauri build

# 扩展与工作流验证测试（Python unittest）
cd ..\KonoAsset-Ext
python -m unittest discover -s tests -v

# Rust 桥接单元与兼容测试
cd rust-bridge
cargo test --locked
```

---

## 文档索引

| 文档 | 内容 |
|---|---|
| **[发行说明（`v0.2.0` · 5 语言）](RELEASE_NOTES_v0.2.md)** | 相对 `v0.1` 的变更（用户/开发者视角）、旧 Beta 撤回公告与 `v0.3+` macOS/Linux 路线图 |
| **[设置与使用指南（简体中文）](SETUP_GUIDE.zh-CN.md)** | 首次配置、库共存、浏览器扩展、盒子分享、R-18、MCP/AI 接入、迁移备份、FAQ |
| [`docs/compatibility.md`](compatibility.md) | 原版兼容性、库 UUID 管理、旧版迁移与升级检查清单（日文） |
| [`docs/extension-setup-guide.html`](extension-setup-guide.html) | Chrome / Edge 扩展图文安装指南（5 语言 · 离线） |
| [`docs/plugin-mcp-hybrid-design.md`](plugin-mcp-hybrid-design.md) | 插件与内置 MCP Hub 架构设计文档（日文） |
| [`FILE_MAP.md`](../FILE_MAP.md) | 完整源码文件地图、HTTP API 表、MCP 工具与 Rust Crate 索引 |
| [`KonoAsset-Ext/sample_plugins/AI_PLUGIN_DEV_GUIDE.md`](../KonoAsset-Ext/sample_plugins/AI_PLUGIN_DEV_GUIDE.md) | 插件作者与 AI 助手开发规范 |

---

## 注意事项

- `KonoAsset-Ext/Start_KonoAsset_Ext.bat` 仅供 WSL 开发环境使用。Windows 日常使用请运行 `Start_KonoAsset_Plus.bat` 或 `KonoAsset-Ext/Start_Windows.bat`。
- `plugin_data/`、`plugin_data_test/`、`test_konoasset_data/`、`*.sqlite3` 等运行时数据已通过 `.gitignore` 排除。请勿向他人泄露配置文件或 API Token。

---

## 再分发与修改政策及许可证

- **自由再分发与修改**：**只要不侵犯或妨碍原版 KonoAsset、图标原作者、各资产作者及各平台的权利、许可证或条款，即可无需事先许可自由修改、分支、二次发布与再分发。**
  - 再分发或修改时请遵守以下 3 点：① 保留 `LICENSE`（MIT）；② 使用或修改内置图标时按 `LICENSE (icon)`（CC BY 4.0）注明原作者与修改说明；③ 明确标注为非官方分支，避免误导用户向原版作者咨询。
- **代码**：[MIT License](../LICENSE)（原版 [KonoAsset](https://github.com/siloneco/KonoAsset) Copyright (c) 2025 siloneco and other contributors / KonoAsset+Plus & KonoAsset-Ext Copyright (c) 2026 contributors）。
- **应用图标**：[Creative Commons Attribution 4.0 International (CC BY 4.0)](https://creativecommons.org/licenses/by/4.0/)（完整协议见 [`LICENSE (icon)`](../LICENSE%20(icon))）。
  - 原作者：Copyright (c) 2025 Jan_kumaVRC, siloneco, Raifa21, pukorufu and other contributors（原项目：[siloneco/KonoAsset](https://github.com/siloneco/KonoAsset)）。
  - 修改说明：基于原版 KonoAsset 图标修改为蓝色渐变配色，并在右上角添加「＋」徽章。
  - 本非官方分支及修改后的图标不代表原作者或原版 KonoAsset 的认可或官方关联。
