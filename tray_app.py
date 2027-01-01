"""Area di notifica Windows per MyDigitalArchive."""
import ctypes
import logging
import threading


def desktop_kernel():
    from ctypes import wintypes
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateMutexW.argtypes = [ctypes.c_void_p, wintypes.BOOL, wintypes.LPCWSTR]
    kernel.CreateMutexW.restype = wintypes.HANDLE
    kernel.CreateEventW.argtypes = [ctypes.c_void_p, wintypes.BOOL, wintypes.BOOL, wintypes.LPCWSTR]
    kernel.CreateEventW.restype = wintypes.HANDLE
    kernel.SetEvent.argtypes = [wintypes.HANDLE]
    kernel.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    return kernel


def acquire_instance():
    kernel = desktop_kernel()
    ctypes.set_last_error(0)
    handle = kernel.CreateMutexW(None, False, "Local\\MyDigitalArchiveTray")
    if not handle:
        raise ctypes.WinError(ctypes.get_last_error())
    if ctypes.get_last_error() == 183:
        event = kernel.CreateEventW(None, False, False, "Local\\MyDigitalArchiveShow")
        if event:
            kernel.SetEvent(event)
            kernel.CloseHandle(event)
        kernel.CloseHandle(handle)
        return None
    return handle


def run_tray(app, url, open_browser=None, start_in_tray=False):
    """Show the desktop window at startup and move it to the tray on close."""
    import pystray
    import webview
    from PIL import Image
    from waitress import create_server
    from pathlib import Path
    import sys

    handle = acquire_instance()
    if handle is None:
        return
    state = {"exiting": False, "tray_started": False}
    server = None
    icon = None
    kernel = desktop_kernel()
    show_event = None
    try:
        port = int(url.rsplit(":", 1)[1])
        server = create_server(app, host="127.0.0.1", port=port)
        threading.Thread(target=server.run, daemon=True).start()

        bundle_dir = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent))
        icon_path = bundle_dir / "static" / "archive.ico"
        image = Image.open(icon_path).convert("RGBA")

        class DesktopApi:
            def __init__(self):
                self._window = None
                self._fullscreen = False

            def toggle_fullscreen(self):
                if self._window is None:
                    return False
                self._window.toggle_fullscreen()
                self._fullscreen = not self._fullscreen
                return self._fullscreen

        desktop_api = DesktopApi()
        window = webview.create_window("MyDigitalArchive — La tua Stanza Archivio", url,
                                       width=1280, height=800, maximized=True, js_api=desktop_api)
        desktop_api._window = window
        def ui_signature():
            return tuple((str(p), p.stat().st_mtime_ns) for p in sorted(bundle_dir.joinpath("static").rglob("*"))
                         if p.is_file() and p.suffix.lower() in {".html", ".css", ".js"})

        loaded_signature = ui_signature()

        def reload_interface():
            nonlocal loaded_signature
            loaded_signature = ui_signature()
            window.load_url(url)

        def show_window():
            if ui_signature() != loaded_signature:
                reload_interface()
            window.show()

        def reload_archive(icon, item):
            reload_interface()
            window.show()
        state = {"exiting": False, "tray_started": False}
        tray_lock = threading.Lock()

        def show_archive(icon, item):
            show_window()


        def exit_archive(icon, item):
            state["exiting"] = True
            window.destroy()
            icon.stop()

        icon = pystray.Icon("MyDigitalArchive", image, "MyDigitalArchive",
                            pystray.Menu(pystray.MenuItem("Apri archivio", show_archive, default=True),
                                         pystray.MenuItem("Ricarica interfaccia", reload_archive),
                                         pystray.MenuItem("Esci", exit_archive)))

        def hide_archive():
            with tray_lock:
                if not state["tray_started"]:
                    icon.run_detached()
                    state["tray_started"] = True
            window.hide()

        def on_closing():
            if state["exiting"]:
                return True
            threading.Thread(target=hide_archive, daemon=True).start()
            return False

        window.events.closing += on_closing
        show_event = kernel.CreateEventW(None, False, False, "Local\\MyDigitalArchiveShow")
        if not show_event:
            raise ctypes.WinError(ctypes.get_last_error())

        def listen_for_show():
            while kernel.WaitForSingleObject(show_event, 0xFFFFFFFF) == 0:
                if state["exiting"]:
                    break
                try:
                    show_window()
                except Exception:
                    logging.exception("Impossibile mostrare la finestra")

        threading.Thread(target=listen_for_show, daemon=True).start()
        app_dir = Path(sys.executable).resolve().parent if getattr(sys, "frozen", False) else Path(__file__).resolve().parent
        webview.start(gui="edgechromium", private_mode=False, storage_path=str(app_dir / "webview-data"),
                      icon=str(icon_path))
    finally:
        state["exiting"] = True
        if show_event:
            kernel.SetEvent(show_event)
        if icon is not None:
            icon.stop()
        if server is not None:
            server.close()
            server.task_dispatcher.shutdown(timeout=3)
        if show_event:
            kernel.CloseHandle(show_event)
        kernel.CloseHandle(handle)
