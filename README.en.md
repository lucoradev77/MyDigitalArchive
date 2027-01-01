# MyDigitalArchive

[Italiano](README.md) · [Website](https://lucoradev77.github.io/MyDigitalArchive/) · [Releases](https://github.com/lucoradev77/MyDigitalArchive/releases)

**A personal digital archive in an interactive room.** Organize local, network, or cloud folders; preview documents, run OCR, create notes and reminders, and connect your own programs.

> **Clean install:** the project contains no database, documents, preferences, demo folders, or preconfigured program links. The first launch creates an empty archive. Your data stays on your computer.

## Download for Windows

Download `MyDigitalArchive-Windows-x64.zip` from the [latest release](https://github.com/lucoradev77/MyDigitalArchive/releases/latest), extract the entire archive, and run `MyDigitalArchive.exe`. Keep the `_internal` folder next to the executable.

Requires 64-bit Windows 10/11, Microsoft Edge WebView2 Runtime, and .NET Framework 4.8. To OCR scanned documents, install Tesseract OCR and the language data you need. The package does not include your data.

## Run from source

Requirements: Python 3.11–3.14.

On Windows, double-click `avvia.bat`, or run:

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe app.py
```

Open <http://127.0.0.1:8780>. The database and settings are created in the local application folder and are excluded from Git.

## Features

- Desk, cabinet, and shelf areas for organizing archive folders.
- Links to local folders, network paths, and cloud archives.
- Previews for PDFs, images, Word documents, text, audio, and video.
- Text extraction and OCR for PDFs and images, with export or local saving.
- Notebooks, reminders, search, backup, and configurable external programs.

The connected-program list is **empty by default**: add only applications available on your own computer. LAN access has no authentication; use it only on a trusted network.

## Local build

On 64-bit Windows with Python 3.11–3.14:

```powershell
.\build_exe.bat
```

The ZIP is created at `dist\MyDigitalArchive-Windows-x64.zip`. GitHub Actions also builds and attaches it automatically when a `v*` tag is published (for example, `v1.0.0`).

## Website and license

The bilingual download site is in [`docs/`](docs/). To enable it, select **Settings → Pages → GitHub Actions**. See the [Italian README](README.md) for the Italian version.

Distributed under the [MIT License](LICENSE).

Conceived and built by Luca Corallo in late December 2026 - lucoradev@outlook.it
