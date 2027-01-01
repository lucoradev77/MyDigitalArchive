@echo off
setlocal
cd /d "%~dp0"
set "BUILD_ROOT=%TEMP%\MyDigitalArchive-build-%RANDOM%-%RANDOM%"
if exist "%BUILD_ROOT%" goto :collision
mkdir "%BUILD_ROOT%" || goto :failed
set "PY=%CD%\.venv\Scripts\python.exe"
if not exist "%PY%" goto :temporary_venv
"%PY%" -c "import sys; raise SystemExit(0 if (3,11) <= sys.version_info[:2] < (3,15) else 1)" >nul 2>nul
if errorlevel 1 goto :temporary_venv
goto :dependencies

:temporary_venv
set "LAUNCHER=py -3.12"
%LAUNCHER% -c "import sys" >nul 2>nul
if not errorlevel 1 goto :create_venv
set "LAUNCHER=py -V:Astral/CPython3.12"
%LAUNCHER% -c "import sys" >nul 2>nul
if not errorlevel 1 goto :create_venv
set "LAUNCHER=py -3"
%LAUNCHER% -c "import sys" >nul 2>nul
if not errorlevel 1 goto :create_venv
set "LAUNCHER=python"

:create_venv
%LAUNCHER% -c "import sys; raise SystemExit(0 if (3,11) <= sys.version_info[:2] < (3,15) else 1)" >nul 2>nul
if errorlevel 1 (
  echo Installa Python 3.12 a 64 bit e riprova.
  goto :failed
)
%LAUNCHER% -m venv "%BUILD_ROOT%\venv"
if errorlevel 1 goto :failed
set "PY=%BUILD_ROOT%\venv\Scripts\python.exe"

:dependencies
echo Installazione dipendenze di compilazione...
"%PY%" -m pip install -r requirements-build.txt
if errorlevel 1 goto :failed

echo Compilazione MyDigitalArchive...
"%PY%" -m PyInstaller --noconfirm --clean --workpath "%BUILD_ROOT%\work" --distpath "%BUILD_ROOT%\out" MyDigitalArchive.spec
if errorlevel 1 goto :failed

"%PY%" package_distribution.py "%BUILD_ROOT%\out\MyDigitalArchive"
if errorlevel 1 goto :failed

echo.
echo Distribuzione pronta: dist\MyDigitalArchive-Windows-x64.zip
echo Copia lo ZIP sul secondo PC ed estrailo interamente.
rmdir /s /q "%BUILD_ROOT%"
if /I not "%~1"=="--no-pause" pause
exit /b 0

:collision
echo Cartella temporanea gia esistente. Riprova.
exit /b 1

:failed
echo.
echo Build non riuscita. Controlla i messaggi precedenti.
if exist "%BUILD_ROOT%" rmdir /s /q "%BUILD_ROOT%"
if /I not "%~1"=="--no-pause" pause
exit /b 1
