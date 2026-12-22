@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0KonoAsset-Plus" || goto failed
if not exist "node_modules\.bin\tauri.cmd" (
    call pnpm.cmd install --frozen-lockfile
    if errorlevel 1 goto failed
)
echo KonoAsset+Plus を起動します。初回は数分かかります。
call pnpm.cmd tauri dev
if errorlevel 1 goto failed
exit /b 0

:failed
echo 起動に失敗しました。上のエラーを確認してください。
pause
exit /b 1
