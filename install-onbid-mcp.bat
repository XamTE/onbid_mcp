@echo off
setlocal EnableExtensions
title Onbid MCP Installer

set "WIZARD_PATH=%~dp0scripts\setup-wizard.ps1"
set "DOWNLOADED_WIZARD="
set "WIZARD_ARGUMENT="
set "CHECK_MODE="

if /I "%~1"=="--check" (
  set "WIZARD_ARGUMENT=-Check"
  set "CHECK_MODE=1"
)
if /I "%~1"=="--skip-guide" set "WIZARD_ARGUMENT=-SkipGuide"

where powershell.exe >nul 2>nul
if errorlevel 1 (
  echo Windows PowerShell was not found.
  pause
  exit /b 1
)

if not exist "%WIZARD_PATH%" (
  set "WIZARD_PATH=%TEMP%\onbid-mcp-setup-wizard.ps1"
  set "DOWNLOADED_WIZARD=1"
  echo Downloading the verified setup wizard from XamTE/onbid_mcp...
  powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; Invoke-WebRequest -UseBasicParsing -Uri 'https://raw.githubusercontent.com/XamTE/onbid_mcp/main/scripts/setup-wizard.ps1' -OutFile $env:WIZARD_PATH"
  if errorlevel 1 (
    echo Failed to download the setup wizard from GitHub.
    pause
    exit /b 1
  )
)

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%WIZARD_PATH%" %WIZARD_ARGUMENT%
set "INSTALL_EXIT_CODE=%ERRORLEVEL%"

if defined DOWNLOADED_WIZARD del /q "%WIZARD_PATH%" >nul 2>nul

if not "%INSTALL_EXIT_CODE%"=="0" (
  echo.
  echo Installation did not complete. Review the message above.
  if not defined CHECK_MODE pause
  exit /b %INSTALL_EXIT_CODE%
)

if defined CHECK_MODE exit /b 0

echo.
echo Setup finished. Restart the Codex app before using the plugin.
pause
exit /b 0
