"""
Rotte API per la Manutenzione della Casa (caldaia, climatizzatori, impianti, ecc.).
"""

from fastapi import APIRouter, HTTPException
from typing import List
from datetime import date, datetime, timedelta
from ..database import get_db
from ..models import MaintenanceTaskCreate, MaintenanceTaskUpdate, MaintenanceLogCreate

router = APIRouter(prefix="/api", tags=["Manutenzione Casa"])


def compute_task_status(task_dict: dict) -> str:
    """Calcola lo stato in tempo reale (overdue, due_soon, ok) in base alla data di scadenza."""
    due_str = task_dict.get("next_due_date")
    if not due_str:
        return "ok"
    try:
        due_date = datetime.strptime(due_str, "%Y-%m-%d").date()
        today = date.today()
        if due_date < today:
            return "overdue"
        elif due_date <= today + timedelta(days=30):
            return "due_soon"
        else:
            return "ok"
    except Exception:
        return "ok"


@router.get("/planners/{planner_id}/maintenance")
def get_maintenance_tasks(planner_id: int):
    """Restituisce tutte le attività di manutenzione per il taccuino specificato con status aggiornato."""
    conn = get_db()
    cursor = conn.cursor()
    rows = cursor.execute("""
    SELECT * FROM maintenance_tasks
    WHERE planner_id = ?
    ORDER BY 
        CASE 
            WHEN next_due_date IS NULL THEN 2 
            ELSE 1 
        END,
        next_due_date ASC
    """, (planner_id,)).fetchall()

    tasks = []
    for r in rows:
        d = dict(r)
        d["computed_status"] = compute_task_status(d)
        tasks.append(d)

    conn.close()
    return tasks


@router.post("/maintenance")
def create_maintenance_task(payload: MaintenanceTaskCreate):
    """Crea una nuova scheda di manutenzione programmata o straordinaria."""
    conn = get_db()
    cursor = conn.cursor()

    cursor.execute("""
    INSERT INTO maintenance_tasks (
        planner_id, title, category, location, frequency_type,
        frequency_months, last_done_date, next_due_date, technician_name,
        technician_phone, estimated_cost, notes, status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, (
        payload.planner_id,
        payload.title,
        payload.category,
        payload.location or "",
        payload.frequency_type,
        payload.frequency_months,
        payload.last_done_date,
        payload.next_due_date,
        payload.technician_name or "",
        payload.technician_phone or "",
        payload.estimated_cost or 0.0,
        payload.notes or "",
        payload.status or "ok"
    ))
    conn.commit()
    new_id = cursor.lastrowid
    conn.close()

    return {"id": new_id, "message": "Attività di manutenzione creata"}


@router.put("/maintenance/{task_id}")
def update_maintenance_task(task_id: int, payload: MaintenanceTaskUpdate):
    """Aggiorna i dettagli di una manutenzione."""
    conn = get_db()
    cursor = conn.cursor()

    fields = []
    values = []
    for k, v in payload.dict(exclude_unset=True).items():
        fields.append(f"{k} = ?")
        values.append(v)

    if not fields:
        conn.close()
        return {"id": task_id, "message": "Nessun dato da aggiornare"}

    values.append(task_id)
    cursor.execute(f"UPDATE maintenance_tasks SET {', '.join(fields)} WHERE id = ?", values)
    if cursor.rowcount == 0:
        conn.close()
        raise HTTPException(status_code=404, detail="Attività non trovata")

    conn.commit()
    conn.close()
    return {"id": task_id, "message": "Manutenzione aggiornata"}


@router.delete("/maintenance/{task_id}")
def delete_maintenance_task(task_id: int):
    """Elimina una scheda di manutenzione."""
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("DELETE FROM maintenance_tasks WHERE id = ?", (task_id,))
    if cursor.rowcount == 0:
        conn.close()
        raise HTTPException(status_code=404, detail="Attività non trovata")
    conn.commit()
    conn.close()
    return {"success": True, "message": "Manutenzione rimossa"}


@router.post("/maintenance/{task_id}/log")
def add_maintenance_log(task_id: int, payload: MaintenanceLogCreate):
    """Registra l'avvenuto intervento di manutenzione e calcola la data del prossimo intervento."""
    conn = get_db()
    cursor = conn.cursor()

    task = cursor.execute("SELECT * FROM maintenance_tasks WHERE id = ?", (task_id,)).fetchone()
    if not task:
        conn.close()
        raise HTTPException(status_code=404, detail="Attività non trovata")

    # Inserisci nel registro storico
    cursor.execute("""
    INSERT INTO maintenance_logs (task_id, done_date, cost, technician, invoice_ref, notes)
    VALUES (?, ?, ?, ?, ?, ?)
    """, (
        task_id,
        payload.done_date,
        payload.cost or 0.0,
        payload.technician or task["technician_name"],
        payload.invoice_ref or "",
        payload.notes or ""
    ))

    # Calcola la prossima scadenza
    next_due = task["next_due_date"]
    if payload.update_next_due and task["frequency_months"] > 0:
        try:
            done_dt = datetime.strptime(payload.done_date, "%Y-%m-%d").date()
            # Stima 30 giorni per mese
            new_due_dt = done_dt + timedelta(days=int(task["frequency_months"] * 30.4375))
            next_due = new_due_dt.strftime("%Y-%m-%d")
        except Exception:
            pass

    cursor.execute("""
    UPDATE maintenance_tasks
    SET last_done_date = ?, next_due_date = ?, status = 'ok'
    WHERE id = ?
    """, (payload.done_date, next_due, task_id))

    conn.commit()
    conn.close()
    return {"success": True, "next_due_date": next_due, "message": "Intervento registrato con successo"}


@router.get("/maintenance/{task_id}/logs")
def get_task_logs(task_id: int):
    """Restituisce lo storico degli interventi effettuati per la manutenzione."""
    conn = get_db()
    cursor = conn.cursor()
    rows = cursor.execute("""
    SELECT * FROM maintenance_logs
    WHERE task_id = ?
    ORDER BY done_date DESC, id DESC
    """, (task_id,)).fetchall()
    conn.close()
    return [dict(r) for r in rows]

