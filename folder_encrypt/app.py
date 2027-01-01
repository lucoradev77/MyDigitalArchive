"""Desktop tray application for FolderEncrypt (Windows and Tk-capable systems)."""
from __future__ import annotations

import os
import json
import shutil
import sys
import threading
import tkinter as tk
import time
import xml.etree.ElementTree as ET
from datetime import datetime
from tkinter import filedialog, messagebox, simpledialog, ttk
from pathlib import Path

from .audit import write_event
from . import __version__
from .config import TrackedFolder, VaultConfig
from .crypto import CryptoError, decrypt_directory, encrypt_directory, read_encrypted_metadata
from .paths import get_app_data_dir, get_audit_log_path
from .portable import create_package, open_package
from .share import create_html_share as encrypt_html_share
from .totp import build_otpauth_uri, generate_qr_png_bytes, generate_recovery_codes, generate_totp_secret, verify_totp


class FolderEncryptApp:
    RUN_KEY_NAME = "FolderEncrypt"

    def __init__(self, start_minimized: bool = False) -> None:
        self.root = tk.Tk()
        self.root.withdraw()
        self.root.title("FolderEncrypt")
        self._center_window(self.root, 1080, 560)
        self.root.minsize(800, 390)
        self.config = VaultConfig()
        self.master_key: bytes | None = None
        self.unlocked_at: float | None = None
        self._busy = False
        self._start_minimized = start_minimized
        self._exit_when_done = False
        self._auth_dialog_open = False
        self._closing = False
        self._was_hidden = False
        self._snapshots: dict[str, dict[str, tuple[int, int]]] = {}
        self._build_ui()
        self._record_process_start()
        self._shutdown_hook = None
        self._previous_wndproc = None
        self.root.after(800, self._install_shutdown_hook)
        self.root.protocol("WM_DELETE_WINDOW", self._hide)
        self.root.bind("<Map>", self._on_map)
        self.root.after(500, self._startup)
        self.root.after(10000, self._check_timeout)
        self.root.after(30000, self._check_schedule)
        self.root.after(1000, self._update_auto_lock_countdown)
        self.root.after(5000, self._check_live_audit)

    @staticmethod
    def _center_window(window, width: int, height: int) -> None:
        screen_w, screen_h = window.winfo_screenwidth(), window.winfo_screenheight()
        x, y = max(0, (screen_w - width) // 2), max(0, (screen_h - height) // 2)
        window.geometry(f"{width}x{height}+{x}+{y}")

    def _record_process_start(self) -> None:
        marker = get_app_data_dir() / "session-active.json"
        if marker.exists():
            try:
                previous = json.loads(marker.read_text(encoding="utf-8"))
            except Exception:
                previous = {"marker": "corrupt"}
            write_event(
                self.config.get_settings().audit_log_path,
                "unclean_termination_detected",
                previous_session=previous,
                current_folder_states=[{"path": f.path, "locked": f.locked} for f in self.config.list_folders()],
            )
        self._session_marker = marker
        self._session_state = {"started_at": datetime.now().astimezone().isoformat(), "operation": None}
        self._write_session_marker()

    def _install_shutdown_hook(self) -> None:
        """Intercept Windows session end so unlocked folders get a warning."""
        if os.name != "nt" or self._closing:
            return
        try:
            import ctypes
            from ctypes import wintypes

            user32 = ctypes.windll.user32
            user32.GetAncestor.restype = wintypes.HWND
            user32.GetAncestor.argtypes = (wintypes.HWND, wintypes.UINT)
            hwnd = user32.GetAncestor(self.root.winfo_id(), 2) or self.root.winfo_id()
            pointer_bits = ctypes.sizeof(ctypes.c_void_p) * 8
            get_long = user32.GetWindowLongPtrW if pointer_bits == 64 else user32.GetWindowLongW
            set_long = user32.SetWindowLongPtrW if pointer_bits == 64 else user32.SetWindowLongW
            get_long.restype = ctypes.c_ssize_t
            get_long.argtypes = (wintypes.HWND, ctypes.c_int)
            set_long.restype = ctypes.c_ssize_t
            set_long.argtypes = (wintypes.HWND, ctypes.c_int, ctypes.c_ssize_t)
            call_proc = user32.CallWindowProcW
            call_proc.restype = ctypes.c_ssize_t
            call_proc.argtypes = (ctypes.c_void_p, wintypes.HWND, wintypes.UINT, ctypes.c_size_t, ctypes.c_ssize_t)
            old_proc = get_long(hwnd, -4)  # GWLP_WNDPROC
            wndproc_type = ctypes.WINFUNCTYPE(ctypes.c_ssize_t, wintypes.HWND, wintypes.UINT, ctypes.c_size_t, ctypes.c_ssize_t)

            def window_proc(window, msg, wparam, lparam):
                if msg == 0x0011:  # WM_QUERYENDSESSION
                    unlocked = [folder for folder in self.config.list_folders() if not folder.locked]
                    if unlocked:
                        write_event(
                            self.config.get_settings().audit_log_path,
                            "shutdown_blocked_unlocked_folders",
                            count=len(unlocked),
                            folders=[folder.path for folder in unlocked],
                        )
                        user32.MessageBoxW(
                            window,
                            f"FolderEncrypt ha rilevato {len(unlocked)} cartelle ancora sbloccate.\n\nLo spegnimento è stato annullato: torna nell'app, blocca le cartelle e riprova.",
                            "Cartelle FolderEncrypt ancora sbloccate",
                            0x30 | 0x0,  # MB_ICONWARNING | MB_OK
                        )
                        return 0  # Cancel this shutdown request; user can lock and retry.
                return call_proc(old_proc, window, msg, wparam, lparam)

            callback = wndproc_type(window_proc)
            set_long(hwnd, -4, ctypes.cast(callback, ctypes.c_void_p).value)
            self._shutdown_hook = (hwnd, callback, user32, set_long)
            self._previous_wndproc = old_proc
        except Exception as exc:
            write_event(self.config.get_settings().audit_log_path, "shutdown_warning_hook_failed", error=str(exc))

    def _write_session_marker(self) -> None:
        temp = self._session_marker.with_suffix(".tmp")
        with temp.open("w", encoding="utf-8") as stream:
            stream.write(json.dumps(self._session_state, ensure_ascii=False))
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temp, self._session_marker)

    def _update_auto_lock_countdown(self) -> None:
        settings = self.config.get_settings() if self.config.is_initialized else None
        unlocked = [f for f in self.config.list_folders() if not f.locked] if self.config.is_initialized else []
        if unlocked and self.unlocked_at is not None and settings and not settings.scheduled_unlock_enabled:
            if settings.auto_lock_tray_minutes > 0:
                remaining = max(0, int(settings.auto_lock_tray_minutes * 60 - (time.monotonic() - self.unlocked_at)))
                message = f"Auto-blocco tra {remaining // 60:02d}:{remaining % 60:02d}"
            else:
                message = "Auto-blocco disattivato"
            self.status.set(message)
            if hasattr(self, "tray"):
                self.tray.title = f"FolderEncrypt — {message}"
        elif settings and settings.scheduled_unlock_enabled:
            self.status.set(f"Fascia programmata: {settings.scheduled_unlock_start}–{settings.scheduled_unlock_end}")
            if hasattr(self, "tray"):
                self.tray.title = f"FolderEncrypt — fascia {settings.scheduled_unlock_start}–{settings.scheduled_unlock_end}"
        self.root.after(1000, self._update_auto_lock_countdown)

    def _build_ui(self) -> None:
        menubar = tk.Menu(self.root)
        settings_menu = tk.Menu(menubar, tearoff=False)
        settings_menu.add_command(label="Impostazioni…", command=self.open_settings)
        settings_menu.add_command(label="Reset PIN…", command=self.change_pin)
        settings_menu.add_command(label="Recupera accesso…", command=self.recover_access)
        menubar.add_cascade(label="Impostazioni", menu=settings_menu)
        tools_menu = tk.Menu(menubar, tearoff=False)
        tools_menu.add_command(label="Crea pacchetto cifrato…", command=self.create_portable_package)
        tools_menu.add_command(label="Crea condivisione HTML cifrata…", command=self.create_html_share)
        tools_menu.add_command(label="Apri pacchetto cifrato…", command=self.open_portable_package)
        tools_menu.add_command(label="Visualizza audit…", command=self.show_audit_log)
        tools_menu.add_command(label="Apri file di log", command=self.open_log)
        menubar.add_cascade(label="Strumenti", menu=tools_menu)
        help_menu = tk.Menu(menubar, tearoff=False)
        help_menu.add_command(label="Guida", command=self.open_guide)
        menubar.add_cascade(label="?", menu=help_menu)
        self.root.configure(menu=menubar)
        bar = ttk.Frame(self.root, padding=10)
        bar.pack(fill="x")
        ttk.Button(bar, text="Aggiungi cartella", command=self.add_folder).pack(side="left")
        ttk.Button(bar, text="🔒 Blocca tutte", command=lambda: self._action_all(True)).pack(side="left", padx=4)
        ttk.Button(bar, text="🔓 Sblocca tutte", command=lambda: self._action_all(False)).pack(side="left", padx=4)
        tk.Button(bar, text="ESCI E CHIUDI", command=self._exit, bg="#b42332", fg="white",
                  activebackground="#8e1c28", activeforeground="white", relief="flat",
                  padx=12, pady=5).pack(side="right", padx=(8, 0))
        views = ttk.Frame(self.root, padding=(10, 0, 10, 6))
        views.pack(fill="x")
        ttk.Label(views, text="Visualizzazione:").pack(side="left", padx=(0, 6))
        self.view_mode_var = tk.StringVar(value="Card" if self.config.get_settings().default_view == "cards" else "Tabella")
        view_combo = ttk.Combobox(views, textvariable=self.view_mode_var, state="readonly",
                                  values=("Tabella", "Card"), width=12)
        view_combo.pack(side="left")
        view_combo.bind("<<ComboboxSelected>>", lambda _e: self._show_view("cards" if self.view_mode_var.get() == "Card" else "table"))
        self.content = ttk.Frame(self.root)
        self.content.pack(fill="both", expand=True, padx=10, pady=(0, 8))
        tree_style = ttk.Style(self.root)
        tree_style.configure("FolderEncrypt.Treeview", rowheight=36)
        self.tree = ttk.Treeview(self.content, columns=("state", "path", "files", "size", "lock", "open", "details", "audit", "remove"), show=("tree", "headings"), selectmode="browse")
        self.tree.configure(style="FolderEncrypt.Treeview")
        self.tree.heading("#0", text="")
        self.tree.column("#0", width=40, minwidth=40, stretch=False, anchor="center")
        for col, title, width in (("state", "Stato", 100), ("path", "Cartella / percorso originale", 420), ("files", "File", 60), ("size", "Peso (MB)", 85), ("lock", "Blocca", 60), ("open", "Apri", 55), ("details", "Info", 55), ("audit", "Audit", 55), ("remove", "Dismetti", 70)):
            self.tree.heading(col, text=title)
            self.tree.column(col, width=width, anchor="w" if col == "path" else "center")
        self.tree.column("path", stretch=True)
        self.tree.bind("<Button-1>", self._on_row_action)
        self.tree.bind("<Motion>", self._on_table_motion)
        self.tree.bind("<Leave>", self._hide_action_tooltip)
        self.card_canvas = tk.Canvas(self.content, highlightthickness=0, borderwidth=0)
        self.card_scroll = ttk.Scrollbar(self.content, orient="vertical", command=self.card_canvas.yview)
        self.card_canvas.configure(yscrollcommand=self.card_scroll.set)
        self.card_inner = ttk.Frame(self.card_canvas)
        self.card_window = self.card_canvas.create_window((0, 0), window=self.card_inner, anchor="nw")
        self.card_inner.bind("<Configure>", lambda _e: self.card_canvas.configure(scrollregion=self.card_canvas.bbox("all")))
        self.card_canvas.bind("<Configure>", lambda e: self.card_canvas.itemconfigure(self.card_window, width=e.width))
        self.view_mode = "cards" if self.config.get_settings().default_view == "cards" else "table"
        if self.view_mode == "table":
            self.tree.pack(fill="both", expand=True)
        else:
            self.card_canvas.pack(side="left", fill="both", expand=True)
            self.card_scroll.pack(side="right", fill="y")
        self.status = tk.StringVar(value="Bloccato")
        ttk.Label(self.root, textvariable=self.status, relief="sunken", anchor="w", padding=5).pack(fill="x", side="bottom")
        self._refresh()

    def _startup(self) -> None:
        if not self.config.is_initialized:
            self.root.deiconify()
            self._setup()
        elif not self._start_minimized and self.master_key is None and not self._auth_dialog_open and not self.authenticate():
            if self._closing:
                return
            self.status.set("Vault bloccato. Usa l'icona tray o riapri la finestra per autenticarti.")
        elif self._start_minimized:
            self.status.set("Avviato nella tray. Fai clic sull'icona per aprire FolderEncrypt e autenticarti.")
        self._setup_tray()
        if self._start_minimized:
            self._hide()

    def _setup(self) -> None:
        pin = simpledialog.askstring("Primo avvio", "Crea PIN (almeno 12 caratteri consigliati):", show="•", parent=self.root)
        if not pin:
            self._final_exit()
            return
        if len(pin) < 6:
            messagebox.showerror("PIN non valido", "Il PIN deve avere almeno 6 caratteri.")
            self._setup()
            return
        confirm = simpledialog.askstring("Conferma PIN", "Ripeti il PIN:", show="•", parent=self.root)
        if confirm != pin:
            messagebox.showerror("PIN", "I PIN non coincidono.")
            self._setup()
            return
        question = simpledialog.askstring("Recupero account", "Imposta una domanda segreta personalizzata:", parent=self.root)
        if not question:
            self._final_exit()
            return
        secret_answer = simpledialog.askstring("Risposta segreta", "Risposta di almeno 12 caratteri (maiuscole/minuscole non contano):", show="•", parent=self.root)
        if secret_answer is None or len(" ".join(secret_answer.strip().split())) < 12:
            messagebox.showerror("Risposta segreta", "La risposta deve avere almeno 12 caratteri.", parent=self.root)
            self._setup()
            return
        secret = generate_totp_secret()
        recovery = generate_recovery_codes()
        self.master_key = self.config.initialize(pin, secret, recovery, question, secret_answer)
        self._show_totp_setup(secret, recovery, title="Configura autenticazione 2FA")
        self.status.set("Vault sbloccato")

    def authenticate(self) -> bool:
        # A Map event and the startup timer can arrive close together on Windows.
        # Never open two PIN/2FA dialog sequences at once.
        if self._auth_dialog_open:
            return self.master_key is not None
        self._auth_dialog_open = True
        try:
            return self._authenticate_dialog()
        finally:
            self._auth_dialog_open = False

    def _authenticate_dialog(self) -> bool:
        self.root.withdraw()
        gate = tk.Toplevel(self.root)
        gate.title("Accesso — FolderEncrypt")
        self._center_window(gate, 500, 440)
        gate.resizable(False, False)
        gate.protocol("WM_DELETE_WINDOW", lambda: self._cancel_authentication(gate))
        gate.attributes("-topmost", True)
        gate.after(400, lambda: gate.attributes("-topmost", False))
        panel = ttk.Frame(gate, padding=24)
        panel.pack(fill="both", expand=True)
        ttk.Label(panel, text="FolderEncrypt", font=("Segoe UI", 23, "bold")).pack(pady=(8, 2))
        ttk.Label(panel, text=f"Versione {__version__}", font=("Segoe UI", 10)).pack()
        ttk.Label(
            panel,
            text="Proteggi le tue cartelle con cifratura autenticata e controllo locale.",
            justify="center", wraplength=410,
        ).pack(pady=(12, 14))
        divider = ttk.Separator(panel)
        divider.pack(fill="x", pady=5)
        pin_frame = ttk.Frame(panel)
        pin_frame.pack(fill="x", pady=18)
        ttk.Label(pin_frame, text="PIN", font=("Segoe UI", 11, "bold")).pack(anchor="w")
        pin_var = tk.StringVar()
        pin_entry = ttk.Entry(pin_frame, textvariable=pin_var, show="•", width=36)
        pin_entry.pack(fill="x", pady=7)
        pin_error = tk.StringVar()
        ttk.Label(pin_frame, textvariable=pin_error, foreground="#b42332").pack(anchor="w")
        otp_frame = ttk.Frame(panel)
        otp_var = tk.StringVar()
        otp_error = tk.StringVar()
        success = {"authenticated": False}

        def finish_login(key: bytes, method: str, pin: str) -> None:
            if method == "pin_2fa" and not self.config.device_trust_prompted():
                self.config.mark_device_trust_prompted()
                days = self._choose_device_trust(gate)
                if days:
                    self.config.set_device_trust(pin, days)
                    write_event(self.config.get_settings().audit_log_path, "trusted_device_enabled", days=days)
            self.master_key = key
            self.unlocked_at = time.monotonic()
            self.status.set("Vault sbloccato")
            success["authenticated"] = True
            write_event(self.config.get_settings().audit_log_path, "auth_success", method=method)
            gate.grab_release()
            gate.destroy()
            self.root.deiconify()
            self._refresh()

        def verify_first_factor(_event=None) -> None:
            pin = pin_var.get()
            ok, msg = self.config.verify_pin(pin)
            if not ok:
                pin_error.set(msg)
                write_event(self.config.get_settings().audit_log_path, "auth_failure", factor="pin")
                pin_entry.focus_set()
                return
            if self.config.trusted_device_days(pin):
                trusted, key, reason = self.config.authenticate_trusted_device(pin)
                if trusted and key:
                    finish_login(key, "trusted_pin_only", pin)
                    return
                write_event(self.config.get_settings().audit_log_path, "trusted_device_auth_failure", reason=reason)
            pin_frame.pack_forget()
            otp_frame.pack(fill="x", pady=18)
            ttk.Label(otp_frame, text="Codice Authenticator o recovery", font=("Segoe UI", 11, "bold")).pack(anchor="w")
            otp_entry = ttk.Entry(otp_frame, textvariable=otp_var, width=36)
            otp_entry.pack(fill="x", pady=7)
            ttk.Label(otp_frame, textvariable=otp_error, foreground="#b42332").pack(anchor="w")

            def verify_second_factor(_event=None) -> None:
                code = otp_var.get().strip()
                is_recovery = "-" in code or len(code) > 6
                authenticated, key, result = self.config.authenticate(pin_var.get(), code, use_recovery_code=is_recovery)
                if not authenticated:
                    otp_error.set(result)
                    write_event(self.config.get_settings().audit_log_path, "auth_failure", factor="2fa", reason=result)
                    otp_entry.focus_set()
                    return
                finish_login(key, "pin_2fa", pin_var.get())

            otp_entry.bind("<Return>", verify_second_factor)
            ttk.Button(otp_frame, text="Verifica 2FA", command=verify_second_factor).pack(anchor="e", pady=(8, 0))
            otp_entry.focus_set()

        pin_entry.bind("<Return>", verify_first_factor)
        ttk.Button(pin_frame, text="Continua", command=verify_first_factor).pack(anchor="e", pady=(10, 0))
        ttk.Separator(panel).pack(fill="x", pady=(10, 8))
        def start_recovery() -> None:
            if self.recover_access(parent=gate):
                success["authenticated"] = True
                gate.grab_release()
                gate.destroy()
                self.root.deiconify()
                self._refresh()

        ttk.Button(panel, text="Recupera accesso", command=start_recovery).pack(pady=(0, 8))
        ttk.Label(panel, text="Ideato da Luca Corallo  •  2026", font=("Segoe UI", 9)).pack(side="bottom")
        gate.grab_set()
        pin_entry.focus_set()
        self.root.wait_window(gate)
        return success["authenticated"]

    def _cancel_authentication(self, gate: tk.Toplevel) -> None:
        self._closing = True
        gate.grab_release()
        gate.destroy()
        self.root.after_idle(self._final_exit)

    def add_folder(self) -> None:
        source = filedialog.askdirectory(title="Scegli una cartella da proteggere", parent=self.root)
        if not source:
            return
        path = Path(source).resolve()
        if not path.is_dir() or not any(path.iterdir()):
            messagebox.showerror("Cartella", "Scegli una cartella esistente e non vuota.")
            return
        if any(child.is_symlink() for child in path.rglob("*")):
            messagebox.showerror("Cartella", "Per evitare di includere dati esterni, rimuovi prima link simbolici e junction dalla cartella.")
            return
        if self.config.get_folder(str(path)):
            return
        if not self.master_key and not self.authenticate():
            return
        # Keep the selected directory in place; encrypted random-name files live
        # in its hidden .folderencrypt child directory.
        vault = path / ".folderencrypt"
        workspace = path
        if vault.exists():
            messagebox.showerror("Cartella", f"L'archivio esiste già: {vault}")
            return
        if (path / "desktop.ini").exists():
            messagebox.showerror("Icona cartella", "La cartella ha già un desktop.ini personalizzato. Per non sovrascriverlo, scegli una cartella senza desktop.ini.", parent=self.root)
            return
        if not messagebox.askyesno("Crea vault", f"La cartella resterà in questo percorso. I file cifrati saranno raccolti in una sottocartella nascosta .folderencrypt e allo sblocco torneranno qui.\n\nContinuare?", parent=self.root):
            return
        self._run_job("Importazione", lambda: self._import_folder(path, vault, workspace))

    def _import_folder(self, path: Path, vault: Path, workspace: Path) -> None:
        assert self.master_key
        count, size = encrypt_directory(path, vault, self.master_key)
        # encrypt_directory removes each plaintext file but leaves its now-empty
        # directory tree behind. Remove only empty directories, deepest first.
        for directory in sorted(
            (item for item in path.rglob("*") if item.is_dir()),
            key=lambda item: len(item.parts),
            reverse=True,
        ):
            if vault == directory or vault in directory.parents:
                continue
            try:
                directory.rmdir()
            except OSError:
                # Preserve anything not removed by the encryption pass; never
                # mark a partially imported source as safely locked.
                continue
        try:
            # The selected root stays in place; only legacy sibling vaults
            # use a separate workspace directory that can be removed.
            if vault.parent != path:
                path.rmdir()
        except OSError as exc:
            raise RuntimeError(
                f"File cifrati: {count}. La cartella originale contiene ancora elementi "
                "non rimossi; controllali prima di eliminare manualmente la sorgente. "
                f"Archivio parziale: {vault} ({exc})"
            ) from exc
        folder = TrackedFolder(path=str(path), label=path.name, vault_id=str(vault), locked=True, file_count=count, total_size=size, workspace_path=str(workspace), last_action="locked")
        self._set_folder_icon(path, vault)
        self.config.upsert_folder(folder)
        write_event(self.config.get_settings().audit_log_path, "folder_import_locked", str(vault), files=count, bytes=size)
        self.root.after(0, self._refresh)

    def _action_selected(self, lock: bool) -> None:
        selection = self.tree.selection()
        if not selection:
            return
        folder = self.config.get_folder_dict().get(selection[0])
        if not folder:
            return
        self._run_folder_action(folder, lock)

    def _run_folder_action(self, folder: TrackedFolder, lock: bool) -> None:
        if folder.locked == lock:
            return
        if not self.master_key and not self.authenticate():
            return
        self._run_job("Blocco" if lock else "Sblocco", lambda: self._toggle(folder, lock))

    def _action_all(self, lock: bool) -> None:
        folders = [f for f in self.config.list_folders() if f.locked != lock]
        if not folders:
            messagebox.showinfo("FolderEncrypt", "Tutte le cartelle sono già nello stato richiesto.", parent=self.root)
            return
        if not self.master_key and not self.authenticate():
            return
        title = "Blocco di tutte le cartelle" if lock else "Sblocco di tutte le cartelle"
        self._run_job(title, lambda: [self._toggle(folder, lock) for folder in folders])

    def dismantle_selected(self) -> None:
        selection = self.tree.selection()
        if not selection:
            messagebox.showinfo("Dismetti protezione", "Seleziona prima una cartella.", parent=self.root)
            return
        folder = self.config.get_folder_dict().get(selection[0])
        if not folder:
            return
        self._confirm_dismantle(folder)

    def _confirm_dismantle(self, folder: TrackedFolder) -> None:
        if not messagebox.askyesno(
            "Dismetti protezione",
            f"Vuoi rimuovere la protezione da «{folder.label}»?\n\n"
            "Se è bloccata, prima verranno ripristinati e verificati i file. "
            "Poi il vault cifrato sarà eliminato e i file resteranno in chiaro nella cartella originale.",
            parent=self.root,
        ):
            return
        if not self.master_key and not self.authenticate():
            return
        self._run_job(f"Dismissione {folder.label}", lambda: self._dismantle(folder))

    def _dismantle_from_card(self, folder: TrackedFolder) -> None:
        self._confirm_dismantle(folder)

    def _dismantle(self, folder: TrackedFolder) -> None:
        if folder.locked:
            self._toggle(folder, False)
        vault = Path(folder.vault_id)
        workspace = Path(folder.workspace_path)
        if vault.exists():
            shutil.rmtree(vault)
        ini = workspace / "desktop.ini"
        try:
            text = ini.read_text(encoding="utf-16")
        except (OSError, UnicodeError):
            text = ""
        if ".folderencrypt\\folderencrypt.ico" in text:
            ini.unlink(missing_ok=True)
            if os.name == "nt" and workspace.exists():
                import ctypes
                attrs = ctypes.windll.kernel32.GetFileAttributesW(str(workspace))
                if attrs != -1:
                    ctypes.windll.kernel32.SetFileAttributesW(str(workspace), attrs & ~0x4)
        self.config.remove_folder(folder.path)
        write_event(self.config.get_settings().audit_log_path, "folder_protection_removed", str(workspace))
        self.root.after(0, self._refresh)

    def create_portable_package(self) -> None:
        choose_folder = messagebox.askyesnocancel(
            "Crea pacchetto cifrato",
            "Vuoi includere una cartella? Sì = cartella, No = singolo file.",
            parent=self.root,
        )
        if choose_folder is None:
            return
        source_text = (
            filedialog.askdirectory(title="Scegli la cartella da inviare", parent=self.root)
            if choose_folder
            else filedialog.askopenfilename(title="Scegli il file da inviare", parent=self.root)
        )
        if not source_text:
            return
        source = Path(source_text).resolve()
        output_text = filedialog.asksaveasfilename(
            title="Salva pacchetto cifrato",
            initialdir=str(source.parent),
            initialfile=source.name + ".fepack",
            defaultextension=".fepack",
            filetypes=(("Pacchetto FolderEncrypt", "*.fepack"), ("Tutti i file", "*.*")),
            parent=self.root,
        )
        if not output_text:
            return
        output = Path(output_text)
        if output.exists() and not messagebox.askyesno("Sovrascrivi", f"Il file esiste già:\n{output}\n\nSovrascriverlo?", parent=self.root):
            return
        password = simpledialog.askstring("Password pacchetto", "Password lunga (almeno 12 caratteri):", show="•", parent=self.root)
        if password is None:
            return
        confirm = simpledialog.askstring("Conferma password", "Ripeti la password:", show="•", parent=self.root)
        if confirm != password:
            messagebox.showerror("Password", "Le password non coincidono.", parent=self.root)
            return
        if len(password) < 12:
            messagebox.showerror("Password", "Usa almeno 12 caratteri.", parent=self.root)
            return
        self._run_job(
            f"Creazione {output.name}",
            lambda: self._portable_create_job(source, output, password),
        )

    def _portable_create_job(self, source: Path, output: Path, password: str) -> None:
        count, size = create_package(source, output, password)
        write_event(self.config.get_settings().audit_log_path, "portable_package_created", str(output), files=count, bytes=size)

    def open_portable_package(self) -> None:
        package_text = filedialog.askopenfilename(
            title="Apri pacchetto cifrato",
            filetypes=(("Pacchetto FolderEncrypt", "*.fepack"), ("Tutti i file", "*.*")),
            parent=self.root,
        )
        if not package_text:
            return
        password = simpledialog.askstring("Password pacchetto", "Inserisci la password:", show="•", parent=self.root)
        if password is None:
            return
        destination_text = filedialog.askdirectory(title="Scegli dove estrarre i file", parent=self.root)
        if not destination_text:
            return
        package = Path(package_text)
        destination = Path(destination_text)
        self._run_job(
            f"Apertura {package.name}",
            lambda: self._portable_open_job(package, password, destination),
        )

    def _portable_open_job(self, package: Path, password: str, destination: Path) -> None:
        count, size = open_package(package, password, destination)
        write_event(self.config.get_settings().audit_log_path, "portable_package_opened", str(package), files=count, bytes=size)

    def create_html_share(self) -> None:
        is_text = messagebox.askyesnocancel(
            "Condivisione HTML cifrata",
            "Vuoi creare una condivisione da un testo?\n\nSì: scrivi un testo.\nNo: seleziona un singolo file.",
            parent=self.root,
        )
        if is_text is None:
            return
        source_file = None
        text = None
        if is_text:
            text = self._share_text_dialog()
            if text is None:
                return
            initial_name = "FolderEncrypt-testo.html"
            initial_dir = str(Path.home() / "Desktop")
        else:
            selected = filedialog.askopenfilename(title="Seleziona un file da cifrare", parent=self.root)
            if not selected:
                return
            source_file = Path(selected)
            initial_name = f"{source_file.stem}-condivisione.html"
            initial_dir = str(source_file.parent)
        password = simpledialog.askstring(
            "Password della condivisione", "Crea una passphrase di almeno 12 caratteri (consigliati 16 o più):",
            show="•", parent=self.root,
        )
        if password is None:
            return
        confirm = simpledialog.askstring("Conferma password", "Ripeti la passphrase:", show="•", parent=self.root)
        if confirm != password:
            messagebox.showerror("Password", "Le passphrase non coincidono.", parent=self.root)
            return
        if len(password) < 12:
            messagebox.showerror("Password", "Usa almeno 12 caratteri; è preferibile una frase lunga e non riutilizzata.", parent=self.root)
            return
        output_text = filedialog.asksaveasfilename(
            title="Salva la condivisione HTML cifrata", initialdir=initial_dir,
            initialfile=initial_name, defaultextension=".html",
            filetypes=(("Condivisione FolderEncrypt", "*.html"),), parent=self.root,
        )
        if not output_text:
            return
        output = Path(output_text)
        if output.exists() and not messagebox.askyesno("Sovrascrivi", f"Il file esiste già:\n{output}\n\nSovrascriverlo?", parent=self.root):
            return
        self._run_job(
            f"Creazione {output.name}",
            lambda: self._html_share_job(output, password, text, source_file),
        )

    def _share_text_dialog(self) -> str | None:
        win = tk.Toplevel(self.root)
        win.title("Scrivi il testo da cifrare")
        win.transient(self.root)
        ttk.Label(win, text="Il testo semplice conserva righe, spazi e a capo.", padding=(10, 10, 10, 4)).pack(anchor="w")
        actions = ttk.Frame(win, padding=8)
        actions.pack(side="bottom", fill="x")
        editor = tk.Text(win, wrap="word", font=("Consolas", 10), undo=True)
        scrollbar = ttk.Scrollbar(win, orient="vertical", command=editor.yview)
        editor.configure(yscrollcommand=scrollbar.set)
        editor.pack(side="left", fill="both", expand=True, padx=(10, 0), pady=8)
        scrollbar.pack(side="right", fill="y", padx=(0, 10), pady=8)
        result = {"text": None}
        def finish():
            result["text"] = editor.get("1.0", "end-1c")
            win.destroy()
        ttk.Button(actions, text="Annulla", command=win.destroy).pack(side="right", padx=(6, 0))
        ttk.Button(actions, text="Continua", command=finish).pack(side="right")
        def close_editor() -> None:
            if editor.get("1.0", "end-1c").strip() and not messagebox.askyesno(
                "Annulla condivisione", "Chiudendo ora il testo non verrà cifrato. Vuoi annullare?", parent=win
            ):
                return
            win.destroy()
        win.protocol("WM_DELETE_WINDOW", close_editor)
        self._center_window(win, 620, 480)
        win.grab_set()
        editor.focus_set()
        self.root.wait_window(win)
        return result["text"]

    def _html_share_job(self, output: Path, password: str, text: str | None, source_file: Path | None) -> None:
        size, kind = encrypt_html_share(output, password, text=text, source_file=source_file)
        write_event(self.config.get_settings().audit_log_path, "html_share_created", str(output), kind=kind, bytes=size, kdf="PBKDF2-SHA256", iterations=600000, cipher="AES-256-GCM")

    def open_guide(self) -> None:
        win = tk.Toplevel(self.root)
        win.title("Guida — FolderEncrypt")
        win.geometry("760x620")
        text = tk.Text(win, wrap="word", padx=14, pady=12, font=("Segoe UI", 10), state="normal")
        scroll = ttk.Scrollbar(win, orient="vertical", command=text.yview)
        text.configure(yscrollcommand=scroll.set)
        text.pack(side="left", fill="both", expand=True)
        scroll.pack(side="right", fill="y")
        guide = f"""FOLDERENCRYPT — GUIDA RAPIDA

FolderEncrypt protegge cartelle locali e crea pacchetti cifrati da condividere.
Versione {__version__} — Ideato da Luca Corallo, 2026.

CARTELLE PROTETTE
• Aggiungi cartella cifra i file e li raccoglie in una sottocartella nascosta .folderencrypt. La cartella selezionata resta nel suo percorso.
• Sblocca ripristina i file nell'originale; Blocca li cifra di nuovo.
• Dismetti protezione ripristina e verifica i file se necessario, elimina il vault cifrato e toglie la cartella dall'elenco. Dopo la dismissione i file restano in chiaro.
• Dettagli elenca i percorsi originali, il numero di file e il peso.

PACCHETTI DA CONDIVIDERE
• Crea pacchetto comprime un file o una cartella in ZIP temporaneo, poi cifra il contenuto in un singolo file .fepack.
• Condividi il .fepack e comunica la password tramite un canale separato.
• Apri pacchetto chiede password e destinazione. I file esistenti non vengono sovrascritti: le copie in conflitto ricevono un suffisso recuperato.
• Usa una passphrase lunga e unica (almeno 12 caratteri). Le password distinguono maiuscole e minuscole.
• Crea condivisione HTML cifrata produce una pagina autonoma: il destinatario non installa FolderEncrypt, la apre in un browser moderno e inserisce la password ricevuta separatamente. Mostra il testo con righe e spazi preservati oppure permette di scaricare il file decifrato.
• La condivisione HTML usa AES-256-GCM e PBKDF2-SHA256 (600.000 iterazioni), accetta contenuti fino a 20 MiB e cifra anche il nome del file. I pacchetti .fepack restano invece apribili con FolderEncrypt.

CRITTOGRAFIA
• I file sono cifrati con AES-256-GCM a blocchi da 1 MiB. GCM autentica i dati e rileva modifiche o troncamenti.
• Ogni file usa sale e nonce casuali; HKDF-SHA256 deriva chiavi per file dalla chiave principale.
• PIN e password dei pacchetti vengono trattati con Scrypt (N=32768, r=8, p=1; circa 32 MiB di memoria) prima di derivare le chiavi.
• I percorsi originali e i metadati dei file restano cifrati nell'archivio.
• L'accesso usa PIN e TOTP RFC 6238 a 6 cifre, con intervalli di 30 secondi e codici di recupero.
• Al primo accesso puoi scegliere PIN-only per 10 o 30 giorni su questo PC; la scadenza riattiva PIN + 2FA. Da Impostazioni puoi cambiare PIN, 2FA o revocare subito la fiducia.
• Il QR del 2FA appare al centro; puoi copiare i codici di backup dalla stessa finestra. Dopo averli copiati, conservali in un luogo sicuro.

LIMITI E BUONE PRATICHE
• La cartella nascosta e i nomi casuali non sono la protezione crittografica: chi mostra i file nascosti vedrà .folderencrypt. La protezione dipende dalla cifratura AES-GCM.
• Quando sblocchi, i file sono in chiaro e accessibili agli altri programmi del tuo account Windows.
• Un arresto improvviso può interrompere un'operazione; attendi sempre il messaggio di completamento. Fai backup del vault e prova il ripristino.
• La cancellazione non garantisce la rimozione di copie su SSD, shadow copy, journaling, sincronizzazione o backup.
• Il log registra eventi e modifiche osservate; non è a prova di manomissione da amministratori e non contiene il testo dei file.
• Il log riporta utente, PC e IP locali del processo FolderEncrypt: sono contesto dell'osservatore, non identificano necessariamente chi ha aperto o modificato un file.
• L'app rileva modifiche con un controllo periodico delle cartelle sbloccate; non rileva tutti i tentativi di apertura in Explorer. Per accessi riusciti o negati, Windows richiede la policy Audit File System e SACL configurate; tali eventi restano nel registro Sicurezza di Windows.
• La risposta segreta può essere indovinata offline se è debole. Usa una frase lunga non pubblica.
• Per i pacchetti viene creato temporaneamente uno ZIP in una cartella temporanea: questa può lasciare copie in chiaro su backup o snapshot.

FolderEncrypt è uno strumento locale: non sostituisce BitLocker o la cifratura a livello filesystem e non protegge da malware o da un amministratore del computer.
"""
        text.insert("1.0", guide)
        text.configure(state="disabled")

    def _on_row_action(self, event) -> None:
        row = self.tree.identify_row(event.y)
        if not row:
            return
        column = self.tree.identify_column(event.x)
        if column not in {"#5", "#6", "#7", "#8", "#9"}:
            return
        self.tree.selection_set(row)
        folder = self.config.get_folder_dict().get(row)
        if folder:
            if column == "#5":
                self._run_folder_action(folder, not folder.locked)
            elif column == "#6":
                self.open_folder(folder)
            elif column == "#7":
                self.show_folder_details(folder)
            elif column == "#8":
                self.show_audit_log(folder)
            elif column == "#9":
                self._confirm_dismantle(folder)
            return "break"

    def _on_table_motion(self, event) -> None:
        row, column = self.tree.identify_row(event.y), self.tree.identify_column(event.x)
        tips = {"#5": "Blocca o sblocca questa cartella", "#6": "Apri la cartella", "#7": "Dettagli dei file", "#8": "Visualizza audit di questa cartella", "#9": "Dismetti la protezione"}
        text = tips.get(column) if row else None
        if getattr(self, "_tooltip_text", None) == text:
            return
        self._hide_action_tooltip()
        self._tooltip_text = text
        if text:
            self._tooltip_after = self.root.after(500, lambda: self._show_action_tooltip(event.x_root, event.y_root, text))

    def _show_action_tooltip(self, x: int, y: int, text: str) -> None:
        self._tooltip_after = None
        if not getattr(self, "_tooltip_text", None):
            return
        tip = tk.Toplevel(self.root)
        tip.wm_overrideredirect(True)
        tip.wm_geometry(f"+{x + 12}+{y + 18}")
        tk.Label(tip, text=text, bg="#fff8d5", relief="solid", borderwidth=1, padx=6, pady=3).pack()
        self._action_tooltip = tip

    def _hide_action_tooltip(self, _event=None) -> None:
        self._tooltip_text = None
        pending = getattr(self, "_tooltip_after", None)
        if pending:
            try: self.root.after_cancel(pending)
            except tk.TclError: pass
            self._tooltip_after = None
        tip = getattr(self, "_action_tooltip", None)
        if tip:
            try: tip.destroy()
            except tk.TclError: pass
            self._action_tooltip = None

    def _toggle(self, folder: TrackedFolder, lock: bool) -> None:
        assert self.master_key
        vault = Path(folder.vault_id)
        workspace = Path(folder.workspace_path)
        # Migrate legacy app-data workspaces back to the original sibling path.
        if not lock and vault.name != ".folderencrypt" and vault.name.endswith(".folderencrypt"):
            original = vault.with_name(vault.name.removesuffix(".folderencrypt"))
            legacy_root = (get_app_data_dir() / "workspaces").resolve()
            try:
                workspace.resolve().relative_to(legacy_root)
                is_legacy_workspace = True
            except ValueError:
                is_legacy_workspace = False
            if is_legacy_workspace and workspace != original:
                if not original.exists() and workspace.exists():
                    original.parent.mkdir(parents=True, exist_ok=True)
                    shutil.move(str(workspace), str(original))
                workspace = original
                folder.workspace_path = str(original)
        if lock:
            if not workspace.exists():
                raise ValueError("La cartella di lavoro non esiste.")
            self._audit_changes(folder, workspace)
            count, size = encrypt_directory(workspace, vault, self.master_key)
            for directory in sorted(
                (item for item in workspace.rglob("*") if item.is_dir()),
                key=lambda item: len(item.parts),
                reverse=True,
            ):
                if vault == directory or vault in directory.parents:
                    continue
                try:
                    directory.rmdir()
                except OSError:
                    continue
            try:
                if vault.parent != workspace:
                    workspace.rmdir()
            except OSError:
                raise RuntimeError(f"File cifrati ma la cartella di lavoro contiene ancora elementi: {workspace}")
            folder.locked, folder.file_count, folder.total_size, folder.last_action = True, count, size, "locked"
            event = "folder_locked"
        else:
            count, size = decrypt_directory(vault, workspace, self.master_key)
            self._audit_changes(folder, workspace)
            self._snapshots[folder.vault_id] = self._snapshot(workspace, vault)
            old_config_path = folder.path
            # Migrate legacy sibling archives into the selected folder after a
            # successful restore, so subsequent lock cycles keep its location.
            if vault.parent != workspace and vault.name != ".folderencrypt" and vault.name.endswith(".folderencrypt"):
                in_folder_vault = workspace / ".folderencrypt"
                if not in_folder_vault.exists():
                    try:
                        shutil.move(str(vault), str(in_folder_vault))
                        folder.path = str(workspace)
                        folder.vault_id = str(in_folder_vault)
                        vault = in_folder_vault
                        self._set_folder_icon(workspace, vault)
                    except OSError as exc:
                        write_event(self.config.get_settings().audit_log_path, "legacy_vault_move_failed", str(vault), error=str(exc))
            folder.locked, folder.file_count, folder.total_size, folder.last_action = False, count, size, "unlocked"
            self.unlocked_at = time.monotonic()
            event = "folder_unlocked"
        self.config.upsert_folder(folder)
        if not lock and 'old_config_path' in locals() and old_config_path != folder.path:
            self.config.remove_folder(old_config_path)
        write_event(self.config.get_settings().audit_log_path, event, str(vault), files=count, bytes=size)
        self.root.after(0, self._refresh)

    @staticmethod
    def _set_windows_attributes(path: Path, attributes: int) -> None:
        if os.name != "nt":
            return
        import ctypes
        current = ctypes.windll.kernel32.GetFileAttributesW(str(path))
        if current == -1:
            return
        ctypes.windll.kernel32.SetFileAttributesW(str(path), current | attributes)

    def _set_folder_icon(self, folder_path: Path, vault: Path) -> None:
        """Set a Windows lock-folder icon while keeping the vault directory hidden."""
        if os.name != "nt":
            return
        try:
            from PIL import Image, ImageDraw
            icon_path = vault / "folderencrypt.ico"
            icon = Image.new("RGBA", (64, 64), (35, 51, 74, 255))
            draw = ImageDraw.Draw(icon)
            draw.rounded_rectangle((13, 28, 51, 55), radius=6, fill=(82, 195, 164, 255))
            draw.arc((21, 9, 43, 42), 180, 360, fill=(245, 248, 252, 255), width=6)
            draw.rectangle((30, 38, 34, 47), fill=(35, 51, 74, 255))
            icon.save(icon_path, format="ICO", sizes=[(16, 16), (32, 32), (48, 48), (64, 64)])
            ini = folder_path / "desktop.ini"
            ini.write_text("[.ShellClassInfo]\nIconResource=.folderencrypt\\folderencrypt.ico,0\n", encoding="utf-16")
            self._set_windows_attributes(icon_path, 0x2)  # hidden
            self._set_windows_attributes(ini, 0x2 | 0x4)  # hidden + system
            self._set_windows_attributes(vault, 0x2)  # hidden vault
            self._set_windows_attributes(folder_path, 0x4)  # system attribute enables desktop.ini
        except Exception as exc:
            write_event(self.config.get_settings().audit_log_path, "folder_icon_failed", str(folder_path), error=str(exc))

    def open_selected_folder(self) -> None:
        selection = self.tree.selection()
        if not selection:
            messagebox.showinfo("Apri cartella", "Seleziona prima una cartella.", parent=self.root)
            return
        folder = self.config.get_folder_dict().get(selection[0])
        if not folder:
            return
        self.open_folder(folder)

    def open_folder(self, folder: TrackedFolder) -> None:
        target = Path(folder.workspace_path) if Path(folder.workspace_path).exists() else Path(folder.vault_id)
        if not target.exists():
            messagebox.showerror(
                "Apri cartella",
                f"Il percorso non esiste ancora:\n{target}\n\nSblocca la cartella per estrarre i file.",
                parent=self.root,
            )
            return
        os.startfile(target)

    def _show_view(self, mode: str) -> None:
        self.view_mode = mode
        self.view_mode_var.set("Card" if mode == "cards" else "Tabella")
        settings = self.config.get_settings()
        settings.default_view = mode
        self.config.update_settings(settings)
        self.tree.pack_forget()
        self.card_canvas.pack_forget()
        self.card_scroll.pack_forget()
        if mode == "table":
            self.tree.pack(fill="both", expand=True)
        else:
            self.card_canvas.pack(side="left", fill="both", expand=True)
            self.card_scroll.pack(side="right", fill="y")
        self._refresh()

    @staticmethod
    def _status_svg(locked: bool) -> str:
        bg = "#b42332" if locked else "#14804a"
        return (
            f'<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">'
            f'<circle cx="16" cy="16" r="15" fill="{bg}"/>'
            + ('<polyline points="10,14 10,10 12,7 20,7 22,10 22,14" fill="none" stroke="#ffffff" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>' if locked
               else '<polyline points="10,14 10,10 12,7 17,7 19,10 19,14" fill="none" stroke="#ffffff" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>')
            + '<rect x="8" y="13" width="16" height="12" rx="2" fill="#ffffff"/>'
            + '<circle cx="16" cy="18" r="1.5" fill="' + bg + '"/>'
            + '</svg>'
        )

    @classmethod
    def _svg_status_icon(cls, parent, locked: bool, size: int = 38) -> tk.Canvas:
        """Render the status SVG's simple shapes directly on Tk Canvas."""
        svg = cls._status_svg(locked)
        canvas = tk.Canvas(parent, width=size, height=size, highlightthickness=0, bg=parent.winfo_toplevel().cget("background"))
        root = ET.fromstring(svg)
        scale = size / 32
        for node in root:
            tag = node.tag.rsplit("}", 1)[-1]
            a = node.attrib
            if tag == "circle":
                x, y, r = (float(a[k]) * scale for k in ("cx", "cy", "r"))
                fill = a.get("fill", "")
                stroke = a.get("stroke", "")
                canvas.create_oval(x-r, y-r, x+r, y+r, fill=fill, outline=stroke, width=float(a.get("stroke-width", 1))*scale)
            elif tag == "rect":
                x, y, w, h = (float(a[k]) * scale for k in ("x", "y", "width", "height"))
                canvas.create_rectangle(x, y, x+w, y+h, fill=a.get("fill", ""), outline="")
            elif tag == "polyline":
                coords = [float(v) * scale for pair in a["points"].split() for v in pair.split(",")]
                canvas.create_line(*coords, fill=a.get("stroke", "#fff"), width=float(a.get("stroke-width", 1))*scale, capstyle="round", joinstyle="round")
        return canvas

    @classmethod
    def _svg_status_photo(cls, locked: bool):
        """Rasterize the small status SVG for the table's image column."""
        from PIL import Image, ImageDraw, ImageTk
        image = Image.new("RGBA", (32, 32), (0, 0, 0, 0))
        draw = ImageDraw.Draw(image)
        root = ET.fromstring(cls._status_svg(locked))
        for node in root:
            tag = node.tag.rsplit("}", 1)[-1]
            a = node.attrib
            if tag == "circle":
                cx, cy, r = (float(a[k]) for k in ("cx", "cy", "r"))
                box = (cx-r, cy-r, cx+r, cy+r)
                draw.ellipse(box, fill=a.get("fill") or None, outline=a.get("stroke") or None, width=max(1, int(float(a.get("stroke-width", 1)))) )
            elif tag == "rect":
                x, y, w, h = (float(a[k]) for k in ("x", "y", "width", "height"))
                draw.rounded_rectangle((x, y, x+w, y+h), radius=float(a.get("rx", 0)), fill=a.get("fill"))
            elif tag == "polyline":
                points = [(float(x), float(y)) for x, y in (pair.split(",") for pair in a["points"].split())]
                draw.line(points, fill=a.get("stroke", "#fff"), width=max(1, int(float(a.get("stroke-width", 1)))), joint="curve")
        image = image.resize((24, 24), Image.Resampling.LANCZOS)
        return ImageTk.PhotoImage(image)

    def show_folder_details(self, folder: TrackedFolder) -> None:
        rows: list[tuple[str, int, str]] = []
        try:
            if folder.locked:
                vault = Path(folder.vault_id)
                for enc in sorted(vault.rglob("*")):
                    if enc.is_file() and enc.suffix.lower() in {".dat", ".fenc"}:
                        # Do not expose original names until the file is extracted.
                        rows.append((enc.name, enc.stat().st_size, "Cifrato"))
            else:
                workspace = Path(folder.workspace_path)
                vault = Path(folder.vault_id).resolve()
                for item in workspace.rglob("*"):
                    if item.is_file() and vault not in item.resolve().parents and item.name.lower() != "desktop.ini":
                        rows.append((item.relative_to(workspace).as_posix(), item.stat().st_size, "Accessibile"))
        except Exception as exc:
            messagebox.showerror("Dettagli cartella", f"Impossibile leggere l'elenco: {exc}", parent=self.root)
            return
        win = tk.Toplevel(self.root)
        win.title(f"Dettagli — {folder.label}")
        win.geometry("760x480")
        total_size = sum(size for _, size, _ in rows)
        ttk.Label(win, text=f"{folder.label}  •  {len(rows)} file  •  {total_size / (1024*1024):.2f} MB", padding=10).pack(fill="x")
        listing = ttk.Treeview(win, columns=("name", "size", "state"), show="headings")
        listing.heading("name", text="Percorso / nome file")
        listing.heading("size", text="Peso (MB)")
        listing.heading("state", text="Stato")
        listing.column("name", width=510)
        listing.column("size", width=100, anchor="e")
        listing.column("state", width=100, anchor="center")
        ybar = ttk.Scrollbar(win, orient="vertical", command=listing.yview)
        listing.configure(yscrollcommand=ybar.set)
        listing.pack(side="left", fill="both", expand=True, padx=(10, 0), pady=(0, 10))
        ybar.pack(side="right", fill="y", padx=(0, 10), pady=(0, 10))
        for name, size, state in sorted(rows, key=lambda row: row[0].casefold()):
            listing.insert("", "end", values=(name, f"{size / (1024*1024):.3f}", state))

    def show_selected_details(self) -> None:
        selection = self.tree.selection()
        if not selection:
            messagebox.showinfo("Dettagli", "Seleziona una cartella prima.", parent=self.root)
            return
        folder = self.config.get_folder_dict().get(selection[0])
        if folder:
            self.show_folder_details(folder)

    def configure_secret_recovery(self) -> None:
        pin = simpledialog.askstring("Recupero account", "PIN attuale:", show="•", parent=self.root)
        if pin is None:
            return
        code = simpledialog.askstring("Recupero account", "Codice 2FA o recovery:", parent=self.root)
        if code is None:
            return
        ok, _key, reason = self.config.authenticate(pin, code, "-" in code or len(code) > 6)
        if not ok:
            messagebox.showerror("Recupero account", reason, parent=self.root)
            return
        self.master_key = _key
        question = simpledialog.askstring("Domanda segreta", "Scrivi una domanda personalizzata:", parent=self.root)
        if not question:
            return
        answer = simpledialog.askstring("Risposta segreta", "Inserisci una frase di almeno 12 caratteri:", show="•", parent=self.root)
        if answer is None:
            return
        try:
            self.config.set_secret_recovery(pin, question, answer)
            write_event(self.config.get_settings().audit_log_path, "secret_recovery_configured")
            messagebox.showinfo("Recupero account", "Domanda e risposta di recupero configurate.", parent=self.root)
        except Exception as exc:
            messagebox.showerror("Recupero account", str(exc), parent=self.root)

    def _choose_device_trust(self, parent=None) -> int | None:
        parent = parent or self.root
        win = tk.Toplevel(parent)
        win.title("Accesso PIN-only")
        win.resizable(False, False)
        win.transient(parent)
        self._center_window(win, 420, 230)
        ttk.Label(win, text="Per quanto tempo vuoi saltare il codice 2FA su questo dispositivo?", wraplength=380).pack(padx=18, pady=(18, 8))
        choice = tk.IntVar(value=0)
        for days, label in ((0, "Usa sempre PIN e 2FA"), (10, "Solo PIN per 10 giorni"), (30, "Solo PIN per 30 giorni")):
            ttk.Radiobutton(win, text=label, variable=choice, value=days).pack(anchor="w", padx=24, pady=2)
        result = {"days": None}
        buttons = ttk.Frame(win)
        buttons.pack(fill="x", padx=14, pady=12)
        def accept():
            result["days"] = choice.get()
            win.destroy()
        ttk.Button(buttons, text="Annulla", command=win.destroy).pack(side="right", padx=(6, 0))
        ttk.Button(buttons, text="Conferma", command=accept).pack(side="right")
        win.protocol("WM_DELETE_WINDOW", win.destroy)
        win.grab_set()
        win.wait_window()
        return result["days"]

    def configure_device_trust(self) -> None:
        days = self._choose_device_trust(self.root)
        if days is None:
            return
        pin = simpledialog.askstring("Conferma identità", "PIN attuale:", show="•", parent=self.root)
        if pin is None:
            return
        code = simpledialog.askstring("Conferma identità", "Codice 2FA o recovery:", parent=self.root)
        if code is None:
            return
        ok, key, reason = self.config.authenticate(pin, code, "-" in code or len(code) > 6)
        if not ok or key != self.master_key:
            messagebox.showerror("Accesso PIN-only", reason if not ok else "La verifica non corrisponde alla sessione corrente.", parent=self.root)
            write_event(self.config.get_settings().audit_log_path, "trusted_device_settings_auth_failure", reason=reason)
            return
        try:
            if days:
                self.config.set_device_trust(pin, days)
                write_event(self.config.get_settings().audit_log_path, "trusted_device_enabled", days=days)
                messagebox.showinfo("Accesso PIN-only", f"Per i prossimi {days} giorni su questo dispositivo sarà sufficiente il PIN. Alla scadenza verrà richiesto di nuovo il 2FA.", parent=self.root)
            else:
                self.config.revoke_device_trust()
                write_event(self.config.get_settings().audit_log_path, "trusted_device_revoked")
                messagebox.showinfo("Accesso PIN-only", "Fiducia rimossa. Dal prossimo avvio saranno richiesti PIN e 2FA.", parent=self.root)
        except Exception as exc:
            messagebox.showerror("Accesso PIN-only", str(exc), parent=self.root)

    def recover_access(self, parent=None) -> bool:
        parent = parent or self.root
        if not self.config.has_secret_recovery:
            messagebox.showerror("Recupera accesso", "Per questo vault non è stata configurata una domanda segreta.", parent=parent)
            return False
        question = self.config.secret_recovery_question
        have_pin = messagebox.askyesnocancel(
            "Recupera accesso",
            f"Domanda: {question}\n\nHai ancora il PIN? Sì = PIN + risposta segreta. No = codice 2FA + risposta segreta.",
            parent=parent,
        )
        if have_pin is None:
            return False
        secret_answer = simpledialog.askstring("Risposta segreta", question, show="•", parent=parent)
        if secret_answer is None:
            return False
        try:
            if have_pin:
                pin = simpledialog.askstring("Recupera accesso", "PIN attuale:", show="•", parent=parent)
                if pin is None:
                    return False
                master_key, _old_totp = self.config.recover_with_pin_and_answer(pin, secret_answer)
                new_totp = generate_totp_secret()
                new_recovery_codes = generate_recovery_codes()
                if not self._confirm_new_totp(new_totp, new_recovery_codes, parent):
                    return False
                self.config.update_totp_secret(pin, new_totp, new_recovery_codes)
                self.config.set_secret_recovery(pin, question, secret_answer)
                event = "recovery_with_pin_and_answer"
            else:
                new_pin = simpledialog.askstring("Nuovo PIN", "Imposta un nuovo PIN:", show="•", parent=parent)
                if new_pin is None:
                    return False
                confirm = simpledialog.askstring("Conferma PIN", "Ripeti il nuovo PIN:", show="•", parent=parent)
                if new_pin != confirm or len(new_pin) < 6:
                    messagebox.showerror("Recupera accesso", "I PIN non coincidono o sono troppo brevi.", parent=parent)
                    return False
                code = simpledialog.askstring("Recupera accesso", "Codice Authenticator o codice recovery:", parent=parent)
                if code is None:
                    return False
                master_key, totp_secret = self.config.recover_with_totp_and_answer(
                    code, secret_answer, use_recovery_code=("-" in code or len(code) > 6)
                )
                self.config.reset_pin_with_secrets(master_key, totp_secret, new_pin)
                event = "recovery_with_totp_and_answer"
            self.master_key = master_key
            self.unlocked_at = time.monotonic()
            self.status.set("Accesso recuperato")
            write_event(self.config.get_settings().audit_log_path, event)
            messagebox.showinfo("Recupera accesso", "Accesso recuperato. Le cartelle cifrate sono disponibili.", parent=parent)
            return True
        except Exception as exc:
            write_event(self.config.get_settings().audit_log_path, "account_recovery_failed", reason=str(exc))
            messagebox.showerror("Recupera accesso", str(exc), parent=parent)
            return False

    def _confirm_new_totp(self, secret: str, recovery_codes: list[str], parent=None) -> bool:
        parent = parent or self.root
        self._show_totp_setup(secret, recovery_codes, title="Configura il nuovo 2FA", parent=parent)
        code = simpledialog.askstring("Verifica nuovo 2FA", "Inserisci il codice a 6 cifre generato:", parent=parent)
        if code and verify_totp(secret, code):
            return True
        messagebox.showerror("Nuovo 2FA", "Codice non valido. La configurazione non è stata modificata.", parent=parent)
        return False

    def _show_totp_setup(self, secret: str, recovery_codes: list[str], title: str, parent=None) -> None:
        parent = parent or self.root
        win = tk.Toplevel(parent)
        win.title(title)
        win.transient(parent)
        qr = generate_qr_png_bytes(build_otpauth_uri(secret, account=os.environ.get("USERNAME", "utente")))
        if qr:
            image = tk.PhotoImage(data=__import__("base64").b64encode(qr))
            ttk.Label(win, text="Scansiona il QR con la tua app Authenticator", font=("Segoe UI", 10, "bold")).pack(padx=14, pady=(12, 4))
            ttk.Label(win, image=image).pack(padx=12, pady=4)
            win.image = image
        ttk.Label(win, text=f"Segreto manuale: {secret}", wraplength=460).pack(padx=12, pady=4)
        ttk.Label(win, text="Codici di backup monouso (copiali e conservali in un luogo sicuro):", wraplength=460).pack(padx=12, pady=(8, 2))
        backup_text = "\n".join(recovery_codes)
        box = tk.Text(win, width=34, height=min(6, max(3, len(recovery_codes))), wrap="none", font=("Consolas", 10), state="normal")
        box.insert("1.0", backup_text)
        box.configure(state="disabled")
        box.pack(padx=12, pady=4)
        actions = ttk.Frame(win)
        actions.pack(fill="x", padx=12, pady=(4, 10))
        def copy_backup() -> None:
            win.clipboard_clear()
            win.clipboard_append(backup_text)
            win.update()
            messagebox.showinfo("Codici di backup", "Codici copiati negli appunti. Salvali in un luogo sicuro.", parent=win)
        ttk.Button(actions, text="Copia codici di backup", command=copy_backup).pack(side="left")
        ttk.Button(actions, text="Ho configurato l'app", command=win.destroy).pack(side="right")
        win.update_idletasks()
        self._center_window(win, max(460, win.winfo_reqwidth()), max(500 if qr else 330, win.winfo_reqheight()))
        win.grab_set()
        parent.wait_window(win)

    def change_totp(self) -> None:
        pin = simpledialog.askstring("Modifica 2FA", "PIN attuale:", show="•", parent=self.root)
        if pin is None:
            return
        current_code = simpledialog.askstring("Modifica 2FA", "Codice 2FA attuale o recovery:", parent=self.root)
        if current_code is None:
            return
        ok, key, reason = self.config.authenticate(pin, current_code, "-" in current_code or len(current_code) > 6)
        if not ok or (self.master_key is not None and key != self.master_key):
            messagebox.showerror("Modifica 2FA", reason if not ok else "La sessione non corrisponde al vault attivo.", parent=self.root)
            write_event(self.config.get_settings().audit_log_path, "totp_change_auth_failure", reason=reason)
            return
        new_secret = generate_totp_secret()
        recovery_codes = generate_recovery_codes()
        if not self._confirm_new_totp(new_secret, recovery_codes):
            return
        try:
            self.config.update_totp_secret(pin, new_secret, recovery_codes)
            self.config.revoke_device_trust()
            write_event(self.config.get_settings().audit_log_path, "totp_changed")
            messagebox.showinfo("Modifica 2FA", "Authenticator e codici di backup aggiornati. La fiducia PIN-only è stata revocata.", parent=self.root)
        except Exception as exc:
            messagebox.showerror("Modifica 2FA", str(exc), parent=self.root)

    def change_pin(self) -> None:
        if not self.config.is_initialized:
            return
        current_pin = simpledialog.askstring(
            "Cambia PIN", "PIN attuale:", show="•", parent=self.root
        )
        if current_pin is None:
            return
        code = simpledialog.askstring(
            "Conferma identità", "Codice 2FA o codice di recupero:", parent=self.root
        )
        if code is None:
            return
        is_recovery = "-" in code or len(code) > 6
        ok, verified_key, reason = self.config.authenticate(current_pin, code, is_recovery)
        if not ok:
            messagebox.showerror("Cambia PIN", reason, parent=self.root)
            write_event(self.config.get_settings().audit_log_path, "pin_change_auth_failure", reason=reason)
            return
        if self.master_key is not None and verified_key != self.master_key:
            messagebox.showerror("Cambia PIN", "La sessione non corrisponde al vault attivo.", parent=self.root)
            return
        new_pin = simpledialog.askstring(
            "Nuovo PIN", "Nuovo PIN (almeno 6 caratteri; consigliata una passphrase lunga):",
            show="•", parent=self.root,
        )
        if new_pin is None:
            return
        confirm = simpledialog.askstring(
            "Conferma PIN", "Ripeti il nuovo PIN:", show="•", parent=self.root
        )
        if confirm is None:
            return
        if new_pin != confirm:
            messagebox.showerror("Cambia PIN", "I PIN non coincidono.", parent=self.root)
            return
        if len(new_pin) < 6:
            messagebox.showerror("Cambia PIN", "Il PIN deve avere almeno 6 caratteri.", parent=self.root)
            return
        try:
            self.config.change_pin(current_pin, new_pin)
            self.master_key = verified_key
            write_event(self.config.get_settings().audit_log_path, "pin_changed")
            messagebox.showinfo("Cambia PIN", "PIN aggiornato. Vault e codici 2FA restano invariati.", parent=self.root)
        except Exception as exc:
            messagebox.showerror("Cambia PIN", str(exc), parent=self.root)

    def open_settings(self) -> None:
        settings = self.config.get_settings()
        win = tk.Toplevel(self.root)
        win.title("Impostazioni FolderEncrypt")
        win.resizable(False, False)
        body = ttk.Frame(win, padding=14)
        body.pack(fill="both", expand=True)
        startup_var = tk.BooleanVar(value=settings.start_with_windows)
        exit_lock_var = tk.BooleanVar(value=settings.auto_lock_folders_on_exit)
        schedule_var = tk.BooleanVar(value=settings.scheduled_unlock_enabled)
        ttk.Checkbutton(body, text="Avvia FolderEncrypt all'accesso a Windows (nella tray)", variable=startup_var).grid(row=0, column=0, columnspan=3, sticky="w", pady=4)
        ttk.Checkbutton(body, text="Blocca tutte le cartelle prima di uscire dall'app", variable=exit_lock_var).grid(row=1, column=0, columnspan=3, sticky="w", pady=4)
        ttk.Checkbutton(body, text="Sblocco programmato di tutte le cartelle", variable=schedule_var).grid(row=2, column=0, columnspan=3, sticky="w", pady=(12, 4))
        ttk.Label(body, text="Dalle (HH:MM)").grid(row=3, column=0, sticky="e", padx=4)
        start_var = tk.StringVar(value=settings.scheduled_unlock_start)
        start_entry = ttk.Entry(body, textvariable=start_var, width=8)
        start_entry.grid(row=3, column=1, sticky="w", padx=4)
        ttk.Label(body, text="alle").grid(row=3, column=2, sticky="e", padx=4)
        end_var = tk.StringVar(value=settings.scheduled_unlock_end)
        end_entry = ttk.Entry(body, textvariable=end_var, width=8)
        end_entry.grid(row=3, column=3, sticky="w", padx=4)
        ttk.Label(
            body,
            text="Richiede che l'app resti avviata e autenticata. Durante la pianificazione la chiave resta in memoria; fuori fascia le cartelle vengono bloccate.",
            wraplength=480,
        ).grid(row=4, column=0, columnspan=4, sticky="w", pady=12)
        buttons = ttk.Frame(body)
        buttons.grid(row=5, column=0, columnspan=4, sticky="e")

        ttk.Button(body, text="Configura / modifica domanda di recupero", command=self.configure_secret_recovery).grid(row=6, column=0, columnspan=4, sticky="w", pady=(6, 0))
        ttk.Button(body, text="Configura accesso PIN-only…", command=self.configure_device_trust).grid(row=7, column=0, columnspan=4, sticky="w", pady=(6, 0))
        ttk.Button(body, text="Modifica PIN…", command=self.change_pin).grid(row=8, column=0, sticky="w", pady=(8, 0))
        ttk.Button(body, text="Modifica 2FA…", command=self.change_totp).grid(row=8, column=1, sticky="w", padx=6, pady=(8, 0))
        win.update_idletasks()
        self._center_window(win, max(540, win.winfo_reqwidth()), max(520, win.winfo_reqheight() + 40))

        def save_settings() -> None:
            try:
                start = datetime.strptime(start_var.get().strip(), "%H:%M").strftime("%H:%M")
                end = datetime.strptime(end_var.get().strip(), "%H:%M").strftime("%H:%M")
                if schedule_var.get() and start == end:
                    raise ValueError("L'ora iniziale e quella finale devono essere diverse.")
            except ValueError as exc:
                messagebox.showerror("Impostazioni", f"Orario non valido. Usa HH:MM.\n{exc}", parent=win)
                return
            if schedule_var.get() and not settings.scheduled_unlock_enabled:
                if not messagebox.askyesno(
                    "Sblocco programmato",
                    "Lo sblocco automatico è attivo solo mentre FolderEncrypt è in esecuzione e autenticato. La chiave resta in memoria fino all'uscita dall'app. Continuare?",
                    parent=win,
                ):
                    return
            try:
                self._set_startup_registration(startup_var.get())
            except Exception as exc:
                messagebox.showerror("Avvio Windows", str(exc), parent=win)
                return
            raw = settings.__dict__.copy()
            raw.update(
                start_with_windows=startup_var.get(),
                auto_lock_folders_on_exit=exit_lock_var.get(),
                scheduled_unlock_enabled=schedule_var.get(),
                scheduled_unlock_start=start,
                scheduled_unlock_end=end,
            )
            self.config.update_settings(type(settings)(**raw))
            win.destroy()
            self.root.after(100, self._check_schedule)

        ttk.Button(buttons, text="Annulla", command=win.destroy).pack(side="right", padx=4)
        ttk.Button(buttons, text="Salva", command=save_settings).pack(side="right", padx=4)

    def _set_startup_registration(self, enabled: bool) -> None:
        if os.name != "nt":
            if enabled:
                raise OSError("L'avvio automatico è disponibile solo su Windows.")
            return
        import winreg
        key_path = r"Software\Microsoft\Windows\CurrentVersion\Run"
        with winreg.CreateKey(winreg.HKEY_CURRENT_USER, key_path) as key:
            if enabled:
                if getattr(sys, "frozen", False):
                    command = f'"{sys.executable}" --folderencrypt --minimized'
                else:
                    pythonw = Path(sys.executable).with_name("pythonw.exe")
                    executable = pythonw if pythonw.exists() else Path(sys.executable)
                    project_root = Path(__file__).resolve().parent.parent
                    bootstrap = f"import sys;sys.path.insert(0,{str(project_root)!r});from folder_encrypt.app import FolderEncryptApp;FolderEncryptApp(start_minimized=True).run()"
                    command = f'"{executable}" -c "{bootstrap}"'
                winreg.SetValueEx(key, self.RUN_KEY_NAME, 0, winreg.REG_SZ, command)
            else:
                try:
                    winreg.DeleteValue(key, self.RUN_KEY_NAME)
                except FileNotFoundError:
                    pass
        # Remove legacy per-user Startup-folder launchers too, so disabling the
        # option does not leave a second independent auto-start path behind.
        appdata = os.environ.get("APPDATA")
        if appdata:
            startup_folder = Path(appdata) / "Microsoft" / "Windows" / "Start Menu" / "Programs" / "Startup"
            for name in ("FolderEncrypt.lnk", "FolderEncrypt.cmd", "FolderEncrypt.bat", "FolderEncrypt.pyw"):
                candidate = startup_folder / name
                if candidate.is_file():
                    candidate.unlink()

    def _check_schedule(self) -> None:
        try:
            settings = self.config.get_settings()
            if settings.scheduled_unlock_enabled and self.master_key is not None and not self._busy:
                now = datetime.now().strftime("%H:%M")
                start, end = settings.scheduled_unlock_start, settings.scheduled_unlock_end
                active = (start <= now < end) if start < end else (now >= start or now < end)
                desired_locked = not active
                folders = [f for f in self.config.list_folders() if f.locked != desired_locked]
                if folders:
                    self._busy = True
                    def apply_schedule() -> None:
                        error = None
                        try:
                            for folder in folders:
                                self._toggle(folder, desired_locked)
                        except Exception as exc:
                            error = str(exc)
                            write_event(self.config.get_settings().audit_log_path, "scheduled_transition_failed", error=error)
                        def finish() -> None:
                            self._busy = False
                            self.status.set(error or ("Cartelle sbloccate: fascia programmata attiva" if active else "Cartelle bloccate: fuori fascia programmata"))
                            self._refresh()
                        self.root.after(0, finish)
                    threading.Thread(target=apply_schedule, daemon=True).start()
        except Exception as exc:
            self.status.set(f"Errore pianificazione: {exc}")
        self.root.after(30000, self._check_schedule)

    def _audit_changes(self, folder: TrackedFolder, workspace: Path) -> None:
        """Record file create/modify/delete/rename observations by path and stat data."""
        audit_path = self.config.get_settings().audit_log_path
        previous = getattr(self, "_snapshots", {}).get(folder.vault_id, {})
        current = self._snapshot(workspace, Path(folder.vault_id))
        created = set(current.keys() - previous.keys())
        deleted = set(previous.keys() - current.keys())
        old_by_stat: dict[tuple[int, int], list[str]] = {}
        for rel in deleted:
            old_by_stat.setdefault(previous[rel], []).append(rel)
        for rel in list(created):
            matches = old_by_stat.get(current[rel], [])
            if matches:
                old_rel = matches.pop(0)
                deleted.remove(old_rel)
                created.remove(rel)
                write_event(audit_path, "file_renamed", folder.vault_id, old_path=old_rel, new_path=rel)
        for rel in created:
            write_event(audit_path, "file_created", folder.vault_id, file_path=rel)
        for rel in deleted:
            write_event(
                audit_path, "file_left_folder", folder.vault_id,
                file_path=rel, interpretation="removed_or_moved_out",
            )
        for rel in current.keys() & previous.keys():
            if current[rel] != previous[rel]:
                write_event(audit_path, "file_modified", folder.vault_id, file_path=rel)
        self._snapshots[folder.vault_id] = current

    def _check_live_audit(self) -> None:
        if self.config.is_initialized:
            for folder in self.config.list_folders():
                if not folder.locked:
                    self._audit_changes(folder, Path(folder.workspace_path))
        self.root.after(5000, self._check_live_audit)

    @staticmethod
    def _snapshot(workspace: Path, excluded: Path | None = None) -> dict[str, tuple[int, int]]:
        current: dict[str, tuple[int, int]] = {}
        excluded_resolved = excluded.resolve() if excluded else None
        if workspace.exists():
            for path in workspace.rglob("*"):
                try:
                    resolved = path.resolve()
                    if excluded_resolved and (resolved == excluded_resolved or excluded_resolved in resolved.parents):
                        continue
                    if path.is_file():
                        st = path.stat()
                        rel = path.relative_to(workspace).as_posix()
                        current[rel] = (st.st_size, st.st_mtime_ns)
                except OSError:
                    continue
        return current

    def _run_job(self, title: str, action) -> None:
        if self._busy:
            return
        self._busy = True
        self._session_state["operation"] = title
        self._write_session_marker()
        self.status.set(f"{title} in corso…")
        def worker():
            try:
                action()
                msg = f"{title} completato."
                error = False
            except Exception as exc:
                msg, error = str(exc), True
                write_event(self.config.get_settings().audit_log_path, "operation_failed", error=msg)
            def finish():
                self._busy = False
                self._session_state["operation"] = None
                self._write_session_marker()
                self.status.set(msg)
                if error:
                    messagebox.showerror(title, msg, parent=self.root)
                elif not self._exit_when_done:
                    messagebox.showinfo(title, msg, parent=self.root)
                self._refresh()
                if self._exit_when_done:
                    if error:
                        self._exit_when_done = False
                    else:
                        self._final_exit()
            self.root.after(0, finish)
        threading.Thread(target=worker, daemon=True).start()

    def _refresh(self) -> None:
        for item in self.tree.get_children():
            self.tree.delete(item)
        self._table_icons = []
        for item in self.card_inner.winfo_children():
            item.destroy()
        for key, f in self.config.get_folder_dict().items():
            location = f.workspace_path or f.path
            action = "🔓" if f.locked else "🔒"
            state = "Bloccata" if f.locked else "Sbloccata"
            size_mb = f.total_size / (1024 * 1024)
            state_icon = self._svg_status_photo(f.locked)
            self._table_icons.append(state_icon)
            self.tree.insert("", "end", iid=key, image=state_icon, values=(state, f"{f.label} — {location}", f.file_count, f"{size_mb:.2f}", action, "📂", "ⓘ", "≡", "✖"))
            if self.view_mode == "cards":
                card = ttk.Frame(self.card_inner, padding=10, relief="ridge", borderwidth=1)
                card.pack(fill="x", padx=8, pady=5)
                icon = self._svg_status_icon(card, f.locked, 42)
                icon.grid(row=0, column=0, rowspan=2, padx=(0, 12), sticky="n")
                ttk.Label(card, text=f.label, font=("Segoe UI", 11, "bold")).grid(row=0, column=1, sticky="w")
                ttk.Label(card, text=f"{location}\n{state}  •  {f.file_count} file  •  {size_mb:.2f} MB", justify="left").grid(row=1, column=1, sticky="w", pady=(4, 0))
                actions = ttk.Frame(card)
                actions.grid(row=0, column=2, rowspan=2, padx=6, sticky="e")
                ttk.Button(actions, text=action + (" Sblocca" if f.locked else " Blocca"), command=lambda item=f: self._run_folder_action(item, not item.locked)).grid(row=0, column=0, padx=2, pady=2)
                ttk.Button(actions, text="Apri", command=lambda item=f: self.open_folder(item)).grid(row=0, column=1, padx=2, pady=2)
                ttk.Button(actions, text="Dettagli", command=lambda item=f: self.show_folder_details(item)).grid(row=0, column=2, padx=2, pady=2)
                ttk.Button(actions, text="Audit", command=lambda item=f: self.show_audit_log(item)).grid(row=1, column=0, padx=2, pady=2)
                ttk.Button(actions, text="Dismetti", command=lambda item=f: self._dismantle_from_card(item)).grid(row=1, column=1, padx=2, pady=2)
                card.columnconfigure(1, weight=1)

    def _check_timeout(self) -> None:
        if self.master_key and self.unlocked_at is not None:
            import time
            settings = self.config.get_settings()
            # Scheduled transitions need the authenticated key to remain in memory.
            minutes = 0 if settings.scheduled_unlock_enabled else settings.auto_lock_tray_minutes
            if minutes > 0 and time.monotonic() - self.unlocked_at >= minutes * 60:
                unlocked = [f for f in self.config.list_folders() if not f.locked]
                if unlocked and not self._busy:
                    self._busy = True
                    def auto_lock():
                        try:
                            for folder in unlocked:
                                self._toggle(folder, True)
                        except Exception as exc:
                            self.root.after(0, lambda: self.status.set(f"Auto-blocco non riuscito: {exc}"))
                        finally:
                            if all(f.locked for f in self.config.list_folders()):
                                self.master_key = None
                                self.unlocked_at = None
                            self._busy = False
                            self.root.after(0, self._refresh)
                    threading.Thread(target=auto_lock, daemon=True).start()
                else:
                    self.master_key = None
                    self.unlocked_at = None
                    self.status.set("Sessione bloccata; autenticati per continuare")
        self.root.after(10000, self._check_timeout)

    def _hide(self) -> None:
        self._was_hidden = True
        self.root.withdraw()

    def _on_map(self, _event=None) -> None:
        if self._was_hidden and self.config.is_initialized and self.master_key is None:
            self._was_hidden = False
            self.root.after(100, self.authenticate)

    def _setup_tray(self) -> None:
        try:
            import pystray
            from PIL import Image, ImageDraw
            icon_img = Image.new("RGB", (64, 64), "#25334a")
            draw = ImageDraw.Draw(icon_img)
            draw.rounded_rectangle((14, 27, 50, 54), radius=5, fill="#55c2a3")
            draw.arc((21, 10, 43, 39), 180, 360, fill="white", width=5)
            menu = pystray.Menu(
                pystray.MenuItem("Apri FolderEncrypt", lambda: self.root.after(0, self.root.deiconify), default=True),
                pystray.MenuItem("Esci", lambda: self.root.after(0, self._exit)),
            )
            self.tray = pystray.Icon("FolderEncrypt", icon_img, "FolderEncrypt", menu)
            threading.Thread(target=self.tray.run, daemon=True).start()
        except ImportError:
            self.status.set("Tray non disponibile: installa le dipendenze indicate in requirements.txt")

    def open_log(self) -> None:
        path = get_audit_log_path()
        path.touch(exist_ok=True)
        os.startfile(path)

    def show_audit_log(self, folder: TrackedFolder | None = None) -> None:
        path = Path(self.config.get_settings().audit_log_path)
        win = tk.Toplevel(self.root)
        win.title(f"Audit — {folder.label}" if folder else "Audit — FolderEncrypt")
        self._center_window(win, 1000, 580)
        top = ttk.Frame(win, padding=8)
        top.pack(fill="x")
        ttk.Label(top, text="Filtro testo:").pack(side="left")
        query = tk.StringVar(value=folder.vault_id if folder else "")
        entry = ttk.Entry(top, textvariable=query, width=42)
        entry.pack(side="left", padx=6)
        ttk.Button(top, text="Aggiorna", command=lambda: load_records()).pack(side="left", padx=3)
        ttk.Button(top, text="Apri file log", command=self.open_log).pack(side="right")
        columns = ("time", "event", "folder", "details")
        listing = ttk.Treeview(win, columns=columns, show="headings")
        for col, title, width in (
            ("time", "Data e ora", 190), ("event", "Evento", 190),
            ("folder", "Cartella / pacchetto", 260), ("details", "Dettagli", 340),
        ):
            listing.heading(col, text=title)
            listing.column(col, width=width, anchor="center" if col != "details" else "w")
        listing.tag_configure("error", foreground="#b42332")
        listing.tag_configure("file", foreground="#344054")
        bar = ttk.Scrollbar(win, orient="vertical", command=listing.yview)
        listing.configure(yscrollcommand=bar.set)
        listing.pack(side="left", fill="both", expand=True, padx=(8, 0), pady=(0, 8))
        bar.pack(side="right", fill="y", padx=(0, 8), pady=(0, 8))

        def load_records(*_args) -> None:
            listing.delete(*listing.get_children())
            needle = query.get().casefold().strip()
            records = []
            if path.exists():
                with path.open("r", encoding="utf-8") as stream:
                    for line_no, line in enumerate(stream, 1):
                        try:
                            records.append(json.loads(line))
                        except json.JSONDecodeError:
                            records.append({"time": "", "event": "log_record_invalid", "folder": "", "line": line_no, "raw": line.strip()})
            for record in reversed(records):
                details = {k: v for k, v in record.items() if k not in {"time", "event", "folder"}}
                detail_text = json.dumps(details, ensure_ascii=False, default=str)
                values = (record.get("time", ""), record.get("event", ""), record.get("folder", ""), detail_text)
                folder_match = not folder or record.get("folder") == folder.vault_id or record.get("folder") == folder.path
                if not folder_match or (needle and needle not in " ".join(map(str, values)).casefold()):
                    continue
                event = str(record.get("event", ""))
                tag = "error" if "failed" in event or "invalid" in event or "unclean" in event else ("file" if event.startswith("file_") else "")
                listing.insert("", "end", values=values, tags=(tag,) if tag else ())

        entry.bind("<KeyRelease>", load_records)
        load_records()

    def _exit(self) -> None:
        unlocked = [f for f in self.config.list_folders() if not f.locked]
        if unlocked:
            settings = self.config.get_settings()
            if settings.auto_lock_folders_on_exit and self.master_key is not None:
                answer = messagebox.askyesnocancel(
                    "Esci da FolderEncrypt",
                    f"Vuoi bloccare {len(unlocked)} cartelle prima di uscire?\n\nSì: blocca e poi esce.\nNo: esce lasciandole accessibili.\nAnnulla: resta aperta.",
                    parent=self.root,
                )
                if answer is None:
                    return
                if answer:
                    self._exit_when_done = True
                    self._run_job("Blocco prima dell'uscita", lambda: [self._toggle(folder, True) for folder in unlocked])
                    return
            elif not messagebox.askyesno("Esci", "Ci sono cartelle sbloccate. Vuoi uscire lasciandole accessibili?", parent=self.root):
                return
            write_event(self.config.get_settings().audit_log_path, "exit_with_unlocked_folders", count=len(unlocked))
        self._final_exit()

    def _final_exit(self) -> None:
        self._closing = True
        write_event(self.config.get_settings().audit_log_path, "clean_application_exit")
        if self._shutdown_hook and self._previous_wndproc:
            hwnd, _callback, _user32, set_long = self._shutdown_hook
            try:
                set_long(hwnd, -4, self._previous_wndproc)
            except Exception:
                pass
        try:
            self._session_marker.unlink(missing_ok=True)
        except OSError:
            pass
        self.master_key = None
        try:
            if hasattr(self, "tray"):
                self.tray.stop()
        except Exception:
            pass
        self.root.destroy()

    def run(self) -> None:
        self.root.mainloop()


def main() -> None:
    import argparse
    parser = argparse.ArgumentParser(prog="folderencrypt")
    parser.add_argument("--minimized", action="store_true", help="Apri dopo l'autenticazione nella tray")
    args = parser.parse_args()
    FolderEncryptApp(start_minimized=args.minimized).run()


if __name__ == "__main__":
    main()
