@echo off
rem Double-click to build Jarvis for this computer and install it. Run it again after any change.
setlocal
cd /d "%~dp0"
title Building Jarvis

where node >nul 2>nul || (echo Node.js is missing. Install the LTS version from https://nodejs.org and run this again.& goto failed)
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)" || (echo Node.js is too old. Install the current LTS version from https://nodejs.org and run this again.& goto failed)
if not exist "..\mobile\.env" (echo mobile\.env is missing. It holds the three public values your phone build uses.& goto failed)

echo [1/3] Getting packages. The first run downloads a few hundred MB.
call npm ci --no-audit --no-fund || goto failed
echo [2/3] Building Jarvis
call npm run installer || goto failed
echo [3/3] Installing
start "" "release\Jarvis-Setup.exe"
echo.
echo Done. Jarvis opens by itself in a moment, then lives next to the clock.
timeout /t 8 >nul
exit /b 0

:failed
echo.
echo Jarvis was not installed. The reason is above.
pause
exit /b 1
