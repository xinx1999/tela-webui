@echo off
setlocal EnableExtensions EnableDelayedExpansion
title Tela WebUI
cd /d "%~dp0"

rem Self-elevate once at startup so PC-manager-class deep memory tidy works in-process.
net session >nul 2>&1
if "%ERRORLEVEL%"=="0" goto :elevated

echo Requesting administrator privileges for Tela WebUI...
set "TELA_ELEVATE_FILE=%~f0"
set "TELA_ELEVATE_ARGS=%*"
if "%~1"=="" (
    powershell -NoProfile -ExecutionPolicy Bypass -Command "Start-Process -FilePath $env:TELA_ELEVATE_FILE -Verb RunAs"
) else (
    powershell -NoProfile -ExecutionPolicy Bypass -Command "Start-Process -FilePath $env:TELA_ELEVATE_FILE -ArgumentList $env:TELA_ELEVATE_ARGS -Verb RunAs"
)
if not "%ERRORLEVEL%"=="0" (
    echo [ERROR] Failed to request administrator privileges.
    pause
    exit /b 1
)
exit /b 0

:elevated

rem Usage: double click to start on port 8790, or run: 启动Tela-WebUI.bat 8791
set "PORT=8790"
if not "%~1"=="" set "PORT=%~1"
for /f "delims=0123456789" %%A in ("%PORT%") do (
    echo [ERROR] Invalid port: %PORT%
    pause
    exit /b 1
)

set "PY="
for /f "delims=" %%P in ('where python 2^>nul ^| findstr /V /I /C:"WindowsApps"') do if "!PY!"=="" set "PY=%%P"
if not defined PY (
    where py >nul 2>nul && set "PY=py -3"
)
if not defined PY (
    echo [ERROR] Python 3.10+ not found. Install Python and add it to PATH.
    pause
    exit /b 1
)

if not exist "webui\server.py" (
    echo [ERROR] webui\server.py not found. Put this script in the project root.
    pause
    exit /b 1
)

echo Starting Tela WebUI: http://127.0.0.1:%PORT%/
echo Press Ctrl+C to stop the server.
%PY% "webui\server.py" --port %PORT% --open

set "RC=%ERRORLEVEL%"
if not "%RC%"=="0" (
    echo.
    echo [ERROR] Server exited with code %RC%. Check the messages above.
    pause
)
endlocal
