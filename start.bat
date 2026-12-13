@echo off
title Web2Code Studio
cd /d "%~dp0"
where node >nul 2>&1 || (echo Install Node.js 20 or newer from https://nodejs.org, then double-click this file again. & pause & exit /b 1)
if not exist backend\node_modules call npm --prefix backend install || goto fail
if not exist frontend\node_modules call npm --prefix frontend install || goto fail
call npm --prefix frontend run build || goto fail
call npm --prefix backend exec playwright install chromium || goto fail
start "" cmd /c "timeout /t 3 >nul & start http://localhost:4000"
call npm --prefix backend start
:fail
pause
