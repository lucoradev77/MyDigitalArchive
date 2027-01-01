(() => {
  const el = id => document.getElementById(id);
  const dialog = el("paperAgendaDialog"), input = el("paperContent"), date = el("paperDate");
  let day = "", original = "", busy = false;
  function localDay(d) {
    return d.getFullYear() + "-" + String(d.getMonth()+1).padStart(2,"0") + "-" + String(d.getDate()).padStart(2,"0");
  }
  function status(s) { el("paperStatus").textContent = s; }
  function title(d) {
    el("paperDayTitle").textContent = new Date(d + "T12:00:00").toLocaleDateString("it-IT", {
      weekday:"long", day:"numeric", month:"long", year:"numeric"
    });
  }
  function lock(on) {
    busy = on;
    input.disabled = date.disabled = el("paperPrev").disabled = el("paperNext").disabled = el("savePaperAgenda").disabled = on;
  }
  async function save() {
    if (busy) return false;
    lock(true);
    try {
      const res = await fetch("/api/paper-agenda/" + day, {
        method:"PUT", headers:{"Content-Type":"application/json"}, body:JSON.stringify({content:input.value})
      });
      if (!res.ok) throw new Error();
      original = input.value;
      status("Pagina salvata in SQLite.");
      return true;
    } catch { status("Salvataggio non riuscito. Riprova."); return false; }
    finally { lock(false); }
  }
  async function ensureSaved() {
    if (input.value === original) return true;
    return await save();
  }
  async function load(d) {
    if (busy || !d) return;
    if (day && !(await ensureSaved())) { date.value = day; return; }
    lock(true);
    try {
      const res = await fetch("/api/paper-agenda/" + d);
      if (!res.ok) throw new Error();
      const data = await res.json();
      day = d; date.value = d; input.value = original = data.content || "";
      title(d); status(data.updated_at ? "Pagina salvata." : "Pagina nuova.");
    } catch { date.value = day; status("Impossibile aprire la pagina."); }
    finally { lock(false); }
  }
  async function close() {
    if (busy || !(await ensureSaved())) return;
    dialog.close(); day = ""; original = ""; input.value = "";
  }
  function move(delta) {
    if (!day) return;
    const d = new Date(day + "T12:00:00");
    d.setDate(d.getDate()+delta);
    load(localDay(d));
  }
  el("openPaperAgenda").onclick = async () => {
    day = ""; original = ""; input.value = "";
    dialog.showModal();
    await load(el("openPaperAgenda").dataset.day || localDay(new Date()));
  };
  el("savePaperAgenda").onclick = save;
  el("closePaperAgenda").onclick = close;
  el("paperPrev").onclick = () => move(-1);
  el("paperNext").onclick = () => move(1);
  date.onchange = () => load(date.value);
  input.oninput = () => status(input.value === original ? "Pagina salvata." : "Modifiche da salvare.");
  dialog.addEventListener("cancel", e => { e.preventDefault(); close(); });
})();
