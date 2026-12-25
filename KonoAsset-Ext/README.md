保存先、認証、通常環境とテスト環境の区別は[互換性確認手順](../docs/compatibility.md)を参照してください。

# KonoAsset-Ext / KonoAsset+Plus 拡張ブリッジ (v0.1.0-beta.2)

本家 KonoAsset 本体を一切改造せず、後から追加・併用でき、不要になれば削除しても本家がそのまま動き続ける非破壊設計の拡張ツールです。
`KonoAsset-Ext` (`v0.1.0-beta.2`) では Windows 向けに **Python 不要の単一バイナリ（Rust 製 `KonoAsset-Bridge.exe`）** を採用し、本家 KonoAsset / `KonoAsset+Plus` およびブラウザ拡張（Chrome / Edge Manifest V3）と安全に連携します（Python 製ネイティブプラグインを利用する場合のみ Python 3 が必要です。開発・互換テスト用の `backend/*.py` はリポジトリ内に維持しています）。

## 主な機能
1. **バックアップ＆復元**
   - `metadata/*.json` の世代スナップショット管理（プラグイン専用フォルダに保存）
   - メタデータ書き換え前・復元前の自動安全バックアップ
2. **SHA-256 ハッシュ重複検出＆フォルダ監視**
   - KonoAsset `data/<uuid>/` 配下を SQLite サイドカー DB にハッシュ索引化
   - 監視フォルダ内の `.zip` / `.unitypackage` 等を検出し、既存アセットと完全一致する重複ファイルを自動判別
3. **未分類の一括整理**
   - カテゴリ・タグ・対応アバターが未設定のアセットを抽出
   - ドライラン（事前プレビュー）＋一括適用（KonoAsset 未起動チェック＆atomic write 付き）
4. **ブラウザ拡張（Chrome / Edge Manifest V3）＋ ローカル管理ダッシュボード**
   - 拡張機能としても、`http://127.0.0.1:18321/` のローカル画面としても操作可能

## 起動方法
Windows の通常利用では `Start_Windows.bat` をダブルクリックしてください（同階層または `rust-bridge/` の `KonoAsset-Bridge.exe` を優先起動し、`--open` でダッシュボードを自動で開きます）。手動で起動する場合は以下を実行します。
```powershell
cd KonoAsset-Ext
.\KonoAsset-Bridge.exe --config plugin_data\config.json --open
```
`KonoAsset-Bridge.exe` が見つからない場合、`Start_Windows.bat` および `Start_Windows_Test.bat` はフェイルクローズでエラー終了します（旧 Python バックエンドへの自動フォールバックはありません）。
起動後、ブラウザで `http://127.0.0.1:18321/` を開くか、Chrome / Edge の拡張機能ページ（デベロッパーモード）から `extension/` フォルダを読み込んでください。

## バイナリのビルド・同期方針
- `KonoAsset-Ext/KonoAsset-Bridge.exe` およびリポジトリルートの `KonoAsset+Plus.exe` は `.gitignore` により Git 追跡対象外としています。
- Rust ソース変更後に `KonoAsset-Bridge.exe` を最新化する際は、`powershell -File KonoAsset-Ext\rust-bridge\sync_bridge.ps1` を実行してリリースビルド・配置・SHA-256 照合を行ってください（`KonoAsset-Ext/backend/` は配布バンドルには含めず、互換テスト・照合テスト用の参照実装としてのみ維持しています）。

## 自動テストの実行
公式テストデータ（`sample1`）を一時ディレクトリへコピーして検証するため、元データは一切変更しません。
```bash
cd KonoAsset-Ext
python -B -m unittest discover -s tests -v
```
