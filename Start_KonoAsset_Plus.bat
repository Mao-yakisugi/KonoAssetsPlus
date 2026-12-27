@echo off
setlocal DisableDelayedExpansion
cd /d "%~dp0" || (
    echo [ERROR] Failed to change directory to launcher location.
    exit /b 1
)

rem Never interpolate user arguments into cmd commands. Inspect the launch line as data.
setlocal EnableDelayedExpansion
set "KAP_LAUNCH_LINE=!cmdcmdline!"
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "if ($env:KAP_LAUNCH_LINE -match '(?i)Start_KonoAsset_Plus(?:\.bat)?\x22?\s+\x22?--no-ext\x22*\s*$') { exit 0 } else { exit 2 }"
set "KAP_PS_EXIT=!errorlevel!"
if "!KAP_PS_EXIT!"=="0" (
    endlocal
    set "KAP_NO_EXT=1"
) else if "!KAP_PS_EXIT!"=="2" (
    endlocal
) else (
    echo [ERROR] Failed to inspect launch arguments via PowerShell ^(exit code: !KAP_PS_EXIT!^).
    endlocal
    exit /b 1
)

if not exist "KonoAsset+Plus.exe" (
    echo [ERROR] KonoAsset+Plus.exe not found.
    exit /b 1
)
start "" ".\KonoAsset+Plus.exe"
