@echo off
setlocal
"%~dp0runtime\node\node.exe" "%~dp0scripts\portable.mjs" restore %*
set "LION_EXIT=%ERRORLEVEL%"
if /I not "%LION_AUTOMATION%"=="1" pause
exit /b %LION_EXIT%
