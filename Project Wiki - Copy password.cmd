@echo off
cd /d "%~dp0"
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File server/scripts/project-wiki.ps1 login
if errorlevel 1 pause
