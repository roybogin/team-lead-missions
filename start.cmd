@echo off
rem Mission board - double-click to start.
rem Every step below is explained in plain words.

rem Keep the variables we set private to this window.
setlocal EnableExtensions
title Mission board

rem Step 1. Work inside the folder this file is in, wherever the window was opened from.
rem pushd also works when the folder is on a network share.
pushd "%~dp0"
if errorlevel 1 (
  echo Could not open the folder this file is in.
  goto :fail
)

rem Step 2. Check that Node.js is installed. Asking Node for its version fails if it is missing.
node --version >nul 2>&1
if errorlevel 1 (
  echo Node.js was not found. Ask IT to install Node.js 18 or newer, then double-click this file again.
  goto :fail
)

rem Step 3. Check that Node.js is version 18 or newer.
node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 18 ? 0 : 1)"
if errorlevel 1 (
  echo This Node.js is too old. Ask IT to install Node.js 18 or newer, then double-click this file again.
  goto :fail
)

rem Step 4. Choose the data folder: MISSIONS_DATA if it is set, otherwise missions-data in your user folder.
rem The lines are kept outside any brackets on purpose, because a path may contain brackets.
set "DATA=%MISSIONS_DATA%"
if not defined DATA set "DATA=%USERPROFILE%\missions-data"

rem Remove quotation marks someone may have typed into the setting.
set "DATA=%DATA:"=%"

rem Turn the path into a full path, so it does not depend on the current folder.
for %%I in ("%DATA%") do set "DATA=%%~fI"

rem A path ending in a backslash would break the commands below, so cut it off.
if "%DATA:~-1%"=="\" set "DATA=%DATA:~0,-1%"

rem Step 5. First run: create an empty data folder with an empty missions folder and an empty order.txt.
set "FIRST="
if not exist "%DATA%\order.txt" set "FIRST=1"
if not exist "%DATA%\missions" mkdir "%DATA%\missions"
if not exist "%DATA%\order.txt" type nul > "%DATA%\order.txt"
if not exist "%DATA%\missions" (
  echo Could not create the data folder.
  goto :fail
)
if not exist "%DATA%\order.txt" (
  echo Could not create the data folder.
  goto :fail
)
if defined FIRST echo This is the first run, so an empty data folder was created.
echo Data folder: "%DATA%"

rem Step 6. The board is locked with a password. If there is none yet (the first run), ask for one now; nothing shows while you type it.
rem Without a password file the board refuses to start. To change the password later, run the same command by hand (see README.md).
if not exist "%DATA%\password.txt" (
  echo.
  echo The board asks for a password when you open it. Choose one now.
  node app\missions.mjs --data "%DATA%" password
  if errorlevel 1 goto :fail
)
if not exist "%DATA%\password.txt" (
  echo No password was saved, so the board cannot start. Double-click this file again to choose one.
  goto :fail
)

rem Step 7. Copy the data folder to the backups folder beside it, once per day.
rem A failed backup is reported but does not stop the board.
node app\missions.mjs --data "%DATA%" backup
if errorlevel 1 echo Warning: today's backup could not be made. The board will still start.

rem Step 8. In the background, wait about 2 seconds and then open the board in the default browser.
start "" /b node -e "setTimeout(()=>require('child_process').exec('start http://localhost:4173/'),2500)"

rem Step 9. Run the board. This keeps running until you close this window or press Ctrl+C.
echo.
echo The board is running at http://localhost:4173/ - keep this window open while you use it.
echo.
node app\server.mjs --data "%DATA%" --port 4173

rem Step 10. We only get here if the server stopped. The messages above say why.
echo.
echo The board stopped. If a message above says the port is in use, the board may already be running in another window; then open http://localhost:4173/ in your browser.
goto :fail

:fail
rem Keep the window open so the message can be read.
echo.
pause
exit /b 1
