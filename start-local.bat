@echo off
cd /d "%~dp0"
where python >nul 2>nul && (start "" http://localhost:8080 & python -m http.server 8080 & goto :eof)
where py >nul 2>nul && (start "" http://localhost:8080 & py -m http.server 8080 & goto :eof)
echo Python was not found. Just double-click index.html instead.
pause
