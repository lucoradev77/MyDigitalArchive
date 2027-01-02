from __future__ import annotations

import sys

# Entry point dedicato al dialogo, anche nell'eseguibile PyInstaller.
if __name__ == "__main__" and "--pick-folder" in sys.argv:
    import json
    from pathlib import Path
    try:
        import tkinter as tk
        from tkinter import filedialog
        root = tk.Tk()
        root.withdraw()
        root.attributes("-topmost", True)
        try:
            folder = filedialog.askdirectory(parent=root, title="Seleziona la cartella per il faldone")
        finally:
            root.destroy()
        result = {"path": folder or ""}
    except Exception as exc:
        result = {"error": str(exc)}
    Path(sys.argv[sys.argv.index("--pick-folder") + 1]).write_text(json.dumps(result), encoding="utf-8")
    raise SystemExit

if __name__ == "__main__" and "--folderencrypt" in sys.argv:
    sys.argv.remove("--folderencrypt")
    from folder_encrypt.app import main as folder_encrypt_main
    folder_encrypt_main()
    raise SystemExit

import datetime as dt
import io
import json
import mimetypes
import os
import re
import shutil
import socket
import sqlite3
import subprocess
import sys
import tempfile
import threading
import webbrowser
from contextlib import closing
from pathlib import Path
from typing import Any

from flask import Flask, jsonify, request, send_file, send_from_directory

if getattr(sys, "frozen", False):
    APP_DIR = Path(sys.executable).resolve().parent
    BUNDLE_DIR = Path(getattr(sys, "_MEIPASS", APP_DIR))
else:
    APP_DIR = Path(__file__).resolve().parent
    BUNDLE_DIR = APP_DIR

STATIC_DIR = BUNDLE_DIR / "static"

DB_PATH = APP_DIR / "archivio.sqlite3"
SETTINGS_PATH = APP_DIR / "settings.json"
USER_ASSETS_DIR = APP_DIR / "user_assets"
DESK_PHOTO_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"}


def find_desk_photo() -> Path | None:
    if not USER_ASSETS_DIR.is_dir():
        return None
    for ext in DESK_PHOTO_EXTS:
        candidate = USER_ASSETS_DIR / f"desk_photo{ext}"
        if candidate.is_file():
            return candidate
    return None


def load_settings() -> dict[str, Any]:
    defaults: dict[str, Any] = {"port": 8780, "open_mode": "app"}
    if SETTINGS_PATH.is_file():
        try:
            loaded = json.loads(SETTINGS_PATH.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                defaults.update(loaded)
        except Exception:
            pass
    return defaults


def resolve_port() -> int:
    # Priority: --port N -> ARCHIVIO_PORT env -> settings.json -> 8780
    for idx, arg in enumerate(sys.argv[1:]):
        if arg == "--port" and idx + 2 <= len(sys.argv[1:]):
            try:
                return int(sys.argv[idx + 2])
            except ValueError:
                pass
        elif arg.startswith("--port="):
            try:
                return int(arg.split("=", 1)[1])
            except ValueError:
                pass
    env_port = os.environ.get("ARCHIVIO_PORT", "").strip()
    if env_port.isdigit():
        return int(env_port)
    cfg = load_settings()
    try:
        return int(cfg.get("port", 8780))
    except Exception:
        return 8780


def resolve_host() -> str:
    for idx, arg in enumerate(sys.argv[1:]):
        if arg == "--host" and idx + 2 <= len(sys.argv[1:]):
            return sys.argv[idx + 2]
        if arg.startswith("--host="):
            return arg.split("=", 1)[1]
    return "127.0.0.1"


def find_free_port(preferred: int, host: str = "127.0.0.1", max_tries: int = 20) -> int:
    for p in range(preferred, preferred + max_tries):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            try:
                s.bind((host, p))
                return p
            except OSError:
                continue
    return preferred


def launch_browser_window(url: str, open_mode: str = "app") -> None:
    if open_mode == "none":
        return
    if open_mode == "app" and sys.platform == "win32":
        candidates = [
            Path(os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)")) / "Microsoft" / "Edge" / "Application" / "msedge.exe",
            Path(os.environ.get("ProgramFiles", r"C:\Program Files")) / "Microsoft" / "Edge" / "Application" / "msedge.exe",
            Path(os.environ.get("ProgramFiles", r"C:\Program Files")) / "Google" / "Chrome" / "Application" / "chrome.exe",
            Path(os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)")) / "Google" / "Chrome" / "Application" / "chrome.exe",
        ]
        for exe in candidates:
            if exe.is_file():
                try:
                    subprocess.Popen([str(exe), f"--app={url}", "--start-maximized"])
                    return
                except Exception:
                    pass
    webbrowser.open(url)


DEFAULT_PORT = resolve_port()

# Optional dependencies (graceful degradation if missing)
try:
    import pymupdf  # PyMuPDF
except Exception:
    try:
        import fitz as pymupdf
    except Exception:
        pymupdf = None

try:
    from docx import Document as DocxDocument
except Exception:
    DocxDocument = None

try:
    from PIL import Image
except Exception:
    Image = None

try:
    import pytesseract
except Exception:
    pytesseract = None

IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".svg", ".tif", ".tiff"}
TEXT_EXTS = {
    ".txt", ".md", ".csv", ".tsv", ".json", ".xml", ".yaml", ".yml",
    ".log", ".ini", ".cfg", ".py", ".js", ".ts", ".css", ".html", ".htm", ".sql", ".rtf",
}
PDF_EXTS = {".pdf"}
DOCX_EXTS = {".docx"}
AUDIO_EXTS = {".mp3", ".wav", ".ogg", ".m4a"}
VIDEO_EXTS = {".mp4", ".webm", ".mov"}

ALLOWED_ZONES = {"scrivania", "mobile", "scaffale", "archivio"}
ALLOWED_LOCATION_TYPES = {"local", "network", "cloud"}

app = Flask(__name__, static_folder=str(STATIC_DIR), static_url_path="/static")


@app.get("/api/release-status")
def api_release_status():
    from release_info import release_status
    return jsonify(release_status(BUNDLE_DIR))
app.config["MAX_CONTENT_LENGTH"] = 100 * 1024 * 1024  # 100 MB upload limit for OCR
app.config["SEND_FILE_MAX_AGE_DEFAULT"] = 0

WALL_PHOTO_SLOTS = {"desk", "right_main", "right_1", "right_2", "right_3", "artwork"}


@app.after_request
def add_no_cache_headers(response):
    if request.path.startswith("/static/") or request.path == "/":
        response.headers["Cache-Control"] = "no-store, must-revalidate"
    return response


def find_wall_photo(slot: str) -> Path | None:
    if slot not in WALL_PHOTO_SLOTS or not USER_ASSETS_DIR.is_dir():
        return None
    prefix = "desk_photo" if slot == "desk" else f"wall_{slot}"
    for ext in DESK_PHOTO_EXTS:
        candidate = USER_ASSETS_DIR / f"{prefix}{ext}"
        if candidate.is_file():
            return candidate
    return None


# ---------------------------------------------------------------------------
# Database
# ---------------------------------------------------------------------------

def now_iso() -> str:
    return dt.datetime.now().replace(microsecond=0).isoformat(sep=" ")


def get_conn() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def init_db() -> None:
    with closing(get_conn()) as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS binders (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                zone TEXT NOT NULL CHECK (zone IN ('scrivania', 'mobile', 'scaffale')),
                location_type TEXT NOT NULL DEFAULT 'local' CHECK (location_type IN ('local', 'network', 'cloud')),
                path TEXT NOT NULL DEFAULT '',
                cloud_provider TEXT NOT NULL DEFAULT '',
                cloud_url TEXT NOT NULL DEFAULT '',
                color TEXT NOT NULL DEFAULT '#7b3f2a',
                label TEXT NOT NULL DEFAULT '',
                icon TEXT NOT NULL DEFAULT 'folder',
                description TEXT NOT NULL DEFAULT '',
                sort_order INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS tools (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                subtitle TEXT NOT NULL DEFAULT '',
                category TEXT NOT NULL DEFAULT 'utility',
                target_path TEXT NOT NULL,
                fallback_path TEXT NOT NULL DEFAULT '',
                working_dir TEXT NOT NULL DEFAULT '',
                arguments TEXT NOT NULL DEFAULT '',
                icon TEXT NOT NULL DEFAULT 'app',
                accent TEXT NOT NULL DEFAULT '#c98a3b',
                description TEXT NOT NULL DEFAULT '',
                sort_order INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS reminders (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                title TEXT NOT NULL,
                content TEXT NOT NULL DEFAULT '',
                tags TEXT NOT NULL DEFAULT '',
                priority TEXT NOT NULL DEFAULT 'media' CHECK (priority IN ('bassa', 'media', 'alta')),
                due_date TEXT NOT NULL DEFAULT '',
                pinned INTEGER NOT NULL DEFAULT 0,
                done INTEGER NOT NULL DEFAULT 0,
                binder_id INTEGER NULL REFERENCES binders(id) ON DELETE SET NULL,
                source_file TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS ocr_docs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                title TEXT NOT NULL,
                source_name TEXT NOT NULL DEFAULT '',
                source_path TEXT NOT NULL DEFAULT '',
                binder_id INTEGER NULL REFERENCES binders(id) ON DELETE SET NULL,
                extracted_text TEXT NOT NULL,
                page_count INTEGER NULL,
                used_ocr INTEGER NOT NULL DEFAULT 0,
                notes TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS todos (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                text TEXT NOT NULL,
                due_date TEXT NOT NULL DEFAULT '',
                priority TEXT NOT NULL DEFAULT 'media' CHECK (priority IN ('bassa', 'media', 'alta')),
                done INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL
            );
            """
        )

        if "archived" not in {r["name"] for r in conn.execute("PRAGMA table_info(binders)")}:
            conn.execute("ALTER TABLE binders ADD COLUMN archived INTEGER NOT NULL DEFAULT 0")

        conn.commit()


# ---------------------------------------------------------------------------
# OCR & Text Extraction
# ---------------------------------------------------------------------------

def find_tesseract_executable() -> str | None:
    candidates: list[str | None] = [
        os.environ.get("TESSERACT_CMD"),
        shutil.which("tesseract"),
        r"C:\Program Files\Tesseract-OCR\tesseract.exe",
        r"C:\Program Files (x86)\Tesseract-OCR\tesseract.exe",
    ]
    for root in (os.environ.get("ProgramFiles"), os.environ.get("ProgramFiles(x86)"), os.environ.get("LOCALAPPDATA")):
        if root:
            candidates.append(str(Path(root) / "Tesseract-OCR" / "tesseract.exe"))
            candidates.append(str(Path(root) / "Programs" / "Tesseract-OCR" / "tesseract.exe"))
    for c in candidates:
        if c and Path(c).is_file():
            return c
    return None


def find_tessdata_dir() -> Path | None:
    candidates = [
        os.environ.get("ARCHIVIO_TESSDATA"),
        os.environ.get("EBOOKENGINE_TESSDATA"),
        str(APP_DIR / "tessdata"),
    ]
    for c in candidates:
        if c and Path(c).is_dir() and any(Path(c).glob("*.traineddata")):
            return Path(c)
    return None


def get_ocr_status() -> dict[str, Any]:
    tess_exe = find_tesseract_executable()
    tessdata = find_tessdata_dir()
    langs: list[str] = []
    if pytesseract and tess_exe:
        try:
            pytesseract.pytesseract.tesseract_cmd = tess_exe
            if tessdata:
                os.environ["TESSDATA_PREFIX"] = str(tessdata)
            langs = [l for l in pytesseract.get_languages(config="") if l != "osd"]
        except Exception:
            langs = []
    return {
        "pymupdf": pymupdf is not None,
        "python_docx": DocxDocument is not None,
        "pillow": Image is not None,
        "pytesseract": pytesseract is not None,
        "tesseract_exe": tess_exe or "",
        "tessdata_dir": str(tessdata) if tessdata else "",
        "languages": langs,
        "ocr_ready": bool(pytesseract and Image and tess_exe and langs),
    }


def clean_text(text: str) -> str:
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    text = re.sub(r"[ \t]+\n", "\n", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def ocr_pil_image(image: Any) -> str:
    if not pytesseract:
        raise RuntimeError("Modulo pytesseract non installato.")
    executable = find_tesseract_executable()
    if not executable:
        raise RuntimeError("Motore Tesseract OCR non trovato su Windows.")
    pytesseract.pytesseract.tesseract_cmd = executable
    tessdata = find_tessdata_dir()
    if tessdata:
        os.environ["TESSDATA_PREFIX"] = str(tessdata)
    langs = pytesseract.get_languages(config="")
    available = [code for code in ("ita", "eng") if code in langs]
    if not available:
        available = [code for code in langs if code != "osd"]
    if not available:
        raise RuntimeError("Nessun dato lingua Tesseract trovato (ita/eng).")
    return pytesseract.image_to_string(image, lang="+".join(available), config="--psm 3")


def extract_text_from_file(path: Path) -> tuple[str, int | None, bool, str]:
    ext = path.suffix.lower()
    if ext in IMAGE_EXTS:
        if not Image:
            raise RuntimeError("Pillow non installato.")
        with Image.open(path) as img:
            return clean_text(ocr_pil_image(img)), 1, True, "Testo estratto tramite OCR da immagine."
    if ext in PDF_EXTS:
        if not pymupdf:
            raise RuntimeError("PyMuPDF non installato. Impossibile leggere PDF.")
        pdf = pymupdf.open(path)
        try:
            pages: list[str] = []
            used_ocr = False
            ocr_failed = False
            for page in pdf:
                extracted = page.get_text("text", sort=True)
                if len(extracted.strip()) < 35 and page.get_images(full=True):
                    try:
                        if Image is None:
                            raise RuntimeError("Pillow non installato")
                        pix = page.get_pixmap(matrix=pymupdf.Matrix(2, 2), alpha=False)
                        extracted = ocr_pil_image(Image.open(io.BytesIO(pix.tobytes("png"))))
                        used_ocr = True
                    except Exception:
                        ocr_failed = True
                pages.append(extracted)
            note = "OCR applicato alle pagine scansionate." if used_ocr else "Testo estratto direttamente dal PDF digitale."
            if ocr_failed:
                note += " Alcune pagine immagine non hanno potuto usare OCR."
            return clean_text("\n\n".join(pages)), len(pdf), used_ocr, note
        finally:
            pdf.close()
    if ext in DOCX_EXTS:
        if not DocxDocument:
            raise RuntimeError("python-docx non installato.")
        doc = DocxDocument(path)
        parts = [p.text for p in doc.paragraphs if p.text.strip()]
        for table in doc.tables:
            for row in table.rows:
                parts.append(" | ".join(cell.text.strip() for cell in row.cells))
        return clean_text("\n\n".join(parts)), None, False, "Testo estratto dal documento Word (.docx)."
    if ext in TEXT_EXTS:
        raw = path.read_text(encoding="utf-8-sig", errors="replace")
        if ext == ".rtf":
            raw = re.sub(r"\\'[0-9a-fA-F]{2}|\\[a-zA-Z]+-?\d* ?|[{}]", " ", raw)
        return clean_text(raw), None, False, "Testo letto direttamente dal file."
    raise RuntimeError(f"Formato non supportato per l'estrazione automatica: {ext or '(nessuna estensione)'}")


# ---------------------------------------------------------------------------
# Filesystem Helpers
# ---------------------------------------------------------------------------

def preview_kind(ext: str) -> str:
    ext = ext.lower()
    if ext in PDF_EXTS:
        return "pdf"
    if ext in IMAGE_EXTS:
        return "image"
    if ext in DOCX_EXTS:
        return "docx"
    if ext in TEXT_EXTS:
        return "text"
    if ext in AUDIO_EXTS:
        return "audio"
    if ext in VIDEO_EXTS:
        return "video"
    return "unsupported"


def format_size(size: int) -> str:
    value = float(size)
    for unit in ("B", "KB", "MB", "GB"):
        if value < 1024 or unit == "GB":
            return f"{value:.0f} {unit}" if unit == "B" else f"{value:.1f} {unit}"
        value /= 1024
    return f"{size} B"


def resolve_binder_path(binder: sqlite3.Row, subpath: str = "") -> tuple[Path, Path]:
    raw_root = (binder["path"] or "").strip()
    if not raw_root:
        raise FileNotFoundError("Nessun percorso locale o di rete configurato per questo faldone.")
    root = Path(raw_root).expanduser().resolve()
    if not root.exists():
        raise FileNotFoundError(f"Il percorso non è al momento accessibile: {raw_root}")
    clean_sub = (subpath or "").replace("\\", "/").lstrip("/")
    target = (root / clean_sub).resolve() if clean_sub else root
    try:
        target.relative_to(root)
    except ValueError as exc:
        raise PermissionError("Percorso non consentito fuori dal faldone.") from exc
    return root, target


def open_with_os(target: str) -> None:
    if target.startswith(("http://", "https://")):
        webbrowser.open(target)
        return
    if sys.platform == "win32":
        os.startfile(target)  # type: ignore[attr-defined]
    elif sys.platform == "darwin":
        subprocess.Popen(["open", target])
    else:
        subprocess.Popen(["xdg-open", target])


@app.post("/api/open-recycle-bin")
def api_open_recycle_bin():
    if sys.platform != "win32":
        return jsonify(error="Il Cestino di Windows è disponibile solo su Windows."), 400
    try:
        subprocess.Popen(["explorer.exe", "shell:RecycleBinFolder"])
        return jsonify(ok=True)
    except OSError as exc:
        return jsonify(error=f"Impossibile aprire il Cestino: {exc}"), 500


def serialize_binder(row: sqlite3.Row) -> dict[str, Any]:
    data = dict(row)
    if data.get("archived"):
        data["zone"] = "archivio"
    raw_path = (data.get("path") or "").strip()
    if raw_path:
        try:
            p = Path(raw_path).expanduser()
            exists = p.exists() and p.is_dir()
            data["accessible"] = exists
            if exists:
                try:
                    data["item_count"] = sum(1 for _ in p.iterdir())
                except Exception:
                    data["item_count"] = None
            else:
                data["item_count"] = None
        except Exception:
            data["accessible"] = False
            data["item_count"] = None
    else:
        data["accessible"] = bool(data.get("cloud_url"))
        data["item_count"] = None
    return data


def serialize_tool(row: sqlite3.Row) -> dict[str, Any]:
    data = dict(row)
    target = (data.get("target_path") or "").strip()
    fallback = (data.get("fallback_path") or "").strip()
    if target.startswith(("http://", "https://")):
        data["available"] = True
        data["resolved_target"] = target
    elif target and Path(target).exists():
        data["available"] = True
        data["resolved_target"] = target
    elif fallback and Path(fallback).exists():
        data["available"] = True
        data["resolved_target"] = fallback
    else:
        data["available"] = False
        data["resolved_target"] = target
    return data


# ---------------------------------------------------------------------------
# Routes: Frontend & Bootstrap
# ---------------------------------------------------------------------------

@app.get("/")
def index():
    return send_from_directory(STATIC_DIR, "index.html")


@app.get("/api/bootstrap")
def api_bootstrap():
    with get_conn() as conn:
        binders = [serialize_binder(r) for r in conn.execute("SELECT * FROM binders ORDER BY zone, sort_order, name").fetchall()]
        tools = [serialize_tool(r) for r in conn.execute("SELECT * FROM tools ORDER BY sort_order, name").fetchall()]
        reminders = [dict(r) for r in conn.execute("SELECT * FROM reminders ORDER BY done ASC, pinned DESC, updated_at DESC").fetchall()]
        todos = [dict(r) for r in conn.execute("SELECT * FROM todos ORDER BY done ASC, due_date = '', due_date ASC, id DESC").fetchall()]
        ocr_docs = [
            dict(r)
            for r in conn.execute(
                "SELECT id, title, source_name, source_path, binder_id, page_count, used_ocr, notes, created_at, "
                "substr(extracted_text, 1, 280) AS snippet, length(extracted_text) AS char_count "
                "FROM ocr_docs ORDER BY created_at DESC LIMIT 60"
            ).fetchall()
        ]
    stats = {
        "scrivania": sum(1 for b in binders if b["zone"] == "scrivania"),
        "mobile": sum(1 for b in binders if b["zone"] == "mobile"),
        "scaffale": sum(1 for b in binders if b["zone"] == "scaffale"),
        "total_binders": len(binders),
        "active_reminders": sum(1 for r in reminders if not r["done"]),
        "total_reminders": len(reminders),
        "active_todos": sum(1 for t in todos if not t["done"]),
        "ocr_docs": len(ocr_docs),
        "tools": len(tools),
    }
    wall_photos: dict[str, str] = {}
    for slot in WALL_PHOTO_SLOTS:
        p = find_wall_photo(slot)
        if p:
            base = "/api/desk/photo" if slot == "desk" else f"/api/wall-photos/{slot}"
            wall_photos[slot] = f"{base}?v={int(p.stat().st_mtime)}"
    desk_photo_url = wall_photos.get("desk", "")
    return jsonify(
        {
            "binders": binders,
            "tools": tools,
            "reminders": reminders,
            "todos": todos,
            "ocr_docs": ocr_docs,
            "stats": stats,
            "ocr_status": get_ocr_status(),
            "has_desk_photo": bool(desk_photo_url),
            "desk_photo_url": desk_photo_url,
            "wall_photos": wall_photos,
        }
    )


# ---------------------------------------------------------------------------
# Routes: Desk Photo Frame & Windows Calculator
# ---------------------------------------------------------------------------

@app.get("/api/desk/photo")
def api_desk_photo_get():
    photo = find_desk_photo()
    if not photo:
        return jsonify({"error": "Nessuna foto personalizzata impostata."}), 404
    mime, _ = mimetypes.guess_type(str(photo))
    return send_file(photo, mimetype=mime or "application/octet-stream", as_attachment=False)


@app.post("/api/desk/photo")
def api_desk_photo_upload():
    f = request.files.get("photo") or request.files.get("file")
    if not f or not f.filename:
        return jsonify({"error": "Seleziona un'immagine valida."}), 400
    ext = Path(f.filename).suffix.lower()
    if ext not in DESK_PHOTO_EXTS:
        return jsonify({"error": "Formato immagine non supportato (usa PNG, JPG, WEBP, GIF o BMP)."}), 400
    USER_ASSETS_DIR.mkdir(parents=True, exist_ok=True)
    for old in USER_ASSETS_DIR.glob("desk_photo.*"):
        try:
            old.unlink()
        except Exception:
            pass
    dest = USER_ASSETS_DIR / f"desk_photo{ext}"
    f.save(str(dest))
    return jsonify({"ok": True, "url": f"/api/desk/photo?v={int(dest.stat().st_mtime)}"}), 201


@app.delete("/api/desk/photo")
def api_desk_photo_delete():
    removed = False
    if USER_ASSETS_DIR.is_dir():
        for old in USER_ASSETS_DIR.glob("desk_photo.*"):
            try:
                old.unlink()
                removed = True
            except Exception:
                pass
    return jsonify({"ok": True, "removed": removed})


@app.post("/api/tools/launch-calc")
def api_launch_calc():
    if sys.platform != "win32":
        return jsonify({"error": "La calcolatrice standard di Windows è disponibile solo su Windows."}), 400
    try:
        subprocess.Popen(["calc.exe"])
        return jsonify({"ok": True})
    except Exception as exc:
        return jsonify({"error": f"Impossibile aprire la calcolatrice: {exc}"}), 500


@app.post("/api/tools/open-url")
def api_open_url():
    data = request.get_json(force=True) or {}
    url = (data.get("url") or "").strip()
    if not url.startswith(("http://", "https://")):
        return jsonify({"error": "URL non valido."}), 400
    try:
        webbrowser.open(url)
        return jsonify({"ok": True})
    except Exception as exc:
        return jsonify({"error": f"Impossibile aprire il link: {exc}"}), 500


# ---------------------------------------------------------------------------
# Routes: Wall Photos (Right Wing Gallery)
# ---------------------------------------------------------------------------

@app.get("/api/wall-photos/<slot>")
def api_wall_photo_get(slot: str):
    if slot not in WALL_PHOTO_SLOTS:
        return jsonify({"error": "Slot non valido."}), 404
    photo = find_wall_photo(slot)
    if not photo:
        return jsonify({"error": "Nessuna foto impostata."}), 404
    mime, _ = mimetypes.guess_type(str(photo))
    return send_file(photo, mimetype=mime or "application/octet-stream", as_attachment=False)


@app.post("/api/wall-photos/<slot>")
def api_wall_photo_upload(slot: str):
    if slot not in WALL_PHOTO_SLOTS:
        return jsonify({"error": "Slot non valido."}), 404
    f = request.files.get("photo") or request.files.get("file")
    if not f or not f.filename:
        return jsonify({"error": "Seleziona un'immagine valida."}), 400
    ext = Path(f.filename).suffix.lower()
    if ext not in DESK_PHOTO_EXTS:
        return jsonify({"error": "Formato immagine non supportato (usa PNG, JPG, WEBP, GIF o BMP)."}), 400
    USER_ASSETS_DIR.mkdir(parents=True, exist_ok=True)
    prefix = "desk_photo" if slot == "desk" else f"wall_{slot}"
    for old in USER_ASSETS_DIR.glob(f"{prefix}.*"):
        try:
            old.unlink()
        except Exception:
            pass
    dest = USER_ASSETS_DIR / f"{prefix}{ext}"
    f.save(str(dest))
    base = "/api/desk/photo" if slot == "desk" else f"/api/wall-photos/{slot}"
    return jsonify({"ok": True, "slot": slot, "url": f"{base}?v={int(dest.stat().st_mtime)}"}), 201


@app.delete("/api/wall-photos/<slot>")
def api_wall_photo_delete(slot: str):
    if slot not in WALL_PHOTO_SLOTS:
        return jsonify({"error": "Slot non valido."}), 404
    removed = False
    prefix = "desk_photo" if slot == "desk" else f"wall_{slot}"
    if USER_ASSETS_DIR.is_dir():
        for old in USER_ASSETS_DIR.glob(f"{prefix}.*"):
            try:
                old.unlink()
                removed = True
            except Exception:
                pass
    return jsonify({"ok": True, "removed": removed})


# ---------------------------------------------------------------------------
# Routes: To-Do List (Left Wing)
# ---------------------------------------------------------------------------

@app.get("/api/todos")
def api_todos_list():
    with get_conn() as conn:
        rows = conn.execute("SELECT * FROM todos ORDER BY done ASC, due_date = '', due_date ASC, id DESC").fetchall()
    return jsonify([dict(r) for r in rows])


@app.post("/api/todos")
def api_todos_create():
    data = request.get_json(force=True) or {}
    text = (data.get("text") or "").strip()
    if not text:
        return jsonify({"error": "Inserisci il testo dell'attività."}), 400
    priority = (data.get("priority") or "media").lower()
    if priority not in {"bassa", "media", "alta"}:
        priority = "media"
    with get_conn() as conn:
        cur = conn.execute(
            "INSERT INTO todos (text, due_date, priority, done, created_at) VALUES (?, ?, ?, 0, ?)",
            (text, (data.get("due_date") or "").strip(), priority, now_iso()),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM todos WHERE id = ?", (cur.lastrowid,)).fetchone()
    return jsonify(dict(row)), 201


@app.put("/api/todos/<int:todo_id>")
def api_todos_update(todo_id: int):
    data = request.get_json(force=True) or {}
    with get_conn() as conn:
        existing = conn.execute("SELECT * FROM todos WHERE id = ?", (todo_id,)).fetchone()
        if not existing:
            return jsonify({"error": "Attività non trovata."}), 404
        priority = (data.get("priority") or existing["priority"]).lower()
        if priority not in {"bassa", "media", "alta"}:
            priority = existing["priority"]
        conn.execute(
            "UPDATE todos SET text = ?, due_date = ?, priority = ?, done = ? WHERE id = ?",
            (
                (data.get("text") if "text" in data else existing["text"]).strip(),
                (data.get("due_date") if "due_date" in data else existing["due_date"]).strip(),
                priority,
                int(bool(data["done"])) if "done" in data else existing["done"],
                todo_id,
            ),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM todos WHERE id = ?", (todo_id,)).fetchone()
    return jsonify(dict(row))


@app.delete("/api/todos/<int:todo_id>")
def api_todos_delete(todo_id: int):
    with get_conn() as conn:
        conn.execute("DELETE FROM todos WHERE id = ?", (todo_id,))
        conn.commit()
    return jsonify({"ok": True})


# ---------------------------------------------------------------------------
# Routes: Global Search
# ---------------------------------------------------------------------------

@app.get("/api/search")
def api_search():
    query = (request.args.get("q") or "").strip()
    if not query:
        return jsonify({"binders": [], "reminders": [], "ocr_docs": [], "tools": [], "files": []})
    q_like = f"%{query}%"
    q_low = query.lower()

    with get_conn() as conn:
        binders = [
            serialize_binder(r)
            for r in conn.execute(
                "SELECT * FROM binders WHERE name LIKE ? OR label LIKE ? OR description LIKE ? OR path LIKE ? OR cloud_provider LIKE ? ORDER BY name LIMIT 25",
                (q_like, q_like, q_like, q_like, q_like),
            ).fetchall()
        ]
        reminders = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM reminders WHERE title LIKE ? OR content LIKE ? OR tags LIKE ? OR source_file LIKE ? ORDER BY pinned DESC, updated_at DESC LIMIT 30",
                (q_like, q_like, q_like, q_like),
            ).fetchall()
        ]
        ocr_docs = [
            dict(r)
            for r in conn.execute(
                "SELECT id, title, source_name, binder_id, page_count, used_ocr, created_at, "
                "substr(extracted_text, 1, 240) AS snippet "
                "FROM ocr_docs WHERE title LIKE ? OR extracted_text LIKE ? OR source_name LIKE ? OR notes LIKE ? ORDER BY created_at DESC LIMIT 25",
                (q_like, q_like, q_like, q_like),
            ).fetchall()
        ]
        tools = [
            serialize_tool(r)
            for r in conn.execute(
                "SELECT * FROM tools WHERE name LIKE ? OR subtitle LIKE ? OR description LIKE ? ORDER BY sort_order LIMIT 20",
                (q_like, q_like, q_like),
            ).fetchall()
        ]
        all_binders = conn.execute("SELECT * FROM binders WHERE path != ''").fetchall()

    # Fast filename scan across accessible binders (capped to keep search snappy)
    files: list[dict[str, Any]] = []
    max_files = 40
    max_visited_per_binder = 800
    for b in all_binders:
        if len(files) >= max_files:
            break
        try:
            root = Path(b["path"]).expanduser().resolve()
            if not root.exists() or not root.is_dir():
                continue
        except Exception:
            continue
        visited = 0
        for dirpath, dirnames, filenames in os.walk(root):
            # skip hidden/system heavy folders
            dirnames[:] = [d for d in dirnames if not d.startswith(".") and d.lower() not in {"__pycache__", "node_modules", ".venv"}]
            for fname in filenames:
                visited += 1
                if visited > max_visited_per_binder:
                    break
                if q_low in fname.lower():
                    full = Path(dirpath) / fname
                    try:
                        rel = str(full.relative_to(root)).replace("\\", "/")
                        st = full.stat()
                        files.append(
                            {
                                "binder_id": b["id"],
                                "binder_name": b["name"],
                                "binder_zone": b["zone"],
                                "binder_color": b["color"],
                                "name": fname,
                                "subpath": rel,
                                "size_label": format_size(st.st_size),
                                "preview_type": preview_kind(full.suffix),
                            }
                        )
                    except Exception:
                        continue
                    if len(files) >= max_files:
                        break
            if visited > max_visited_per_binder or len(files) >= max_files:
                break

    return jsonify(
        {
            "query": query,
            "binders": binders,
            "reminders": reminders,
            "ocr_docs": ocr_docs,
            "tools": tools,
            "files": files,
        }
    )


# ---------------------------------------------------------------------------
# Routes: Binders (Faldoni)
# ---------------------------------------------------------------------------

@app.get("/api/binders")
def api_binders_list():
    with get_conn() as conn:
        rows = conn.execute("SELECT * FROM binders ORDER BY zone, sort_order, name").fetchall()
    return jsonify([serialize_binder(r) for r in rows])


@app.post("/api/binders")
def api_binders_create():
    data = request.get_json(force=True) or {}
    name = (data.get("name") or "").strip()
    if not name:
        return jsonify({"error": "Il nome del faldone è obbligatorio."}), 400
    zone = (data.get("zone") or "scaffale").strip().lower()
    if zone not in ALLOWED_ZONES:
        zone = "scaffale"
    loc_type = (data.get("location_type") or "local").strip().lower()
    if loc_type not in ALLOWED_LOCATION_TYPES:
        loc_type = "local"
    ts = now_iso()
    with get_conn() as conn:
        cur = conn.execute(
            """
            INSERT INTO binders
                (name, zone, location_type, path, cloud_provider, cloud_url, color, label, icon, description, sort_order, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                name,
                "scaffale" if zone == "archivio" else zone,
                loc_type,
                (data.get("path") or "").strip(),
                (data.get("cloud_provider") or "").strip(),
                (data.get("cloud_url") or "").strip(),
                (data.get("color") or "#7b3f2a").strip(),
                (data.get("label") or "").strip()[:18],
                (data.get("icon") or "folder").strip(),
                (data.get("description") or "").strip(),
                int(data.get("sort_order") or 0),
                ts,
                ts,
            ),
        )
        if zone == "archivio":
            conn.execute("UPDATE binders SET archived=1 WHERE id=?", (cur.lastrowid,))
        conn.commit()
        row = conn.execute("SELECT * FROM binders WHERE id = ?", (cur.lastrowid,)).fetchone()
    return jsonify(serialize_binder(row)), 201


@app.put("/api/binders/<int:binder_id>")
def api_binders_update(binder_id: int):
    data = request.get_json(force=True) or {}
    with get_conn() as conn:
        existing = conn.execute("SELECT * FROM binders WHERE id = ?", (binder_id,)).fetchone()
        if not existing:
            return jsonify({"error": "Faldone non trovato."}), 404
        current_zone = "archivio" if existing["archived"] else existing["zone"]
        zone = (data.get("zone") or current_zone).strip().lower()
        if zone not in ALLOWED_ZONES:
            zone = current_zone
        loc_type = (data.get("location_type") or existing["location_type"]).strip().lower()
        if loc_type not in ALLOWED_LOCATION_TYPES:
            loc_type = existing["location_type"]
        conn.execute(
            """
            UPDATE binders
               SET name = ?, zone = ?, archived = ?, location_type = ?, path = ?, cloud_provider = ?, cloud_url = ?,
                   color = ?, label = ?, icon = ?, description = ?, updated_at = ?
             WHERE id = ?
            """,
            (
                (data.get("name") or existing["name"]).strip(),
                "scaffale" if zone == "archivio" else zone,
                int(zone == "archivio"),
                loc_type,
                (data.get("path") if "path" in data else existing["path"]).strip(),
                (data.get("cloud_provider") if "cloud_provider" in data else existing["cloud_provider"]).strip(),
                (data.get("cloud_url") if "cloud_url" in data else existing["cloud_url"]).strip(),
                (data.get("color") or existing["color"]).strip(),
                (data.get("label") if "label" in data else existing["label"]).strip()[:18],
                (data.get("icon") or existing["icon"]).strip(),
                (data.get("description") if "description" in data else existing["description"]).strip(),
                now_iso(),
                binder_id,
            ),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM binders WHERE id = ?", (binder_id,)).fetchone()
    return jsonify(serialize_binder(row))


def binder_delete_folder(conn: sqlite3.Connection, binder: sqlite3.Row) -> Path:
    """Return the local folder explicitly associated with this binder."""
    raw = (binder["path"] or "").strip()
    if binder["location_type"] != "local" or not raw or raw.startswith(("\\\\", "//")):
        raise ValueError("La cancellazione fisica è disponibile solo per cartelle locali.")
    source = Path(raw).expanduser()
    if not source.is_absolute() or source.is_symlink():
        raise ValueError("Seleziona una cartella locale assoluta che non sia un collegamento.")
    folder = source.resolve()
    protected = (APP_DIR.resolve(), Path.home().resolve())
    if (folder == Path(folder.anchor) or APP_DIR.resolve() in folder.parents
            or any(folder == p or folder in p.parents for p in protected)):
        raise ValueError("Questa cartella contiene dati dell’app o dell’utente e non può essere eliminata.")
    if not folder.is_dir():
        raise ValueError("La cartella locale non è disponibile.")
    for other in conn.execute("SELECT id, path FROM binders WHERE id != ? AND path != ''", (binder["id"],)):
        try:
            path = Path(other["path"]).expanduser().resolve()
        except (OSError, ValueError):
            continue
        if folder == path or folder in path.parents or path in folder.parents:
            raise ValueError("La cartella è condivisa o sovrapposta a un altro faldone.")
    return folder


@app.get("/api/binders/<int:binder_id>/delete-info")
def api_binder_delete_info(binder_id: int):
    with get_conn() as conn:
        binder = conn.execute("SELECT * FROM binders WHERE id=?", (binder_id,)).fetchone()
        if not binder:
            return jsonify(error="Faldone non trovato."), 404
        counts = {
            "reminders": conn.execute("SELECT COUNT(*) FROM reminders WHERE binder_id=?", (binder_id,)).fetchone()[0],
            "ocr": conn.execute("SELECT COUNT(*) FROM ocr_docs WHERE binder_id=?", (binder_id,)).fetchone()[0],
        }
        try:
            folder = str(binder_delete_folder(conn, binder))
            reason = ""
        except (ValueError, OSError) as exc:
            folder, reason = "", str(exc)
        return jsonify(name=binder["name"], folder=folder, physical_unavailable=reason, **counts)


@app.delete("/api/binders/<int:binder_id>")
def api_binders_delete(binder_id: int):
    data = request.get_json(silent=True) or {}
    with get_conn() as conn:
        binder = conn.execute("SELECT * FROM binders WHERE id=?", (binder_id,)).fetchone()
        if not binder:
            return jsonify(error="Faldone non trovato."), 404
        if data.get("delete_files") is True:
            try:
                folder = binder_delete_folder(conn, binder)
                if data.get("confirm_name") != binder["name"]:
                    return jsonify(error="Conferma il nome del faldone."), 400
                shutil.rmtree(folder)
            except (ValueError, OSError) as exc:
                return jsonify(error=f"Eliminazione fisica non completata. Alcuni file potrebbero essere stati rimossi. {exc}"), 400
        if data.get("delete_related") is True:
            conn.execute("DELETE FROM reminders WHERE binder_id=?", (binder_id,))
            conn.execute("DELETE FROM ocr_docs WHERE binder_id=?", (binder_id,))
        conn.execute("DELETE FROM binders WHERE id=?", (binder_id,))
    return jsonify(ok=True)


# ---------------------------------------------------------------------------
# Routes: Binder File Browser & Previews
# ---------------------------------------------------------------------------

@app.get("/api/binders/<int:binder_id>/files")
def api_binder_files(binder_id: int):
    subpath = request.args.get("subpath") or ""
    sort_by = request.args.get("sort") or "name"
    with get_conn() as conn:
        binder = conn.execute("SELECT * FROM binders WHERE id = ?", (binder_id,)).fetchone()
    if not binder:
        return jsonify({"error": "Faldone non trovato."}), 404

    if not (binder["path"] or "").strip():
        return jsonify(
            {
                "binder": serialize_binder(binder),
                "subpath": "",
                "items": [],
                "cloud_only": True,
            }
        )

    try:
        root, target = resolve_binder_path(binder, subpath)
        if not target.is_dir():
            return jsonify({"error": "La destinazione selezionata non è una cartella."}), 400
        entries: list[dict[str, Any]] = []
        for entry in os.scandir(target):
            try:
                is_dir = entry.is_dir()
                st = entry.stat()
                rel = str(Path(entry.path).resolve().relative_to(root)).replace("\\", "/")
                ext = "" if is_dir else Path(entry.name).suffix.lower()
                entries.append(
                    {
                        "name": entry.name,
                        "subpath": rel,
                        "is_dir": is_dir,
                        "ext": ext,
                        "size": 0 if is_dir else st.st_size,
                        "size_label": "Cartella" if is_dir else format_size(st.st_size),
                        "modified": dt.datetime.fromtimestamp(st.st_mtime).strftime("%Y-%m-%d %H:%M"),
                        "preview_type": "folder" if is_dir else preview_kind(ext),
                    }
                )
            except Exception:
                continue

        if sort_by == "date":
            entries.sort(key=lambda x: (not x["is_dir"], x["modified"]), reverse=False)
            entries.sort(key=lambda x: (not x["is_dir"], "" if x["is_dir"] else x["modified"]), reverse=False)
            entries.sort(key=lambda x: (not x["is_dir"], -dt.datetime.strptime(x["modified"], "%Y-%m-%d %H:%M").timestamp()))
        elif sort_by == "size":
            entries.sort(key=lambda x: (not x["is_dir"], -x["size"], x["name"].lower()))
        else:
            entries.sort(key=lambda x: (not x["is_dir"], x["name"].lower()))

        clean_sub = str(target.relative_to(root)).replace("\\", "/") if target != root else ""
        return jsonify(
            {
                "binder": serialize_binder(binder),
                "root_path": str(root),
                "subpath": clean_sub,
                "items": entries,
                "cloud_only": False,
            }
        )
    except PermissionError as exc:
        return jsonify({"error": str(exc)}), 403
    except FileNotFoundError as exc:
        return jsonify({"error": str(exc)}), 404
    except Exception as exc:
        return jsonify({"error": f"Errore durante la lettura della cartella: {exc}"}), 500


@app.get("/api/binders/<int:binder_id>/file/raw")
def api_binder_file_raw(binder_id: int):
    subpath = request.args.get("subpath") or ""
    with get_conn() as conn:
        binder = conn.execute("SELECT * FROM binders WHERE id = ?", (binder_id,)).fetchone()
    if not binder:
        return jsonify({"error": "Faldone non trovato."}), 404
    try:
        _, target = resolve_binder_path(binder, subpath)
        if not target.is_file():
            return jsonify({"error": "File non trovato."}), 404
        mime, _ = mimetypes.guess_type(str(target))
        return send_file(target, mimetype=mime or "application/octet-stream", as_attachment=False)
    except PermissionError as exc:
        return jsonify({"error": str(exc)}), 403
    except FileNotFoundError as exc:
        return jsonify({"error": str(exc)}), 404


@app.get("/api/binders/<int:binder_id>/file/preview")
def api_binder_file_preview(binder_id: int):
    subpath = request.args.get("subpath") or ""
    with get_conn() as conn:
        binder = conn.execute("SELECT * FROM binders WHERE id = ?", (binder_id,)).fetchone()
    if not binder:
        return jsonify({"error": "Faldone non trovato."}), 404
    try:
        _, target = resolve_binder_path(binder, subpath)
        if not target.is_file():
            return jsonify({"error": "File non trovato."}), 404
        ext = target.suffix.lower()
        kind = preview_kind(ext)
        st = target.stat()
        base = {
            "name": target.name,
            "subpath": subpath,
            "ext": ext,
            "size_label": format_size(st.st_size),
            "modified": dt.datetime.fromtimestamp(st.st_mtime).strftime("%Y-%m-%d %H:%M"),
            "preview_type": kind,
            "raw_url": f"/api/binders/{binder_id}/file/raw?subpath={subpath}",
        }
        if kind == "text":
            raw = target.read_text(encoding="utf-8-sig", errors="replace")
            truncated = len(raw) > 250_000
            if truncated:
                raw = raw[:250_000] + "\n\n... [contenuto troncato per l'anteprima] ..."
            base["text"] = raw
            base["truncated"] = truncated
        elif kind == "docx":
            if DocxDocument is None:
                base["preview_type"] = "unsupported"
                base["message"] = "Installa python-docx per abilitare l'anteprima dei file Word."
            else:
                doc = DocxDocument(target)
                blocks: list[dict[str, Any]] = []
                for p in doc.paragraphs[:400]:
                    t = p.text.strip()
                    if not t:
                        continue
                    style_name = (p.style.name if p.style else "").lower()
                    tag = "p"
                    if "heading 1" in style_name or style_name == "title":
                        tag = "h1"
                    elif "heading 2" in style_name:
                        tag = "h2"
                    elif "heading 3" in style_name:
                        tag = "h3"
                    blocks.append({"type": tag, "text": t})
                tables: list[list[list[str]]] = []
                for tbl in doc.tables[:12]:
                    tables.append([[cell.text.strip() for cell in row.cells] for row in tbl.rows[:40]])
                base["blocks"] = blocks
                base["tables"] = tables
        return jsonify(base)
    except PermissionError as exc:
        return jsonify({"error": str(exc)}), 403
    except FileNotFoundError as exc:
        return jsonify({"error": str(exc)}), 404
    except Exception as exc:
        return jsonify({"error": f"Errore anteprima: {exc}"}), 500


@app.post("/api/binders/<int:binder_id>/open-folder")
def api_binder_open_folder(binder_id: int):
    data = request.get_json(silent=True) or {}
    subpath = data.get("subpath") or ""
    with get_conn() as conn:
        binder = conn.execute("SELECT * FROM binders WHERE id = ?", (binder_id,)).fetchone()
    if not binder:
        return jsonify({"error": "Faldone non trovato."}), 404
    if not (binder["path"] or "").strip():
        if binder["cloud_url"]:
            open_with_os(binder["cloud_url"])
            return jsonify({"ok": True, "opened": binder["cloud_url"]})
        return jsonify({"error": "Nessun percorso o URL cloud configurato."}), 400
    try:
        _, target = resolve_binder_path(binder, subpath)
        open_with_os(str(target))
        return jsonify({"ok": True, "opened": str(target)})
    except Exception as exc:
        return jsonify({"error": str(exc)}), 400


@app.post("/api/binders/<int:binder_id>/open-file")
def api_binder_open_file(binder_id: int):
    data = request.get_json(force=True) or {}
    subpath = data.get("subpath") or ""
    with get_conn() as conn:
        binder = conn.execute("SELECT * FROM binders WHERE id = ?", (binder_id,)).fetchone()
    if not binder:
        return jsonify({"error": "Faldone non trovato."}), 404
    try:
        _, target = resolve_binder_path(binder, subpath)
        if not target.exists():
            return jsonify({"error": "File non trovato."}), 404
        open_with_os(str(target))
        return jsonify({"ok": True, "opened": str(target)})
    except Exception as exc:
        return jsonify({"error": str(exc)}), 400


@app.post("/api/binders/<int:binder_id>/reveal-file")
def api_binder_reveal_file(binder_id: int):
    data = request.get_json(force=True) or {}
    subpath = data.get("subpath") or ""
    with get_conn() as conn:
        binder = conn.execute("SELECT * FROM binders WHERE id = ?", (binder_id,)).fetchone()
    if not binder:
        return jsonify({"error": "Faldone non trovato."}), 404
    try:
        _, target = resolve_binder_path(binder, subpath)
        if sys.platform == "win32":
            subprocess.Popen(["explorer", f"/select,{target}"])
        else:
            open_with_os(str(target.parent))
        return jsonify({"ok": True})
    except Exception as exc:
        return jsonify({"error": str(exc)}), 400


@app.post("/api/binders/<int:binder_id>/upload")
def api_binder_upload(binder_id: int):
    """Upload single/multiple files or entire folder trees into a binder (safe non-overwriting)."""
    subpath = (request.form.get("subpath") or "").strip()
    files = request.files.getlist("files") or request.files.getlist("file")
    rel_paths = request.form.getlist("relative_paths")
    if not files:
        return jsonify({"error": "Nessun file selezionato."}), 400
    with get_conn() as conn:
        binder = conn.execute("SELECT * FROM binders WHERE id = ?", (binder_id,)).fetchone()
    if not binder:
        return jsonify({"error": "Faldone non trovato."}), 404
    try:
        root, target_dir = resolve_binder_path(binder, subpath)
        if not target_dir.is_dir():
            return jsonify({"error": "La destinazione selezionata non è una cartella."}), 400
        saved: list[dict[str, Any]] = []
        for idx, f in enumerate(files):
            rel_hint = rel_paths[idx] if idx < len(rel_paths) else ""
            if rel_hint:
                # Preserve relative folder structure safely
                clean_parts = [
                    re.sub(r'[<>:"/\\|?*]+', "_", part.strip())
                    for part in rel_hint.replace("\\", "/").split("/")
                    if part.strip() and part.strip() not in {".", ".."}
                ]
                if not clean_parts:
                    continue
                dest = (target_dir.joinpath(*clean_parts)).resolve()
                try:
                    dest.relative_to(root)
                except ValueError:
                    continue
                dest.parent.mkdir(parents=True, exist_ok=True)
            else:
                raw_name = Path(f.filename or "").name.strip()
                if not raw_name:
                    continue
                safe_name = re.sub(r'[<>:"/\\|?*]+', "_", raw_name)
                dest = target_dir / safe_name

            counter = 1
            base_stem = dest.stem
            base_suffix = dest.suffix
            while dest.exists():
                dest = dest.with_name(f"{base_stem} ({counter}){base_suffix}")
                counter += 1
            f.save(str(dest))
            rel = str(dest.resolve().relative_to(root)).replace("\\", "/")
            saved.append({"name": dest.name, "subpath": rel, "size_label": format_size(dest.stat().st_size)})
        return jsonify({"ok": True, "saved": saved, "binder_id": binder_id}), 201
    except Exception as exc:
        return jsonify({"error": f"Errore durante il caricamento: {exc}"}), 400


@app.post("/api/binders/<int:binder_id>/rename-item")
def api_binder_rename_item(binder_id: int):
    data = request.get_json(force=True) or {}
    subpath = (data.get("subpath") or "").strip()
    new_name = (data.get("new_name") or "").strip()
    if not subpath or not new_name:
        return jsonify({"error": "Percorso e nuovo nome sono obbligatori."}), 400
    safe_name = re.sub(r'[<>:"/\\|?*]+', "_", new_name).strip(" .")
    if not safe_name or safe_name in {".", ".."}:
        return jsonify({"error": "Nome non valido."}), 400
    with get_conn() as conn:
        binder = conn.execute("SELECT * FROM binders WHERE id = ?", (binder_id,)).fetchone()
    if not binder:
        return jsonify({"error": "Faldone non trovato."}), 404
    try:
        root, target = resolve_binder_path(binder, subpath)
        if target == root:
            return jsonify({"error": "Impossibile rinominare la cartella radice del faldone."}), 400
        if not target.exists():
            return jsonify({"error": "Elemento non trovato."}), 404
        dest = (target.parent / safe_name).resolve()
        dest.relative_to(root)
        if dest.exists():
            return jsonify({"error": f"Esiste già un elemento chiamato \"{safe_name}\"."}), 409
        target.rename(dest)
        rel = str(dest.relative_to(root)).replace("\\", "/")
        return jsonify({"ok": True, "new_subpath": rel, "new_name": dest.name})
    except Exception as exc:
        return jsonify({"error": f"Errore durante la rinomina: {exc}"}), 400


@app.post("/api/binders/<int:binder_id>/delete-item")
def api_binder_delete_item(binder_id: int):
    data = request.get_json(force=True) or {}
    subpath = (data.get("subpath") or "").strip()
    if not subpath:
        return jsonify({"error": "Percorso obbligatorio."}), 400
    with get_conn() as conn:
        binder = conn.execute("SELECT * FROM binders WHERE id = ?", (binder_id,)).fetchone()
    if not binder:
        return jsonify({"error": "Faldone non trovato."}), 404
    try:
        root, target = resolve_binder_path(binder, subpath)
        if target == root:
            return jsonify({"error": "Impossibile eliminare la cartella radice del faldone."}), 400
        if not target.exists():
            return jsonify({"error": "Elemento non trovato."}), 404
        if target.is_dir():
            shutil.rmtree(target)
        else:
            target.unlink()
        return jsonify({"ok": True})
    except Exception as exc:
        return jsonify({"error": f"Errore durante l'eliminazione: {exc}"}), 400


@app.post("/api/browse-folder")
def api_browse_folder():
    """Open native Windows folder picker dialog safely in a helper subprocess."""
    try:
        command = [sys.executable]
        if not getattr(sys, "frozen", False):
            command.append(str(Path(__file__).resolve()))
        with tempfile.TemporaryDirectory() as directory:
            result_path = Path(directory) / "selection.json"
            proc = subprocess.run(
                command + ["--pick-folder", str(result_path)],
                capture_output=True, timeout=120, check=False,
                creationflags=subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0,
            )
            if proc.returncode or not result_path.is_file():
                raise RuntimeError("Il selettore non ha restituito un risultato.")
            result = json.loads(result_path.read_text(encoding="utf-8"))
        if "error" in result:
            raise RuntimeError(result["error"])
        return jsonify({"path": result.get("path", "")})
    except Exception as exc:
        return jsonify({"error": f"Impossibile aprire il selettore cartelle: {exc}"}), 500


# ---------------------------------------------------------------------------
@app.post("/api/code-generator")
def api_code_generator():
    data = request.get_json(silent=True) or {}
    kind = data.get("type")
    value = data.get("value")
    if not isinstance(value, str) or not value.strip() or len(value) > 2000:
        return jsonify({"error": "Inserisci un contenuto da 1 a 2000 caratteri."}), 400
    try:
        output = io.BytesIO()
        if kind == "qr":
            import qrcode
            image = qrcode.make(value)
            image.save(output, format="PNG")
        elif kind in {"code128", "ean13"}:
            import barcode
            from barcode.writer import ImageWriter
            if kind == "code128" and not all(32 <= ord(c) <= 126 for c in value):
                raise ValueError("Code 128 richiede caratteri ASCII stampabili.")
            if kind == "code128" and len(value) > 80:
                raise ValueError("Code 128 supporta fino a 80 caratteri in questo generatore.")
            if kind == "ean13" and (not value.isascii() or not value.isdigit() or len(value) not in (12, 13)):
                raise ValueError("EAN-13 richiede 12 o 13 cifre.")
            code = barcode.get(kind, value, writer=ImageWriter())
            if kind == "ean13" and len(value) == 13 and code.get_fullcode() != value:
                raise ValueError("La cifra di controllo EAN-13 non è valida.")
            code.write(output, options={"module_width": 0.35, "module_height": 18, "quiet_zone": 6})
        else:
            return jsonify({"error": "Tipo di codice non valido."}), 400
        output.seek(0)
        return send_file(output, mimetype="image/png")
    except Exception as exc:
        return jsonify({"error": str(exc)}), 400


# Routes: OCR & Conversion
# ---------------------------------------------------------------------------

@app.get("/api/ocr/status")
def api_ocr_status():
    return jsonify(get_ocr_status())


@app.post("/api/ocr/extract")
def api_ocr_extract():
    # Case 1: Uploaded file via multipart/form-data
    if "file" in request.files and request.files["file"].filename:
        f = request.files["file"]
        suffix = Path(f.filename).suffix.lower()
        with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as tmp:
            f.save(tmp.name)
            tmp_path = Path(tmp.name)
        try:
            text, page_count, used_ocr, note = extract_text_from_file(tmp_path)
            return jsonify(
                {
                    "title": Path(f.filename).stem,
                    "source_name": f.filename,
                    "source_path": "",
                    "binder_id": None,
                    "text": text,
                    "page_count": page_count,
                    "used_ocr": used_ocr,
                    "note": note,
                    "char_count": len(text),
                }
            )
        except Exception as exc:
            return jsonify({"error": str(exc)}), 400
        finally:
            try:
                tmp_path.unlink(missing_ok=True)
            except Exception:
                pass

    # Case 2: Existing file inside a binder
    data = request.get_json(silent=True) or {}
    binder_id = data.get("binder_id")
    subpath = data.get("subpath") or ""
    if not binder_id or not subpath:
        return jsonify({"error": "Seleziona un file da caricare o da un faldone."}), 400
    with get_conn() as conn:
        binder = conn.execute("SELECT * FROM binders WHERE id = ?", (int(binder_id),)).fetchone()
    if not binder:
        return jsonify({"error": "Faldone non trovato."}), 404
    try:
        _, target = resolve_binder_path(binder, subpath)
        if not target.is_file():
            return jsonify({"error": "File non trovato."}), 404
        text, page_count, used_ocr, note = extract_text_from_file(target)
        return jsonify(
            {
                "title": target.stem,
                "source_name": target.name,
                "source_path": str(target),
                "binder_id": int(binder_id),
                "text": text,
                "page_count": page_count,
                "used_ocr": used_ocr,
                "note": note,
                "char_count": len(text),
            }
        )
    except Exception as exc:
        return jsonify({"error": str(exc)}), 400


@app.post("/api/ocr/save-note")
def api_ocr_save_note():
    data = request.get_json(force=True) or {}
    title = (data.get("title") or "Documento estratto").strip()
    text = (data.get("text") or "").strip()
    if not text:
        return jsonify({"error": "Nessun testo da salvare."}), 400
    binder_id = data.get("binder_id")
    source_name = (data.get("source_name") or "").strip()
    source_path = (data.get("source_path") or "").strip()
    page_count = data.get("page_count")
    used_ocr = 1 if data.get("used_ocr") else 0
    notes = (data.get("notes") or "").strip()
    create_reminder = bool(data.get("create_reminder"))
    tags = (data.get("tags") or "ocr, estratto").strip()
    ts = now_iso()

    with get_conn() as conn:
        cur = conn.execute(
            """
            INSERT INTO ocr_docs
                (title, source_name, source_path, binder_id, extracted_text, page_count, used_ocr, notes, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (title, source_name, source_path, binder_id, text, page_count, used_ocr, notes, ts),
        )
        ocr_id = cur.lastrowid
        reminder_id = None
        if create_reminder:
            snippet = text[:2000] + ("\n\n..." if len(text) > 2000 else "")
            rcur = conn.execute(
                """
                INSERT INTO reminders
                    (title, content, tags, priority, due_date, pinned, done, binder_id, source_file, created_at, updated_at)
                VALUES (?, ?, ?, 'media', '', 0, 0, ?, ?, ?, ?)
                """,
                (title, snippet, tags, binder_id, source_name, ts, ts),
            )
            reminder_id = rcur.lastrowid
        conn.commit()
    return jsonify({"ok": True, "ocr_id": ocr_id, "reminder_id": reminder_id}), 201


@app.post("/api/ocr/export-file")
def api_ocr_export_file():
    data = request.get_json(force=True) or {}
    title = re.sub(r'[<>:"/\\|?*]+', "_", (data.get("title") or "estratto").strip()) or "estratto"
    text = data.get("text") or ""
    fmt = (data.get("format") or "txt").lower()
    if fmt == "docx" and DocxDocument is not None:
        buf = io.BytesIO()
        doc = DocxDocument()
        doc.add_heading(title, level=1)
        for block in text.split("\n\n"):
            if block.strip():
                doc.add_paragraph(block.strip())
        doc.save(buf)
        buf.seek(0)
        return send_file(
            buf,
            as_attachment=True,
            download_name=f"{title}.docx",
            mimetype="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        )
    ext = "md" if fmt == "md" else "txt"
    payload = f"# {title}\n\n{text}" if ext == "md" else text
    buf = io.BytesIO(payload.encode("utf-8"))
    return send_file(buf, as_attachment=True, download_name=f"{title}.{ext}", mimetype="text/plain; charset=utf-8")


@app.get("/api/ocr/docs")
def api_ocr_docs():
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT id, title, source_name, source_path, binder_id, page_count, used_ocr, notes, created_at, "
            "substr(extracted_text, 1, 280) AS snippet, length(extracted_text) AS char_count "
            "FROM ocr_docs ORDER BY created_at DESC"
        ).fetchall()
    return jsonify([dict(r) for r in rows])


@app.get("/api/ocr/docs/<int:doc_id>")
def api_ocr_doc_detail(doc_id: int):
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM ocr_docs WHERE id = ?", (doc_id,)).fetchone()
    if not row:
        return jsonify({"error": "Documento OCR non trovato."}), 404
    return jsonify(dict(row))


@app.delete("/api/ocr/docs/<int:doc_id>")
def api_ocr_doc_delete(doc_id: int):
    with get_conn() as conn:
        conn.execute("DELETE FROM ocr_docs WHERE id = ?", (doc_id,))
        conn.commit()
    return jsonify({"ok": True})


# ---------------------------------------------------------------------------
# Routes: Reminders (Promemoria Digitali in SQLite)
# ---------------------------------------------------------------------------

@app.get("/api/reminders")
def api_reminders_list():
    with get_conn() as conn:
        rows = conn.execute("SELECT * FROM reminders ORDER BY done ASC, pinned DESC, updated_at DESC").fetchall()
    return jsonify([dict(r) for r in rows])


@app.post("/api/reminders")
def api_reminders_create():
    data = request.get_json(force=True) or {}
    title = (data.get("title") or "").strip()
    if not title:
        return jsonify({"error": "Il titolo del promemoria è obbligatorio."}), 400
    priority = (data.get("priority") or "media").lower()
    if priority not in {"bassa", "media", "alta"}:
        priority = "media"
    ts = now_iso()
    with get_conn() as conn:
        cur = conn.execute(
            """
            INSERT INTO reminders
                (title, content, tags, priority, due_date, pinned, done, binder_id, source_file, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                title,
                (data.get("content") or "").strip(),
                (data.get("tags") or "").strip(),
                priority,
                (data.get("due_date") or "").strip(),
                1 if data.get("pinned") else 0,
                1 if data.get("done") else 0,
                data.get("binder_id") or None,
                (data.get("source_file") or "").strip(),
                ts,
                ts,
            ),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM reminders WHERE id = ?", (cur.lastrowid,)).fetchone()
    return jsonify(dict(row)), 201


@app.put("/api/reminders/<int:reminder_id>")
def api_reminders_update(reminder_id: int):
    data = request.get_json(force=True) or {}
    with get_conn() as conn:
        existing = conn.execute("SELECT * FROM reminders WHERE id = ?", (reminder_id,)).fetchone()
        if not existing:
            return jsonify({"error": "Promemoria non trovato."}), 404
        priority = (data.get("priority") or existing["priority"]).lower()
        if priority not in {"bassa", "media", "alta"}:
            priority = existing["priority"]
        conn.execute(
            """
            UPDATE reminders
               SET title = ?, content = ?, tags = ?, priority = ?, due_date = ?,
                   pinned = ?, done = ?, updated_at = ?
             WHERE id = ?
            """,
            (
                (data.get("title") if "title" in data else existing["title"]).strip(),
                (data.get("content") if "content" in data else existing["content"]).strip(),
                (data.get("tags") if "tags" in data else existing["tags"]).strip(),
                priority,
                (data.get("due_date") if "due_date" in data else existing["due_date"]).strip(),
                int(bool(data["pinned"])) if "pinned" in data else existing["pinned"],
                int(bool(data["done"])) if "done" in data else existing["done"],
                now_iso(),
                reminder_id,
            ),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM reminders WHERE id = ?", (reminder_id,)).fetchone()
    return jsonify(dict(row))


@app.delete("/api/reminders/<int:reminder_id>")
def api_reminders_delete(reminder_id: int):
    with get_conn() as conn:
        conn.execute("DELETE FROM reminders WHERE id = ?", (reminder_id,))
        conn.commit()
    return jsonify({"ok": True})


# ---------------------------------------------------------------------------
# Routes: External Tools (Programmi Collegati)
# ---------------------------------------------------------------------------

@app.get("/api/tools")
def api_tools_list():
    with get_conn() as conn:
        rows = conn.execute("SELECT * FROM tools ORDER BY sort_order, name").fetchall()
    return jsonify([serialize_tool(r) for r in rows])


@app.post("/api/tools")
def api_tools_create():
    data = request.get_json(force=True) or {}
    name = (data.get("name") or "").strip()
    target_path = (data.get("target_path") or "").strip()
    if not name or not target_path:
        return jsonify({"error": "Nome e percorso/URL del programma sono obbligatori."}), 400
    ts = now_iso()
    with get_conn() as conn:
        cur = conn.execute(
            """
            INSERT INTO tools
                (name, subtitle, category, target_path, fallback_path, working_dir, arguments, icon, accent, description, sort_order, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                name,
                (data.get("subtitle") or "").strip(),
                (data.get("category") or "utility").strip(),
                target_path,
                (data.get("fallback_path") or "").strip(),
                (data.get("working_dir") or "").strip(),
                (data.get("arguments") or "").strip(),
                (data.get("icon") or "app").strip(),
                (data.get("accent") or "#c98a3b").strip(),
                (data.get("description") or "").strip(),
                int(data.get("sort_order") or 10),
                ts,
            ),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM tools WHERE id = ?", (cur.lastrowid,)).fetchone()
    return jsonify(serialize_tool(row)), 201


@app.delete("/api/tools/<int:tool_id>")
def api_tools_delete(tool_id: int):
    with get_conn() as conn:
        conn.execute("DELETE FROM tools WHERE id = ?", (tool_id,))
        conn.commit()
    return jsonify({"ok": True})


@app.post("/api/tools/<int:tool_id>/launch")
def api_tools_launch(tool_id: int):
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM tools WHERE id = ?", (tool_id,)).fetchone()
    if not row:
        return jsonify({"error": "Programma non trovato."}), 404
    tool = serialize_tool(row)
    target = tool["resolved_target"]
    if not tool["available"]:
        return jsonify({"error": f"Percorso non trovato: {target}"}), 404
    try:
        if target.startswith(("http://", "https://")):
            webbrowser.open(target)
        else:
            p = Path(target)
            cwd = tool["working_dir"] if tool["working_dir"] and Path(tool["working_dir"]).is_dir() else str(p.parent)
            if p.suffix.lower() in {".bat", ".cmd"} and sys.platform == "win32":
                subprocess.Popen(["cmd.exe", "/c", "start", "", str(p)], cwd=cwd)
            elif p.suffix.lower() == ".py":
                subprocess.Popen([sys.executable, str(p)], cwd=cwd)
            else:
                if tool.get("arguments"):
                    subprocess.Popen([str(p), *tool["arguments"].split()], cwd=cwd)
                else:
                    open_with_os(str(p))
        return jsonify({"ok": True, "launched": target})
    except Exception as exc:
        return jsonify({"error": f"Errore durante l'avvio di {tool['name']}: {exc}"}), 500


# ---------------------------------------------------------------------------
# Entrypoint
# ---------------------------------------------------------------------------

init_db()

from md_editor import register_md_editor
register_md_editor(app, APP_DIR)

from archive_rooms import register_rooms
register_rooms(app, get_conn, APP_DIR, USER_ASSETS_DIR)

from paper_agenda import register_paper_agenda
register_paper_agenda(app, get_conn)

from connections_hub import register_connections
register_connections(app, get_conn)

from vault_bridge import register_vault_bridge
register_vault_bridge(app, APP_DIR)

from backup_tools import register_backup
register_backup(app, DB_PATH, USER_ASSETS_DIR)

from file_finder import register_file_finder
register_file_finder(app, get_conn, resolve_binder_path)

from choices_backend.server import create_choices_wsgi
from werkzeug.middleware.dispatcher import DispatcherMiddleware
choices_wsgi = create_choices_wsgi(DB_PATH, STATIC_DIR / "choices", USER_ASSETS_DIR / "choices_uploads")
app.wsgi_app = DispatcherMiddleware(app.wsgi_app, {"/taccuini": choices_wsgi})


from desktop_startup import startup_preference


@app.get("/api/windows-startup")
def windows_startup_status():
    try:
        return jsonify({"enabled": startup_preference()})
    except (OSError, RuntimeError, subprocess.SubprocessError) as exc:
        return jsonify({"error": str(exc)}), 500


@app.post("/api/windows-startup")
def windows_startup_update():
    data = request.get_json(silent=True) or {}
    if not isinstance(data.get("enabled"), bool):
        return jsonify({"error": "Preferenza non valida"}), 400
    try:
        return jsonify({"enabled": startup_preference("enable" if data["enabled"] else "disable")})
    except (OSError, RuntimeError, subprocess.SubprocessError) as exc:
        return jsonify({"error": str(exc)}), 500


_appearance_lock = threading.Lock()
_appearance_path = APP_DIR / "appearance.json"
_appearance_themes = {"studio", "chiaro", "notte", "smeraldo"}
_appearance_materials = {"classico", "rovere", "noce", "metallo"}


@app.get("/api/appearance")
def appearance_get():
    with _appearance_lock:
        try:
            data = json.loads(_appearance_path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            data = {}
        except (OSError, ValueError):
            return jsonify({"error": "Preferenze non leggibili"}), 500
    return jsonify({"theme": data.get("theme"), "material": data.get("material", "classico")})


@app.post("/api/appearance")
def appearance_save():
    data = request.get_json(silent=True) or {}
    if data.get("theme") not in _appearance_themes or data.get("material") not in _appearance_materials:
        return jsonify({"error": "Preferenze non valide"}), 400
    with _appearance_lock:
        try:
            temporary = _appearance_path.with_suffix(".json.tmp")
            temporary.write_text(json.dumps({"theme": data["theme"], "material": data["material"]},
                                            indent=2), encoding="utf-8")
            temporary.replace(_appearance_path)
        except OSError:
            return jsonify({"error": "Impossibile salvare le preferenze"}), 500
    return jsonify({"ok": True})


if __name__ == "__main__":
    cfg = load_settings()
    preferred_port = resolve_port()
    host = resolve_host()
    port = find_free_port(preferred_port, host)
    if port != preferred_port:
        print(f"[INFO] La porta {preferred_port} è occupata: uso automaticamente la porta libera {port}.")
    url = f"http://127.0.0.1:{port}" if host == "0.0.0.0" else f"http://{host}:{port}"
    if host == "0.0.0.0":
        print(f"MyDigitalArchive in ascolto su tutte le interfacce (porta {port}).")
        print(f"Dal PC client apri: http://<IP-LAN-del-PC-server>:{port}")
        print(f"Dal PC server apri: {url}")
        print("Accesso LAN senza autenticazione: usa solo una rete fidata.")
    else:
        print(f"MyDigitalArchive avviato su {url}")
    print(f"Database SQLite: {DB_PATH}")
    print(f"Configurazione porta: {SETTINGS_PATH} (attuale: {preferred_port})")

    if host == "127.0.0.1" and sys.platform == "win32" and ("--tray" in sys.argv or getattr(sys, "frozen", False)):
        import logging
        log_dir = APP_DIR / "logs"
        log_dir.mkdir(exist_ok=True)
        logging.basicConfig(filename=log_dir / "tray.log", level=logging.INFO,
                            format="%(asctime)s %(levelname)s %(message)s", force=True)
        try:
            from tray_app import run_tray
            open_mode = str(cfg.get("open_mode", "app")).lower()
            def open_tray_browser(address):
                if open_mode == "none":
                    webbrowser.open(address)
                else:
                    launch_browser_window(address, open_mode)
            run_tray(app, url, open_tray_browser)
        except Exception:
            logging.exception("Avvio area di notifica non riuscito")
            if sys.stdout is None:
                import ctypes
                ctypes.windll.user32.MessageBoxW(None, "Avvio non riuscito. Consulta logs\\tray.log.", "MyDigitalArchive", 16)
            else:
                raise
        sys.exit(0)

    if "--no-browser" not in sys.argv:
        open_mode = str(cfg.get("open_mode", "app")).lower()
        threading.Timer(0.8, launch_browser_window, args=(url, open_mode)).start()

    try:
        from waitress import serve

        serve(app, host=host, port=port)
    except Exception:
        app.run(host=host, port=port, debug=False)
