(() => {
  const $ = id => document.getElementById(id);
  let searchId = "", rows = [], selected = new Set(), previewSequence = 0;
  async function api(url, data) {
    const res = await fetch(url, data === undefined ? {} : {
      method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(data)
    });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error || "Operazione non riuscita.");
    return body;
  }
  const status = text => { $("status").textContent = text; };
  async function browse(target) {
    try {
      const res = await api("/api/browse-folder", {});
      if (res.path) $(target).value = res.path;
    } catch (e) { status(e.message); }
  }
  $("browse").onclick = () => browse("root");
  $("browseDest").onclick = () => browse("destPath");
  $("mode").onchange = () => { $("extField").hidden = $("mode").value === "folders"; };
  $("period").onchange = () => {
    $("dateField").hidden = $("period").value !== "date";
    $("date").required = !$("dateField").hidden;
  };
  async function loadBinders(preferred) {
    const list = await api("/api/binders");
    const select = $("binder");
    select.replaceChildren(new Option("Scegli un faldone", ""));
    for (const b of list.filter(b => b.path && b.accessible)) {
      select.add(new Option(b.name + " · " + b.zone, b.id));
    }
    if (preferred) select.value = String(preferred);
  }
  function render() {
    const container = $("results");
    container.replaceChildren();
    const groups = new Map();
    for (const row of rows) {
      if (!groups.has(row.type)) groups.set(row.type, []);
      groups.get(row.type).push(row);
    }
    for (const [type, group] of [...groups].sort(([a],[b]) => a.localeCompare(b))) {
      const heading = document.createElement("div");
      heading.className = "group-title";
      heading.textContent = type.toUpperCase() + " (" + group.length + ")";
      container.append(heading);
      for (const row of group) {
        const line = document.createElement("div");
        line.className = "result";
        const check = document.createElement("input");
        check.type = "checkbox"; check.checked = selected.has(row.id);
        check.setAttribute("aria-label", "Seleziona " + row.name);
        check.onchange = () => check.checked ? selected.add(row.id) : selected.delete(row.id);
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = row.name;
        const detail = document.createElement("small");
        detail.textContent = row.path + " · " + row.modified;
        button.append(detail);
        button.onclick = () => showPreview(row, line);
        line.append(check, button); container.append(line);
      }
    }
  }
  async function showPreview(row, line) {
    const sequence = ++previewSequence;
    document.querySelectorAll(".result.active").forEach(el => el.classList.remove("active"));
    line.classList.add("active");
    $("preview").textContent = "Caricamento…";
    try {
      const p = await api("/api/finder/preview", {search_id:searchId,item_id:row.id});
      if (sequence !== previewSequence) return;
      $("preview").textContent = p.kind === "folder" ? (p.entries.join("\n") || "Cartella vuota") :
        p.kind === "text" ? (p.text || "Nessun testo disponibile.") : p.message;
      if (p.image) {
        const img = document.createElement("img");
        img.src = p.image; img.alt = "Anteprima " + row.name;
        $("preview").replaceChildren(img);
      }
    } catch (e) { if (sequence === previewSequence) $("preview").textContent = e.message; }
  }
  $("searchForm").onsubmit = async event => {
    event.preventDefault();
    $("searchButton").disabled = true;
    ++previewSequence;
    searchId = ""; rows = []; selected.clear(); render();
    $("preview").textContent = "Seleziona un risultato.";
    status("Ricerca in corso…");
    try {
      const res = await api("/api/finder/search", {root:$("root").value,mode:$("mode").value,
        query:$("query").value,extensions:$("extensions").value,period:$("period").value,date:$("date").value});
      searchId = res.search_id; rows = res.results; render();
      status(rows.length + " risultati." + (res.truncated ? " Limite di 1.000 raggiunto. Restringi la ricerca." : "") +
        (res.skipped ? " Elementi non accessibili: " + res.skipped + "." : ""));
    } catch (e) { status(e.message); }
    finally { $("searchButton").disabled = false; }
  };
  $("selectAll").onclick = () => {
    const all = rows.length && selected.size === rows.length;
    selected = new Set(all ? [] : rows.map(r => r.id));
    $("selectAll").textContent = all ? "Seleziona tutti" : "Deseleziona tutti";
    render();
  };
  $("newBinder").onclick = () => { $("binderForm").hidden = false; $("binderName").focus(); };
  $("cancelBinder").onclick = () => { $("binderForm").hidden = true; };
  $("binderForm").onsubmit = async event => {
    event.preventDefault();
    try {
      const name = $("binderName").value.trim();
      if (!name) { status("Indica il nome del faldone."); return; }
      const dest = await api("/api/finder/destination", {path:$("destPath").value,create:$("createDir").checked});
      const b = await api("/api/binders", {name,zone:$("zone").value,
        path:dest.path,location_type:"local"});
      await loadBinders(b.id);
      $("binderForm").hidden = true; $("binderForm").reset();
      status("Faldone creato e selezionato.");
    } catch (e) { status(e.message); }
  };
  $("import").onclick = async () => {
    if (!selected.size || !$("binder").value) { status("Seleziona elementi e un faldone."); return; }
    $("import").disabled = true;
    try {
      const res = await api("/api/finder/import", {search_id:searchId,ids:[...selected],binder_id:Number($("binder").value)});
      status("Importati: " + res.saved.length + (res.failed.length ? ". Errori: " + res.failed.join("; ") : "."));
      selected.clear(); render();
    } catch (e) { status(e.message); }
    finally { $("import").disabled = false; }
  };
  loadBinders().catch(e => status(e.message));
})();
