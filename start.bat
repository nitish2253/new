@echo off
title Jagdamba - Lending & Borrowing Ledger
cd /d "%~dp0"
echo Starting Jagdamba server...
start "" "http://localhost:3456"
node server.js
pause
