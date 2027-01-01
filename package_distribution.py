"""Package a clean Windows PyInstaller distribution for release."""
from pathlib import Path
import shutil
import sys


ROOT = Path(__file__).resolve().parent


def publish(built: Path) -> Path:
    executable = built / "MyDigitalArchive.exe"
    if not executable.is_file() or not (built / "_internal").is_dir():
        raise ValueError("Distribuzione PyInstaller incompleta.")
    if not (built / "_internal/pythonnet/runtime/Python.Runtime.dll").is_file():
        raise ValueError("Python.Runtime.dll manca dalla distribuzione.")

    (built / "LEGGIMI.txt").write_text(
        "MyDigitalArchive per Windows\n\n"
        "Estrai tutta la cartella e avvia MyDigitalArchive.exe.\n"
        "Mantieni _internal accanto all'eseguibile.\n"
        "Sono richiesti Windows a 64 bit, .NET Framework 4.8 e Microsoft Edge WebView2 Runtime.\n"
        "Per l'OCR delle scansioni installa Tesseract con i dati lingua desiderati.\n"
        "Al primo avvio viene creato un archivio locale vuoto.\n",
        encoding="utf-8",
    )
    dist = ROOT / "dist"
    dist.mkdir(exist_ok=True)
    return Path(shutil.make_archive(
        str(dist / "MyDigitalArchive-Windows-x64"),
        "zip",
        root_dir=built.parent,
        base_dir=built.name,
    ))


if __name__ == "__main__":
    publish(Path(sys.argv[1]).resolve())
