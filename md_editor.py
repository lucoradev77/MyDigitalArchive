from pathlib import Path
import re
from flask import jsonify, request


def register_md_editor(app, app_dir):
    root = app_dir / "Markdown"
    root.mkdir(parents=True, exist_ok=True)

    def document_path(name):
        if not isinstance(name, str) or not re.fullmatch(r'[^<>:"/\\|?*\x00-\x1f]{1,180}\.md', name, re.I):
            raise ValueError("Nome file .md non valido.")
        if name.split(".")[0].upper() in {"CON", "PRN", "AUX", "NUL", *("COM" + str(i) for i in range(1, 10)), *("LPT" + str(i) for i in range(1, 10))}:
            raise ValueError("Nome file riservato.")
        path = root / name
        if path.is_symlink() or path.resolve().parent != root.resolve():
            raise ValueError("Percorso non valido.")
        return path

    @app.get("/api/md-editor")
    def md_list():
        files = []
        for path in root.glob("*"):
            if path.is_file() and not path.is_symlink() and path.suffix.lower() == ".md":
                stat = path.stat()
                files.append({"name": path.name, "modified": stat.st_mtime, "size": stat.st_size})
        return jsonify(folder=str(root), files=sorted(files, key=lambda f: f["name"].casefold()))

    @app.route("/api/md-editor/document", methods=["GET", "POST", "DELETE"])
    def md_document():
        data = request.get_json(silent=True) or {} if request.method != "GET" else {}
        name = request.args.get("name") if request.method == "GET" else data.get("name")
        try:
            path = document_path(name)
            if request.method == "GET":
                if not path.is_file():
                    return jsonify(error="File non trovato."), 404
                return jsonify(name=name, content=path.read_text(encoding="utf-8-sig"))
            if request.method == "DELETE":
                if not path.is_file():
                    return jsonify(error="File non trovato."), 404
                path.unlink()
                return jsonify(ok=True)
            content = data.get("content")
            if not isinstance(content, str) or len(content) > 5_000_000:
                return jsonify(error="Contenuto non valido o troppo grande."), 400
            if path.exists() and data.get("overwrite") is not True:
                return jsonify(error="Esiste già un file con questo nome."), 409
            with path.open("w" if data.get("overwrite") is True else "x", encoding="utf-8", newline="") as stream:
                stream.write(content)
            return jsonify(ok=True, name=name)
        except (ValueError, UnicodeError, OSError) as exc:
            return jsonify(error=str(exc)), 400
