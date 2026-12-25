# KonoAsset+Plus アップデーター配布・リリース設定ガイド

本書は、`KonoAsset+Plus` の自動アップデーター（`tauri-plugin-updater`）を本番リリース向けに安全に有効化するための手順と、フェイルセーフ検証ゲートをまとめたものです。

## 1. 既定のフェイルセーフ動作（未設定状態）

リポジトリ既定の `src-backend/tauri/tauri.conf.json` では、以下の安全側設定を維持しています。

- `bundle.createUpdaterArtifacts`: `false`
- `plugins.updater.pubkey`: `"YOUR_PUBKEY"`（プレースホルダ）
- `plugins.updater.endpoints`: `["https://github.com/YOUR_OWNER/YOUR_REPO/releases/latest/download/latest.json"]`

この状態では：

1. **実行時遮断**（`src-backend/tauri/src/updater/update_handler.rs`）：
   - プレースホルダ（`YOUR_PUBKEY`, `YOUR_OWNER`, `YOUR_REPO`, `REPLACE_WITH_*`）を含む設定は無効化されます。
   - 本家 KonoAsset のホスト・リポジトリ（`konoasset.dev`, `*.konoasset.dev`, `siloneco/KonoAsset`）を指すエンドポイントは常に遮断されます。
   - 非 HTTPS や危険な TLS 無効化オプション（`dangerousInsecureTransportProtocol` 等）も拒否されます。
   - 結果として、自動更新チェックは実行されず、本家サーバーへの通信も発生しません（手動更新のみ）。
2. **ビルド時ゲート**（`src-backend/tauri/build.rs`）：
   - `PROFILE=release` かつ `createUpdaterArtifacts: true` の場合、または環境変数 `KAP_ENFORCE_UPDATER_CONFIG=1` が指定されている場合に、プレースホルダが残存していればビルドを **panic で即座に停止** します。

> **厳守事項**：偽の公開鍵や架空の配布 URL をリポジトリにコミットしないでください。配布準備が整うまではプレースホルダのままフェイルセーフを維持します。

---

## 2. 署名鍵ペア（Minisign）の生成手順

リリース署名用の鍵ペアは、Tauri CLI の `signer generate` で生成します。

```powershell
# KonoAsset-Plus ディレクトリで実行
pnpm tauri signer generate -w "$HOME\.tauri\konoasset-plus.key"
```

- **秘密鍵**（`konoasset-plus.key`）とパスフレーズは、**絶対にリポジトリへコミットせず**、CI のシークレット（例: `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`）または安全な鍵管理ストレージに保管してください。
- **公開鍵**（`konoasset-plus.key.pub` の中身、Base64 エンコードされた Minisign 公開鍵）を次節の `tauri.conf.json` に設定します。

---

## 3. `tauri.conf.json` の本番設定手順

本番リリース用ブランチまたは CI ビルド工程で、`src-backend/tauri/tauri.conf.json` の以下 2 箇所を更新します。

1. `bundle.createUpdaterArtifacts` を `true` に変更：
   ```json
   "bundle": {
     "createUpdaterArtifacts": true
   }
   ```
2. `plugins.updater` に独自の配布エンドポイント（HTTPS かつ本家 `siloneco/KonoAsset` / `konoasset.dev` 以外）と公開鍵を設定：
   ```json
   "plugins": {
     "updater": {
       "pubkey": "<konoasset-plus.key.pub の内容>",
       "endpoints": [
         "https://github.com/<OWNER>/<REPO>/releases/latest/download/latest.json"
       ]
     }
   }
   ```

---

## 4. リリースビルド時の `KAP_ENFORCE_UPDATER_CONFIG=1` 運用手順

本番リリースビルド（ローカルまたは CI）では、必ず `KAP_ENFORCE_UPDATER_CONFIG=1` を有効にしてプレースホルダの誤出荷を防止してください。

```powershell
$env:KAP_ENFORCE_UPDATER_CONFIG = "1"
$env:TAURI_SIGNING_PRIVATE_KEY = Get-Content -Raw "$HOME\.tauri\konoasset-plus.key"
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = "<鍵のパスフレーズ>"

pnpm tauri build
```

- プレースホルダが残っている場合、`build.rs` が `Release updater build blocked` でビルドを中断します。
- 署名付きインストーラーおよび `.sig` / `latest.json` 生成後、配布先 GitHub Releases 等へアップロードしてください。

---

## 5. 検証手順（リリース前チェック）

リリース前に、`src-backend` で以下のユニットテストを警告ゼロで実行し、プレースホルダおよび本家 URL 遮断ゲートが正常に機能することを確認します。

```powershell
Set-Location KonoAsset-Plus\src-backend
$env:RUSTFLAGS = "-D warnings"
cargo test --package konoasset-plus updater::update_handler::tests
```

確認項目：
- `YOUR_PUBKEY` / `YOUR_OWNER` / `YOUR_REPO` が `configured_endpoints()` で `None`（無効）になること
- `konoasset.dev` / `*.konoasset.dev` / `https://github.com/siloneco/KonoAsset/...`（URL エンコード含む）が遮断されること
- 正当な HTTPS 独自エンドポイント＋有効な Minisign 公開鍵のみが受理されること
- `KAP_ENFORCE_UPDATER_CONFIG=1` 指定時にプレースホルダ残存でビルドが確実に失敗すること
