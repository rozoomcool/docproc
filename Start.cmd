@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
if exist "runtime\python.exe" (
  "runtime\python.exe" run.py
  if errorlevel 1 pause
  exit /b
)
if not exist ".venv\Scripts\python.exe" (
  py -3 -m venv .venv || python -m venv .venv || goto failed
)
.venv\Scripts\python.exe -c "import uvicorn,fastapi,httpx,docx,multipart,websockets,nacl.public" 2>nul || .venv\Scripts\python.exe -m pip install -r requirements.txt || goto failed
.venv\Scripts\python.exe run.py || goto failed
exit /b
:failed
echo Используйте готовый архив для Windows или установите Python версии 3.11 и выше.
pause
