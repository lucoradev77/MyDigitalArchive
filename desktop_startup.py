"""Preferenza di avvio di MyDigitalArchive nella cartella Esecuzione automatica."""
import os
import subprocess
import sys
from pathlib import Path

_SCRIPT = r"""
$ErrorActionPreference = 'Stop'
$folder = [Environment]::GetFolderPath('Startup')
if (-not $folder) { throw 'Cartella Esecuzione automatica non disponibile' }
$link = Join-Path $folder 'MyDigitalArchive.lnk'
switch ($env:ARCHIVIO_STARTUP_ACTION) {
    'status' { if (Test-Path -LiteralPath $link) { '1' } else { '0' } }
    'enable' {
        $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($link)
        $shortcut.TargetPath = $env:ARCHIVIO_STARTUP_TARGET
        $shortcut.Arguments = $env:ARCHIVIO_STARTUP_ARGS
        $shortcut.WorkingDirectory = $env:ARCHIVIO_STARTUP_DIR
        $shortcut.Save()
        '1'
    }
    'disable' {
        if (Test-Path -LiteralPath $link) { Remove-Item -LiteralPath $link }
        '0'
    }
    default { throw 'Operazione non valida' }
}
"""


def startup_preference(action="status"):
    if sys.platform != "win32":
        raise RuntimeError("Disponibile solo su Windows.")
    if action not in {"status", "enable", "disable"}:
        raise ValueError("Operazione non valida")
    if getattr(sys, "frozen", False):
        target = Path(sys.executable).resolve()
        arguments = ""
    else:
        target = Path(sys.executable).resolve()
        if target.name.lower() == "python.exe":
            target = target.with_name("pythonw.exe")
        arguments = f'"{Path(__file__).resolve().with_name("app.py")}" --tray'
    env = os.environ.copy()
    env.update(ARCHIVIO_STARTUP_ACTION=action, ARCHIVIO_STARTUP_TARGET=str(target),
               ARCHIVIO_STARTUP_ARGS=arguments, ARCHIVIO_STARTUP_DIR=str(target.parent if getattr(sys, "frozen", False) else Path(__file__).resolve().parent))
    result = subprocess.run(
        ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", _SCRIPT],
        env=env, capture_output=True, text=True, timeout=15,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    if result.returncode:
        raise RuntimeError("Impossibile aggiornare la cartella di avvio di Windows.")
    return result.stdout.strip() == "1"
