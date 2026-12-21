@echo off
setlocal
cd /d "%~dp0..\.."
if not exist "node_modules\.bin\tsx.cmd" (
  call npm ci
  if errorlevel 1 goto failed
)
if not exist "web\dist\index.html" (
  call npm run build
  if errorlevel 1 goto failed
)
echo WikiRazom  http://127.0.0.1:3426
if exist "server\data\pg19.enabled" (
  for %%P in (18419 16433) do (
    netstat -an -p TCP | findstr /C:"127.0.0.1:%%P " | findstr LISTENING >nul
    if errorlevel 1 (
      if %%P==18419 start "WikiRazom Keycloak" powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File server/scripts/component.ps1 identity
      if %%P==16433 start "WikiRazom Qdrant" powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File server/scripts/component.ps1 search
    )
  )
  powershell.exe -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File server/scripts/pg19.ps1 start
) else (
  node --import tsx server/scripts/launch.ts
)
if errorlevel 1 goto failed
if /i not "%~1"=="--no-browser" start "" "http://127.0.0.1:3426/"
exit /b 0
:failed
if /i not "%~1"=="--no-browser" pause
exit /b 1
