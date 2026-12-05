@echo off
REM Starts the Spotify App on http://127.0.0.1:8000/  - close this window to stop it.
cd /d "%~dp0"
echo Spotify App running at http://127.0.0.1:8000/
echo Close this window to stop it.
start "" /min cmd /c "timeout /t 2 >nul & start http://127.0.0.1:8000/"
where py >nul 2>nul && (py -m http.server 8000 --bind 127.0.0.1) || (python -m http.server 8000 --bind 127.0.0.1)
pause
