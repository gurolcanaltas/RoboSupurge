@echo off
rem Web kontrol panelini başlatır ve tarayıcıda açar.
cd /d "%~dp0"
set "PY=py"
if exist ".venv\Scripts\python.exe" set "PY=.venv\Scripts\python.exe"
start "" /b cmd /c "timeout /t 3 >nul & start "" http://localhost:8787"
%PY% -m robo serve
pause
