"""Informazioni sulla versione installata e sull'ultima release pubblica."""
import json
import re
import threading
import time
from pathlib import Path
from urllib.request import Request, urlopen

RELEASE_PAGE = "https://github.com/lucoradev77/MyDigitalArchive/releases/latest"
RELEASE_API = "https://api.github.com/repos/lucoradev77/MyDigitalArchive/releases/latest"
_lock = threading.Lock()
_cache = None
_checked_at = 0.0


def version_parts(value):
    match = re.fullmatch(r"v?(\d+)\.(\d+)\.(\d+)(?:\.(\d+))?", str(value).strip())
    if not match:
        raise ValueError("Versione non riconosciuta")
    return tuple(int(part or 0) for part in match.groups())


def installed_version(bundle_dir: Path):
    try:
        return (bundle_dir / "VERSION").read_text(encoding="utf-8-sig").strip()
    except OSError:
        return "sconosciuta"


def release_status(bundle_dir: Path):
    global _cache, _checked_at
    current = installed_version(bundle_dir)
    with _lock:
        ttl = 3600 if _cache and _cache.get("latest") else 300
        if _cache is None or time.monotonic() - _checked_at > ttl:
            try:
                request = Request(RELEASE_API, headers={
                    "Accept": "application/vnd.github+json",
                    "User-Agent": "MyDigitalArchive",
                })
                with urlopen(request, timeout=8) as response:
                    data = json.load(response)
                latest = str(data["tag_name"]).lstrip("v")
                version_parts(latest)
                _cache = {"latest": latest}
            except (OSError, ValueError, KeyError, TypeError):
                _cache = {"latest": None}
            _checked_at = time.monotonic()
        latest = _cache["latest"]
    try:
        newer = bool(latest and version_parts(latest) > version_parts(current))
        comparable = True
    except ValueError:
        newer, comparable = False, False
    return {"current": current, "latest": latest, "update_available": newer,
            "comparable": comparable, "url": RELEASE_PAGE}
