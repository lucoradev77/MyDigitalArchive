import base64
import io
import json
import mimetypes
import posixpath
import re
import uuid
import zipfile
import xml.etree.ElementTree as ET
from pathlib import Path
from urllib.parse import unquote
from flask import jsonify, request, send_file, Response


def register_rooms(app, get_conn, app_dir, assets_dir):
    books_dir = assets_dir / "lettura"
    books_dir.mkdir(parents=True, exist_ok=True)
    photos_dir = assets_dir / "raccolta_foto"
    photos_dir.mkdir(parents=True, exist_ok=True)
    with get_conn() as db:
        db.executescript("""
        CREATE TABLE IF NOT EXISTS room_labels (zone TEXT PRIMARY KEY, title TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS reading_books (
          id TEXT PRIMARY KEY, path TEXT NOT NULL UNIQUE, title TEXT NOT NULL, progress TEXT NOT NULL DEFAULT '{}');
        CREATE TABLE IF NOT EXISTS police_boards (id TEXT PRIMARY KEY, data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS police_assets (
          id TEXT PRIMARY KEY, board_id TEXT NOT NULL, name TEXT NOT NULL, mime TEXT NOT NULL, content BLOB NOT NULL);
        CREATE TABLE IF NOT EXISTS photo_collection (
          id TEXT PRIMARY KEY, name TEXT NOT NULL, extension TEXT NOT NULL, added_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
        """)

    @app.route("/api/photos", methods=["GET", "POST"])
    def photo_collection():
        if request.method == "POST":
            from PIL import Image, ImageOps
            f = request.files.get("photo")
            if not f or not f.filename:
                return jsonify(error="Seleziona una foto"), 400
            name = Path(f.filename.replace("\\", "/")).name[:200]
            pid = uuid.uuid4().hex
            try:
                with Image.open(f.stream) as image:
                    fmt = image.format
                    extensions = {"JPEG": ".jpg", "PNG": ".png", "WEBP": ".webp", "GIF": ".gif", "BMP": ".bmp", "TIFF": ".tiff"}
                    if fmt not in extensions:
                        return jsonify(error="Formato immagine non supportato"), 400
                    thumb = ImageOps.exif_transpose(image).convert("RGB")
                    thumb.thumbnail((480, 360))
                    ext = extensions[fmt]
                    f.stream.seek(0)
                    f.save(photos_dir / (pid + ext))
                    thumb.save(photos_dir / (pid + ".thumb.jpg"), "JPEG", quality=85)
                with get_conn() as db:
                    db.execute("INSERT INTO photo_collection(id,name,extension) VALUES (?,?,?)", (pid, name, ext))
            except Exception:
                for path in photos_dir.glob(pid + ".*"):
                    path.unlink(missing_ok=True)
                return jsonify(error="Impossibile leggere o salvare l’immagine"), 400
            return jsonify(ok=True, id=pid), 201
        with get_conn() as db:
            rows = db.execute("SELECT id,name,added_at FROM photo_collection ORDER BY rowid DESC").fetchall()
        return jsonify(photos=[dict(row) for row in rows])

    @app.route("/api/photos/<pid>", methods=["GET", "PUT", "DELETE"])
    def collection_photo(pid):
        if not re.fullmatch(r"[a-f0-9]{32}", pid):
            return "", 404
        with get_conn() as db:
            row = db.execute("SELECT * FROM photo_collection WHERE id=?", (pid,)).fetchone()
            if not row:
                return jsonify(error="Foto non trovata"), 404
            if request.method == "PUT":
                name = str((request.get_json(silent=True) or {}).get("name", "")).strip()
                if not 1 <= len(name) <= 200:
                    return jsonify(error="Nome non valido"), 400
                db.execute("UPDATE photo_collection SET name=? WHERE id=?", (name, pid))
                return jsonify(ok=True)
            if request.method == "DELETE":
                db.execute("DELETE FROM photo_collection WHERE id=?", (pid,))
            else:
                path = photos_dir / (pid + (".thumb.jpg" if request.args.get("thumb") == "1" else row["extension"]))
                return send_file(path, conditional=True) if path.is_file() else ("", 404)
        (photos_dir / (pid + row["extension"])).unlink(missing_ok=True)
        (photos_dir / (pid + ".thumb.jpg")).unlink(missing_ok=True)
        return jsonify(ok=True)

    @app.route("/api/room-labels", methods=["GET", "PUT"])
    def room_labels():
        with get_conn() as db:
            if request.method == "PUT":
                data = request.get_json(silent=True) or {}
                zone, title = data.get("zone"), str(data.get("title", "")).strip()
                if zone not in ("scaffale", "mobile") or not 1 <= len(title) <= 60:
                    return jsonify(error="Nome non valido (1–60 caratteri)"), 400
                db.execute("INSERT OR REPLACE INTO room_labels VALUES (?,?)", (zone, title))
            return jsonify(dict(db.execute("SELECT zone,title FROM room_labels").fetchall()))

    def book_info(path):
        title, chapters, cover = re.sub(r"^[0-9a-f]{32}_", "", path.stem), [], None
        if path.suffix.lower() == ".epub":
            with zipfile.ZipFile(path) as z:
                container = ET.fromstring(z.read("META-INF/container.xml"))
                opf = next(e.attrib["full-path"] for e in container.iter() if e.tag.endswith("rootfile"))
                root = ET.fromstring(z.read(opf))
                manifest, cover_id = {}, None
                for e in root.iter():
                    tag = e.tag.split("}")[-1]
                    if tag == "title" and e.text and title == path.stem:
                        title = e.text.strip()
                    if tag == "meta" and e.get("name") == "cover":
                        cover_id = e.get("content")
                    if tag == "item":
                        target = posixpath.normpath(posixpath.join(posixpath.dirname(opf), unquote(e.get("href", "").split("#")[0])))
                        manifest[e.get("id")] = target
                        if "cover-image" in e.get("properties", "").split():
                            cover = target
                cover = cover or manifest.get(cover_id)
                chapters = [manifest[e.get("idref")] for e in root.iter()
                            if e.tag.split("}")[-1] == "itemref" and e.get("idref") in manifest]
        elif path.suffix.lower() == ".pdf":
            try:
                import pymupdf
                with pymupdf.open(path) as doc:
                    title = (doc.metadata or {}).get("title") or title
            except Exception:
                pass
        return title, chapters, cover

    def add_book(path):
        path = Path(path).resolve()
        if not path.is_file() or path.suffix.lower() not in (".pdf", ".epub"):
            raise ValueError("Seleziona un PDF o EPUB valido")
        title, _, _ = book_info(path)
        with get_conn() as db:
            db.execute("INSERT OR IGNORE INTO reading_books(id,path,title) VALUES (?,?,?)",
                       (uuid.uuid4().hex, str(path), title))

    def get_book(book_id):
        with get_conn() as db:
            row = db.execute("SELECT * FROM reading_books WHERE id=?", (book_id,)).fetchone()
        return dict(row) if row else None

    @app.route("/api/reading/books", methods=["GET", "POST"])
    def reading_books():
        if request.method == "POST":
            try:
                if request.files:
                    for f in request.files.getlist("files"):
                        name = Path(f.filename or "").name
                        if Path(name).suffix.lower() not in (".pdf", ".epub"):
                            raise ValueError("Formato non supportato")
                        dest = books_dir / (uuid.uuid4().hex + "_" + name)
                        f.save(dest)
                        add_book(dest)
                else:
                    for p in (request.get_json(silent=True) or {}).get("paths", []):
                        add_book(p)
            except Exception as exc:
                return jsonify(error=str(exc)), 400
        with get_conn() as db:
            rows = db.execute("SELECT rowid AS added_order, * FROM reading_books ORDER BY title COLLATE NOCASE").fetchall()
        return jsonify(books=[{"id": r["id"], "title": r["title"], "format": Path(r["path"]).suffix[1:].upper(),
                               "filename": re.sub(r"^[0-9a-f]{32}_", "", Path(r["path"]).name),
                               "added_order": r["added_order"],
                               "available": Path(r["path"]).is_file(), "progress": json.loads(r["progress"])} for r in rows])

    @app.post("/api/reading/choose")
    def reading_choose():
        import subprocess, sys
        if getattr(sys, "frozen", False):
            return jsonify(error="Usa Carica file per selezionare gli ebook"), 400
        script = "import tkinter as t,json; from tkinter import filedialog; r=t.Tk(); r.withdraw(); r.attributes('-topmost',True); print(json.dumps(list(filedialog.askopenfilenames(title='Aggiungi alla libreria',filetypes=[('Ebook','*.pdf *.epub')]))))"
        try:
            proc = subprocess.run([sys.executable, "-c", script], capture_output=True, text=True, timeout=300)
            if proc.returncode:
                raise RuntimeError("Selettore non disponibile. Usa Carica file.")
            paths = json.loads(proc.stdout.strip())
            for p in paths:
                add_book(p)
            return jsonify(ok=True, count=len(paths))
        except Exception as exc:
            return jsonify(error=str(exc)), 400

    @app.route("/api/reading/books/<book_id>", methods=["GET", "PUT", "DELETE"])
    def reading_book(book_id):
        b = get_book(book_id)
        if not b:
            return jsonify(error="Libro non trovato"), 404
        if request.method == "DELETE":
            with get_conn() as db:
                db.execute("DELETE FROM reading_books WHERE id=?", (book_id,))
            return jsonify(ok=True)
        if request.method == "PUT":
            with get_conn() as db:
                db.execute("UPDATE reading_books SET progress=? WHERE id=?", (json.dumps(request.get_json(silent=True) or {}), book_id))
            return jsonify(ok=True)
        try:
            _, chapters, _ = book_info(Path(b["path"]))
            return jsonify(title=b["title"], chapters=chapters, progress=json.loads(b["progress"]))
        except Exception:
            return jsonify(error="File non disponibile o danneggiato"), 404

    @app.get("/reading/<book_id>/<path:resource>")
    def reading_resource(book_id, resource):
        b = get_book(book_id)
        if not b or not Path(b["path"]).is_file():
            return "", 404
        path = Path(b["path"])
        if resource == "document.pdf" and path.suffix.lower() == ".pdf":
            return send_file(path, mimetype="application/pdf", conditional=True)
        try:
            if path.suffix.lower() == ".pdf" and resource == "cover":
                import pymupdf
                with pymupdf.open(path) as doc:
                    image = doc[0].get_pixmap(matrix=pymupdf.Matrix(0.7, 0.7)).tobytes("png")
                return Response(image, mimetype="image/png")
            with zipfile.ZipFile(path) as z:
                if resource == "cover":
                    resource = book_info(path)[2]
                if not resource or resource.startswith("/") or ".." in resource.split("/"):
                    return "", 404
                content = z.read(resource)
            mime = mimetypes.guess_type(resource)[0] or "application/octet-stream"
            response = Response(content, mimetype=mime)
            response.headers["Content-Security-Policy"] = "default-src 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; sandbox"
            return response
        except Exception:
            return "", 404

    def fetch_board(board_id):
        with get_conn() as db:
            row = db.execute("SELECT data FROM police_boards WHERE id=?", (board_id,)).fetchone()
        return json.loads(row[0]) if row else None

    @app.route("/api/police/boards", methods=["GET", "POST"])
    def police_boards():
        if request.method == "POST":
            data = request.get_json(silent=True) or {}
            bid = str(data.get("id") or uuid.uuid4().hex)
            if not re.fullmatch(r"[a-zA-Z0-9_-]{1,100}", bid):
                return jsonify(error="ID non valido"), 400
            data.update(id=bid, permission="edit")
            with get_conn() as db:
                db.execute("INSERT OR REPLACE INTO police_boards VALUES (?,?)", (bid, json.dumps(data)))
            return jsonify(ok=True, id=bid)
        with get_conn() as db:
            boards = [json.loads(r[0]) for r in db.execute("SELECT data FROM police_boards")]
        return jsonify(boards=[{**b, "nodeCount": len(b.get("nodes", [])),
                               "edgeCount": len(b.get("edges", [])), "permission": "edit"} for b in boards])

    @app.route("/api/police/boards/<bid>", methods=["GET", "PUT", "DELETE"])
    def police_board(bid):
        board = fetch_board(bid)
        if not board:
            return jsonify(error="Lavagna non trovata"), 404
        if request.method == "PUT":
            board = request.get_json(silent=True) or {}
            board.update(id=bid, permission="edit")
            with get_conn() as db:
                db.execute("UPDATE police_boards SET data=? WHERE id=?", (json.dumps(board), bid))
        elif request.method == "DELETE":
            with get_conn() as db:
                db.execute("DELETE FROM police_boards WHERE id=?", (bid,))
                db.execute("DELETE FROM police_assets WHERE board_id=?", (bid,))
        else:
            return jsonify(board)
        return jsonify(ok=True)

    @app.get("/api/police/auth/me")
    def police_me():
        return jsonify(authenticated=True, role="admin", displayName="Archivio", clientInfo={})

    @app.post("/api/police/upload")
    def police_upload():
        data = request.get_json(silent=True) or {}
        match = re.fullmatch(r"data:(image/(?:png|jpeg|webp|gif|bmp));base64,(.+)", str(data.get("dataUrl", "")), re.S)
        if not match:
            return jsonify(error="Formato immagine non valido"), 400
        try:
            content = base64.b64decode(match[2], validate=True)
        except ValueError:
            return jsonify(error="Immagine non valida"), 400
        aid = uuid.uuid4().hex
        with get_conn() as db:
            db.execute("INSERT INTO police_assets VALUES (?,?,?,?,?)", (aid, str(data.get("caseId", "")), aid, match[1], content))
        return jsonify(ok=True, url="/api/police/assets/" + aid, filename=aid)

    @app.get("/api/police/assets/<aid>")
    def police_asset(aid):
        with get_conn() as db:
            row = db.execute("SELECT mime,content FROM police_assets WHERE id=?", (aid,)).fetchone()
        return Response(row[1], mimetype=row[0]) if row else ("", 404)

    @app.route("/api/police/cases/<bid>/documents", methods=["GET", "POST"])
    def police_documents(bid):
        if not fetch_board(bid):
            return jsonify(error="Lavagna non trovata"), 404
        if request.method == "POST":
            data = request.get_json(silent=True) or {}
            try:
                raw = base64.b64decode(str(data.get("dataBase64", "")).split(",")[-1], validate=True)
            except ValueError:
                return jsonify(error="Documento non valido"), 400
            aid = uuid.uuid4().hex
            with get_conn() as db:
                db.execute("INSERT INTO police_assets VALUES (?,?,?,?,?)", (aid, bid, str(data.get("originalName", "Documento")), str(data.get("mimeType") or "application/octet-stream"), raw))
            return jsonify(ok=True)
        with get_conn() as db:
            rows = db.execute("SELECT id,name,mime,length(content) AS size FROM police_assets WHERE board_id=? AND id != name", (bid,)).fetchall()
        return jsonify(documents=[{"id": r["id"], "original_name": r["name"], "mime_type": r["mime"], "size": r["size"], "uploaded_by": "Archivio"} for r in rows])

    @app.route("/api/police/documents/<aid>", methods=["DELETE"])
    def police_document_delete(aid):
        with get_conn() as db:
            db.execute("DELETE FROM police_assets WHERE id=?", (aid,))
        return jsonify(ok=True)

    @app.get("/api/police/documents/<aid>/download")
    def police_document_download(aid):
        with get_conn() as db:
            row = db.execute("SELECT name,mime,content FROM police_assets WHERE id=?", (aid,)).fetchone()
        if not row:
            return "", 404
        return send_file(io.BytesIO(row["content"]), mimetype=row["mime"], as_attachment=True, download_name=row["name"])

    @app.get("/api/police/search")
    def police_search():
        q = (request.args.get("q") or "").casefold()
        with get_conn() as db:
            boards = [json.loads(r[0]) for r in db.execute("SELECT data FROM police_boards")]
        return jsonify(results=[b for b in boards if q in json.dumps(b, ensure_ascii=False).casefold()])

    @app.route("/api/police/cases/<bid>/meta", methods=["PUT", "PATCH"])
    def police_meta(bid):
        board = fetch_board(bid)
        if not board:
            return jsonify(error="Lavagna non trovata"), 404
        data = request.get_json(silent=True) or {}
        for key in ("title", "code", "mode", "status", "urgent", "summary", "theme"):
            if key in data:
                board[key] = data[key]
        with get_conn() as db:
            db.execute("UPDATE police_boards SET data=? WHERE id=?", (json.dumps(board), bid))
        return jsonify(ok=True)

    @app.route("/api/police/cases/<bid>/permissions", methods=["GET", "PUT"])
    def police_permissions(bid):
        return jsonify(permissions=[])

    @app.get("/api/police/cases/<bid>/export-docx")
    def police_export(bid):
        board = fetch_board(bid)
        if not board:
            return "", 404
        try:
            from docx import Document
            doc = Document()
            doc.add_heading(board.get("title", "Lavagna"), 0)
            doc.add_paragraph(board.get("summary", ""))
            for node in board.get("nodes", []):
                doc.add_heading(str(node.get("title") or node.get("type") or "Scheda"), 2)
                doc.add_paragraph(str(node.get("text") or node.get("content") or node.get("description") or ""))
            output = io.BytesIO()
            doc.save(output)
            output.seek(0)
            return send_file(output, as_attachment=True, download_name="Lavagna.docx",
                             mimetype="application/vnd.openxmlformats-officedocument.wordprocessingml.document")
        except ImportError:
            return jsonify(error="python-docx non disponibile"), 500
