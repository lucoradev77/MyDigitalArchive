(() => {
  const dialog = document.getElementById("desktopPreferences");
  const checkbox = document.getElementById("startInTray");
  const status = document.getElementById("desktopPreferencesStatus");
  const form = document.getElementById("desktopPreferencesForm");
  const save = form.querySelector('[type="submit"]');
  document.getElementById("btnDesktopPreferences").addEventListener("click", async () => {
    status.textContent = "";
    save.disabled = true;
    dialog.showModal();
    try {
      const response = await fetch("/api/desktop-preferences");
      if (!response.ok) throw new Error();
      checkbox.checked = (await response.json()).start_in_tray;
      save.disabled = false;
    } catch { status.textContent = "Impossibile leggere le impostazioni."; }
  });
  document.getElementById("closeDesktopPreferences").onclick = () => dialog.close();
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    save.disabled = true;
    try {
      const response = await fetch("/api/desktop-preferences", {
        method: "POST", headers: {"Content-Type": "application/json"},
        body: JSON.stringify({start_in_tray: checkbox.checked})
      });
      if (!response.ok) throw new Error();
      dialog.close();
    } catch { status.textContent = "Impossibile salvare le impostazioni."; }
    finally { save.disabled = false; }
  });
})();
