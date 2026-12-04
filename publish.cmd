@echo off
cd /d "%~dp0"
if not exist node_modules (
  echo Installing dependencies, first run only...
  call npm install
  if errorlevel 1 goto fail
)
call npm run deploy
if errorlevel 1 goto fail
echo.
echo Done.
pause
exit /b 0
:fail
echo.
echo Something went wrong - see the messages above.
pause
exit /b 1
