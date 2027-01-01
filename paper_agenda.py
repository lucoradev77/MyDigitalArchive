import datetime as dt
from flask import jsonify, request


def register_paper_agenda(app, get_conn):
    with get_conn() as db:
        db.execute("""CREATE TABLE IF NOT EXISTS paper_agenda (
            day TEXT PRIMARY KEY, content TEXT NOT NULL DEFAULT '',
            updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        )""")

    @app.route("/api/paper-agenda/<day>", methods=["GET", "PUT"])
    def paper_agenda_day(day):
        try:
            if dt.date.fromisoformat(day).isoformat() != day:
                raise ValueError()
        except ValueError:
            return jsonify(error="Data non valida"), 400
        with get_conn() as db:
            if request.method == "PUT":
                data = request.get_json(silent=True) or {}
                content = data.get("content", "")
                if not isinstance(content, str) or len(content) > 200000:
                    return jsonify(error="Testo non valido o troppo lungo"), 400
                db.execute("""INSERT INTO paper_agenda(day,content) VALUES (?,?)
                    ON CONFLICT(day) DO UPDATE SET content=excluded.content, updated_at=CURRENT_TIMESTAMP""",
                           (day, content))
            row = db.execute("SELECT content, updated_at FROM paper_agenda WHERE day=?", (day,)).fetchone()
        return jsonify(day=day, content=row["content"] if row else "",
                       updated_at=row["updated_at"] if row else None)
