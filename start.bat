@echo off
title ByajKhata - Lending & Borrowing Ledger
cd /d "%~dp0"
echo Starting ByajKhata server...
start "" "http://localhost:3456"
node server.js
pause
