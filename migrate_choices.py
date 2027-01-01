"""Importa una sola volta i taccuini da TheChoices nel database dell'archivio."""
import argparse
from datetime import datetime
from pathlib import Path
import shutil
import sqlite3

TABLES = ("planners", "pages", "maintenance_tasks", "maintenance_logs",
          "household_guides", "deadlines", "attachments")


def migrate(source: Path, target: Path, uploads: Path, destination: Path):
    if not source.is_file() or not target.is_file() or source.resolve() == target.resolve():
        raise ValueError("Servono due database esistenti e distinti.")
    from choices_backend.app import database
    database.DB_PATH = str(target)
    database.DB_DIR = str(target.parent)
    stamp = datetime.now().strftime("%Y%m%d_%H%M%S_%f")
    backup = target.with_name(target.name + "." + stamp + ".pre-taccuini.bak")
    with sqlite3.connect(target) as src, sqlite3.connect(backup) as bak:
        src.backup(bak)
    database.init_db()
    incoming = sqlite3.connect(source.resolve().as_uri() + "?mode=ro", uri=True)
    incoming.row_factory = sqlite3.Row
    out = database.get_db()
    try:
        out.execute("BEGIN IMMEDIATE")
        out.execute("CREATE TABLE IF NOT EXISTS archive_imports (name TEXT PRIMARY KEY, imported_at TEXT)")
        if out.execute("SELECT 1 FROM archive_imports WHERE name='thechoices'").fetchone():
            raise ValueError("Importazione già eseguita.")
        if out.execute("SELECT 1 FROM planners LIMIT 1").fetchone():
            raise ValueError("Il database contiene già taccuini. Importazione interrotta per evitare collisioni.")
        incoming.execute("BEGIN")
        destination.mkdir(parents=True, exist_ok=True)
        for table in TABLES:
            target_columns = {r["name"] for r in out.execute(f"PRAGMA table_info({table})")}
            columns = [r["name"] for r in incoming.execute(f"PRAGMA table_info({table})") if r["name"] in target_columns]
            if not columns:
                raise ValueError(f"Tabella sorgente mancante: {table}")
            names = ",".join(columns)
            placeholders = ",".join("?" for _ in columns)
            for row in incoming.execute(f"SELECT {names} FROM {table}"):
                values = dict(row)
                if table == "pages" and values.get("content_md"):
                    values["content_md"] = values["content_md"].replace("](/uploads/", "](/taccuini/uploads/")
                if table == "attachments":
                    name = values["stored_filename"]
                    if Path(name).name != name or name in (".", ".."):
                        raise ValueError("Nome allegato non valido.")
                    original = uploads / name
                    dest = destination / name
                    if not original.is_file():
                        raise ValueError(f"Allegato sorgente mancante: {name}")
                    if dest.exists() and dest.read_bytes() != original.read_bytes():
                        raise ValueError(f"Allegato già presente con contenuto diverso: {name}")
                    if not dest.exists():
                        shutil.copy2(original, dest)
                out.execute(f"INSERT INTO {table} ({names}) VALUES ({placeholders})",
                            [values[c] for c in columns])
        out.execute("INSERT INTO archive_imports VALUES ('thechoices', datetime('now'))")
        out.commit()
        return backup
    except Exception:
        out.rollback()
        raise
    finally:
        out.close()
        incoming.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("source", type=Path)
    parser.add_argument("target", type=Path)
    parser.add_argument("uploads", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    print("Copia di sicurezza:", migrate(args.source, args.target, args.uploads, args.destination))
