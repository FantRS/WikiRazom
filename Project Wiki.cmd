@echo off
cd /d "%~dp0"
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File server/scripts/project-wiki.ps1 open
if errorlevel 1 pause
