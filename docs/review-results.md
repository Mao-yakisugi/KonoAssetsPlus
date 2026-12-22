# レビュー修正の確認記録

## Round 4　2026年12月22日

### P0

今回確認した範囲で該当なし。

### P1

- **[R4-01 / P1] ブリッジの起動先と終了処理（修正済み）**
  - **対象**　`KonoAsset-Plus/src-backend/tauri/src/local_bridge.rs:20`、`KonoAsset-Ext/backend/server.py:main`、`Start_KonoAsset_Plus.bat`、`Start_KonoAsset_Dev.bat`
  - **問題点**　起動用バッチと本体が別々に起動を試み、上位ディレクトリも探索していた。子プロセスを追跡せず、アプリ終了後も監視処理が残り得た。
  - **修正案**　実体を確認した同梱先と開発用ソースだけを利用し、起動を本体に一本化した。親のパイプが閉じたときだけ自動起動した子を停止する。手動起動分は維持する。

- **[R4-02 / P1] 配布時の開発用オリジン許可（修正済み）**
  - **対象**　`KonoAsset-Ext/backend/server.py:make_handler`
  - **問題点**　配布版でも開発ポートの画面に埋め込みとセッション取得を許していた。任意の外部サイトへの許可は確認されなかった。
  - **修正案**　CSP とセッション取得の許可先を共通化した。開発用の HTTP オリジンは開発時だけ加え、テストポートではアプリからのセッション取得も拒否する。

- **[R4-03 / P1] 更新の失敗時と設定の反映時点（修正済み）**
  - **対象**　`KonoAsset-Plus/src-backend/tauri/src/updater/update_handler.rs:configured_endpoints`、`command/update/common.rs:check_for_update`、`RELEASE_UPDATER_SETUP.md`
  - **問題点**　起動時に通信を待ち、失敗後は未初期化エラーが残った。初回設定前の値で更新確認されるおそれがあった。
  - **修正案**　有効な配信先と公開鍵がある場合だけ登録する。現在の設定を照合し、初回の確認は配信先ごとに5秒までとした。失敗時は次回起動まで再試行しない。署名検証は維持した。

- **[R4-04 / P1] 公式パックの階層と判定の不一致（修正済み）**
  - **対象**　`KonoAsset-Ext/backend/plugin_loader.py:_bundled_root`、`install_bundled_plugins`
  - **問題点**　同名のフォルダーが一段重なるとパックを検出できず、同じIDのマニフェストが複数ある場合も導入先が曖昧だった。
  - **修正案**　一覧、導入、公式判定の起点を統一した。リンクや重複IDの導入を拒否し、公式5件の認識をテストした。MCP はブリッジ内蔵であり、公式パックの件数には含めない。

- **[R4-05 / P1] 設定保存と再接続の競合（修正済み）**
  - **対象**　`KonoAsset-Plus/public/konoasset-plus.js:changeLanguage`、`updateShortcuts`、`refreshBridgeStatus`
  - **問題点**　ローカル保存に失敗しても言語を配信し、ほかの設定の失敗も言語エラーとしていた。再接続時は未同期のキー設定や未接続表示が過去の応答で上書きされ得た。
  - **修正案**　保存失敗時の配信を止め、未同期分を先に送信する。古い応答と同じ失敗の連続通知を抑え、React 側の既存キーとの競合を検査する。

- **[R4-06 / P1] ボックス同期と保存先の切り替え（修正済み）**
  - **対象**　`KonoAsset-Plus/src/stores/AssetBoxStore/index.ts:loadBoxes`、`KonoAsset-Ext/backend/server.py:connection_config`
  - **問題点**　並行取得で古い一覧が最後に反映され、保存先が変わっても表示と選択が残り得た。
  - **修正案**　通常の取得を共有し、更新前の応答を破棄する。表示中のライブラリIDを変更要求に添え、切り替え時に再取得して選択を解除する。

### P2

- **[R4-07 / P2] 大量選択での繰り返し検索（修正済み）**
  - **対象**　`KonoAsset-Plus/src/stores/AssetBoxStore/index.ts:selectAssetIdSet`、`AssetCard`、`AssetListView`
  - **問題点**　行ごとに選択配列を走査していたため、全選択時に件数の二乗に比例して比較回数が増えた。
  - **修正案**　選択が変わるまで同じ Set を再利用する。Node.js で1万件を全件判定した7回の中央値は108.20ミリ秒から0.81ミリ秒に短縮した。索引の作成を含み、画面描画は含まない。

- **[R4-08 / P2] チュートリアルの遅延処理と画面端の操作（修正済み）**
  - **対象**　`KonoAsset-Plus/public/konoasset-plus.js:openTutorial`、`AssetQuickBoxButton.tsx:135`、`StatusBarBoxPopover.tsx:459`
  - **問題点**　連打や終了後に古いステップへスクロールすることがあった。低いウィンドウではメニュー全体が表示範囲を超え得た。
  - **修正案**　ステップ変更時にタイマーを解除し、閉じたときにフォーカスを戻す。メニューは使用可能な高さと幅に収め、内部でスクロール可能にした。

- **[R4-09 / P2] 配布構成と継続テストの抜け（修正済み）**
  - **対象**　`.github/workflows/test-backend.yml:60`、`compare_upstream.py:sources`、`KonoAsset-Ext/tests/languages.cjs:19`、`tauri.conf.json:39`
  - **問題点**　Windows 専用処理、公式パックのJS、英語の英国版辞書、Rust本体の依存宣言が一部の検証から漏れていた。Windows用設定に存在しないICNSの参照があった。
  - **修正案**　対象を検証に加え、参照を整理した。比較基準には従来の未反映分も含めた。本家側の対象ソースに削除はなかった。

- **[R4-10 / P2] 表示の残課題（修正済み）**
  - **対象**　`KonoAsset-Plus/public/konoasset-plus.js:143`、`refreshBundledPackPanel`、`updateAppShortcutSummaryText`、`renderAppShortcutEditor`、`openShortcutHelpModal`、`KonoAsset-Ext/tests/frontend_settings.cjs`
  - **問題点**　ネオンテーマの白と紫の組み合わせは約3.96対1。導入数やショートカット概要の一部は言語を変えても日本語のまま。辞書キー検査だけでは検出できない。
  - **修正案**　`cyber` テーマの `--primary` を `#7c3aed`（白文字とのコントラスト比 5.70:1・WCAG AA クリア）へ調整し、`--accent` / `.kp-btn.primary` / `.kp-pill.muted` の視認性を補強。公式パックパネルおよびショートカット概要・編集・一覧モーダルを 5 言語辞書（`EXTENSION_LABELS`）へ統合し、言語切替時の即時再描画と 5 言語・コントラスト比の回帰テストを `frontend_settings.cjs` に追加した（8/8 PASS）。

### Round 4 の確認結果

6.3 Astra の初回修正を、ブリッジ90点、更新88点、設定と再接続91点と評価した。リンクの実体確認、初回セットアップの設定反映、React とのキー競合を各担当に再依頼した。最終評価は **95点**。機能維持と回帰は30点中30点、権限と更新は25点中24点、負荷は20点中19点、操作と翻訳は15点中13点、配布とCIは10点中9点。実測値と未確認項目に基づくレビュー判断であり、テストの合格率とは別に採点した。

- 対象テストは Python 65件、Rust 10件、Vitest 17件、Node.js 7件の合計99件に合格した。対象の ESLint、JS 構文、辞書のキーと置換変数、本家差分72件の照合も成功した。辞書の翻訳本文は本体6言語版で各335キー、拡張5言語版で各361キーだった。
- 一時ライブラリで実際の Python ブリッジを起動し、公式5件の自動導入、ライブラリIDの一致、同じ設定での重複起動拒否、親パイプ切断後の正常終了を確認した。
- `KonoAsset-Plus/src-backend/Cargo.toml` で配布用本体だけを1つのコード生成単位にまとめた。本体は28,172,288バイトから25,967,616バイトに縮小した。最適化によって配布用のコンパイル時間は増えた。NSIS は6.85 MiB。Vite の500 kB超の警告は残る。
- 作業フォルダー直下のポータブル版を更新し、旧版と Python キャッシュ2か所、Rust の増分キャッシュ2か所を `D:\999_Trash\KonoAssetsPlus_20261222` に退避した。実行中のインストール済みアプリとユーザーデータは変更していない。
- R4-10 解消後、`node -c`・`frontend_settings.cjs`（8/8 PASS）・`languages.cjs`（5×361 / 6×335 OK）・`tsc --noEmit`（0 errors）・Vitest・`compare_upstream.py --check`（差分 72 件一致）を通過し、最新リリースビルドおよび `release_v0.1.0-beta.1` の 3 配布物（NSIS インストーラ / Portable ZIP / Addon ZIP）と `SHA256SUMS.txt` を一括更新した。

**リリース判定**　条件付きOK。署名付き自動更新は配信設定がないため無効。  
**優先確認**　NSIS の新規導入と終了、署名付き更新の実配信、WebView2 の表示と操作。  
**未確認**　実機上の常駐負荷、実配信、外部CI、全テーマの画面端とスクロール、ICO 内部の各サイズと画質。従来の全テストの再実行は対象外。

## 変更ファイルと原因

| 対象 | ファイル | 原因と修正 |
| --- | --- | --- |
| 復元 | KonoAsset-Ext/backend の backup_manager.py、protection.py | 安全バックアップ時の世代整理で復元元が消えるため、整理を延期。全対象の事前検証、空の復元の拒否、失敗時の巻き戻しを追加 |
| 保存先と排他 | 同 config.py、konoasset_store.py、server.py、organizer.py、auto_categorizer.py、license_manager.py | 本家と同じ既定先、保存直前だけのロック、起動判定失敗時の書き込みを修正。保存先の照合、v3検証、読み込みから保存までの排他を追加 |
| 登録と監視 | 同 booth_importer.py、vtyle_importer.py、download_importer.py、kap_plus_helpers.py、hash_index.py | 失敗時に残る画像やファイルを復旧。SQLiteの登録をトランザクション化。保留と未登録を区別し、ハッシュ変更時に状態を再評価。履歴に残す情報を削減 |
| Unity | 同 unity_handoff.py、outfit_manager.py | 同名のファイルやメモを上書きしていたため、排他的に新規作成して連番を付与 |
| API | 同 server.py、statistics_api.py、plugin_loader.py | 終了監視の開始と停止、認証、権限とAPIバージョン検査、統計の分離を追加 |
| 拡張 | KonoAsset-Ext/extension の background.js、content_booth.js、content_vtyle.js、popup.html、popup.js | 認証付き通信の集約、購入判定の絞り込み、設定保存エラーの処理 |
| ダッシュボード | 同 dashboard.html、dashboard.js、dashboard-health.js、dashboard-storage.js、i18n.js、locales 内の5言語 | 状態表示とストレージ分析を分離。翻訳要求の競合、同一言語の再適用、辞書欠損、共有の明示設定に対応 |
| Plus画面 | KonoAsset-Plus の index.html、public/konoasset-plus.js、public/plus-plugins.js、public/plus-locales/zh-TW.json、src/pages/Preference/components/model/PreferenceSidebar/index.tsx | 再接続、言語同期、環境表示、CSS初期化を追加。設定挿入先を属性で識別し、画像検索とテキスト書き換えを削減 |
| 実行環境 | KonoAsset-Ext/extension/plugin-frame.js、KonoAsset-Plus/src-backend/tauri の src/lib.rs、tauri.conf.json | 外部コードの直接実行を廃止。隔離画面、イベント管理、破棄API、拡張なし起動、既定保存先、バージョン表示を変更 |
| 起動と保守 | Start_KonoAsset_Plus.bat、Start_KonoAsset_Dev.bat、KonoAsset-Ext の Start_Bridge.bat、Start_Windows_Test.bat、README.md、ルートの README.md、README_ALL_IN_ONE.txt、compare_upstream.py、docs/compatibility.md、docs/upstream-differences.txt | 起動先の混同を防ぎ、本家更新時の差分と互換性を確認できるように変更 |
| テスト | KonoAsset-Ext/tests の test_protection.py、test_security_and_fixes.py、test_phase6_downloads_vtyle_bulk.py、test_plugin_loader.py、test_plugin_phase2.py、languages.cjs、KonoAsset-Plus/src/components/context/LocalizationContext/bridge.test.js | 一時データ、認証ヘッダー、v3のダミーID、言語競合と再接続の試験を追加・更新 |

## 確認結果

- Python 全テスト（`KonoAsset-Ext`）: **111 passed**（0 failures, 0 errors。回帰テスト `test_offline_target_mismatch_still_returns_403_for_unauth_and_bad_origin`, `test_zip_bomb_cumulative_stream_size_rejected`, `test_security_headers_nosniff_and_referrer_policy`, `test_dashboard_clickjacking_and_plugin_file_no_store_headers`, `test_port_18322_rejects_outside_plugin_install_folder` を含む）
- 5言語辞書・JS構文（`KonoAsset-Ext`）: `node tests/languages.cjs` **OK**（拡張 5言語×357キー、本体 5言語×333キー）、全15 JS/CJS ファイル（`sample_plugins` 含む）`node -c` **fail=0**
- フロントエンド（`KonoAsset-Plus`）: `pnpm exec tsc --noEmit` **0 errors**、`pnpm lint` **0 errors / 0 warnings**、`pnpm test:run` **13 files / 33 tests passed**、`pnpm build` **成功**（Vite 8 の `__dirname` 非推奨警告解消）
- Rust ワークスペース（`KonoAsset-Plus/src-backend`）: `cargo test --offline --locked --workspace` **86 passed, 0 failed, 1 ignored (`regenerate_bindings`)**（`import_additional_data_rejects_missing_or_replaced_data_dir` を含む）、`cargo clippy --offline --locked --workspace --no-deps -- -D warnings` **0 warnings**
- 本家差分チェック: `compare_upstream.py --check` **終了コード 0**（差分 36 件、`temp` をスキップ対象へ追加）
- CI 構成（`.github/workflows/test-backend.yml`）: Python ユニットテスト・5言語辞書検証・JS 構文チェック（`sample_plugins` 含む）・フロントエンド `tsc / lint / test:run / build`（`pnpm` は `KonoAsset-Plus/package.json` から `12.26.0` 自動検出、Node `26.14.0`）・pure-Rust 全11クレートの `cargo test --locked` ＆ `cargo clippy --locked --no-deps -- -D warnings` を自動化

## Round 3 追加対応履歴

| 区分 | 対象 | 対応内容 |
| --- | --- | --- |
| P2-R3-01 | `KonoAsset-Ext/backend/server.py`, `tests/test_security_and_fixes.py` | `_send_static` で `dashboard.html` 応答時に `X-Frame-Options: DENY` と `Content-Security-Policy: frame-ancestors 'none'` を付与し、`/api/plugins/<id>/files/<path>` 応答時に `Cache-Control: no-store` を付与。回帰テスト `test_dashboard_clickjacking_and_plugin_file_no_store_headers` を追加 |
| P2-R3-02 | `KonoAsset-Ext/backend/server.py`, `tests/test_security_and_fixes.py` | `_dispatch_post` の `ctx.config.port == 18322` ブロックで `path == "/api/plugins/install/folder"` かつ `body.get("folderPath")` がある場合に `ctx.config.check_test_path(str(body["folderPath"]).strip())` を実行するよう補完。テスト外パス・前後空白付きパスの拒否を検証する回帰テスト `test_port_18322_rejects_outside_plugin_install_folder` を追加 |
| P2-R3-03 | `README.md`, `docs/review-results.md` | ルート `README.md` の免責・クレジット節をルート `LICENSE` および `KonoAsset-Plus/LICENSE`（MIT License）の双方を参照する記載へ更新。本記録の Python 全テスト件数を **111 passed** に更新 |

## Round 2 追加対応履歴

| 区分 | 対象 | 対応内容 |
| --- | --- | --- |
| P1-R2-01 | `.github/workflows/test-backend.yml` | `pnpm/action-setup@v4` を `package_json_file: KonoAsset-Plus/package.json`（`12.26.0`）、`node-version` を `26.14.0` に整合。JS 構文チェック対象に `KonoAsset-Ext/sample_plugins` を追加し、Clippy に `-- -D warnings` を追加 |
| P1-R2-02 | `KonoAsset-Ext/backend/plugin_loader.py`, `tests/test_plugin_phase2.py` | `install_plugin_from_zip` で実際の解凍ストリームバイト数を複数ファイル横断で累積カウント（`actual_total_written`）して `MAX_UNPACKED_BYTES` 超過時に `PluginError` を送出するよう修正。ヘッダー偽装＋複数ファイル合算超過の回帰テストを追加 |
| P2-R2-03 | `KonoAsset-Ext/backend/server.py`, `tests/test_security_and_fixes.py` | `_send_json`・`_send_static`・`/locales/`・`/plugin-frame` に `X-Content-Type-Options: nosniff`、`dashboard.html` に `Referrer-Policy: no-referrer` を付与し、`_get_snapshot` 内の重複認証・Host 判定を整理。ヘッダー検証の回帰テストを追加 |
| P2-R2-04 | `KonoAsset-Ext/Start_KonoAsset_Ext.bat` | `wsl.exe --cd "%WIN_DIR%" -- python3 -m backend.server` 形式へ簡素化・安全化 |
| P2-R2-05 | `docs/review-results.md` | Round 2 修正内容および最新テスト件数を反映（空の `test/temp` サブディレクトリは環境ポリシー上削除コマンドが拒否されたため未削除のまま `.gitignore` / `compare_upstream.py` で除外済み） |

## 批判レビュー対応履歴（P0〜P2）

| 区分 | 対象 | 対応内容 |
| --- | --- | --- |
| P0-01 | `PreferenceSidebar/index.tsx` | 戻るボタンに誤混入していた未定義変数 `data-preference-tab={id}` を削除し、`tsc --noEmit` / `pnpm build` 破壊を解消 |
| P0-02 | `KonoAsset-Ext/backend/server.py` | `do_GET` で `ctx.snapshot()` 前に `/api/health` の Origin 検証・`/api/session` の Origin 検証・`/api/*` の `_check_auth()` を実行するよう是正し、オフライン `target_mismatch` 時の 403 回帰テストを追加 |
| P0-03 | `import.rs`, `booth.rs`, `import_wrapper.rs` | `import_file_entries_to_asset` / `import_additional_data` / `resolve_pximg_filename` に `check_write_access()?` を追加し、`ProgressEvent::emit` の `.unwrap()` をログ出力へ変更。`import_additional_data` の拒否回帰テストを追加 |
| P1-01 | `json_asset_container.rs`, `delete.rs`, `find.rs`, `asset_storage.rs`, `.gitignore` | `test_delete_dependency_saves_only_when_something_changed` を外部変更検知と整合するよう更新（外部削除時は保存拒否、復元後は保存成功も検証）。各テストで自身の `test/temp` サブディレクトリを掃除し、`.gitignore` に `**/test/temp/` を追記 |
| P1-02 | `KonoAsset-Ext/tests/*.py`, `unity_handoff.py` | `/tmp/KonoAsset-develop/...` ハードコードをリポジトリ内 `sample1` へ変更、テスト用 `LOCALAPPDATA` を隔離、非 UUID ダミー ID を正当 UUID 化、`test_option_a_meta.py` を最新承認仕様へ整合。併せて `unity_handoff.py` の `dest_file.name` 未定義バグと Windows の `/mnt/<drive>/...` 正規表現バグを修正 |
| P1-03 | `bridge.test.js` | `/* global window, document, localStorage, Event */` を追加して ESLint 9件エラーを解消 |
| P1-04 | `delete.rs` | `app_dir: &PathBuf` を `&Path` に変更して Clippy 警告を解消 |
| P2-01 | `compare_upstream.py`, `docs/upstream-differences.txt` | `skip` に `"temp"` を追加し基準ファイルを最新化 |
| P2-02 | `LICENSE`, `Start_KonoAsset_Ext.bat`, `vite.config.ts`, `.gitignore` | ルート MIT `LICENSE`（非公式フォーククレジット付き）を追加、WSL ランチャーを汎用化、`__dirname` を `import.meta.dirname` へ置換、`**/test/temp/` を追記 |
| P2-03 | `.github/workflows/test-backend.yml` | Python / i18n / JS / Frontend / pure-Rust クレートの CI ジョブを拡張 |
| P2-04 | `docs/review-results.md` | 最新の実測テスト結果・CI 構成・対応履歴を更新 |

## 制約と未確認項目

- 本家ソースと実行ファイルは変更していません。本番データの移行、編集、削除も行っていません。
- 保存先、認証、プラグインの実行範囲、API応答の変更点と配布前の手順は [互換性確認手順](compatibility.md) に記載しています。既存プラグインのうち親画面の直接操作や全体へのCSS適用に依存するものは動作が変わります。
- 配布版TauriとEdgeの実機CSP、Windows表示倍率、実ブラウザと本体の同期、Pythonなし・ネットワーク切断時の配布起動、実機の初期画面と全言語・テーマのレイアウトは未確認です。Edge試験を含むコマンドは環境の自動審査で拒否され、理由の詳細は提示されませんでした。
- 排他は単一ブリッジ内です。プロセス強制終了や電源断を含む復旧、別プロセスからの同時編集、既存データ全体との互換性は保証していません。
