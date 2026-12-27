# KonoAssets+Plus All-in-One ファイルマップ（FILE_MAP.md）

> **目的**: あとから機能追加・不具合修正・UI調整をするときに「どのファイルに何が入っているか」をすぐ特定するためのファイル別マップです。  
> **対象ルート**: `KonoAssetsPlus_AllInOne/`（更新日: 2026-12-23 / Phase 4B）  
> **構成**: `KonoAsset-Plus/`（Tauri + React + Rust 本体）と `KonoAsset-Ext/`（Rust 単一バイナリ `KonoAsset-Bridge.exe`［Python 不要］＋開発/互換テスト用 `backend/*.py`＋Chrome 拡張＋Web ダッシュボード＋プラグイン基盤）の 2 本立て。

---

## 0. 逆引きクイックガイド（「ここを直したい時はこのファイル」）

| やりたいこと・直したい箇所 | 主な編集対象ファイル |
|---|---|
| トップ画面のボックスバー・ボックス作成/削除・Discord短縮共有コード/JSONの書き出し＆インポート・R-18フィルター | `KonoAsset-Plus/src/components/models/box-bar/StatusBarBoxPopover.tsx`<br>`KonoAsset-Plus/src/components/models/box-bar/AssetBoxBar.tsx`<br>`KonoAsset-Plus/src/components/models/box-bar/AssetQuickBoxButton.tsx`<br>`KonoAsset-Plus/src/stores/AssetBoxStore/index.ts` |
| ボックス共有コード（`KAPB:...`）の圧縮・復元・前後互換パーサー | `KonoAsset-Ext/backend/box_share_codec.py` |
| 設定画面の拡張機能、プラグイン、MCP・外部 REST API、移行、テーマ、ショートカット | `KonoAsset-Plus/plus/`（機能別の編集先は 3-2 を参照） |
| プラグイン用 iframe サンドボックスのホスト側通信 | `KonoAsset-Plus/public/plus-plugins.js`<br>`KonoAsset-Ext/extension/plugin-frame.js` |
| Webダッシュボード画面（一括整理・自動分別・BOOTH/VTYLE・DL履歴・コーデ・Unity・更新・監視・バックアップ・設定） | `KonoAsset-Ext/extension/dashboard.html`<br>`KonoAsset-Ext/extension/dashboard.js` |
| ローカルHTTPサーバーの API エンドポイント追加・認証・CORS | `KonoAsset-Ext/backend/server.py` |
| MCP ツール・外部 REST API (`/api/v1/*`)・OpenAPI・AIプロンプト | `KonoAsset-Ext/backend/mcp_server.py` |
| R-18 / センシティブ判定・外部AI向け秘匿サニタイズ | `KonoAsset-Ext/backend/sensitive_filter.py` |
| サイドカー SQLite DB（ボックス・ライセンス・ハッシュ・コーデ・履歴・監査等） | `KonoAsset-Ext/backend/hash_index.py` |
| プラグイン読み込み・権限管理・同梱パック・アンインストール | `KonoAsset-Ext/backend/plugin_loader.py`<br>`KonoAsset-Ext/backend/plugin_process_manager.py` |
| お引っ越し丸ごとバックアップ（エクスポート/プレビュー/インポート） | `KonoAsset-Ext/backend/migration_bundle.py` |
| 言語追加・翻訳（韓国語・繁体字・拡張UI文言） | `KonoAsset-Plus/public/plus-locales/*.json`<br>`KonoAsset-Ext/extension/locales/*.json`<br>`KonoAsset-Plus/src/components/context/LocalizationContext/plus.ts` |
| KonoAsset+Plus 本体の保存先切替・本家とのデータ共存（Rust） | `KonoAsset-Plus/src-backend/tauri/src/library.rs` |

---

## 1. リポジトリ直下・ドキュメント・CI

| ファイルパス | 中身・役割 |
|---|---|
| `README.md` | プロジェクト全体の概要・最新機能・クイックスタート（日本語メイン・5言語切替リンク付） |
| `README_ALL_IN_ONE.txt` | All-in-One パッケージ利用者向けの起動・認証・使い方テキスト |
| `FILE_MAP.md` | 本ファイル（全ファイルの役割マップ） |
| `LICENSE` | ライセンス表記（MIT ベース） |
| `.gitignore` | Git 除外設定 |
| `compare_upstream.py` | 本家 `KonoAsset-develop` と `KonoAsset-Plus` のソース差分を非破壊比較するスクリプト |
| `Start_KonoAsset_Plus.bat` | 本番/配布パッケージ向け統合ランチャー（`--no-ext` 指定でブリッジ無し起動に対応） |
| `Start_KonoAsset_Dev.bat` | 開発用ランチャー（ブリッジ起動確認＋`KonoAsset-Plus` 開発起動） |
| `docs/README.{en,ko,zh-CN,zh-TW}.md` | 英語・韓国語・簡体字・繁体字版の多言語 README（日本語は直下 `README.md`） |
| `docs/SETUP_GUIDE.{ja,en,ko,zh-CN,zh-TW}.md` | 5 言語対応の設定・使い方総合ガイド（初回起動・本家共存・拡張・ボックス共有・R-18・MCP・移行・FAQ） |
| `docs/compatibility.md` | 本家 KonoAsset とのデータ互換・保存先・共存運用ガイド |
| `docs/extension-setup-guide.html` | Chrome / Edge 拡張機能の導入手順ページ（HTML） |
| `docs/plugin-mcp-hybrid-design.md` | ハイブリッドプラグイン＆内蔵 MCP ハブ（Phase 3）設計書 |
| `docs/review-results.md` | 過去レビューで修正した不具合と原因・対策の記録 |
| `docs/upstream-differences.txt` | 本家との差分ファイル一覧スナップショット |
| `.github/workflows/test-backend.yml` | GitHub Actions によるバックエンド自動テストワークフロー |

---

## 2. `KonoAsset-Ext/`（Rust ブリッジ `KonoAsset-Bridge.exe`・開発用 Python・拡張機能・プラグイン）

### 2-1. 起動バッチ・案内ファイル

| ファイルパス | 中身・役割 |
|---|---|
| `KonoAsset-Ext/README.md` | KonoAsset-Ext 単体の仕様・セットアップ説明（Windows 配布版は Python 不要） |
| `KonoAsset-Ext/README_メインPCでの使い方.txt` | Windows 実機での起動・運用メモ |
| `KonoAsset-Ext/Start_Bridge.bat` | ローカルブリッジ単体起動（`KonoAsset-Bridge.exe` 最優先、開発時のみ `backend\server.py` 存在下で Python フォールバック） |
| `KonoAsset-Ext/Start_Windows.bat` | Windows 通常起動用（`KonoAsset-Bridge.exe --open` を優先起動し、自動でダッシュボードを開く） |
| `KonoAsset-Ext/Start_Windows_Test.bat` | テスト用分離環境（`KONOASSET_TEST_ROOT`・ポート 18322）での Windows 起動用（`KonoAsset-Bridge.exe --open` 優先） |
| `KonoAsset-Ext/Start_KonoAsset_Ext.bat` | 開発専用（WSL 経由ブリッジ起動ランチャー） |
| `KonoAsset-Ext/KonoAsset-Bridge.exe` | Windows x64 単一バイナリ（Rust 製・`crt-static`・配布物同梱対象・Git 管理外） |
| `KonoAsset-Ext/rust-bridge/` | Rust ブリッジのソースコード・テスト・ビルド構成（詳細: `rust-bridge/README.md`） |

現行の HTTP 処理は `KonoAsset-Ext/rust-bridge/src/http/` にあります。`routes.rs` にメソッド、経路、認可、処理先、ライブラリの照合要否を登録し、`tests/matrix.rs` に独立した期待値を追加します。`policy.rs` は認可と CORS、`sessions.rs` は交換コードとセッション、`transport.rs` と `handler.rs` はリクエストの受信と実行を担当します。

### 2-2. 旧 `KonoAsset-Ext/backend/` の対応表（Python 実装は削除済み）

| ファイル | 行数 | 中身・主な責務 |
|---|---:|---|
| `__init__.py` | 1 | `backend` パッケージ初期化 |
| `server.py` | 3506 | **ローカル HTTP REST API サーバー本体**（標準ライブラリのみ・ポート 18321 既定）。認証（セッション/トークン）、CORS、全 `/api/*`・`/api/v1/*`・`/mcp`・`/plugin-frame`・静的配信を統括 |
| `plugin_loader.py` | 1821 | **サンドボックス型プラグイン基盤（Phase 1〜3）**。マニフェスト検証、権限評価、ZIP/フォルダ/ファイル導入、同梱パック導入、アンインストール（データ保持/削除・孤立ストレージ管理）、設定/KV 読み書き |
| `hash_index.py` | 1376 | **SQLite サイドカー DB（`SidecarDB`）**。アセットの SHA-256 ハッシュ重複管理、ボックス定義/所属/順序、R-18 フラグ、ライセンス情報、BOOTH 巡回リスト、監視キュー、コーデ、Unity 送信履歴、拡張メタ情報などを永続化 |
| `mcp_server.py` | 922 | **内蔵 MCP ハブ＆外部 REST API v1 サービス層**。JSON-RPC (`/mcp`) ツール群、`/api/v1/*` ハンドラ、OpenAPI JSON 生成、AI 連携プロンプト生成、監査ログ記録、緊急全停止（kill-switch）連携 |
| `shared_bodies.py` | 847 | **共通素体アバター辞書・部位別互換展開エンジン**。35 種以上の共通素体グループ＆近似体型管理、互換アセット検索・対応アバター提案 |
| `download_importer.py` | 604 | **Chrome / Edge ダウンロード履歴一括インポート＆オリジナル ZIP アーカイブ**。履歴 DB 自動検出、BOOTH/VTYLE URL 判定、元ファイル移動/コピー＆Undo |
| `booth_importer.py` | 603 | **BOOTH URL 一括取り込み＆巡回リスト管理**。URL 解析、商品 JSON 取得、サムネイル保存、自動キャプチャ、KonoAsset メタデータ登録 |
| `box_share_codec.py` | 587 | **バージョン非依存ボックス共有コーデック**。Discord 向け超圧縮コード（`KAPB:...`）のエンコード/デコード（zlib + Base64URL）、従来 JSON・BOOTH URL 羅列・将来拡張フォーマットを吸収する前後互換パーサー |
| `window_switcher.py` | 578 | **Windows グローバルホットキー切替**。`F9` 等 1 キーで Unity ⇔ KonoAsset+Plus を往復切替（Win32 API 経由のウィンドウ列挙・フォーカス制御） |
| `auto_categorizer.py` | 574 | **カテゴリ自動分別エンジン**。階層ジャンル・複数特徴チェーン・対応アバター自動検出、プレビュー＆一括適用、ルール辞書ストア |
| `plugin_process_manager.py` | 552 | **ネイティブ／MCP プラグインプロセス監視**。ユーザー明示承認済みプラグインの子プロセス起動・環境変数フィルタリング・stdio JSON-RPC 通信・ログ収集 |
| `migration_bundle.py` | 480 | **お引っ越し丸ごとバックアップ＆復元**。ボックス・コーデ・ライセンス・拡張メタ・タグ辞書・プラグイン設定等を 1 つの JSON バンドルに書き出し、検証・プレビュー・マージ/上書き復元 |
| `sensitive_filter.py` | 289 | **R-18 / センシティブ判定＆外部出力サニタイザー**。キーワード/タグ/個別フラグ判定、外部 AI/MCP 向け R-18 遮断ポリシー、ローカルファイルパスや拡張子露出の自動スクラブ |
| `kap_plus_helpers.py` | 261 | **共通ユーティリティ**。バックアップ世代ローテーション/削除、リアルタイム DL 自動紐付け、価格/通貨パース、アイテムメタ正規化 |
| `unity_handoff.py` | 261 | **Unity プロジェクト受け渡し**。Unity プロジェクト検出、アセット内 `.unitypackage` 等の一覧化、プロジェクトへのコピー導線／関連付け起動、ライセンスメモ生成 |
| `config.py` | 221 | **プラグイン設定管理（`PluginConfig`）**。本体とは完全分離した `config.json` の読み書き、UI 言語正規化、MCP/REST API/CORS/トークン/ホットキー/自動モード等の設定値管理 |
| `backup_manager.py` | 214 | **KonoAsset メタデータのスナップショットバックアップ＆復元**（`BackupManager`） |
| `vtyle_importer.py` | 214 | **VTYLE Shop インポーター**。`shop.vtyle.com` URL 解析、商品メタ取得、KonoAsset 登録 |
| `update_checker.py` | 198 | **BOOTH アップデート検知＆スペック抽出**。ショップ説明文からポリゴン数・マテリアル数などを正規表現抽出し更新差分を検知 |
| `konoasset_store.py` | 187 | **KonoAsset 純正 `metadata/*.json` 非破壊読み書きレイヤー**（`KonoAssetStore`）。本体起動検知・アトミック書き込み・スナップショット読込 |
| `library_identity.py` | 167 | **ライブラリ識別・共有フォルダ対応付け**。Plus UUID と共有保存領域の対応付け・整合性管理 |
| `outfit_manager.py` | 164 | **コーデ（改変プリセット）管理**。Markdown クレジット一括生成、コーデ構成アセットの Unity 一括送り |
| `record_builder.py` | 162 | **KonoAsset v3 アセットレコード生成ヘルパー**。BOOTH URL 正規化、タグ/共通素体マージ、v3 スキーマ組み立て |
| `organizer.py` | 161 | **未分類アセット抽出＆一括整理**。未設定項目（カテゴリ/タグ/対応アバター等）の検出とドライラン付き一括更新 |
| `folder_watcher.py` | 128 | **サンドボックスフォルダ監視**。標準ライブラリのみのポーリング方式で新規ファイルを検知し監視キューへ投入 |
| `license_manager.py` | 122 | **ライセンス条件サイドカー管理**。改変/商用/再配布等の条件検証・一括保存・純正タグ同期 |
| `migrate_library.py` | 120 | **旧版ライブラリ移行補助**。登録先を確認したうえでのデータ移行処理 |
| `protection.py` | 112 | **共有メタデータ排他ロック＆ v3 バリデーション**。ファイルロック、一意書き込み/コピー、トランザクション保護 |
| `storage_analyzer.py` | 98 | **ストレージ容量＆スペック集計**。アセット別ディスク使用量・ポリゴン数一覧の集計 |
| `mcp_stdio_bridge.py` | 74 | **MCP stdio ⇔ Streamable-HTTP ブリッジ**。Claude Desktop 等の stdio クライアントからローカル `/mcp` へ接続する軽量ラッパー |
| `statistics_api.py` | 32 | **統計 API 集計**。`/api/stats` 向けのサマリーデータ生成 |

### 2-3. `KonoAsset-Ext/extension/`（Chrome 拡張＆Web ダッシュボード）

| ファイル | 行数 | 中身・役割 |
|---|---:|---|
| `manifest.json` | 66 | Chrome / Edge 拡張（MV3）マニフェスト（権限・コンテンツスクリプト・多言語定義） |
| `background.js` | 84 | Service Worker。ダウンロード完了を検知してローカルブリッジへリアルタイム自動紐付けを送信 |
| `content_booth.js` | 337 | BOOTH 商品ページ用コンテンツスクリプト。商品情報の自動キャプチャ・巡回リスト追加ボタン・ワンクリック登録 |
| `content_vtyle.js` | 151 | VTYLE Shop 商品ページ用コンテンツスクリプト。商品情報取得・ブリッジ送信 |
| `popup.html` | 159 | ブラウザ拡張ポップアップ UI マークアップ |
| `popup.js` | 288 | ブラウザ拡張ポップアップ制御（接続確認・現在の BOOTH/VTYLE ページ取り込み・ダッシュボード起動） |
| `dashboard.html` | 995 | **Web ダッシュボード全 10 タブの HTML/CSS**：<br>① `tab-organize`（アセット一覧＆一括整理/ライセンス） ② `tab-autocat`（カテゴリ自動分別） ③ `tab-booth`（BOOTH/VTYLE 取り込み） ④ `tab-downloads`（DL 履歴インポート＆zip 移動） ⑤ `tab-outfits`（コーデ管理） ⑥ `tab-unity`（Unity 受け渡し） ⑦ `tab-insights`（更新チェック＆容量） ⑧ `tab-watcher`（フォルダ監視＆重複検出） ⑨ `tab-backups`（バックアップ＆復元） ⑩ `tab-settings`（設定＆プラグイン要約）＋アセット詳細/互換モーダル |
| `dashboard.js` | 2367 | **Web ダッシュボード制御本体**。API 通信・タブ切替・一覧検索/ソート/関連度スコア・一括編集・自動分別・BOOTH 巡回・コーデ・Unity 送信・更新チェック・設定・バックアップ操作 |
| `dashboard-health.js` | 22 | ダッシュボードヘッダーのブリッジ稼働ステータス・ライブラリパス表示 |
| `dashboard-storage.js` | 51 | 「更新チェック＆容量」タブ内のストレージ容量サマリー＆一覧描画 |
| `plugin-frame.js` | 134 | プラグイン用 opaque-origin サンドボックス iframe 内ランナー（nonce 検証・`postMessage` RPC） |
| `i18n.js` | 136 | 拡張・ダッシュボード共通のゼロ依存多言語ヘルパー（`window.KapI18n`） |
| `locales/{ja,en,ko,zh-CN,zh-TW}.json` | — | ダッシュボード・コンテンツスクリプト向け翻訳辞書（5 言語） |
| `_locales/{ja,en,ko,zh_CN,zh_TW}/messages.json` | — | Chrome 拡張マニフェスト用公式メッセージ辞書（5 言語） |

### 2-4. `KonoAsset-Ext/bundled_plugins/`（公式同梱プラグイン 5 種）

各フォルダ共通で `manifest.json`（定義・権限）、`renderer.js`（UI/処理）、`style.css`（見た目）で構成。`pack.json` が同梱パック全体の目次。

| フォルダ（プラグイン ID） | 名称 | 中身・役割 |
|---|---|---|
| `bundled_plugins/pack.json` | 同梱パック一覧 | 公式同梱プラグイン 5 種のメタ情報・インストール定義 |
| `official-asset-notes/` | アセット辞書・メモ帳 | 改変数値・シェーダー設定・用語辞書・アセット別メモをプラグイン専用領域へ保存 |
| `official-booth-tag-dictionary/` | BOOTH タグ連動辞書 | 登録アセット＆BOOTH タグを自動集計し、表記ゆれ統一ルール管理＆プレビュー付き一括反映 |
| `official-library-insights/` | ライブラリ整理チェッカー | アセット種別内訳・タグ/カテゴリ/メモ未設定を読み取り専用で集計 |
| `official-outfit-checklist/` | VRChat 改変チェックリスト | PhysBone・シェーダー・軽量化・クレジット等アップロード前チェック項目管理 |
| `official-theme-pack/` | カスタムテーマスタジオ | 配色・背景メディア（静止画/GIF/動画）・すりガラス透過・角丸・カスタムフォント（`.ttf/.otf/.woff2`）設定 |

### 2-5. `KonoAsset-Ext/sample_plugins/`（開発者・AI 向けガイド＆サンプル）

| パス | 中身・役割 |
|---|---|
| `AI_PLUGIN_DEV_GUIDE.md` | AI にプラグインを作らせるための仕様・制約・実装ガイド |
| `AUTHOR_GUIDE.md` | プラグイン作者向け開発ガイド（権限・API・セキュリティ規約） |
| `hello-plugin/` | 基本的な静的 UI プラグインの最小サンプル（`manifest.json`, `renderer.js`, `style.css`, `README.md`） |
| `mcp-hello-native/` | ネイティブ/MCP 連携プラグインの最小サンプル（`manifest.json`, `renderer.js`, `backend/mcp_entry.py`） |
| `theme-sample/` | テーマ専用プラグインの最小サンプル（`manifest.json`, `style.css`） |

### 2-6. `KonoAsset-Ext/tests/`（自動テスト＆実画面 UI 検証）

| グループ | ファイル一覧 | 検証対象 |
|---|---|---|
| **機能・API 単体/統合テスト (`test_*.py`)** | `test_phase1.py` 〜 `test_phase7_outfits_updates_storage.py`, `test_auto_categorizer.py`, `test_shared_bodies.py`, `test_protection.py`, `test_security_and_fixes.py`, `test_option_a_meta.py`, `test_library_review.py`, `test_review_three.py` 〜 `test_review_five.py` | 各 Phase 機能、自動分別、共通素体、排他保護、セキュリティ修正 |
| **プラグイン・MCP・ボックス・R-18・ショートカット (`test_*.py`)** | `test_plugin_loader.py`, `test_plugin_phase2.py`, `test_mcp_and_native_plugins.py`, `test_boxes_r18_and_api_v1.py`, `test_shortcuts_uninstall_bundled.py` | プラグイン基盤、MCP/REST v1/監査ログ/緊急停止/移行バンドル、ボックス/共有コード/R-18、ショートカット/同梱パック/削除 |
| **実画面 E2E / ブラウザ検証 (`verify_*`, `*.cjs`)** | `verify_mcp_ui.{py,cjs}`, `verify_boxes_r18_ui.{py,cjs}`, `verify_booth_tag_dict_ui.{py,cjs}`, `verify_preference_ui.{py,cjs}`, `verify_real_app_ui.{py,cjs}`, `verify_shortcuts_bundled_ui.{py,cjs}`, `verify_theme_studio_ui.{py,cjs}`, `browser_review.py`, `review_http.py`, `download_review.cjs`, `languages.cjs`, `plugin_browser.cjs` | Playwright 等による実画面の動作確認・多言語検証・プラグイン実働チェック |

---

## 3. `KonoAsset-Plus/`（Tauri + React + Rust アプリ本体）

### 3-1. KonoAsset+Plus で独自追加したファイル（全件）

| ファイルパス | 行数 | 中身・役割 |
|---|---:|---|
| `plus/`、`scripts/bundle-plus.mjs` | — | Plus 独自 UI とプラグインホストの編集元、結合処理（3-2 を参照） |
| `public/konoasset-plus.js` | — | `index.html` が読み込む公開用スクリプト。編集元から自動生成する |
| `public/plus-plugins.js` | 151 | プラグイン iframe フレームのライフサイクル・ホストテーマ同期（`computeHostTheme`, `pushHostTheme`, `showFrame`, `hideFrame`） |
| `public/plus-locales/ko-KR.json` | — | Plus 独自の韓国語 UI 翻訳ファイル |
| `public/plus-locales/zh-TW.json` | — | Plus 独自の繁体字中国語 UI 翻訳ファイル |
| `public/konoassets-plus-icon.png` | — | KonoAsset+Plus 独自アプリアイコン |
| `src/stores/AssetBoxStore/index.ts` | 548 | **ボックス・R-18・共有インポートの Zustand ストア**。ボックス CRUD、並び替え/フィルタ、R-18 モード切替、共有コード/JSON の書き出し・プレビュー・インポート（`/api/boxes*` 連携） |
| `src/components/models/box-bar/StatusBarBoxPopover.tsx` | 1386 | **ステータスバーのボックス管理ポップオーバー UI**。ボックス作成/編集/削除、アセット一括追加、共有（Discord 短縮コード `KAPB:` / `.konoasset-box.json` 書き出し＆受け入れインポート）、R-18 表示保護切替 |
| `src/components/models/box-bar/AssetBoxBar.tsx` | 368 | **アセット一覧上部のボックス切替タブバー**（表示中アセット件数・並べ替え・フィルタ連携） |
| `src/components/models/box-bar/AssetQuickBoxButton.tsx` | 251 | **各アセットカード上のワンクリック・ボックス登録ボタン** |
| `src/components/context/LocalizationContext/plus.ts` | 30 | Plus 独自言語（韓国語・繁体字等）を本家の多言語コンテキストへ合流させるフック（`usePlusLanguages`） |
| `src/components/context/LocalizationContext/plus.test.tsx` | — | `plus.ts` の単体テスト |
| `src/components/context/LocalizationContext/bridge.test.js` | — | 言語設定ブリッジ同期のテスト |
| `src-backend/tauri/src/library.rs` | 748 | **Rust 側ライブラリ保存先管理**。本家 KonoAsset と Plus のデータ保存先判定（`initial_path`, `prepare_target`, `change_target`, `commit_target`, `is_private`, `backup_path`）による安全な共存・切替 |

### 3-2. Plus の設定画面とプラグインの編集先

| `KonoAsset-Plus/plus/` 内のパス | 担当する処理 |
|---|---|
| `startup.js` | 設定の読み込み、画面の組み立て、イベント登録の順序 |
| `i18n/` | 言語判定、翻訳辞書、言語切り替え |
| `settings/` | 保存と検証、設定の入出力、移行、ショートカット、更新 |
| `bridge/` | 接続先とポートの検証、IPC、iframe との同期、再接続 |
| `theme/` | プリセット、テーマ適用、入力欄の制御 |
| `plugins/` | プラグイン API と権限確認、読み込み、背景・フォント、一覧、詳細、導入 |
| `mcp/` | MCP と REST API の状態、監査ログ、設定操作 |
| `ui/` | 設定・プラグイン画面の静的 HTML、スタイル、サイドバー、チュートリアル |

`scripts/bundle-plus.mjs` の `sources` が結合順を定めます。全ファイルは同じ即時実行関数（IIFE）のスコープを共有します。内部の宣言名は重複を避け、`window` に追加しません。起動処理は最後の `startup.js` にまとめます。

`KonoAsset-Plus/` で `pnpm run bundle:plus` を実行し、編集元と `public/konoasset-plus.js` を一緒に更新します。`pnpm dev` と `pnpm build` でも自動で同期します。`pnpm run verify:plus` は個別・結合後の構文、ファイルの登録漏れ、公開ファイルとの一致を検査します。

**テスト前に配布ファイルを更新します。** `src/lib/publicDistSync.test.ts` は `dist/` が存在すると `public/` の全ファイルと配布ファイルの SHA-256 を比較します。以前のビルドが残っていると、公開ファイルの変更後に不一致が発生します。CI と同じ順序で以下を実行してください。

```sh
pnpm run verify:plus
pnpm build
pnpm run verify:dist-sync
pnpm test:run
```

### 3-3. 本家 `KonoAsset` から変更したファイル（全件）

本家アップグレード時のマージ確認や挙動調整に使う一覧です。

#### ルート設定（3 ファイル）
- `KonoAsset-Plus/index.html` — `public/konoasset-plus.js`・`public/plus-plugins.js` の読み込み＆タイトル変更
- `KonoAsset-Plus/package.json` — Plus 向けビルド設定・依存・スクリプト調整
- `KonoAsset-Plus/vite.config.ts` — 開発サーバー・ビルド設定調整

#### フロントエンド `src/`（13 ファイル）
| ファイルパス | 変更内容の要点 |
|---|---|
| `src/components/context/LocalizationContext/index.tsx` / `hook.ts` | Plus 独自言語（`plus.ts`）の統合・言語変更フック連携 |
| `src/components/model-legacy/preference/LanguageSelector/index.tsx` | 言語セレクタへの Plus 追加言語対応 |
| `src/pages/AnimatedSetup/components/LanguageSelectArea/index.tsx` | 初回セットアップ画面の言語選択への Plus 追加言語対応 |
| `src/pages/Preference/components/model/PreferenceSidebar/index.tsx` | 設定サイドバーと Plus 拡張/プラグイン領域の連携調整 |
| `src/components/models/status-bar/StatusBar/StatusBar.tsx` / `internal/InternalStatusBar.tsx` | ステータスバーへ `StatusBarBoxPopover`（ボックス管理入口）を組み込み |
| `src/components/models/status-bar/StatusBarOptionPopover/internal/InternalStatusBarOptionPopover.tsx` | ステータスバーオプションと Plus 状態の調整 |
| `src/components/model-legacy/asset-view/AssetView/index.tsx` / `hook.ts` | トップ一覧へのボックス絞り込み・R-18 フィルタ・`AssetBoxBar` 統合（本家 UI 構造を維持） |
| `src/components/model-legacy/asset-view/AssetListView/index.tsx` | リスト表示側のボックス・R-18 フィルタ連携 |
| `src/components/model-legacy/AssetCard/index.tsx` | アセットカードへの `AssetQuickBoxButton`（ワンクリック登録）組み込み |
| `src/components/model-legacy/MainSidebar/index.tsx` | メインサイドバーへの Plus 連携フック調整 |

#### Rust バックエンド `src-backend/`（主な変更ファイル）
| ファイルパス | 変更内容の要点 |
|---|---|
| `src-backend/tauri/src/command/bridge/` | `proxy.rs` の許可表、`http.rs` の検証済み通信、操作別の専用コマンド |
| `src-backend/tauri/src/local_bridge/` | 子プロセスと Job Object、ポート、承認、ダイアログ、ログ、ファイル操作 |
| リポジトリ直下の `shared/bridge_security/` | 両 Rust プロジェクトが共有する DACL、パス検証、設定キー、秘密情報の判定、ポート定数 |
| `src-backend/tauri/tauri.conf.json` / `Cargo.toml` / `Cargo.lock` | アプリ名（`KonoAsset+Plus`）・識別子（`dev.konoassets.plus`）・アイコン・依存設定 |
| `src-backend/tauri/src/lib.rs` | `library.rs` 組み込み・初期化フロー調整 |
| `src-backend/tauri/src/command/preference/{common.rs, reset.rs}` | 保存先切替・初期化時の Plus 保存領域保護 |
| `src-backend/tauri/src/command/asset/{mod.rs, create.rs, update.rs, delete.rs, adapter.rs}` | アセット CRUD・アダプタ処理での整合性/排他・ライブラリ保護対応 |
| `src-backend/tauri/src/command/file/{common.rs, delete.rs, image.rs, import.rs}` | ファイル操作・画像・インポート周りのパス安全性＆共存対応 |
| `src-backend/tauri/src/command/external/booth.rs` | BOOTH 外部連携コマンドの調整 |
| `src-backend/tauri/src/importer/import_wrapper.rs` | インポートラッパーの Plus 向け調整 |
| `src-backend/tauri/src/updater/update_handler.rs` | アップデータ挙動の Plus 向け調整（本家誤上書き防止） |
| `src-backend/crates/storage/src/{asset_storage.rs, delete.rs, find.rs, json_asset_container.rs}` | JSON アセットコンテナの読み書き・検索・削除の安全性強化 |
| `src-backend/crates/loader/src/wrapper.rs` | データローダーラッパーの調整 |

### 3-4. 本家ベース領域のディレクトリ早見表（`KonoAsset-Plus/`）

本家とほぼ共通の構造部分です。本家側の挙動を追うときに参照してください（**個別ファイル・行数・主要関数の一覧はセクション 6 を参照**）。

- **画面 (`src/pages/`)**: `Top/`（メイン画面）, `Preference/`（設定・統計・インポート/エクスポート・ログ・About）, `AnimatedSetup/`（初回セットアップ）, `LoadError/`（読込エラー画面）
- **ルーティング (`src/routes/`)**: `__root.tsx`, `index.tsx`, `preference.tsx`, `setup.tsx`
- **状態管理 (`src/stores/`)**: `AssetBoxStore/`（Plus独自）, `AssetFilterStore/`, `AssetSummaryViewStore/`, `DragDropStore/`, `dialogs/`
- **UI コンポーネント (`src/components/`)**:
  - `models/`: 新設計モデル部品（`box-bar/`, `status-bar/`, `asset-card/` 等）
  - `model-legacy/`: 一覧・サイドバー・フィルタ・設定部品（`asset-view/`, `AssetCard/`, `MainSidebar/` 等）
  - `context/`: 多言語・テーマ等の React Context
  - `ui/`: shadcn/ui ベースの基本 UI パーツ
  - `functional/`: 機能ラッパー部品
- **共通ユーティリティ (`src/lib/`, `src/hooks/`)**: Tauri コマンド型バインディング（`lib/bindings.ts`）、フォーム/共通関数、カスタムフック
- **Rust 共通クレート (`src-backend/crates/`)**: `booth`, `changelog`, `file`, `language`, `loader`, `logging`, `model`, `state`, `storage`, `task`, `zip`
- **Tauri コマンド群 (`src-backend/tauri/src/command/`)**: `asset/`, `deep_link/`, `external/`, `file/`, `language/`, `preference/`, `state/`, `suggest/`, `update/`

---

## 4. 実行時データ・設定の保存先（ソースコード外）

| 保存先（相対/標準パス） | 中身・役割 |
|---|---|
| `KonoAsset-Ext/plugin_data/config.json` | 拡張ブリッジ設定（トークン・MCP/REST API・CORS・ホットキー・監視フォルダ等） |
| `KonoAsset-Ext/plugin_data/sidecar.sqlite3` | サイドカー SQLite DB（ボックス・ライセンス・ハッシュ・コーデ・巡回リスト・履歴等） |
| `KonoAsset-Ext/plugin_data/plugins/` | ユーザーが導入したプラグイン本体と専用データ領域 |
| `KonoAsset-Ext/plugin_data_test/` | テスト実行用の隔離データフォルダ（本番データには影響しない） |
| `%LOCALAPPDATA%\dev.konoassets.plus\` | KonoAsset+Plus 本体（Tauri）の設定保存先（本家とは分離） |
| `%USERPROFILE%\Documents\KonoAssetPlus\` | 新規時の既定ライブラリ保存先（設定で本家 `KonoAsset` フォルダ共有も可能） |

---

## 5. API エンドポイントと MCP ツールの旧実装対応表

既定ベース URL: `http://127.0.0.1:18321`（テスト環境は `18322`）。  
以下の Python 行番号と認証欄は旧版の参考情報です。現行の認可条件は [Rust の経路表](KonoAsset-Ext/rust-bridge/src/http/routes.rs) で確認できます。
- 公開 GET はヘルスチェックと指定された静的アセットに限られます。ダッシュボードには遷移元の制限もあります。
- 内部 API は `X-KonoAsset-Token` を使用します。ダッシュボードのセッションは管理操作には使えません。
- 外部 API の `/mcp` と `/api/v1/*` は Bearer 認証を使用し、`standard` と `local_full` を区別します。

### 5-1. 静的配信・ヘルス・セッション・基本設定

| Method | パス | 行番号 (`server.py`) | 認証 | 用途 |
|---|---|---:|---|---|
| `GET` | `/`, `/dashboard.html` | `L1077` | 不要 | Web ダッシュボード HTML 配信 |
| `GET` | `/dashboard.js`, `/dashboard-health.js`, `/dashboard-storage.js`, `/i18n.js` | `L1080-1083` | 不要 | ダッシュボード用 JS・i18n ヘルパー配信 |
| `GET` | `/locales/<lang>.json` | `L1086` | 不要 | 多言語翻訳辞書 JSON 配信 |
| `GET` | `/plugin-frame` | `L1064` | 不要 | プラグイン用サンドボックス iframe HTML（nonce 付） |
| `GET` | `/api/health` | `L1024` | 不要 | ブリッジ稼働状態・ライブラリパス・バージョン確認 |
| 全メソッド | `/api/session` | 廃止 | 常に拒否 | 旧トークン発行経路 |
| `POST` | `/api/dashboard-session/issue` | Rust | ローカル管理権限 | 使い切りコードを発行 |
| `POST` | `/api/dashboard-session/exchange` | Rust | ローカルかつ有効なコード | ダッシュボード専用セッションに交換 |
| `GET` | `/api/config` | `L1357` | 内部 | プラグイン設定 (`config.json`) 取得 |
| `POST` | `/api/config` | `L2951` | 内部 | プラグイン設定の更新 |
| `GET` | `/api/stats` | `L1353` | 内部 | ライブラリ統計サマリー取得 |

### 5-2. ボックス・共有コード・R-18 保護

| Method | パス | 行番号 (`server.py`) | 認証 | 用途 |
|---|---|---:|---|---|
| `GET` | `/api/boxes` | `L1200` | 内部 | ボックス一覧・所属アセット・共有未所持アイテム・R-18 設定取得 |
| `POST` | `/api/boxes`, `/api/boxes/create` | `L2206` | 内部 | ボックス新規作成 |
| `POST` | `/api/boxes/import-share/preview` | `L2227` | 内部 | 共有コード (`KAPB:...`) / JSON / URL のプレビュー解析・所持照合 |
| `POST` | `/api/boxes/import-share` | `L2261` | 内部 | 共有ボックスの受け入れインポート（新規作成または既存マージ） |
| `POST` | `/api/boxes/move` | `L2324` | 内部 | ボックス並び順の変更 |
| `POST` | `/api/boxes/<boxId>` | `L2345` | 内部 | ボックス名・色・メモ・AI 非表示/R-18 設定などの更新 |
| `POST` | `/api/boxes/<boxId>/delete` | `L2358` | 内部 | ボックス削除 |
| `POST` | `/api/boxes/<boxId>/share` | `L2363` | 内部 | ボックスの共有書き出し（Discord 短縮コード `KAPB:...` ＆ `.konoasset-box.json`） |
| `POST` | `/api/boxes/<boxId>/shared-items/rematch` | `L2524` | 内部 | 共有受け入れ時の未所持アイテムを再照合 |
| `POST` | `/api/boxes/<boxId>/shared-items/<itemId>/delete` | `L2555` | 内部 | 共有未所持アイテムを 1 件削除 |
| `POST` | `/api/boxes/<boxId>/assets/add` | `L2561` | 内部 | ボックスへアセットを追加 |
| `POST` | `/api/boxes/<boxId>/assets/remove` | `L2567` | 内部 | ボックスからアセットを除外 |
| `POST` | `/api/boxes/<boxId>/clear` | `L2573` | 内部 | ボックス内アセットを全解除 |
| `POST` | `/api/assets/<assetId>/boxes` | `L2585` | 内部 | アセット単位での所属ボックス一括設定 |
| `POST` | `/api/assets/<assetId>/sensitive` | `L2593` | 内部 | アセット個別の R-18 / センシティブフラグ設定 |

### 5-3. プラグイン管理・同梱パック・ネイティブ承認

| Method | パス | 行番号 (`server.py`) | 認証 | 用途 |
|---|---|---:|---|---|
| `GET` | `/api/plugins` | `L1254` | 内部 | 導入済みプラグイン一覧・状態・権限・プロセス状態取得 |
| `GET` | `/api/plugins/bundled` | `L1274` | 内部 | 公式同梱パック（5 種）の一覧＆導入状態取得 |
| `GET` | `/api/plugins/orphaned-storage` | `L1267` | 内部 | 削除後もデータ保持されている孤立プラグイン領域一覧 |
| `GET` | `/api/plugins/<id>/logs` | `L1285` | 内部 | ネイティブ/MCP プラグインの実行ログ取得 |
| `GET` | `/api/plugins/<id>/storage` | `L1293` | 内部 | プラグイン専用 KV ストレージ読込 |
| `POST` | `/api/plugins/<id>/storage` | `L2903` | 内部 | プラグイン専用 KV ストレージ保存 |
| `GET` | `/api/plugins/<id>/media` | `L1305` | 内部 | プラグイン専用メディア一覧取得 |
| `GET` | `/api/plugins/<id>/media/<name>` | `L1317` | 内部 | プラグイン専用メディア（背景画像/動画/フォント等）取得 |
| `POST` | `/api/plugins/<id>/media/<name>` | `L1895`, `L2917` | 内部 | プラグイン専用メディアのアップロード（バイナリ/JSON） |
| `GET` | `/api/plugins/<id>/files/<relPath>` | `L1331` | 内部 | プラグイン同梱静的ファイル（`renderer.js` / `style.css` 等）配信 |
| `POST` | `/api/plugins/bundled/install` | `L2627` | 内部 | 公式同梱プラグインの導入（一括または個別） |
| `POST` | `/api/plugins/native-policy` | `L2653` | 内部 | ネイティブ/MCP プラグイン実行許可ポリシーの ON/OFF |
| `POST` | `/api/plugins/rescan` | `L2661` | 内部 | プラグインフォルダの再スキャン |
| `POST` | `/api/plugins/open-folder` | `L2674` | 内部 | プラグイン格納フォルダをエクスプローラーで開く |
| `POST` | `/api/plugins/install/zip` | `L2679` | 内部 | ZIP ファイルからのプラグイン導入 |
| `POST` | `/api/plugins/install/folder` | `L2705` | 内部 | ローカルフォルダ指定でのプラグイン導入 |
| `POST` | `/api/plugins/install/files` | `L2732` | 内部 | 複数ファイル（D&D 等）からのプラグイン導入 |
| `POST` | `/api/plugins/<id>/toggle` | `L2863` | 内部 | プラグインの有効化／無効化 |
| `POST` | `/api/plugins/<id>/approve` | `L2757` | 内部 | ネイティブ/MCP プラグインの実行を明示承認＆起動 |
| `POST` | `/api/plugins/<id>/revoke` | `L2802` | 内部 | ネイティブ/MCP プラグインの承認取消＆停止 |
| `POST` | `/api/plugins/<id>/stop` | `L2811` | 内部 | 稼働中ネイティブプラグインプロセスを停止 |
| `POST` | `/api/plugins/<id>/uninstall` | `L2828` | 内部 | プラグイン削除（データ保持／完全削除を選択可能） |
| `POST` | `/api/plugins/<id>/purge-storage` | `L2841` | 内部 | 残存するプラグイン専用ストレージを完全削除 |
| `POST` | `/api/plugins/<id>/open-folder` | `L2852` | 内部 | 個別プラグインのフォルダを開く |

### 5-4. MCP・外部 REST API 管理・お引っ越しバックアップ・ショートカット

| Method | パス | 行番号 (`server.py`) | 認証 | 用途 |
|---|---|---:|---|---|
| `GET` | `/api/mcp/status` | `L1114` | 内部 | MCP・外部 REST API の稼働状態、トークン、CORS、AI 連携プロンプト等を取得 |
| `POST` | `/api/mcp/config` | `L2017` | 内部 | MCP / REST API の ON/OFF、書込許可、R-18 キーワード、許可オリジン等を一括更新 |
| `GET` | `/api/mcp/openapi` | `L1165` | 内部 | 外部 REST API (`/api/v1/*`) の OpenAPI 3.0 JSON スキーマ取得 |
| `GET` | `/api/mcp/audit` | `L1174` | 内部 | 外部 AI / REST API の呼び出し監査ログ＆集計取得 |
| `POST` | `/api/mcp/audit/clear` | `L2085` | 内部 | 監査ログのクリア |
| `POST` | `/api/mcp/kill-switch` | `L2090` | 内部 | **緊急全停止**（MCP・REST API・書込・ローカルフルアクセスを即時 OFF＋全トークン再発行） |
| `POST` | `/api/mcp/r18` | `L2145` | 内部 | AI/API 向け R-18 遮断／許可モード切替（セッション限定／永続） |
| `POST` | `/api/mcp/local-token` | `L2157` | 内部 | ローカル LLM 用フルアクセストークンの有効化／無効化 |
| `POST` | `/api/mcp/token/rotate` | `L2183` | 内部 | 標準トークン／ローカルトークンの再発行 |
| `GET` / `POST` | `/api/migration/export` | `L1188`, `L2096` | 内部 | お引っ越し丸ごとバックアップ JSON の書き出し |
| `POST` | `/api/migration/preview` | `L2112` | 内部 | バックアップ JSON の検証＆復元件数プレビュー |
| `POST` | `/api/migration/import` | `L2128` | 内部 | バックアップ JSON の復元（`merge` / `replace`＋事前自動バックアップ） |
| `GET` | `/api/shortcuts/status` | `L1244` | 内部 | Unity ⇔ KonoAsset ホットキー稼働状況取得 |
| `POST` | `/api/shortcuts/config` | `L2605` | 内部 | ホットキー割当・有効化設定更新 |
| `POST` | `/api/shortcuts/toggle-unity` | `L2622` | 内部 | Unity ⇔ KonoAsset の即時ウィンドウ切替テスト |

### 5-5. アセット整理・自動分別・共通素体・BOOTH / VTYLE / DL・コーデ・Unity・保守

| Method | パス | 行番号 (`server.py`) | 認証 | 用途 |
|---|---|---:|---|---|
| `GET` | `/api/assets` | `L1361` | 内部 | 全アセット一覧（サイドカー拡張メタ・ライセンス・ボックス統合済） |
| `GET` | `/api/assets/<id>/compatible` | `L1365` | 内部 | 指定アバターに対応する互換アセット一覧（共通素体展開＋手動フィット） |
| `GET` | `/api/assets/unclassified` | `L1394` | 内部 | 未分類（カテゴリ/タグ/対応アバター欠損）アセット抽出 |
| `POST` | `/api/assets/bulk-update` | `L2992` | 内部 | 複数アセットへのカテゴリ/タグ/対応アバター一括適用（ドライラン対応） |
| `POST` | `/api/assets/<id>/archive-original` | `L3008` | 内部 | 既存アセットへオリジナル ZIP を移動／コピー紐付け |
| `POST` | `/api/assets/<id>/extra` | `L3026` | 内部 | 拡張メモ・購入日・ショップ URL・手動フィット等のサイドカー保存 |
| `GET` / `POST` | `/api/licenses`, `/api/licenses/bulk` | `L1399`, `L3032` | 内部 | ライセンス条件の取得・一括保存（純正タグ同期オプション付） |
| `GET` / `POST` | `/api/categorize/rules` | `L1439`, `L3235` | 内部 | カテゴリ自動分別ルールの取得・保存 |
| `POST` | `/api/categorize/preview`, `/api/categorize/apply` | `L3246`, `L3256` | 内部 | カテゴリ自動分別のプレビュー・一括適用 |
| `GET` / `POST` | `/api/shared-bodies` | `L1443`, `L3268` | 内部 | 共通素体アバター辞書の取得・更新 |
| `GET` | `/api/booth/crawl` | `L1403` | 内部 | BOOTH 巡回リスト取得 |
| `POST` | `/api/booth/tags/fetch` | `L3044` | 内部 | BOOTH 商品ページのタグ取得（タグ辞書連携用） |
| `POST` | `/api/booth/crawl/add`, `.../fetch`, `.../register`, `.../<id>/delete` | `L3111-3192` | 内部 | BOOTH 巡回リストへの追加・メタ取得・KonoAsset 登録・削除 |
| `POST` | `/api/booth/auto-capture`, `/api/booth/flush-purchased` | `L3154`, `L3184` | 内部 | 拡張機能からの BOOTH 自動キャプチャ・購入済み一括登録 |
| `POST` | `/api/vtyle/register` | `L3315` | 内部 | VTYLE Shop URL の解析＆KonoAsset 登録 |
| `GET` | `/api/downloads/history-dbs` | `L1447` | 内部 | Chrome / Edge ダウンロード履歴 DB の自動検出一覧 |
| `POST` | `/api/downloads/scan`, `/api/downloads/import`, `/api/downloads/auto-link` | `L3279`, `L3297`, `L2009` | 内部 | ブラウザ DL 履歴スキャン・一括インポート・リアルタイム DL 自動紐付け |
| `GET` / `POST` | `/api/outfits` | `L1451`, `L3345` | 内部 | コーデ（改変プリセット）一覧取得・作成/更新 |
| `GET` | `/api/outfits/<id>/credits` | `L1455` | 内部 | コーデの Markdown クレジット＆ショップ URL 生成 |
| `POST` | `/api/outfits/<id>/delete`, `/api/outfits/<id>/send-unity` | `L3360`, `L3369` | 内部 | コーデ削除・コーデ構成アセットの Unity 一括送り |
| `GET` / `POST` | `/api/unity/projects` | `L1422`, `L3201` | 内部 | 受け渡し先 Unity プロジェクト一覧取得・登録/更新 |
| `GET` | `/api/unity/assets/<id>/files`, `/api/unity/history` | `L1429`, `L1435` | 内部 | アセット内 Unity 関連ファイル一覧・受け渡し履歴取得 |
| `POST` | `/api/unity/send` | `L3221` | 内部 | Unity プロジェクトへコピーまたは Windows 関連付け起動 |
| `GET` / `POST` | `/api/updates`, `/api/updates/check`, `/api/updates/<id>/dismiss` | `L1465`, `L3389`, `L3401` | 内部 | BOOTH 更新検知一覧・チェック実行・通知既読化 |
| `GET` | `/api/storage/analyze` | `L1469` | 内部 | ストレージ容量・ポリゴン数/スペック集計 |
| `GET` / `POST` | `/api/hashes/duplicates`, `/api/hashes/scan` | `L1413`, `L2971` | 内部 | SHA-256 重複ファイル一覧・スキャン実行 |
| `GET` / `POST` | `/api/watcher/queue`, `/api/watcher/scan`, `/api/watcher/queue/<id>/status` | `L1417`, `L2976`, `L2981` | 内部 | 監視フォルダキュー取得・手動スキャン・項目ステータス更新 |
| `GET` / `POST` | `/api/backups`, `.../restore`, `.../prune`, `.../delete` | `L1409`, `L2956-2962`, `L1990-1995` | 内部 | メタデータバックアップ一覧・作成・復元・世代整理・削除 |

### 5-6. 外部 REST API (`/api/v1/*`) ＆ 内蔵 MCP (`/mcp`)

すべて **外部 Bearer トークン認証**・監査ログ記録・Safe モード R-18 自動遮断＆ローカルパス自動スクラブの対象です。

| Method | パス | 行番号 (`server.py`) | 権限 | 用途 |
|---|---|---:|---|---|
| `GET` | `/api/v1/status` | `L1593` | 読取 | 外部 API ステータス・トークン種別・R-18 モード・書込可否確認 |
| `GET` | `/api/v1/assets` | `L1617` | 読取 | アセット検索（`query`, `category`, `tag`, `avatar`, `box`, `limit`） |
| `GET` | `/api/v1/assets/<assetId>` | `L1663` | 読取 | アセット詳細取得 |
| `GET` | `/api/v1/assets/<assetId>/compatible` | `L1638` | 読取 | 指定アバターの互換アセット検索（`includeManualFit` 対応） |
| `GET` | `/api/v1/boxes` | `L1685` | 読取 | ボックス一覧取得（Safe モード時は AI 非表示/R-18 ボックス除外） |
| `GET` | `/api/v1/outfits` | `L1697` | 読取 | コーデ一覧取得 |
| `GET` | `/api/v1/outfits/<outfitId>/credits` | `L1708` | 読取 | コーデのクレジットテキスト＆Markdown 生成 |
| `GET` | `/api/v1/stats` | `L1732` | 読取 | ライブラリ統計取得 |
| `POST` | `/api/v1/downloads/import` | `L1783` | **書込許可時のみ** | ダウンロード済みアセットのインポート実行（書込 OFF 時は `403`） |
| `POST` | `/mcp` | `L1884` | MCP 許可時 | Streamable HTTP MCP (JSON-RPC 2.0) エンドポイント（下記 8 ツール公開） |

#### 内蔵 MCP 公開ツール一覧（`KonoAsset-Ext/backend/mcp_server.py`）

| ツール名 | 種別 | 概要 |
|---|---|---|
| `konoasset.list_assets` | 読取 | キーワード・カテゴリ・タグ・対応アバター・ボックス ID でアセット検索 |
| `konoasset.get_asset` | 読取 | UUID 指定でアセット詳細を取得（Safe モード時は R-18 遮断） |
| `konoasset.list_boxes` | 読取 | ボックス一覧取得（Safe モード時は AI 非表示/R-18 ボックスを隠蔽） |
| `konoasset.list_outfits` | 読取 | 保存済みコーデ一覧取得 |
| `konoasset.get_outfit_credits` | 読取 | `outfitId` 指定でコーデのクレジット一覧を生成 |
| `konoasset.find_compatible_assets` | 読取 | `avatarId` 指定で対応衣装・互換アセットを検索 |
| `konoasset.get_statistics` | 読取 | ライブラリ全体の件数・カテゴリ内訳サマリーを取得 |
| `konoasset.import_downloads` | **書込** | ダウンロード取り込みを実行（設定で書込許可を ON にした場合のみ実行可能） |

---

## 6. 本家ベース側（`KonoAsset-Plus/`）個別ファイル一覧

本家 `KonoAsset` をベースにしたフロントエンド（React / TypeScript）およびバックエンド（Rust / Tauri）の個別ファイルマップです。  
※ `★` 印は KonoAsset+Plus で独自追加または機能改修が入っている主要ファイルです（詳細はセクション 3-1 / 3-3 も参照）。

### 6-1. エントリーポイント・ルーティング (`src/`, `src/routes/`)

| ファイルパス | 行数 | 中身・主な責務 |
|---|---:|---|
| `src/main.tsx` | 28 | React アプリ起点。TanStack Router のマウント |
| `src/index.css` | 325 | Tailwind CSS 定義・ライト/ダークテーマ変数・全体スタイル |
| `src/routeTree.gen.ts` | 96 | TanStack Router 自動生成ルートツリー（手動編集不要） |
| `src/vite-env.d.ts` | 2 | Vite 型定義参照 |
| `src/routes/__root.tsx` | 32 | 全画面共通ルートラッパー（テーマ・多言語・Toaster・Context 配置） |
| `src/routes/index.tsx` | 34 | `/` ルート。初回セットアップ要否や読込エラー判定のうえ `Top` 画面を表示 |
| `src/routes/preference.tsx` | 11 | `/preference` ルート。`Preference` 画面を表示 |
| `src/routes/setup.tsx` | 11 | `/setup` ルート。初回セットアップ画面 `AnimatedSetup` を表示 |

### 6-2. 画面コンポーネント (`src/pages/` 全 4 画面・50 ファイル)

#### ① メイン画面 (`src/pages/Top/`)
| ファイルパス | 行数 | 中身・主な責務 |
|---|---:|---|
| `src/pages/Top/index.tsx` | 76 | トップ画面レイアウト（`MainSidebar` + `AssetView` + `StatusBar` + 各種ダイアログ） |
| `src/pages/Top/hook.tsx` | 63 | 初期化・DeepLink 受信・更新チェック・タスク監視の統括フック |
| `src/pages/Top/logic.ts` | 18 | トップ画面向けの補助ロジック |

#### ② 設定画面 (`src/pages/Preference/`)
| ファイルパス | 行数 | 中身・主な責務 |
|---|---:|---|
| `src/pages/Preference/index.tsx` / `hook.ts` | 18 / 19 | 設定画面コンテナ＆アクティブタブ管理 |
| `.../model/PreferenceSidebar/index.tsx` ★ / `hook.ts` | 139 / 52 | 左側設定ナビゲーション（一般・統計・移行・ログ・About＋Plus 拡張領域連携） |
| `.../model/PreferenceTabs/index.tsx` / `hook.ts` | 27 / 18 | 右側タブ切替ルーター |
| `.../tabs/SettingsTab/index.tsx` | 121 | 一般設定タブ（言語・テーマ・ZIP 展開・ゴミ箱・更新チャンネル・データ保存先・リセット） |
| `.../SettingsTab/components/DataDirSelector/index.tsx` | 111 | データ保存先変更ウィザードダイアログ |
| `.../DataDirSelector/tabs/DestinationSelectTab/{index.tsx, hook/index.ts}` | 125 / 89 | 移行先フォルダ選択・空き容量／権限チェック |
| `.../DataDirSelector/tabs/ProgressTab/{index.tsx, hook/index.ts}` | 39 / 54 | データ移行タスクの進捗バー表示・完了待機 |
| `.../SettingsTab/components/ResetButton/index.tsx` | 22 | アプリ初期化確認ダイアログ起動ボタン |
| `.../tabs/StatisticsTab/{index.tsx, hook/index.ts}` | 80 / 152 | ライブラリ統計タブ本体・集計データ取得フック |
| `.../StatisticsTab/components/AssetCountPieChart/index.tsx` | 124 | 種別ごとのアセット件数円グラフ |
| `.../StatisticsTab/components/AssetDiskSizeBarChart/index.tsx` | 233 | アセット別ディスク使用量棒グラフ |
| `.../StatisticsTab/components/AssetRegistrationAreaChart/index.tsx` | 135 | 登録数推移エリアチャート |
| `.../StatisticsTab/components/NumberDisplay/index.tsx` | 41 | 統計数値カード表示部品 |
| `.../tabs/AdapterTab/index.tsx` | 24 | インポート／エクスポート（他ツール互換）タブ |
| `.../AdapterTab/section/ImportSection/{index.tsx, hook/index.ts}` | 59 / 94 | KonoAsset ZIP／他データストアからのインポート UI＆実行 |
| `.../AdapterTab/section/ExportSection/{index.tsx, hook/index.ts}` | 115 / 116 | KonoAsset 形式／人間可読 ZIP 形式でのエクスポート UI＆実行 |
| `.../AdapterTab/components/ExportTypeButton/index.tsx` | 45 | エクスポート形式選択カードボタン |
| `.../tabs/LogsTab/{index.tsx, hook.ts}` | 54 / 31 | アプリ内部ログ閲覧タブ＆コピー／フォルダを開く処理 |
| `.../LogsTab/components/LogTray/index.tsx` | 38 | ログ一覧スクロール表示部品 |
| `.../tabs/AboutTab/index.tsx` | 155 | バージョン・ライセンス・クレジット・更新履歴表示 |
| `.../AboutTab/components/UserProfile/index.tsx` | 51 | 開発者・コントリビュータプロフィールカード |

#### ③ 初回セットアップ (`src/pages/AnimatedSetup/`)
| ファイルパス | 行数 | 中身・主な責務 |
|---|---:|---|
| `src/pages/AnimatedSetup/{index.tsx, hook/index.ts, logic/index.ts}` | 102 / 59 / 48 | ステップ式初回セットアップ画面本体・進行状態・完了保存ロジック |
| `.../tabs/AppearanceTab/index.tsx` | 28 | ステップ 1：言語・テーマ外観設定タブ |
| `.../tabs/DataPathSelectTab/index.tsx` | 47 | ステップ 2：ライブラリ保存先選択タブ |
| `.../tabs/OtherPreferenceTab/index.tsx` | 101 | ステップ 3：ZIP 展開・ゴミ箱・その他基本設定タブ |
| `.../components/LanguageSelectArea/index.tsx` ★ | 112 | 言語選択グリッド（Plus 追加言語対応） |
| `.../components/ThemeSelectArea/index.tsx` / `ThemePreview/index.tsx` | 57 / 231 | ライト/ダークテーマ選択＆プレビュー描画 |
| `.../components/DataPathSelector/{index.tsx, hook.ts}` | 28 / 73 | 保存先パス選択入力＆バリデーション |
| `.../components/Pagination/{Pagination.tsx, logic/index.ts}` | 66 / 11 | ステップ送り・戻るナビゲーション |
| `.../components/SetupProgressContent/index.tsx` | 38 | 初期データ構築中のプログレス表示 |

#### ④ 読込エラー画面 (`src/pages/LoadError/`)
| ファイルパス | 行数 | 中身・主な責務 |
|---|---:|---|
| `src/pages/LoadError/{index.tsx, hook.ts}` | 152 / 45 | 起動時データ読込失敗時の復旧案内・ログ確認・再試行画面 |
| `.../components/CubicLanguageSelector/index.tsx` | 48 | エラー画面用の簡易言語切替セレクタ |

### 6-3. 状態管理 (`src/stores/`)・共通ユーティリティ (`src/lib/`, `src/hooks/`)・UI 部品 (`src/components/`)

#### ストア (`src/stores/` 全 18 ファイル)
| ファイルパス | 行数 | 中身・主な責務 |
|---|---:|---|
| `src/stores/AssetBoxStore/index.ts` ★ | 549 | **Plus 独自**。ボックス一覧・所属マップ・R-18 フィルタ・ショートカット・共有コード/JSON 連携ストア |
| `src/stores/AssetFilterStore/{index.ts, logic.ts, index.constants.ts, index.test.ts}` | 114 / 173 / 24 / 66 | 検索クエリ・種別・タグ・カテゴリ・対応アバター・ソート条件の絞り込みストア |
| `src/stores/AssetSummaryViewStore/{index.ts, logic.ts}` | 104 / 23 | 一覧表示用 `AssetSummary` 配列の取得・並び替え・キャッシュ管理 |
| `src/stores/DragDropStore/{index.ts, index.constants.ts, index.types.ts}` | 50 / 2 / 11 | ウィンドウ全体へのファイル D&D 受付状態管理 |
| `src/stores/dialogs/DataManagementDialogStore/{index.ts, logic.ts, index.types.ts}` | 112 / 16 / 6 | アセット内データファイル管理ダイアログの状態・削除/追加操作 |
| `src/stores/dialogs/DependencyDialogStore/{index.ts, logic.ts}` | 40 / 66 | 依存アセット一覧ダイアログの状態管理 |
| `src/stores/dialogs/MemoDialogStore/{index.ts, logic.ts}` | 33 / 45 | アセットメモ閲覧・編集ダイアログの状態管理 |
| `src/stores/dialogs/UnitypackageSelectDialog/index.ts` | 30 | 複数 `.unitypackage` 選択起動ダイアログの状態管理 |

#### 共通ユーティリティ＆フック (`src/lib/`, `src/hooks/` 全 10 ファイル)
| ファイルパス | 行数 | 中身・主な責務 |
|---|---:|---|
| `src/lib/bindings.ts` | 415 | `tauri-specta` 自動生成の Rust Tauri コマンド TypeScript 型バインディング |
| `src/lib/utils.ts` / `utils.test.ts` | 56 / 78 | `cn()` クラス結合・汎用フォーマット補助関数とテスト |
| `src/lib/form.ts` / `index.types.ts` | 24 / 2 | フォーム共通バリデーション・型定義 |
| `src/hooks/use-localization.ts` | 31 | 翻訳関数 `t()` 取得フック |
| `src/hooks/use-toast.ts` | 194 | 画面右下トースト通知状態管理フック |
| `src/hooks/use-get-element-property.ts` | 29 | DOM 要素サイズ・位置計測フック |
| `src/hooks/use-throttle.ts` | 26 | 入力・スクロールの間引きフック |
| `src/hooks/use-mobile.ts` | 20 | 狭い画面幅判定フック |

#### コンポーネント分類 (`src/components/`)
| ディレクトリ | 主なサブモジュール / 内容 |
|---|---|
| `src/components/context/` | `LocalizationContext` ★（多言語＋Plus 拡張言語）、`PreferenceContext`（設定同期）、`UpdateDialogContext`（更新通知） |
| `src/components/functional/` | `DragDropEmitter`（Tauri D&D イベント橋渡し）、`ThemeProvider`（ダーク/ライト切替） |
| `src/components/models/` | 新設計モデル UI 群：`box-bar/` ★（Plus ボックス UI）、`status-bar/` ★（下部バー・並び替え・表示切替・ボックス入口）、`asset-card/`（カードメニュー・種別バッジ）、`changelog/`（更新履歴）、`data-management-dialog/`（ファイル管理）、`dependency-dialog/`（依存関係）、`memo-dialog/`（メモ）、`reset-dialog/`（初期化）、`square-image/`（サムネイル選択・クロップ）、`thumbnail-optimizer/`（サムネ一括最適化）、`unitypackage-select-dialog/`（UnityPackage 選択） |
| `src/components/model-legacy/` | 既存主要 UI 群：`asset-view/` ★（`AssetView`, `AssetGridView`, `AssetListView`, `AssetViewBackground`）、`AssetCard/` ★、`MainSidebar/` ★（カテゴリ/タグ/対応アバター等の絞り込みサイドバー）、`asset-dialogs/`（`AddAssetDialog` / `EditAssetDialog`）、`preference/` ★（設定トグル・`LanguageSelector`・`ThemeSelector` 等 7 部品）、`AssetSelector/`、`SlimAssetDetail/`、`TaskStatusHandler/`、`UpdateDialog/`、`action-buttons/` |
| `src/components/ui/` | shadcn/ui + Radix UI ベースの共通基本パーツ全 34 ファイル（`button`, `dialog`, `popover`, `select`, `tabs`, `sidebar`, `virtual-scroll` 等） |

### 6-4. Rust 共通クレート (`src-backend/crates/` 全 11 クレート・60 ファイル)

| クレート | ファイル（行数） | 中身・主な公開型／責務 |
|---|---|---|
| `booth` | `booth.rs` (161), `pximg.rs` (214), `cache.rs` (84), `definitions.rs` (39), `error.rs` (34), `client.rs` (9), `lib.rs` (14) | **BOOTH 商品情報取得＆画像解決**。`BoothFetcher` による商品ページ/JSON 取得、`BoothCache`、`PximgResolver` によるサムネイル取得・ローカル保存 |
| `changelog` | `lang.rs` (110), `definitions.rs` (75), `parser.rs` (63), `lib.rs` (9) | **更新履歴パーサー**。`fetch_and_parse_changelog` と優先言語選択（`pick_changes_in_preferred_lang`） |
| `file` | `modify_guard.rs` (597), `image_util.rs` (182), `list.rs` (130), `atomic_write.rs` (67), `cleanup.rs` (65), `open.rs` (21), `lib.rs` (16), `error.rs` (8) | **安全ファイル操作基盤**。`DeletionGuard` / `FileTransferGuard`（ゴミ箱・完全削除・原子移動の安全ガード）、`write_atomic`、`DeleteOnDrop`、JPEG リサイズ＆サムネイル最適化（`image_util.rs`）、エクスプローラー起動 |
| `language` | `structs.rs` (58), `loader.rs` (22), `lib.rs` (6) | **カスタム言語ファイル読込**。`LocalizationData` / `CustomLocalizationData` と JSON ロード |
| `loader` | `preferences.rs` (233), `avatar_wearables.rs` (151), `world_objects.rs` (146), `avatar.rs` (138), `share.rs` (92), `wrapper.rs` ★ (57), `other_assets.rs` (35), `traits.rs` (32), `lib.rs` (18) | **世代互換 JSON ローダー**。旧バージョン（V1〜V5）の `preferences.json`・各種アセット JSON を現行スキーマへ安全マイグレーション読込 |
| `logging` | `worker.rs` (205), `definitions.rs` (134), `lib.rs` (7) | **非同期ファイルロガー**。バックグラウンド書込ワーカー（`initialize_logger`）とログ取得（`get_logs`） |
| `model` | `base.rs` (145), `preference.rs` (140), `asset_trait.rs` (118), `summary.rs` (83), `lib.rs` (22), `ui.rs` (20) | **ドメインモデル定義**。`AssetType`（`Avatar` / `AvatarWearable` / `WorldObject` / `OtherAsset`）、`AssetTrait`、`AssetSummary`、`Theme` / `LanguageCode` / `SortBy` |
| `state` | `definitions.rs` (76), `handler.rs` (48), `lib.rs` (8) | **UI 状態永続化**。ソート順・表示形式等の `AppState` 読込・保存（`StateHandler`） |
| `storage` | `asset_storage.rs` ★ (1136), `json_asset_container.rs` ★ (756), `delete.rs` ★ (668), `search/logic.rs` (520), `find.rs` ★ (149), `search/definitions.rs` (84), `definitions.rs` (53), `utils.rs` (50), `lib.rs` (9), `search/mod.rs` (5) | **アセットデータ永続化＆検索エンジン中核**。`AssetStorage` / `JsonAssetContainer` による全種別 JSON 読み書き、フィルタ検索（`search/logic.rs`）、アセット・画像安全削除（`delete.rs`）、`.unitypackage` 探索（`find.rs`） |
| `task` | `cancellable_task.rs` (151), `commands.rs` (75), `definitions.rs` (23), `lib.rs` (10) | **キャンセル可能バックグラウンドタスク基盤**。`TaskContainer` / `CancellableTask` と進捗・キャンセル Tauri コマンド |
| `zip` | `extractor/logic.rs` (598), `extractor/error.rs` (12), `extractor/mod.rs` (5), `lib.rs` (4) | **ZIP 安全展開エンジン**。文字コード（UTF-8 / Shift-JIS 等）対応・Zip Slip 防止つき展開（`extract_zip`） |

### 6-5. Tauri 本体・コマンド群 (`src-backend/tauri/src/` 全 66 ファイル)

#### コア・起動・プロトコル・定義
| ファイルパス | 行数 | 中身・主な責務 |
|---|---:|---|
| `src-backend/tauri/src/main.rs` | 7 | ネイティブ実行バイナリのエントリポイント（`lib::run()` 呼出） |
| `src-backend/tauri/src/lib.rs` ★ | 373 | Tauri アプリ初期化・プラグイン登録・状態生成・全コマンド登録・DeepLink/プロトコル配線 |
| `src-backend/tauri/src/library.rs` ★ | 749 | **Plus 独自**。本家 KonoAsset との保存先共存・切替・安全コミット・バックアップ管理 |
| `src-backend/tauri/src/app_paths.rs` | 26 | アプリ設定ディレクトリ・データディレクトリ等の標準パス解決 |
| `src-backend/tauri/src/image_protocol.rs` | 153 | カスタムスキームによるローカルサムネイル画像の安全高速配信プロトコル |
| `src-backend/tauri/src/e2e.rs` | 158 | E2E テスト用初期化・ダミー環境フック |
| `src-backend/tauri/src/definitions/{entities.rs, import_request.rs, results.rs, mod.rs}` | 66 / 96 / 56 / 4 | フロントエンド送受信用 DTO・インポート要求・エラー/結果型定義 |

#### Tauri コマンド群 (`src-backend/tauri/src/command/`)
| ファイルパス | 行数 | 公開コマンド・主な責務 |
|---|---:|---|
| `command/mod.rs` | 87 | 全 Tauri コマンドと `tauri-specta` 型エクスポートの集約 |
| `command/asset/mod.rs` ★ | 132 | アセット系コマンド共通処理・ロック/整合性補助 |
| `command/asset/get.rs` | 186 | `get_asset`, `get_sorted_asset_summaries`, `get_asset_displays_by_booth_id` |
| `command/asset/create.rs` ★ | 192 | `request_avatar_import`, `request_avatar_wearable_import`, `request_world_object_import`, `request_other_asset_import` |
| `command/asset/update.rs` ★ | 66 | `update_asset`（メタデータ更新） |
| `command/asset/delete.rs` ★ | 38 | `request_asset_deletion`（アセット本体＋紐づくデータ安全削除） |
| `command/asset/filter.rs` | 16 | `get_filtered_asset_ids`（条件一致 ID 一覧） |
| `command/asset/adapter.rs` ★ | 154 | `import_from_other_data_store`, `export_as_konoasset_zip`, `export_as_human_readable_zip` |
| `command/asset/statistics.rs` | 70 | `get_registration_statistics`, `execute_volume_statistics_calculation_task`, `get_volume_statistics_cache` |
| `command/asset/status.rs` | 10 | `get_load_status`（起動時ロード成否・詳細取得） |
| `command/file/common.rs` ★ | 188 | `get_directory_path`, `list_unitypackage_files`, `migrate_data_dir`, `extract_non_existent_paths` |
| `command/file/image.rs` ★ | 292 | `optimize_and_import_image`, `optimize_images_directory`（サムネイル変換＆一括最適化） |
| `command/file/import.rs` ★ | 45 | `import_file_entries_to_asset`（既存アセットへのファイル追加） |
| `command/file/delete.rs` ★ | 64 | `delete_entry_from_asset_data_dir`（アセット内ファイル個別削除） |
| `command/file/list.rs` | 26 | `list_asset_dir_entry`（アセット内ファイル一覧取得） |
| `command/file/open.rs` | 68 | `open_managed_dir`, `open_data_dir`, `open_metadata_dir`, `open_asset_data_dir`, `open_app_dir`, `open_file_in_file_manager`, `open_logs_dir` |
| `command/external/booth.rs` ★ | 73 | `get_asset_info_from_booth`, `resolve_pximg_filename`, `get_booth_url` |
| `command/suggest/get.rs` | 433 | `get_creator_names`, `get_all_asset_tags`, 各種カテゴリ・対応アバターのサジェスト一覧取得 |
| `command/preference/common.rs` ★ | 55 | `require_initial_setup`, `get_preferences`, `set_preferences` |
| `command/preference/reset.rs` ★ | 110 | `reset_application`（Plus 保存領域保護つきリセット） |
| `command/preference/logging.rs` | 8 | `get_logs`（アプリログ配列取得） |
| `command/language/common.rs` | 36 | `get_current_language_data`, `load_language_file` |
| `command/state/common.rs` | 27 | `get_app_state`, `save_app_state` |
| `command/deep_link/execute.rs` | 22 | `request_startup_deep_link_execution`（起動時 URL スキーム処理） |
| `command/update/common.rs` / `changelog.rs` | 102 / 74 | `check_for_update`, `download_update`, `install_update`, `do_not_notify_update`, `get_changelog` |

#### その他バックエンド実装モジュール (`adapter/`, `importer/`, `deep_link/`, `statistics/`, `updater/`)
| ファイルパス | 行数 | 中身・主な責務 |
|---|---:|---|
| `adapter/exporter/{definitions.rs, konoasset_exporter.rs, human_readable_zip_exporter.rs, util.rs, mod.rs}` | 90 / 179 / 356 / 148 / 37 | KonoAsset 互換 ZIP・人間可読フォルダ構造 ZIP へのエクスポート実装 |
| `adapter/importer/{directory.rs, zip.rs, mod.rs}` | 265 / 148 / 29 | フォルダ／ZIP からの他データストア一括インポート実装 |
| `importer/import_wrapper.rs` ★ / `fileutils.rs` / `mod.rs` | 397 / 302 / 4 | アセット新規登録時のファイルコピー・ZIP 自動展開・失敗時ロールバック処理 |
| `deep_link/{parser.rs, definitions.rs, executer.rs, mod.rs}` | 107 / 44 / 17 / 16 | `konoasset://` 等 DeepLink の構文解析・実行ディスパッチ |
| `statistics/{registration.rs, volume.rs, volume_cache.rs, mod.rs}` | 118 / 157 / 38 / 12 | 登録推移集計・フォルダ容量再帰計測・キャッシュ管理 |
| `updater/{update_handler.rs ★, mod.rs}` | 188 / 2 | アプリ自動更新の検出・DL・適用（Plus 用保護調整あり） |

