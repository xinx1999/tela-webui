@echo off
setlocal EnableExtensions
title Tela WebUI
cd /d "%~dp0"

rem Usage: double click to start on port 8790, or run: 启动Tela-WebUI.bat 8791
set "PORT=8790"
if not "%~1"=="" set "PORT=%~1"

set "PY="
where python >nul 2>nul && set "PY=python"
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
