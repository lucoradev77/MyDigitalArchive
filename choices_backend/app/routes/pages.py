"""
Rotte API per la gestione delle Pagine / Note dell'Agenda con supporto Markdown e formattazione.
"""

from fastapi import APIRouter, HTTPException, Query, Header
from typing import List, Optional
from ..database import get_db
from ..models import PageCreate, PageUpdate, PageResponse
from ..security import require_private_access, encrypt_page, decrypt_page

router = APIRouter(prefix="/api", tags=["Pagine & Diario"])


@router.get("/planners/{planner_id}/pages", response_model=List[PageResponse])
def get_pages(
    planner_id: int,
    q: Optional[str] = Query(None, description="Cerca per testo nel titolo, contenuto o tag"),
    tag: Optional[str] = Query(None, description="Filtra per tag specifico"),
    favorite_only: bool = Query(False, description="Filtra solo i segnalibri/preferiti"),
    sort_by: str = Query("date_desc", description="date_desc, date_asc, title_asc, updated_desc"),
    x_planner_token: Optional[str] = Header(None)
):
    """Restituisce le pagine del taccuino specificato con supporto a ricerca, filtri per tag e ordinamento per data."""
    conn = get_db()
    cursor = conn.cursor()

    key = require_private_access(planner_id, x_planner_token)
    conditions = ["planner_id = ?"]
    params = [planner_id]

    if key is None and isinstance(q, str) and q.strip():
        search_term = f"%{q.strip()}%"
        conditions.append("(title LIKE ? OR content_md LIKE ? OR tags LIKE ?)")
        params.extend([search_term, search_term, search_term])

    if key is None and isinstance(tag, str) and tag.strip():
        tag_term = f"%{tag.strip()}%"
        conditions.append("tags LIKE ?")
        params.append(tag_term)

    if key is None and favorite_only is True:
        conditions.append("is_favorite = 1")

    # Ordinamento
    order_clause = "date DESC, id DESC"
    if sort_by == "date_asc":
        order_clause = "date ASC, id ASC"
    elif sort_by == "title_asc":
        order_clause = "title COLLATE NOCASE ASC"
    elif sort_by == "updated_desc":
        order_clause = "updated_at DESC"

    query = f"""
    SELECT * FROM pages
    WHERE {' AND '.join(conditions)}
    ORDER BY {order_clause};
    """
    rows = cursor.execute(query, params).fetchall()
    conn.close()
    results = []
    for row in rows:
        item = dict(row)
        if key is not None:
            item.update(decrypt_page(item["protected_payload"], key))
        results.append(item)
    if key is not None:
        if q and q.strip():
            needle = q.strip().casefold()
            results = [r for r in results if needle in r["title"].casefold() or needle in r["content_md"].casefold() or needle in (r.get("tags") or "").casefold()]
        if tag and tag.strip():
            needle = tag.strip().casefold()
            results = [r for r in results if needle in (r.get("tags") or "").casefold()]
        if favorite_only:
            results = [r for r in results if r.get("is_favorite") == 1]
        if sort_by == "date_asc":
            results.sort(key=lambda r: (r["date"], r["id"]))
        elif sort_by == "title_asc":
            results.sort(key=lambda r: r["title"].casefold())
        elif sort_by == "updated_desc":
            results.sort(key=lambda r: r["updated_at"], reverse=True)
        else:
            results.sort(key=lambda r: (r["date"], r["id"]), reverse=True)
    return results


@router.get("/pages/{page_id}", response_model=PageResponse)
def get_page(page_id: int, x_planner_token: Optional[str] = Header(None)):
    """Restituisce i dettagli completi di una singola pagina."""
    conn = get_db()
    cursor = conn.cursor()
    row = cursor.execute("SELECT * FROM pages WHERE id = ?", (page_id,)).fetchone()
    planner_id = row["planner_id"] if row else None
    key = require_private_access(planner_id, x_planner_token) if planner_id else None
    conn.close()
    if not row:
        raise HTTPException(status_code=404, detail="Pagina non trovata")
    result = dict(row)
    if key is not None:
        result.update(decrypt_page(result["protected_payload"], key))
    return result


@router.post("/pages", response_model=PageResponse)
def create_page(payload: PageCreate, x_planner_token: Optional[str] = Header(None)):
    """Crea una nuova pagina nel taccuino specificato."""
    conn = get_db()
    cursor = conn.cursor()

    # Verifica esistenza del taccuino
    planner = cursor.execute("SELECT id FROM planners WHERE id = ?", (payload.planner_id,)).fetchone()
    if not planner:
        conn.close()
        raise HTTPException(status_code=404, detail="Taccuino genitore non trovato")

    key = require_private_access(payload.planner_id, x_planner_token)
    protected_payload = None
    stored_values = (payload.title, payload.date, payload.content_md, payload.font_style, payload.font_size, payload.ink_color, payload.paper_style, payload.tags or "", payload.is_favorite or 0)
    if key is not None:
        protected_payload = encrypt_page({"title": payload.title, "date": payload.date, "content_md": payload.content_md, "font_style": payload.font_style, "font_size": payload.font_size, "ink_color": payload.ink_color, "paper_style": payload.paper_style, "tags": payload.tags or "", "is_favorite": payload.is_favorite or 0}, key)
        stored_values = ("Pagina protetta", "1970-01-01", "", "handwriting-1", "medium", "#1c2541", "ruled", "", 0)

    cursor.execute("""
    INSERT INTO pages (
        planner_id, title, date, content_md, font_style, font_size,
        ink_color, paper_style, tags, is_favorite, protected_payload
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, (
        payload.planner_id,
        *stored_values,
        protected_payload
    ))
    conn.commit()
    new_id = cursor.lastrowid

    # Aggiorna updated_at del taccuino
    cursor.execute("UPDATE planners SET updated_at = CURRENT_TIMESTAMP WHERE id = ?", (payload.planner_id,))
    conn.commit()
    conn.close()
    return get_page(new_id, x_planner_token)


@router.put("/pages/{page_id}", response_model=PageResponse)
def update_page(page_id: int, payload: PageUpdate, x_planner_token: Optional[str] = Header(None)):
    """Modifica il contenuto, font, data o titolo della pagina."""
    conn = get_db()
    cursor = conn.cursor()

    page_row = cursor.execute("SELECT * FROM pages WHERE id = ?", (page_id,)).fetchone()
    if not page_row:
        conn.close()
        raise HTTPException(status_code=404, detail="Pagina non trovata")
    key = require_private_access(page_row["planner_id"], x_planner_token)
    if key is not None:
        current = decrypt_page(page_row["protected_payload"], key)
        current.update(payload.model_dump(exclude_unset=True))
        blob = encrypt_page(current, key)
        cursor.execute("UPDATE pages SET protected_payload = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?", (blob, page_id))
        conn.commit()
        conn.close()
        return get_page(page_id, x_planner_token)

    fields = []
    values = []
    for k, v in payload.dict(exclude_unset=True).items():
        fields.append(f"{k} = ?")
        values.append(v)

    if not fields:
        conn.close()
        return get_page(page_id)

    values.append(page_id)
    cursor.execute(f"""
    UPDATE pages
    SET {', '.join(fields)}, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
    """, values)

    if cursor.rowcount == 0:
        conn.close()
        raise HTTPException(status_code=404, detail="Pagina non trovata")

    # Aggiorna anche updated_at del planner
    cursor.execute("""
    UPDATE planners SET updated_at = CURRENT_TIMESTAMP
    WHERE id = (SELECT planner_id FROM pages WHERE id = ?)
    """, (page_id,))

    conn.commit()
    conn.close()
    return get_page(page_id)


@router.delete("/pages/{page_id}")
def delete_page(page_id: int, x_planner_token: Optional[str] = Header(None)):
    """Elimina definitivamente una pagina dal taccuino."""
    conn = get_db()
    cursor = conn.cursor()
    row = cursor.execute("SELECT planner_id FROM pages WHERE id = ?", (page_id,)).fetchone()
    if row:
        require_private_access(row["planner_id"], x_planner_token)
    cursor.execute("DELETE FROM pages WHERE id = ?", (page_id,))
    if cursor.rowcount == 0:
        conn.close()
        raise HTTPException(status_code=404, detail="Pagina non trovata")
    conn.commit()
    conn.close()
    return {"success": True, "message": "Pagina rimossa con successo"}


@router.post("/pages/{page_id}/toggle-favorite")
def toggle_favorite(page_id: int, x_planner_token: Optional[str] = Header(None)):
    """Attiva o disattiva il segnalibro (preferito) della pagina."""
    conn = get_db()
    cursor = conn.cursor()
    row = cursor.execute("SELECT is_favorite FROM pages WHERE id = ?", (page_id,)).fetchone()
    owner = cursor.execute("SELECT planner_id, protected_payload FROM pages WHERE id = ?", (page_id,)).fetchone()
    if not row:
        conn.close()
        raise HTTPException(status_code=404, detail="Pagina non trovata")

    key = require_private_access(owner["planner_id"], x_planner_token)
    if key is not None:
        current = decrypt_page(owner["protected_payload"], key)
        new_val = 0 if current.get("is_favorite") == 1 else 1
        current["is_favorite"] = new_val
        cursor.execute("UPDATE pages SET protected_payload = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?", (encrypt_page(current, key), page_id))
        conn.commit()
        conn.close()
        return {"id": page_id, "is_favorite": new_val}
    new_val = 0 if row["is_favorite"] == 1 else 1
    cursor.execute("UPDATE pages SET is_favorite = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?", (new_val, page_id))
    conn.commit()
    conn.close()
    return {"id": page_id, "is_favorite": new_val}
