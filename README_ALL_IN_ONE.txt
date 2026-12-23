========================================================
  KonoAsset+Plus 統合パッケージ（All-in-One）
========================================================

■ 起動と認証
通常起動は Start_KonoAsset_Plus.bat、開発起動は Start_KonoAsset_Dev.bat を使います。
通常のブリッジは同梱の KonoAsset-Bridge.exe（Python 不要）でポート18321に起動します。
Python 製ネイティブプラグインを利用する場合のみ Python 3 が必要です。
ブラウザ拡張にはダッシュボード設定の API Token を登録してください。
テスト用の KonoAsset-Ext/Start_Windows_Test.bat はポート18322の専用ダッシュボードを開きます。
通常の本体とブラウザ拡張はテスト用ブリッジには接続しません。
保存先の共有と動作確認については docs/compatibility.md を参照してください。

初期設定または一般設定の言語欄で、韓国語と繁体字も選べます。
「拡張機能」の表示言語で「本家に合わせる」を選ぶと本体の標準設定に戻ります。
韓国語と繁体字の選択は Plus 側だけに保存され、本家の設定や実行ファイルは変更しません。
拡張を止めるには本体を終了し、Start_KonoAsset_Plus.bat --no-ext で起動してください。
KonoAsset-Ext のブリッジだけを停止した場合も、Plus の翻訳はオフラインで使えます。

手動で起動する場合
1. 通常のブリッジを起動したまま、別ウィンドウの PowerShell で:
     cd KonoAsset-Plus
     pnpm install
     pnpm tauri dev
   （本家 konoasset.exe とは別ID: dev.konoassets.plus.app として起動します）

■ 3. 本番用ビルドを作る準備ができたら
   cd KonoAsset-Plus
   pnpm tauri build
