document.addEventListener("DOMContentLoaded", () => {
  const el = id => document.getElementById(id);
  const size = n => {
    if (!n) return "0 B";
    const i = Math.min(4, Math.floor(Math.log(n) / Math.log(1024)));
    return (n / 1024 ** i).toLocaleString("it-IT", {maximumFractionDigits: 2}) + " " + ["B","KB","MB","GB","TB"][i];
  };
  const status = text => { el("backupStatus").textContent = text; };
  async function api(path, body) {
    const res = await fetch("/api/backup/" + path, body === undefined ? {} : {
      method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(body)
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Richiesta non riuscita");
    return data;
  }
  async function job(path, body = {}) {
    const {job} = await api(path, body);
    for (;;) {
      await new Promise(resolve => setTimeout(resolve, 750));
      const state = await api("jobs/" + job);
      status(state.message + " · " + state.done + " file");
      if (state.status === "error") throw new Error(state.message);
      if (state.status === "complete") return state.result;
    }
  }
  function showError(e) { status(e.message); }
  async function drives() {
    const {devices} = await api("devices");
    const select = el("backupDrive");
    select.replaceChildren(new Option("Seleziona un'unità", ""));
    for (const d of devices) {
      const opt = new Option(d.path + " · " + size(d.free) + " liberi", d.path);
      opt.dataset.free = d.free;
      select.add(opt);
    }
    if (!devices.length) status("Nessuna unità esterna rilevata. Puoi indicare una cartella manualmente.");
  }
  async function scan() {
    el("backupInventory").textContent = "Calcolo delle dimensioni…";
    const info = await job("scan");
    const box = el("backupInventory");
    box.replaceChildren();
    let total = info.database_bytes + info.assets_bytes;
    function row(text) {
      const p = document.createElement("div");
      p.textContent = text;
      box.append(p);
    }
    row("Database · " + size(info.database_bytes));
    row("Allegati e immagini · " + size(info.assets_bytes));
    for (const b of info.binders) {
      total += b.bytes;
      row(b.name + " · " + (b.configured ? size(b.bytes) + " · " + b.files + " file" : "nessun percorso"));
    }
    row("Totale non compresso · " + size(total));
    if (info.errors.length) row("Percorsi non accessibili: " + info.errors.join(" | "));
    status("Riepilogo pronto.");
  }
  el("openBackupDevice").onclick = async () => {
    el("backupDialog").showModal();
    status("");
    try { await drives(); await scan(); } catch(e) { showError(e); }
  };
  el("closeBackup").onclick = () => el("backupDialog").close();
  el("refreshDrives").onclick = () => drives().catch(showError);
  el("backupDrive").onchange = e => {
    if (e.target.value) {
      el("backupDirectory").value = e.target.value;
      el("driveSpace").textContent = size(Number(e.target.selectedOptions[0].dataset.free)) + " disponibili";
    }
  };
  el("createBackup").onclick = async () => {
    const directory = el("backupDirectory").value.trim();
    if (!directory) { status("Indica una cartella esistente."); return; }
    el("createBackup").disabled = true;
    try {
      const result = await job("create", {directory});
      status("Backup salvato: " + result.path + " · " + size(result.bytes) +
        (result.errors.length ? " · ATTENZIONE, percorsi esclusi: " + result.errors.join(" | ") : ""));
    } catch(e) { showError(e); }
    finally { el("createBackup").disabled = false; }
  };
  el("listBackups").onclick = async () => {
    try {
      const data = await api("archives?directory=" + encodeURIComponent(el("backupDirectory").value.trim()));
      el("backupArchive").replaceChildren(new Option("Seleziona un backup", ""));
      data.files.forEach(f => el("backupArchive").add(new Option(f.name + " · " + size(f.bytes), f.name)));
      status(data.files.length + " backup trovati.");
    } catch(e) { showError(e); }
  };
  el("restoreBackup").onclick = async () => {
    const directory = el("backupDirectory").value.trim();
    const name = el("backupArchive").value;
    const destination = el("restoreDirectory").value.trim();
    if (!name || !destination) { status("Seleziona un backup e una cartella locale vuota."); return; }
    if (!confirm("Ripristinare il database e attivare i faldoni nella nuova cartella? Verrà salvata una copia dei dati attuali.")) return;
    el("restoreBackup").disabled = true;
    try {
      const result = await job("restore", {directory, name, destination, confirm:"RIPRISTINA"});
      status("Ripristino completato in " + result.path + ". Copia di sicurezza: " + result.safety + ". Ricarica la pagina.");
    } catch(e) { showError(e); }
    finally { el("restoreBackup").disabled = false; }
  };
});
