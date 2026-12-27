# KonoAsset+Plus の署名付き自動更新

更新設定は [tauri.conf.json](KonoAsset-Plus/src-backend/tauri/tauri.conf.json) で管理します。配布先は `Mao-yakisugi/KonoAssetsPlus`、更新マニフェストは `https://github.com/Mao-yakisugi/KonoAssetsPlus/releases/download/updater-manifests/{channel}.json` です（`Stable` は `stable.json`、`PreRelease` は `pre-release.json` に解決されます）。初回の署名付きリリースでこの URL にマニフェストを公開するまでは、自動更新を取得できません。以前の手動更新版からは、署名付きの初回版を手動でインストールします。

## 鍵の保管

署名鍵は設定済みです。リリースのたびに作り直すと、既存のアプリが次の署名を検証できなくなります。本家 KonoAsset の鍵や更新先は使用しません。

| 用途 | Windows の保存先 |
|---|---|
| 署名用の秘密鍵 | `%USERPROFILE%\.tauri\konoassets-plus.key` |
| アプリに設定する公開鍵 | `%USERPROFILE%\.tauri\konoassets-plus.key.pub` |
| Windows DPAPI で保護したパスワード | `%USERPROFILE%\.tauri\konoassets-plus.key.password.dpapi` |

リポジトリには公開鍵だけを設定します。GitHub Actions のリポジトリシークレット `TAURI_SIGNING_PRIVATE_KEY` と `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` には、対応する秘密鍵とパスワードを登録します。パスワードの DPAPI ファイルは作成した Windows ユーザーと環境に依存します。PC の移行前に、秘密鍵とパスワードを復元できる安全なバックアップを用意してください。秘密鍵やパスワードをログ、チャット、Git に残さないでください。

## リリース前の検証

リポジトリのルートで実行します。

```powershell
node KonoAsset-Plus/scripts/verify-updater-config.mjs --strict --repo Mao-yakisugi/KonoAssetsPlus
node KonoAsset-Plus/scripts/verify-bridge-sync.mjs
```

`bundle.createUpdaterArtifacts` を `true` にし、`plugins.updater.pubkey` に専用の公開鍵、`plugins.updater.endpoints` に上記の HTTPS URL を設定します。未設定、プレースホルダー、不正な公開鍵、本家の更新先、別リポジトリの URL は厳格検査で拒否されます。

[リリースワークフロー](.github/workflows/release.yml) は公式の `v*` タグに両方のシークレットと厳格検査の成功を要求します。タグはアプリのバージョンに合わせます。署名用の値は署名付きインストーラーのビルド工程だけに渡します。配布物は `*-setup.exe`、対応する `.sig`、`latest.json` です。公開後は更新元のアプリから更新チェックと署名検証を確認してください。

手動配布は `workflow_dispatch` の `allow_unsigned_manual_release` を明示して実行します。この場合はビルド時だけ `createUpdaterArtifacts` を `false`、`pubkey` を空文字列、`endpoints` を空配列に設定し、環境変数 `KAP_ALLOW_MANUAL_UPDATER=1` を明示したうえでインストーラーだけを配布します（通常のリリースビルドでは署名付き Updater 設定がデフォルトで必須検証されます）。署名付きリリースに失敗しても自動で手動配布には移行しません。

## 署名用 PC でのローカルビルド

`KonoAsset-Plus` ディレクトリで次の処理を実行します。ビルド後に署名用の環境変数を消去するので、専用の PowerShell セッションを使用してください。

```powershell
$keyPath = Join-Path $env:USERPROFILE '.tauri\konoassets-plus.key'
$secure = Get-Content -LiteralPath "$keyPath.password.dpapi" -Raw | ConvertTo-SecureString
try {
    $env:KAP_ENFORCE_UPDATER_CONFIG = '1'
    $env:TAURI_SIGNING_PRIVATE_KEY = [IO.File]::ReadAllText($keyPath).Trim()
    $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = [Net.NetworkCredential]::new('', $secure).Password
    pnpm tauri build
    if ($LASTEXITCODE -ne 0) { throw '署名付きビルドに失敗しました' }
} finally {
    Remove-Item Env:TAURI_SIGNING_PRIVATE_KEY, Env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD, Env:KAP_ENFORCE_UPDATER_CONFIG -ErrorAction SilentlyContinue
    $secure.Dispose()
}
```
