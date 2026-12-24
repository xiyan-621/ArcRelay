@echo off
setlocal
cd /d "%~dp0.."
set "CSC=%SystemRoot%\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if not exist "%CSC%" (
    echo .NET Framework 4.x x64 compiler not found.
    exit /b 1
)
"%CSC%" /nologo /target:winexe /platform:x64 /optimize+ /codepage:65001 /win32icon:location_ui\web\location-icon.ico /r:System.Windows.Forms.dll /out:LocationDesk.exe developer\LocationDesk.cs
exit /b %errorlevel%
