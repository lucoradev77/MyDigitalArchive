"""
Modelli di dati Pydantic per l'applicazione 'Scrivania & Agende'.
Definisce le strutture per richieste e risposte API.
"""

from pydantic import BaseModel, Field
from typing import Optional, List, Any


# --- Modelli Planner (Taccuino) ---
class PlannerBase(BaseModel):
    title: str = Field(..., min_length=1, max_length=100, description="Titolo del taccuino")
    category: str = Field(default="Generale", max_length=50, description="Categoria tematica")
    color: str = Field(default="#1e3a8a", description="Colore copertina (esadecimale)")
    pattern: str = Field(default="leather", description="Texture copertina (leather, linen, vintage, moleskine, spiral)")
    accent_color: str = Field(default="#d4af37", description="Colore rilievi o segnalibro")
    description: Optional[str] = Field(default="", description="Breve descrizione dello scopo")
    icon: Optional[str] = Field(default="book", description="Icona identificativa")


class PlannerCreate(PlannerBase):
    private_pin: Optional[str] = Field(default=None, min_length=8, max_length=64)


class PlannerUpdate(BaseModel):
    title: Optional[str] = None
    category: Optional[str] = None
    color: Optional[str] = None
    pattern: Optional[str] = None
    accent_color: Optional[str] = None
    description: Optional[str] = None
    icon: Optional[str] = None


class PlannerResponse(PlannerBase):
    id: int
    created_at: str
    updated_at: str
    pages_count: Optional[int] = 0
    maintenance_count: Optional[int] = 0
    deadlines_count: Optional[int] = 0
    is_private: bool = False


class PlannerPinPayload(BaseModel):
    pin: str = Field(..., min_length=8, max_length=64)


# --- Modelli Pagina (Note & Diario) ---
class PageBase(BaseModel):
    title: str = Field(..., min_length=1, max_length=150)
    date: str = Field(..., description="Data della pagina YYYY-MM-DD")
    content_md: str = Field(default="", description="Contenuto in formato Markdown")
    font_style: str = Field(default="handwriting-1", description="handwriting-1, handwriting-2, handwriting-3, typewriter, serif, sans")
    font_size: str = Field(default="medium", description="small, medium, large")
    ink_color: str = Field(default="#1c2541", description="Colore inchiostro testo")
    paper_style: str = Field(default="ruled", description="ruled, grid, dotted, blank")
    tags: Optional[str] = Field(default="", description="Tag separati da virgola")
    is_favorite: Optional[int] = Field(default=0)


class PageCreate(PageBase):
    planner_id: int


class PageUpdate(BaseModel):
    title: Optional[str] = None
    date: Optional[str] = None
    content_md: Optional[str] = None
    font_style: Optional[str] = None
    font_size: Optional[str] = None
    ink_color: Optional[str] = None
    paper_style: Optional[str] = None
    tags: Optional[str] = None
    is_favorite: Optional[int] = None


class PageResponse(PageBase):
    id: int
    planner_id: int
    created_at: str
    updated_at: str


# --- Modelli Manutenzione Casa ---
class MaintenanceTaskBase(BaseModel):
    title: str = Field(..., min_length=1, max_length=150)
    category: str = Field(default="Generale")
    location: Optional[str] = Field(default="")
    frequency_type: str = Field(default="annuale")
    frequency_months: int = Field(default=12)
    last_done_date: Optional[str] = None
    next_due_date: Optional[str] = None
    technician_name: Optional[str] = None
    technician_phone: Optional[str] = None
    estimated_cost: Optional[float] = 0.0
    notes: Optional[str] = ""
    status: Optional[str] = "ok"  # ok, due_soon, overdue


class MaintenanceTaskCreate(MaintenanceTaskBase):
    planner_id: int


class MaintenanceTaskUpdate(BaseModel):
    title: Optional[str] = None
    category: Optional[str] = None
    location: Optional[str] = None
    frequency_type: Optional[str] = None
    frequency_months: Optional[int] = None
    last_done_date: Optional[str] = None
    next_due_date: Optional[str] = None
    technician_name: Optional[str] = None
    technician_phone: Optional[str] = None
    estimated_cost: Optional[float] = None
    notes: Optional[str] = None
    status: Optional[str] = None


class MaintenanceLogCreate(BaseModel):
    task_id: int
    done_date: str
    cost: Optional[float] = 0.0
    technician: Optional[str] = None
    invoice_ref: Optional[str] = None
    notes: Optional[str] = None
    update_next_due: Optional[bool] = True


# --- Modelli Istruzioni & Faccende Casa ---
class HouseholdGuideBase(BaseModel):
    title: str = Field(..., min_length=1, max_length=150)
    category: str = Field(default="Faccende Domestiche")
    frequency: Optional[str] = Field(default="All'occorrenza")
    summary: Optional[str] = Field(default="")
    steps_json: Optional[str] = Field(default="[]")
    content_md: Optional[str] = Field(default="")


class HouseholdGuideCreate(HouseholdGuideBase):
    planner_id: int


class HouseholdGuideUpdate(BaseModel):
    title: Optional[str] = None
    category: Optional[str] = None
    frequency: Optional[str] = None
    summary: Optional[str] = None
    steps_json: Optional[str] = None
    content_md: Optional[str] = None


# --- Modelli Scadenziario & Finanze ---
class DeadlineBase(BaseModel):
    title: str = Field(..., min_length=1, max_length=150)
    category: str = Field(default="Tasse")
    due_date: str = Field(..., description="Data di scadenza YYYY-MM-DD")
    amount: float = Field(default=0.0)
    is_paid: int = Field(default=0)
    paid_date: Optional[str] = None
    payment_method: Optional[str] = Field(default="Bonifico")
    receipt_filename: Optional[str] = None
    notes: Optional[str] = ""


class DeadlineCreate(DeadlineBase):
    planner_id: int


class DeadlineUpdate(BaseModel):
    title: Optional[str] = None
    category: Optional[str] = None
    due_date: Optional[str] = None
    amount: Optional[float] = None
    is_paid: Optional[int] = None
    paid_date: Optional[str] = None
    payment_method: Optional[str] = None
    receipt_filename: Optional[str] = None
    notes: Optional[str] = None


# --- Modelli Caricamento Allegati (Base64) ---
class AttachmentUploadPayload(BaseModel):
    planner_id: int
    page_id: Optional[int] = None
    filename: str
    mime_type: str
    base64_data: str
    description: Optional[str] = ""

