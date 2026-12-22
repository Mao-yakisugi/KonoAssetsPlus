@echo off
setlocal
cd /d "%~dp0" || exit /b 1
where py >nul 2>nul
if %errorlevel%==0 (
    py -3 -m backend.server --config "%CD%\plugin_data\config.json"
    exit /b %errorlevel%
)
where python >nul 2>nul
if %errorlevel%==0 (
    python -m backend.server --config "%CD%\plugin_data\config.json"
    exit /b %errorlevel%
)
echo [ERROR] Python 3 not found. Please install Python 3.
pause
exit /b 1
