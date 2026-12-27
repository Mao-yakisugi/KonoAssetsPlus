@echo off
setlocal DisableDelayedExpansion
cd /d "%~dp0" || exit /b 1

rem Never interpolate user arguments into cmd commands. Inspect the launch line as data.
setlocal EnableDelayedExpansion
set "KAP_LAUNCH_LINE=!cmdcmdline!"
setlocal DisableDelayedExpansion
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "if ($env:KAP_LAUNCH_LINE -match '(?i)Start_KonoAsset_Plus\.bat\x22?\s+\x22?--no-ext\x22*\s*$') { exit 0 } else { exit 2 }"
if errorlevel 3 exit /b 1
if errorlevel 2 goto args_done
if errorlevel 1 exit /b 1
set "KAP_NO_EXT=1"
:args_done
set "KAP_LAUNCH_LINE="

if not exist "KonoAsset+Plus.exe" (
    if exist "%~dp0Start_KonoAsset_Dev.bat" (
        call ".\Start_KonoAsset_Dev.bat"
        exit /b
    )
    echo [ERROR] KonoAsset+Plus.exe not found.
    pause
    exit /b 1
)
start "" ".\KonoAsset+Plus.exe"
