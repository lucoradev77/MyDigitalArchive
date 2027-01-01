(() => {
  const el = id => document.getElementById(id);
  const dialog = el("vaultDialog");
  async function open(path = "") {
    el("vaultFolderContext").hidden = !path;
    el("vaultFolderPath").value = path;
    el("vaultStatus").textContent = "Verifica disponibilità…";
    el("launchVault").disabled = true;
    if (!dialog.open) dialog.showModal();
    try {
      const response = await fetch("/api/vault/status");
      const data = await response.json();
      el("vaultStatus").textContent = data.available ? "FolderEncrypt disponibile." : "FolderEncrypt non trovato.";
      el("launchVault").disabled = !data.available;
    } catch { el("vaultStatus").textContent = "Impossibile verificare FolderEncrypt."; }
  }
  el("openVault").onclick = () => open();
  window.addEventListener("open-vault", e => open(e.detail));
  el("closeVault").onclick = () => dialog.close();
  el("copyVaultPath").onclick = async () => {
    try { await navigator.clipboard.writeText(el("vaultFolderPath").value); el("vaultStatus").textContent = "Percorso copiato."; }
    catch { el("vaultFolderPath").select(); el("vaultStatus").textContent = "Copia il percorso selezionato con Ctrl+C."; }
  };
  el("launchVault").onclick = async () => {
    try {
      const response = await fetch("/api/vault/launch", {method:"POST"});
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      el("vaultStatus").textContent = "FolderEncrypt avviato. Completa l'autenticazione nella sua finestra.";
    } catch(e) { el("vaultStatus").textContent = e.message; }
  };
})();
