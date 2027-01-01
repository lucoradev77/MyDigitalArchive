"""
Rotte API per la gestione dei Taccuini (Planners) e riepilogo Scrivania.
"""

from fastapi import APIRouter, HTTPException, Depends, Header, Request
from typing import List
import sqlite3
from datetime import date
from ..database import get_db
from ..models import PlannerCreate, PlannerUpdate, PlannerResponse
from ..models import PlannerPinPayload
from ..security import unlock_planner, derive_pin_material
import base64
import secrets

router = APIRouter(prefix="/api", tags=["Taccuini"])


@router.get("/planners", response_model=List[PlannerResponse])
def get_planners():
    """Restituisce l'elenco di tutti i taccuini presenti sulla scrivania con le relative statistiche."""
    conn = get_db()
    cursor = conn.cursor()

    query = """
    SELECT 
        p.*,
        (SELECT COUNT(*) FROM pages WHERE planner_id = p.id) as pages_count,
        (SELECT COUNT(*) FROM maintenance_tasks WHERE planner_id = p.id) as maintenance_count,
        (SELECT COUNT(*) FROM deadlines WHERE planner_id = p.id AND is_paid = 0) as deadlines_count
    FROM planners p
    ORDER BY p.updated_at DESC, p.id ASC;
    """
    rows = cursor.execute(query).fetchall()
    conn.close()
    result = [dict(row) for row in rows]
    for item in result:
        item.pop("pin_salt", None)
        item.pop("pin_verifier", None)
    return result


@router.get("/planners/{planner_id}", response_model=PlannerResponse)
def get_planner(planner_id: int):
    """Restituisce le informazioni di un singolo taccuino."""
    conn = get_db()
    cursor = conn.cursor()
    query = """
    SELECT 
        p.*,
        (SELECT COUNT(*) FROM pages WHERE planner_id = p.id) as pages_count,
        (SELECT COUNT(*) FROM maintenance_tasks WHERE planner_id = p.id) as maintenance_count,
        (SELECT COUNT(*) FROM deadlines WHERE planner_id = p.id AND is_paid = 0) as deadlines_count
    FROM planners p
    WHERE p.id = ?;
    """
    row = cursor.execute(query, (planner_id,)).fetchone()
    conn.close()
    if not row:
        raise HTTPException(status_code=404, detail="Taccuino non trovato")
    result = dict(row)
    result.pop("pin_salt", None)
    result.pop("pin_verifier", None)
    return result


@router.post("/planners", response_model=PlannerResponse)
def create_planner(payload: PlannerCreate, request: Request):
    """Crea un nuovo taccuino da posizionare sulla scrivania."""
    conn = get_db()
    cursor = conn.cursor()

    is_private = payload.private_pin is not None
    if is_private:
        import ipaddress
        try:
            if not request.client or not ipaddress.ip_address(request.client.host).is_loopback:
                raise HTTPException(status_code=403, detail="Crea il taccuino privato dal browser locale del PC")
        except ValueError:
            raise HTTPException(status_code=403, detail="Crea il taccuino privato dal browser locale del PC")
    if is_private and len(payload.private_pin) < 8:
        conn.close()
        raise HTTPException(status_code=400, detail="Il PIN deve contenere almeno 8 caratteri")
    title = "Taccuino Privato" if is_private else payload.title
    category = "Privato" if is_private else payload.category
    salt = secrets.token_bytes(16) if is_private else None
    key_verifier = derive_pin_material(payload.private_pin, salt)[1] if is_private else None

    if is_private:
        conn.execute("BEGIN IMMEDIATE")
        already_exists = conn.execute("SELECT 1 FROM planners WHERE is_private = 1 LIMIT 1").fetchone()
        if already_exists:
            conn.close()
            raise HTTPException(status_code=409, detail="Esiste già un taccuino privato. È consentito crearne uno solo.")

    cursor.execute("""
    INSERT INTO planners (title, category, color, pattern, accent_color, description, icon, is_private, pin_salt, pin_verifier)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, (
        title,
        category,
        payload.color,
        payload.pattern,
        payload.accent_color,
        "Taccuino con pagine protette da PIN" if is_private else payload.description,
        payload.icon,
        1 if is_private else 0,
        base64.b64encode(salt).decode("ascii") if salt else None,
        base64.b64encode(key_verifier).decode("ascii") if key_verifier else None,
    ))
    conn.commit()
    new_id = cursor.lastrowid
    conn.close()
    return get_planner(new_id)


@router.post("/planners/{planner_id}/unlock")
def unlock_private_planner(planner_id: int, payload: PlannerPinPayload, request: Request):
    import ipaddress
    client_host = request.client.host if request.client else ""
    try:
        if not ipaddress.ip_address(client_host).is_loopback:
            raise HTTPException(status_code=403, detail="Sblocca il taccuino privato dal browser locale del PC")
    except ValueError:
        raise HTTPException(status_code=403, detail="Sblocca il taccuino privato dal browser locale del PC")
    return {"token": unlock_planner(planner_id, payload.pin)}


@router.post("/planners/{planner_id}/lock")
def lock_private_planner(planner_id: int, x_planner_token: str | None = Header(None)):
    from ..security import _sessions
    session = _sessions.get(x_planner_token or "")
    if session and session["planner_id"] == planner_id:
        _sessions.pop(x_planner_token, None)
    return {"success": True}


def _validate_private_token(planner_id: int, token: str | None) -> None:
    from ..security import session_for
    conn = get_db()
    row = conn.execute("SELECT is_private FROM planners WHERE id = ?", (planner_id,)).fetchone()
    conn.close()
    if row and row["is_private"] and not session_for(planner_id, token):
        raise HTTPException(status_code=423, detail="Sblocca il taccuino prima di modificarlo")


@router.put("/planners/{planner_id}", response_model=PlannerResponse)
def update_planner(planner_id: int, payload: PlannerUpdate, x_planner_token: str | None = Header(None)):
    """Aggiorna i parametri di un taccuino esistente."""
    _validate_private_token(planner_id, x_planner_token)
    conn = get_db()
    cursor = conn.cursor()

    fields = []
    values = []
    for k, v in payload.dict(exclude_unset=True).items():
        fields.append(f"{k} = ?")
        values.append(v)

    if not fields:
        conn.close()
        return get_planner(planner_id)

    values.append(planner_id)
    cursor.execute(f"""
    UPDATE planners
    SET {', '.join(fields)}, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
    """, values)
    conn.commit()
    conn.close()
    return get_planner(planner_id)


@router.delete("/planners/{planner_id}")
def delete_planner(planner_id: int, x_planner_token: str | None = Header(None)):
    """Elimina un taccuino e tutte le sue pagine, manutenzioni e dati collegati."""
    _validate_private_token(planner_id, x_planner_token)
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("DELETE FROM planners WHERE id = ?", (planner_id,))
    if cursor.rowcount == 0:
        conn.close()
        raise HTTPException(status_code=404, detail="Taccuino non trovato")
    conn.commit()
    conn.close()
    return {"success": True, "message": "Taccuino eliminato con successo"}


@router.get("/desk/summary")
def get_desk_summary():
    """Riepilogo globale per lo schermo del PC sulla scrivania."""
    conn = get_db()
    cursor = conn.cursor()
    today_str = date.today().strftime("%Y-%m-%d")

    planners_count = cursor.execute("SELECT COUNT(*) as c FROM planners").fetchone()["c"]
    pages_count = cursor.execute("SELECT COUNT(*) as c FROM pages").fetchone()["c"]
    
    # Scadenze non pagate
    unpaid_deadlines = cursor.execute("""
    SELECT d.*, p.title as planner_title, p.color as planner_color
    FROM deadlines d
    JOIN planners p ON d.planner_id = p.id
    WHERE d.is_paid = 0
    ORDER BY d.due_date ASC
    LIMIT 5
    """).fetchall()

    # Manutenzioni imminenti o scadute
    urgent_maintenance = cursor.execute("""
    SELECT m.*, p.title as planner_title, p.color as planner_color
    FROM maintenance_tasks m
    JOIN planners p ON m.planner_id = p.id
    WHERE m.next_due_date IS NOT NULL
    ORDER BY m.next_due_date ASC
    LIMIT 5
    """).fetchall()

    # Ultime pagine modificate
    recent_pages = cursor.execute("""
    SELECT pg.id, pg.title, pg.date, pg.planner_id, p.title as planner_title, p.color as planner_color
    FROM pages pg
    JOIN planners p ON pg.planner_id = p.id
    ORDER BY pg.updated_at DESC
    LIMIT 4
    """).fetchall()

    conn.close()

    return {
        "planners_count": planners_count,
        "pages_count": pages_count,
        "today": today_str,
        "upcoming_deadlines": [dict(r) for r in unpaid_deadlines],
        "urgent_maintenance": [dict(r) for r in urgent_maintenance],
        "recent_pages": [dict(r) for r in recent_pages]
    }

