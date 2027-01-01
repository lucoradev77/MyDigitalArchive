"""Standalone password-encrypted HTML shares for text and single files."""
from __future__ import annotations

import base64
import json
import mimetypes
import os
import secrets
from pathlib import Path

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC

AAD = b"FolderEncrypt-HTML-share-v1"
ITERATIONS = 600_000
MAX_BYTES = 20 * 1024 * 1024


def create_html_share(output: Path, password: str, *, text: str | None = None,
                      source_file: Path | None = None) -> tuple[int, str]:
    if len(password) < 12:
        raise ValueError("La password deve contenere almeno 12 caratteri.")
    if (text is None) == (source_file is None):
        raise ValueError("Seleziona un testo oppure un singolo file.")
    if source_file is not None:
        source_file = source_file.resolve()
        if not source_file.is_file():
            raise ValueError("Il file selezionato non esiste.")
        size = source_file.stat().st_size
        if size > MAX_BYTES:
            raise ValueError("Il limite per la condivisione HTML è 20 MiB per file.")
        if source_file == output.resolve():
            raise ValueError("Il file HTML non può sovrascrivere il file sorgente.")
        payload = {"kind": "file", "name": source_file.name,
                   "mime": mimetypes.guess_type(source_file.name)[0] or "application/octet-stream",
                   "data": base64.b64encode(source_file.read_bytes()).decode("ascii")}
        content_size, kind = size, "file"
    else:
        text = text or ""
        if not text.strip():
            raise ValueError("Inserisci un testo prima di creare la condivisione.")
        content_size = len(text.encode("utf-8"))
        if content_size > MAX_BYTES:
            raise ValueError("Il testo supera il limite di 20 MiB.")
        payload, kind = {"kind": "text", "text": text}, "text"

    salt, nonce = secrets.token_bytes(16), secrets.token_bytes(12)
    key = PBKDF2HMAC(hashes.SHA256(), 32, salt, ITERATIONS).derive(password.encode("utf-8"))
    plaintext = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    ciphertext = AESGCM(key).encrypt(nonce, plaintext, AAD)
    page = _make_page(salt, nonce, ciphertext)
    output = output.resolve()
    output.parent.mkdir(parents=True, exist_ok=True)
    temporary = output.with_name(output.name + ".tmp")
    try:
        with temporary.open("w", encoding="utf-8", newline="\n") as stream:
            stream.write(page)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, output)
    except Exception:
        temporary.unlink(missing_ok=True)
        raise
    return content_size, kind


def _make_page(salt: bytes, nonce: bytes, ciphertext: bytes) -> str:
    b64 = lambda data: base64.b64encode(data).decode("ascii")
    return f'''<!doctype html><html lang="it"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Condivisione FolderEncrypt</title><style>
body{{font:16px system-ui,Segoe UI,sans-serif;background:#f3f5f8;color:#182230;padding:32px}}main{{max-width:760px;margin:6vh auto;background:white;border:1px solid #d0d5dd;border-radius:12px;padding:24px;box-shadow:0 8px 28px #10182818}}h1{{font-size:1.35rem}}input,button{{font:inherit;padding:10px;border-radius:6px}}input{{width:min(100%,440px);border:1px solid #98a2b3}}button{{border:0;background:#175cd3;color:white;cursor:pointer;margin:6px}}pre{{white-space:pre-wrap;overflow-wrap:anywhere;background:#f8fafc;padding:16px;border-radius:8px;max-height:60vh;overflow:auto}}.error{{color:#b42332}}
</style><body><main><h1>Contenuto cifrato FolderEncrypt</h1><p>Inserisci la password ricevuta dal mittente. La decifratura avviene localmente nel browser.</p>
<form id="form"><label>Password <input id="password" type="password" autocomplete="current-password" required></label><button id="go">Decifra</button></form><p id="status" role="status" aria-live="polite"></p><section id="result"></section><noscript>Attiva JavaScript per decifrare.</noscript></main><script>
"use strict";const SALT="{b64(salt)}",IV="{b64(nonce)}",DATA="{b64(ciphertext)}",AAD=new TextEncoder().encode("FolderEncrypt-HTML-share-v1");
const un64=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));document.getElementById("form").addEventListener("submit",async e=>{{e.preventDefault();const btn=document.getElementById("go"),s=document.getElementById("status"),r=document.getElementById("result");btn.disabled=true;s.className="";s.textContent="Decifratura in corso…";r.replaceChildren();try{{
const material=await crypto.subtle.importKey("raw",new TextEncoder().encode(document.getElementById("password").value),"PBKDF2",false,["deriveKey"]);const key=await crypto.subtle.deriveKey({{name:"PBKDF2",salt:un64(SALT),iterations:{ITERATIONS},hash:"SHA-256"}},material,{{name:"AES-GCM",length:256}},false,["decrypt"]);const clear=await crypto.subtle.decrypt({{name:"AES-GCM",iv:un64(IV),additionalData:AAD,tagLength:128}},key,un64(DATA));const p=JSON.parse(new TextDecoder("utf-8",{{fatal:true}}).decode(clear));
if(p.kind==="text"){{const pre=document.createElement("pre");pre.textContent=p.text;r.append(pre);s.textContent="Testo decifrato."}}else if(p.kind==="file"){{const bytes=un64(p.data),chunks=[];for(let i=0;i<bytes.length;i+=65536)chunks.push(bytes.subarray(i,i+65536));const url=URL.createObjectURL(new Blob(chunks,{{type:p.mime||"application/octet-stream"}})),a=document.createElement("a");a.href=url;a.download=p.name||"file-decifrato";a.textContent="Scarica il file decifrato";r.append(a);s.textContent="File pronto da scaricare.";a.addEventListener("click",()=>setTimeout(()=>URL.revokeObjectURL(url),60000),{{once:true}})}}else throw Error("Formato non riconosciuto")
}}catch(err){{s.className="error";s.textContent="Password errata o file danneggiato: contenuto non decifrato."}}finally{{btn.disabled=false}}}});
</script></body></html>'''
