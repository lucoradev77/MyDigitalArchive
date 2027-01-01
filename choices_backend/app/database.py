"""
Gestore del Database SQLite per 'Scrivania & Agende' (The Choices).
Inizializzazione delle tabelle e popolamento con dati di esempio in italiano.
"""

import sqlite3
import os
import json
from datetime import datetime, date, timedelta

DB_DIR = os.path.join(os.path.dirname(os.path.dirname(__file__)), "data")
DB_PATH = os.path.join(DB_DIR, "planners.db")


def get_db():
    """Restituisce una connessione al database SQLite configurata con row_factory e foreign keys."""
    os.makedirs(DB_DIR, exist_ok=True)
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    return conn


def init_db():
    """Inizializza le tabelle del database se non esistono."""
    conn = get_db()
    cursor = conn.cursor()

    # Tabella Planners (Taccuini / Agende sulla scrivania)
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS planners (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        category TEXT NOT NULL,
        color TEXT NOT NULL,
        pattern TEXT DEFAULT 'leather',
        accent_color TEXT DEFAULT '#d4af37',
        description TEXT,
        icon TEXT DEFAULT 'book',
        is_private INTEGER NOT NULL DEFAULT 0,
        pin_salt TEXT,
        pin_verifier TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """)

    # Tabella Pagine (Note, diario, documenti con Markdown e stile grafia)
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS pages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        planner_id INTEGER NOT NULL REFERENCES planners(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        date TEXT NOT NULL,
        content_md TEXT NOT NULL,
        font_style TEXT DEFAULT 'handwriting-1',
        font_size TEXT DEFAULT 'medium',
        ink_color TEXT DEFAULT '#1c2541',
        paper_style TEXT DEFAULT 'ruled',
        tags TEXT DEFAULT '',
        is_favorite INTEGER DEFAULT 0,
        protected_payload TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """)

    # Tabella Attività di Manutenzione Casa
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS maintenance_tasks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        planner_id INTEGER NOT NULL REFERENCES planners(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        category TEXT NOT NULL,
        location TEXT,
        frequency_type TEXT DEFAULT 'annuale',
        frequency_months INTEGER DEFAULT 12,
        last_done_date TEXT,
        next_due_date TEXT,
        technician_name TEXT,
        technician_phone TEXT,
        estimated_cost REAL DEFAULT 0.0,
        notes TEXT,
        status TEXT DEFAULT 'ok',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """)

    # Storico interventi di manutenzione
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS maintenance_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id INTEGER NOT NULL REFERENCES maintenance_tasks(id) ON DELETE CASCADE,
        done_date TEXT NOT NULL,
        cost REAL DEFAULT 0.0,
        technician TEXT,
        invoice_ref TEXT,
        notes TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """)

    # Tabella Istruzioni & Faccende Domestiche
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS household_guides (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        planner_id INTEGER NOT NULL REFERENCES planners(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        category TEXT NOT NULL,
        frequency TEXT,
        summary TEXT,
        steps_json TEXT DEFAULT '[]',
        content_md TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """)

    # Tabella Scadenziario & Pagamenti
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS deadlines (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        planner_id INTEGER NOT NULL REFERENCES planners(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        category TEXT NOT NULL,
        due_date TEXT NOT NULL,
        amount REAL DEFAULT 0.0,
        is_paid INTEGER DEFAULT 0,
        paid_date TEXT,
        payment_method TEXT DEFAULT 'Bonifico',
        receipt_filename TEXT,
        notes TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """)

    # Tabella Allegati
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS attachments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        planner_id INTEGER NOT NULL REFERENCES planners(id) ON DELETE CASCADE,
        page_id INTEGER REFERENCES pages(id) ON DELETE SET NULL,
        filename TEXT NOT NULL,
        stored_filename TEXT NOT NULL,
        file_size INTEGER NOT NULL,
        mime_type TEXT NOT NULL,
        description TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """)

    conn.commit()

    # Aggiornamento compatibile dei database già esistenti.
    planner_columns = {row["name"] for row in cursor.execute("PRAGMA table_info(planners)").fetchall()}
    for name, definition in (("is_private", "INTEGER NOT NULL DEFAULT 0"), ("pin_salt", "TEXT"), ("pin_verifier", "TEXT")):
        if name not in planner_columns:
            cursor.execute(f"ALTER TABLE planners ADD COLUMN {name} {definition}")
    page_columns = {row["name"] for row in cursor.execute("PRAGMA table_info(pages)").fetchall()}
    if "protected_payload" not in page_columns:
        cursor.execute("ALTER TABLE pages ADD COLUMN protected_payload TEXT")
    conn.commit()

    conn.close()


def seed_sample_data(conn):
    """Inserisce taccuini ed esempi ricchi in lingua italiana."""
    cursor = conn.cursor()
    today = date.today()
    today_str = today.strftime("%Y-%m-%d")
    yesterday_str = (today - timedelta(days=1)).strftime("%Y-%m-%d")
    next_month_str = (today + timedelta(days=30)).strftime("%Y-%m-%d")
    future_date_str = (today + timedelta(days=90)).strftime("%Y-%m-%d")
    past_due_str = (today - timedelta(days=5)).strftime("%Y-%m-%d")

    # 1. Taccuino: Gestione Casa & Manutenzioni (Colore Blu Navy / Cuoio)
    cursor.execute("""
    INSERT INTO planners (title, category, color, pattern, accent_color, description, icon)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    """, (
        "Manutenzione & Cura della Casa",
        "Casa & Famiglia",
        "#1e3a8a", # Deep Royal Blue
        "leather",
        "#d4af37", # Gold
        "Registro completo degli impianti, tagliandi periodici e guide per la cura della casa.",
        "home"
    ))
    planner_casa_id = cursor.lastrowid

    # Pagine per il taccuino Casa
    page_casa_1 = """# Guida Impianto Termico & Server Domotico

Questa pagina raccoglie i parametri dell'impianto di riscaldamento a condensazione e il monitoraggio domotico.

### Parametri di Funzionamento
- **Pressione a freddo:** `1.2 - 1.5 bar` (valvola di carico sotto il blocco scambiatore)
- **Temperatura mandata riscaldamento:** `55°C` (curva climatica esterna attiva)
- **Acqua calda sanitaria (ACS):** `48°C` con ciclo antilegionella la prima domenica del mese.

---

### Script Bash per Controllo Stato Sensori Casa
Per verificare lo stato del bridge Zigbee e dei sensori di temperatura dal terminale del Raspberry Pi:

```bash
#!/bin/bash
# Verifica stato del server Home Assistant locale
echo "=== Controllo Stato Servizio Domotica ==="
systemctl status homeassistant.service --no-pager | grep "Active:"

# Controllo temperatura processore e disco
TEMP=$(vcgencmd measure_temp)
echo "Temperatura CPU Server: $TEMP"
df -h / | awk 'NR==2 {print "Spazio Disco Utilizzato: " $5 " di " $2}'

# Test connettività gateway MQTT
mosquitto_sub -h localhost -t "zigbee2mqtt/bridge/state" -C 1
```

> 💡 **Promemoria:** Se la pressione scende sotto `0.9 bar`, la caldaia va in blocco Errore F22. Aprire il rubinetto nero zigrinato per 8 secondi fino al beep.

### Tabella Manutenzione Valvole Termostatiche
| Stanza | Modello Valvola | Batteria | Offset Temp. |
| :--- | :--- | :--- | :--- |
| Salotto | Danfoss Ally Zigbee | 2x AA Alcaline | 0.0 °C |
| Cucina | Danfoss Ally Zigbee | 2x AA Alcaline | -0.5 °C |
| Camera Matrimoniale | Sonoff TRVZB | 3x AA Litio | +0.2 °C |
| Studio | Sonoff TRVZB | 3x AA Litio | 0.0 °C |
"""

    cursor.execute("""
    INSERT INTO pages (planner_id, title, date, content_md, font_style, font_size, ink_color, paper_style, tags, is_favorite)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, (
        planner_casa_id,
        "Impianto Termico & Server Domotico",
        today_str,
        page_casa_1,
        "handwriting-2",
        "medium",
        "#1c2541",
        "grid",
        "riscaldamento, domotica, bash, impianti",
        1
    ))

    page_casa_2 = """# Ristrutturazione Bagno & Scelte Arredo

Appunti presi durante la visita al fornitore di ceramiche e materiali.

### Piastrelle e Rivestimenti
Abbiamo visionato il gres porcellanato effetto resina grigio caldo (formato 60x120cm rettificato) per le pareti doccia e pavimento in legno rovere naturale spazzolato.

- [x] Rilevamento misure definitive nicchia doccia (90x140 cm)
- [x] Conferma schema posa a correre
- [ ] Richiesta campionatura per battiscopa coordinato
- [ ] Scelta rubinetteria canna di fucile opaco (marchio Paffoni o Gessi)

*Nota personale scritta a mano:* Ricordarsi di far predisporre la presa elettrica a pozzetto sotto il lavabo per lo specchio retroilluminato con funzione antiappannamento!
"""
    cursor.execute("""
    INSERT INTO pages (planner_id, title, date, content_md, font_style, font_size, ink_color, paper_style, tags, is_favorite)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, (
        planner_casa_id,
        "Ristrutturazione Bagno & Note Materiali",
        yesterday_str,
        page_casa_2,
        "handwriting-1",
        "large",
        "#2c3e50",
        "ruled",
        "bagno, ristrutturazione, arredo",
        0
    ))

    # Manutenzioni Casa
    cursor.execute("""
    INSERT INTO maintenance_tasks (planner_id, title, category, location, frequency_type, frequency_months, last_done_date, next_due_date, technician_name, technician_phone, estimated_cost, notes, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, (
        planner_casa_id,
        "Controllo Fumi & Tagliando Caldaia",
        "Riscaldamento",
        "Balcone Nord / Vano Caldaia",
        "annuale",
        12,
        (today - timedelta(days=330)).strftime("%Y-%m-%d"),
        (today + timedelta(days=35)).strftime("%Y-%m-%d"),
        "Termoidraulica Rossi & C.",
        "+39 02 8877665",
        110.00,
        "Bollino verde biennale incluso. Ricordare di avere pronto il libretto d'impianto regionale.",
        "due_soon"
    ))

    cursor.execute("""
    INSERT INTO maintenance_tasks (planner_id, title, category, location, frequency_type, frequency_months, last_done_date, next_due_date, technician_name, technician_phone, estimated_cost, notes, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, (
        planner_casa_id,
        "Sanificazione & Lavaggio Filtri Split Climatizzatori",
        "Climatizzazione",
        "Salotto e Camere",
        "semestrale",
        6,
        (today - timedelta(days=150)).strftime("%Y-%m-%d"),
        (today + timedelta(days=30)).strftime("%Y-%m-%d"),
        "Fai-da-te (Istruzioni nel taccuino)",
        "",
        25.00,
        "Usare spray antibatterico specifico e lavare i filtri antipolvere con acqua tiepida e sapone neutro.",
        "ok"
    ))

    cursor.execute("""
    INSERT INTO maintenance_tasks (planner_id, title, category, location, frequency_type, frequency_months, last_done_date, next_due_date, technician_name, technician_phone, estimated_cost, notes, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, (
        planner_casa_id,
        "Pulizia e Sostituzione Filtri VMC (Ventilazione)",
        "Ventilazione",
        "Soffitta / Vano Tecnico",
        "semestrale",
        6,
        (today - timedelta(days=190)).strftime("%Y-%m-%d"),
        past_due_str,
        "Service VMC Italia",
        "+39 049 7654321",
        60.00,
        "I filtri G4 e F7 necessitano sostituzione semestrale per garantire la purezza dell'aria interna.",
        "overdue"
    ))

    # Istruzioni & Faccende Casa
    steps_termosifoni = json.dumps([
        {"order": 1, "instruction": "Spegnere la caldaia o impostare il termostato in modalità Estate.", "done": True},
        {"order": 2, "instruction": "Iniziare dal termosifone più lontano dalla caldaia o al piano superiore.", "done": True},
        {"order": 3, "instruction": "Posizionare una bacinella e un panno sotto la valvolina di sfiato laterale.", "done": False},
        {"order": 4, "instruction": "Svitare delicatamente la valvolina con l'apposita chiavetta finché non esce l'aria.", "done": False},
        {"order": 5, "instruction": "Appena inizia a fuoriuscire un getto d'acqua continuo senza gorgoglii, richiudere bene.", "done": False},
        {"order": 6, "instruction": "Verificare il manometro della caldaia: rabboccare fino a 1.3 bar se la pressione è calata.", "done": False}
    ])
    cursor.execute("""
    INSERT INTO household_guides (planner_id, title, category, frequency, summary, steps_json, content_md)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    """, (
        planner_casa_id,
        "Procedura di Spurgo Termosifoni e Ripristino Pressione",
        "Riscaldamento",
        "Annuale (Ottobre)",
        "Guida passo-passo per eliminare sacche d'aria, prevenire rumori e migliorare l'efficienza dei caloriferi.",
        steps_termosifoni,
        "Effettuare questa operazione prima di accendere il riscaldamento in autunno per garantire un calore uniforme in tutte le stanze ed evitare sprechi energetici sul consumo di gas o pompa di calore."
    ))

    steps_lavastoviglie = json.dumps([
        {"order": 1, "instruction": "Estrarre il cestello inferiore e ruotare in senso antiorario il cilindro del filtro.", "done": True},
        {"order": 2, "instruction": "Lavare la retina e il microfiltro sotto acqua corrente calda con una spazzolina.", "done": True},
        {"order": 3, "instruction": "Smontare e ispezionare i bracci irroratori rotanti verificando che gli ugelli siano liberi.", "done": False},
        {"order": 4, "instruction": "Controllare il livello del sale igienizzante nel serbatoio dedicato e rabboccare.", "done": False},
        {"order": 5, "instruction": "Avviare un ciclo a vuoto ad alta temperatura (65°C o 70°C) con curalavastoviglie.", "done": False}
    ])
    cursor.execute("""
    INSERT INTO household_guides (planner_id, title, category, frequency, summary, steps_json, content_md)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    """, (
        planner_casa_id,
        "Manutenzione e Pulizia Mensile Lavastoviglie",
        "Elettrodomestici",
        "Mensile",
        "Istruzioni di pulizia per prevenire odori sgradevoli, eliminare calcare e mantenere stoviglie brillanti.",
        steps_lavastoviglie,
        "Una manutenzione regolare prolunga la vita della pompa di scarico ed evita accumuli di grasso nelle tubature."
    ))

    # 2. Taccuino: Scadenze & Tasse 2027 (Colore Bordeaux / Cuoio Scuro)
    cursor.execute("""
    INSERT INTO planners (title, category, color, pattern, accent_color, description, icon)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    """, (
        "Scadenze & Tasse 2027",
        "Tasse & Finanze",
        "#8b1e3f", # Rich Bordeaux / Wine
        "leather",
        "#e5c07b", # Warm Gold
        "Scadenziario fiscale, imposte locali (IMU/TARI), assicurazioni e bilancio preventivo.",
        "file-text"
    ))
    planner_fisco_id = cursor.lastrowid

    page_fisco = """# Pianificazione Fiscale & Detrazioni Anno 2027

Raccolta dei massimali e delle scadenze per la dichiarazione dei redditi e detrazioni per efficientamento energetico.

### Prospetto Detrazioni Attive
1. **Bonus Ristrutturazione 50%:** Rata 3 di 10 (spesa sostenuta nel 2024 per impianto elettrico certificato). Quota annuale da detrarre: `€ 1.250,00`.
2. **Ecobonus 65% Pompa di Calore:** Rata 2 di 10. Quota annuale da detrarre: `€ 840,00`.
3. **Spese Sanitarie & Farmaci:** Conservare tutti gli scontrini parlanti con codice fiscale nella cartella allegati.

### Script Bash per Backup Cifrato Documenti e Ricevute F24
Per archiviare in sicurezza le ricevute firmate digitalmente e i modelli F24 su storage crittografato:

```bash
#!/bin/bash
# Backup cifrato delle ricevute fiscali 2027
ARCHIVE_NAME="Ricevute_Fisco_2027_$(date +%Y%m%d).tar.gz"
echo "Creazione archivio compresso..."
tar -czvf "/tmp/$ARCHIVE_NAME" ./documenti_fiscali/

echo "Cifratura con GPG (chiave personale)..."
gpg --symmetric --cipher-algo AES256 "/tmp/$ARCHIVE_NAME"

echo "Backup completato con successo: /tmp/$ARCHIVE_NAME.gpg"
rm "/tmp/$ARCHIVE_NAME"
```

> ⚠️ **Importante:** Verificare che ogni modello F24 telematico contenga il codice tributo corretto (es. `3918` per IMU altri fabbricati, `3912` per abitazione principale di lusso ove applicabile).
"""
    cursor.execute("""
    INSERT INTO pages (planner_id, title, date, content_md, font_style, font_size, ink_color, paper_style, tags, is_favorite)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, (
        planner_fisco_id,
        "Pianificazione Fiscale 2027 & Detrazioni",
        today_str,
        page_fisco,
        "handwriting-3",
        "medium",
        "#1a1a2e",
        "ruled",
        "fisco, tasse, f24, detrazioni, bash",
        1
    ))

    # Scadenze nel taccuino Fisco
    deadlines_data = [
        (planner_fisco_id, "Saldo TARI 2027 (Tassa Rifiuti)", "Tasse Locali", next_month_str, 268.40, 0, None, "PagoPA", "Avviso pervenuto con codice IUV."),
        (planner_fisco_id, "Acconto IMU Giugno 2027", "Imposte Immobili", "2027-06-16", 520.00, 0, None, "F24 Web", "Versamento prima rata con codice comune e tributi."),
        (planner_fisco_id, "Polizza Assicurazione Casa & Famiglia", "Assicurazioni", "2027-04-15", 340.00, 1, yesterday_str, "Addebito RID", "Polizza multirischio incendio, scoppio e responsabilità civile verso terzi."),
        (planner_fisco_id, "Bollo Auto Ibrida", "Tasse Veicoli", "2027-05-31", 185.00, 0, None, "PagoPA / ACI", "Pagamento tramite portale regionale ACI."),
        (planner_fisco_id, "Saldo IMU Dicembre 2027", "Imposte Immobili", "2027-12-16", 520.00, 0, None, "F24 Web", "Saldo a conguaglio con aliquote deliberate dal Comune.")
    ]
    for d in deadlines_data:
        cursor.execute("""
        INSERT INTO deadlines (planner_id, title, category, due_date, amount, is_paid, paid_date, payment_method, notes)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, d)

    # 3. Taccuino: Idee & Progetti Tech (Colore Verde Bosco / Salvia)
    cursor.execute("""
    INSERT INTO planners (title, category, color, pattern, accent_color, description, icon)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    """, (
        "Appunti Tech & Progetti Fai-da-te",
        "Progetti & Studio",
        "#1b4332", # Deep Forest Green
        "linen",
        "#d8f3dc", # Light Mint
        "Progettazione circuiti per irrigazione domotica, script Python e laboratorio maker.",
        "cpu"
    ))
    planner_tech_id = cursor.lastrowid

    page_tech = """# Irrigazione Smart per Giardino & Vasi Balcone

Progetto con microcontrollore ESP32, sensori di umidità del terreno capacitivi e relè a 4 canali per elettrovalvole bistabili a 9V.

### Schema a Blocchi
- **MCU:** ESP32-WROOM-32 con firmware personalizzato MicroPython / C++
- **Sensori:** 4x Sensori capacitivi V1.2 (resistenti all'ossidazione)
- **Alimentazione:** Pannello solare 10W con modulo di ricarica TP4056 e batteria 18650 protetta.

### Snippet Python: Lettura Sensore e Pubblicazione MQTT

```python
import time
from machine import ADC, Pin
import ubinascii
import ujson
from umqtt.simple import MQTTClient

# Calibrazione sensore umidità capacitivo
VALORE_ARIA = 3150   # Sensore completamente asciutto (0% umidità)
VALORE_ACQUA = 1420  # Sensore immerso in acqua (100% umidità)

adc = ADC(Pin(34))
adc.atten(ADC.ATTN_11DB)  # Range fino a ~3.3V

def calcola_umidita(valore_grezzo):
    percentuale = (VALORE_ARIA - valore_grezzo) / (VALORE_ARIA - VALORE_ACQUA) * 100.0
    return max(0.0, min(100.0, round(percentuale, 1)))

val = adc.read()
umidita = calcola_umidita(val)
print(f"[Sensore Terreno #1] Lettura raw: {val} -> Umidità: {umidita}%")
```

### Prossimi Passi
- [x] Saldatura scheda millefori prototipo
- [x] Test tenuta stagna scatola IP67 da esterno
- [ ] Stesura tubo gocciolante autocompensante da 16mm per siepe lauro
- [ ] Configurazione automazione: irrigare solo se previsioni meteo non indicano pioggia nelle 12 ore successive.
"""
    cursor.execute("""
    INSERT INTO pages (planner_id, title, date, content_md, font_style, font_size, ink_color, paper_style, tags, is_favorite)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, (
        planner_tech_id,
        "Irrigazione Smart con ESP32 & MQTT",
        today_str,
        page_tech,
        "handwriting-2",
        "medium",
        "#0f172a",
        "dotted",
        "iot, python, giardino, fai-da-te, esp32",
        1
    ))

    # 4. Taccuino: Viaggi, Cucina & Tempo Libero (Colore Senape / Cuoio Caldo)
    cursor.execute("""
    INSERT INTO planners (title, category, color, pattern, accent_color, description, icon)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    """, (
        "Viaggi, Ricette & Tempo Libero",
        "Personale & Hobby",
        "#b45309", # Warm Amber / Saddle Leather
        "vintage",
        "#fef3c7", # Cream
        "Itinerari del fine settimana, ricette di famiglia collaudate e letture consigliate.",
        "compass"
    ))
    planner_hobby_id = cursor.lastrowid

    page_cucina = """# Pizza Napoletana a Lunga Lievitazione

Ricetta perfezionata con farina di tipo 1 e prefermento poolish al 100% di idratazione.

### Ingredienti per 4 Panetti da 260g
- **Farina Forte (W 300-320):** 620 g
- **Acqua fredda da frigo (68%):** 420 ml
- **Lievito di birra fresco:** 1.5 g (oppure 0.5 g di lievito secco)
- **Sale fino marino:** 17 g
- **Olio extravergine d'oliva:** 10 ml

### Procedimento
1. *Ore 08:00 (Giorno 1):* Preparare il poolish unendo 200g di farina, 200ml di acqua e tutto il lievito. Lasciare riposare 12 ore a temperatura ambiente (18-20°C).
2. *Ore 20:00 (Giorno 1):* Aggiungere la restante farina, acqua residua e impastare per 10 minuti. Inserire il sale per ultimo.
3. *Chiusura e Puntata:* Pieghe a tre ogni 20 minuti per due volte, poi riposo in frigo a 4°C per 24 ore.
4. *Giorno 2 (Staglio):* Formare i 4 panetti 4 ore prima dell'infornata e lasciare raddoppiare nei contenitori appositi.

> 🍕 **Cottura nel fornetto a pietra:** Preriscaldare a 430°C per almeno 25 minuti. Tempo di cottura: 90-110 secondi per pizza.
"""
    cursor.execute("""
    INSERT INTO pages (planner_id, title, date, content_md, font_style, font_size, ink_color, paper_style, tags, is_favorite)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, (
        planner_hobby_id,
        "Pizza Napoletana: Ricetta & Tempi",
        yesterday_str,
        page_cucina,
        "handwriting-1",
        "large",
        "#78350f",
        "blank",
        "cucina, ricette, pizza, lievitati",
        1
    ))

    # 5. Taccuino: Salute, Sport & Benessere (Colore Viola / Prugna)
    cursor.execute("""
    INSERT INTO planners (title, category, color, pattern, accent_color, description, icon)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    """, (
        "Salute, Sport & Benessere",
        "Salute & Benessere",
        "#581c87", # Royal Plum
        "leather",
        "#e9d5ff",
        "Schede allenamento, visite mediche periodiche e note di benessere.",
        "activity"
    ))

    conn.commit()
    print("Database inizializzato con successo e campioni di prova inseriti!")

