@echo off
setlocal

pushd "%~dp0"
set "KONOASSET_TEST_ROOT=%CD%"
set "TEST_PLUGIN_DIR=%CD%\plugin_data_test"
set "TEST_CONFIG=%TEST_PLUGIN_DIR%\config.json"
set "TEST_DATA_DIR=%CD%\test_konoasset_data"
set "EXT_DIR=%CD%\extension"

if not exist "%TEST_PLUGIN_DIR%" mkdir "%TEST_PLUGIN_DIR%"
if not exist "%TEST_DATA_DIR%\metadata" mkdir "%TEST_DATA_DIR%\metadata"

echo ========================================================
echo   KonoAsset-Ext Windows Test Launcher
echo ========================================================
echo   Dashboard : http://127.0.0.1:18322/
echo   Port      : 18322 (explicitly isolated from production 18321)
echo   Test Data : %TEST_DATA_DIR%
echo   Config    : %TEST_CONFIG%
echo   Extension : %EXT_DIR%
echo.
echo   [NOTE] Release KonoAsset-Bridge.exe enforces production auth
echo          even on port 18322. For relaxed test-mode behavior, build
echo          with: cargo build --features test-mode
echo   [TIP] Load the Extension folder in chrome://extensions
echo         (or edge://extensions) with Developer mode ON.
echo   [TIP] Press Ctrl+C or close this window to stop.
echo ========================================================
echo.

set "KONOASSET_DATA_DIR=%TEST_DATA_DIR%"
set "KONOASSET_EXT_DATA_DIR=%TEST_PLUGIN_DIR%"

set "BRIDGE_EXE="
if exist "%~dp0KonoAsset-Bridge.exe" (
    set "BRIDGE_EXE=%~dp0KonoAsset-Bridge.exe"
)

if defined BRIDGE_EXE goto RUN_RUST

echo [ERROR] KonoAsset-Bridge.exe not found.
echo Please build and sync it with: powershell -File KonoAsset-Ext\rust-bridge\sync_bridge.ps1
set "EXIT_CODE=1"
goto END

:RUN_RUST
REM Always pass --port 18322 so first-time launch before config.json exists never collides with production port 18321.
REM Note: Release builds still enforce production authentication on port 18322; build with --features test-mode for test-mode behavior.
"%BRIDGE_EXE%" --config "%TEST_CONFIG%" --port 18322 --open
set "EXIT_CODE=%errorlevel%"
if not "%EXIT_CODE%"=="0" (
    echo.
    echo [ERROR] Server exited with code %EXIT_CODE%.
)
goto END

:END
popd
pause
exit /b %EXIT_CODE%
