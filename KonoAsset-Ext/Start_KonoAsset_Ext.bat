@echo off
setlocal
title KonoAsset-Ext Bridge (DEV ONLY - WSL)
echo ============================================
echo  [DEV ONLY] KonoAsset-Ext WSL Launcher
echo  For normal Windows users, use Start_Windows.bat instead.
echo  Optional env: KAP_WSL_DISTRO (defaults to your default WSL distro)
echo  Dashboard: http://127.0.0.1:18321/
echo  Press Ctrl+C or close this window to stop.
echo ============================================

set "WIN_DIR=%~dp0"
if "%WIN_DIR:~-1%"=="\" set "WIN_DIR=%WIN_DIR:~0,-1%"

start "" /b powershell -NoProfile -Command "$url='http://127.0.0.1:18321/api/health'; for($i=0;$i -lt 30;$i++){ try { $r=Invoke-WebRequest -UseBasicParsing -Uri $url -TimeoutSec 1; if($r.StatusCode -eq 200){ Start-Process 'http://127.0.0.1:18321/'; exit 0 } } catch {}; Start-Sleep -Milliseconds 500 }"

if defined KAP_WSL_DISTRO (
    wsl.exe -d "%KAP_WSL_DISTRO%" --cd "%WIN_DIR%" -- python3 -m backend.server
) else (
    wsl.exe --cd "%WIN_DIR%" -- python3 -m backend.server
)
pause
