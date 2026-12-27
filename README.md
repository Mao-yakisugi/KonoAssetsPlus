# KonoAsset+Plus & KonoAsset-Ext (`v0.2.0`)

**日本語** | [English](docs/README.en.md) | [한국어](docs/README.ko.md) | [简体中文](docs/README.zh-CN.md) | [繁體中文](docs/README.zh-TW.md)

本家 [KonoAsset](https://github.com/siloneco/KonoAsset)（MIT License）の既存環境に**非破壊で追加・併用できる**、非公式の拡張・改変プロジェクトです。  
本家のアセットデータ形式（`metadata/*.json` v3）や本家アプリ本体・設定を変更せず、ボックス管理・Discord 共有コード・ローカルブリッジ・ブラウザ拡張・内蔵 MCP ハブ・プラグイン基盤を追加できます。

> **📘 はじめての方へ — 詳しい設定・使い方ガイド**  
> 初期設定・本家との共存・ブラウザ拡張・API トークン・ボックス共有・R-18 フィルター・外部 AI (MCP) 連携・お引っ越しバックアップ・トラブル対処は **[設定・使い方ガイド（日本語）](docs/SETUP_GUIDE.ja.md)** をご覧ください。

---

## ご利用にあたってのご注意（`v0.2.0`）

- 本家データと併用・共有する前に、必ず本家フォルダの**バックアップを別の場所へ作成**してください。
- **標準推奨（本番利用）は「本家 KonoAsset ＋ ドッキング拡張（`KonoAsset-Ext` / Addon ZIP）」**です。改変済み本体を同梱する **NSIS インストーラー版（`KonoAsset+Plus`）はテスト・検証環境向け**の位置づけとなります。
- Windows では単一バイナリ **`KonoAsset-Bridge.exe`（Rust 製）** を同梱しており、**Python のインストールなしで動作**します（※ Python 製ネイティブプラグインを利用する場合のみ Python 3 が必要です）。
- テスト用に本家と保存先を共有する場合は、**本家 KonoAsset と KonoAsset+Plus を同時に起動・編集しないでください**。
- 本リポジトリは本家 KonoAsset 開発者様とは無関係の非公式フォークおよび追加拡張ツールです。コードのライセンスは [`LICENSE`](LICENSE) および [`KonoAsset-Plus/LICENSE`](KonoAsset-Plus/LICENSE)（MIT License）、アプリアイコンのライセンスは [`LICENSE (icon)`](LICENSE%20(icon))（[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)）を参照してください。

---

## 導入に必要なもの（動作要件・事前準備）

| 項目 | 必須 / 任意 | 内容 |
|---|---|---|
| **OS** | **必須** | Windows 10 / 11（64-bit）※ macOS / Linux 対応は `v0.3.0` 以降で実装予定 |
| **本家 KonoAsset** | **標準構成では必須** | 標準推奨の **ドッキング構成（Addon ZIP / `KonoAsset-Ext`）** は本家公式アプリと組み合わせて使います。テスト・検証用の **NSIS インストーラー版** のみ改変済み本体を同梱しており単独動作します |
| **Python 3（3.9 以上推奨）** | **任意（Python 製ネイティブプラグイン利用時のみ）** | Windows 通常利用・配布版は **単一バイナリ `KonoAsset-Bridge.exe` 同梱により Python 不要で動作**します。Python 製ネイティブプラグイン（`runner: "python"`）または開発時のソース起動・互換テストを利用する場合のみ必要です（標準ライブラリのみ・`pip` 追加導入不要） |
| **Google Chrome / Microsoft Edge** | 任意 | BOOTH / VTYLE 自動取り込み・DL 履歴取り込み用ブラウザ拡張を使う場合に必要 |
| **WebView2 Runtime** | テスト用本体のみ必須 | Microsoft Edge WebView2 Runtime（テスト用の `KonoAsset+Plus` 本体起動時に必要。Windows 11 は標準搭載） |
| **事前バックアップ** | **強く推奨** | 本家 KonoAsset の既存データと併用・共有する前に、本家フォルダを別場所へ丸ごとバックアップしてください |

> **補足**
> - **ローカルポート**: `KonoAsset-Ext` は PC 内限定で `127.0.0.1:18321` を使用します（外部公開されません）。
> - **Windows SmartScreen**: Windows 向けコード署名（Authenticode）を行っていないため、初回起動時に警告が出る場合があります。GitHub Releases 同梱の `SHA256SUMS.txt` でハッシュを確認のうえ「詳細情報」→「実行」で起動してください。

---

## スクリーンショットでわかる主な機能

> ※ 掲載画像はすべて開発用ダミーデータで撮影したものです。

### 1. ボックス管理 ＆ R-18 ワンクリックフィルター
本家のトップ画面デザインを保ったまま、右上のポップオーバーからボックス（コレクション）の作成・切替・一括登録、R-18 専用ボックスの分離表示やワンクリック非表示が可能です。

![KonoAsset+Plus トップ画面とボックス・R-18 ポップオーバー](docs/images/01_top_boxes.png)

### 2. バージョン非依存 Discord 共有コード（`KAPB:...`）
外部サーバー不要の完全ローカル共有コード・BOOTH URL リストを出力できます（**アセット本体ファイルは含まれません**）。受け取り側は所持アセットを自動紐付けし、未所持アセットも URL 一覧としてそのまま確認できます。

![ボックス共有モーダル（Discord 共有コード・アセット本体なし）](docs/images/02_box_share_discord.png)

### 3. 公式プラグイン9種 ＆ 内蔵 MCP ハブ（Safe モード / Kill Switch）
サンドボックス型のプラグイン基盤（公式 9 プラグイン同梱）に加え、Claude Desktop / Cursor / ローカル LLM から連携できる内蔵 MCP ＆ REST API（`/api/v1/*`）を搭載。R-18 遮断・パス保護を行う **Safe モード（既定 ON）** と **ワンクリック緊急全停止（Kill Switch）** を備えています。

![公式プラグイン一覧と内蔵 MCP ハブ設定画面](docs/images/03_plugins_mcp.png)

### 4. KonoAsset-Ext Web ダッシュボード（BOOTH/VTYLE 取り込み・Unity 連携・お引っ越し）
ローカルブリッジ（`http://127.0.0.1:18321`）の Web ダッシュボードから、BOOTH / VTYLE 自動取り込み、ダウンロード履歴インポート、重複検出、コーデ管理、**`F9` キーでの Unity ⇔ KonoAsset+Plus 往復切替**、丸ごとお引っ越しバックアップをまとめて操作できます。

![KonoAsset-Ext Web ダッシュボード](docs/images/04_ext_dashboard.png)

---

## 主な機能

### 1. ボックス管理 ＆ バージョン非依存 Discord 共有コード
- トップ画面の下部ステータスバーからボックス（コレクション）を作成・切替・並び替え可能（本家のトップ画面デザインを維持）。
- 各アセットカードのクイックボタンからワンクリックでボックス登録。
- **外部サーバー不要の完全ローカル短縮共有コード（`KAPB:...`）** と `.konoasset-box.json` の書き出し／取り込みに対応。Discord へ 1 行貼るだけでボックスを共有でき、KonoAsset+Plus のバージョン差異や単なる BOOTH URL の羅列も自動吸収します。

### 2. R-18 / センシティブ管理 ＆ AI 連携セーフモード
- ボックス単位・アセット単位の R-18 フラグ管理と、トップ一覧でのワンクリック表示切替（すべて表示 / R-18 非表示 / R-18 のみ）。
- 外部 AI（MCP / REST API）向けに **Safe モード（既定 ON）** を搭載。R-18 アセットや AI 非表示ボックスを自動遮断し、ローカルファイルパスも自動スクラブします。

### 3. 内蔵 MCP ハブ ＆ 外部 REST API（`/mcp`, `/api/v1/*`）
- Claude Desktop / Cursor / ローカル LLM など外部 AI からアセット検索・互換衣装検索・コーデクレジット生成・ライブラリ統計取得が可能。
- 標準 Safe トークンとローカル LLM 用フルアクセストークンの 2 系統認証、書込操作の明示許可トグル、CORS オリジン制御、監査ログ、**ワンクリック緊急全停止（Kill Switch）** を完備。

### 4. KonoAsset-Ext（ローカルブリッジ・Web ダッシュボード・Chrome / Edge 拡張）
- **BOOTH / VTYLE 自動取り込み**: 既定で所有済み（購入済み・ライブラリ・ギフト）のみ取得し、閲覧しただけの未購入ページは除外。Chrome / Edge ダウンロード履歴からの一括インポートにも対応。
- **整理・保守**: カテゴリ自動分別、共通素体互換展開、SHA-256 重複検出、フォルダ自動監視、世代バックアップ＆部分/完全復元。
- **VRChat / Unity 連携**: コーデ管理・クレジット出力、`KonoAsset_Inbox` への Unity 受け渡し、**グローバルホットキー（既定 `F9`）での Unity ⇔ KonoAsset+Plus 1 キー往復切替**。
- **お引っ越し丸ごとバックアップ**: ボックス・コーデ・ライセンス・タグ辞書・プラグイン設定等を 1 ファイルへ出力し、プレビュー確認のうえ別 PC へ復元可能。

### 5. プラグイン基盤 ＆ 5 言語対応
- サンドボックス型プラグイン基盤（ZIP / フォルダ導入・同梱テーマパック・権限表示・アンインストール時データ保持選択）。
- 拡張 UI（`KonoAsset-Ext/extension/locales/`）は **5 言語（日本語 / English / 한국어 / 简体中文 / 繁體中文）** に対応。Plus 本体（`KonoAsset-Plus/src/locales/`）のベース翻訳は `ja-JP` / `en-US` / `en-GB` / `zh-CN` の 4 言語を収録し、`ko` / `zh-TW` は拡張 UI 側辞書とフォールバックで補完します。拡張ブリッジ停止中でも Plus 本体の翻訳はオフラインで動作します。

---

## 導入スタイルと配布パッケージの選び方

| スタイル / 配布形式 | 位置づけ | 概要 |
|---|---|---|
| **A. 本家ドッキング構成**（`KonoAsset-Ext` / **Addon ZIP**） | **標準推奨（本番利用）** | 本家 KonoAsset 本体と保存先を無改造のまま維持し、`KonoAsset-Ext`（ローカルブリッジ・Web ダッシュボード・Chrome / Edge 拡張・MCP・プラグイン）を横付けします。本家のアップデートへ安全に追従できます |
| **B. 改変済み本体同梱版**（`KonoAsset+Plus` / **NSIS インストーラー**） | **テスト・検証用（限定用途）** | 本体 UI 改造を伴う機能（トップ画面ボックスバー・R-18 ワンクリックフィルター・テーマ等）を検証するためのテスト環境向けパッケージです。別アプリ ID（`dev.konoassets.plus.app`）で動作するため、本番データ保護のため初回起動時は **「Plus専用にコピー」** または隔離データフォルダでの検証を推奨します |

---

## クイックスタート（Windows）

### 1. 標準構成（本家 KonoAsset ＋ ドッキング拡張）を起動する
- 本家 KonoAsset はそのまま維持し、拡張ブリッジのみ起動します：
  - 通常起動（本家データ連携）: `KonoAsset-Ext/Start_Windows.bat`（ポート `18321` / ダッシュボード `http://127.0.0.1:18321`）
  - テスト隔離環境（本番データ非接触）: `KonoAsset-Ext/Start_Windows_Test.bat`（ポート `18322`）

### 2. Chrome / Edge 拡張機能を接続する
1. ブラウザで `chrome://extensions`（Edge は `edge://extensions`）を開き、**デベロッパーモード**を ON。
2. 「パッケージ化されていない拡張機能を読み込む」から `KonoAsset-Ext/extension` を選択。
3. ダッシュボード（`http://127.0.0.1:18321`）の設定から **API Token** をコピーし、ブラウザ拡張の API Token 欄へ貼り付けます。
4. 図解つき手順: [`docs/extension-setup-guide.html`](docs/extension-setup-guide.html)（5 言語・オフライン対応）

### 3. テスト・検証用（NSIS インストーラー版 `KonoAsset+Plus`）を起動する
- テスト用本体＋拡張起動: `Start_KonoAsset_Plus.bat`（拡張なしで起動する場合は `Start_KonoAsset_Plus.bat --no-ext`）
- ソースから開発起動: `Start_KonoAsset_Dev.bat`

通常起動では本体が同梱の `KonoAsset-Bridge.exe` を自動起動し（Python 不要）、本体の終了に合わせて停止します。先に手動で起動したブリッジは本体終了後も動作します。Python 製ネイティブプラグインを利用する場合のみ Python 3.9 以上が必要です。

開発画面の `http://localhost:1420` は開発起動時だけ許可します。開発用にブリッジを別途起動する場合は、開発専用の端末で `$env:KAP_DEV_SERVER = '1'` を設定してから `KonoAsset-Ext/Start_Bridge.bat` を実行します。配布版のブリッジを先に起動している場合は、この開発用設定は反映されません。

### 4. 開発ビルド・テスト実行（開発者向け）
```powershell
# デスクトップアプリ開発起動 / 本番ビルド
cd KonoAsset-Plus
pnpm install
pnpm tauri dev
# pnpm tauri build

# 拡張・ワークフロー検証テスト（Python unittest）
cd ..\KonoAsset-Ext
python -m unittest discover -s tests -v

# Rust ブリッジ単体・互換テスト
cd rust-bridge
cargo test --locked
```

---

## ドキュメント一覧

| ドキュメント | 内容 |
|---|---|
| **[リリースノート（`v0.2.0`・5 言語）](docs/RELEASE_NOTES_v0.2.md)** | `v0.1` からの変更点（ユーザー目線／開発者目線）・旧 β 撤回案内・`v0.3+` Mac/Linux 方針 |
| **[設定・使い方ガイド（日本語）](docs/SETUP_GUIDE.ja.md)** | 初回設定・保存先共存・拡張機能・ボックス共有・R-18・MCP/AI 連携・お引っ越し・FAQ |
| [`docs/compatibility.md`](docs/compatibility.md) | 本家とのデータ互換・UUID 管理・旧版移行・アップグレード確認手順 |
| [`docs/extension-setup-guide.html`](docs/extension-setup-guide.html) | Chrome / Edge 拡張機能の図解導入ガイド（5 言語・オフライン対応） |
| [`docs/plugin-mcp-hybrid-design.md`](docs/plugin-mcp-hybrid-design.md) | プラグイン基盤＆内蔵 MCP ハブ設計書 |
| [`FILE_MAP.md`](FILE_MAP.md) | 全ソースファイル・API エンドポイント・MCP ツール・Rust クレート一覧マップ |
| [`KonoAsset-Ext/sample_plugins/AI_PLUGIN_DEV_GUIDE.md`](KonoAsset-Ext/sample_plugins/AI_PLUGIN_DEV_GUIDE.md) | プラグイン作成者・AI アシスタント向け開発仕様書 |

---

## 注意事項

- `KonoAsset-Ext/Start_KonoAsset_Ext.bat` は開発用 WSL 環境向けです。Windows 通常利用では `Start_KonoAsset_Plus.bat` または `KonoAsset-Ext/Start_Windows.bat` を使用してください。
- `plugin_data/`・`plugin_data_test/`・`test_konoasset_data/`・`*.sqlite3` などの実行時データとトークンは `.gitignore` で除外されています。設定ファイルや API トークンを他人へ共有しないでください。

---

## 再配布・改変ポリシー ＆ ライセンス・クレジット

- **再配布・改変は自由です**: **本家 KonoAsset・アイコン原著作者・各アセット制作者・各プラットフォームなど他の権利者の権利・ライセンス・利用規約を侵害・妨害しない限り、再配布・改変・フォーク・二次公開は自由です（事前連絡や許諾は不要です）。**
  - 再配布・改変時は以下の 3 点だけお守りください：
    1. 同梱の **`LICENSE`（MIT License）** を保持すること
    2. 同梱アイコンをそのまま／改変して使用する場合は **`LICENSE (icon)`（CC BY 4.0）** に従い原著作者クレジットと改変の旨を明記すること
    3. 本家 KonoAsset の公式リリースと誤認されない表記にし、本家開発者様へ問い合わせが行かないようにすること
- **コード**: [MIT License](LICENSE)（Original [KonoAsset](https://github.com/siloneco/KonoAsset) Copyright (c) 2025 siloneco and other contributors / KonoAsset+Plus & KonoAsset-Ext Copyright (c) 2026 contributors）。
- **アプリアイコン**: [Creative Commons Attribution 4.0 International (CC BY 4.0)](https://creativecommons.org/licenses/by/4.0/)（全文は [`LICENSE (icon)`](LICENSE%20(icon)) を参照）。
  - 原著作者: Copyright (c) 2025 Jan_kumaVRC, siloneco, Raifa21, pukorufu and other contributors（元プロジェクト: [siloneco/KonoAsset](https://github.com/siloneco/KonoAsset)）。
  - 改変内容: 本家 KonoAsset のアイコンをベースに、青色グラデーション配色への変更および右上の「＋」バッジ追加を行っています。
  - 本プロジェクトおよび改変アイコンは非公式フォークによるものであり、原著作者・本家 KonoAsset による推奨や公式関係を示すものではありません。
