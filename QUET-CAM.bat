@echo off
chcp 65001 > nul
cd /d "%~dp0"
echo ====================================================
echo   QUET BAI DOC & NGHE TU JUMPINFO VE THU MUC raw\
echo ====================================================
echo Vi du:
echo   - Go so cuon:   20        (quet tron bo Cam 20: 4 Test, Reading + Listening)
echo   - Nhieu cuon:   14-15     (quet tron bo Cam 14 va 15)
echo   - Hoac dan link truc tiep: https://www.jumpinto.com/ielts/practice/...
echo.
set /p INPUT=Nhap so cuon (VD: 20) hoac dan link Jumpinto: 
if "%INPUT%"=="" (
  echo Ban chua nhap gi!
  pause
  exit /b
)
echo %INPUT% | findstr /i "^http" > nul
if %errorlevel%==0 (
  node fetch-jumpinto.js %INPUT%
) else (
  node fetch-jumpinto.js --cam %INPUT%
)
echo.
pause
