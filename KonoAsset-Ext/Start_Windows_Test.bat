@echo off
setlocal
if /i "%~1"=="WAIT_OPEN" goto OPEN_WHEN_READY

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
echo   Test Data : %TEST_DATA_DIR%
echo   Config    : %TEST_CONFIG%
echo   Extension : %EXT_DIR%
echo.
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
) else if exist "%~dp0rust-bridge\KonoAsset-Bridge.exe" (
    set "BRIDGE_EXE=%~dp0rust-bridge\KonoAsset-Bridge.exe"
)

if defined BRIDGE_EXE goto RUN_RUST
if not exist "%~dp0backend\server.py" goto NO_BRIDGE

where py >nul 2>nul
if not errorlevel 1 goto USE_PY
where python >nul 2>nul
if not errorlevel 1 goto USE_PYTHON
where python3 >nul 2>nul
if not errorlevel 1 goto USE_PYTHON3
echo [ERROR] Python 3 not found.
echo Install with PowerShell: winget install --id Python.Python.3.12 -e
set "EXIT_CODE=1"
goto END

:NO_BRIDGE
echo [ERROR] KonoAsset-Bridge.exe not found (and backend\server.py is not present).
echo Please place KonoAsset-Bridge.exe in KonoAsset-Ext\ and try again.
set "EXIT_CODE=1"
goto END

:USE_PY
set "PY_CMD=py -3"
goto RUN_SERVER

:USE_PYTHON
set "PY_CMD=python"
goto RUN_SERVER

:USE_PYTHON3
set "PY_CMD=python3"
goto RUN_SERVER

:OPEN_WHEN_READY
powershell -NoProfile -Command "$url='http://127.0.0.1:18322/api/health'; for($i=0;$i -lt 40;$i++){ try { $r=Invoke-WebRequest -UseBasicParsing -Uri $url -TimeoutSec 1; if($r.StatusCode -eq 200){ Start-Process 'http://127.0.0.1:18322/'; exit 0 } } catch {}; Start-Sleep -Milliseconds 500 }"
exit /b 0

:RUN_RUST
"%BRIDGE_EXE%" --config "%TEST_CONFIG%" --open
set "EXIT_CODE=%errorlevel%"
if not "%EXIT_CODE%"=="0" (
    echo.
    echo [ERROR] Server exited with code %EXIT_CODE%.
)
goto END

:RUN_SERVER
start "" /b powershell -NoProfile -Command "$u='http://127.0.0.1:18322/api/health'; for($i=0;$i -lt 40;$i++){ try { $r=Invoke-WebRequest -UseBasicParsing -Uri $u -TimeoutSec 1; if($r.StatusCode -eq 200){ Start-Process 'http://127.0.0.1:18322/'; exit 0 } } catch {}; Start-Sleep -Milliseconds 500 }"
%PY_CMD% -m backend.server --config "%TEST_CONFIG%"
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
