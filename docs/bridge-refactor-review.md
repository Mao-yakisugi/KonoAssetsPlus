# ブリッジと Plus UI の変更・検証記録

2026-12-26、Windows 実機。6.3Astra の HTTP、Tauri、JavaScript 各担当の実装を、作業開始時のファイルと比較した。開始時に既存変更があったため、比較基準には手元のソースを使用した。以下の行番号は検証時点のもの。

## 採点と修正

**99 / 100 点、合格。** 最終回の即不合格条件は該当なし。100 点からの減点は1件のみ。

- **−1 点、未使用の互換経路が1件残る。** `KonoAsset-Plus/src-backend/tauri/src/command/bridge/proxy.rs:30` は旧 `GET /health` を許可する。既存の `bridge/tests.rs:8` が明示的に要求するため維持した。HTTP の有効な経路は `KonoAsset-Ext/rust-bridge/src/http/routes.rs:91` の `GET /api/health`。旧パスは同ファイル297行以降で未定義となり、処理には到達しない。互換テストの削除、公開経路の追加は行っていない。

| 回 | 判定 | 検出内容と対応 |
|---|---|---|
| 1 | 0 点 | 必須ゲート違反。共有ボックスの項目削除が404、旧配布物と公開 JS のハッシュ不一致、手動更新モードの Cargo 警告、Vite のサイズ警告。担当へ差し戻し、削除経路を登録し、配布物を再生成。更新設定の矛盾はビルド拒否に強化し、Vite は上限を変更せず依存を分割した。 |
| 2 | 98 点 | 必須ゲート通過。旧互換経路で −1 点、共有 Rust ソースの変更を配布前検査が見逃すため −1 点。後者を追加差し戻し。 |
| 3 | 99 点 | `KonoAsset-Plus/scripts/verify-bridge-sync.mjs:13–21,74–104` で共有5ファイルの欠落と更新を検査。全ゲートを再実行した。 |

## 分割と重複削除

以下では `R` を `KonoAsset-Ext/rust-bridge/src`、`T` を `KonoAsset-Plus/src-backend/tauri/src`、`P` を `KonoAsset-Plus` とする。

| 元ファイル | 開始時 | 変更後 | 主な確認箇所 |
|---|---:|---:|---|
| `R/http.rs` | 3,114 行 | 96 行 | `http/routes.rs:80,297` の155定義から認可、処理先、ライブラリ照合を決定。旧管理経路・セッション禁止・認証必須・公開 GET の各リストを廃止。 |
| `T/command/bridge.rs` | 2,056 行 | 38 行 | `bridge/proxy.rs:29,111,158,312` に23許可定義と本文検証を集約。旧拒否リストと許可判定の二重管理を廃止。 |
| `T/local_bridge.rs` | 2,597 行 | 326 行 | `local_bridge/` の起動、Job Object、ポート、ファイル、ログ、承認、ダイアログに分割。通常版と E2E 版の4応答型を `T/bridge_types.rs` に統合。 |
| `P/public/konoasset-plus.js` | 8,883 行 | 編集元38本、計8,905行、最大717行 | `P/plus/` を `P/scripts/bundle-plus.mjs:11,56,84` の順序で単一 IIFE に結合。公開ファイルは結合後8,987行。 |

入口の行数は削除行数を意味しない。テストを含めて機能別に移動した。共有 DACL、パス検証、設定キー、秘密情報の判定、ポート定数は `shared/bridge_security/` に集約した。

## 認可・秘密情報・本家保護

- **旧実装との比較**　退避した `http.rs` の認可関数を一時的な Rust テストで新実装と直接比較した。155経路 × 認証設定2種 × Origin 7種 × トークン4種 × 本メソッドと OPTIONS の2種で17,360件。通過維持8,686件、401維持2,206件、403維持6,407件、通過から401へ30件、通過から403へ31件。拒否から許可への変更は0件。CORS も許可拡大0件、縮小16件。全経路で旧ライブラリ照合要否と一致した。一時比較コードは製品に含めていない。
- **継続検証**　`R/http/tests/matrix.rs:241,313,376` は経路表と独立した期待値、未定義パス・メソッド、従来の重要21キーと未知キーを確認。ここでの200は認可通過を示す。外部10経路の Bearer、無効時503、401、403、実際の成功応答などは `http/tests/external.rs:80,154` でリクエストを送って確認した。
- **高権限操作**　`R/http/routes.rs:137,150,163–167,228–246`、`http/policy.rs:260,348,376,392`、`http/handler.rs:107,146–166` で Host、Origin、スコープ、設定、ライブラリを検証。管理41件と汎用許可の重複3件を解消。MCP 状態、移行プレビュー、プラグイン停止は `T/command/bridge/{mcp.rs:307,migration.rs:95,plugins.rs:253}` の固定宛先に限定した。既存29コマンドは名前、引数、戻り値、両属性が一致。新規3件を含む32件を登録し、`P/src/components/models/status-bar/fetchBridgeCommand.ts:4–20` で既存画面から振り分ける。
- **秘密の扱い**　`R/config.rs:571–595`、`R/migration/state.rs:223,499`、`R/mcp/tools/privacy.rs:26,212`、`T/local_bridge/logs.rs:75` で通常応答、エクスポート、ログの秘匿を確認。専用の認証処理で要求者本人に渡す値は意図した受け渡しとして区別した。使い切りコード交換は `R/http/handler.rs:81–104`、明示的な MCP トークン表示は `R/mcp/admin.rs:412,431,1066,1448` と `T/command/bridge/mcp.rs:28–41` を参照。
- **承認とファイル保護**　`T/local_bridge/approval.rs:83,103,118`、`files.rs:28`、`shared/bridge_security/win_acl.rs:151–182`、`safe_path.rs:11,59` に stdin、HMAC-SHA256、原子的置換、保護 DACL、リパースポイント検査を保持。`T/local_bridge/tests.rs:288,335,431,440,501,594,617,630` と `R/mcp/admin.rs:1186` が通過した。
- **本家の保存先保護**　`R/lib.rs:152–164`、`R/config.rs:654` で所有ライブラリ、Plus の設定先、起動中の書き込み制限を照合。`rust-bridge/tests/compatibility.rs:35,45,61` のテスト環境隔離、ボックス、保護処理を確認。互換試験のペアは `tests/paired.py:95–116` の独立した一時環境で同じ Rust 実行ファイルを使用する。旧 Python サーバーとの比較ではない。
- **CSP と UI**　`P/src-backend/tauri/tauri.conf.json:24` の `script-src 'self'` と `script-src-attr 'none'` を維持。`P/plus/settings/storage.js:93`、`plugins/api.js:6–20,190`、`bridge/endpoint.js:172` を確認。分割前後で `innerHTML` 代入22、`textContent` 代入232、直接の `JSON.parse` 1、権限チェックの定義・呼び出し13。新しい `eval` や `new Function` はない。

## 実行結果

Rust テストは `RUSTFLAGS="-D warnings"`、各 Clippy は `-- -D warnings` を指定。純 Rust は CI と同じ11クレートを選択した。通常は除外されるバインディング再生成も別途実行した。

| 対象 | 実行内容 | 結果 |
|---|---|---|
| ブリッジ | `cargo test --locked`、`cargo clippy --locked --all-targets`、`sync_bridge.ps1` | 187＋2＋互換17＝206件成功。Clippy、リリースビルド、同期、SHA-256 一致 |
| Tauri | `cargo test --locked -p konoasset --lib`、`cargo clippy --locked -p konoasset --all-targets` | 80件成功。別途 `tests::regenerate_bindings` 1件成功、E2E 機能付き `cargo check` 成功 |
| 純 Rust | `cargo test --locked`、`cargo clippy --locked --no-deps` | 76件成功、Clippy 成功 |
| フロント | `pnpm exec tsc --noEmit`、`pnpm lint`、`pnpm test:run`、`pnpm build` | 型・lint・21ファイル68件・ビルド成功 |
| 配布 | `verify:plus`、`verify:dist-sync`、`verify:updater-config`、`verify:bridge-sync` | 編集元38本、公開10ファイル、手動更新の厳格な無効設定、バイナリ同期を確認 |
| 拡張 | Python unittest、`languages.cjs`、`frontend_settings.cjs`、`port_sync.cjs`、`node -c` | 1件、言語検証、27件、5件、JS/CJS 83本が成功 |

同期済みブリッジの SHA-256 は `E1EAEBCD346D7352B45C5746D7DEA6904563FDF9EDFC33D32EE6370FAE967FF6`。
