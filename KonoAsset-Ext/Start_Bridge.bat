@echo off
setlocal
cd /d "%~dp0" || exit /b 1

set "BRIDGE_EXE="
if exist "%~dp0KonoAsset-Bridge.exe" (
    set "BRIDGE_EXE=%~dp0KonoAsset-Bridge.exe"
)

if not defined BRIDGE_EXE goto NO_BRIDGE

set "CONFIG_PATH=%CD%\plugin_data\config.json"
if not exist "%CONFIG_PATH%" (
    if exist "%LOCALAPPDATA%\dev.konoassets.plus.app\bridge_data\config.json" (
        set "CONFIG_PATH=%LOCALAPPDATA%\dev.konoassets.plus.app\bridge_data\config.json"
    ) else (
        mkdir "%CD%\plugin_data" 2>nul
        if errorlevel 1 (
            set "CONFIG_PATH=%LOCALAPPDATA%\dev.konoassets.plus.app\bridge_data\config.json"
        )
    )
)

"%BRIDGE_EXE%" --config "%CONFIG_PATH%"
exit /b %errorlevel%

:NO_BRIDGE
echo [ERROR] KonoAsset-Bridge.exe not found.
echo Please build and sync it with: powershell -File KonoAsset-Ext\rust-bridge\sync_bridge.ps1
pause
exit /b 1
