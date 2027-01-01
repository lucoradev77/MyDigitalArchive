"""Protezione PIN e cifratura per il taccuino privato di sole pagine."""

import base64
import hashlib
import hmac
import json
import re
import secrets
import time
from typing import Any

from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from fastapi import HTTPException
from starlette.requests import Request
from starlette.responses import JSONResponse

from .database import get_db

ITERATIONS = 1_200_000
SESSION_TTL = 20 * 60
_sessions: dict[str, dict[str, Any]] = {}
_failed_pins: dict[int, list[float]] = {}


def derive_pin_material(pin: str, salt: bytes) -> tuple[bytes, bytes]:
    material = hashlib.pbkdf2_hmac("sha256", pin.encode("utf-8"), salt, ITERATIONS, dklen=64)
    return material[:32], material[32:]


def unlock_planner(planner_id: int, pin: str) -> str:
    now = time.time()
    attempts = [t for t in _failed_pins.get(planner_id, []) if now - t < 900]
    _failed_pins[planner_id] = attempts
    if len(attempts) >= 5:
        raise HTTPException(status_code=429, detail="Troppi PIN errati. Riprova tra 15 minuti.")

    conn = get_db()
    row = conn.execute("SELECT is_private, pin_salt, pin_verifier FROM planners WHERE id = ?", (planner_id,)).fetchone()
    conn.close()
    if not row:
        raise HTTPException(status_code=404, detail="Taccuino non trovato")
    if not row["is_private"] or not row["pin_salt"] or not row["pin_verifier"]:
        raise HTTPException(status_code=400, detail="Questo taccuino non è protetto con PIN")

    salt = base64.b64decode(row["pin_salt"])
    key, verifier = derive_pin_material(pin, salt)
    expected = base64.b64decode(row["pin_verifier"])
    if not hmac.compare_digest(verifier, expected):
        attempts.append(now)
        _failed_pins[planner_id] = attempts
        raise HTTPException(status_code=401, detail="PIN non corretto")

    _failed_pins.pop(planner_id, None)
    token = secrets.token_urlsafe(32)
    _sessions[token] = {"planner_id": planner_id, "key": key, "expires": now + SESSION_TTL}
    return token


def session_for(planner_id: int, token: str | None) -> dict[str, Any] | None:
    if not token:
        return None
    session = _sessions.get(token)
    if not session or session["planner_id"] != planner_id:
        return None
    if session["expires"] < time.time():
        _sessions.pop(token, None)
        return None
    session["expires"] = time.time() + SESSION_TTL
    return session


def require_private_access(planner_id: int, token: str | None) -> bytes | None:
    conn = get_db()
    row = conn.execute("SELECT is_private FROM planners WHERE id = ?", (planner_id,)).fetchone()
    conn.close()
    if row and row["is_private"]:
        session = session_for(planner_id, token)
        if not session:
            raise HTTPException(status_code=423, detail="Taccuino bloccato: inserisci il PIN per continuare")
        return session["key"]
    return None


def encrypt_page(data: dict[str, Any], key: bytes) -> str:
    nonce = secrets.token_bytes(12)
    raw = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    encrypted = AESGCM(key).encrypt(nonce, raw, b"thechoices-private-page-v1")
    return base64.b64encode(nonce + encrypted).decode("ascii")


def decrypt_page(blob: str, key: bytes) -> dict[str, Any]:
    raw = base64.b64decode(blob)
    clear = AESGCM(key).decrypt(raw[:12], raw[12:], b"thechoices-private-page-v1")
    return json.loads(clear.decode("utf-8"))


def private_guard_response(status: int, detail: str) -> JSONResponse:
    return JSONResponse(status_code=status, content={"detail": detail})


class PrivatePlannerMiddleware:
    """Blocca gli endpoint non-nota per i taccuini privati e protegge le API pagine."""

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or not scope.get("path", "").startswith("/api/"):
            await self.app(scope, receive, send)
            return

        request = Request(scope, receive=receive)
        path = scope["path"]
        method = scope["method"].upper()
        planner_id = None
        is_page_route = False
        match = re.match(r"^/api/planners/(\d+)(?:/(.*))?$", path)
        if match:
            planner_id = int(match.group(1))
            is_page_route = (match.group(2) or "").startswith("pages")
        elif path == "/api/pages" and method == "POST":
            is_page_route = True
            body = await request.body()
            try:
                planner_id = json.loads(body or b"{}").get("planner_id")
            except (json.JSONDecodeError, AttributeError):
                planner_id = None
            sent = False
            async def replay_page_body():
                nonlocal sent
                if not sent:
                    sent = True
                    return {"type": "http.request", "body": body, "more_body": False}
                return {"type": "http.request", "body": b"", "more_body": False}
            receive = replay_page_body
        else:
            page_match = re.match(r"^/api/pages/(\d+)(?:/|$)", path)
            if page_match:
                conn = get_db()
                row = conn.execute("SELECT planner_id FROM pages WHERE id = ?", (int(page_match.group(1)),)).fetchone()
                conn.close()
                planner_id = row["planner_id"] if row else None
                is_page_route = True
            else:
                match = re.match(r"^/api/attachments/planner/(\d+)$", path)
                if match:
                    planner_id = int(match.group(1))
                elif method in {"POST", "PUT", "PATCH"}:
                    body = await request.body()
                    try:
                        planner_id = json.loads(body or b"{}").get("planner_id")
                    except (json.JSONDecodeError, AttributeError):
                        planner_id = None
                    sent = False
                    async def replay_body():
                        nonlocal sent
                        if not sent:
                            sent = True
                            return {"type": "http.request", "body": body, "more_body": False}
                        return {"type": "http.request", "body": b"", "more_body": False}
                    receive = replay_body

        if planner_id is not None:
            conn = get_db()
            row = conn.execute("SELECT is_private FROM planners WHERE id = ?", (int(planner_id),)).fetchone()
            conn.close()
            if row and row["is_private"]:
                if is_page_route:
                    token = request.headers.get("x-planner-token")
                    if not session_for(int(planner_id), token):
                        response = private_guard_response(423, "Taccuino bloccato: inserisci il PIN per continuare")
                        await response(scope, receive, send)
                        return
                elif path == f"/api/planners/{planner_id}" and method == "GET":
                    pass
                elif path == f"/api/planners/{planner_id}" and method in {"PUT", "DELETE"}:
                    if not session_for(int(planner_id), request.headers.get("x-planner-token")):
                        response = private_guard_response(423, "Sblocca il taccuino prima di modificarlo")
                        await response(scope, receive, send)
                        return
                elif path in {f"/api/planners/{planner_id}/unlock", f"/api/planners/{planner_id}/lock"}:
                    pass
                else:
                    response = private_guard_response(403, "Questo taccuino contiene solo pagine e non espone altre sezioni")
                    await response(scope, receive, send)
                    return

        await self.app(scope, receive, send)

    def __init__(self, app):
        self.app = app
