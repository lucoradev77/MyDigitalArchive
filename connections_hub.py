import ctypes
from ctypes import wintypes
import json
import os
from pathlib import Path
import subprocess
import uuid
import webbrowser
from urllib.parse import urlsplit
from flask import jsonify, request


class DataBlob(ctypes.Structure):
    _fields_ = [("size", wintypes.DWORD), ("data", ctypes.POINTER(ctypes.c_ubyte))]


def dpapi(data: bytes, decrypt=False) -> bytes:
    if os.name != "nt":
        raise RuntimeError("La protezione delle credenziali richiede Windows.")
    crypt = ctypes.WinDLL("crypt32", use_last_error=True)
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    fn = crypt.CryptUnprotectData if decrypt else crypt.CryptProtectData
    fn.argtypes = [ctypes.POINTER(DataBlob), ctypes.c_void_p, ctypes.c_void_p,
                   ctypes.c_void_p, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(DataBlob)]
    fn.restype = wintypes.BOOL
    kernel.LocalFree.argtypes = [ctypes.c_void_p]
    kernel.LocalFree.restype = ctypes.c_void_p
    buf = ctypes.create_string_buffer(data)
    source = DataBlob(len(data), ctypes.cast(buf, ctypes.POINTER(ctypes.c_ubyte)))
    result = DataBlob()
    # CRYPTPROTECT_UI_FORBIDDEN, current Windows user scope.
    if not fn(ctypes.byref(source), None, None, None, None, 1, ctypes.byref(result)):
        raise RuntimeError("Windows non ha potuto proteggere o recuperare i dati per questo account.")
    try:
        return ctypes.string_at(result.data, result.size)
    finally:
        kernel.LocalFree(result.data)


def register_connections(app, get_conn):
    with get_conn() as db:
        db.execute("""CREATE TABLE IF NOT EXISTS pc_connections (
          id TEXT PRIMARY KEY, title TEXT NOT NULL, kind TEXT NOT NULL,
          target TEXT NOT NULL, secret BLOB, created_at TEXT DEFAULT CURRENT_TIMESTAMP,
          position INTEGER NOT NULL DEFAULT 0
        )""")
        if "position" not in {row["name"] for row in db.execute("PRAGMA table_info(pc_connections)")}:
            db.execute("ALTER TABLE pc_connections ADD COLUMN position INTEGER NOT NULL DEFAULT 0")
            db.execute("UPDATE pc_connections SET position=rowid")

    @app.before_request
    def protect_connection_actions():
        if not request.path.startswith("/api/connections"):
            return
        # Launching programs and decrypting credentials must stay on the local PC.
        if request.remote_addr not in ("127.0.0.1", "::1") or urlsplit(request.host_url).hostname not in ("127.0.0.1", "localhost", "::1"):
            return jsonify(error="Collegamenti disponibili solo sul PC locale."), 403
        if request.method != "GET":
            if request.headers.get("X-Archive-Client") != "connections":
                return jsonify(error="Richiesta non autorizzata"), 403
            origin = request.headers.get("Origin")
            if origin and origin.rstrip("/") != request.host_url.rstrip("/"):
                return jsonify(error="Origine non autorizzata"), 403

    @app.after_request
    def connection_no_cache(response):
        if request.path.startswith("/api/connections"):
            response.headers["Cache-Control"] = "no-store"
        return response

    def validate(kind, target):
        if kind == "site":
            parts = urlsplit(target)
            if parts.scheme not in ("https", "http") or not parts.hostname or parts.username or parts.password:
                raise ValueError("Inserisci un URL HTTP o HTTPS senza credenziali.")
        elif kind == "app":
            if not Path(target).is_absolute() or Path(target).suffix.lower() != ".exe":
                raise ValueError("Inserisci il percorso assoluto di un file .exe.")
        elif kind == "folder":
            if not Path(target).is_absolute():
                raise ValueError("Inserisci un percorso assoluto.")
        else:
            raise ValueError("Tipo non valido.")

    def serialize(row):
        return {"id":row["id"], "title":row["title"], "kind":row["kind"],
                "target":row["target"], "protected":bool(row["secret"])}

    @app.route("/api/connections", methods=["GET", "POST"])
    def connections_list():
        if request.method == "GET":
            with get_conn() as db:
                rows = db.execute("SELECT * FROM pc_connections ORDER BY position, title COLLATE NOCASE").fetchall()
            return jsonify(items=[serialize(r) for r in rows], protection=os.name == "nt")
        return save_connection(None)

    def save_connection(cid):
        data = request.get_json(silent=True) or {}
        title = str(data.get("title", "")).strip()
        kind = str(data.get("kind", ""))
        target = str(data.get("target", "")).strip()
        try:
            if not 1 <= len(title) <= 100 or not 1 <= len(target) <= 2048:
                raise ValueError("Nome o destinazione non validi.")
            validate(kind, target)
            with get_conn() as db:
                existing = db.execute("SELECT secret FROM pc_connections WHERE id=?", (cid,)).fetchone() if cid else None
                if cid and not existing:
                    return jsonify(error="Collegamento non trovato"), 404
                secret = existing["secret"] if existing else None
                if data.get("clear_secret"):
                    secret = None
                elif "private" in data:
                    private = data["private"]
                    if not isinstance(private, dict):
                        raise ValueError("Dati riservati non validi.")
                    values = {k:str(private.get(k, ""))[:10000] for k in ("username","password","notes")}
                    secret = dpapi(json.dumps(values).encode("utf-8")) if any(values.values()) else None
                cid = cid or uuid.uuid4().hex
                position = db.execute("SELECT COALESCE(MAX(position),0)+1 FROM pc_connections").fetchone()[0]
                db.execute("""INSERT INTO pc_connections(id,title,kind,target,secret,position) VALUES (?,?,?,?,?,?)
                    ON CONFLICT(id) DO UPDATE SET title=excluded.title,kind=excluded.kind,
                    target=excluded.target,secret=excluded.secret""", (cid,title,kind,target,secret,position))
            return jsonify(ok=True, id=cid)
        except (ValueError, RuntimeError) as exc:
            return jsonify(error=str(exc)), 400

    @app.route("/api/connections/<cid>", methods=["PUT", "DELETE"])
    def connection_update(cid):
        if request.method == "PUT":
            return save_connection(cid)
        with get_conn() as db:
            db.execute("DELETE FROM pc_connections WHERE id=?", (cid,))
        return jsonify(ok=True)

    @app.post("/api/connections/reorder")
    def connection_reorder():
        ids = (request.get_json(silent=True) or {}).get("ids")
        if not isinstance(ids, list) or not all(isinstance(x, str) for x in ids):
            return jsonify(error="Ordine non valido."), 400
        with get_conn() as db:
            existing = {row["id"] for row in db.execute("SELECT id FROM pc_connections")}
            if len(ids) != len(existing) or set(ids) != existing:
                return jsonify(error="La raccolta è cambiata. Aggiorna la pagina."), 409
            db.executemany("UPDATE pc_connections SET position=? WHERE id=?", enumerate(ids))
        return jsonify(ok=True)

    @app.post("/api/connections/<cid>/private")
    def connection_private(cid):
        with get_conn() as db:
            row = db.execute("SELECT secret FROM pc_connections WHERE id=?", (cid,)).fetchone()
        if not row:
            return jsonify(error="Collegamento non trovato"), 404
        try:
            values = json.loads(dpapi(row["secret"], True)) if row["secret"] else {}
            response = jsonify(private=values)
            response.headers["Cache-Control"] = "no-store"
            return response
        except RuntimeError as exc:
            return jsonify(error=str(exc)), 400

    @app.post("/api/connections/<cid>/open")
    def connection_open(cid):
        with get_conn() as db:
            row = db.execute("SELECT * FROM pc_connections WHERE id=?", (cid,)).fetchone()
        if not row:
            return jsonify(error="Collegamento non trovato"), 404
        kind, target = row["kind"], row["target"]
        try:
            validate(kind, target)
            if kind == "site":
                webbrowser.open(target)
            elif kind == "folder":
                if not Path(target).is_dir():
                    raise ValueError("Cartella non disponibile.")
                os.startfile(target)
            else:
                if not Path(target).is_file():
                    raise ValueError("Applicazione non disponibile.")
                subprocess.Popen([target], cwd=str(Path(target).parent))
            return jsonify(ok=True)
        except (ValueError, OSError) as exc:
            return jsonify(error=str(exc)), 400

    def known_places():
        home = Path.home()
        places = [("home", "Cartella personale", home), ("downloads", "Download", home / "Downloads"),
                  ("documents", "Documenti", home / "Documents"), ("desktop", "Desktop", home / "Desktop")]
        return {key:(title, path) for key,title,path in places if path.is_dir()}

    @app.get("/api/connections/places")
    def connection_places():
        return jsonify(places=[{"id":key,"title":title,"target":str(path)}
                               for key,(title,path) in known_places().items()])

    @app.post("/api/connections/place/<key>/open")
    def connection_place_open(key):
        place = known_places().get(key)
        if not place:
            return jsonify(error="Cartella non disponibile."), 404
        try:
            os.startfile(str(place[1]))
            return jsonify(ok=True)
        except OSError as exc:
            return jsonify(error=str(exc)), 400

    @app.post("/api/connections/tool/<key>/open")
    def connection_tool_open(key):
        tools = {"settings": "ms-settings:", "calculator": "calc.exe",
                 "notepad": "notepad.exe", "control": "control.exe"}
        if key not in tools or os.name != "nt":
            return jsonify(error="Strumento non disponibile."), 404
        try:
            os.startfile(tools[key])
            return jsonify(ok=True)
        except OSError as exc:
            return jsonify(error=str(exc)), 400

    @app.post("/api/connections/pick")
    def connection_pick():
        kind = (request.get_json(silent=True) or {}).get("kind")
        if kind not in ("app", "folder") or os.name != "nt":
            return jsonify(error="Selezione non disponibile."), 400
        dialog = ("$d=New-Object System.Windows.Forms.OpenFileDialog; $d.Filter='Applicazioni (*.exe)|*.exe'; "
                  if kind == "app" else "$d=New-Object System.Windows.Forms.FolderBrowserDialog; ")
        prop = "$d.FileName" if kind == "app" else "$d.SelectedPath"
        script = ("Add-Type -AssemblyName System.Windows.Forms; " + dialog +
                  "if ($d.ShowDialog() -eq 'OK') { [Console]::OutputEncoding=[Text.Encoding]::UTF8; " + prop + " }")
        try:
            proc = subprocess.run(["powershell.exe", "-NoProfile", "-STA", "-Command", script],
                                  capture_output=True, encoding="utf-8", timeout=180,
                                  creationflags=subprocess.CREATE_NO_WINDOW)
            if proc.returncode:
                return jsonify(error="Impossibile aprire il selettore Windows."), 400
            return jsonify(path=proc.stdout.strip())
        except (OSError, subprocess.TimeoutExpired) as exc:
            return jsonify(error=str(exc)), 400
