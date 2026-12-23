@echo off
setlocal
if /i "%~1"=="WAIT_OPEN" goto OPEN_WHEN_READY
pushd "%~dp0"
echo [KonoAsset-Ext] Starting local bridge at http://127.0.0.1:18321/ ...

set "BRIDGE_EXE="
if exist "%~dp0KonoAsset-Bridge.exe" (
    set "BRIDGE_EXE=%~dp0KonoAsset-Bridge.exe"
) else if exist "%~dp0rust-bridge\KonoAsset-Bridge.exe" (
    set "BRIDGE_EXE=%~dp0rust-bridge\KonoAsset-Bridge.exe"
)

if defined BRIDGE_EXE goto USE_RUST
if not exist "%~dp0backend\server.py" goto NO_BRIDGE

where py >nul 2>nul
if not errorlevel 1 goto USE_PY
where python >nul 2>nul
if not errorlevel 1 goto USE_PYTHON
echo [ERROR] Python 3 not found. Please install Python 3 or place KonoAsset-Bridge.exe next to this script.
set "EXIT_CODE=1"
goto END

:NO_BRIDGE
echo [ERROR] KonoAsset-Bridge.exe not found (and backend\server.py is not present).
echo Please place KonoAsset-Bridge.exe in KonoAsset-Ext\ and try again.
set "EXIT_CODE=1"
goto END

:OPEN_WHEN_READY
powershell -NoProfile -Command "$url='http://127.0.0.1:18321/api/health'; for($i=0;$i -lt 30;$i++){ try { $r=Invoke-WebRequest -UseBasicParsing -Uri $url -TimeoutSec 1; if($r.StatusCode -eq 200){ Start-Process 'http://127.0.0.1:18321/'; exit 0 } } catch {}; Start-Sleep -Milliseconds 500 }"
exit /b 0

:USE_RUST
"%BRIDGE_EXE%" --config "%CD%\plugin_data\config.json" --open
set "EXIT_CODE=%errorlevel%"
goto END

:USE_PY
start "" /b powershell -NoProfile -Command "$u='http://127.0.0.1:18321/api/health'; for($i=0;$i -lt 40;$i++){ try { $r=Invoke-WebRequest -UseBasicParsing -Uri $u -TimeoutSec 1; if($r.StatusCode -eq 200){ Start-Process 'http://127.0.0.1:18321/'; exit 0 } } catch {}; Start-Sleep -Milliseconds 500 }"
py -3 -m backend.server --config "%CD%\plugin_data\config.json"
set "EXIT_CODE=%errorlevel%"
goto END

:USE_PYTHON
start "" /b powershell -NoProfile -Command "$u='http://127.0.0.1:18321/api/health'; for($i=0;$i -lt 40;$i++){ try { $r=Invoke-WebRequest -UseBasicParsing -Uri $u -TimeoutSec 1; if($r.StatusCode -eq 200){ Start-Process 'http://127.0.0.1:18321/'; exit 0 } } catch {}; Start-Sleep -Milliseconds 500 }"
python -m backend.server --config "%CD%\plugin_data\config.json"
set "EXIT_CODE=%errorlevel%"
goto END

:END
popd
pause
exit /b %EXIT_CODE%
