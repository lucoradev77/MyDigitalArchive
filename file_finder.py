"""Local document and folder finder for the desk."""
from collections import OrderedDict
import base64
from datetime import datetime, timedelta
from pathlib import Path
import os
import shutil
import threading
import uuid

from flask import jsonify, request


def register_file_finder(app, get_conn, resolve_binder_path):
    searches = OrderedDict()
    lock = threading.Lock()
    limit = 1000

    def inside(path, parent):
        try:
            path.relative_to(parent)
            return True
        except ValueError:
            return False

    def get_item(data):
        with lock:
            items = searches.get(data.get("search_id"), {})
            return items.get(str(data.get("item_id")))

    @app.post("/api/finder/browse")
    def finder_browse():
        try:
            import tkinter as tk
            from tkinter import filedialog
            window = tk.Tk()
            try:
                window.withdraw()
                window.attributes("-topmost", True)
                path = filedialog.askdirectory(parent=window, title="Scegli una cartella")
            finally:
                window.destroy()
            return jsonify(path=path or "")
        except Exception as exc:
            return jsonify(error="Selettore non disponibile. Inserisci il percorso: " + str(exc)), 400

    @app.post("/api/finder/destination")
    def finder_destination():
        data = request.get_json(silent=True) or {}
        try:
            raw = (data.get("path") or "").strip()
            if not raw:
                raise ValueError("Indica la cartella del faldone.")
            path = Path(raw).expanduser().resolve()
            if not path.exists() and data.get("create"):
                path.mkdir()
            if not path.is_dir():
                raise ValueError("La cartella non esiste o non è accessibile.")
            return jsonify(path=str(path))
        except (ValueError, OSError) as exc:
            return jsonify(error=str(exc)), 400

    @app.post("/api/finder/search")
    def finder_search():
        data = request.get_json(silent=True) or {}
        try:
            raw = (data.get("root") or "").strip()
            if not raw:
                raise ValueError("Indica una cartella di partenza.")
            root = Path(raw).expanduser().resolve()
            if not root.is_dir():
                raise ValueError("Cartella di partenza non accessibile.")
            mode = data.get("mode", "files")
            if mode not in ("files", "folders"):
                raise ValueError("Tipo di ricerca non valido.")
            period = data.get("period", "all")
            now = datetime.now()
            days = {"day": 1, "week": 7, "month": 30, "year": 365}
            start = end = None
            if period in days:
                start = now - timedelta(days=days[period])
            elif period == "date":
                start = datetime.strptime(data.get("date", ""), "%Y-%m-%d")
                end = start + timedelta(days=1)
            elif period != "all":
                raise ValueError("Periodo non valido.")
            extensions = {s.strip().lower().lstrip(".") for s in
                          (data.get("extensions") or "").replace(",", " ").replace(";", " ").split()}
            query = (data.get("query") or "").strip().casefold()
            items = {}
            results = []
            errors = 0
            truncated = False

            def onerror(_):
                nonlocal errors
                errors += 1

            for current, dirs, files in os.walk(root, followlinks=False, onerror=onerror):
                dirs[:] = [n for n in dirs if not (Path(current) / n).is_symlink()
                           and not getattr(Path(current) / n, "is_junction", lambda: False)()]
                names = dirs if mode == "folders" else files
                for name in names:
                    path = Path(current) / name
                    try:
                        if path.is_symlink() or getattr(path, "is_junction", lambda: False)():
                            continue
                        ext = path.suffix.lower().lstrip(".") if mode == "files" else ""
                        if extensions and mode == "files" and ext not in extensions:
                            continue
                        if query and query not in name.casefold():
                            continue
                        stat = path.stat()
                        modified = datetime.fromtimestamp(stat.st_mtime)
                        if (start and modified < start) or (end and modified >= end):
                            continue
                        if len(results) >= limit:
                            truncated = True
                            break
                        key = str(len(results))
                        items[key] = (path, mode)
                        results.append({"id": key, "name": name, "path": str(path),
                                        "type": ext or ("Cartelle" if mode == "folders" else "senza estensione"),
                                        "modified": modified.strftime("%Y-%m-%d %H:%M"),
                                        "size": stat.st_size if mode == "files" else None})
                    except OSError:
                        errors += 1
                if truncated:
                    break
            search_id = uuid.uuid4().hex
            with lock:
                searches[search_id] = items
                while len(searches) > 12:
                    searches.popitem(last=False)
            return jsonify(search_id=search_id, results=results, truncated=truncated, skipped=errors)
        except (ValueError, OSError, TypeError) as exc:
            return jsonify(error=str(exc)), 400

    @app.post("/api/finder/preview")
    def finder_preview():
        item = get_item(request.get_json(silent=True) or {})
        if not item:
            return jsonify(error="Ricerca scaduta. Ripeti la ricerca."), 404
        path, mode = item
        try:
            if mode == "folders":
                return jsonify(kind="folder", entries=[p.name for p in list(path.iterdir())[:50]])
            ext = path.suffix.lower()
            if ext in (".txt", ".md", ".csv", ".log", ".json"):
                with path.open(encoding="utf-8-sig", errors="replace") as f:
                    return jsonify(kind="text", text=f.read(16000))
            if ext == ".docx":
                from docx import Document
                doc = Document(path)
                return jsonify(kind="text", text="\n".join(p.text for p in doc.paragraphs[:100])[:16000])
            if ext == ".pdf":
                try:
                    import fitz
                    with fitz.open(path) as doc:
                        if len(doc):
                            page = doc[0]
                            scale = min(1.5, 650 / max(page.rect.width, page.rect.height))
                            pix = page.get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=False)
                            image = "data:image/png;base64," + base64.b64encode(pix.tobytes("png")).decode("ascii")
                            return jsonify(kind="image", image=image)
                        return jsonify(kind="text", text="Documento vuoto.")
                except ImportError:
                    pass
            if ext in (".png", ".jpg", ".jpeg", ".webp", ".bmp", ".gif"):
                from PIL import Image
                from io import BytesIO
                with Image.open(path) as image:
                    image.thumbnail((650, 650))
                    buffer = BytesIO()
                    image.convert("RGB").save(buffer, format="PNG")
                return jsonify(kind="image", image="data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode("ascii"))
            return jsonify(kind="unsupported", message="Anteprima non disponibile per questo formato.")
        except Exception as exc:
            return jsonify(error="Impossibile leggere l’anteprima: " + str(exc)), 400

    @app.post("/api/finder/import")
    def finder_import():
        data = request.get_json(silent=True) or {}
        with lock:
            items = searches.get(data.get("search_id"), {}).copy()
        ids = data.get("ids") or []
        if not ids or not items or any(str(i) not in items for i in ids):
            return jsonify(error="Selezione non valida. Ripeti la ricerca."), 400
        try:
            with get_conn() as conn:
                binder = conn.execute("SELECT * FROM binders WHERE id = ?", (data.get("binder_id"),)).fetchone()
            if not binder:
                raise ValueError("Faldone non trovato.")
            _, dest = resolve_binder_path(binder)
            if not dest.is_dir():
                raise ValueError("Destinazione non accessibile.")
            sources = [items[str(i)] for i in dict.fromkeys(ids)]
            for src, mode in sources:
                if not src.exists() or src.is_symlink() or getattr(src, "is_junction", lambda: False)():
                    raise ValueError("Un elemento selezionato non è più disponibile.")
                if mode == "folders" and inside(dest, src.resolve()):
                    raise ValueError("La destinazione è interna a una cartella selezionata.")
            saved, failed = [], []
            for src, mode in sources:
                target = dest / src.name
                n = 1
                while target.exists():
                    target = dest / (f"{src.name} ({n})" if mode == "folders" else f"{src.stem} ({n}){src.suffix}")
                    n += 1
                try:
                    if mode == "folders":
                        def ignore_links(folder, names):
                            return [n for n in names if (Path(folder)/n).is_symlink()
                                    or getattr(Path(folder)/n, "is_junction", lambda: False)()]
                        shutil.copytree(src, target, ignore=ignore_links)
                    else:
                        shutil.copy2(src, target)
                    saved.append(target.name)
                except OSError as exc:
                    failed.append(src.name + ": " + str(exc))
            return jsonify(saved=saved, failed=failed)
        except (ValueError, OSError, PermissionError, FileNotFoundError) as exc:
            return jsonify(error=str(exc)), 400
