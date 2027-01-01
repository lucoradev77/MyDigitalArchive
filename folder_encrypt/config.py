"""Gestione della configurazione sicura del vault (Master Key, TOTP, cartelle e impostazioni)."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import secrets
import threading
import time
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Dict, List, Optional, Tuple

from .crypto import (
    SCRYPT_N,
    SCRYPT_P,
    SCRYPT_R,
    CryptoError,
    derive_wrapping_key,
    generate_master_key,
    unwrap_secret,
    wrap_secret,
)
from .paths import get_audit_log_path, get_config_path
from .totp import hash_recovery_code, verify_and_consume_recovery_code, verify_totp


@dataclass
class TrackedFolder:
    path: str
    label: str
    vault_id: str
    locked: bool = False
    file_count: int = 0
    total_size: int = 0
    last_action: str = ""
    last_action_time: str = ""
    acl_applied: bool = False
    workspace_path: str = ""


@dataclass
class AppSettings:
    auto_lock_tray_minutes: int = 5
    auto_lock_folders_on_exit: bool = True
    apply_windows_acl: bool = True
    start_with_windows: bool = False
    scheduled_unlock_enabled: bool = False
    scheduled_unlock_start: str = "09:00"
    scheduled_unlock_end: str = "17:00"
    default_view: str = "table"
    monitor_locked_folders: bool = True
    audit_log_path: str = field(default_factory=lambda: str(get_audit_log_path()))


class VaultConfig:
    """Gestisce il file JSON di configurazione con segreti cifrati (AES-256-GCM + Scrypt)."""

    MAX_FAILED_ATTEMPTS = 5
    LOCKOUT_DURATIONS = (30, 120, 300, 600)  # secondi per livelli successivi di lockout

    def __init__(self, config_path: Optional[Path] = None) -> None:
        self.config_path = Path(config_path) if config_path else get_config_path()
        self._lock = threading.RLock()
        self._data: dict = {}
        if self.config_path.exists():
            self.load()

    @property
    def is_initialized(self) -> bool:
        return bool(self._data.get("initialized"))

    def load(self) -> None:
        with self._lock:
            with open(self.config_path, "r", encoding="utf-8") as f:
                self._data = json.load(f)

    def save(self) -> None:
        with self._lock:
            self.config_path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.config_path.with_suffix(".json.tmp")
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(self._data, f, indent=2, ensure_ascii=False)
                f.flush()
                os.fsync(f.fileno())
            os.replace(tmp, self.config_path)

    def initialize(
        self,
        pin: str,
        totp_secret: str,
        recovery_codes: List[str],
        secret_question: str = "",
        secret_answer: str = "",
        scrypt_n: int = SCRYPT_N,
        scrypt_r: int = SCRYPT_R,
        scrypt_p: int = SCRYPT_P,
    ) -> bytes:
        """Inizializza un nuovo vault generando Master Key e cifrando i segreti con il PIN."""
        if len(pin) < 6:
            raise ValueError("Il PIN/Passphrase deve contenere almeno 6 caratteri.")
        if not secret_question.strip() or len(self._normalize_secret_answer(secret_answer)) < 12:
            raise ValueError("Imposta una domanda e una risposta segreta di almeno 12 caratteri.")

        master_key = generate_master_key()
        kdf_salt = secrets.token_bytes(32)
        wrapping_key = derive_wrapping_key(pin, kdf_salt, n=scrypt_n, r=scrypt_r, p=scrypt_p)

        wrapped_mk = wrap_secret(master_key, wrapping_key, aad=b"folderencrypt-mk-v1")
        wrapped_totp = wrap_secret(totp_secret.encode("utf-8"), wrapping_key, aad=b"folderencrypt-totp-v1")
        secret_recovery = self._build_secret_recovery(master_key, totp_secret.encode("utf-8"), secret_question, secret_answer, scrypt_n, scrypt_r, scrypt_p)
        hashed_recovery = [hash_recovery_code(c) for c in recovery_codes]

        settings = AppSettings()
        with self._lock:
            self._data = {
                "version": 1,
                "initialized": True,
                "kdf": {
                    "alg": "scrypt",
                    "salt": base64.b64encode(kdf_salt).decode("ascii"),
                    "n": scrypt_n,
                    "r": scrypt_r,
                    "p": scrypt_p,
                },
                "wrapped_master_key": wrapped_mk,
                "wrapped_totp_secret": wrapped_totp,
                "secret_recovery": secret_recovery,
                "recovery_codes": hashed_recovery,
                "security": {
                    "failed_attempts": 0,
                    "lockout_level": 0,
                    "lockout_until": 0.0,
                },
                "settings": asdict(settings),
                "folders": {},
            }
            self.save()
        return master_key

    @staticmethod
    def _normalize_secret_answer(answer: str) -> str:
        return " ".join(answer.strip().split()).casefold()

    @classmethod
    def _build_secret_recovery(
        cls, master_key: bytes, totp_secret: bytes, question: str, answer: str,
        n: int = SCRYPT_N, r: int = SCRYPT_R, p: int = SCRYPT_P,
    ) -> dict:
        normalized = cls._normalize_secret_answer(answer)
        if len(normalized) < 12:
            raise ValueError("La risposta segreta deve avere almeno 12 caratteri.")
        salt = secrets.token_bytes(32)
        wrapping_key = derive_wrapping_key(normalized, salt, n=n, r=r, p=p)
        return {
            "question": question.strip(),
            "salt": base64.b64encode(salt).decode("ascii"),
            "kdf": {"n": n, "r": r, "p": p},
            "wrapped_master_key": wrap_secret(master_key, wrapping_key, aad=b"folderencrypt-recovery-mk-v1"),
            "wrapped_totp_secret": wrap_secret(totp_secret, wrapping_key, aad=b"folderencrypt-recovery-totp-v1"),
        }

    @property
    def has_secret_recovery(self) -> bool:
        return bool(self._data.get("secret_recovery"))

    @property
    def secret_recovery_question(self) -> str:
        return str(self._data.get("secret_recovery", {}).get("question", ""))

    def set_secret_recovery(self, pin: str, question: str, answer: str) -> None:
        wrapping_key = self._derive_key_from_pin(pin)
        master_key = unwrap_secret(self._data["wrapped_master_key"], wrapping_key, aad=b"folderencrypt-mk-v1")
        totp_secret = unwrap_secret(self._data["wrapped_totp_secret"], wrapping_key, aad=b"folderencrypt-totp-v1")
        kdf = self._data["kdf"]
        recovery = self._build_secret_recovery(master_key, totp_secret, question, answer, kdf["n"], kdf["r"], kdf["p"])
        with self._lock:
            self._data["secret_recovery"] = recovery
            self.save()

    def _recover_secrets_from_answer(self, answer: str) -> tuple[bytes, str]:
        recovery = self._data.get("secret_recovery")
        if not recovery:
            raise CryptoError("Il recupero con domanda segreta non è configurato.")
        normalized = self._normalize_secret_answer(answer)
        kdf = recovery["kdf"]
        salt = base64.b64decode(recovery["salt"])
        wrapping_key = derive_wrapping_key(normalized, salt, n=kdf["n"], r=kdf["r"], p=kdf["p"])
        master_key = unwrap_secret(recovery["wrapped_master_key"], wrapping_key, aad=b"folderencrypt-recovery-mk-v1")
        totp_secret = unwrap_secret(recovery["wrapped_totp_secret"], wrapping_key, aad=b"folderencrypt-recovery-totp-v1").decode("utf-8")
        return master_key, totp_secret

    def _check_recovery_lockout(self) -> None:
        remaining = self.get_lockout_remaining()
        if remaining:
            raise CryptoError(f"Troppi tentativi falliti. Riprova tra {remaining} secondi.")

    def _raise_after_recovery_failure(self, error: CryptoError) -> None:
        lockout = self._record_failed_attempt()
        if lockout:
            raise CryptoError(f"{error} Blocco di sicurezza attivo per {lockout} secondi.") from error
        raise error

    def recover_with_pin_and_answer(self, pin: str, answer: str) -> tuple[bytes, str]:
        self._check_recovery_lockout()
        try:
            pin_key = self._derive_key_from_pin(pin)
            pin_master = unwrap_secret(self._data["wrapped_master_key"], pin_key, aad=b"folderencrypt-mk-v1")
            pin_totp = unwrap_secret(self._data["wrapped_totp_secret"], pin_key, aad=b"folderencrypt-totp-v1").decode("utf-8")
            recovery_master, recovery_totp = self._recover_secrets_from_answer(answer)
            if not secrets.compare_digest(pin_master, recovery_master) or pin_totp != recovery_totp:
                raise CryptoError("PIN o risposta segreta non corretti.")
        except CryptoError as exc:
            self._raise_after_recovery_failure(exc)
        self._reset_failed_attempts()
        return pin_master, pin_totp

    def recover_with_totp_and_answer(self, code: str, answer: str, use_recovery_code: bool = False) -> tuple[bytes, str]:
        self._check_recovery_lockout()
        try:
            master_key, totp_secret = self._recover_secrets_from_answer(answer)
            if use_recovery_code:
                ok, _ = verify_and_consume_recovery_code(code, self._data.get("recovery_codes", []))
            else:
                ok = verify_totp(totp_secret, code)
            if not ok:
                raise CryptoError("Codice 2FA o risposta segreta non corretti.")
        except CryptoError as exc:
            self._raise_after_recovery_failure(exc)
        self._reset_failed_attempts()
        return master_key, totp_secret

    def reset_pin_with_secrets(self, master_key: bytes, totp_secret: str, new_pin: str) -> None:
        if len(new_pin) < 6:
            raise ValueError("Il nuovo PIN deve avere almeno 6 caratteri.")
        kdf = self._data["kdf"]
        new_salt = secrets.token_bytes(32)
        new_key = derive_wrapping_key(new_pin, new_salt, n=kdf["n"], r=kdf["r"], p=kdf["p"])
        with self._lock:
            self._data["kdf"]["salt"] = base64.b64encode(new_salt).decode("ascii")
            self._data["wrapped_master_key"] = wrap_secret(master_key, new_key, aad=b"folderencrypt-mk-v1")
            self._data["wrapped_totp_secret"] = wrap_secret(totp_secret.encode("utf-8"), new_key, aad=b"folderencrypt-totp-v1")
            self._data.setdefault("security", {}).pop("trusted_device", None)
            self._reset_failed_attempts()
            self.save()

    def _derive_key_from_pin(self, pin: str) -> bytes:
        kdf = self._data["kdf"]
        salt = base64.b64decode(kdf["salt"])
        return derive_wrapping_key(pin, salt, n=kdf["n"], r=kdf["r"], p=kdf["p"])

    def verify_pin(self, pin: str) -> Tuple[bool, str]:
        """Verify the first factor without exposing vault details or accepting 2FA yet."""
        rem = self.get_lockout_remaining()
        if rem:
            return False, f"Troppi tentativi falliti. Riprova tra {rem} secondi."
        try:
            wrapping_key = self._derive_key_from_pin(pin)
            unwrap_secret(self._data["wrapped_master_key"], wrapping_key, aad=b"folderencrypt-mk-v1")
            unwrap_secret(self._data["wrapped_totp_secret"], wrapping_key, aad=b"folderencrypt-totp-v1")
            return True, "PIN corretto."
        except CryptoError:
            lockout = self._record_failed_attempt()
            if lockout:
                return False, f"PIN errato. Blocco di sicurezza attivo per {lockout} secondi."
            return False, "PIN errato."

    def device_trust_prompted(self) -> bool:
        return bool(self._data.get("security", {}).get("device_trust_prompted", False))

    def mark_device_trust_prompted(self) -> None:
        self._data.setdefault("security", {})["device_trust_prompted"] = True
        self.save()

    def trusted_device_days(self, pin: str) -> int:
        """Return remaining trusted-device days after verifying the PIN-bound proof."""
        try:
            key = self._derive_key_from_pin(pin)
            unwrap_secret(self._data["wrapped_master_key"], key, aad=b"folderencrypt-mk-v1")
            record = self._data.get("security", {}).get("trusted_device", {})
            expiry = int(record.get("expires_at", 0))
            proof = str(record.get("proof", ""))
            expected = hmac.new(key, f"folderencrypt-device-trust-v1:{expiry}".encode(), hashlib.sha256).hexdigest()
            if expiry <= int(time.time()) or not hmac.compare_digest(proof, expected):
                return 0
            return max(1, (expiry - int(time.time()) + 86399) // 86400)
        except (CryptoError, KeyError, TypeError, ValueError):
            return 0

    def authenticate_trusted_device(self, pin: str) -> Tuple[bool, Optional[bytes], str]:
        """Authenticate with PIN only when this device's signed trust period is active."""
        if self.trusted_device_days(pin) <= 0:
            return False, None, "Fiducia del dispositivo scaduta o non valida."
        try:
            key = self._derive_key_from_pin(pin)
            master_key = unwrap_secret(self._data["wrapped_master_key"], key, aad=b"folderencrypt-mk-v1")
            self._reset_failed_attempts()
            return True, master_key, "Accesso PIN-only su dispositivo fidato."
        except CryptoError:
            return False, None, "PIN non valido."

    def set_device_trust(self, pin: str, days: int) -> None:
        if days not in (10, 30):
            raise ValueError("La durata deve essere di 10 o 30 giorni.")
        key = self._derive_key_from_pin(pin)
        unwrap_secret(self._data["wrapped_master_key"], key, aad=b"folderencrypt-mk-v1")
        expiry = int(time.time()) + days * 86400
        proof = hmac.new(key, f"folderencrypt-device-trust-v1:{expiry}".encode(), hashlib.sha256).hexdigest()
        security = self._data.setdefault("security", {})
        security["trusted_device"] = {"expires_at": expiry, "proof": proof}
        self.save()

    def revoke_device_trust(self) -> None:
        self._data.setdefault("security", {}).pop("trusted_device", None)
        self.save()

    def get_lockout_remaining(self) -> int:
        """Restituisce i secondi residui di blocco per tentativi falliti (0 se non bloccato)."""
        with self._lock:
            until = float(self._data.get("security", {}).get("lockout_until", 0.0))
            rem = int(until - time.time())
            return max(0, rem)

    def _record_failed_attempt(self) -> int:
        """Registra un tentativo errato. Restituisce i secondi di eventuale lockout attivato."""
        with self._lock:
            sec = self._data.setdefault("security", {"failed_attempts": 0, "lockout_level": 0, "lockout_until": 0.0})
            sec["failed_attempts"] = int(sec.get("failed_attempts", 0)) + 1
            lockout_secs = 0
            if sec["failed_attempts"] >= self.MAX_FAILED_ATTEMPTS:
                level = int(sec.get("lockout_level", 0))
                lockout_secs = self.LOCKOUT_DURATIONS[min(level, len(self.LOCKOUT_DURATIONS) - 1)]
                sec["lockout_until"] = time.time() + lockout_secs
                sec["lockout_level"] = level + 1
                sec["failed_attempts"] = 0
            self.save()
            return lockout_secs

    def _reset_failed_attempts(self) -> None:
        with self._lock:
            sec = self._data.setdefault("security", {})
            sec["failed_attempts"] = 0
            sec["lockout_level"] = 0
            sec["lockout_until"] = 0.0
            self.save()

    def authenticate(
        self,
        pin: str,
        totp_code: str,
        use_recovery_code: bool = False,
    ) -> Tuple[bool, Optional[bytes], str]:
        """
        Verifica PIN e codice 2FA (o codice di recupero).
        Restituisce (ok, master_key_o_None, messaggio_errore_o_info).
        """
        rem = self.get_lockout_remaining()
        if rem > 0:
            return False, None, f"Troppi tentativi falliti. Riprova tra {rem} secondi."

        try:
            wrapping_key = self._derive_key_from_pin(pin)
            master_key = unwrap_secret(self._data["wrapped_master_key"], wrapping_key, aad=b"folderencrypt-mk-v1")
            totp_secret = unwrap_secret(
                self._data["wrapped_totp_secret"], wrapping_key, aad=b"folderencrypt-totp-v1"
            ).decode("utf-8")
        except CryptoError:
            lockout = self._record_failed_attempt()
            if lockout > 0:
                return False, None, f"PIN errato. Blocco di sicurezza attivo per {lockout} secondi."
            return False, None, "PIN errato."

        if use_recovery_code:
            ok, _idx = verify_and_consume_recovery_code(totp_code, self._data.get("recovery_codes", []))
            if not ok:
                lockout = self._record_failed_attempt()
                if lockout > 0:
                    return False, None, f"Codice di recupero non valido. Blocco attivo per {lockout} secondi."
                return False, None, "Codice di recupero non valido o già utilizzato."
            self._reset_failed_attempts()
            return True, master_key, "Autenticazione tramite codice di recupero riuscita."

        if not verify_totp(totp_secret, totp_code):
            lockout = self._record_failed_attempt()
            if lockout > 0:
                return False, None, f"Codice 2FA errato. Blocco di sicurezza attivo per {lockout} secondi."
            return False, None, "Codice 2FA errato o scaduto."

        self._reset_failed_attempts()
        return True, master_key, "OK"

    def change_pin(self, old_pin: str, new_pin: str) -> None:
        """Cambia il PIN ri-cifrando Master Key e segreto TOTP."""
        if len(new_pin) < 6:
            raise ValueError("Il nuovo PIN/Passphrase deve contenere almeno 6 caratteri.")
        old_key = self._derive_key_from_pin(old_pin)
        master_key = unwrap_secret(self._data["wrapped_master_key"], old_key, aad=b"folderencrypt-mk-v1")
        totp_secret = unwrap_secret(self._data["wrapped_totp_secret"], old_key, aad=b"folderencrypt-totp-v1")

        kdf = self._data["kdf"]
        new_salt = secrets.token_bytes(32)
        new_key = derive_wrapping_key(new_pin, new_salt, n=kdf["n"], r=kdf["r"], p=kdf["p"])

        with self._lock:
            self._data["kdf"]["salt"] = base64.b64encode(new_salt).decode("ascii")
            self._data["wrapped_master_key"] = wrap_secret(master_key, new_key, aad=b"folderencrypt-mk-v1")
            self._data["wrapped_totp_secret"] = wrap_secret(totp_secret, new_key, aad=b"folderencrypt-totp-v1")
            self._data.setdefault("security", {}).pop("trusted_device", None)
            self.save()

    def update_totp_secret(self, pin: str, new_totp_secret: str, new_recovery_codes: Optional[List[str]] = None) -> None:
        """Aggiorna il segreto 2FA TOTP (richiede il PIN corrente per ri-cifrarlo)."""
        wrapping_key = self._derive_key_from_pin(pin)
        # Verifica PIN prima di aggiornare
        _ = unwrap_secret(self._data["wrapped_master_key"], wrapping_key, aad=b"folderencrypt-mk-v1")
        with self._lock:
            self._data["wrapped_totp_secret"] = wrap_secret(
                new_totp_secret.encode("utf-8"), wrapping_key, aad=b"folderencrypt-totp-v1"
            )
            if new_recovery_codes is not None:
                self._data["recovery_codes"] = [hash_recovery_code(c) for c in new_recovery_codes]
            self.save()

    def remaining_recovery_codes(self) -> int:
        with self._lock:
            return sum(1 for c in self._data.get("recovery_codes", []) if not c.get("used", False))

    def get_settings(self) -> AppSettings:
        with self._lock:
            raw = self._data.get("settings", {})
            defaults = asdict(AppSettings())
            defaults.update(raw)
            return AppSettings(**defaults)

    def update_settings(self, settings: AppSettings) -> None:
        with self._lock:
            self._data["settings"] = asdict(settings)
            self.save()

    def list_folders(self) -> List[TrackedFolder]:
        with self._lock:
            return [TrackedFolder(**item) for item in self._data.get("folders", {}).values()]

    def get_folder(self, path: str) -> Optional[TrackedFolder]:
        norm = os.path.normcase(os.path.abspath(path))
        with self._lock:
            raw = self._data.get("folders", {}).get(norm)
            return TrackedFolder(**raw) if raw else None

    def upsert_folder(self, folder: TrackedFolder) -> None:
        norm = os.path.normcase(os.path.abspath(folder.path))
        with self._lock:
            folders = self._data.setdefault("folders", {})
            folders[norm] = asdict(folder)
            self.save()

    def remove_folder(self, path: str) -> None:
        norm = os.path.normcase(os.path.abspath(path))
        with self._lock:
            folders = self._data.get("folders", {})
            if norm in folders:
                del folders[norm]
                self.save()

    def get_folder_dict(self) -> Dict[str, TrackedFolder]:
        with self._lock:
            return {k: TrackedFolder(**v) for k, v in self._data.get("folders", {}).items()}
