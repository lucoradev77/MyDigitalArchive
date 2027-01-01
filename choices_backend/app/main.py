"""
Applicazione Principale FastAPI per 'Scrivania & Agende'.
Coordina API, database e serving dei file statici.
"""

from fastapi import FastAPI, Request
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse, HTMLResponse
import os
from .database import init_db
from .routes import planners, pages, maintenance, chores, deadlines, attachments, system
from .security import PrivatePlannerMiddleware

# Inizializza database
init_db()

app = FastAPI(
    title="Scrivania & Agende",
    description="Sistema personale di gestione taccuini, scadenziario e manutenzione casa",
    version="1.0.0"
)
app.add_middleware(PrivatePlannerMiddleware)

BASE_DIR = os.path.dirname(os.path.dirname(__file__))
STATIC_DIR = os.path.join(BASE_DIR, "static")
UPLOADS_DIR = os.path.join(BASE_DIR, "uploads")

# Monta cartelle statiche
app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")
app.mount("/uploads", StaticFiles(directory=UPLOADS_DIR), name="uploads")

# Registra router API
app.include_router(planners.router)
app.include_router(pages.router)
app.include_router(maintenance.router)
app.include_router(chores.router)
app.include_router(deadlines.router)
app.include_router(attachments.router)
app.include_router(system.router)


@app.get("/", response_class=HTMLResponse)
def read_root():
    """Restituisce l'interfaccia principale dell'applicazione (Scrivania con PC e Taccuini)."""
    index_file = os.path.join(STATIC_DIR, "index.html")
    if os.path.exists(index_file):
        with open(index_file, "r", encoding="utf-8") as f:
            return HTMLResponse(
                content=f.read(),
                headers={"Cache-Control": "no-store, no-cache, must-revalidate, max-age=0"},
            )
    return HTMLResponse("<h1>Scrivania & Agende</h1><p>Interfaccia in fase di caricamento...</p>")


@app.get("/favicon.ico", include_in_schema=False)
def favicon():
    """Serve l'icona del sito dal percorso standard richiesto dai browser."""
    favicon_file = os.path.join(os.path.dirname(__file__), "favicon.ico")
    return FileResponse(favicon_file, media_type="image/x-icon")


@app.get("/api/health")
def health_check():
    return {"status": "ok", "app": "Scrivania & Agende"}

