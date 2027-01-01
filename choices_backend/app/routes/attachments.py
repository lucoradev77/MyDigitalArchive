"""
Rotte API per il caricamento e la gestione di immagini e allegati (documenti, scontrini, fatture).
Supporta upload tramite payload Base64 sicuro senza richiedere librerie esterne multipart.
"""

from fastapi import APIRouter, HTTPException
import base64
import os
import uuid
import re
from urllib.parse import quote
from datetime import datetime
from ..database import get_db
from ..models import AttachmentUploadPayload

router = APIRouter(prefix="/api/attachments", tags=["Allegati & Immagini"])

UPLOAD_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(__file__))), "uploads")


@router.get("/planner/{planner_id}")
def get_planner_attachments(planner_id: int):
    """Restituisce l'elenco dei file e delle immagini allegati al taccuino."""
    conn = get_db()
    cursor = conn.cursor()
    rows = cursor.execute("""
    SELECT a.*, p.title as page_title
    FROM attachments a
    LEFT JOIN pages p ON a.page_id = p.id
    WHERE a.planner_id = ?
    ORDER BY a.created_at DESC
    """, (planner_id,)).fetchall()
    conn.close()

    items = []
    for r in rows:
        d = dict(r)
        d["url"] = f"/uploads/{d['stored_filename']}"
        items.append(d)
    return items


@router.post("/upload")
def upload_file(payload: AttachmentUploadPayload):
    """Salva un file inviato in base64 e ne registra i metadati nel database."""
    try:
        # Pulisci il formato data URI se presente (es. data:image/png;base64,....)
        b64_str = payload.base64_data
        if "," in b64_str:
            header, b64_str = b64_str.split(",", 1)

        file_bytes = base64.b64decode(b64_str)
        file_size = len(file_bytes)

        # Genera un nome file univoco e sicuro
        orig_ext = os.path.splitext(payload.filename)[1].lower()
        if not orig_ext:
            if "image/png" in payload.mime_type:
                orig_ext = ".png"
            elif "image/jpeg" in payload.mime_type:
                orig_ext = ".jpg"
            elif "image/webp" in payload.mime_type:
                orig_ext = ".webp"
            elif "pdf" in payload.mime_type:
                orig_ext = ".pdf"
            else:
                orig_ext = ".dat"

        # Sanifica nome originale per prefisso
        clean_name = re.sub(r'[^a-zA-Z0-9_\-.]', '_', payload.filename)
        unique_prefix = uuid.uuid4().hex[:10]
        stored_filename = f"{unique_prefix}_{clean_name}"
        if not stored_filename.endswith(orig_ext):
            stored_filename += orig_ext

        dest_path = os.path.join(UPLOAD_DIR, stored_filename)
        with open(dest_path, "wb") as f:
            f.write(file_bytes)

        # Inserisci nel database
        conn = get_db()
        cursor = conn.cursor()
        cursor.execute("""
        INSERT INTO attachments (planner_id, page_id, filename, stored_filename, file_size, mime_type, description)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        """, (
            payload.planner_id,
            payload.page_id,
            payload.filename,
            stored_filename,
            file_size,
            payload.mime_type,
            payload.description or ""
        ))
        conn.commit()
        att_id = cursor.lastrowid
        conn.close()

        file_url = f"/uploads/{quote(stored_filename)}"

        return {
            "id": att_id,
            "filename": payload.filename,
            "stored_filename": stored_filename,
            "url": file_url,
            "file_size": file_size,
            "mime_type": payload.mime_type,
            "is_image": payload.mime_type.startswith("image/"),
            "markdown_tag": f"![{payload.filename}]({file_url})" if payload.mime_type.startswith("image/") else f"[{payload.filename}]({file_url})"
        }

    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Errore nel salvataggio del file: {str(e)}")


@router.delete("/{attachment_id}")
def delete_attachment(attachment_id: int):
    """Elimina un allegato dal disco e dal database."""
    conn = get_db()
    cursor = conn.cursor()
    row = cursor.execute("SELECT stored_filename FROM attachments WHERE id = ?", (attachment_id,)).fetchone()
    if not row:
        conn.close()
        raise HTTPException(status_code=404, detail="Allegato non trovato")

    stored_name = row["stored_filename"]
    cursor.execute("DELETE FROM attachments WHERE id = ?", (attachment_id,))
    conn.commit()
    conn.close()

    # Rimuovi file da disco se presente
    file_path = os.path.join(UPLOAD_DIR, stored_name)
    if os.path.exists(file_path):
        try:
            os.remove(file_path)
        except Exception:
            pass

    return {"success": True, "message": "Allegato eliminato"}

