(() => {
  "use strict";
  const el = id => document.getElementById(id);
  const viewer = el("photoViewer");
  let photos = [], visible = [], current = "", timer;
  const collator = new Intl.Collator("it", { sensitivity:"base", numeric:true });
  async function api(url, options = {}) {
    const res = await fetch(url, options);
    if (!res.ok) {
      let message = "Errore durante l'operazione.";
      try { message = (await res.json()).error || message; } catch {}
      throw new Error(message);
    }
    return res.json();
  }
  function status(message) { el("photoCollectionStatus").textContent = message; }
  async function load() {
    try {
      photos = (await api("/api/photos")).photos || [];
      render();
    } catch (e) { status(e.message); }
  }
  function render() {
    const q = el("photoSearch").value.trim().toLocaleLowerCase("it");
    const sort = el("photoSort").value;
    visible = photos.filter(p => p.name.toLocaleLowerCase("it").includes(q));
    if (sort === "name" || sort === "name-desc") visible.sort((a,b) => (sort === "name" ? 1 : -1) * collator.compare(a.name,b.name));
    else if (sort === "oldest") visible.reverse();
    el("photoCount").textContent = visible.length + " di " + photos.length + " foto";
    const grid = el("photoCollectionGrid");
    grid.replaceChildren();
    if (!visible.length) {
      const empty = document.createElement("div");
      empty.className = "photo-empty";
      empty.textContent = q ? "Nessuna foto corrisponde alla ricerca." : "Aggiungi le tue prime foto alla raccolta.";
      grid.append(empty);
    }
    visible.forEach(photo => {
      const button = document.createElement("button");
      button.className = "collection-photo";
      button.title = photo.name;
      button.setAttribute("aria-label", "Apri " + photo.name);
      const img = document.createElement("img");
      img.src = "/api/photos/" + photo.id + "?thumb=1";
      img.alt = "";
      img.loading = "lazy";
      button.append(img);
      button.onclick = () => { current = photo.id; show(); viewer.showModal(); };
      grid.append(button);
    });
  }
  function show() {
    const photo = visible.find(p => p.id === current);
    if (!photo) return;
    window.archiveRecordActivity?.("photo", photo.id, photo.name);
    el("photoViewerImage").src = "/api/photos/" + photo.id;
    el("photoViewerImage").alt = photo.name;
    el("photoViewerName").textContent = photo.name;
    el("photoPosition").textContent = (visible.indexOf(photo)+1) + " / " + visible.length;
    el("prevPhoto").disabled = el("nextPhoto").disabled = visible.length < 2;
  }
  function step(delta) {
    if (!visible.length) return;
    const i = visible.findIndex(p => p.id === current);
    current = visible[(i + delta + visible.length) % visible.length].id;
    show();
  }
  function stopSlides() {
    clearInterval(timer); timer = null;
    el("photoSlideshow").textContent = "▶ Sequenza";
    el("photoSlideshow").setAttribute("aria-pressed","false");
  }
  el("photoSlideshow").onclick = () => {
    if (timer) { stopSlides(); return; }
    if (visible.length < 2) return;
    timer = setInterval(() => step(1), 5000);
    el("photoSlideshow").textContent = "❚❚ Pausa";
    el("photoSlideshow").setAttribute("aria-pressed","true");
  };
  el("closePhotoViewer").onclick = () => viewer.close();
  viewer.onclose = () => { stopSlides(); el("photoViewerImage").removeAttribute("src"); };
  el("prevPhoto").onclick = () => step(-1);
  el("nextPhoto").onclick = () => step(1);
  viewer.addEventListener("keydown", e => {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault(); e.stopPropagation(); step(e.key === "ArrowLeft" ? -1 : 1);
    }
    if (e.key === "Escape") e.stopPropagation();
  });
  el("renamePhoto").onclick = async () => {
    const photo = visible.find(p => p.id === current);
    const name = prompt("Nome della foto", photo.name);
    if (!name?.trim()) return;
    try {
      await api("/api/photos/" + current, {method:"PUT", headers:{"Content-Type":"application/json"}, body:JSON.stringify({name:name.trim()})});
      await load(); show();
    } catch(e) { alert(e.message); }
  };
  el("deletePhoto").onclick = async () => {
    if (!confirm("Rimuovere questa foto dalla raccolta? Il file originale resta intatto.")) return;
    try {
      await api("/api/photos/" + current, {method:"DELETE"});
      viewer.close(); await load(); status("Foto rimossa dalla raccolta.");
    } catch(e) { alert(e.message); }
  };
  el("addPhotos").onclick = () => el("photoCollectionInput").click();
  el("photoCollectionInput").onchange = async e => {
    const files = Array.from(e.target.files || []);
    let count = 0, errors = [];
    for (const file of files) {
      status("Caricamento " + (count + errors.length + 1) + " di " + files.length + "…");
      const data = new FormData(); data.append("photo",file);
      try { await api("/api/photos",{method:"POST",body:data}); count++; }
      catch(err) { errors.push(file.name + ": " + err.message); }
    }
    e.target.value = "";
    await load();
    status(count + " foto aggiunte." + (errors.length ? " " + errors.join(" · ") : ""));
  };
  el("photoSearch").oninput = render;
  el("photoSort").onchange = render;
  window.addEventListener("photo-room-open", () => { status(""); load(); });
  window.addEventListener("archive-open-photo", async e => {
    await load();
    if (!photos.some(p => p.id === e.detail)) { status("Foto non più disponibile."); return; }
    el("photoSearch").value = "";
    render(); current = e.detail; show(); viewer.showModal();
  });
})();
