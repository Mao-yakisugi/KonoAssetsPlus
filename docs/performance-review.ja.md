# KonoAsset+Plus 軽量化レビュー

2026年12月22日。Windows版の一覧表示、ダッシュボード、ローカルブリッジを対象に、機能維持35点、負荷削減30点、検証20点、保守性15点で評価した。点数は今回の変更範囲に対するレビュー担当の判断で、製品全体の品質や高速化率を表す値ではない。

## 指摘と修正

| 優先度 | 対象 | 問題と修正内容 |
| --- | --- | --- |
| 高 | `extension/dashboard.js` | 画面の変更後、監視処理が自分でスタイルを書き換えて約220ミリ秒ごとに再実行されていた。スタイルが同じなら書き込まず、通常の更新では追加・変更されたボタンだけを処理する。テーマ変更時は全ボタンに反映する。 |
| 高 | `backend/konoasset_store.py` | 4秒ごとの起動確認で外部コマンドを最大5回起動していた。1回で取得した一覧から5候補を完全一致で探す。結果を使い回さず、取得失敗や不正な出力では書き込みを許可しない。 |
| 高 | `AssetView/hook.ts`、`assetOrder.ts` | 比較のたびに日時を解析し、関連検索では基準アセットの集合を候補ごとに作っていた。日時は各項目で最大1回、基準の集合は検索ごとに1回だけ作る。既定順は従来どおりソートを省く。 |
| 中 | `backend/server.py`、`public/konoasset-plus.js` | 5秒ごとの接続確認で設定全体の変換と保留件数の集計を行っていた。接続確認には環境名と保存先の照合結果だけを返す。通常の設定取得、認証、照合、再接続間隔は維持した。 |
| 中 | `backend/server.py` | ボックス一覧に不要なライセンス、共通素体、入力漏れ、互換候補の処理を省いた。判定に使う追加情報は引き続き読み込む。 |
| 中 | `AssetQuickBoxButton.tsx` | 表示中のカードごとに閉じたメニューの候補まで分類していた。候補の作成をメニュー表示中に限定した。所属数と表示に必要な判定は閉じた状態でも行う。 |

## 確認結果

| 測定対象 | 修正前 | 修正後 |
| --- | ---: | ---: |
| Chromeで初期表示後に要素を1個追加した場合の全ボタン走査回数。初期表示を含む仮想時間2秒間 | 30回 | 1回 |
| 同じ条件での初期設定後のスタイル書き換え | 9回 | 0回 |
| 合成データ1万件の追加日降順での日時解析 | 239,728回 | 10,000回 |
| 同じ追加日降順の処理時間 | 31.24 ms | 5.23 ms |
| 同じ1万件で基準アセットを指定した関連順の処理時間 | 41.46 ms | 10.02 ms |
| テスト用ライブラリでの接続確認の応答本文 | 1,429バイト | 44バイト |

時間はNode.js上でReactのフックとストアを模擬し、修正前後の一覧処理を各9回実行した中央値。描画、通信、アプリ全体の起動時間は含まない。検索語、基準アセット、並び順、逆順の128通りで結果のID列が一致した。

Vitest 4件、Python 11件、Chromeの画面更新テスト、変更したTypeScriptのESLint、JavaScriptの構文確認、Windowsリリースビルドが成功した。一時ライブラリへのHTTP接続でも、認証拒否、保存先不一致、切断後の復帰を確認した。

## 再レビュー

- 1回目は90点。起動監視による外部コマンドの多重起動と、閉じたボックスメニューの処理が残っていた。
- 2回目のコードレビューは93点。起動判定のコメントの文字化けと定数化を再指示した。続くビルドでテストデータの型エラーも見つかり、合格を保留した。
- 3回目は96点。機能維持34点、負荷削減29点、検証18点、保守性15点。上記の再修正後にビルドと限定テストを確認した。

実ライブラリでの長時間のCPU・メモリ使用量、デスクトップ画面全体の操作、WSL実機は未確認。ボックス一覧では引き続き全件のメタデータを読む。起動確認では、OSが一部の行だけを欠落させた正常形式の一覧を返す場合、欠落を完全には検出できない。

---

## Phase 4B 追加軽量化（2026年12月23日）

機能・UI・API 互換・セキュリティ境界を変えずに、残存ボトルネックを以下のとおり削減した。

| 対象 | 問題と修正内容 |
| --- | --- |
| `KonoAsset-Plus/public/konoasset-plus.js` | 非表示・最小化時（`document.hidden`）も 5 秒ごとに `refreshBridgeStatus(true)` を実行していた。非表示中はポーリングを停止し、`visibilitychange` 復帰時に即時 1 回同期する。 |
| `KonoAsset-Plus/public/konoasset-plus.js` | `#root` の `MutationObserver` が全変更バッチで `document.querySelector("[data-preference-tab]")` を実行し、デバウンス待機中も `addedNodes` を走査していた。ノード削除時のみ判定し、タイマー待機中およびナビボタン存在時は早期リターンする。 |
| `KonoAsset-Ext/rust-bridge/src/boxes/filter.rs` | `Filter::sensitive` が `is_adult` 確認前に `tags.join(" ")`・`format!`・`.to_lowercase()` を全アセットで毎回確保していた。`is_adult` 先行判定・項目別走査・ASCII 大文字小文字無視のゼロ確保照合に変更し、`filter::list` では `lib.assets` をムーブ消費する `metadata_owned` でクローンを削減した。 |
| `KonoAsset-Ext/rust-bridge/src/assets/sidecar.rs`、`src/assets.rs` | `box_assets` が不要列を含む `SELECT *` と `avatar_compat_tags` / `meta_json` の JSON 解析を全件で行い、該当行のないアセットにも空の `extra` を挿入していた。必要 3 列（`booth_shop_url`, `is_adult`, `sensitive_override`）のみを取得し、`list_extras` / `list_licenses` でも列名配列をクエリごとに 1 回だけ取得する。 |
| `KonoAsset-Ext/rust-bridge/src/boxes/storage.rs` | `list_boxes` がボックスごとに 2 本の相関サブクエリを実行していた。`LEFT JOIN (... GROUP BY box_id)` に変更し、件数集計の走査回数を 1 回ずつに集約した。 |

### 実測結果（前後比較）

| 測定対象 | 修正前 | 修正後 |
| --- | ---: | ---: |
| 非表示中（`document.hidden=true`）30 秒間のブリッジ接続確認ポーリング | 6 回 | 0 回（復帰時に即時 1 回） |
| ビュー表示中の DOM 追加のみ 500 バッチでの `querySelector("[data-preference-tab]")` 実行回数 | 500 回 | 0 回（削除時のみ 1 回） |
| 合成 5,000 件・200 ボックス・`asset_extras` 2,000 件での `/api/config?view=connection` 中央値 | 12.96 ms | 1.19 ms（最小 0.96 ms） |
| 同条件での `/api/boxes` 中央値（最小値） | 141.65 ms（130.28 ms） | 136.24 ms（108.86 ms） |
| 同条件での `KonoAsset-Bridge.exe`（`crt-static`・`lto`・`strip`・`opt-level="s"`） | 6,714,368 バイト | 6,720,512 バイト（+6 KB） |

---

## Phase 4B Round 2〜3 追加改善・最新実測（2026年12月23日）

Round 1 後に見送っていた読み取りキャッシュと SQLite チューニングを、外部変更検知・安全境界・ロック競合の最小化を満たす形で実装した。あわせて `KonoAsset-Plus/public/logo.png` を復元し、`dist/logo.png` を含むフロントエンド再ビルドを確認した。

| 対象 | 変更内容 |
| --- | --- |
| `KonoAsset-Ext/rust-bridge/src/store.rs`（ほか `booth/crawl.rs`・`booth/updates.rs`・`migration.rs`） | `metadata/*.json` 向けの読み取り専用 `Arc<Vec<Value>>` キャッシュを導入（上限 16 MiB・64 ファイル、`load_cached_assets` に一本化）。`len`・`modified`・`SHA-256` で外部変更（同サイズ・同 mtime の 1 バイト改変を含む）を即時検知し、`READ_CACHE` の Mutex ロックは参照（`Arc::clone`）・挿入・削除の瞬間のみ保持する（`fs::read`・SHA-256 計算・JSON 解析・`visit` コールバックはロック外）。書き込みパス（`load_raw` / `save_raw` / `rollback_raw`）はキャッシュを使用せず、永続化完了後に該当パスを明示的に無効化する。旧 `visit_assets()` と重複実装は廃止し、`visit_assets_ref()` に統一した。 |
| `KonoAsset-Ext/rust-bridge/src/db.rs` | SQLite WAL 接続に `PRAGMA synchronous=NORMAL`、`PRAGMA temp_store=MEMORY`、`PRAGMA cache_size=-8000` を設定し、書き込み同期とソート/集計時のディスク I/O を抑えた。 |
| `KonoAsset-Plus/public/logo.png` | `AnimatedSetup` および設定画面「About」タブの `/logo.png` 参照を保つため復元し、`pnpm build` で `dist/logo.png`（50,669 バイト）の出力を確認した。 |

### 最新ビルド実測（Round 3・隔離テスト環境で 5,000 件検証済み）

最新 `KonoAsset-Bridge.exe`（`6,728,704` バイト、`crt-static`・`lto`・`strip`・`opt-level="s"`、SHA-256: `ADB4C058902FF29C7C3EF2012235AEFAB3366B47C9491DC06A44E2762435C1DA`）を隔離テスト環境（`port=18322`、`share_original=false`、`KONOASSET_TEST_ROOT` / `KONOASSET_DATA_DIR` / `KONOASSET_EXT_DATA_DIR` / `LOCALAPPDATA` をすべて `D:\999_Trash\KonoAssetsPlus_20261223\scratch\bench_r3_1798018607\` 配下に限定）で起動し、合成データ（5,000 アセット・`metadata/*.json` 合計 `2,063,108` バイト・合成 200 ボックス＋組み込み 10 ボックス・`asset_extras` 2,000 件）をエンドポイントごとに新規プロセスで HTTP Keep-Alive 計測した。

応答アサート確認済み：`environment == "TEST"`、`/api/assets` `items == 5000`、`/api/boxes` 合成 `200`（総数 `210`）、`/api/stats` `counts.assets == 5000` かつ `konoassetDataDir` が隔離テスト先と完全一致。

| エンドポイント | 応答サイズ | 初回（コールド） | 連続中央値（ウォーム） | 連続最小値 |
| --- | ---: | ---: | ---: | ---: |
| `GET /api/config?view=connection` | 120 バイト | 1.61 ms | 0.91 ms | 0.87 ms |
| `GET /api/assets` | 3,595,413 バイト | 156.82 ms | 123.17 ms | 107.66 ms |
| `GET /api/boxes` | 1,758,406 バイト | 104.84 ms | 79.27 ms | 75.34 ms |
| `GET /api/stats` | 385 バイト | 42.83 ms | 10.87 ms | 10.23 ms |

※ 初回（コールド）はキャッシュ空・新規プロセス起動直後の 1 回目、連続（ウォーム）は同一接続での連続 9 回の中央値・最小値。`/api/stats` では `metadata/*.json` の再パース回避により約 75% 短縮、`/api/assets`・`/api/boxes` でもキャッシュヒット分の短縮を確認した（残時間は主に 3.6 MB / 1.8 MB の JSON シリアライズ）。`Cargo.toml` の release プロファイルは `opt-level = "s"` / `codegen-units = 1` / `lto = true` / `strip = true` で最適化済み（サーバー安定性のためパニック時は unwind を維持）。
