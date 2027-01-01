"""
Rotte API per Scadenze, Tasse, Tributi e Spese.
"""

from fastapi import APIRouter, HTTPException
from typing import List
from datetime import date, datetime, timedelta
from ..database import get_db
from ..models import DeadlineCreate, DeadlineUpdate

router = APIRouter(prefix="/api", tags=["Scadenziario & Tasse"])


def compute_deadline_status(due_str: str, is_paid: int) -> str:
    if is_paid:
        return "paid"
    if not due_str:
        return "pending"
    try:
        due_date = datetime.strptime(due_str, "%Y-%m-%d").date()
        today = date.today()
        if due_date < today:
            return "overdue"
        elif due_date <= today + timedelta(days=15):
            return "due_soon"
        else:
            return "upcoming"
    except Exception:
        return "pending"


@router.get("/planners/{planner_id}/deadlines")
def get_deadlines(planner_id: int):
    """Restituisce le scadenze del taccuino specificato con calcolo dello stato in tempo reale."""
    conn = get_db()
    cursor = conn.cursor()
    rows = cursor.execute("""
    SELECT * FROM deadlines
    WHERE planner_id = ?
    ORDER BY is_paid ASC, due_date ASC
    """, (planner_id,)).fetchall()

    results = []
    for r in rows:
        d = dict(r)
        d["status"] = compute_deadline_status(d["due_date"], d["is_paid"])
        results.append(d)

    conn.close()
    return results


@router.post("/deadlines")
def create_deadline(payload: DeadlineCreate):
    """Inserisce una nuova scadenza (es. TARI, IMU, bolletta, assicurazione)."""
    conn = get_db()
    cursor = conn.cursor()

    cursor.execute("""
    INSERT INTO deadlines (
        planner_id, title, category, due_date, amount,
        is_paid, paid_date, payment_method, receipt_filename, notes
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, (
        payload.planner_id,
        payload.title,
        payload.category,
        payload.due_date,
        payload.amount,
        payload.is_paid,
        payload.paid_date,
        payload.payment_method or "Bonifico",
        payload.receipt_filename or "",
        payload.notes or ""
    ))
    conn.commit()
    new_id = cursor.lastrowid
    conn.close()
    return {"id": new_id, "message": "Scadenza inserita con successo"}


@router.put("/deadlines/{deadline_id}")
def update_deadline(deadline_id: int, payload: DeadlineUpdate):
    """Modifica i dati di una scadenza."""
    conn = get_db()
    cursor = conn.cursor()

    fields = []
    values = []
    for k, v in payload.dict(exclude_unset=True).items():
        fields.append(f"{k} = ?")
        values.append(v)

    if not fields:
        conn.close()
        return {"id": deadline_id}

    values.append(deadline_id)
    cursor.execute(f"UPDATE deadlines SET {', '.join(fields)} WHERE id = ?", values)
    if cursor.rowcount == 0:
        conn.close()
        raise HTTPException(status_code=404, detail="Scadenza non trovata")

    conn.commit()
    conn.close()
    return {"id": deadline_id, "message": "Scadenza aggiornata"}


@router.delete("/deadlines/{deadline_id}")
def delete_deadline(deadline_id: int):
    """Elimina una scadenza."""
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("DELETE FROM deadlines WHERE id = ?", (deadline_id,))
    if cursor.rowcount == 0:
        conn.close()
        raise HTTPException(status_code=404, detail="Scadenza non trovata")
    conn.commit()
    conn.close()
    return {"success": True, "message": "Scadenza rimossa"}


@router.post("/deadlines/{deadline_id}/toggle-paid")
def toggle_paid_deadline(deadline_id: int):
    """Segna la scadenza come pagata (o riapre il pagamento)."""
    conn = get_db()
    cursor = conn.cursor()
    row = cursor.execute("SELECT is_paid FROM deadlines WHERE id = ?", (deadline_id,)).fetchone()
    if not row:
        conn.close()
        raise HTTPException(status_code=404, detail="Scadenza non trovata")

    new_paid = 0 if row["is_paid"] == 1 else 1
    paid_date = date.today().strftime("%Y-%m-%d") if new_paid == 1 else None

    cursor.execute("UPDATE deadlines SET is_paid = ?, paid_date = ? WHERE id = ?", (new_paid, paid_date, deadline_id))
    conn.commit()
    conn.close()
    return {"id": deadline_id, "is_paid": new_paid, "paid_date": paid_date}

