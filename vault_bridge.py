import os
import subprocess
import sys
from pathlib import Path
from flask import jsonify


def register_vault_bridge(app, app_dir):
    def launcher():
        base = Path(app_dir)
        if getattr(sys, "frozen", False):
            return [sys.executable, "--folderencrypt"], base
        if (base / "folder_encrypt" / "__main__.py").is_file():
            return [sys.executable, "-m", "folder_encrypt"], base
        return None, base

    @app.get("/api/vault/status")
    def vault_status():
        command, _ = launcher()
        return jsonify(available=bool(command), application="FolderEncrypt")

    @app.post("/api/vault/launch")
    def vault_launch():
        command, directory = launcher()
        if not command:
            return jsonify(error="FolderEncrypt non trovato nella cartella del progetto."), 404
        try:
            subprocess.Popen(command, cwd=directory)
            return jsonify(ok=True)
        except OSError as exc:
            return jsonify(error="Avvio FolderEncrypt non riuscito: " + str(exc)), 500
