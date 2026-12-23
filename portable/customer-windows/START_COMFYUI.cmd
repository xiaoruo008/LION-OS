@echo off
setlocal
"%~dp0runtime\node\node.exe" "%~dp0scripts\comfy-local.mjs" %*
set "LION_EXIT=%ERRORLEVEL%"
if /I not "%LION_AUTOMATION%"=="1" if not "%LION_EXIT%"=="0" pause
exit /b %LION_EXIT%
