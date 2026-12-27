@echo off
setlocal
title KonoAsset-Ext Bridge
echo ============================================
echo  [DEPRECATED] Start_KonoAsset_Ext.bat
echo  Legacy Python backend launch has been removed.
echo  Forwarding to Start_Windows.bat (KonoAsset-Bridge.exe)...
echo ============================================

if exist "%~dp0Start_Windows.bat" "%~dp0Start_Windows.bat"

echo [ERROR] Start_Windows.bat not found in %~dp0
echo Please launch KonoAsset-Bridge.exe via Start_Windows.bat.
pause
exit /b 1
