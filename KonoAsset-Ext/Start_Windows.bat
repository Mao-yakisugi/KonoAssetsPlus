@echo off
setlocal DisableDelayedExpansion
pushd "%~dp0" || exit /b 1

set "BRIDGE_PORT=18321"
set "KAP_BASE_DIR=%~dp0"
for /f "usebackq delims=" %%P in (`^"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe^" -NoProfile -NonInteractive -Command "$p=18321; $c=Join-Path $env:KAP_BASE_DIR 'plugin_data\config.json'; if(Test-Path -LiteralPath $c){ try { $j=Get-Content -LiteralPath $c -Raw | ConvertFrom-Json; $v=0; if([int]::TryParse([string]$j.port, [ref]$v) -and $v -ge 1024 -and $v -le 65535 -and $v -ne 18322){ $p=$v } } catch {} }; Write-Output $p"`) do set "BRIDGE_PORT=%%P"

echo [KonoAsset-Ext] Starting local bridge at http://127.0.0.1:%BRIDGE_PORT%/ ...

set "BRIDGE_EXE="
if exist "%~dp0KonoAsset-Bridge.exe" (
    set "BRIDGE_EXE=%~dp0KonoAsset-Bridge.exe"
)

if defined BRIDGE_EXE goto USE_RUST
goto NO_BRIDGE

:NO_BRIDGE
echo [ERROR] KonoAsset-Bridge.exe not found.
echo Please build and sync it with: "%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -File KonoAsset-Ext\rust-bridge\sync_bridge.ps1
set "EXIT_CODE=1"
goto END

:USE_RUST
"%BRIDGE_EXE%" --config "%CD%\plugin_data\config.json" --open
set "EXIT_CODE=%errorlevel%"
goto END

:END
popd
pause
exit /b %EXIT_CODE%
