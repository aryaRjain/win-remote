@echo off
echo Stopping WinRemote...
for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":3000" ^| findstr "LISTENING"') do (
  taskkill /PID %%a /F >nul 2>&1
)
taskkill /IM win-stream.exe /F >nul 2>&1
taskkill /IM win-input.exe /F >nul 2>&1
echo Done.
timeout /t 2 >nul
