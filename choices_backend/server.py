"""Integrazione locale dei taccuini nel database dell'archivio."""
from contextlib import closing
from pathlib import Path
import sqlite3
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles
from a2wsgi import ASGIMiddleware
from .app import database
from .app.security import PrivatePlannerMiddleware


def create_choices_wsgi(db_path: Path, static_dir: Path, uploads: Path):
    uploads.mkdir(parents=True, exist_ok=True)
    database.DB_PATH = str(db_path)
    database.DB_DIR = str(db_path.parent)
    database.init_db()
    with closing(database.get_db()) as conn, conn:
        conn.execute("""CREATE TABLE IF NOT EXISTS archive_planner_favorites (
            planner_id INTEGER PRIMARY KEY REFERENCES planners(id) ON DELETE CASCADE
        )""")
    from .app.routes import planners, pages, maintenance, chores, deadlines, attachments
    attachments.UPLOAD_DIR = str(uploads)
    app = FastAPI(title="Taccuini")
    app.add_middleware(PrivatePlannerMiddleware)
    for router in (planners.router, pages.router, maintenance.router, chores.router,
                   deadlines.router, attachments.router):
        app.include_router(router)

    @app.get("/")
    def index():
        return FileResponse(static_dir / "index.html", headers={"Cache-Control": "no-store"})

    @app.get("/api/search-index")
    def search_index():
        with closing(database.get_db()) as conn, conn:
            return [dict(row) for row in conn.execute(
                "SELECT id, title FROM planners WHERE COALESCE(is_private, 0)=0 ORDER BY title COLLATE NOCASE")]

    @app.get("/api/favorites")
    def favorites():
        with closing(database.get_db()) as conn, conn:
            return [dict(row) for row in conn.execute(
                "SELECT p.id, p.title, p.color, p.is_private FROM planners p "
                "JOIN archive_planner_favorites f ON f.planner_id=p.id ORDER BY p.title COLLATE NOCASE")]

    @app.post("/api/favorites/{planner_id}")
    def toggle_favorite(planner_id: int):
        with closing(database.get_db()) as conn, conn:
            conn.execute("BEGIN IMMEDIATE")
            if not conn.execute("SELECT 1 FROM planners WHERE id=?", (planner_id,)).fetchone():
                raise HTTPException(404, "Taccuino non trovato")
            exists = conn.execute("SELECT 1 FROM archive_planner_favorites WHERE planner_id=?", (planner_id,)).fetchone()
            if exists:
                conn.execute("DELETE FROM archive_planner_favorites WHERE planner_id=?", (planner_id,))
            else:
                conn.execute("INSERT INTO archive_planner_favorites VALUES (?)", (planner_id,))
        return {"favorite": not bool(exists)}

    @app.get("/api/system/backup")
    def backup():
        target = sqlite3.connect(":memory:")
        try:
            with closing(database.get_db()) as source:
                source.backup(target)
            data = target.serialize()
        finally:
            target.close()
        return Response(data, media_type="application/vnd.sqlite3",
                        headers={"Content-Disposition": 'attachment; filename="archivio.sqlite3"'})

    app.mount("/uploads", StaticFiles(directory=str(uploads)), name="uploads")
    adapter = ASGIMiddleware(app)

    def mounted(environ, start_response):
        environ["SCRIPT_NAME"] = ""
        environ.setdefault("REMOTE_PORT", "0")
        return adapter(environ, start_response)

    return mounted
