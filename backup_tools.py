"""Backup portatile dell'archivio e ripristino su una nuova cartella."""
import ctypes
import json
import os
import shutil
import sqlite3
import tempfile
import threading
import time
import uuid
import zipfile
from contextlib import closing
from pathlib import Path, PurePosixPath


def external_drives():
    if os.name != "nt":
        return []
    import subprocess
    command = ("Get-Disk | Where-Object {$_.BusType -in @('USB','SD','MMC','1394')} | "
               "Get-Partition | Where-Object DriveLetter | ForEach-Object {$_.DriveLetter.ToString()+':\\'}")
    try:
        result = subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", command],
                                capture_output=True, text=True, timeout=12,
                                creationflags=subprocess.CREATE_NO_WINDOW)
        roots = [x.strip() for x in result.stdout.splitlines() if x.strip()]
        for letter in "ABCDEFGHIJKLMNOPQRSTUVWXYZ":
            root = letter + ":\\"
            if ctypes.windll.kernel32.GetDriveTypeW(root) == 2 and root not in roots:
                roots.append(root)
        result = []
        for root in roots:
            try:
                usage = shutil.disk_usage(root)
                result.append({"path": root, "total": usage.total, "free": usage.free})
            except OSError:
                pass
        return result
    except (OSError, subprocess.SubprocessError):
        return []


def register_backup(app, db_path, assets):
    from flask import jsonify, request
    jobs = {}
    lock = threading.Lock()
    operation = threading.Lock()

    def snapshot(destination):
        with closing(sqlite3.connect(db_path)) as src, closing(sqlite3.connect(destination)) as dst:
            src.backup(dst)

    def binders():
        with closing(sqlite3.connect(db_path)) as conn:
            return conn.execute("SELECT id, name, path FROM binders ORDER BY id").fetchall()

    def files_in(root, errors):
        if not root.is_dir():
            errors.append(str(root))
            return
        def onerror(exc):
            errors.append(str(exc))
        for base, dirs, names in os.walk(root, followlinks=False, onerror=onerror):
            dirs[:] = [d for d in dirs if not (Path(base) / d).is_symlink()]
            for name in names:
                path = Path(base) / name
                if not path.is_symlink() and path.is_file():
                    yield path

    def inventory():
        errors = []
        rows = []
        for ident, name, raw in binders():
            if not raw:
                rows.append({"id": ident, "name": name, "bytes": 0, "files": 0, "configured": False})
                continue
            root = Path(raw).expanduser().resolve()
            size = count = 0
            for path in files_in(root, errors):
                try:
                    size += path.stat().st_size
                    count += 1
                except OSError as exc:
                    errors.append(str(exc))
            rows.append({"id": ident, "name": name, "bytes": size, "files": count, "configured": True})
        asset_errors = []
        asset_size = sum(p.stat().st_size for p in files_in(assets, asset_errors)) if assets.is_dir() else 0
        return {"binders": rows, "database_bytes": Path(db_path).stat().st_size,
                "assets_bytes": asset_size, "errors": errors + asset_errors}

    @app.get("/api/backup/devices")
    def backup_devices():
        return jsonify({"devices": external_drives()})

    @app.get("/api/backup/archives")
    def backup_archives():
        root = Path(request.args.get("directory", ""))
        if not root.is_absolute() or not root.is_dir():
            return jsonify(error="Cartella non valida"), 400
        try:
            return jsonify(files=[{"name": p.name, "bytes": p.stat().st_size}
                                  for p in root.glob("MyDigitalArchive-*.zip") if p.is_file()])
        except OSError as exc:
            return jsonify(error=str(exc)), 400

    def launch(work):
        if not operation.acquire(blocking=False):
            return jsonify(error="Un'operazione è già in corso"), 409
        ident = uuid.uuid4().hex
        state = {"status": "running", "message": "Preparazione", "done": 0}
        with lock:
            jobs[ident] = state
        def run():
            try:
                result = work(state)
                state.update(status="complete", result=result)
            except Exception as exc:
                state.update(status="error", message=str(exc))
            finally:
                operation.release()
        threading.Thread(target=run, daemon=True).start()
        return jsonify(job=ident)

    @app.get("/api/backup/jobs/<ident>")
    def backup_job(ident):
        with lock:
            state = jobs.get(ident)
            return jsonify(state) if state else (jsonify(error="Operazione non trovata"), 404)

    @app.post("/api/backup/scan")
    def backup_scan():
        return launch(lambda state: inventory())

    @app.post("/api/backup/create")
    def backup_create():
        body = request.get_json(silent=True) or {}
        dest = Path(body.get("directory", ""))
        if not dest.is_absolute() or not dest.is_dir():
            return jsonify(error="Seleziona una cartella di destinazione esistente"), 400
        dest = dest.resolve()
        roots = [(i, n, Path(p).expanduser().resolve()) for i, n, p in binders() if p]
        for _, _, root in roots:
            if dest == root or root in dest.parents:
                return jsonify(error="La destinazione è dentro un faldone da copiare"), 400
        if dest == assets.resolve() or assets.resolve() in dest.parents:
            return jsonify(error="La destinazione è nella cartella degli allegati"), 400
        def work(state):
            errors = []
            name = "MyDigitalArchive-" + time.strftime("%Y%m%d-%H%M%S") + "-" + uuid.uuid4().hex[:6] + ".zip"
            final = dest / name
            partial = dest / (name + ".partial")
            try:
                with tempfile.TemporaryDirectory() as temp:
                    db = Path(temp) / "archivio.sqlite3"
                    snapshot(db)
                    manifest = {"version": 1, "binders": [], "errors": errors}
                    with zipfile.ZipFile(partial, "w", zipfile.ZIP_DEFLATED, compresslevel=1, allowZip64=True) as archive:
                        archive.write(db, "archivio.sqlite3")
                        for ident, title, root in roots:
                            state["message"] = "Copia faldone: " + title
                            manifest["binders"].append({"id": ident, "name": title, "original": str(root)})
                            for path in files_in(root, errors):
                                archive.write(path, f"binders/{ident}/" + path.relative_to(root).as_posix())
                                state["done"] += 1
                        if assets.is_dir():
                            state["message"] = "Copia allegati e immagini"
                            for path in files_in(assets, errors):
                                archive.write(path, "assets/" + path.relative_to(assets).as_posix())
                                state["done"] += 1
                        archive.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False))
                partial.replace(final)
            except Exception:
                partial.unlink(missing_ok=True)
                raise
            return {"path": str(final), "bytes": final.stat().st_size, "errors": errors}
        return launch(work)

    @app.post("/api/backup/restore")
    def backup_restore():
        body = request.get_json(silent=True) or {}
        if body.get("confirm") != "RIPRISTINA":
            return jsonify(error="Conferma il ripristino"), 400
        directory = Path(body.get("directory", ""))
        name = body.get("name", "")
        if not directory.is_absolute() or not directory.is_dir() or Path(name).name != name or not name.startswith("MyDigitalArchive-") or not name.endswith(".zip"):
            return jsonify(error="Backup non valido"), 400
        archive_path = directory / name
        restore_root = Path(body.get("destination", ""))
        if not archive_path.is_file() or not restore_root.is_absolute() or not restore_root.is_dir() or any(restore_root.iterdir()):
            return jsonify(error="Scegli una cartella di ripristino esistente e vuota"), 400
        def work(state):
            stage = restore_root / "MyDigitalArchive-ripristinato"
            stage.mkdir(exist_ok=False)
            try:
                with zipfile.ZipFile(archive_path) as archive:
                    manifest = json.loads(archive.read("manifest.json"))
                    if manifest.get("version") != 1:
                        raise ValueError("Formato backup non supportato")
                    for entry in archive.infolist():
                        rel = PurePosixPath(entry.filename)
                        if rel.is_absolute() or ".." in rel.parts or "\\" in entry.filename or ":" in entry.filename:
                            raise ValueError("Percorso non valido nel backup")
                        target = stage.joinpath(*rel.parts)
                        if entry.is_dir():
                            target.mkdir(parents=True, exist_ok=True)
                        else:
                            target.parent.mkdir(parents=True, exist_ok=True)
                            with archive.open(entry) as src, target.open("wb") as dst:
                                shutil.copyfileobj(src, dst)
                            state["done"] += 1
                restored_db = stage / "archivio.sqlite3"
                with closing(sqlite3.connect(restored_db)) as conn:
                    if conn.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
                        raise ValueError("Database non integro")
                    with conn:
                        for item in manifest["binders"]:
                            root = stage / "binders" / str(int(item["id"]))
                            root.mkdir(parents=True, exist_ok=True)
                            conn.execute("UPDATE binders SET path=?, location_type='local' WHERE id=?",
                                         (str(root), item["id"]))
                        conn.execute("PRAGMA foreign_keys=ON")
                # Conserva i dati correnti prima di attivare il database ripristinato.
                safety = Path(db_path).parent / ("recovery-" + time.strftime("%Y%m%d-%H%M%S") + "-" + uuid.uuid4().hex[:6])
                safety.mkdir()
                snapshot(safety / "archivio.sqlite3")
                if assets.is_dir():
                    shutil.copytree(assets, safety / "assets")
                if (stage / "assets").is_dir():
                    shutil.copytree(stage / "assets", assets, dirs_exist_ok=True)
                with closing(sqlite3.connect(restored_db)) as src, closing(sqlite3.connect(db_path)) as dst:
                    src.backup(dst)
                return {"path": str(stage), "safety": str(safety)}
            except Exception:
                # I file estratti restano nella nuova cartella per consentire il recupero.
                raise
        return launch(work)
