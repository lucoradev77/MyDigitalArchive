"""
Rotte API per Istruzioni, Procedure Casa e Checklist Faccende.
"""

from fastapi import APIRouter, HTTPException
import json
from ..database import get_db
from ..models import HouseholdGuideCreate, HouseholdGuideUpdate

router = APIRouter(prefix="/api", tags=["Istruzioni & Faccende"])


@router.get("/planners/{planner_id}/chores")
def get_household_guides(planner_id: int):
    """Restituisce le guide, manuali e routine della casa per il taccuino specificato."""
    conn = get_db()
    cursor = conn.cursor()
    rows = cursor.execute("""
    SELECT * FROM household_guides
    WHERE planner_id = ?
    ORDER BY id ASC
    """, (planner_id,)).fetchall()
    conn.close()

    guides = []
    for r in rows:
        d = dict(r)
        try:
            d["steps"] = json.loads(d["steps_json"]) if d["steps_json"] else []
        except Exception:
            d["steps"] = []
        guides.append(d)
    return guides


@router.post("/chores")
def create_household_guide(payload: HouseholdGuideCreate):
    """Crea una nuova guida o procedura d'uso/manutenzione."""
    conn = get_db()
    cursor = conn.cursor()

    cursor.execute("""
    INSERT INTO household_guides (planner_id, title, category, frequency, summary, steps_json, content_md)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    """, (
        payload.planner_id,
        payload.title,
        payload.category,
        payload.frequency or "",
        payload.summary or "",
        payload.steps_json or "[]",
        payload.content_md or ""
    ))
    conn.commit()
    new_id = cursor.lastrowid
    conn.close()
    return {"id": new_id, "message": "Guida creata con successo"}


@router.put("/chores/{guide_id}")
def update_household_guide(guide_id: int, payload: HouseholdGuideUpdate):
    """Modifica una procedura esistente."""
    conn = get_db()
    cursor = conn.cursor()

    fields = []
    values = []
    for k, v in payload.dict(exclude_unset=True).items():
        fields.append(f"{k} = ?")
        values.append(v)

    if not fields:
        conn.close()
        return {"id": guide_id}

    values.append(guide_id)
    cursor.execute(f"UPDATE household_guides SET {', '.join(fields)}, updated_at = CURRENT_TIMESTAMP WHERE id = ?", values)
    if cursor.rowcount == 0:
        conn.close()
        raise HTTPException(status_code=404, detail="Guida non trovata")

    conn.commit()
    conn.close()
    return {"id": guide_id, "message": "Guida aggiornata"}


@router.delete("/chores/{guide_id}")
def delete_household_guide(guide_id: int):
    """Elimina una guida."""
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("DELETE FROM household_guides WHERE id = ?", (guide_id,))
    if cursor.rowcount == 0:
        conn.close()
        raise HTTPException(status_code=404, detail="Guida non trovata")
    conn.commit()
    conn.close()
    return {"success": True, "message": "Guida rimossa"}


@router.post("/chores/{guide_id}/toggle-step")
def toggle_guide_step(guide_id: int, step_order: int):
    """Inverte lo stato di completamento (fatto / da fare) di un passaggio della checklist."""
    conn = get_db()
    cursor = conn.cursor()
    row = cursor.execute("SELECT steps_json FROM household_guides WHERE id = ?", (guide_id,)).fetchone()
    if not row:
        conn.close()
        raise HTTPException(status_code=404, detail="Guida non trovata")

    try:
        steps = json.loads(row["steps_json"])
    except Exception:
        steps = []

    for step in steps:
        if step.get("order") == step_order:
            step["done"] = not step.get("done", False)
            break

    new_json = json.dumps(steps)
    cursor.execute("UPDATE household_guides SET steps_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?", (new_json, guide_id))
    conn.commit()
    conn.close()
    return {"steps": steps}


@router.post("/chores/{guide_id}/reset-steps")
def reset_guide_steps(guide_id: int):
    """Ripristina tutte le caselle della checklist come da fare."""
    conn = get_db()
    cursor = conn.cursor()
    row = cursor.execute("SELECT steps_json FROM household_guides WHERE id = ?", (guide_id,)).fetchone()
    if not row:
        conn.close()
        raise HTTPException(status_code=404, detail="Guida non trovata")

    try:
        steps = json.loads(row["steps_json"])
        for s in steps:
            s["done"] = False
    except Exception:
        steps = []

    new_json = json.dumps(steps)
    cursor.execute("UPDATE household_guides SET steps_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?", (new_json, guide_id))
    conn.commit()
    conn.close()
    return {"steps": steps}

