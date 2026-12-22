# hello-plugin (サンプル)

KonoAsset+Plus プラグイン基盤（Phase 1）用の最小サンプルプラグインです。

## 導入方法
1. プラグイン画面の「フォルダを開く」をクリックします。
2. この `hello-plugin` フォルダごと `<plugin_data>/plugins/` へコピーします。
3. 「再スキャン」を押し、`Hello Plugin` のトグルを ON にしてください（初期状態は安全のためオフです）。

## manifest.json 仕様
- 必須: `id` (`^[a-z0-9][a-z0-9_-]{1,48}$`), `name`, `version`
- 任意: `author`, `description`, `minAppVersion`, `icon`, `injects` (`renderer`, `css`), `permissions`
- 許可される `permissions`: `ui:settings`, `toast`, `i18n`, `storage`, `assets:read`
- 許可される拡張子: `.js`, `.css`, `.png`, `.jpg`, `.jpeg`, `.webp`, `.svg`, `.json`

## 注意
Phase 1 ではフロントエンド（`renderer.js` / `style.css` / アイコン）のみ対応しています。任意の Python やシェル実行には対応していません。
