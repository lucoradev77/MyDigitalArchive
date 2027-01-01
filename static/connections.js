(() => {
  const $ = id => document.getElementById(id);
  const kinds = {site:["◎","Sito web"], app:["▣","Applicazione"], folder:["▰","Cartella"]};
  let items = [], editing = null, protection = true, busy = false;
  const make = (tag, cls, text) => {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
  };
  const button = (label, cls, fn) => {
    const el = make("button", cls, label);
    el.type = "button";
    el.addEventListener("click", fn);
    return el;
  };
  async function api(path = "", method = "GET", data) {
    const res = await fetch("/api/connections" + path, {
      method, headers: {"Content-Type":"application/json","X-Archive-Client":"connections"},
      ...(data === undefined ? {} : {body:JSON.stringify(data)}), cache:"no-store"
    });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error || "Operazione non riuscita.");
    return body;
  }
  function status(msg, error = false) {
    $("cxStatus").textContent = msg;
    $("cxStatus").classList.toggle("cx-error", error);
  }
  async function launch(path) {
    try { await api(path, "POST"); status("Destinazione aperta."); }
    catch (e) { status(e.message, true); }
  }
  async function moveCard(id, targetId) {
    if (id === targetId) return;
    const order = items.map(x => x.id);
    const from = order.indexOf(id), to = order.indexOf(targetId);
    if (from < 0 || to < 0) return;
    order.splice(to, 0, order.splice(from, 1)[0]);
    try { await api("/reorder","POST",{ids:order}); await load(); status("Ordine salvato."); }
    catch(e) { status(e.message,true); }
  }
  function render() {
    const q = $("cxSearch").value.trim().toLocaleLowerCase();
    const kind = $("cxKindFilter").value;
    const filtered = items.filter(x => (!kind || x.kind === kind) &&
      (x.title + " " + x.target).toLocaleLowerCase().includes(q));
    $("cxCount").textContent = filtered.length + " di " + items.length;
    const grid = $("cxCards");
    grid.replaceChildren();
    if (!filtered.length) {
      grid.append(make("p","cx-empty", items.length ? "Nessun collegamento corrisponde alla ricerca." :
        "La raccolta è vuota. Aggiungi un sito, un programma o una cartella per iniziare."));
      return;
    }
    for (const x of filtered) {
      const card = make("article","cx-card cx-" + x.kind);
      card.draggable = true;
      card.addEventListener("dragstart",e => {
        e.dataTransfer.setData("text/plain",x.id);
        e.dataTransfer.effectAllowed = "move";
        card.classList.add("cx-dragging");
      });
      card.addEventListener("dragend",() => card.classList.remove("cx-dragging"));
      card.addEventListener("dragover",e => { e.preventDefault(); e.dataTransfer.dropEffect = "move"; });
      card.addEventListener("drop",e => {
        e.preventDefault();
        moveCard(e.dataTransfer.getData("text/plain"),x.id);
      });
      const top = make("div","cx-card-top");
      top.append(make("span","cx-icon",kinds[x.kind][0]), make("small","cx-kind",kinds[x.kind][1]));
      if (x.protected) top.append(make("span","cx-lock","◈ Protetto"));
      card.append(top, make("h3","",x.title), make("p","cx-destination",x.target));
      const actions = make("div","cx-actions");
      actions.append(button("Apri →","cx-open",() => launch("/" + x.id + "/open")));
      if (x.protected) actions.append(button("Dati riservati","",() => showSecret(x)));
      actions.append(button("Modifica","",() => openForm(x)), button("Rimuovi","cx-remove",async () => {
        if (!confirm("Rimuovere il collegamento «" + x.title + "»?")) return;
        try { await api("/" + x.id, "DELETE"); await load(); status("Collegamento rimosso."); }
        catch(e) { status(e.message,true); }
      }));
      const index = items.findIndex(item => item.id === x.id);
      const ordering = make("div","cx-order");
      const up = button("↑","",() => moveCard(x.id,items[index-1].id));
      const down = button("↓","",() => moveCard(x.id,items[index+1].id));
      up.disabled = index === 0; down.disabled = index === items.length - 1;
      up.setAttribute("aria-label","Sposta prima"); down.setAttribute("aria-label","Sposta dopo");
      ordering.append(up,down); actions.append(ordering);
      card.append(actions); grid.append(card);
    }
  }
  async function load() {
    try {
      const [list, places] = await Promise.all([api(),api("/places")]);
      items = list.items; protection = list.protection; render();
      const quick = $("cxQuickGrid"); quick.replaceChildren();
      for (const p of places.places) {
        quick.append(button("▰  " + p.title, "cx-quick-btn", () => launch("/place/" + p.id + "/open")));
      }
      for (const [id,label,icon] of [["settings","Impostazioni","⚙"],["calculator","Calcolatrice","▦"],
        ["notepad","Blocco note","▤"],["control","Pannello di controllo","⊞"]]) {
        quick.append(button(icon + "  " + label,"cx-quick-btn",() => launch("/tool/" + id + "/open")));
      }
    } catch(e) { status(e.message,true); }
  }
  function syncKind() {
    const kind = $("cxKind").value;
    $("cxBrowse").hidden = kind === "site";
    $("cxTarget").placeholder = kind === "site" ? "https://esempio.it" :
      kind === "app" ? "C:\\Program Files\\Applicazione.exe" : "C:\\Documenti";
  }
  function syncPrivate() {
    $("cxPrivateFields").hidden = !!editing && !$("cxReplace").checked;
  }
  function openForm(item = null) {
    editing = item;
    $("cxForm").reset();
    $("cxDialogTitle").textContent = item ? "Modifica collegamento" : "Nuovo collegamento";
    $("cxTitle").value = item?.title || "";
    $("cxKind").value = item?.kind || "site";
    $("cxTarget").value = item?.target || "";
    $("cxReplaceLabel").hidden = !item;
    $("cxFormError").textContent = "";
    syncKind(); syncPrivate(); $("cxDialog").showModal();
  }
  function clearPrivate() {
    for (const id of ["cxUser","cxPassword","cxNotes"]) $(id).value = "";
  }
  $("cxDialog").addEventListener("close",clearPrivate);
  $("cxCancel").onclick = () => $("cxDialog").close();
  $("cxAdd").onclick = () => openForm();
  $("cxKind").onchange = syncKind;
  $("cxReplace").onchange = async () => {
    syncPrivate();
    clearPrivate();
    if (!$("cxReplace").checked || !editing?.protected) return;
    const id = editing.id;
    try {
      const {private:values} = await api("/" + id + "/private","POST");
      if (!editing || editing.id !== id || !$("cxReplace").checked || !$("cxDialog").open) return;
      $("cxUser").value = values.username || "";
      $("cxPassword").value = values.password || "";
      $("cxNotes").value = values.notes || "";
    } catch(e) {
      $("cxFormError").textContent = e.message;
      $("cxReplace").checked = false;
      syncPrivate();
    }
  };
  $("cxBrowse").onclick = async () => {
    try {
      const result = await api("/pick","POST",{kind:$("cxKind").value});
      if (result.path) $("cxTarget").value = result.path;
    } catch(e) { $("cxFormError").textContent = e.message; }
  };
  $("cxForm").onsubmit = async e => {
    e.preventDefault();
    if (busy) return;
    const data = {title:$("cxTitle").value, kind:$("cxKind").value, target:$("cxTarget").value};
    if (!editing || $("cxReplace").checked) {
      data.private = {username:$("cxUser").value,password:$("cxPassword").value,notes:$("cxNotes").value};
      if (!protection && Object.values(data.private).some(Boolean)) {
        $("cxFormError").textContent = "La protezione richiede Windows."; return;
      }
    }
    busy = true;
    try {
      await api(editing ? "/" + editing.id : "",editing ? "PUT" : "POST",data);
      $("cxDialog").close(); await load(); status("Collegamento salvato.");
    } catch(err) { $("cxFormError").textContent = err.message; }
    finally { busy = false; }
  };
  async function showSecret(item) {
    try {
      const result = await api("/" + item.id + "/private","POST");
      const content = $("cxSecretContent"); content.replaceChildren();
      content.append(make("p","cx-secret-title",item.title));
      for (const [key,label] of [["username","Nome utente"],["password","Password"],["notes","Note"]]) {
        const value = result.private[key];
        if (!value) continue;
        const row = make("div","cx-secret-row");
        const field = make("input",""); field.readOnly = true; field.value = value;
        field.type = key === "password" ? "password" : "text";
        field.setAttribute("aria-label",label);
        row.append(make("strong","",label),field);
        if (key === "password") row.append(button("Mostra","",() => {
          field.type = field.type === "password" ? "text" : "password";
        }));
        row.append(button("Copia","",async () => {
          try { await navigator.clipboard.writeText(value); status("Dato copiato negli appunti."); }
          catch { status("Copia non disponibile in questa finestra.",true); }
        }));
        content.append(row);
      }
      $("cxSecretDialog").showModal();
    } catch(e) { status(e.message,true); }
  }
  $("cxSecretClose").onclick = () => $("cxSecretDialog").close();
  $("cxSecretDialog").addEventListener("close",() => $("cxSecretContent").replaceChildren());
  $("cxSearch").addEventListener("input",render);
  $("cxKindFilter").addEventListener("change",render);
  window.addEventListener("connections-open",() => { status(""); load(); });
})();
