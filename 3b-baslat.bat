@echo off
rem 3B maketi (bölge temizliği, yasak alan, engeller) başlatır ve tarayıcıda açar.
rem Sunucu açık kaldığı sürece her 10 dakikada bir yeni haritayı kontrol eder.
cd /d "%~dp0"
start "" /b cmd /c "timeout /t 3 >nul & start "" http://127.0.0.1:8790"
node viewer3d\serve.js
pause
