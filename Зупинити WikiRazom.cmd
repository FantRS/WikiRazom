@echo off
setlocal
cd /d "%~dp0server"
node --import tsx scripts/stop.ts --data ./data
if errorlevel 1 pause
