@echo off
setlocal
cd /d "%~dp0server"
set "DATABASE_URL="
set "PGLITE_DIR=./data/pglite"
set "STUDIO_DATA_DIR=./data/studio"
node --import tsx scripts/backup.ts
set "result=%errorlevel%"
if /i not "%~1"=="--quiet" pause
exit /b %result%
