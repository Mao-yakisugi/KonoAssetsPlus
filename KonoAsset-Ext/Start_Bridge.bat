@echo off
setlocal
cd /d "%~dp0" || exit /b 1

set "BRIDGE_EXE="
if exist "%~dp0KonoAsset-Bridge.exe" (
    set "BRIDGE_EXE=%~dp0KonoAsset-Bridge.exe"
) else if exist "%~dp0rust-bridge\KonoAsset-Bridge.exe" (
    set "BRIDGE_EXE=%~dp0rust-bridge\KonoAsset-Bridge.exe"
)

if not defined BRIDGE_EXE goto NO_BRIDGE

"%BRIDGE_EXE%" --config "%CD%\plugin_data\config.json"
exit /b %errorlevel%

:NO_BRIDGE
echo [ERROR] KonoAsset-Bridge.exe not found.
echo Please place KonoAsset-Bridge.exe in KonoAsset-Ext\ and try again.
pause
exit /b 1
