@echo off
title Aries AI Assistant
cd /d "%~dp0"

set OMNIROUTE_SERVER_HOST=127.0.0.1
set ARIES_NUM_GPU=999
set ARIES_NUM_CTX=8192

echo [1/3] Checking Ollama (127.0.0.1:11434)...
curl -s http://127.0.0.1:11434/api/tags >nul 2>&1
if %ERRORLEVEL% NEQ 0 (
    start "Ollama" /min ollama serve
    timeout /t 3 /nobreak >nul
)

echo [2/3] Checking OmniRoute (127.0.0.1:20128)...
curl -s http://127.0.0.1:20128/ >nul 2>&1
if %ERRORLEVEL% NEQ 0 (
    where omniroute >nul 2>&1 && start "OmniRoute" /min cmd /c "omniroute serve --no-open --no-tray"
    timeout /t 4 /nobreak >nul
)

echo [3/3] Starting Aries Server + HUD (http://127.0.0.1:8000)...
start "Aries Server" /min ".venv\Scripts\aries.exe" serve --host 127.0.0.1 --port 8000
timeout /t 3 /nobreak >nul
start "" ".venv\Scripts\pythonw.exe" -m aries.orb
