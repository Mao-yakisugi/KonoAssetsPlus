保存先、認証、通常環境とテスト環境の区別は[互換性確認手順](../docs/compatibility.md)を参照してください。

# KonoAsset-Ext / KonoAsset+Plus 拡張ブリッジ (v0.1.0-beta.1)

本家 KonoAsset 本体を一切改造せず、後から追加・併用でき、不要になれば削除しても本家がそのまま動き続ける非破壊設計の拡張ツールです。
`KonoAsset-Ext` (`v0.1.0-beta.1`) では **Python 3 標準ライブラリのみ（外部パッケージ不要）** でローカル HTTP API ブリッジを構築し、本家 KonoAsset / `KonoAsset+Plus` およびブラウザ拡張（Chrome / Edge Manifest V3）と安全に連携します。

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
Windows の通常利用では `Start_Windows.bat` をダブルクリックしてください。手動で起動する場合は以下を実行します。
```bash
cd KonoAsset-Ext
python -m backend.server --config plugin_data/config.json
```
起動後、ブラウザで `http://127.0.0.1:18321/` を開くか、Chrome / Edge の拡張機能ページ（デベロッパーモード）から `extension/` フォルダを読み込んでください。

## 自動テストの実行
公式テストデータ（`sample1`）を一時ディレクトリへコピーして検証するため、元データは一切変更しません。
```bash
cd KonoAsset-Ext
python -B -m unittest discover -s tests -v
```
