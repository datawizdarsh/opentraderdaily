@echo off
cd /d "%~dp0"
start "" http://127.0.0.1:4747
node dashboard\server.mjs
