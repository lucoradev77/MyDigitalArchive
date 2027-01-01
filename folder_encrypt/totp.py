"""Implementazione RFC 6238 TOTP (2FA), generazione QR code e codici di recupero."""

from __future__ import annotations

import base64
import hashlib
import hmac
import io
import secrets
import struct
import time
from typing import List, Tuple
from urllib.parse import quote

try:
    import qrcode
    HAS_QRCODE = True
except ImportError:
    HAS_QRCODE = False


def generate_totp_secret(num_bytes: int = 20) -> str:
    """Genera un segreto Base32 compatibile con Google Authenticator / Authy / Microsoft Authenticator."""
    raw = secrets.token_bytes(num_bytes)
    return base64.b32encode(raw).decode("ascii").rstrip("=")


def _normalize_secret(secret: str) -> bytes:
    cleaned = secret.strip().replace(" ", "").upper()
    padding = "=" * ((8 - len(cleaned) % 8) % 8)
    return base64.b32decode(cleaned + padding, casefold=True)


def compute_totp(secret: str, for_time: float | None = None, step: int = 30, digits: int = 6) -> str:
    """Calcola il codice TOTP a 6 cifre secondo RFC 6238."""
    if for_time is None:
        for_time = time.time()
    counter = int(for_time // step)
    key = _normalize_secret(secret)
    msg = struct.pack(">Q", counter)
    digest = hmac.new(key, msg, hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    code_int = struct.unpack(">I", digest[offset : offset + 4])[0] & 0x7FFFFFFF
    return str(code_int % (10**digits)).zfill(digits)


def verify_totp(
    secret: str,
    code: str,
    window: int = 1,
    for_time: float | None = None,
    step: int = 30,
    digits: int = 6,
) -> bool:
    """Verifica un codice TOTP tollerando uno scarto di ±window intervalli (default ±30s)."""
    cleaned = code.strip().replace(" ", "")
    if not cleaned.isdigit() or len(cleaned) != digits:
        return False
    if for_time is None:
        for_time = time.time()
    for delta in range(-window, window + 1):
        candidate = compute_totp(secret, for_time=for_time + delta * step, step=step, digits=digits)
        if hmac.compare_digest(candidate, cleaned):
            return True
    return False


def seconds_remaining(step: int = 30, for_time: float | None = None) -> int:
    """Secondi rimanenti alla scadenza del codice TOTP corrente."""
    if for_time is None:
        for_time = time.time()
    return step - int(for_time % step)


def build_otpauth_uri(secret: str, account: str = "Locale", issuer: str = "FolderEncrypt") -> str:
    """Costruisce l'URI otpauth:// per la scansione con app di autenticazione."""
    label = quote(f"{issuer}:{account}")
    return f"otpauth://totp/{label}?secret={secret}&issuer={quote(issuer)}&algorithm=SHA1&digits=6&period=30"


def generate_qr_png_bytes(uri: str, box_size: int = 6, border: int = 2) -> bytes | None:
    """Genera i byte PNG di un QR code per l'URI otpauth:// (None se qrcode non è installato)."""
    if not HAS_QRCODE:
        return None
    qr = qrcode.QRCode(
        version=None,
        error_correction=qrcode.constants.ERROR_CORRECT_M,
        box_size=box_size,
        border=border,
    )
    qr.add_data(uri)
    qr.make(fit=True)
    img = qr.make_image(fill_color="black", back_color="white")
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def generate_recovery_codes(count: int = 8) -> List[str]:
    """Genera codici di recupero monouso nel formato XXXXX-XXXXX."""
    alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"  # evita caratteri ambigui (0,O,1,I)
    codes: List[str] = []
    for _ in range(count):
        part1 = "".join(secrets.choice(alphabet) for _ in range(5))
        part2 = "".join(secrets.choice(alphabet) for _ in range(5))
        codes.append(f"{part1}-{part2}")
    return codes


def hash_recovery_code(code: str, salt_hex: str | None = None) -> dict:
    """Crea un hash SHA-256 salato di un codice di recupero."""
    normalized = code.strip().upper().replace(" ", "")
    if salt_hex is None:
        salt = secrets.token_bytes(16)
        salt_hex = salt.hex()
    else:
        salt = bytes.fromhex(salt_hex)
    digest = hashlib.pbkdf2_hmac("sha256", normalized.encode("utf-8"), salt, 100_000).hex()
    return {"salt": salt_hex, "hash": digest, "used": False}


def verify_and_consume_recovery_code(code: str, stored_hashes: List[dict]) -> Tuple[bool, int]:
    """
    Verifica un codice di recupero non ancora usato.
    Restituisce (valido, indice). Se valido, marca l'entry come used=True.
    """
    normalized = code.strip().upper().replace(" ", "")
    for idx, entry in enumerate(stored_hashes):
        if entry.get("used", False):
            continue
        salt = bytes.fromhex(entry["salt"])
        digest = hashlib.pbkdf2_hmac("sha256", normalized.encode("utf-8"), salt, 100_000).hex()
        if hmac.compare_digest(digest, entry["hash"]):
            entry["used"] = True
            return True, idx
    return False, -1
