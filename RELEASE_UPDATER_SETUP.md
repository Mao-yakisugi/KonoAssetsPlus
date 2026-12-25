# 自動アップデート（署名付き Tauri Updater）有効化ガイド

KonoAsset+Plus 本体には、**KonoAsset+Plus 専用の署名付き自動アップデート機能（Tauri Updater）** と、一般設定および拡張機能設定（`#kp-plus-updater-card`）双方から連動操作できる更新チャンネル設定・手動確認機能が組み込まれています。

現在はテスト構成として、`KonoAsset-Plus/src-backend/tauri/tauri.conf.json` の `plugins.updater` 1か所に仮エンドポイントと仮公開鍵を集約しています（`bundle.createUpdaterArtifacts` は `false`）。仮設定のままでも起動時・手動確認時にクラッシュせず、ビルド時には `cargo:warning` で「自動更新無効（手動更新のみ）」を明示警告し、アプリ UI 上（`#kp-plus-updater-card`）にも「自動更新無効（手動更新のみ）」状態を常時表示します。

## 安全ガードと更新確認の動作

- **本家 KonoAsset との完全分離**: `siloneco/KonoAsset` および `konoasset.dev` 系のエンドポイントは URL 正規化後に自動拒否され、`get_changelog` も本家 `releases.konoasset.dev` へ通信しません。
- **暗号学的境界**: 本家 KonoAsset とは別の **KonoAsset+Plus 専用 Minisign キーペア** を使用するため、本家や第三者の署名ファイルは検証に失敗しインストールできません。
- **未設定・OFF 時の非通信**: 仮の `YOUR_OWNER` / `YOUR_REPO` / `YOUR_PUBKEY` のままの場合、公開鍵が不正な場合、HTTPS 以外・証明書検証無効化の場合、または設定が「アップデートしない（`autoUpdate = false`）」および E2E 実行時は更新通信を一切行いません。
- **ビルド時誤出荷ガード＆警告**: `bundle.createUpdaterArtifacts` を `true` にしてリリースビルドを実行した場合（または環境変数 `KAP_ENFORCE_UPDATER_CONFIG=1` を指定した場合）、`tauri.conf.json` に `YOUR_PUBKEY` / `YOUR_OWNER` / `YOUR_REPO` が残っていると `build.rs` がビルドを即座に停止します。`createUpdaterArtifacts: false` のビルドでもプレースホルダが残存している場合は `cargo:warning` で自動更新無効（手動更新のみ）であることをビルドログに明示します。
- **UI 明示表示**: 未設定ビルドでは、`#kp-plus-updater-card` の初期表示時点で「自動更新無効（手動更新のみ）」ステータスを表示し、黙って無効化される状態を防ぎます。
- **起動時／手動確認**: 起動時は初回のみ非同期確認（タイムアウト 5 秒）。拡張機能設定の「今すぐ確認」からは手動再確認（タイムアウト 10 秒・多重実行防止付き）を行えます。

---

## 1. KonoAsset+Plus 専用の署名用キーペアを 1 回だけ生成する

`KonoAsset-Plus` ディレクトリで以下を実行します（秘密鍵は Git にコミットせず、安全な場所・GitHub Actions Secrets に保管してください）。

```powershell
pnpm tauri signer generate -w "$env:USERPROFILE\.tauri\konoassets-plus.key"
```

生成された **公開鍵（`.pub` ファイルの中身）** を控えます。

---

## 2. `tauri.conf.json` の仮設定（1か所）を本番値へ差し替える

`KonoAsset-Plus/src-backend/tauri/tauri.conf.json` を開き、以下の 2 点を本番値へ更新します。

1. `bundle.createUpdaterArtifacts` を `true` に変更：
   ```json
   "createUpdaterArtifacts": true
   ```
2. `plugins.updater` の仮 `pubkey` と `YOUR_OWNER/YOUR_REPO` を本番リポジトリと公開鍵に差し替え：
   ```json
   "updater": {
     "pubkey": "ここに生成した公開鍵文字列を貼り付け",
     "endpoints": [
       "https://github.com/YOUR_OWNER/YOUR_REPO/releases/latest/download/latest.json"
     ]
   }
   ```
   ※チャンネル別配信を行う場合は `.../{channel}.json` と書くと、`stable.json` / `pre-release.json` に自動置換されます。

---

## 3. 署名付きビルドを作成して GitHub Releases へ `latest.json` を配置

秘密鍵とパスワードを環境変数へ設定して `pnpm tauri build` を実行すると、インストーラ（`*-setup.exe`）と一緒に `.sig` 署名ファイルが自動生成されます。

```powershell
$env:TAURI_SIGNING_PRIVATE_KEY = Get-Content "$env:USERPROFILE\.tauri\konoassets-plus.key" -Raw
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = "設定したパスワード"
pnpm tauri build
```

GitHub Releases のリリースアセットに、生成されたインストーラ（`*-setup.exe`）と `latest.json`（バージョン・公開日時・`.sig` の署名文字列・インストーラのダウンロード URL を記載）をアップロードすると、KonoAsset+Plus の自動更新および「今すぐ確認」が有効化されます。
