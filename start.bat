@echo off
title Speedometer Speed Test Server
echo Starting Speedometer at http://localhost:8787/ ...
start "" "http://localhost:8787/"
pwsh -NoProfile -ExecutionPolicy Bypass -File "%~dp0server.ps1" -Port 8787
pause
