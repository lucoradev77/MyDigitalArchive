"""Gestione dei percorsi locali di configurazione e log per FolderEncrypt."""

from __future__ import annotations

import os
from pathlib import Path


def get_app_data_dir() -> Path:
    """Restituisce la directory dati dell'applicazione (%LOCALAPPDATA%\\FolderEncrypt)."""
    base = os.environ.get("LOCALAPPDATA") or os.path.expanduser("~/.local/share")
    path = Path(base) / "FolderEncrypt"
    path.mkdir(parents=True, exist_ok=True)
    return path


def get_config_path() -> Path:
    """Percorso del file di configurazione crittografata."""
    return get_app_data_dir() / "vault_config.json"


def get_audit_log_path() -> Path:
    """Percorso predefinito del file di audit log."""
    return get_app_data_dir() / "audit.log"
