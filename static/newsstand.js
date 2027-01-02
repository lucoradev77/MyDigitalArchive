(() => {
  const byId = id => document.getElementById(id);
  const dialog = byId("newsstandDialog");
  const list = byId("newsstandLinks");
  const form = byId("newsstandForm");
  const nameInput = byId("newsstandName");
  const urlInput = byId("newsstandUrl");
  const status = byId("newsstandStatus");
  const manage = byId("editNewsstand");
  const key = "myDigitalArchive.newsstand.v1";
  let sites = [{name:"MSN Notizie", url:"https://www.msn.com/"}];
  let managing = false;
  let editing = -1;
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (Array.isArray(saved)) sites = saved.filter(item => item && typeof item.name === "string" && validUrl(item.url));
  } catch {}
  function validUrl(value) {
    try { return ["http:", "https:"].includes(new URL(value).protocol); }
    catch { return false; }
  }
  function save() {
    try { localStorage.setItem(key, JSON.stringify(sites)); }
    catch { status.textContent = "Impossibile salvare le preferenze su questo dispositivo."; }
  }
  function resetForm() {
    editing = -1;
    form.reset();
    form.hidden = true;
    byId("saveNewsstand").textContent = "Aggiungi sito";
  }
  function render() {
    list.replaceChildren();
    if (!sites.length) {
      const empty = document.createElement("p");
      empty.textContent = "Nessun sito aggiunto.";
      list.append(empty);
    }
    sites.forEach((site, index) => {
      const row = document.createElement("div");
      row.className = "newsstand-row";
      const link = document.createElement("a");
      link.textContent = site.name + " ↗";
      link.href = site.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      row.append(link);
      if (managing) {
        const edit = document.createElement("button");
        edit.type = "button";
        edit.textContent = "Modifica";
        edit.onclick = () => {
          editing = index;
          nameInput.value = site.name;
          urlInput.value = site.url;
          byId("saveNewsstand").textContent = "Salva";
          form.hidden = false;
          nameInput.focus();
        };
        const remove = document.createElement("button");
        remove.type = "button";
        remove.textContent = "Rimuovi";
        remove.onclick = () => {
          sites.splice(index, 1);
          resetForm();
          status.textContent = "";
          save();
          render();
        };
        row.append(edit, remove);
      }
      list.append(row);
    });
  }
  byId("openNewsstand").onclick = () => {
    managing = false;
    manage.textContent = "Gestisci siti";
    status.textContent = "";
    resetForm();
    render();
    dialog.showModal();
  };
  byId("closeNewsstand").onclick = () => dialog.close();
  manage.onclick = () => {
    managing = !managing;
    manage.textContent = managing ? "Fine gestione" : "Gestisci siti";
    resetForm();
    if (managing) form.hidden = false;
    render();
  };
  byId("cancelNewsEdit").onclick = () => {
    resetForm();
    if (managing) form.hidden = false;
  };
  form.onsubmit = event => {
    event.preventDefault();
    const name = nameInput.value.trim();
    const url = urlInput.value.trim();
    if (!name || !validUrl(url)) {
      status.textContent = "Inserisci un nome e un indirizzo HTTP o HTTPS valido.";
      return;
    }
    if (editing < 0) sites.push({name, url});
    else sites[editing] = {name, url};
    status.textContent = "";
    save();
    resetForm();
    form.hidden = false;
    render();
  };
})();
