@echo off
cd /d "%~dp0"
set LOG="%~dp0node-guard.log"
set NODE_EXE="C:\Users\34430\.workbuddy\binaries\node\versions\22.22.2-6\node.exe"

rem ============================================
rem   Yanzi Outdoor - web server guard
rem   secrets live in config.json (no env needed)
rem ============================================

echo [%date% %time%] guard start >> %LOG%

rem restart loop: bring node back 3s after an unexpected exit
:loop
netstat -ano | findstr /r /c:":3000 .*LISTENING" >nul
if not errorlevel 1 (
  echo [%time%] 3000 occupied, wait 30s >> %LOG%
  ping -n 31 127.0.0.1 >nul
  goto :loop
)

echo [%time%] launching node >> %LOG%
%NODE_EXE% index.js >> %LOG% 2>&1
echo [%time%] node exited, restart in 3s >> %LOG%
ping -n 4 127.0.0.1 >nul
goto :loop
