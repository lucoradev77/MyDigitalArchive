"""Password-protected, portable encrypted ZIP packages (.fepack)."""
from __future__ import annotations

import os
import secrets
import shutil
import stat
import struct
import tempfile
import zipfile
from pathlib import Path, PurePosixPath

from .crypto import CryptoError, SCRYPT_N, SCRYPT_P, SCRYPT_R, decrypt_file, derive_wrapping_key, encrypt_file

PACKAGE_MAGIC = b"FEPK"
PACKAGE_VERSION = 1
PACKAGE_HEADER = struct.Struct(">4sB32s")


def _zip_inputs(source: Path, archive: zipfile.ZipFile) -> int:
    source = source.resolve()
    if source.is_dir():
        for item in source.rglob("*"):
            if item.is_symlink():
                raise CryptoError(f"I link simbolici non sono inclusi nei pacchetti: {item}")
    files = [source] if source.is_file() else sorted(p for p in source.rglob("*") if p.is_file())
    for path in files:
        if path.is_symlink():
            raise CryptoError(f"I link simbolici non sono inclusi nei pacchetti: {path}")
        arcname = path.name if source.is_file() else path.relative_to(source).as_posix()
        archive.write(path, arcname=arcname)
    if not files and source.is_file():
        raise CryptoError("Il file selezionato non è leggibile.")
    return len(files)


def create_package(source: Path, output: Path, password: str) -> tuple[int, int]:
    """Zip one file or directory, then encrypt the ZIP as an authenticated FEPK."""
    source = source.resolve()
    output = output.resolve()
    if not source.exists() or not (source.is_file() or source.is_dir()):
        raise CryptoError("Il contenuto selezionato non esiste.")
    if source.is_file() and source == output:
        raise CryptoError("Il file di destinazione non può coincidere con il file sorgente.")
    if source.is_dir() and output.is_relative_to(source):
        raise CryptoError("Salva il pacchetto fuori dalla cartella da includere.")
    if len(password) < 12:
        raise CryptoError("Usa una password di almeno 12 caratteri.")
    output.parent.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory(prefix="folderencrypt-package-") as temp_dir:
        temp = Path(temp_dir)
        zip_path = temp / "content.zip"
        encrypted_path = temp / "content.fenc"
        with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
            count = _zip_inputs(source, archive)

        salt = secrets.token_bytes(32)
        key = derive_wrapping_key(password, salt, n=SCRYPT_N, r=SCRYPT_R, p=SCRYPT_P)
        encrypt_file(zip_path, encrypted_path, key, "content.zip", remove_source=False)

        temp_output = output.with_name(output.name + ".tmp")
        try:
            with temp_output.open("wb") as target, encrypted_path.open("rb") as payload:
                target.write(PACKAGE_HEADER.pack(PACKAGE_MAGIC, PACKAGE_VERSION, salt))
                shutil.copyfileobj(payload, target, length=1024 * 1024)
                target.flush()
                os.fsync(target.fileno())
            os.replace(temp_output, output)
        except Exception:
            temp_output.unlink(missing_ok=True)
            raise
    return count, output.stat().st_size


def _safe_zip_name(name: str) -> PurePosixPath:
    rel = PurePosixPath(name.replace("\\", "/"))
    if rel.is_absolute() or not rel.parts or any(part in {"", ".", ".."} for part in rel.parts):
        raise CryptoError(f"Percorso non sicuro nell'archivio: {name}")
    if ":" in rel.parts[0]:
        raise CryptoError(f"Percorso non valido nell'archivio: {name}")
    return rel


def open_package(package: Path, password: str, destination: Path) -> tuple[int, int]:
    """Authenticate and safely extract a FEPK into destination, merging without overwrite."""
    package = package.resolve()
    destination = destination.resolve()
    destination.mkdir(parents=True, exist_ok=True)
    with package.open("rb") as stream:
        header = stream.read(PACKAGE_HEADER.size)
        if len(header) != PACKAGE_HEADER.size:
            raise CryptoError("Pacchetto troncato o non valido.")
        magic, version, salt = PACKAGE_HEADER.unpack(header)
        if magic != PACKAGE_MAGIC or version != PACKAGE_VERSION:
            raise CryptoError("Formato pacchetto non riconosciuto.")

        with tempfile.TemporaryDirectory(prefix="folderencrypt-open-") as temp_dir:
            temp = Path(temp_dir)
            encrypted_path = temp / "payload.fenc"
            with encrypted_path.open("wb") as payload:
                shutil.copyfileobj(stream, payload, length=1024 * 1024)
            key = derive_wrapping_key(password, salt, n=SCRYPT_N, r=SCRYPT_R, p=SCRYPT_P)
            zip_path = decrypt_file(encrypted_path, temp, key, remove_encrypted=False)

            count = total_size = 0
            with zipfile.ZipFile(zip_path, "r") as archive:
                for info in archive.infolist():
                    rel = _safe_zip_name(info.filename)
                    mode = info.external_attr >> 16
                    if stat.S_ISLNK(mode):
                        raise CryptoError(f"I link simbolici non sono estratti: {info.filename}")
                    target = (destination / Path(*rel.parts)).resolve()
                    if destination != target and destination not in target.parents:
                        raise CryptoError(f"Percorso di estrazione non sicuro: {info.filename}")
                    if info.is_dir():
                        target.mkdir(parents=True, exist_ok=True)
                        continue
                    target.parent.mkdir(parents=True, exist_ok=True)
                    if target.exists():
                        index = 2
                        while True:
                            candidate = target.with_name(f"{target.stem} (recuperato {index}){target.suffix}")
                            if not candidate.exists():
                                target = candidate
                                break
                            index += 1
                    with archive.open(info, "r") as source_stream, target.open("xb") as target_stream:
                        shutil.copyfileobj(source_stream, target_stream, length=1024 * 1024)
                    count += 1
                    total_size += info.file_size
            return count, total_size
