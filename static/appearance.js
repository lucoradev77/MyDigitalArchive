(() => {
  const dialog = document.getElementById("appearanceDialog");
  const status = document.getElementById("appearanceStatus");
  const radios = [...document.querySelectorAll('[name="furnitureMaterial"]')];
  let material = "classico";
  let queue = Promise.resolve();
  let changed = false;
  function applyMaterial(value) {
    material = value;
    document.body.dataset.material = value;
    radios.forEach(radio => { radio.checked = radio.value === value; });
  }
  function save() {
    changed = true;
    const preferences = {theme:document.body.dataset.theme || "studio", material};
    queue = queue.catch(() => {}).then(async () => {
      const response = await fetch("/api/appearance", {
        method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(preferences)
      });
      if (!response.ok) throw new Error();
      status.textContent = "Preferenze salvate.";
    }).catch(() => { status.textContent = "Salvataggio non riuscito."; });
  }
  applyMaterial(material);
  fetch("/api/appearance").then(response => {
    if (!response.ok) throw new Error();
    return response.json();
  }).then(data => {
    if (changed) return;
    if (data.theme) window.archiveApplyTheme(data.theme);
    applyMaterial(data.material || "classico");
  }).catch(() => { status.textContent = "Preferenze non disponibili."; });
  document.getElementById("openAppearance").onclick = () => dialog.showModal();
  document.getElementById("closeAppearance").onclick = () => dialog.close();
  radios.forEach(radio => radio.addEventListener("change", () => { applyMaterial(radio.value); save(); }));
  document.querySelectorAll(".theme-dot").forEach(button => button.addEventListener("click", () => {
    window.archiveApplyTheme(button.dataset.themeSet);
    save();
  }));
})();
