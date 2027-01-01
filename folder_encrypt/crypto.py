"""Modulo crittografico: Envelope Encryption (Scrypt + AES-256-GCM) e cifratura file a blocchi."""

from __future__ import annotations

import base64
import hashlib
import json
import os
import secrets
import struct
from pathlib import Path
from typing import Callable, Optional

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from cryptography.hazmat.primitives.kdf.scrypt import Scrypt

# Costanti di formato file crittografato (.fenc)
FILE_MAGIC = b"FENC"
FILE_VERSION = 1
DEFAULT_CHUNK_SIZE = 1024 * 1024  # 1 MiB
SALT_SIZE = 32
NONCE_SIZE = 12
KEY_SIZE = 32

# Parametri Scrypt memory-hard (bilanciati per sicurezza e reattività su desktop Windows)
SCRYPT_N = 2**15  # 32768 (~32 MiB RAM)
SCRYPT_R = 8
SCRYPT_P = 1

# Nome del file manifest presente dentro una cartella bloccata
MANIFEST_FILENAME = ".folderencrypt.lock"
ENCRYPTED_EXT = ".dat"

# Header binario fisso: magic(4) + version(1) + salt(32) + base_nonce(12) + chunk_size(4) + meta_len(4)
HEADER_STRUCT = struct.Struct(">4sB32s12sII")


class CryptoError(Exception):
    """Errore generico di crittografia o verifica integrità."""


def generate_master_key() -> bytes:
    """Genera una Master Key casuale a 256 bit."""
    return secrets.token_bytes(KEY_SIZE)


def derive_wrapping_key(
    pin: str,
    salt: bytes,
    n: int = SCRYPT_N,
    r: int = SCRYPT_R,
    p: int = SCRYPT_P,
) -> bytes:
    """Deriva una chiave a 256 bit da PIN/passphrase usando Scrypt."""
    kdf = Scrypt(salt=salt, length=KEY_SIZE, n=n, r=r, p=p)
    return kdf.derive(pin.encode("utf-8"))


def wrap_secret(plaintext: bytes, wrapping_key: bytes, aad: bytes = b"") -> dict:
    """Cifra un segreto (es. Master Key o seed TOTP) con AES-256-GCM."""
    nonce = secrets.token_bytes(NONCE_SIZE)
    aesgcm = AESGCM(wrapping_key)
    ciphertext = aesgcm.encrypt(nonce, plaintext, aad or None)
    return {
        "nonce": base64.b64encode(nonce).decode("ascii"),
        "ct": base64.b64encode(ciphertext).decode("ascii"),
    }


def unwrap_secret(wrapped: dict, wrapping_key: bytes, aad: bytes = b"") -> bytes:
    """Decifra un segreto cifrato con wrap_secret. Solleva CryptoError se errato."""
    try:
        nonce = base64.b64decode(wrapped["nonce"])
        ct = base64.b64decode(wrapped["ct"])
        aesgcm = AESGCM(wrapping_key)
        return aesgcm.decrypt(nonce, ct, aad or None)
    except (KeyError, ValueError, InvalidTag) as exc:
        raise CryptoError("PIN errato o dati di configurazione corrotti/manomessi.") from exc


def derive_file_key(master_key: bytes, salt: bytes, info: bytes = b"folderencrypt-file-key-v1") -> bytes:
    """Deriva una chiave unica per singolo file/oggetto usando HKDF-SHA256."""
    hkdf = HKDF(
        algorithm=hashes.SHA256(),
        length=KEY_SIZE,
        salt=salt,
        info=info,
    )
    return hkdf.derive(master_key)


def _chunk_nonce(base_nonce: bytes, index: int) -> bytes:
    """Calcola il nonce deterministico per il chunk i-esimo (XOR degli ultimi 8 byte)."""
    base_int = int.from_bytes(base_nonce, "big")
    xor_val = base_int ^ index
    return xor_val.to_bytes(NONCE_SIZE, "big")


def _chunk_aad(salt: bytes, index: int, is_final: bool) -> bytes:
    """AAD autenticata per prevenire riordino, troncamento o scambio di chunk."""
    flag = b"\x01" if is_final else b"\x00"
    return FILE_MAGIC + bytes([FILE_VERSION]) + salt + struct.pack(">Q", index) + flag


def _secure_delete_file(path: Path) -> None:
    """Sovrascrive (best-effort) il contenuto di un file prima di eliminarlo."""
    try:
        if path.exists() and path.is_file():
            size = path.stat().st_size
            if size > 0 and size <= 64 * 1024 * 1024:
                # Sovrascrive con byte casuali fino a 64 MiB per evitare latenze eccessive
                with open(path, "r+b") as f:
                    remaining = size
                    while remaining > 0:
                        to_write = min(remaining, DEFAULT_CHUNK_SIZE)
                        f.write(os.urandom(to_write))
                        remaining -= to_write
                    f.flush()
                    os.fsync(f.fileno())
            elif size > 64 * 1024 * 1024:
                # Per file molto grandi sovrascrive i primi e gli ultimi 2 MiB
                with open(path, "r+b") as f:
                    f.write(os.urandom(min(size, 2 * DEFAULT_CHUNK_SIZE)))
                    f.seek(max(0, size - 2 * DEFAULT_CHUNK_SIZE))
                    f.write(os.urandom(min(size, 2 * DEFAULT_CHUNK_SIZE)))
                    f.flush()
                    os.fsync(f.fileno())
            path.unlink(missing_ok=True)
    except OSError:
        # If overwrite fails, keep the plaintext file. Deleting it would falsely
        # suggest that it was securely erased (and could lose the only copy).
        raise


def encrypt_file(
    src_path: Path,
    dst_path: Path,
    master_key: bytes,
    original_rel_path: str,
    chunk_size: int = DEFAULT_CHUNK_SIZE,
    remove_source: bool = True,
    progress_cb: Optional[Callable[[int], None]] = None,
) -> dict:
    """
    Cifra un file in modalità streaming con AES-256-GCM a chunk.
    Salva anche i metadati (percorso relativo originale, dimensione, mtime, SHA-256) cifrati nell'header.
    Scrive prima su un file temporaneo e rinomina atomicamente al termine.
    """
    salt = secrets.token_bytes(SALT_SIZE)
    base_nonce = secrets.token_bytes(NONCE_SIZE)
    file_key = derive_file_key(master_key, salt)
    aesgcm = AESGCM(file_key)

    stat = src_path.stat()
    orig_size = stat.st_size
    orig_mtime = stat.st_mtime

    # Calcolo SHA-256 in streaming durante la lettura iniziale o pre-pass leggero
    sha256_hasher = hashlib.sha256()
    with open(src_path, "rb") as f_hash:
        while True:
            buf = f_hash.read(chunk_size)
            if not buf:
                break
            sha256_hasher.update(buf)
    orig_sha256 = sha256_hasher.hexdigest()

    meta = {
        "rel_path": original_rel_path.replace("\\", "/"),
        "size": orig_size,
        "mtime": orig_mtime,
        "sha256": orig_sha256,
    }
    meta_bytes = json.dumps(meta, ensure_ascii=False).encode("utf-8")
    meta_nonce = _chunk_nonce(base_nonce, 0)
    meta_aad = FILE_MAGIC + bytes([FILE_VERSION]) + salt + b"META"
    enc_meta = aesgcm.encrypt(meta_nonce, meta_bytes, meta_aad)

    tmp_path = dst_path.with_suffix(dst_path.suffix + ".tmp")
    header = HEADER_STRUCT.pack(
        FILE_MAGIC,
        FILE_VERSION,
        salt,
        base_nonce,
        chunk_size,
        len(enc_meta),
    )

    try:
        with open(src_path, "rb") as f_in, open(tmp_path, "wb") as f_out:
            f_out.write(header)
            f_out.write(enc_meta)

            chunk_index = 1
            current = f_in.read(chunk_size)
            if not current:
                # File vuoto: emette comunque un chunk finale autenticato
                ct = aesgcm.encrypt(
                    _chunk_nonce(base_nonce, chunk_index),
                    b"",
                    _chunk_aad(salt, chunk_index, True),
                )
                f_out.write(struct.pack(">I", len(ct)))
                f_out.write(ct)
            else:
                while current:
                    nxt = f_in.read(chunk_size)
                    is_final = len(nxt) == 0
                    ct = aesgcm.encrypt(
                        _chunk_nonce(base_nonce, chunk_index),
                        current,
                        _chunk_aad(salt, chunk_index, is_final),
                    )
                    f_out.write(struct.pack(">I", len(ct)))
                    f_out.write(ct)
                    if progress_cb:
                        progress_cb(len(current))
                    current = nxt
                    chunk_index += 1

            f_out.flush()
            os.fsync(f_out.fileno())

        # Windows sandbox/antivirus scanners may briefly hold the completed temp file.
        import time
        for attempt in range(6):
            try:
                import time
                for attempt in range(6):
                    try:
                        os.replace(tmp_path, dst_path)
                        break
                    except PermissionError:
                        if attempt == 5:
                            raise
                        time.sleep(0.1 * (attempt + 1))
                break
            except PermissionError:
                if attempt == 5:
                    raise
                time.sleep(0.1 * (attempt + 1))
    except Exception as exc:
        tmp_path.unlink(missing_ok=True)
        raise CryptoError(f"Errore durante la cifratura di '{src_path.name}': {exc}") from exc

    if remove_source:
        try:
            _secure_delete_file(src_path)
        except OSError as exc:
            # Keep the authenticated ciphertext and report the incomplete cleanup.
            raise CryptoError(
                f"File cifrato, ma non è stato possibile rimuovere l'originale '{src_path.name}': {exc}"
            ) from exc

    return meta


def read_encrypted_metadata(enc_path: Path, master_key: bytes) -> dict:
    """Legge e autentica solo i metadati cifrati di un file .fenc senza decifrare il corpo."""
    try:
        with open(enc_path, "rb") as f:
            hdr_data = f.read(HEADER_STRUCT.size)
            if len(hdr_data) != HEADER_STRUCT.size:
                raise CryptoError(f"Header troncato in '{enc_path.name}'.")
            magic, version, salt, base_nonce, _chunk_size, meta_len = HEADER_STRUCT.unpack(hdr_data)
            if magic != FILE_MAGIC or version != FILE_VERSION:
                raise CryptoError(f"Formato file non valido: '{enc_path.name}'.")
            enc_meta = f.read(meta_len)
            if len(enc_meta) != meta_len:
                raise CryptoError(f"Metadati troncati in '{enc_path.name}'.")
    except OSError as exc:
        raise CryptoError(f"Impossibile leggere '{enc_path.name}': {exc}") from exc

    file_key = derive_file_key(master_key, salt)
    aesgcm = AESGCM(file_key)
    meta_nonce = _chunk_nonce(base_nonce, 0)
    meta_aad = FILE_MAGIC + bytes([FILE_VERSION]) + salt + b"META"
    try:
        meta_bytes = aesgcm.decrypt(meta_nonce, enc_meta, meta_aad)
        return json.loads(meta_bytes.decode("utf-8"))
    except (InvalidTag, ValueError, UnicodeDecodeError) as exc:
        raise CryptoError(f"Integrità metadati compromessa o chiave errata per '{enc_path.name}'.") from exc


def decrypt_file(
    enc_path: Path,
    target_root: Path,
    master_key: bytes,
    remove_encrypted: bool = True,
    progress_cb: Optional[Callable[[int], None]] = None,
    output_rel_path: str | None = None,
) -> Path:
    """
    Decifra un file .fenc verificando integrità GCM di ogni chunk, ordine, troncamento e SHA-256 finale.
    Ripristina il percorso relativo originale e la data di modifica (mtime).
    """
    try:
        with open(enc_path, "rb") as f_in:
            hdr_data = f_in.read(HEADER_STRUCT.size)
            if len(hdr_data) != HEADER_STRUCT.size:
                raise CryptoError(f"Header non valido in '{enc_path.name}'.")
            magic, version, salt, base_nonce, _chunk_size, meta_len = HEADER_STRUCT.unpack(hdr_data)
            if magic != FILE_MAGIC or version != FILE_VERSION:
                raise CryptoError(f"Formato file non riconosciuto: '{enc_path.name}'.")

            enc_meta = f_in.read(meta_len)
            if len(enc_meta) != meta_len:
                raise CryptoError(f"Metadati troncati in '{enc_path.name}'.")

            file_key = derive_file_key(master_key, salt)
            aesgcm = AESGCM(file_key)
            meta_nonce = _chunk_nonce(base_nonce, 0)
            meta_aad = FILE_MAGIC + bytes([FILE_VERSION]) + salt + b"META"
            try:
                meta = json.loads(aesgcm.decrypt(meta_nonce, enc_meta, meta_aad).decode("utf-8"))
            except (InvalidTag, ValueError, UnicodeDecodeError) as exc:
                raise CryptoError(f"Chiave errata o metadati manomessi in '{enc_path.name}'.") from exc

            rel_path = Path(output_rel_path or meta["rel_path"])
            # Prevenzione path traversal (Zip Slip style)
            dst_path = (target_root / rel_path).resolve()
            root_resolved = target_root.resolve()
            if root_resolved not in dst_path.parents and dst_path != root_resolved:
                raise CryptoError(f"Percorso non sicuro rilevato nei metadati di '{enc_path.name}'.")

            dst_path.parent.mkdir(parents=True, exist_ok=True)
            tmp_path = dst_path.with_name(f".{dst_path.name}.dec.tmp")

            sha256_hasher = hashlib.sha256()
            chunk_index = 1
            saw_final = False

            try:
                with open(tmp_path, "wb") as f_out:
                    while True:
                        len_bytes = f_in.read(4)
                        if not len_bytes:
                            break
                        if len(len_bytes) != 4:
                            raise CryptoError(f"Lunghezza blocco corrotta in '{enc_path.name}'.")
                        (ct_len,) = struct.unpack(">I", len_bytes)
                        ct = f_in.read(ct_len)
                        if len(ct) != ct_len:
                            raise CryptoError(f"Blocco dati troncato in '{enc_path.name}'.")

                        # Verifica se questo è l'ultimo chunk nel file
                        peek = f_in.read(1)
                        is_final = len(peek) == 0
                        if peek:
                            f_in.seek(-1, os.SEEK_CUR)

                        try:
                            pt = aesgcm.decrypt(
                                _chunk_nonce(base_nonce, chunk_index),
                                ct,
                                _chunk_aad(salt, chunk_index, is_final),
                            )
                        except InvalidTag as exc:
                            raise CryptoError(
                                f"Manomissione rilevata o chiave errata nel blocco {chunk_index} di '{enc_path.name}'."
                            ) from exc

                        f_out.write(pt)
                        sha256_hasher.update(pt)
                        if progress_cb and pt:
                            progress_cb(len(pt))
                        chunk_index += 1
                        if is_final:
                            saw_final = True
                            break

                    f_out.flush()
                    os.fsync(f_out.fileno())

                if not saw_final:
                    raise CryptoError(f"File crittografato privo del blocco finale: '{enc_path.name}'.")

                if meta.get("sha256") and sha256_hasher.hexdigest() != meta["sha256"]:
                    raise CryptoError(f"Checksum SHA-256 non corrispondente per '{meta['rel_path']}'.")

                os.replace(tmp_path, dst_path)
            except Exception:
                tmp_path.unlink(missing_ok=True)
                raise

        # Ripristina timestamp di modifica originale
        if "mtime" in meta:
            try:
                os.utime(dst_path, (meta["mtime"], meta["mtime"]))
            except OSError:
                pass

        if remove_encrypted:
            enc_path.unlink(missing_ok=True)

        return dst_path
    except CryptoError:
        raise
    except OSError as exc:
        raise CryptoError(f"Errore I/O durante la decifratura di '{enc_path.name}': {exc}") from exc


def encrypt_json_blob(data: dict, master_key: bytes, aad: bytes = b"folderencrypt-manifest-v1") -> bytes:
    """Cifra un dizionario JSON con AES-256-GCM usando una chiave derivata dalla Master Key."""
    salt = secrets.token_bytes(SALT_SIZE)
    key = derive_file_key(master_key, salt, info=b"folderencrypt-manifest-key-v1")
    nonce = secrets.token_bytes(NONCE_SIZE)
    aesgcm = AESGCM(key)
    ct = aesgcm.encrypt(nonce, json.dumps(data, ensure_ascii=False).encode("utf-8"), aad)
    return FILE_MAGIC + bytes([FILE_VERSION]) + salt + nonce + ct


def decrypt_json_blob(blob: bytes, master_key: bytes, aad: bytes = b"folderencrypt-manifest-v1") -> dict:
    """Decifra un blob prodotto da encrypt_json_blob."""
    min_len = 4 + 1 + SALT_SIZE + NONCE_SIZE + 16
    if len(blob) < min_len or blob[:4] != FILE_MAGIC or blob[4] != FILE_VERSION:
        raise CryptoError("Manifest della cartella non valido o corrotto.")
    offset = 5
    salt = blob[offset : offset + SALT_SIZE]
    offset += SALT_SIZE
    nonce = blob[offset : offset + NONCE_SIZE]
    offset += NONCE_SIZE
    ct = blob[offset:]
    key = derive_file_key(master_key, salt, info=b"folderencrypt-manifest-key-v1")
    aesgcm = AESGCM(key)
    try:
        pt = aesgcm.decrypt(nonce, ct, aad)
        return json.loads(pt.decode("utf-8"))
    except (InvalidTag, ValueError, UnicodeDecodeError) as exc:
        raise CryptoError("Impossibile decifrare il manifest della cartella.") from exc


def encrypt_directory(source: Path, vault: Path, master_key: bytes) -> tuple[int, int]:
    """Encrypt every regular file under source, preserving relative paths in metadata."""
    source = source.resolve()
    vault.mkdir(parents=True, exist_ok=True)
    vault_resolved = vault.resolve()
    files = [
        p for p in source.rglob("*")
        if p.is_file()
        and vault_resolved not in p.resolve().parents
        and not (p.parent.resolve() == source and p.name.lower() == "desktop.ini")
    ]
    count = total = 0
    for path in files:
        rel = path.relative_to(source)
        # Do not expose original names or directory structure in the vault.
        # The authenticated encrypted metadata retains the original relative path.
        dest = vault / (secrets.token_hex(16) + ENCRYPTED_EXT)
        size = path.stat().st_size
        encrypt_file(path, dest, master_key, rel.as_posix(), remove_source=True)
        count += 1
        total += size
    return count, total


def decrypt_directory(vault: Path, workspace: Path, master_key: bytes) -> tuple[int, int]:
    """Restore authenticated files, safely resuming a previously partial restore."""
    vault = vault.resolve()
    workspace.mkdir(parents=True, exist_ok=True)
    # Accept legacy .fenc vaults while new files use an uninformative extension.
    enc_files = sorted(
        p for p in vault.rglob("*")
        if p.is_file() and p.suffix.lower() in {ENCRYPTED_EXT, ".fenc"}
    )
    groups: dict[str, list[tuple[Path, dict, Path]]] = {}
    vault_resolved = vault.resolve()
    for path in enc_files:
        meta = read_encrypted_metadata(path, master_key)
        rel = Path(meta["rel_path"])
        target = (workspace / rel).resolve()
        if workspace not in target.parents:
            raise CryptoError(f"Percorso non sicuro nei metadati: {meta['rel_path']}")
        if target == vault_resolved or vault_resolved in target.parents:
            raise CryptoError(f"Il percorso originale è riservato all'archivio: {meta['rel_path']}")
        key = rel.as_posix().casefold()
        groups.setdefault(key, []).append((path, meta, target))

    # Identical copies are redundant; conflicting copies are restored beside the
    # original with an explicit recovery suffix so no version is discarded.
    entries: list[tuple[Path, dict, Path, str]] = []
    for copies in groups.values():
        copies.sort(key=lambda item: item[0].name)
        first_path, first_meta, first_target = copies[0]
        entries.append((first_path, first_meta, first_target, first_meta["rel_path"]))
        base_rel = Path(first_meta["rel_path"])
        conflict_number = 1
        for path, meta, _target in copies[1:]:
            if meta.get("sha256") == first_meta.get("sha256"):
                continue
            while True:
                conflict_number += 1
                suffix = f" (recuperato {conflict_number})"
                candidate_rel = base_rel.with_name(base_rel.stem + suffix + base_rel.suffix)
                candidate_target = (workspace / candidate_rel).resolve()
                if not candidate_target.exists() and all(e[2] != candidate_target for e in entries):
                    break
            entries.append((path, meta, candidate_target, candidate_rel.as_posix()))

    expected = {target.relative_to(workspace).as_posix().casefold() for _, _, target, _ in entries}
    if workspace.exists():
        for existing in workspace.rglob("*"):
            if not existing.is_file():
                continue
            if vault_resolved in existing.resolve().parents:
                continue
            rel = existing.relative_to(workspace).as_posix()
            normalized = rel.casefold()
            if normalized not in expected:
                # Merge with the existing directory. Never overwrite unrelated files.
                continue
            matching = next(meta for _, meta, target, _ in entries if target == existing.resolve())
            digest = hashlib.sha256()
            with existing.open("rb") as stream:
                for block in iter(lambda: stream.read(DEFAULT_CHUNK_SIZE), b""):
                    digest.update(block)
            if matching.get("sha256") and digest.hexdigest() != matching["sha256"]:
                # Preserve an existing file that differs from the archived copy;
                # choose a recovery name for the archived content.
                source_entry = next(e for e in entries if e[2] == existing.resolve())
                path, meta, _target, output_rel = source_entry
                rel_path = Path(output_rel)
                n = 1
                while True:
                    n += 1
                    recovered = rel_path.with_name(f"{rel_path.stem} (recuperato {n}){rel_path.suffix}")
                    recovered_target = (workspace / recovered).resolve()
                    if not recovered_target.exists():
                        break
                entries.remove(source_entry)
                entries.append((path, meta, recovered_target, recovered.as_posix()))
                expected.add(recovered_target.relative_to(workspace).as_posix().casefold())
                expected.discard(normalized)

    count = total = 0
    for path, meta, target, output_rel in entries:
        size = int(meta.get("size", 0))
        if not target.exists():
            decrypt_file(path, workspace, master_key, remove_encrypted=False, output_rel_path=output_rel)
        count += 1
        total += size
    return count, total
