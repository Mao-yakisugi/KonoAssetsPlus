@echo off
if /i "%~1"=="WAIT_OPEN" goto OPEN_WHEN_READY
pushd "%~dp0"
echo [KonoAsset-Ext] Starting local bridge at http://127.0.0.1:18321/ ...

where py >nul 2>nul
if %errorlevel%==0 goto USE_PY
where python >nul 2>nul
if %errorlevel%==0 goto USE_PYTHON
echo [ERROR] Python 3 not found. Please install Python 3.
pause
exit /b 1

:OPEN_WHEN_READY
powershell -NoProfile -Command "$url='http://127.0.0.1:18321/api/health'; for($i=0;$i -lt 30;$i++){ try { $r=Invoke-WebRequest -UseBasicParsing -Uri $url -TimeoutSec 1; if($r.StatusCode -eq 200){ Start-Process 'http://127.0.0.1:18321/'; exit 0 } } catch {}; Start-Sleep -Milliseconds 500 }"
exit /b 0

:USE_PY
start "" /b powershell -NoProfile -Command "$u='http://127.0.0.1:18321/api/health'; for($i=0;$i -lt 40;$i++){ try { $r=Invoke-WebRequest -UseBasicParsing -Uri $u -TimeoutSec 1; if($r.StatusCode -eq 200){ Start-Process 'http://127.0.0.1:18321/'; exit 0 } } catch {}; Start-Sleep -Milliseconds 500 }"
py -3 -m backend.server --config "%CD%\plugin_data\config.json"
goto END

:USE_PYTHON
start "" /b powershell -NoProfile -Command "$u='http://127.0.0.1:18321/api/health'; for($i=0;$i -lt 40;$i++){ try { $r=Invoke-WebRequest -UseBasicParsing -Uri $u -TimeoutSec 1; if($r.StatusCode -eq 200){ Start-Process 'http://127.0.0.1:18321/'; exit 0 } } catch {}; Start-Sleep -Milliseconds 500 }"
python -m backend.server --config "%CD%\plugin_data\config.json"
goto END

:END
popd
pause
