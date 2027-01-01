@echo off
setlocal
cd /d "%~dp0"

set "VENV_DIR=.venv"
set "PYTHON_CMD="

where py >nul 2>nul
if not errorlevel 1 set "PYTHON_CMD=py -3.12"
if defined PYTHON_CMD (
  %PYTHON_CMD% -c "import sys; raise SystemExit(0 if sys.version_info >= (3, 11) else 1)" >nul 2>nul
  if errorlevel 1 set "PYTHON_CMD=py -3"
)
if defined PYTHON_CMD (
  %PYTHON_CMD% -c "import sys; raise SystemExit(0 if sys.version_info >= (3, 11) else 1)" >nul 2>nul
  if errorlevel 1 set "PYTHON_CMD="
)
if not defined PYTHON_CMD (
  where python >nul 2>nul
  if not errorlevel 1 set "PYTHON_CMD=python"
)

if not exist "%VENV_DIR%\Scripts\python.exe" (
  if not defined PYTHON_CMD (
    echo Python 3.11 o superiore non trovato. Installalo e riprova.
    pause
    exit /b 1
  )
  %PYTHON_CMD% -c "import sys; raise SystemExit(0 if sys.version_info >= (3, 11) else 1)" >nul 2>nul
  if errorlevel 1 (
    echo Serve Python 3.11 o superiore. Installa una versione aggiornata e riprova.
    pause
    exit /b 1
  )
  echo Creo l'ambiente virtuale per MyDigitalArchive...
  %PYTHON_CMD% -m venv "%VENV_DIR%"
  if errorlevel 1 (
    echo Impossibile creare l'ambiente virtuale.
    pause
    exit /b 1
  )
  "%VENV_DIR%\Scripts\python.exe" -m pip install --upgrade pip
  if errorlevel 1 (
    echo Impossibile aggiornare pip. Controlla la connessione internet e riprova.
    pause
    exit /b 1
  )
)

if not exist "%VENV_DIR%\Scripts\python.exe" (
  echo Ambiente Python non disponibile.
  pause
  exit /b 1
)

"%VENV_DIR%\Scripts\python.exe" -c "import sys; raise SystemExit(0 if sys.version_info >= (3, 11) else 1)" >nul 2>nul
if errorlevel 1 (
  if not defined PYTHON_CMD (
    echo L'ambiente .venv non e' valido e non trovo Python 3.11 o superiore per ricrearlo.
    echo Installa Python 3.11 o superiore e riavvia questo file.
    pause
    exit /b 1
  )
  %PYTHON_CMD% -c "import sys; raise SystemExit(0 if sys.version_info >= (3, 11) else 1)" >nul 2>nul
  if errorlevel 1 (
    echo L'ambiente .venv non e' valido e non trovo Python 3.11 o superiore per ricrearlo.
    echo Installa Python 3.11 o superiore e riavvia questo file.
    pause
    exit /b 1
  )
  echo La .venv non e' valida o usa una versione non supportata. La ricreo...
  rmdir /s /q "%VENV_DIR%"
  if exist "%VENV_DIR%\" (
    echo Impossibile rimuovere la .venv non valida.
    pause
    exit /b 1
  )
  %PYTHON_CMD% -m venv "%VENV_DIR%"
  if errorlevel 1 (
    echo Impossibile ricreare l'ambiente virtuale.
    pause
    exit /b 1
  )
  "%VENV_DIR%\Scripts\python.exe" -m pip install --upgrade pip
  if errorlevel 1 (
    echo Impossibile aggiornare pip. Controlla la connessione internet e riprova.
    pause
    exit /b 1
  )
  "%VENV_DIR%\Scripts\python.exe" -c "import sys; raise SystemExit(0 if sys.version_info >= (3, 11) else 1)" >nul 2>nul
  if errorlevel 1 (
    echo L'ambiente virtuale ricreato usa ancora una versione di Python non supportata.
    pause
    exit /b 1
  )
)

"%VENV_DIR%\Scripts\python.exe" -c "import flask, waitress, pystray, webview, cryptography, fastapi, a2wsgi, PIL, docx, pymupdf, pytesseract" >nul 2>nul
if errorlevel 1 (
  echo Verifico/installo le dipendenze di MyDigitalArchive...
  "%VENV_DIR%\Scripts\python.exe" -m pip install -r requirements.txt
  if errorlevel 1 (
    echo Installazione non riuscita. Controlla la connessione internet e riprova.
    pause
    exit /b 1
  )
)

if exist "C:\Program Files\Tesseract-OCR\tesseract.exe" set "TESSERACT_CMD=C:\Program Files\Tesseract-OCR\tesseract.exe"
if not defined TESSERACT_CMD if exist "C:\Program Files (x86)\Tesseract-OCR\tesseract.exe" set "TESSERACT_CMD=C:\Program Files (x86)\Tesseract-OCR\tesseract.exe"
if /I "%~1"=="--lan" (
  echo Avvio server LAN su tutte le interfacce. Lascia aperta questa finestra per mantenerlo attivo.
  "%VENV_DIR%\Scripts\python.exe" app.py --host 0.0.0.0 --no-browser
  if errorlevel 1 pause
  exit /b
)

if not exist "%VENV_DIR%\Scripts\pythonw.exe" (
  echo Python senza console non disponibile.
  pause
  exit /b 1
)

rem Uso facoltativo: avvia.bat --debug oppure avvia.bat 8781
if /I "%~1"=="--debug" (
  "%VENV_DIR%\Scripts\python.exe" app.py --tray
  if errorlevel 1 pause
  exit /b
)
if not "%~1"=="" (
  start "" "%VENV_DIR%\Scripts\pythonw.exe" app.py --tray --port "%~1"
) else (
  start "" "%VENV_DIR%\Scripts\pythonw.exe" app.py --tray
)
exit /b 0
