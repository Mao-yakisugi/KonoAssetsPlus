# KonoAsset+Plus ハイブリッドプラグイン＆MCPサーバー設計書（Phase 3 案）

> **目的**: 現行の安全な静的プラグイン基盤（Phase 2 / Sandbox）を 100% 維持したまま、**① 本体内蔵 MCP ハブ** と **② ユーザー明示許可によるネイティブ／MCP プラグイン実行枠** を両立する。  
> **位置づけ**: 実装前の合意用設計正本（対象: `KonoAsset-Ext/backend` / `KonoAsset-Plus/public`）。

---

## 1. 全体アーキテクチャ（A＋B ハイブリッド）

```mermaid
flowchart LR
    AI["外部 AI クライアント\n(Claude / Gemini / Cursor / Codex 等)"]
    subgraph Host["KonoAsset-Ext Backend (127.0.0.1 限定)"]
        MCP["本体 MCP ハブ\nPOST /mcp (Bearer 認証・既定 OFF)"]
        CoreTools["標準 MCP ツール\n(一覧/検索/詳細/コーデ/統計)"]
        Loader["plugin_loader.py\nManifest検証 + SHA-256 改ざん検知"]
        ProcMgr["plugin_process_manager.py\n子プロセス管理・強制停止・ログ"]
    end
    subgraph UI["KonoAsset+Plus UI (本家 shadcn/ui 準拠)"]
        Sbx["🟢 標準プラグイン\n(iframe sandbox / 静的JS・CSS)"]
        PermUI["プラグイン管理 / MCP設定 /\n2段階許可モーダル"]
    end
    Native["🟠 ネイティブ / 外部 MCP プラグイン\n(Python / Node / 単一実行ファイル・要明示許可)"]

    AI -->|"JSON-RPC 2.0\nStreamable HTTP"| MCP
    MCP --> CoreTools
    MCP -->|"mcp:tools 宣言のみ"| Sbx
    MCP -->|"stdio / 127.0.0.1 プロキシ"| ProcMgr
    ProcMgr -->|"shell=False / 権限限定トークン"| Native
    PermUI <--> Loader
    PermUI <--> ProcMgr
```

### 絶対の安全原則（不変条件）
1. **既定 OFF**: 本体 MCP サーバーも、ネイティブプラグイン実行枠も初期状態は必ず **OFF**。
2. **ローカル限定＋認証必須**: バインドは `127.0.0.1` 固定。MCP 接続には本体 API トークンとは別管理の **MCP 専用 Bearer トークン** を必須とする（UI からワンクリック再発行可）。
3. **3 重ガード（ネイティブ枠）**: 「全体マスタースイッチ ON」＋「プラグイン個別の 2 段階明示許可」＋「全ファイル SHA-256 一致確認」のすべてを満たさない限り実行不可。
4. **完全後方互換**: 既存の Phase 2 プラグイン（`manifest.json` に `runtime` 未指定）は変更なしで従来通り `sandbox` として動作する。

---

## 2. プラグイン種別（2 段階トラスト）と権限一覧

| 区分 | `runtime` | 実行環境 | 導入・有効化フロー | 想定用途 |
| --- | --- | --- | --- | --- |
| **🟢 標準（Sandbox）** | `"sandbox"`（既定） | `iframe sandbox="allow-scripts"`＋通信遮断 CSP | 従来通り一覧から ON（権限一覧を確認） | テーマ、検索/可視化パネル、メモ、宣言的な簡易 MCP ツール提供 |
| **🟠 ネイティブ（Trusted）** | `"native"` | 本体管理下の子プロセス（`shell=False`） | マスタースイッチ ON → 2 段階確認モーダルで明示許可 → 起動 | 独自 MCP サーバー、外部ツール連携（Unity / Blender / BOOTH / AI ローカル処理等） |

### 権限（`permissions`）定義一覧

| 権限 ID | リスク | 対象 | 内容 |
| --- | --- | --- | --- |
| `theme` | 🟢 low | 共通 | 配色トークンの変更（現行） |
| `ui:settings` | 🟢 low | 共通 | 設定画面・左サイドバー配下へのパネル登録（現行） |
| `toast` | 🟢 low | 共通 | トースト通知表示（現行） |
| `i18n` | 🟢 low | 共通 | UI 言語取得・変更購読（現行） |
| `storage` | 🟡 medium | 共通 | プラグイン固有 KV 保存（最大 256 KB・現行） |
| `assets:read` | 🟡 medium | 共通 | 登録アセット一覧・詳細の読み取り（現行） |
| `outfits:read` | 🟡 medium | 共通 | コーデ・クレジット・対応アバター情報の読み取り（新規） |
| `mcp:tools` | 🟡 medium | 共通 | 本体 MCP ハブへ独自ツールを登録（名前空間 `plugin.<id>.*` 強制・新規） |
| `assets:write` | 🟠 high | 共通（※書込確認付） | タグ・メモ・お気に入り等の安全範囲更新（アセット削除・実ファイル削除は不可・新規） |
| `backend:process` | 🔴 critical | Native のみ | 宣言されたローカル子プロセスの起動（新規） |
| `mcp:server` | 🔴 critical | Native のみ | 独自 MCP サーバー（stdio / 127.0.0.1 HTTP）の起動と本体 MCP ハブへの統合（新規） |
| `network:local` | 🟠 high | Native のみ | `127.0.0.1` 宛のローカル通信許可宣言（透明性表示用・新規） |

---

## 3. `manifest.json` 仕様（Phase 3 拡張）

### 例 A: 現行互換＋本体 MCP ハブへツール登録する標準プラグイン（安全枠）
```json
{
  "id": "avatar-finder-mcp",
  "apiVersion": "1.0.0",
  "runtime": "sandbox",
  "name": "Avatar Finder MCP",
  "version": "1.0.0",
  "author": "CommunityDev",
  "description": "対応アバター名から衣装を絞り込む読み取り専用 MCP ツールを追加します。",
  "injects": {
    "renderer": "renderer.js"
  },
  "permissions": ["ui:settings", "assets:read", "mcp:tools"],
  "mcp": {
    "tools": [
      {
        "name": "find_by_avatar",
        "description": "指定アバター名に一致するアセットを検索",
        "readOnly": true,
        "inputSchema": {
          "type": "object",
          "properties": { "avatar": { "type": "string" } },
          "required": ["avatar"]
        }
      }
    ]
  }
}
```
※ 本体 MCP ハブ公開時のツール名は自動的に **`plugin.avatar-finder-mcp.find_by_avatar`** となり、本体ツールや他プラグインの乗っ取りを防ぎます。

### 例 B: 独自 MCP サーバーを内蔵するネイティブプラグイン（要・明示許可枠）
```json
{
  "id": "my-local-mcp",
  "apiVersion": "1.0.0",
  "runtime": "native",
  "name": "My Local MCP Server",
  "version": "1.0.0",
  "author": "CommunityDev",
  "description": "Python 製の独自 MCP サーバーを起動し、本体 MCP ハブへ統合します。",
  "injects": {
    "renderer": "renderer.js"
  },
  "permissions": ["ui:settings", "assets:read", "backend:process", "mcp:server"],
  "backend": {
    "runner": "python",
    "entry": "backend/mcp_entry.py",
    "args": ["--stdio"],
    "transport": "stdio",
    "startupTimeoutSec": 10
  }
}
```

### `backend.runner` の制約（Phase 3 初期）
- 許可ランナー: `"python"`（本体と同じ Python 実行系を使用）、`"node"`（システム検出時）、`"executable"`（プラグイン配下の単一 `.exe` のみ・パストラバーサル厳禁）。
- **絶対禁止**: `shell=True`、システム任意パスの実行（`cmd.exe` / `powershell.exe` 等の直接指定はバリデーション拒否）、シンボリックリンク。
- **環境変数**: OS の全環境変数は引き継がず、最小限（`PATH`・`SYSTEMROOT` 等）＋本体発行の **スコープ付き一時セッショントークン**（`KAP_BRIDGE_URL`, `KAP_PLUGIN_TOKEN`, `KAP_PLUGIN_ID`）のみ渡す。

---

## 4. 本体内蔵 MCP ハブ仕様（Step 1）

### 接続エンドポイント
- **プロトコル**: MCP（JSON-RPC 2.0 / Streamable HTTP）
- **URL**: `http://127.0.0.1:18321/mcp`（既存バックエンドと同居、または設定変更可能な専用ポート）
- **認証**: `Authorization: Bearer <mcp_token>` 必須（`Origin` ヘッダが外部サイトの場合は拒否して DNS リバインディング対策）
- **stdio クライアント向け**: Claude Desktop 等からそのまま繋げる軽量 stdio→HTTP ブリッジスクリプト（1 ファイル）を同梱し、設定画面から貼り付け用 JSON をワンクリックコピー可能にする。

### 標準提供ツール（Step 1 初期セット・すべて読み取り専用で安全）
| ツール名 | 機能 |
| --- | --- |
| `konoasset.list_assets` | キーワード・カテゴリ・タグ・対応アバター・件数上限（既定 50）でアセット一覧取得 |
| `konoasset.get_asset` | 指定アセット ID の詳細・作者・Booth ID・UnityPackage 一覧取得 |
| `konoasset.list_outfits` | 登録済みコーデ一覧取得 |
| `konoasset.get_outfit_credits` | 指定コーデのクレジット一覧生成 |
| `konoasset.find_compatible_assets` | 素体・アバター互換アセット検索 |
| `konoasset.get_statistics` | ライブラリ統計（総数・カテゴリ別件数・容量概況）取得 |

※ 将来の書込系ツール（例: `konoasset.update_asset_tags`）は設定画面の「MCP からの書き込みを許可（既定 OFF）」が ON の場合のみ公開する。

---

## 5. ネイティブ実行・改ざん検知・プロセス管理（Step 2）

### 5.1 SHA-256 改ざん検知（`plugins_state.json` 拡張）
```json
{
  "my-local-mcp": {
    "enabled": true,
    "storage": {},
    "trust": {
      "runtime": "native",
      "approved": true,
      "approvedHash": "sha256:...",
      "approvedPermissions": ["ui:settings", "assets:read", "backend:process", "mcp:server"],
      "approvedCommand": "python backend/mcp_entry.py --stdio",
      "approvedAt": "2026-12-22T15:00:00+09:00"
    }
  }
}
```
- 起動前・再スキャン時にプラグインフォルダ全体の決定論的 SHA-256 を再計算。
- `approvedHash` と 1 バイトでも異なる場合、または `permissions` / `backend` が変更された場合は **自動的に `enabled: false` / 状態 `tampered` に落とし、再許可まで起動禁止**。

### 5.2 プロセススーパーバイザ（`plugin_process_manager.py`）
- **同時起動上限**: 最大 5 プロセス（設定変更可）
- **ログ収集**: `stdout` / `stderr` をリングバッファ（最新 200 行）に保持し、UI から閲覧・コピー可能
- **サーキットブレーカー**: 60 秒以内に 3 回異常終了したら自動停止してトースト警告
- **確実な終了処理**: KonoAsset-Ext 終了時・プラグイン無効化時・強制停止ボタン押下時に子プロセスツリーへ `terminate()` → 3 秒後に残っていれば `kill()`（ゾンビ化防止）

### 5.3 バックエンド API 追加一覧
- `GET /api/mcp/status` / `POST /api/mcp/config` / `POST /api/mcp/token/rotate`（MCP サーバー ON/OFF・設定・トークン再発行・ツール一覧取得）
- `POST /api/plugins/native-policy`（全体マスタースイッチ ON/OFF）
- `POST /api/plugins/<id>/approve`（明示許可の記録：クライアントから確認済みハッシュ・権限一覧を送って一致検証）
- `POST /api/plugins/<id>/stop`（個別キルスイッチ）
- `GET /api/plugins/<id>/logs`（子プロセス最新ログ取得）

---

## 6. UI / UX フロー（本家 shadcn/ui＋水色デフォルトテーマ準拠）

既存の「左サイドバー固定＋右側ペイン切替」構造を一切崩さず、以下を追加します。

1. **「拡張機能」または「プラグイン」画面上部：MCP サーバー設定カード**
   - `MCP サーバーを有効にする` トグル（既定 OFF）
   - 稼働ステータスバッジ（`停止中` / `稼働中 127.0.0.1:18321/mcp`）
   - Bearer トークン（マスク表示＋コピー＋再生成ボタン）
   - 「クライアント設定 JSON をコピー（Claude / Cursor / Gemini 向け）」ボタン
   - 現在公開中のツール一覧（本体標準ツール＋プラグイン追加ツール）

2. **「プラグイン」画面：ネイティブ枠マスタースイッチ＆カード表示**
   - 画面上部に折りたたみ可能な「上級者向け設定」ブロック：
     - `ネイティブプラグイン（ローカルプログラム実行）を許可` トグル（既定 OFF・初回 ON 時に警告確認）
   - 各プラグインカードの表示拡張：
     - 信頼バッジ：`🟢 Sandbox` / `🟠 Native (未許可)` / `🟠 Native (稼働中)` / `🔴 ファイル変更検知（要再許可）`
     - ネイティブ稼働中のみ **`停止（Kill）`** ボタンと **`ログ`** ボタンを表示

3. **ネイティブプラグイン有効化時の「2 段階確認モーダル」**
   - 表示内容：プラグイン名・作者・バージョン・**実際に実行されるコマンド**・**要求権限一覧（高リスクは色強調）**・SHA-256 指紋（先頭 16 桁）
   - 2 つのチェックボックス（両方チェックしないとボタン非活性）：
     - `[ ] このプラグインの作成元を信頼し、PC 上でプログラムが実行されることを理解しました`
     - `[ ] ファイルが変更された場合は自動で停止し再確認が必要になることを確認しました`
   - ボタン：`キャンセル` / **`許可して有効化`**

---

## 7. 段階実装ロードマップ

| Step | 実装範囲 | 主な変更ファイル（予定） | 検収基準 |
| --- | --- | --- | --- |
| **Step 1** | **本体内蔵 MCP ハブ＋静的 `mcp:tools`** | `config.py`, `mcp_server.py`（新規）, `server.py`, `plugin_loader.py`, `plus-plugins.js`, `konoasset-plus.js` | `127.0.0.1/mcp` で Bearer 認証付き `initialize` / `tools/list` / `tools/call` が動作。未認証・外部 Origin は 401/403 拒否。UI から ON/OFF・設定コピー可能。 |
| **Step 2** | **ネイティブ許可枠＋プロセス管理＋2 段階 UI** | `plugin_loader.py`, `plugin_process_manager.py`（新規）, `mcp_server.py`, `server.py`, `konoasset-plus.js`, `sample_plugins/mcp-hello-native/`（新規） | マスタースイッチ OFF 時は起動拒否。許可後起動・ファイル 1 バイト改変で自動停止＆再許可要求・強制停止でプロセス消滅を確認。 |
| **Step 3** | **他開発者向けガイド更新＋API 拡張** | `AUTHOR_GUIDE.md`, `AI_PLUGIN_DEV_GUIDE.md`, テスト一式 | サンプル MCP プラグインを ZIP 導入して Claude/Gemini からツール呼び出し成功。既存全ユニットテスト＆E2E 通過。 |

---

## 8. 着手前の確認事項（要合意ポイント）

1. **MCP エンドポイントのポート構成**: 既存の `127.0.0.1:18321/mcp` に同居させる（おすすめ：シンプル・ポート増えない）か、専用ポートを分けるか？
2. **Step 1 の MCP ツール範囲**: 最初は **読み取り専用 6 ツール**（安全最優先）から開始し、書込系（タグ・メモ編集）は後続オプションでよいか？
3. **ネイティブ枠の初期許可ランナー**: `python` / `node` / `executable(.exe)` の 3 種を許可対象にしてよいか（あるいはまず `python` のみに絞るか）？
