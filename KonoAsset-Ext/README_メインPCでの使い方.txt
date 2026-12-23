========================================================
  KonoAsset-Ext 追加プラグイン 使い方ガイド (v0.1.0-beta.2)
========================================================

本家 KonoAsset を入れたまま、後から追加・併用して使える拡張ブリッジ＆ブラウザ拡張です。
※ βテスト版のため、ご利用前に KonoAsset のデータフォルダを別の場所へバックアップしてください。

■ 動作条件（Windows PC）
- Windows 10 / 11（64-bit）
- 同梱の Rust 製単一バイナリ（KonoAsset-Bridge.exe）で動作するため Python のインストールは不要です
  ※ Python 製ネイティブプラグインを利用する場合のみ Python 3 が必要です

■ セットアップ手順（3ステップ）
1. 配布パッケージを好きなフォルダへ解凍する
   例: C:\Tools\KonoAssetsPlus

2. 「KonoAsset-Ext\Start_Windows.bat」をダブルクリックして起動する
   - 起動後、自動でブラウザのダッシュボード (http://127.0.0.1:18321/) が開きます。
   - 初回は「設定」タブで KonoAsset のデータフォルダ（例: C:\Users\<ユーザー名>\Documents\KonoAsset）を確認して保存してください。
   - 同タブに表示される「API Token」をコピーしておきます。

3. Chrome / Edge にブラウザ拡張を読み込む
   - アドレスバーに chrome://extensions（Edge は edge://extensions）を開く
   - 右上の「デベロッパーモード」をオン
   - 「パッケージ化されていない拡張機能を読み込む」→ フォルダ内の「KonoAsset-Ext\extension」を選択
   - 拡張ポップアップの API Token 欄にコピーした値を貼り付け、欄からフォーカスを外して保存する

■ KonoAsset+Plus（拡張UI版）も本家と併用する場合
- ルートの「Start_KonoAsset_Plus.bat」から起動できます（初回起動時に「Plus専用にコピー」または「本家と共有」を選べます）。
- ソースから本番ビルドを作成する場合:
    cd KonoAsset-Plus
    pnpm install
    pnpm tauri build
  出力先: KonoAsset-Plus\src-backend\target\release\KonoAsset+Plus.exe
  （または同配下の bundle\nsis\*_x64-setup.exe）
- 本家と保存先を共有する場合は、本家 KonoAsset と KonoAsset+Plus を同時に起動・編集しないでください。
