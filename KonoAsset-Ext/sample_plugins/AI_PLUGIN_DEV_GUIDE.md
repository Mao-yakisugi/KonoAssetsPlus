# KonoAsset+Plus AI 向けプラグイン開発仕様書（Phase 2 / 1枚版）

このドキュメントはそのまま AI アシスタント（Gemini / ChatGPT / Claude 等）へコピペして使えます。

---

## 1. 制約・禁止事項（厳守）
- **対象ファイルのみ**: `manifest.json`, `renderer.js`, `style.css`, アイコン画像（`.png` / `.jpg` / `.jpeg` / `.webp` / `.svg`）, 任意の `.md` / `.txt` / `.json`
- **禁止ファイル**: `.py`, `.pyw`, `.pyc`, `.exe`, `.bat`, `.cmd`, `.ps1`, `.vbs`, `.sh`, `.dll`, `.so`, `.dylib`, `.msi`, シンボリックリンク
- **サイズ上限**: ZIP 10 MB / 展開後合計 25 MB / 最大ファイル数 200 / プラグイン別ストレージ 256 KB
- **セキュリティ**:
  - DOM 構築は `textContent` を使い、`innerHTML` にユーザー/外部データを直接入れない。
  - `fetch` の外部送信や外部 CDN 読み込みは避ける（ローカルブリッジ経由の `api` のみ利用）。
  - 初期状態は必ず `enabled: false`（ユーザーが権限確認後に ON）。

---

## 2. フォルダ構成
```text
my-plugin/
├── manifest.json   # 必須
├── renderer.js     # 任意（UI・ロジック）
├── style.css       # 任意（CSS のみでも可）
└── icon.png        # 任意
```

---

## 3. `manifest.json` スキーマ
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
- **必須**: `id`（`^[a-z0-9][a-z0-9_-]{1,48}$`）, `name`, `version`
- **任意**: `author`, `description`, `minAppVersion`, `icon`, `injects`（`renderer`: `.js`, `css`: `.css`）, `permissions`
- **許可される `permissions`**:
  | 権限ID | リスク | 説明 |
  | --- | --- | --- |
  | `ui:settings` | `low` | 設定パネルを登録します |
  | `toast` | `low` | トースト通知を表示します |
  | `i18n` | `low` | 表示言語を読み取ります |
  | `storage` | `medium` | プラグイン専用データを保存します（最大256KB・ID分離） |
  | `assets:read` | `medium` | 登録アセットの一覧を読み取ります（変更不可） |

---

## 4. 公開 API（`window.KonoAssetsPluginAPI` / スコープ付き `api`）
`renderer.js` には権限チェック済みの `api` が引数で渡されます。権限外の呼び出しは例外になります。

```js
api.id;                              // string
api.version;                         // string
api.permissions;                     // readonly string[]
api.toast(message, tone);            // tone: "info" | "ok" | "warn" | "error"（要 toast）
api.i18n.getLang();                  // "ja" | "en" | "ko" | "zh-CN" | "zh-TW"（要 i18n）
api.i18n.onLangChange((lang) => {}); // unsubscribe 関数を返す（要 i18n）
await api.storage.get(key);          // 保存値または undefined（要 storage）
await api.storage.set(key, value);   // value=null で削除（要 storage）
api.ui.registerSettingsPanel({ id, title, render(container) {} }); // （要 ui:settings）
await api.assets.list();             // 読み取り専用アセット配列（要 assets:read）
```

---

## 5. 最小完成例

### 例A: テーマのみ（JS ゼロ）
`manifest.json`
```json
{
  "id": "theme-sample",
  "name": "Theme Sample (Soft Mint)",
  "version": "1.0.0",
  "author": "KonoAsset+Plus Team",
  "description": "JSを使わず style.css だけで見た目を変える最小テーマプラグイン例です。",
  "injects": { "css": "style.css" },
  "permissions": []
}
```
`style.css`
```css
:root { --kp-accent: #10b981; }
.kp-btn.primary { background: #10b981 !important; border-color: #059669 !important; }
```

### 例B: UI 系プラグイン（設定パネル＋トースト＋ストレージ）
`renderer.js`
```js
(function (api) {
  api.ui.registerSettingsPanel({
    id: "main",
    title: api.id,
    async render(container) {
      const val = (await api.storage.get("memo")) || "";
      const input = document.createElement("input");
      input.type = "text";
      input.value = String(val);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "kp-btn primary";
      btn.textContent = "保存";
      btn.onclick = async () => {
        await api.storage.set("memo", input.value);
        api.toast("保存しました", "ok");
      };
      container.append(input, btn);
    },
  });
})(api);
```

---

## 6. 導入手順（ZIP / フォルダ）
1. 作成したファイル一式を **1 フォルダ** にまとめる（または **ZIP 圧縮** する）。
2. KonoAsset+Plus のサイドバー **「プラグイン」** を開く。
3. **「ZIPから導入」** または **「フォルダから導入」** を選択する（導入後は元ファイル／元フォルダを削除しても動作）。
4. 権限バッジを確認し、問題なければトグルを **ON** にする。

## 対応ショップサイトをプラグインで追加する（Site Adapter 方針）

本体拡張機能（`KonoAsset-Ext/extension`）の権限を最小限（`booth.pm` / `shop.vtyle.com` / `127.0.0.1` のみ）に保つため、
Gumroad / Payhip / Jinxxy など**他のショップサイト対応はプラグイン側で追加する**設計を推奨します。

### 基本構成
1. **UI・設定パネル（`KonoAsset+Plus` プラグイン）**:
   - `manifest.json` に `permissions: ["ui:settings", "toast", "storage"]` を指定
   - ショップ URL の貼り付け欄や取り込み設定画面を `api.ui.registerSettingsPanel()` で追加
   - ユーザー操作で取り込んだ商品メタ情報（`name`, `creator`, `url`, `category`, `tags`）を整形してブリッジ API へ渡す
2. **商品データ形式（共通化ルール）**:
   - `url`: `?query` と `#hash` を除去した正規 URL
   - `source`: `"shop:<site_id>"` のタグを付けると後から絞り込みやすい（例: `shop:gumroad`）
   - `description.boothItemId`: BOOTH 以外のサイトでは `null` のままにする
3. **ブラウザ拡張で自動認識させたい場合（任意）**:
   - 本体 `manifest.json` に `<all_urls>` を追加せず、そのサイト専用の別ミニ拡張またはオプトイン権限として配布すると、一般ユーザーの権限警告を増やさずに済みます。

---

## 7. 拡張機能と連携するプラグインの標準データ設計（価格表示など）
Chrome / Edge の MV3 規約上、外部やローカルから読み込んだ JS（`renderer.js`）を拡張機能内で実行することはできません。そのため、**拡張機能に跨る機能は「拡張機能＝JSONデータを送るだけ」「アプリ側プラグイン＝表示・保存・集計する」**という役割分担（Option A）を標準とします。

### 推奨メタデータ形式（任意フィールド・静的 JSON／実装済み）
拡張機能（本体 `content_booth.js` / `content_vtyle.js` またはコンパニオンミニ拡張）からブリッジ API（`127.0.0.1:18321`）へ送る商品データに、以下のような読み取り専用の任意メタ情報を含めます（バックエンド側 `hash_index.py` / `booth_importer.py` / `vtyle_importer.py` / `/api/assets` で正規化・保存・返却に対応済み。未取得アセットは `null`）。

```json
{
  "name": "Sample Avatar Outfit",
  "creator": "CreatorName",
  "url": "https://booth.pm/ja/items/123456",
  "meta": {
    "source": "booth",
    "price": 1500,
    "currency": "JPY",
    "capturedAt": "2026-12-21T01:00:00Z"
  }
}
```
- `meta.source`: `"booth"` / `"vtyle"` / `"gumroad"` などの取得元サイト識別子
- `meta.price`: 数値（不明・未取得の場合は `null`）
- `meta.currency`: ISO 4217 通貨コード（例: `"JPY"`, `"USD"`、不明なら `null`）
- `meta.capturedAt`: 取得日時の ISO 8601 文字列（任意）

### プラグイン側の注意点
- プラグインは `assets:read` で取得したアセットから `meta` を読み取り、**表示・通貨換算・合計集計など UI 側の処理のみ**を行います（拡張機能へのコード注入や無断スクレイピングは行わない）。
- `meta` や `price` が存在しない既存アセットでもエラーにならないよう、必ず `asset.meta?.price ?? null` のように欠損を許容して実装してください。
- 通貨換算レートや表示設定はプラグイン自身の `api.storage` に保存します。
