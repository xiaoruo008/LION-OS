@echo off
setlocal
chcp 65001 >nul
set "LION_LAUNCH_HOME=%~dp0"
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "$ErrorActionPreference='Stop'; function Measure-LionFile($f){$z=[IO.File]::OpenRead($f);try{return [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($z)).Replace('-','')}finally{$z.Dispose()}}; $d=$env:LION_LAUNCH_HOME; $n=Join-Path $d 'runtime\node\node.exe'; $a=Join-Path $d 'core\recovery\node.bin'; $x='1c63f1417e2e26d83ca9a9ec1d548524ab1305bc7209d90ebca56257ff0d84ed'; if(!(Test-Path -LiteralPath $n) -or (Measure-LionFile $n) -ne $x){ if((Measure-LionFile $a) -ne $x){exit 3}; foreach($p in @($d,(Join-Path $d 'runtime'),(Join-Path $d 'runtime\node'),$n)){if((Test-Path -LiteralPath $p) -and ((Get-Item -LiteralPath $p).Attributes -band 1024)){exit 4}}; if(Test-Path -LiteralPath $n){Move-Item -LiteralPath $n -Destination ($n+'.'+[guid]::NewGuid()+'.saved')}; Copy-Item -LiteralPath $a -Destination $n; if((Measure-LionFile $n) -ne $x){exit 5} }"
if errorlevel 1 (
 echo 请从同版本客户包恢复启动组件。
 if /I not "%LION_AUTOMATION%"=="1" pause
 exit /b 1
)
"%~dp0runtime\node\node.exe" "%~dp0scripts\portable.mjs" start %*
set "LION_EXIT=%ERRORLEVEL%"
if /I not "%LION_AUTOMATION%"=="1" if not "%LION_EXIT%"=="0" pause
exit /b %LION_EXIT%
