# -*- mode: python ; coding: utf-8 -*-
from pathlib import Path
from importlib.util import find_spec
from PyInstaller.utils.hooks import collect_all, collect_data_files, collect_submodules

datas = [('static', 'static'), ('VERSION', '.')]
binaries = []
hiddenimports = []
hiddenimports += collect_submodules('barcode')
for package in ('webview', 'pythonnet', 'clr_loader'):
    package_data, package_binaries, package_imports = collect_all(package)
    datas += package_data
    binaries += package_binaries
    hiddenimports += package_imports

# pythonnet carica questo assembly per percorso durante l'avvio di pywebview.
pythonnet_dir = Path(next(iter(find_spec('pythonnet').submodule_search_locations)))
datas += [(str(pythonnet_dir / 'runtime' / 'Python.Runtime.dll'), 'pythonnet/runtime')]
hiddenimports += ['clr', 'webview.platforms.winforms', 'webview.platforms.edgechromium', 'pystray._win32']
hiddenimports += ['folder_encrypt.app', 'folder_encrypt.crypto', 'folder_encrypt.config',
                  'folder_encrypt.portable', 'folder_encrypt.share', 'folder_encrypt.totp',
                  'PIL.ImageTk', 'tkinter', 'qrcode', 'qrcode.image.pil']
tmp_ret = collect_all('pymupdf')
datas += tmp_ret[0]; binaries += tmp_ret[1]; hiddenimports += tmp_ret[2]
tmp_ret = collect_all('PIL')
datas += tmp_ret[0]; binaries += tmp_ret[1]; hiddenimports += tmp_ret[2]
tmp_ret = collect_all('docx')
datas += tmp_ret[0]; binaries += tmp_ret[1]; hiddenimports += tmp_ret[2]
tmp_ret = collect_all('pytesseract')
datas += tmp_ret[0]; binaries += tmp_ret[1]; hiddenimports += tmp_ret[2]
tmp_ret = collect_all('waitress')
datas += tmp_ret[0]; binaries += tmp_ret[1]; hiddenimports += tmp_ret[2]


a = Analysis(
    ['app.py'],
    pathex=[],
    binaries=binaries,
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[],
    noarchive=False,
    optimize=0,
)
pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name='MyDigitalArchive',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    icon='static/archive.ico',
    console=False,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)
coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    upx_exclude=[],
    name='MyDigitalArchive',
)
