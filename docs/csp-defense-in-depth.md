# Tauri CSP 設計前提と多層防御ノート（F-05）

`KonoAsset-Plus/src-backend/tauri/tauri.conf.json` の Content Security Policy に関する設計上の前提・代替防御・今後の段階移行方針を記録します。

## 1. `frame-src 'self' http://127.0.0.1:*` の前提と代替防御

- **前提**: ローカルブリッジ（`KonoAsset-Bridge.exe`）はポート競合回避のため `1024..=65535`（テスト予約 `18322` を除く）の範囲で動的に待受ポートを変更できる設計です。Tauri の静的 CSP ではランタイム動的ポートを静的に固定できないため、`http://127.0.0.1:*` を指定しています。
- **代替防御**:
  1. `KonoAsset-Plus/plus/bridge/endpoint.js`・`KonoAsset-Plus/src/lib/plus-bridge.ts` は現在管理中の単一ブリッジポート（`__KAP_BRIDGE_PORT__`）のみを許可し、他ポートへの iframe 生成を拒否します。
  2. `KonoAsset-Plus/public/plus-plugins.js` は iframe 生成時に `sandbox="allow-scripts"` を強制し、CSPRNG による双方向 `handshakeToken` 検証・`event.source` 一致・フレーム URL/オリジン検証を通過しない通信を破棄します。
  3. ダッシュボード iframe 認証はワンタイム交換コード（30 秒 TTL）＋厳格な `postMessage` オリジン検証のみで行い、マスター `api_token` をブラウザへ渡しません。

## 2. `style-src 'self' 'unsafe-inline'` の現状と段階移行方針

- **前提**: 現行のフロントエンドは React/Radix UI・カスタムテーマ注入・`KonoAsset-Plus/plus/ui/*.js` 内のインライン `style="..."` 属性に依存しています。なお、スクリプト実行面は `script-src 'self'; script-src-attr 'none'; object-src 'none'; base-uri 'self'` で厳格に遮断されており、カスタム CSS は `sanitizeCss` により `@import` / `url()` / バックスラッシュ難読化 / コメント難読化等を遮断しています。
- **段階移行方針**:
  1. `KonoAsset-Plus/plus/ui/*.js` の静的レイアウト用 `style="..."` を静的スタイルシートクラスへ順次移行する。
  2. 動的テーマは CSS カスタムプロパティ（allowlist 検証済み）へ集約し、最終的に `style-src` からの `'unsafe-inline'` 除去を目指す。
