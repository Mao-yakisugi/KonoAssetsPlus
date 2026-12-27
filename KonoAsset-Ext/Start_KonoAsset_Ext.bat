@echo off
setlocal DisableDelayedExpansion
title KonoAsset-Ext Bridge
echo ============================================
echo  [DEPRECATED] Start_KonoAsset_Ext.bat
echo  Legacy Python backend launch has been removed.
echo  Forwarding to Start_Windows.bat (KonoAsset-Bridge.exe)...
echo ============================================

if not exist "%~dp0Start_Windows.bat" goto MISSING
call "%~dp0Start_Windows.bat"
exit /b %errorlevel%

:MISSING

echo [ERROR] Start_Windows.bat not found in %~dp0
echo Please launch KonoAsset-Bridge.exe via Start_Windows.bat.
pause
exit /b 1
