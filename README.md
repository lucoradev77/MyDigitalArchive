# MyDigitalArchive

[English](README.en.md) · [Sito web](https://lucoradev77.github.io/MyDigitalArchive/) · [Release](https://github.com/lucoradev77/MyDigitalArchive/releases)

**Un archivio digitale personale in una stanza interattiva.** Organizza faldoni locali, di rete o cloud; consulta documenti, esegui OCR, crea appunti e promemoria e collega i tuoi programmi.

> **Installazione pulita:** il progetto non include database, documenti, preferenze, cartelle demo o collegamenti a programmi preconfigurati. Al primo avvio viene creato un archivio vuoto. I dati restano sul tuo computer.

## Download per Windows

Scarica `MyDigitalArchive-Windows-x64.zip` dalla [release più recente](https://github.com/lucoradev77/MyDigitalArchive/releases/latest), estrai tutto il contenuto e avvia `MyDigitalArchive.exe`. Mantieni la cartella `_internal` accanto all'eseguibile.

Sono richiesti Windows 10/11 a 64 bit, Microsoft Edge WebView2 Runtime e .NET Framework 4.8. Per l'OCR delle scansioni installa Tesseract OCR e i dati lingua che ti servono. Il pacchetto non contiene i tuoi dati.

## Avvio da sorgente

Requisiti: Python 3.11–3.14.

Su Windows fai doppio clic su `avvia.bat`, oppure da terminale:

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe app.py
```

Apri <http://127.0.0.1:8780>. Database e impostazioni vengono creati nella cartella locale dell'applicazione e sono esclusi da Git.

## Funzioni

- Scrivania, mobile e scaffale per organizzare i faldoni.
- Collegamenti a cartelle locali, percorsi di rete e archivi cloud.
- Anteprime di PDF, immagini, documenti Word, testi, audio e video.
- Estrazione testo e OCR per PDF e immagini, con esportazione o salvataggio locale.
- Taccuini, promemoria, ricerca, backup e programmi esterni configurabili.

I programmi collegati sono **vuoti per impostazione iniziale**: aggiungi soltanto quelli presenti sul tuo computer. L'accesso LAN non include autenticazione; abilitalo solo su una rete fidata.

## Build locale

Su Windows, con Python 3.11–3.14 a 64 bit:

```powershell
.\build_exe.bat
```

Lo ZIP viene creato in `dist\MyDigitalArchive-Windows-x64.zip`. Anche GitHub Actions lo genera e lo allega automaticamente quando viene pubblicato un tag `v*` (ad esempio `v1.0.0`).

L’app controlla periodicamente l’ultima release pubblica GitHub. Il pulsante `?` evidenzia le nuove versioni e apre la pagina di download. Il download e l’installazione restano manuali. Per le build locali, aggiorna il file `VERSION` prima della compilazione. Le build GitHub da tag usano automaticamente il numero del tag.

## Sito e licenza

Il sito bilingue di download è in [`docs/`](docs/); per abilitarlo seleziona **Settings → Pages → GitHub Actions**. Vedi [README in English](README.en.md) per la versione inglese.

Distribuito con licenza [MIT](LICENSE).

Ideato e realizzato da Luca Corallo a fine dicembre 2026 - lucoradev@outlook.it
