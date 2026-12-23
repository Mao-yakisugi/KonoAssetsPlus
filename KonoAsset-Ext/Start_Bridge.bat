@echo off
setlocal
cd /d "%~dp0" || exit /b 1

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
pause
exit /b 1

:USE_RUST
"%BRIDGE_EXE%" --config "%CD%\plugin_data\config.json"
exit /b %errorlevel%

:USE_PY
py -3 -m backend.server --config "%CD%\plugin_data\config.json"
exit /b %errorlevel%

:USE_PYTHON
python -m backend.server --config "%CD%\plugin_data\config.json"
exit /b %errorlevel%

:NO_BRIDGE
echo [ERROR] KonoAsset-Bridge.exe not found (and backend\server.py is not present).
echo Please place KonoAsset-Bridge.exe in KonoAsset-Ext\ and try again.
pause
exit /b 1
