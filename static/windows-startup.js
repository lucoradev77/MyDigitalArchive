(() => {
  const button = document.getElementById("openWindowsStartup");
  const dialog = document.getElementById("windowsStartupDialog");
  const checkbox = document.getElementById("windowsStartupEnabled");
  const status = document.getElementById("windowsStartupStatus");
  const save = document.getElementById("saveWindowsStartup");
  const badge = document.getElementById("startupBadge");
  function display(enabled) {
    checkbox.checked = enabled;
    button.dataset.enabled = String(enabled);
    badge.textContent = enabled ? "Attivo" : "Disattivato";
  }
  async function load() {
    const response = await fetch("/api/windows-startup");
    const data = await response.json();
    if (!response.ok) throw new Error(data.error);
    display(data.enabled);
  }
  button.addEventListener("click", async () => {
    status.textContent = "";
    save.disabled = true;
    dialog.showModal();
    try { await load(); save.disabled = false; }
    catch (error) { status.textContent = error.message || "Impostazioni non disponibili."; }
  });
  document.getElementById("closeWindowsStartup").onclick = () => dialog.close();
  save.onclick = async () => {
    save.disabled = true;
    try {
      const response = await fetch("/api/windows-startup", {
        method:"POST", headers:{"Content-Type":"application/json"},
        body:JSON.stringify({enabled:checkbox.checked})
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      display(data.enabled);
      dialog.close();
    } catch (error) { status.textContent = error.message || "Salvataggio non riuscito."; }
    finally { save.disabled = false; }
  };
  load().catch(() => { badge.textContent = "Non disponibile"; });
})();
