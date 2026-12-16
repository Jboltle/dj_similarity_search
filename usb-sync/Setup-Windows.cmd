@echo off
rem One-time setup for this Windows PC. Double-click me from the USB.
cd /d "%~dp0"
echo DJLinkSync setup
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Installing it now...
  winget install -e --id OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements
  set "PATH=%PATH%;%ProgramFiles%\nodejs"
)
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo Could not install Node.js automatically.
  echo Install it from https://nodejs.org, then double-click this file again.
  start https://nodejs.org
  pause
  exit /b 1
)

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0windows\install-windows.ps1"
echo.
echo Running the first sync...
node --no-warnings "%~dp0usb-link-sync.mjs"
echo.
echo Done. From now on it syncs by itself when you plug in this USB or close VirtualDJ.
pause
