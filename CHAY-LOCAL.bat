@echo off
cd /d "%~dp0"
echo Dang build lai data/db.json...
node build.js > nul
echo Dang mo website tai http://localhost:5500 ...
start "" http://localhost:5500
node serve.js
pause
