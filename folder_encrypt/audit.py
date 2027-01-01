"""Append-only JSON Lines audit log."""
from __future__ import annotations

import json
import os
import getpass
import platform
import socket
import threading
from datetime import datetime, timezone
from pathlib import Path

_LOCK = threading.Lock()


def _observer_context() -> dict[str, object]:
    ips: set[str] = set()
    try:
        for result in socket.getaddrinfo(socket.gethostname(), None):
            address = result[4][0].split("%", 1)[0]
            if not address.startswith("127.") and address != "::1":
                ips.add(address)
    except OSError:
        pass
    return {
        "user": getpass.getuser(),
        "computer": platform.node(),
        "ip_addresses": sorted(ips),
        "meaning": "contesto del processo FolderEncrypt; non identifica necessariamente chi ha eseguito l'operazione sul file",
    }


def write_event(path: str | Path, event: str, folder: str = "", **details: object) -> None:
    record = {
        "time": datetime.now(timezone.utc).isoformat(),
        "event": event,
        "folder": folder,
        "observer": _observer_context(),
        **details,
    }
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    with _LOCK, target.open("a", encoding="utf-8") as stream:
        stream.write(json.dumps(record, ensure_ascii=False, default=str) + "\n")
        stream.flush()
        os.fsync(stream.fileno())
