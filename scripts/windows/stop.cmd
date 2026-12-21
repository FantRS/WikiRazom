@echo off
setlocal
cd /d "%~dp0..\..\server"
if exist "data\pg19.enabled" (
  powershell.exe -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File scripts/pg19.ps1 stop
  if errorlevel 1 goto failed
  exit /b 0
)
node --import tsx scripts/stop.ts --data ./data
if errorlevel 1 pause

exit /b %errorlevel%
:failed
if /i not "%~1"=="--quiet" pause
exit /b 1
