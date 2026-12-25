@echo off
setlocal
if /i "%~1"=="WAIT_OPEN" goto OPEN_WHEN_READY
pushd "%~dp0"

set "BRIDGE_PORT=18321"
set "KAP_BASE_DIR=%~dp0"
for /f "usebackq delims=" %%P in (`powershell -NoProfile -Command "$p=18321; $c=Join-Path $env:KAP_BASE_DIR 'plugin_data\config.json'; if(Test-Path -LiteralPath $c){ try { $j=Get-Content -LiteralPath $c -Raw | ConvertFrom-Json; $v=0; if([int]::TryParse([string]$j.port, [ref]$v) -and $v -ge 1024 -and $v -le 65535 -and $v -ne 18322){ $p=$v } } catch {} }; Write-Output $p"`) do set "BRIDGE_PORT=%%P"

echo [KonoAsset-Ext] Starting local bridge at http://127.0.0.1:%BRIDGE_PORT%/ ...

set "BRIDGE_EXE="
if exist "%~dp0KonoAsset-Bridge.exe" (
    set "BRIDGE_EXE=%~dp0KonoAsset-Bridge.exe"
) else if exist "%~dp0rust-bridge\target\x86_64-pc-windows-msvc\release\KonoAsset-Bridge.exe" (
    set "BRIDGE_EXE=%~dp0rust-bridge\target\x86_64-pc-windows-msvc\release\KonoAsset-Bridge.exe"
) else if exist "%~dp0rust-bridge\target\release\KonoAsset-Bridge.exe" (
    set "BRIDGE_EXE=%~dp0rust-bridge\target\release\KonoAsset-Bridge.exe"
) else if exist "%~dp0rust-bridge\KonoAsset-Bridge.exe" (
    set "BRIDGE_EXE=%~dp0rust-bridge\KonoAsset-Bridge.exe"
)

if defined BRIDGE_EXE goto USE_RUST
goto NO_BRIDGE

:NO_BRIDGE
echo [ERROR] KonoAsset-Bridge.exe not found.
echo Please place KonoAsset-Bridge.exe in KonoAsset-Ext\ and try again.
set "EXIT_CODE=1"
goto END

:OPEN_WHEN_READY
set "KAP_WAIT_PORT=%~2"
if "%KAP_WAIT_PORT%"=="" set "KAP_WAIT_PORT=18321"
powershell -NoProfile -Command "$p=0; if(-not [int]::TryParse($env:KAP_WAIT_PORT, [ref]$p) -or $p -lt 1024 -or $p -gt 65535 -or $p -eq 18322){ exit 1 }; $url='http://127.0.0.1:'+$p+'/api/health'; for($i=0;$i -lt 30;$i++){ try { $r=Invoke-WebRequest -UseBasicParsing -Uri $url -TimeoutSec 1; if($r.StatusCode -eq 200){ Start-Process ('http://127.0.0.1:'+$p+'/'); exit 0 } } catch {}; Start-Sleep -Milliseconds 500 }"
exit /b 0

:USE_RUST
"%BRIDGE_EXE%" --config "%CD%\plugin_data\config.json" --open
set "EXIT_CODE=%errorlevel%"
goto END

:END
popd
pause
exit /b %EXIT_CODE%
