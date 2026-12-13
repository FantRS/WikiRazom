@echo off
setlocal
cd /d "%~dp0"
if not exist "node_modules\.bin\tsx.cmd" (
  call npm ci
  if errorlevel 1 goto failed
)
if not exist "web\dist\index.html" (
  call npm run build
  if errorlevel 1 goto failed
)
echo WikiRazom  http://127.0.0.1:3426
node --import tsx server/scripts/launch.ts
if errorlevel 1 goto failed
if /i not "%~1"=="--no-browser" start "" "http://127.0.0.1:3426/"
exit /b 0
:failed
if /i not "%~1"=="--no-browser" pause
exit /b 1
