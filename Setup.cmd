@echo off
setlocal
set "PYTHONHOME="
set "PYTHONPATH="
set "PYTHONNOUSERSITE=1"
cd /d "%~dp0" || exit /b 1
set "PIP_CACHE_DIR=%CD%\.runtime\pip-cache"
if not exist ".venv\Scripts\python.exe" (
    where py >nul 2>nul
    if errorlevel 1 (
        python -m venv .venv || goto failed
    ) else (
        py -3.12 -m venv .venv || goto failed
    )
)
".venv\Scripts\python.exe" -c "import sys;sys.exit(sys.version_info[:2] != (3,12) or sys.maxsize < 2**32)" || goto failed
".venv\Scripts\python.exe" -m pip install -r requirements.txt || goto failed
echo Ready. Open LocationDesk.exe or Start-Location.cmd.
pause
exit /b 0
:failed
echo Setup failed. Check Python 3.12 x64, the py launcher and network access.
pause
exit /b 1
