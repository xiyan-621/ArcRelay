@echo off
setlocal
set "PYTHONHOME="
set "PYTHONPATH="
set "PYTHONNOUSERSITE=1"
cd /d "%~dp0" || exit /b 1
set "PY=.venv\Scripts\pythonw.exe"
if exist ".runtime\python\Lib\site-packages\webview\__init__.py" set "PY=.runtime\python\pythonw.exe"
if not exist "%PY%" (
    echo Run Setup.cmd first or extract the complete portable package.
    pause
    exit /b 1
)
start "" "%PY%" -E -s -B "location_ui\app.py"
