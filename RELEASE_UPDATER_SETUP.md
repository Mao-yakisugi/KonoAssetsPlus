# 自動アップデート（署名付き Tauri Updater）有効化ガイド

KonoAsset+Plus 本体には、本家 KonoAsset と同等の **署名付き自動アップデート機能（Tauri Updater）** と **一般設定の ON/OFF トグル（`autoUpdate`）** がすでに組み込まれています。

公開前は `plugins.updater` を追加せず、`bundle.createUpdaterArtifacts` を `false` のままにします。公開時に以下の 3 ステップを実施してください。

## 更新確認の動作

- 更新確認・変更履歴の取得・更新ファイルのダウンロードを開始する時点の一般設定（`autoUpdate`）を読みます。初回セットアップや更新通知後に OFF へ変更した場合を含め、OFF の間、E2E 実行時、または配信設定がない場合は、既存候補のダウンロードを含め更新のための通信を行いません。
- 公開鍵を読み取れない場合、配信先が空・不正・下記の仮の URL の場合、HTTPS や証明書の検証を無効化した場合は、更新機能を登録しません。
- ON の状態で最初にトップ画面を表示したとき、その時点のチャンネルで非同期に確認します。応答待ちは配信先ごとに最大 5 秒です。オフラインや未公開などで確認できなかった場合も、次回起動まで再試行しません。
- 更新ファイルは Tauri Updater が署名を検証します。検証に失敗したファイルはインストールできません。

---

## 1. 署名用キーペアを 1 回だけ生成する

`KonoAsset-Plus` ディレクトリで以下を実行します（秘密鍵は Git にコミットせず、安全な場所・GitHub Actions Secrets に保管してください）。

```powershell
pnpm tauri signer generate -w "$env:USERPROFILE\.tauri\konoassets-plus.key"
```

生成された **公開鍵（`.pub` ファイルの中身）** をメモします。

---

## 2. `tauri.conf.json` に配信先と公開鍵を設定する

`KonoAsset-Plus/src-backend/tauri/tauri.conf.json` を開き、以下の 2 箇所を更新します（`YOUR_OWNER/YOUR_REPO` は公開先リポジトリへ置き換えてください）。

1. `bundle.createUpdaterArtifacts` を `true` に変更：
   ```json
   "createUpdaterArtifacts": true
   ```
2. `plugins` に `updater` を追加：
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

## 3. 署名付きビルドを作成して GitHub Releases へアップロード

秘密鍵のパス（と設定したパスワード）を環境変数へ設定して `pnpm tauri build` を実行すると、インストーラと一緒に `.sig` 署名ファイルが自動生成されます。

```powershell
$env:TAURI_SIGNING_PRIVATE_KEY = Get-Content "$env:USERPROFILE\.tauri\konoassets-plus.key" -Raw
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = "設定したパスワード"
pnpm tauri build
```

GitHub Releases にインストーラ（`*-setup.exe`）と `latest.json`（バージョン・署名文字列・ダウンロード URL を記載）をアップロードすると、アプリ側で「自動アップデート確認」が ON のユーザーへ本家同様の更新通知・ワンクリック更新が動作します。
