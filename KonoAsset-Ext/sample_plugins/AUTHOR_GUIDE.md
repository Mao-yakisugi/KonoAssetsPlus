# KonoAsset+Plus プラグイン作成ガイド（Phase 2 / AI フレンドリー）

KonoAsset+Plus のプラグインは **静的ファイルのみ**（`manifest.json`, `renderer.js`, `style.css`, アイコン画像）で構成される安全な LiteLoaderQQNT 風プラグインです。
ZIP ファイルまたはフォルダとして「プラグイン」タブからそのまま導入でき、導入後は元ファイル・元フォルダを削除しても問題なく動作します。

## 1. ディレクトリ構成
```text
my-plugin/
├── manifest.json   # 必須
├── renderer.js     # 任意（UI・ロジック）
├── style.css       # 任意（スタイル）
└── icon.png        # 任意（.png / .jpg / .jpeg / .webp / .svg）
```
- **禁止**: `.py`, `.exe`, `.bat`, `.cmd`, `.ps1`, `.sh`, `.dll`, シンボリックリンク
- **上限**: ZIP 10 MB / 展開後合計 25 MB / ファイル数 200 個 / ストレージ 256 KB（プラグインごと）

## 2. `manifest.json` 仕様
```json
{
  "id": "my-plugin",
  "name": "My Plugin",
  "version": "1.0.0",
  "author": "Your Name",
  "description": "プラグインの簡潔な説明",
  "minAppVersion": "1.0.0",
  "icon": "icon.png",
  "injects": {
    "renderer": "renderer.js",
    "css": "style.css"
  },
  "permissions": ["ui:settings", "toast", "i18n", "storage", "assets:read"]
}
```
- `id`: `^[a-z0-9][a-z0-9_-]{1,48}$`（小文字英数字・`-`・`_` のみ）
- `permissions` 一覧：
  - `ui:settings`: プラグイン画面から開ける設定パネルを登録
  - `toast`: 画面右下のトースト通知を表示
  - `i18n`: 現在の UI 言語取得・変更購読
  - `storage`: プラグイン固有の Key-Value 保存（他プラグインと完全分離）
  - `assets:read`: 登録済みアセット一覧の読み取り専用取得

## 3. 公開 API（`renderer.js` 内で `api` として受け取る）
```js
(function (api) {
  api.id;                 // string
  api.version;            // string
  api.permissions;        // readonly string[]
  api.toast(msg, tone);   // tone: "info" | "ok" | "warn" | "error"
  api.i18n.getLang();     // "ja" | "en" | "ko" | "zh-CN" | "zh-TW"
  api.i18n.onLangChange((lang) => {});
  await api.storage.get(key);
  await api.storage.set(key, value); // value=null で削除
  api.ui.registerSettingsPanel({ id, title, render(container) {} });
  await api.assets.list(); // readonly array
})(api);
```

## 4. AI コーディング用プロンプトテンプレート
そのまま ChatGPT / Gemini / Claude 等に貼り付けて使えます：

> KonoAsset+Plus（LiteLoaderQQNT 風プラグイン基盤 Phase 2）向けのプラグインを作成してください。
> - 出力ファイル：`manifest.json`, `renderer.js`, `style.css` のみ（Python/シェル/外部CDN不要）
> - `id` は `^[a-z0-9][a-z0-9_-]{1,48}$` に一致させる
> - `renderer.js` は `(function (api) { ... })(api);` 形式で、必要な `permissions` だけを使う
> - DOM 作成は `textContent` を使い XSS を防ぐ
> - 作りたい機能：（ここに欲しい機能を書く）

## テーマの配色

manifest.json の permissions に `theme` を指定します。CSS のみの場合は theme-sample と同様に :root に `--kap-plugin-accent`、`--kap-plugin-border`、`--kap-plugin-text` の配色を指定します。値は # と16進数6桁です。JavaScript からは `await api.theme.set({"--kap-plugin-accent":"#047857"})` でそのプラグインの配色を置き換えられます。空のオブジェクトを渡すか、プラグインを無効化すると解除されます。任意のセレクタやスタイルは本体に反映されません。
