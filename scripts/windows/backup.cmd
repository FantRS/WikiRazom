@echo off
setlocal
cd /d "%~dp0..\..\server"
if exist "data\pg19.enabled" (
  powershell.exe -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File scripts/pg19.ps1 backup
  if errorlevel 1 goto failed
  exit /b 0
)
set "DATABASE_URL="
set "PGLITE_DIR=./data/pglite"
set "STUDIO_DATA_DIR=./data/studio"
node --import tsx scripts/backup.ts
set "result=%errorlevel%"
if /i not "%~1"=="--quiet" pause
exit /b %result%

exit /b %errorlevel%
:failed
if /i not "%~1"=="--quiet" pause
exit /b 1
