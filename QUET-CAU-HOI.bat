@echo off
chcp 65001 > nul
cd /d "%~dp0"
echo ====================================================
echo   QUET BO CUC HTML CAU HOI (+ ANH SO DO) TU JUMPINTO
echo ====================================================
echo Chi gan them truong questions_html vao data\camX\*.json,
echo KHONG anh huong tu vung, paraphrases, transcript hay audio.
echo.
echo Vi du:
echo   - Go so cuon:   21        (quet tron bo Cam 21)
echo   - Nhieu cuon:   15-21     (quet tu Cam 15 den 21)
echo   - Toan bo:      1-21      (quet toan bo 21 cuon)
echo.
set /p INPUT=Nhap so cuon can quet (VD: 21): 
if "%INPUT%"=="" (
  echo Ban chua nhap gi!
  pause
  exit /b
)
node fetch-questions-html.js --cam %INPUT%
echo.
pause
