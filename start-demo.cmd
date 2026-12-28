@echo off
cd /d "%~dp0"
node --env-file=.env demo/start.mjs
pause
