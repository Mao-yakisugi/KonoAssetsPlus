@echo off
setlocal
cd /d "%~dp0" || exit /b 1
for %%A in (%*) do (
    if /i "%%~A"=="--no-ext" set "KAP_NO_EXT=1"
)
if not exist "KonoAsset+Plus.exe" (
    if exist "%~dp0Start_KonoAsset_Dev.bat" (
        call "%~dp0Start_KonoAsset_Dev.bat" %*
        exit /b
    )
    echo [ERROR] KonoAsset+Plus.exe not found.
    pause
    exit /b 1
)
start "" "%~dp0KonoAsset+Plus.exe" %*
