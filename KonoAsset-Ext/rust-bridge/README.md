# KonoAsset-Bridge　Phase 4B

Windows x64 用の単一バイナリ（Rust 製・Python 不要）です。`KonoAsset-Ext/Start_Bridge.bat`・`Start_Windows.bat`・`Start_Windows_Test.bat` および Tauri / NSIS 配布構成は `KonoAsset-Ext/KonoAsset-Bridge.exe` を優先・単体同梱する Phase 4B 構成へ移行済みです（開発・互換テスト用の `backend/*.py` はリポジトリ内のみ保持し、配布物からは除外）。

## 起動と終了

`KonoAsset-Ext/rust-bridge` で次のように起動できます。ポート 0 は OS が空きポートを選び、起動時に URL を表示します。

```powershell
.\KonoAsset-Bridge.exe --host 127.0.0.1 --port 0 --no-watch
```

- 既定の設定先は実行ファイル横の `plugin_data/config.json`、通常の待受先は `127.0.0.1:18321` です。`--config` で変更できます。別プロセスと併用するときは設定パス、プラグイン保存先、ポートを分けてください。Windows では Python 版と同じ設定パスの多重起動を拒否します。
- `--open` を指定すると待受開始後に既定ブラウザーでダッシュボード（`http://127.0.0.1:<port>/`）を開きます（`--mcp-stdio` 指定時や `KONOASSET_DISABLE_OS_OPEN=1` 時は無効）。
- `--mcp-stdio` を指定すると、標準入出力の改行区切り JSON-RPC 2.0 を `KAP_MCP_URL`（ローカルループバック限定）へ転送する MCP stdio ブリッジとして単体動作します（Python 不要）。
- 手動起動は Ctrl+C で終了します。親がパイプを保持する場合は `--parent-stdin` を指定し、終了時にパイプを閉じます。`--no-watch` を省略すると、フォルダー監視、本体の終了検出、グローバルホットキーが有効になります。指定すると手動スキャンなどの HTTP API のみ利用できます。
- `KAP_DEV_SERVER=1` のときだけ通常環境で開発用の `http://localhost:1420` を許可します。テスト用の 18322 は保存先検証と接続元の制限が独立しています。
- 既存設定を指定すると、認証移行、SQLite の初期化、所有者や識別台帳の更新が発生します。商品登録と取り込みはメタデータを更新するため、検証には一時データを使います。下記の互換試験は設定・保存先を自動で隔離します。

## 実装範囲

| 方法 | パス |
| --- | --- |
| GET | `/`, `/dashboard.html`, `/dashboard.js`, `/dashboard-health.js`, `/dashboard-storage.js`, `/i18n.js`, `/locales/<lang>.json`, `/plugin-frame` |
| GET | `/api/health`, `/api/session`, `/api/config`, `/api/config?view=connection`, `/api/stats` |
| POST | `/api/config` |
| OPTIONS | 接続元を検証してプリフライトに応答 |

ダッシュボードと翻訳は実行ファイルに内蔵します。実行ファイル横に `extension` フォルダーがある場合はその中の対象ファイルを優先します。別の場所を指すリンクは拒否します。認証用トークンはログや公開設定に含めません。設定変更では一部の型不正な入力を 400 で拒否します。

## Phase 2 で追加したローカル API

以下はすべて `/api` 配下です。パス中の `{id}` は各項目の識別子です。

| 対象 | GET | POST |
| --- | --- | --- |
| ボックス | `/boxes` | `/boxes`、`/boxes/create`、`/boxes/move`、`/boxes/{id}`、同パス末尾の `/delete`、`/clear`、`/assets/add`、`/assets/remove`、`/share`、`/shared-items/rematch`、`/shared-items/{itemId}/delete` |
| 共有・分類保護 | — | `/boxes/import-share/preview`、`/boxes/import-share`、`/assets/{id}/boxes`、`/assets/{id}/sensitive` |
| アセット | `/assets`、`/assets/unclassified`、`/assets/{id}/compatible?includeManualFit=false` | `/assets/bulk-update`、`/assets/{id}/extra`、`/assets/{id}/archive-original` |
| ライセンス・分類 | `/licenses`、`/shared-bodies`、`/categorize/rules` | `/licenses/bulk`、`/shared-bodies`、`/categorize/rules`、`/categorize/preview`、`/categorize/apply` |
| 重複・容量 | `/hashes/duplicates`、`/storage/analyze?topN=30` | `/hashes/scan` |
| バックアップ | `/backups` | `/backups`、`/backups/{id}/restore`、`/backups/prune`、`/backups/delete` |
| コーデ | `/outfits`、`/outfits/{id}/credits` | `/outfits`、`/outfits/{id}/delete` |
| 移行 | `/migration/export` | `/migration/export`、`/migration/preview`、`/migration/import` |

- ライブラリ単位の変更には `X-KonoAsset-Library-Id` または本文の `libraryId` が必要です。メタデータの変更前には保存先、本体の稼働状態、v3 形式、外部変更を検査します。完全復元では削除対象の再確認が必要です。
- 共有コードはローカルで変換します。Discord への送信や URL の取得は行いません。センシティブ判定と非表示設定に対応し、年齢制限の解除や制限対象の共有は対象外です。
- 移行は `merge` と `replace` に対応します。認証トークンとネイティブ実行の承認は移しません。復元前のバックアップに失敗した場合も処理を中止します。SQLite の確定に失敗したときは設定ファイルも復旧し、他のプロセスによる変更を検出したファイルは上書きしません。

## Phase 3 で追加したローカル API

表中のパスの先頭に `/api/` を付けます。

| 対象 | GET | POST |
| --- | --- | --- |
| BOOTH | `booth/crawl` | `booth/tags/fetch`、`booth/crawl/add`、`booth/crawl/fetch`、`booth/crawl/register`、`booth/auto-capture`、`booth/flush-purchased`、`booth/crawl/{id}/delete` |
| VTYLE・更新確認 | `updates` | `vtyle/register`、`updates/check`、`updates/{id}/dismiss` |
| 監視 | `watcher/queue` | `watcher/scan`、`watcher/queue/{id}/status` |
| ダウンロード | `downloads/history-dbs` | `downloads/scan`、`downloads/import`、`downloads/auto-link` |
| Unity | `unity/projects`、`unity/assets/{id}/files`、`unity/history` | `unity/projects`、`unity/send`、`outfits/{id}/send-unity` |
| ショートカット | `shortcuts/status` | `shortcuts/config`、`shortcuts/toggle-unity` |
| 拡張機能 | `extension/setup-info` | `extension/ping`、`extension/open-folder`、`extension/open-guide` |

### 監視と自動反映

- 監視先は `watch_dirs`、対象は `watch_extensions`、間隔は設定ファイルの `watch_interval_sec` で指定します。監視先や対象拡張子を API で更新すると監視を切り替えます。変更のないファイルはサイズ・更新日時からハッシュを再利用します。重複索引の変化は次の走査で反映します。
- `booth_auto_register_purchased` と `auto_flush_on_exit` が両方有効なとき、本体の終了を4秒ごとに確認します。起動時の購入済み保留分も対象です。`--parent-stdin` の EOF でも最終確認します。ライブラリの変更、停止を確認できない場合、共有保存先では自動登録しません。
- 登録やダウンロード取り込みは `allowIfRunning` が指定されても本体稼働中と共有保存先で拒否します。保存直前にライブラリとメタデータの外部変更を再検証します。センシティブなアセットは Unity 送信や送信履歴から除きます。

### 通信と外部連携

- WinHTTP を使い、HTTPS の `booth.pm`、そのサブドメイン、`shop.vtyle.com` に用途別に限定します。転送先を毎回検査し、最大3回まで追跡します。タイムアウトは10秒、応答の上限は JSON・HTML が4 MiB、画像が10 MiB です。認証情報や Cookie は転送しません。
- Chrome と Edge は本人のプロファイルから履歴を検出します。手動指定は本人の履歴、監視先や Downloads に置いた `History`、`History.sqlite`、`History.sqlite3`、`History.db`、`History_copy.sqlite` に限定します。一時コピーを読み取り専用で開きます。18322 では実プロファイルを探索せず、監視先と Unity プロジェクトもテスト領域内に限ります。
- Windows のホットキーは設定変更時に再登録し、終了時に解除します。18322 では登録や Unity 起動を行いません。拡張フォルダーとガイドを開く操作はローカル UI に制限します。`KONOASSET_DISABLE_OS_OPEN=1` で OS の起動操作を抑止できます。
- 検証用 EXE は隣に `extension` がなければ `rust-bridge` の一つ上の `extension` を参照します。拡張の導入には実際の `manifest.json`、`/extension-setup-guide.html` の配信には既存のガイドファイルが必要です。

## Phase 4A で追加したプラグイン基盤・MCP・外部 REST API v1

### プラグイン管理（`/api/plugins` 配下・本体トークン認証）

| 対象 | GET | POST |
| --- | --- | --- |
| 一覧・同梱・再検証 | `/api/plugins`、`/api/plugins/bundled`、`/api/plugins/orphaned-storage` | `/api/plugins/bundled/install`、`/api/plugins/rescan`、`/api/plugins/open-folder`、`/api/plugins/native-policy` |
| 導入（3 経路） | — | `/api/plugins/install/zip`（16 MiB 上限）、`/api/plugins/install/folder`、`/api/plugins/install/files`（16 MiB 上限） |
| 個別操作・ネイティブ | `/api/plugins/{id}/logs` | `/api/plugins/{id}/toggle`、`/api/plugins/{id}/approve`、`/api/plugins/{id}/revoke`、`/api/plugins/{id}/stop`、`/api/plugins/{id}/uninstall`、`/api/plugins/{id}/purge-storage`、`/api/plugins/{id}/open-folder` |
| 保存領域・配信 | `/api/plugins/{id}/storage`、`/api/plugins/{id}/files/{relpath}`、`/api/plugins/{id}/media`、`/api/plugins/{id}/media/{slot}`（Range 206 対応） | `/api/plugins/{id}/storage`（256 KB 上限）、`/api/plugins/{id}/media/{slot}`（JSON Base64 / 生バイナリ＋`X-Filename`）、`/api/plugins/{id}/media/{slot}/delete` |

- ZIP 導入は ZipSlip、シンボリックリンク、展開サイズ上限超過（実展開量を含む）、ファイル数上限超過、破損アーカイブを拒否します。
- ネイティブプラグインは 3 重ガード（全体スイッチ `allow_native_plugins` ＋ SHA-256 承認ハッシュ照合 ＋ 個別有効化）と `shell=False`・環境変数ホワイトリスト・Windows Job Object（親終了時の子プロセス自動停止）・200 行ログリングバッファ・サーキットブレーカーで管理します。改ざん検出時は稼働中プロセスを即停止します。
- 本体バイナリは Python 不要ですが、Python 製ネイティブプラグイン（`runner: "python"`）利用時のみ `PATH` から `py -3` / `python` / `python3` を自動検出し、未導入時は導入案内エラーを返します。

### MCP ハブ ＆ 外部 REST API v1

| 区分 | GET | POST |
| --- | --- | --- |
| 管理 API（本体トークン） | `/api/mcp/status`、`/api/mcp/openapi`、`/api/mcp/audit?limit=50` | `/api/mcp/config`、`/api/mcp/audit/clear`、`/api/mcp/kill-switch`、`/api/mcp/r18`、`/api/mcp/local-token`、`/api/mcp/token/rotate` |
| 外部公開（Bearer 認証・既定 OFF） | `/api/v1/status`、`/api/v1/assets`、`/api/v1/assets/{id}`、`/api/v1/assets/{id}/compatible`、`/api/v1/boxes`、`/api/v1/outfits`、`/api/v1/outfits/{id}/credits`、`/api/v1/stats` | `/mcp`（JSON-RPC 2.0：標準ツール＋`plugin.<id>.*`）、`/api/v1/downloads/import`（`mcp_allow_write=true` 必須） |

- `mcp_enabled` / `rest_api_enabled` / `mcp_allow_write` / `allow_native_plugins` / `mcp_local_full_token_enabled` / `mcp_r18_allow_persistent` はすべて既定 `false` です。Bearer 認証は定数時間比較で行い、Safe モード時は R-18・AI 非表示ボックス・ローカルパス・内部ファイル名を完全に除外します。
- クライアントスニペットの `stdioBridge` は実行中の `KonoAsset-Bridge.exe --mcp-stdio` を優先出力します。

## ビルドと検証

Rust 安定版、MSVC の C++ ビルドツールと Windows SDK を使います。既存実装を呼ぶ結合テストには Python 3.12 が必要です。実行時には Python と SQLite の別途インストールは不要です。

```powershell
cargo test --locked
cargo clippy --locked --all-targets -- -D warnings
cargo fmt --check
$env:RUSTFLAGS = '-C target-feature=+crt-static'
cargo build --locked --release --target x86_64-pc-windows-msvc
```

配布候補は `target/x86_64-pc-windows-msvc/release/KonoAsset-Bridge.exe` です。SQLite は `rusqlite/bundled` を使い、上のビルドで MSVC ランタイムを静的にリンクします。

`tests/compare.py` は Python 版と HTTP ステータス、JSON、主要ヘッダ、静的本文を比較します。日時、実装固有の Server ヘッダ、JSON の空白・キー順は比較対象外です。nonce は本文と CSP の一致を確認してから置き換えます。別途、DB を両方向で開き、台帳、再接続、同時保存、保存失敗、親の終了を検証します。

Phase 2 では `tests/paired.py` が Python と Rust に独立した一時ライブラリを用意します。両者で SQLite、標準・短縮共有コード、移行バンドルを相互に読み込みます。実機で本体が起動しているときはオリジナル保存の拒否を検証します。

Phase 3 の `tests/booth.py`、`tests/downloads.py`、`tests/desktop.py` は、ローカルの応答データと一時 DB を使います。外部サイトへの実通信、実際の Unity の起動や画面切替は行いません。通常の比較に加え、テストハーネスだけに組み込む停止状態の模擬サーバーで登録・復旧・親の終了時の反映を確認します。実行用 EXE に本体の稼働判定を無効にする設定はありません。

Phase 4A の `tests/plugins.py`、`tests/native.py`、`tests/mcp.py`、`tests/hub.py` は、独立した一時ライブラリと一時プラグイン領域で同梱導入・不正 ZIP 防御・Range 配信・ネイティブ 3 重ガード＆改ざん停止・MCP/REST v1 の Safe モード非露出・`--mcp-stdio` 転送を Python 版と対比検証します。

## Phase 4B（最終切替・配布構成）

- **起動バッチの Rust 優先化**: `KonoAsset-Ext/Start_Bridge.bat`、`Start_Windows.bat`、`Start_Windows_Test.bat` は同階層の `KonoAsset-Bridge.exe`（開発時は `rust-bridge/KonoAsset-Bridge.exe`）を最優先で起動します。`Start_Windows.bat` / `Start_Windows_Test.bat` は `--open` オプションを渡し、PowerShell のポーリング待機なしで既定ブラウザーを開きます。`KonoAsset-Bridge.exe` が無く、かつ開発用の `backend/server.py` が存在する場合のみ Python へフォールバックします。
- **配布物の完全脱 Python 化**: `KonoAsset-Plus/src-backend/tauri/tauri.conf.json` の `bundle.resources` を `backend/*.py` から `KonoAsset-Ext/KonoAsset-Bridge.exe` 単体同梱へ切り替えました。リポジトリ内の `backend/*.py` は開発・Python 互換テスト・CI 用に維持し、`KonoAsset-Bridge.exe` 自体は Git 管理外のリリースビルド成果物として管理します。
- **Python 製ネイティブプラグイン**: 本体動作には Python 不要です。ユーザーが Python 製ネイティブプラグイン（`runner: "python"`）を導入した場合のみ `PATH` から `py -3` / `python` / `python3` を自動検出します。
- **Tauri ビルド前の準備**: `cargo build --locked --release --target x86_64-pc-windows-msvc`（`RUSTFLAGS='-C target-feature=+crt-static'`）で生成したバイナリを `KonoAsset-Ext/KonoAsset-Bridge.exe` に配置してから `pnpm tauri build` を実行してください。
