# KonoAsset-Bridge　Phase 2

Windows x64 用の検証版です。既存の Python 版と起動先を分けています。Tauri は実行ファイルを優先するため、`KonoAsset-Ext` 直下への配置は保留しています。通常起動と NSIS の配布内容は従来どおりです。

## 起動と終了

`KonoAsset-Ext/rust-bridge` で次のように起動できます。ポート 0 は OS が空きポートを選び、起動時に URL を表示します。

```powershell
.\KonoAsset-Bridge.exe --host 127.0.0.1 --port 0 --no-watch
```

- 既定の設定先は実行ファイル横の `plugin_data/config.json`、通常の待受先は `127.0.0.1:18321` です。`--config` で変更できます。別プロセスと併用するときは設定パス、プラグイン保存先、ポートを分けてください。Windows では Python 版と同じ設定パスの多重起動を拒否します。
- 手動起動は Ctrl+C で終了します。親がパイプを保持する場合は `--parent-stdin` を指定し、終了時にパイプを閉じます。監視、終了時登録、ホットキー、プラグイン起動は後続フェーズです。`--no-watch` は互換用に受け付けます。
- `KAP_DEV_SERVER=1` のときだけ通常環境で開発用の `http://localhost:1420` を許可します。テスト用の 18322 は保存先検証と接続元の制限が独立しています。
- 既存設定を指定すると、認証移行、SQLite の初期化、所有者や識別台帳の更新が発生します。Phase 2 はメタデータの更新・復元も行うため、検証には一時データを使います。下記の互換試験は設定・保存先を自動で隔離します。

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

## Phase 3 への引き継ぎ

プラグイン基盤、MCP、外部 REST、BOOTH・VTYLE 通信、履歴取り込み、フォルダー監視、Unity 送信、ホットキー、拡張セットアップは Python 版で引き続き提供します。自動起動先と NSIS の切り替えは、これらの移植と WebView での互換確認後に判断します。
