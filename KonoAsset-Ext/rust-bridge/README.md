# KonoAsset-Bridge　Phase 1

Windows x64 用の検証版です。既存の Python 版と起動先を分けています。Tauri が実行ファイルを優先するため、Phase 1 では `KonoAsset-Ext` 直下にコピーしないでください。通常起動と NSIS の配布内容は従来どおりです。

## 起動と終了

`KonoAsset-Ext/rust-bridge` で次のように起動できます。ポート 0 は OS が空きポートを選び、起動時に URL を表示します。

```powershell
.\KonoAsset-Bridge.exe --host 127.0.0.1 --port 0 --no-watch
```

- 既定の設定先は実行ファイル横の `plugin_data/config.json`、通常の待受先は `127.0.0.1:18321` です。`--config` で変更できます。別プロセスと併用するときは設定パス、プラグイン保存先、ポートを分けてください。Windows では Python 版と同じ設定パスの多重起動を拒否します。
- 手動起動は Ctrl+C で終了します。親がパイプを保持する場合は `--parent-stdin` を指定し、終了時にパイプを閉じます。監視、終了時登録、ホットキー、プラグイン起動は後続フェーズです。`--no-watch` は互換用に受け付けます。
- `KAP_DEV_SERVER=1` のときだけ通常環境で開発用の `http://localhost:1420` を許可します。テスト用の 18322 は保存先検証と接続元の制限が独立しています。
- 既存設定を指定すると認証移行、SQLite の初期化・移行、所有者や識別台帳の更新が発生します。本家の `metadata` は読み取り専用です。互換試験は一時データだけで実行します。

## 実装範囲

| 方法 | パス |
| --- | --- |
| GET | `/`, `/dashboard.html`, `/dashboard.js`, `/dashboard-health.js`, `/dashboard-storage.js`, `/i18n.js`, `/locales/<lang>.json`, `/plugin-frame` |
| GET | `/api/health`, `/api/session`, `/api/config`, `/api/config?view=connection`, `/api/stats` |
| POST | `/api/config` |
| OPTIONS | 接続元を検証してプリフライトに応答 |

ダッシュボードと翻訳は実行ファイルに内蔵します。実行ファイル横に `extension` フォルダーがある場合はその中の対象ファイルを優先します。別の場所を指すリンクは拒否します。認証用トークンはログや公開設定に含めません。設定変更では一部の型不正な入力を 400 で拒否します。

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

## Phase 2 への引き継ぎ

ボックス、プラグイン、MCP、拡張機能セットアップ、ショートカットの各 API と、監視・終了時処理は Python 版で引き続き提供します。各 API の互換試験と WebView での確認後に Tauri の自動起動先と NSIS リソースを切り替えます。
