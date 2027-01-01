(() => {
  const el = id => document.getElementById(id);
  const source = el("mdSource");
  const dialog = el("mdDialog");
  let name = "", dirty = false, files = [], timer, started = false, pending = null;
  const templates = {
    notes: "# Appunti\n\n## Argomento\n\n- \n\n## Da fare\n\n- [ ] ",
    project: "# Progetto\n\n## Obiettivo\n\n## Attività\n\n- [ ] \n\n## Scadenze\n\n## Note\n",
    meeting: "# Verbale\n\n**Data:** \n\n**Partecipanti:** \n\n## Argomenti\n\n## Decisioni\n\n## Azioni\n\n- [ ] ",
    readme: "# Nome progetto\n\n## Descrizione\n\n## Installazione\n\n## Utilizzo\n\n## Licenza\n"
  };
  const escape = s => String(s).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  async function api(url, method = "GET", data) {
    const r = await fetch(url, {method, headers:data ? {"Content-Type":"application/json"} : {}, body:data ? JSON.stringify(data) : undefined});
    const result = await r.json();
    if (!r.ok) { const error = new Error(result.error || "Operazione non riuscita."); error.status = r.status; throw error; }
    return result;
  }
  function status(message) { el("mdStatus").textContent = message; }
  function title() { el("mdTitle").textContent = (name || "Documento senza titolo") + (dirty ? " •" : ""); }
  function ask(title, message, options = {}) {
    return new Promise(resolve => {
      pending = resolve;
      el("mdDialogTitle").textContent = title;
      el("mdDialogText").textContent = message;
      el("mdDialogNameLabel").hidden = !options.name;
      el("mdDialogName").value = options.name || "";
      el("mdOpenOnly").hidden = !options.openOnly;
      el("mdDialogConfirm").textContent = options.confirm || "Conferma";
      dialog.showModal();
      if (options.name) { el("mdDialogName").focus(); el("mdDialogName").select(); }
    });
  }
  function finish(value) {
    const resolve = pending;
    pending = null;
    dialog.close();
    if (resolve) resolve(value);
  }
  el("mdDialogForm").onsubmit = e => { e.preventDefault(); finish({value:el("mdDialogName").value.trim()}); };
  el("mdDialogCancel").onclick = () => finish(null);
  el("mdOpenOnly").onclick = () => finish({openOnly:true});
  dialog.addEventListener("cancel", e => { e.preventDefault(); finish(null); });
  function draft() {
    try { localStorage.setItem("md_editor_draft", JSON.stringify({name, content:source.value, dirty})); } catch {}
  }
  function render() {
    const text = source.value;
    const words = text.trim() ? text.trim().split(/\s+/).length : 0;
    el("mdStats").textContent = words + " parole · " + text.length + " caratteri · " + text.split("\n").length + " righe";
    let html;
    try { html = window.MarkdownEngine ? MarkdownEngine.render(text) : escape(text); }
    catch { html = "<pre>" + escape(text) + "</pre>"; }
    el("mdPreview").srcdoc = '<!doctype html><html lang="it"><meta charset="utf-8"><style>body{font:16px/1.6 system-ui,sans-serif;color:#30251d;background:#fffaf1;padding:20px;overflow-wrap:anywhere}pre,code{background:#eee3d2;border-radius:5px}pre{padding:12px;overflow:auto}img{max-width:100%}table{border-collapse:collapse}td,th{border:1px solid #cbb99f;padding:6px}blockquote{border-left:3px solid #ae8050;padding-left:14px;color:#705b47}a{color:#80501f}</style><body>' + html + '</body></html>';
    const outline = el("mdOutline");
    outline.replaceChildren();
    let offset = 0, fenced = false;
    for (const line of text.split("\n")) {
      if (/^\s*```/.test(line)) fenced = !fenced;
      const match = !fenced && /^(#{1,6})\s+(.+)/.exec(line);
      if (match) {
        const pos = offset;
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = match[1] + " " + match[2];
        button.onclick = () => {
          if (el("mdMode").value === "preview") { el("mdMode").value = "split"; el("mdMode").onchange(); }
          source.focus(); source.setSelectionRange(pos, pos + line.length);
          source.scrollTop = Math.max(0, (text.slice(0, pos).split("\n").length - 3) * parseFloat(getComputedStyle(source).lineHeight || "22"));
        };
        outline.append(button);
      }
      offset += line.length + 1;
    }
    title();
  }
  function changed() {
    dirty = true; title(); draft();
    clearTimeout(timer); timer = setTimeout(render, 180);
  }
  source.addEventListener("input", changed);
  source.addEventListener("keydown", e => {
    if (e.key === "Tab" && !e.shiftKey) {
      e.preventDefault();
      source.setRangeText("  ", source.selectionStart, source.selectionEnd, "end");
      changed();
    }
    if ((e.ctrlKey || e.metaKey) && ["b", "i"].includes(e.key.toLowerCase())) {
      e.preventDefault();
      document.querySelector('[data-md-format="' + (e.key.toLowerCase() === "b" ? "bold" : "italic") + '"]').click();
    }
  });
  async function canReplace() {
    if (!dirty) return true;
    return !!(await ask("Modifiche non salvate", "Vuoi scartare le modifiche del documento corrente?", {confirm:"Scarta e continua"}));
  }
  function setDocument(newName, content, isDirty) {
    name = newName; source.value = content; dirty = isDirty;
    render(); draft(); status(isDirty ? "Documento non salvato." : "Documento aperto.");
  }
  function showFiles() {
    const list = el("mdFileList"), query = el("mdSearch").value.toLocaleLowerCase("it");
    list.replaceChildren();
    const sorted = files.filter(f => f.name.toLocaleLowerCase("it").includes(query));
    for (const f of sorted) {
      const row = document.createElement("div"); row.className = "md-file-row";
      const open = document.createElement("button"); open.type = "button"; open.textContent = f.name;
      open.title = new Date(f.modified * 1000).toLocaleString("it-IT");
      open.onclick = () => openStored(f.name);
      const remove = document.createElement("button"); remove.type = "button"; remove.textContent = "×";
      remove.setAttribute("aria-label", "Elimina " + f.name);
      remove.onclick = () => removeStored(f.name);
      row.append(open, remove); list.append(row);
    }
    if (!sorted.length) list.textContent = "Nessun file trovato.";
  }
  async function refresh() {
    try {
      const data = await api("/api/md-editor");
      files = data.files; el("mdFolder").textContent = data.folder; showFiles();
    } catch (e) { status(e.message); }
  }
  async function openStored(file) {
    if (!(await canReplace())) return;
    try {
      const data = await api("/api/md-editor/document?name=" + encodeURIComponent(file));
      setDocument(data.name, data.content, false);
    } catch (e) { status(e.message); }
  }
  async function write(file, content, overwrite = false) {
    try { await api("/api/md-editor/document", "POST", {name:file, content, overwrite}); return true; }
    catch (e) {
      if (e.status === 409 && !overwrite) {
        if (!(await ask("Sostituisci file", "Il file " + file + " esiste già. Vuoi sovrascriverlo?", {confirm:"Sovrascrivi"}))) return false;
        return write(file, content, true);
      }
      status(e.message); return false;
    }
  }
  async function save(asNew = false) {
    let file = name;
    if (asNew || !file) {
      const answer = await ask("Salva Markdown", "Il file sarà salvato nella cartella Markdown del progetto.", {name:file || "Documento.md", confirm:"Salva"});
      if (!answer) return;
      file = answer.value;
      if (file && !/\.md$/i.test(file)) file += ".md";
    }
    if (!file) return;
    const content = source.value;
    const same = file === name && !asNew && files.some(f => f.name === file);
    if (await write(file, content, same)) {
      name = file; dirty = source.value !== content; title(); draft(); status("Salvato · " + file); await refresh();
    }
  }
  async function removeStored(file) {
    if (!(await ask("Elimina file", "Eliminare definitivamente " + file + " dalla cartella Markdown?", {confirm:"Elimina"}))) return;
    try {
      await api("/api/md-editor/document", "DELETE", {name:file});
      if (name === file) { name = ""; dirty = true; title(); draft(); }
      status("File eliminato."); await refresh();
    } catch (e) { status(e.message); }
  }
  el("mdOpen").onclick = () => el("mdFileInput").click();
  el("mdFileInput").onchange = async e => {
    const file = e.target.files[0]; e.target.value = "";
    if (!file) return;
    if (file.size > 5000000) { status("File troppo grande (massimo 5 MB)."); return; }
    const answer = await ask("Apri file Markdown", "Vuoi importare " + file.name + " nella cartella Markdown del progetto?", {confirm:"Importa", openOnly:true});
    if (!answer || !(await canReplace())) return;
    try {
      const content = (await file.text()).replace(/^\uFEFF/, "");
      if (answer.openOnly) {
        setDocument("", content, true);
        status("Aperto senza importare · " + file.name + ". Salva per creare una copia nel progetto.");
      }
      else {
        const filename = file.name.replace(/\.markdown$/i, ".md");
        if (await write(filename, content)) { setDocument(filename, content, false); await refresh(); status("File importato."); }
      }
    } catch (err) { status(err.message); }
  };
  el("mdNew").onclick = async () => { if (await canReplace()) { setDocument("", "", false); source.focus(); } };
  el("mdSave").onclick = () => save();
  el("mdSaveAs").onclick = () => save(true);
  el("mdSearch").oninput = showFiles;
  el("mdMode").onchange = () => { el("mdPanes").dataset.mode = el("mdMode").value; };
  el("mdTemplate").onchange = () => {
    const key = el("mdTemplate").value; el("mdTemplate").value = "";
    if (!templates[key]) return;
    source.setRangeText(templates[key], source.selectionStart, source.selectionEnd, "end"); changed(); source.focus();
  };
  el("mdToolbar").onclick = e => {
    const key = e.target.closest("[data-md-format]")?.dataset.mdFormat;
    if (!key) return;
    const selected = source.value.slice(source.selectionStart, source.selectionEnd);
    const formats = {
      h1:"# " + (selected || "Titolo"), h2:"## " + (selected || "Sottotitolo"),
      bold:"**" + (selected || "testo") + "**", italic:"*" + (selected || "testo") + "*",
      strike:"~~" + (selected || "testo") + "~~", list:"- " + (selected || "Elemento"),
      numbered:(selected || "Elemento").split("\n").map((line, i) => (i + 1) + ". " + line).join("\n"),
      task:"- [ ] " + (selected || "Attività"), quote:"> " + (selected || "Citazione"),
      code:"\n```\n" + (selected || "codice") + "\n```\n",
      link:"[" + (selected || "Testo") + "](https://example.com)",
      image:"![" + (selected || "Descrizione") + "](https://example.com/immagine.png)",
      table:"\n| Colonna 1 | Colonna 2 |\n| --- | --- |\n| Valore | Valore |\n", rule:"\n---\n"
    };
    source.setRangeText(formats[key], source.selectionStart, source.selectionEnd, "select");
    changed(); source.focus();
  };
  el("mdDownload").onclick = () => {
    const url = URL.createObjectURL(new Blob([source.value], {type:"text/markdown;charset=utf-8"}));
    const a = document.createElement("a"); a.href = url; a.download = name || "Documento.md"; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  document.addEventListener("keydown", e => {
    if (document.body.dataset.view === "mdeditor" && !dialog.open && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      e.preventDefault(); save();
    }
  });
  window.addEventListener("beforeunload", e => { if (dirty) { e.preventDefault(); e.returnValue = ""; } });
  window.addEventListener("md-editor-open", () => {
    if (!started) {
      started = true;
      try {
        const saved = JSON.parse(localStorage.getItem("md_editor_draft") || "null");
        if (saved && typeof saved.content === "string") setDocument(saved.name || "", saved.content, !!saved.dirty);
        else render();
      } catch { render(); }
    }
    refresh();
  });
})();
