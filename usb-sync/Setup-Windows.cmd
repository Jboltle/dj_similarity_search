@echo off
rem One-time setup for this Windows PC. Double-click me from the USB.
cd /d "%~dp0"
echo DJLinkSync setup
echo.

set "NODECHECK=node "%~dp0check-node.cjs""
%NODECHECK% >nul 2>nul
if errorlevel 1 (
  echo Node.js is missing or older than 18. Installing the current version...
  winget install -e --id OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements
  winget upgrade -e --id OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements >nul 2>nul
  set "PATH=%ProgramFiles%\nodejs;%PATH%"
)
%NODECHECK% >nul 2>nul
if errorlevel 1 (
  echo.
  echo Could not install Node.js 18 or newer automatically.
  node --version 2>nul
  echo Install it from https://nodejs.org, then double-click this file again.
  start https://nodejs.org
  pause
  exit /b 1
)

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0windows\install-windows.ps1"
echo.
echo Running the first sync...
node --no-warnings "%~dp0usb-link-sync.mjs"
if errorlevel 4 goto :done
if errorlevel 1 (
  echo.
  echo The first sync did not finish. The message above says why.
  pause
  exit /b 1
)
:done
echo.
echo Done. From now on it syncs by itself when you plug in this USB or close VirtualDJ.
pause
