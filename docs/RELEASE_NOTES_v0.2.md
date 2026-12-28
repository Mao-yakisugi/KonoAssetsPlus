# KonoAsset+Plus & KonoAsset-Ext `v0.2.0` Release Notes

[日本語](#日本語) | [English](#english) | [한국어](#한국어) | [简体中文](#简体中文) | [繁體中文](#繁體中文)

---

<a id="日本語"></a>
## 🇯🇵 日本語

> **⚠️ 重要なお知らせ：`v0.1.0-beta.1` / `v0.1.0-beta.2` の撤回（配布停止）について**  
> 旧 β 版（`v0.1.0-beta.1` / `v0.1.0-beta.2`）にはセキュリティ上の脆弱性が含まれていたため、**GitHub Releases およびリモートタグから配布を撤回（削除）しました**。  
> 旧 β 版をご利用中の方は、ただちに利用を停止し、本バージョン（`v0.2.0`）へアップデートしてください（あわせて、旧版で発行していた API / MCP トークンがある場合は再発行を推奨します）。

### 🖥️ 対応 OS と今後のロードマップ（macOS / Linux 対応予定）
- **`v0.2.0` の対応 OS**: **Windows 10 / 11（64-bit）専用**
- **今後の計画（`v0.3.0` 以降）**: **macOS / Linux 対応を必須マイルストーンとして必ず実装します。**  
  `v0.2.0` ではセキュリティ境界の抜本強化と Windows 実環境での安定化を最優先としたため Windows 専用リリースとしています。`v0.3` 以降では、現在 Windows API に依存している外部取得（WinHTTP）・権限保護（ACL）・ネイティブ確認・トレイ自動起動・配布バンドルをクロスプラットフォーム化し、macOS / Linux でも同等の安全性と機能で動作する形を目指します。

### 👤 使うユーザー目線の主な変更点（`v0.1` → `v0.2`）
1. **常駐・起動体験の改善（システムトレイ・最小化起動・自動起動）**
   - ウィンドウを閉じた際に**システムトレイへ常駐**できるようになり、常時すぐ呼び出せるようになりました。
   - `--minimized` での**最小化起動**および Windows 起動時の**スタートアップ自動起動**（設定画面から ON/OFF 可）に対応し、言語切替時はトレイメニューも即時更新されます。
2. **公式プラグインが 5 種 → 9 種へ大幅拡充（増分自動同期対応）**
   - 新たに 5 種を追加しました（既存データ・設定を保持したまま追加分を自動同期）：
     - `official-license-credits`（ライセンス整理・クレジット出力）
     - `official-github-importer`（GitHub リリース／リポジトリ取り込み補助）
     - `official-site-templates`（外部配布サイト向けテンプレート補助）
     - `official-unused-assets`（未使用・整理候補アセットの抽出）
     - `official-update-diff-view`（更新差分の確認ビュー）
   - 旧 `official-outfit-checklist` は `official-library-insights` へ統合しました。
3. **診断・検索・ダッシュボード・安定性の大幅改善**
   - **ライブラリヘルスチェック（診断 API：`GET/POST /api/assets/health-check`）** と **高度な検索クエリ（`GET/POST /api/assets/search`）** を REST API / MCP 連携向けに提供（`GET` は全件診断専用・URL クエリの `assetIds`/`assetId` や `POST` の単数形 `assetId`・非文字列混在は `400` で拒否し、部分診断は `POST` の文字列配列 `assetIds` を使用：省略/`null`＝全件・空配列 `[]`＝0 件。ディレクトリ走査上限［深さ 16・50,000 エントリ］超過で未検査部分が残った場合は `incomplete_scan` 警告＋`summary.incomplete` を計上）。`file:` 検索はアセット直下（深さ 0）から最大深さ 6 の実ファイル名のみを対象とし、空フォルダー名には一致しません（レスポンスに `fileSearchMaxDepth` を明示）。MCP の `konoasset.list_assets` は `query` がキーワード検索、タグ・カテゴリ・アバター等は専用引数（`tag` / `category` / `avatar` / `boxId`）を使用する仕様で、レスポンスに総一致数 `totalMatched`・返却数 `returnedCount`・打ち切り有無 `truncated` を返します。Web ダッシュボードの絞り込み検索欄でも API と同一仕様の `tag:` / `-tag:` / `cat:` / `type:` / `source:` / `file:` 構文に対応。
   - Web ダッシュボードを刷新し、サムネイル表示・トークン再入力導線・Chrome / Edge 拡張ペアリングを分かりやすく改善。
   - 旧 Python バックエンドを完全廃止し、**Rust 製単一バイナリ（`KonoAsset-Bridge.exe`）** のみで完結（※ Python 製サードパーティネイティブプラグイン利用時のみ Python 3 が必要）。
   - `Program Files` 等の読み取り専用フォルダ配置や **OneDrive 等のクラウド同期フォルダ配下**でも安定動作するよう修正し、アセットボックス・エクスプローラー表示・Unity 往復切替（`F9`）・外部ブリッジ重複通知などの実運用バグを多数解消しました。
4. **セキュリティとデータ保護の大幅強化**
   - 設定変更・プラグイン管理・一括更新などの重要操作時に **Windows ネイティブ確認ダイアログ** を必須化。
   - 外部 AI（MCP / REST API）連携時の **Safe モード（R-18 遮断・ローカルパス秘匿）** の保護と競合ガードを強化。
   - 自動アップデートは署名検証を厳格化し、不正な更新マニフェストを拒否する設計（フェイルクローズ）へ強化。
   - ZIP 展開・ファイル削除・BOOTH 取得時のパス安全性とデータ保護を強化。
5. **`v0.1` からの移行時のご注意**
   - 更新前にデータフォルダを別場所へバックアップし、ブラウザ拡張（`KonoAsset-Ext/extension`）を再読み込みのうえ再ペアリングしてください。本体自動起動と手動 `Start_Bridge.bat` の同時起動は避けてください。

### 🛠️ 開発者・プラグイン制作者目線の変更点（`v0.1` → `v0.2`）
1. **バックエンド完全 Rust 単一化**: 旧 Python バックエンド（`KonoAsset-Ext/backend/*.py` 約 30 モジュール）と旧テスト・文書を完全撤去し、`KonoAsset-Ext/rust-bridge`（`axum` + `rusqlite` + `tokio`）へ一本化。ランチャーの引数展開・旧待機処理を撤去し、読み取り専用環境での `%LOCALAPPDATA%` フォールバックを追加。
2. **多層セキュリティ境界（Defense in Depth）**:
   - `shared/bridge_security/`（`safe_path.rs` / `win_acl.rs` / `secrets.rs`）で Verbatim パス正規化・Windows リパースタグ精密判定（シンボリックリンク／ジャンクション遮断＋OneDrive クラウドプレースホルダ分離許可）・ACL 保護を単一正本化。
   - Tauri 汎用プロキシを明示許可リスト（`PROXY_ROUTES`・メソッド限定）へ制限し、特権 POST の OS ネイティブ確認必須化、Job Object 子プロセス管理、HMAC チャレンジによるブリッジ真正性検証、本体直接アトミック一括更新（`bulk_update`）を実装。
   - 拡張・ダッシュボード・同梱プラグインから `innerHTML` を撤去し DOM API 化、CSP ハッシュ／nonce 制限、プラグイン切替時の実行方式・内容ハッシュ照合、テーマメディアの 1 MiB 検証付きストリーミング取得、Updater のフェイルクローズ検証を導入。
3. **大規模リファクタリング＆CI 強化**: 1,000 行超の `rust-bridge` モジュール・`tauri/src/command/bridge/*`・`StatusBarBoxPopover`・`dashboard.js`（6 分割）・同梱プラグインを責務分割。`RUSTFLAGS="-D warnings"` / `clippy -- -D warnings`、Rust 単体＆互換テスト、Vitest、CJS 統合／衛生テスト、`verify:plus` / `verify:updater-config` / `verify:bridge-sync` / `verify:dist-sync` を CI ゲート化。
4. **`v0.3` 以降の macOS / Linux 化に向けた技術メモ**: 抽象化対象は外部 HTTP（WinHTTP → クロスプラットフォーム TLS）、ファイル権限保護（Win32 ACL → POSIX `0600`/`0700`）、デスクトップ統合（ネイティブ確認・LaunchAgent/XDG 自動起動・子プロセス管理・ホットキー／Unity 切替）、バンドル構成（`.dmg`/`.AppImage`/`.deb`）。

---

<a id="english"></a>
## 🇺🇸 English

> **⚠️ Important Security Notice: Withdrawal of `v0.1.0-beta.1` and `v0.1.0-beta.2`**  
> Earlier beta builds (`v0.1.0-beta.1` and `v0.1.0-beta.2`) contained security vulnerabilities and have been **withdrawn (deleted) from GitHub Releases and remote tags**.  
> If you are using an earlier beta, please stop using it immediately, upgrade to **`v0.2.0`**, and rotate any API / MCP tokens issued under v0.1.

### 🖥️ Supported OS & Roadmap (macOS / Linux Planned)
- **Supported OS in `v0.2.0`**: **Windows 10 / 11 (64-bit) only**
- **Roadmap (`v0.3.0` and later)**: **Official macOS and Linux support is a committed priority for `v0.3+`.**  
  `v0.2.0` focused first on deep security hardening and Windows production stability. Starting in `v0.3`, Windows-specific layers (WinHTTP, Win32 ACLs, native confirmation dialogs, startup autostart, window switching, and packaging) will be abstracted for cross-platform parity on macOS and Linux.

### 👤 User-Facing Changes (`v0.1` → `v0.2`)
1. **System Tray, Minimized Launch & Autostart**: Close-to-tray residency, `--minimized` startup flag, Windows startup autostart toggle in Settings, and live tray menu language updates.
2. **Official Plugins Expanded (5 → 9, with Incremental Sync)**: Added `official-license-credits`, `official-github-importer`, `official-site-templates`, `official-unused-assets`, and `official-update-diff-view`; folded `official-outfit-checklist` into `official-library-insights`. Existing plugin settings and data are preserved across updates.
3. **Health Checks, Rich Search, Refreshed Dashboard & Stability**: Added library health diagnostics (`GET/POST /api/assets/health-check`, where `assetIds`/`assetId` URL query parameters, singular `assetId`, and non-string array entries are rejected with `400`, while `POST` supports string-array `assetIds` targeting with omitted/`null` = all and `[]` = 0; scans hitting directory traversal limits [depth 16 / 50,000 entries] emit an `incomplete_scan` warning and increment `summary.incomplete`) and advanced search queries (`GET/POST /api/assets/search`, where `file:` matches real filenames up to depth 6 from the asset root—excluding directory names—and reports `fileSearchMaxDepth`) for REST API / MCP integrations (in MCP `konoasset.list_assets`, `query` performs plain keyword matching while `tag` / `category` / `avatar` / `boxId` handle structured filters, returning `totalMatched`, `returnedCount`, and `truncated`; Web Dashboard filter also uses the same `tag:` / `-tag:` / `cat:` / `type:` / `source:` / `file:` syntax), refreshed the Web Dashboard (thumbnails, token re-prompt, streamlined Chrome/Edge extension pairing), completely removed the legacy Python backend in favor of the standalone Rust binary (`KonoAsset-Bridge.exe`), and fixed real-world issues on OneDrive cloud folders, read-only `Program Files` installs, Asset Boxes, Explorer reveal, Unity `F9` switching, and duplicate bridge detection.
4. **Major Security Hardening**: Mandatory native Windows confirmation dialogs for privileged actions (settings, plugin changes, bulk updates), hardened Safe Mode for MCP/REST AI integrations, fail-closed signed updater verification, and hardened ZIP extraction, file deletion, and BOOTH fetching.
5. **Migration Notes from `v0.1`**: Back up your library folder before upgrading, reload the unpacked browser extension (`KonoAsset-Ext/extension`) and re-pair with a fresh token, and avoid running manual `Start_Bridge.bat` simultaneously with the managed app bridge.

### 🛠️ Developer & Plugin Author Changes (`v0.1` → `v0.2`)
1. **Single Rust Backend Architecture**: Removed the entire legacy Python backend (`KonoAsset-Ext/backend/*.py`, ~30 modules) and legacy tests/docs, unifying on `KonoAsset-Ext/rust-bridge` (`axum` + `rusqlite` + `tokio`) with read-only install `%LOCALAPPDATA%` fallback in launchers.
2. **Defense-in-Depth Security Boundaries**:
   - Unified OS path normalization, Windows reparse-tag inspection (blocking symlinks/junctions while allowing OneDrive cloud placeholders), and Win32 ACL protection in `shared/bridge_security/`.
   - Enforced an explicit method-scoped Tauri proxy allowlist (`PROXY_ROUTES`), native confirmation on privileged POSTs, Windows Job Object child lifecycle binding, HMAC challenge bridge verification, and atomic `bulk_update` directly against `AssetStorage`.
   - Removed `innerHTML` across the extension, dashboard, and bundled plugins in favor of DOM APIs; tightened CSP (hashes/nonces), added plugin runner & content-hash verification on toggle, 1 MiB verified chunk streaming for theme media, and fail-closed updater config checks.
3. **Large-Scale Refactoring & CI Gates**: Split oversized modules (`rust-bridge`, `tauri/src/command/bridge/*`, `StatusBarBoxPopover`, `dashboard.js` into 6 modules, bundled plugins) and enforced `RUSTFLAGS="-D warnings"`, `clippy -- -D warnings`, Rust unit & compatibility suites, Vitest, Node CJS integration/hygiene tests, and `verify:plus` / `verify:updater-config` / `verify:bridge-sync` / `verify:dist-sync`.
4. **Technical Notes for `v0.3+` macOS / Linux Support**: Target abstraction boundaries include HTTP client (`web.rs`), POSIX `0600`/`0700` file ACLs, native confirmation & LaunchAgent/XDG autostart, process lifecycle/hotkeys, and `.dmg`/`.AppImage`/`.deb` bundling.

---

<a id="한국어"></a>
## 🇰🇷 한국어

> **⚠️ 중요 보안 안내: `v0.1.0-beta.1` / `v0.1.0-beta.2` 철회(배포 중단)**  
> 이전 베타 버전(`v0.1.0-beta.1` / `v0.1.0-beta.2`)에서 보안 취약점이 확인되어 **GitHub Releases 및 원격 태그에서 배포를 철회(삭제)**했습니다.  
> 이전 베타를 사용 중이라면 즉시 사용을 중단하고 **`v0.2.0`** 으로 업데이트한 뒤, 기존에 발급한 API / MCP 토큰을 재발급해 주세요.

### 🖥️ 지원 OS 및 로드맵 (macOS / Linux 지원 예정)
- **`v0.2.0` 지원 OS**: **Windows 10 / 11 (64-bit) 전용**
- **향후 계획 (`v0.3.0` 이후)**: **macOS / Linux 지원을 필수 마일스톤으로 반드시 구현할 예정입니다.**  
  `v0.2.0`에서는 보안 경계 강화와 Windows 실사용 안정화를 최우선으로 진행했습니다. `v0.3` 이후에는 Windows 전용 계층(WinHTTP, Win32 ACL, 네이티브 확인 대화상자, 시작 프로그램 등록, 패키징 등)을 크로스 플랫폼화하여 macOS / Linux에서도 동등한 보안과 기능을 제공할 계획입니다.

### 👤 사용자 관점 주요 변경 사항 (`v0.1` → `v0.2`)
1. **시스템 트레이 상주·최소화 실행·자동 실행 지원**: 창 닫기 시 트레이 상주, `--minimized` 실행, Windows 시작 시 자동 실행 설정 및 언어 변경 시 트레이 메뉴 즉시 반영을 지원합니다.
2. **공식 플러그인 대폭 확충 (5종 → 9종, 증분 자동 동기화)**: `official-license-credits`, `official-github-importer`, `official-site-templates`, `official-unused-assets`, `official-update-diff-view` 5종을 추가하고, 기존 체크리스트는 `official-library-insights`로 통합했습니다(기존 데이터 유지).
3. **진단·고급 검색·대시보드 개편 및 안정성 개선**: REST API / MCP 연계용 라이브러리 상태 진단(`GET/POST /api/assets/health-check`, URL 쿼리 `assetIds`/`assetId`·단수형 `assetId`·비문자열 요소 혼재는 `400`으로 거부하며, 부분 진단은 `POST`의 문자열 배열 `assetIds` 사용: 생략/`null` 시 전체·`[]` 시 0건; 디렉터리 탐색 한도[깊이 16 / 50,000항목] 초과 시 `incomplete_scan` 경고 및 `summary.incomplete` 집계) 및 고급 검색 쿼리(`GET/POST /api/assets/search`, `file:` 검색은 에셋 루트 기준 최대 깊이 6의 실제 파일명만 대상으로 하며 빈 폴더명에는 일치하지 않고 `fileSearchMaxDepth` 반환) 추가(MCP `konoasset.list_assets`의 `query`는 일반 키워드 검색이며 태그·카테고리 등은 전용 인자 `tag` / `category` / `avatar` / `boxId`를 사용하고 `totalMatched` / `returnedCount` / `truncated`를 반환; Web 대시보드 검색창도 API와 동일한 `tag:` / `-tag:` / `cat:` / `type:` / `source:` / `file:` 구문 지원), Web 대시보드 개편(썸네일·토큰 재입력·브라우저 확장 페어링 개선), 구 Python 백엔드 완전 제거 및 단일 Rust 바이너리(`KonoAsset-Bridge.exe`) 통일, OneDrive·읽기 전용 `Program Files` 환경·박스·탐색기 열기·Unity `F9` 전환 관련 오류를 대거 수정했습니다.
4. **보안 및 데이터 보호 대폭 강화**: 설정 변경·플러그인 관리·일괄 업데이트 등 중요 작업 시 Windows 네이티브 확인 대화상자 필수화, MCP/REST Safe 모드 보호 강화, 서명 검증 기반 Fail-Closed 자동 업데이트, ZIP 압축 해제·파일 삭제·BOOTH 조회 경로 보호 강화.
5. **`v0.1` 마이그레이션 주의사항**: 업데이트 전 데이터 폴더를 별도 백업하고, 브라우저 확장(`KonoAsset-Ext/extension`)을 다시 로드한 뒤 재페어링해 주세요. 본체 관리 브리지와 수동 `Start_Bridge.bat` 동시 실행은 피해 주세요.

### 🛠️ 개발자·플러그인 제작자 관점 변경 사항 (`v0.1` → `v0.2`)
1. **Rust 단일 백엔드 통합**: 구 Python 백엔드(`KonoAsset-Ext/backend/*.py` 약 30개 모듈)와 구 테스트·문서를 완전 제거하고 `KonoAsset-Ext/rust-bridge`(`axum` + `rusqlite` + `tokio`)로 단일화했습니다.
2. **심층 방어(Defense in Depth) 보안 경계**: `shared/bridge_security/`에서 Verbatim 경로 정규화·Windows Reparse 태그 정밀 판별(심볼릭 링크/정션 차단 + OneDrive 클라우드 플레이스홀더 허용)·Win32 ACL을 단일 정본화했습니다. Tauri 프록시 허용 목록(`PROXY_ROUTES`), 특권 POST 네이티브 확인, Job Object 프로세스 연동, HMAC 브리지 검증, `AssetStorage` 직접 원자적 일괄 업데이트(`bulk_update`), `innerHTML` 제거 및 DOM API화, CSP 해시/nonce 제한, 플러그인 내용 해시 검증, 테마 미디어 1 MiB 청크 검증, Fail-Closed 업데이터 검증을 도입했습니다.
3. **대규모 리팩터링 및 CI 강화**: `rust-bridge`, `tauri/src/command/bridge/*`, `StatusBarBoxPopover`, `dashboard.js`(6분할), 동봉 플러그인을 책임별로 분리하고 `RUSTFLAGS="-D warnings"`, `clippy`, Rust/Vitest/CJS/동기화 검증 게이트를 전면 적용했습니다.
4. **`v0.3+` macOS / Linux 대응 기술 메모**: HTTP 클라이언트(WinHTTP → 크로스 플랫폼 TLS), POSIX `0600`/`0700` 권한 보호, LaunchAgent/XDG 자동 실행, 네이티브 확인·단축키 및 `.dmg`/`.AppImage`/`.deb` 번들링을 추상화할 예정입니다.

---

<a id="简体中文"></a>
## 🇨🇳 简体中文

> **⚠️ 重要安全公告：`v0.1.0-beta.1` / `v0.1.0-beta.2` 已撤回（停止分发）**  
> 由于早期测试版（`v0.1.0-beta.1` / `v0.1.0-beta.2`）存在安全漏洞，我们已**从 GitHub Releases 和远程标签中撤回（删除）相关分发包**。  
> 若您仍在使用旧测试版，请立即停止使用并升级至 **`v0.2.0`**，同时建议重新生成旧版中签发的 API / MCP 令牌。

### 🖥️ 支持的操作系统与路线图（计划支持 macOS / Linux）
- **`v0.2.0` 支持系统**：**仅限 Windows 10 / 11（64 位）**
- **后续计划（`v0.3.0` 及以后）**：**将在 `v0.3+` 中正式把 macOS / Linux 支持作为必选目标落地。**  
  `v0.2.0` 优先完成了深度安全加固与 Windows 实际环境稳定性修复；从 `v0.3` 起将把目前依赖 Windows API 的网络请求（WinHTTP）、权限保护（ACL）、原生确认框、开机自启与打包流程抽象为跨平台实现。

### 👤 普通用户视角主要变更（`v0.1` → `v0.2`）
1. **系统托盘常驻、最小化启动与开机自启**：支持关闭窗口后常驻托盘、`--minimized` 最小化启动、设置内开关 Windows 开机自启，以及切换语言时即时刷新托盘菜单。
2. **官方插件从 5 款扩充至 9 款（支持增量自动同步）**：新增 `official-license-credits`、`official-github-importer`、`official-site-templates`、`official-unused-assets`、`official-update-diff-view`，并将旧清单插件整合进 `official-library-insights`（升级时自动保留现有配置与数据）。
3. **诊断、高级搜索、仪表盘焕新与稳定性提升**：面向 REST API / MCP 集成新增素材库健康诊断（`GET/POST /api/assets/health-check`，URL 查询参数 `assetIds`/`assetId`、单数键 `assetId` 及非字符串数组元素均返回 `400`，局部诊断请使用 `POST` 的字符串数组 `assetIds`：省略/`null` 为全量、空数组 `[]` 为 0 项；若超出目录遍历上限［深度 16 / 50,000 项］则输出 `incomplete_scan` 警告并计入 `summary.incomplete`）与高级搜索查询（`GET/POST /api/assets/search`，`file:` 仅匹配素材根目录起最多深度 6 层的实际文件名，不匹配空文件夹名，并返回 `fileSearchMaxDepth`）；MCP 的 `konoasset.list_assets` 中 `query` 为关键词检索，标签/分类/模型等请使用专用参数（`tag` / `category` / `avatar` / `boxId`），并返回总匹配数 `totalMatched`、返回数 `returnedCount` 与截断标记 `truncated`；Web 仪表盘筛选框同步采用与 API 一致的 `tag:` / `-tag:` / `cat:` / `type:` / `source:` / `file:` 语法；升级 Web 仪表盘（缩略图、令牌重输引导、Chrome/Edge 扩展一键配对）；彻底移除旧 Python 后端，仅靠单一 Rust 二进制（`KonoAsset-Bridge.exe`）运行；修复 OneDrive 云目录、`Program Files` 只读目录、素材盒、资源管理器打开、Unity `F9` 切换及重复桥接检测等问题。
4. **安全性与数据保护大幅增强**：修改设置、管理插件、批量更新等特权操作强制弹出 Windows 原生确认框；加固 MCP / REST 的 Safe 模式（R-18 隔离与本地路径脱敏）；严格执行签名校验的自动更新（Fail-Closed）；强化 ZIP 解压、文件删除与 BOOTH 抓取的路径安全。
5. **从 `v0.1` 迁移注意事项**：升级前请先备份数据文件夹；在浏览器中重新加载 `KonoAsset-Ext/extension` 并使用新令牌重新配对；请勿在主程序自动管理桥接的同时手动启动 `Start_Bridge.bat`。

### 🛠️ 开发者与插件作者视角变更（`v0.1` → `v0.2`）
1. **彻底统一为单一 Rust 后端**：删除旧 Python 后端（`KonoAsset-Ext/backend/*.py` 约 30 个模块）与历史遗留测试/文档，统一至 `KonoAsset-Ext/rust-bridge`（`axum` + `rusqlite` + `tokio`），并为只读安装目录增加 `%LOCALAPPDATA%` 回退。
2. **纵深防御（Defense in Depth）安全边界**：通过 `shared/bridge_security/` 统一 Verbatim 路径规范化、Windows 重解析点标签精准判定（拦截符号链接/联接点同时兼容 OneDrive 云占位符）与 Win32 ACL 保护；实施 Tauri 代理显式白名单（`PROXY_ROUTES`）、特权 POST 原生确认、Job Object 子进程绑定、HMAC 桥接真伪校验与直连 `AssetStorage` 的原子批量更新（`bulk_update`）；全量移除扩展/仪表盘/插件中的 `innerHTML` 并改用 DOM API，强化 CSP（哈希/nonce）、插件内容哈希校验、主题媒体 1 MiB 分块校验与 Fail-Closed 更新配置校验。
3. **大规模重构与 CI 门禁**：拆分超千行 Rust 模块、`tauri/src/command/bridge/*`、`StatusBarBoxPopover`、`dashboard.js`（拆为 6 个模块）与内置插件；全面启用 `RUSTFLAGS="-D warnings"`、`clippy`、Rust 单元与兼容测试、Vitest、Node CJS 集成/卫生测试及 `verify:*` 同步校验。
4. **`v0.3+` macOS / Linux 跨平台技术备忘**：主要抽象层包括跨平台 TLS HTTP 客户端、POSIX `0600`/`0700` 权限保护、LaunchAgent/XDG 自启、原生确认与热键以及 `.dmg`/`.AppImage`/`.deb` 打包。

---

<a id="繁體中文"></a>
## 🇹🇼 繁體中文

> **⚠️ 重要安全公告：`v0.1.0-beta.1` / `v0.1.0-beta.2` 已撤回（停止發布）**  
> 由於舊測試版（`v0.1.0-beta.1` / `v0.1.0-beta.2`）含有安全性漏洞，我們已**從 GitHub Releases 與遠端標籤中撤回（刪除）舊版檔案**。  
> 若您仍在使用舊測試版，請立即停止使用並升級至 **`v0.2.0`**，同時建議重新簽發舊版使用的 API / MCP 權杖。

### 🖥️ 支援作業系統與未來規劃（預定支援 macOS / Linux）
- **`v0.2.0` 支援系統**：**僅支援 Windows 10 / 11（64 位元）**
- **後續規劃（`v0.3.0` 以後）**：**我們已確定將 macOS / Linux 支援列為 `v0.3+` 的必要目標。**  
  `v0.2.0` 優先完成深度安全性強化與 Windows 實機穩定度修正；自 `v0.3` 起將把目前相依於 Windows API 的外部擷取（WinHTTP）、權限保護（ACL）、原生確認視窗、開機自動啟動與封裝流程抽象化為跨平台實作。

### 👤 一般使用者視角主要變更（`v0.1` → `v0.2`）
1. **系統匣常駐、最小化啟動與開機自動啟動**：支援關閉視窗後常駐系統匣、`--minimized` 最小化啟動、於設定中切換 Windows 開機自動啟動，並於切換語系時即時更新系統匣選單。
2. **官方外掛由 5 款擴充至 9 款（支援增量自動同步）**：新增 `official-license-credits`、`official-github-importer`、`official-site-templates`、`official-unused-assets`、`official-update-diff-view`，並將舊清單外掛整併至 `official-library-insights`（保留既有設定與資料）。
3. **診斷、進階搜尋、儀表板更新與穩定性大幅提升**：針對 REST API / MCP 整合新增素材庫健康檢查（`GET/POST /api/assets/health-check`，URL 查詢參數 `assetIds`/`assetId`、單數鍵 `assetId` 及非字串陣列元素均回傳 `400`，指定項目掃描請改用 `POST` 的字串陣列 `assetIds`：省略/`null` 為全數、空陣列 `[]` 為 0 筆；若超出目錄掃描上限［深度 16 / 50,000 筆］則回報 `incomplete_scan` 警告並計入 `summary.incomplete`）與進階搜尋語法（`GET/POST /api/assets/search`，`file:` 僅比對素材根目錄起最大深度 6 層的實際檔名，不比對空資料夾名稱，並回傳 `fileSearchMaxDepth`）；MCP 的 `konoasset.list_assets` 中 `query` 為關鍵字比對，標籤/分類/模型等請使用專用參數（`tag` / `category` / `avatar` / `boxId`），並回傳總符合數 `totalMatched`、回傳數 `returnedCount` 與截斷旗標 `truncated`；Web 儀表板篩選欄同步採用與 API 一致的 `tag:` / `-tag:` / `cat:` / `type:` / `source:` / `file:` 語法；翻新 Web 儀表板（縮圖、權杖重輸引導、Chrome/Edge 擴充功能配對）；徹底移除舊 Python 後端，僅以單一 Rust 執行檔（`KonoAsset-Bridge.exe`）運作；修正 OneDrive 雲端資料夾、`Program Files` 唯讀目錄、素材盒、檔案總管開啟、Unity `F9` 切換與重複橋接偵測等問題。
4. **安全性與資料保護強化**：變更設定、管理外掛、批次更新等重要操作皆須經 Windows 原生確認視窗核准；強化 MCP / REST 的 Safe 模式（R-18 隔離與本機路徑遮蔽）；嚴格執行簽章驗證之自動更新（Fail-Closed）；強化 ZIP 解壓、檔案刪除與 BOOTH 擷取之路徑防護。
5. **自 `v0.1` 升級注意事項**：更新前請先備份資料夾；重新載入瀏覽器擴充功能（`KonoAsset-Ext/extension`）並以新權杖重新配對；請避免在主程式自動管理橋接的同時手動執行 `Start_Bridge.bat`。

### 🛠️ 開發者與外掛作者視角變更（`v0.1` → `v0.2`）
1. **全面單一化為 Rust 後端**：移除舊 Python 後端（`KonoAsset-Ext/backend/*.py` 約 30 個模組）與舊版測試/文件，統一由 `KonoAsset-Ext/rust-bridge`（`axum` + `rusqlite` + `tokio`）承擔，並於唯讀安裝路徑提供 `%LOCALAPPDATA%` 備援。
2. **多層防禦（Defense in Depth）安全邊界**：透過 `shared/bridge_security/` 統一 Verbatim 路徑正規化、Windows 重解析點標籤精準判斷（阻擋符號連結/接點同時相容 OneDrive 雲端預留位置）與 Win32 ACL 保護；實作 Tauri 代理明確白名單（`PROXY_ROUTES`）、特權 POST 原生確認、Job Object 子程序生命週期管理、HMAC 橋接真實性驗證與直連 `AssetStorage` 之原子批次更新（`bulk_update`）；全面移除擴充/儀表板/內建外掛的 `innerHTML` 並改以 DOM API 建構，強化 CSP（雜湊/nonce）、外掛內容雜湊查核、主題媒體 1 MiB 分段驗證與 Fail-Closed 更新設定查核。
3. **大規模重構與 CI 品質把關**：拆分超過千行之 Rust 模組、`tauri/src/command/bridge/*`、`StatusBarBoxPopover`、`dashboard.js`（6 模組化）與內建外掛；全面套用 `RUSTFLAGS="-D warnings"`、`clippy`、Rust 單元與相容測試、Vitest、Node CJS 整合/衛生測試及 `verify:*` 同步驗證。
4. **`v0.3+` macOS / Linux 跨平台技術備忘**：主要抽象對象涵蓋跨平台 TLS HTTP 客戶端、POSIX `0600`/`0700` 檔案權限、LaunchAgent/XDG 自動啟動、原生確認與快捷鍵，以及 `.dmg`/`.AppImage`/`.deb` 打包。
