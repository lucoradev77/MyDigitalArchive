"""
Rotte API per la gestione di Sistema, Backup e Ripristino del database SQLite.
"""

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel
import os
import shutil
import base64
from datetime import datetime
from ..database import DB_PATH, get_db, init_db, seed_sample_data

router = APIRouter(prefix="/api/system", tags=["Sistema & Backup"])


class RestorePayload(BaseModel):
    base64_data: str


class ResetMockDataPayload(BaseModel):
    recreate_mocks: bool = False


@router.get("/backup")
def backup_database():
    """Scarica una copia esatta del database SQLite locale."""
    if not os.path.exists(DB_PATH):
        raise HTTPException(status_code=404, detail="Database non trovato")

    timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    download_filename = f"backup_agende_{timestamp}.db"

    return FileResponse(
        path=DB_PATH,
        filename=download_filename,
        media_type="application/vnd.sqlite3",
        headers={"Content-Disposition": f'attachment; filename="{download_filename}"'}
    )


@router.post("/restore")
def restore_database(payload: RestorePayload):
    """Ripristina il database SQLite da un file di backup caricato dall'utente."""
    try:
        raw_b64 = payload.base64_data
        if "," in raw_b64:
            _, raw_b64 = raw_b64.split(",", 1)

        db_bytes = base64.b64decode(raw_b64)

        # Verifica header SQLite standard
        if not db_bytes.startswith(b"SQLite format 3\x00"):
            raise HTTPException(
                status_code=400,
                detail="Il file caricato non sembra essere un database SQLite valido (firma mancante)."
            )

        # Crea un backup di sicurezza dell'attuale DB prima di sovrascriverlo
        if os.path.exists(DB_PATH):
            shutil.copyfile(DB_PATH, DB_PATH + ".safety.bak")

        # Sovrascrivi il database
        with open(DB_PATH, "wb") as f:
            f.write(db_bytes)

        # Inizializza/verifica il database ripristinato
        init_db()

        return {
            "success": True,
            "message": "Database ripristinato con successo! I dati sono stati aggiornati."
        }

    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Errore durante il ripristino: {str(e)}")


@router.post("/reset-mock-data")
def reset_mock_data(payload: ResetMockDataPayload):
    """Svuota tutti i taccuini e, su richiesta, ricrea i dati dimostrativi."""
    if os.path.exists(DB_PATH):
        timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
        safety_path = f"{DB_PATH}.{timestamp}.safety.bak"
        shutil.copy2(DB_PATH, safety_path)

    conn = get_db()
    try:
        cursor = conn.cursor()
        cursor.execute("PRAGMA foreign_keys = OFF")
        for table in (
            "attachments",
            "maintenance_logs",
            "maintenance_tasks",
            "household_guides",
            "deadlines",
            "pages",
            "planners",
        ):
            cursor.execute(f"DELETE FROM {table}")
        cursor.execute("DELETE FROM sqlite_sequence")

        if payload.recreate_mocks:
            seed_sample_data(conn)
        else:
            conn.commit()

        cursor.execute("PRAGMA foreign_keys = ON")
    except Exception:
        conn.rollback()
        raise HTTPException(status_code=500, detail="Non è stato possibile reimpostare i taccuini.")
    finally:
        conn.close()

    # Elimina i file fisici dopo la commit: così il database resta consistente
    # anche se la rimozione di qualche file non è possibile.
    upload_dir = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(__file__))), "uploads")
    if os.path.isdir(upload_dir):
        for filename in os.listdir(upload_dir):
            path = os.path.join(upload_dir, filename)
            if os.path.isfile(path):
                try:
                    os.remove(path)
                except OSError:
                    pass

    return {
        "success": True,
        "message": "Taccuini svuotati e dati MOCK ricreati." if payload.recreate_mocks else "Tutti i taccuini e i relativi dati sono stati rimossi."
    }

