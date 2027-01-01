(() => {
  "use strict";
  const el = id => document.getElementById(id);
  const studio = el("relaxStudio");
  if (!studio) return;
  const audio = el("relaxAudio");
  const playlist = el("musicPlaylist");
  const status = text => { el("relaxStatus").textContent = text; };
  const readPref = (key, fallback) => {
    try { return localStorage.getItem("relax_" + key) ?? fallback; } catch { return fallback; }
  };
  const savePref = (key, value) => {
    try { localStorage.setItem("relax_" + key, value); } catch {}
  };
  el("relaxChangePhoto").onclick = () => {
    document.querySelector('.gallery-frame[data-photo-slot="right_main"]')?.click();
  };
  el("relaxAddSlides").onclick = () => el("relaxSlideFiles").click();
  el("relaxSlideFiles").onchange = async e => {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    if (!files.length) return;
    let added = 0, failed = 0;
    el("relaxAddSlides").disabled = true;
    try {
      for (const file of files) {
        status("Caricamento foto " + (added + failed + 1) + " di " + files.length + "…");
        const data = new FormData();
        data.append("photo", file);
        try {
          const response = await fetch("/api/photos", {method:"POST", body:data});
          if (!response.ok) throw new Error();
          added++;
        } catch { failed++; }
      }
      status(added + " foto aggiunte alla raccolta Foto." + (failed ? " " + failed + " non caricate." : " Premi Foto in sequenza per proiettarle."));
    } finally { el("relaxAddSlides").disabled = false; }
  };
  const viewMode = el("relaxViewMode"), angle = el("relaxAngle");
  function applyRoomView() {
    const perspective = viewMode.value === "perspective";
    studio.classList.toggle("relax-perspective", perspective);
    el("relaxAngleWrap").hidden = !perspective;
    studio.style.setProperty("--room-angle", angle.value + "deg");
    savePref("viewMode", viewMode.value);
    savePref("angle", angle.value);
  }
  viewMode.value = readPref("viewMode", "classic") === "perspective" ? "perspective" : "classic";
  angle.value = readPref("angle", "0");
  viewMode.onchange = applyRoomView;
  angle.oninput = applyRoomView;
  applyRoomView();
  let tracks = [], objectUrl = "", dbPromise;
  function database() {
    if (!dbPromise) dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open("MyDigitalArchiveRelax", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("tracks", { keyPath: "id" });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbPromise;
  }
  async function storeAction(action, value) {
    const db = await database();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("tracks", action === "getAll" ? "readonly" : "readwrite");
      const store = tx.objectStore("tracks");
      const req = value === undefined ? store[action]() : store[action](value);
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error("Operazione annullata"));
    });
  }
  function renderTracks(selected = playlist.value) {
    playlist.replaceChildren();
    if (!tracks.length) playlist.add(new Option("Nessun brano", ""));
    tracks.forEach(t => playlist.add(new Option(t.name, t.id)));
    if (tracks.some(t => t.id === selected)) playlist.value = selected;
    el("removeTrack").disabled = !tracks.length;
    el("trackPlay").disabled = !tracks.length;
    el("trackPrev").disabled = el("trackNext").disabled = !tracks.length;
  }
  function selectTrack(id, play = false) {
    const track = tracks.find(t => t.id === id);
    if (!track) return;
    audio.pause();
    audio.removeAttribute("src");
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = URL.createObjectURL(track.blob);
    audio.src = objectUrl;
    playlist.value = id;
    savePref("track", id);
    if (play) audio.play().catch(() => status("Formato audio non supportato o riproduzione non disponibile."));
  }
  function stepTrack(delta, play = true) {
    if (!tracks.length) return;
    const i = tracks.findIndex(t => t.id === playlist.value);
    selectTrack(tracks[(i + delta + tracks.length) % tracks.length].id, play);
  }
  storeAction("getAll").then(items => {
    tracks = items.sort((a,b) => a.order - b.order);
    renderTracks(readPref("track", ""));
    if (tracks.length) selectTrack(playlist.value);
  }).catch(() => { renderTracks(); status("Memoria locale non disponibile per la playlist."); });
  el("musicFiles").onchange = async e => {
    const files = Array.from(e.target.files || []);
    let added = 0;
    for (const file of files) {
      try {
        const id = typeof crypto.randomUUID === "function" ? crypto.randomUUID() : Date.now() + "_" + Math.random();
        const track = { id, name: file.name, blob: file, order: Date.now() + added };
        await storeAction("put", track);
        tracks.push(track);
        added++;
      } catch { status("Impossibile salvare " + file.name + ". Controlla lo spazio disponibile."); }
    }
    const selected = playlist.value || tracks[0]?.id;
    renderTracks(selected);
    if (!audio.src && selected) selectTrack(selected);
    if (added === files.length && added) status(added + " file aggiunti alla playlist.");
    e.target.value = "";
  };
  playlist.onchange = () => selectTrack(playlist.value, !audio.paused);
  el("trackPlay").onclick = () => {
    if (!audio.paused) { audio.pause(); return; }
    if (!audio.getAttribute("src") && playlist.value) selectTrack(playlist.value);
    if (audio.getAttribute("src")) audio.play().catch(() => status("Impossibile riprodurre questo formato audio."));
  };
  el("trackPrev").onclick = () => stepTrack(-1);
  el("trackNext").onclick = () => stepTrack(1);
  audio.onended = () => stepTrack(1);
  audio.onplay = () => {
    el("turntableArt").classList.add("playing");
    el("trackPlay").textContent = "❚❚";
    status("In riproduzione · " + (tracks.find(t => t.id === playlist.value)?.name || ""));
  };
  audio.onpause = () => {
    el("turntableArt").classList.remove("playing");
    el("trackPlay").textContent = "▶";
  };
  audio.onerror = () => { if (audio.getAttribute("src")) status("File audio non riproducibile con questo browser."); };
  const position = el("trackPosition");
  audio.onloadedmetadata = () => { position.disabled = !Number.isFinite(audio.duration); };
  audio.ontimeupdate = () => {
    if (Number.isFinite(audio.duration) && audio.duration > 0) position.value = 100 * audio.currentTime / audio.duration;
  };
  position.oninput = () => {
    if (Number.isFinite(audio.duration)) audio.currentTime = audio.duration * Number(position.value) / 100;
  };
  const volume = el("musicVolume");
  volume.value = readPref("volume", ".6");
  audio.volume = Number(volume.value);
  volume.oninput = () => { audio.volume = Number(volume.value); savePref("volume", volume.value); };
  el("removeTrack").onclick = async () => {
    const id = playlist.value;
    if (!id || !confirm("Rimuovere questo audio dalla playlist locale?")) return;
    try {
      await storeAction("delete", id);
      audio.pause(); audio.removeAttribute("src");
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      objectUrl = "";
      tracks = tracks.filter(t => t.id !== id);
      renderTracks();
      if (tracks.length) selectTrack(playlist.value);
      status("Audio rimosso dalla playlist.");
    } catch { status("Impossibile rimuovere l'audio."); }
  };

  let atmosphere = readPref("atmosphere", "pomeriggio");
  if (!["pomeriggio","pioggia","notte"].includes(atmosphere)) atmosphere = "pomeriggio";
  const atmosphereSelect = el("relaxAtmosphere");
  function applyAtmosphere() {
    studio.dataset.atmosphere = atmosphere;
    atmosphereSelect.value = atmosphere;
    savePref("atmosphere", atmosphere);
    if (soundOn) { stopAmbient(); startAmbient(); }
  }
  let fire = readPref("fire", "on") !== "off";
  function applyFire() {
    studio.classList.toggle("fire-off", !fire);
    el("toggleFire").textContent = fire ? "🔥 Camino acceso" : "Camino spento";
    el("toggleFire").setAttribute("aria-pressed", String(fire));
    savePref("fire", fire ? "on" : "off");
  }
  el("toggleFire").onclick = () => { fire = !fire; applyFire(); if (soundOn) { stopAmbient(); startAmbient(); } };

  let soundOn = false, ctx, ambientNodes = [], crackleTimer;
  function stopAmbient() {
    clearInterval(crackleTimer);
    ambientNodes.forEach(n => { try { n.stop?.(); n.disconnect(); } catch {} });
    ambientNodes = [];
  }
  function noiseBuffer(seconds) {
    const b = ctx.createBuffer(1, ctx.sampleRate * seconds, ctx.sampleRate);
    const data = b.getChannelData(0);
    for (let i=0;i<data.length;i++) data[i] = Math.random()*2-1;
    return b;
  }
  function startAmbient() {
    try {
      ctx ||= new (window.AudioContext || window.webkitAudioContext)();
      ctx.resume().catch(() => {});
      if (atmosphere === "pioggia") {
        const source = ctx.createBufferSource(), filter = ctx.createBiquadFilter(), gain = ctx.createGain();
        source.buffer = noiseBuffer(3); source.loop = true;
        filter.type = "lowpass"; filter.frequency.value = 1400; gain.gain.value = .045;
        source.connect(filter).connect(gain).connect(ctx.destination); source.start();
        ambientNodes.push(source,filter,gain);
      }
      if (fire) {
        crackleTimer = setInterval(() => {
          if (!soundOn || ctx.state !== "running") return;
          const source = ctx.createBufferSource(), filter = ctx.createBiquadFilter(), gain = ctx.createGain();
          source.buffer = noiseBuffer(.05); filter.type = "bandpass"; filter.frequency.value = 650 + Math.random()*1900;
          const now = ctx.currentTime;
          gain.gain.setValueAtTime(.001,now);
          gain.gain.exponentialRampToValueAtTime(.025 + Math.random()*.06,now+.004);
          gain.gain.exponentialRampToValueAtTime(.001,now+.045);
          source.connect(filter).connect(gain).connect(ctx.destination); source.start();
          source.onended = () => { source.disconnect(); filter.disconnect(); gain.disconnect(); };
        }, 170 + Math.random()*300);
      }
    } catch { status("Suoni ambiente non disponibili in questo browser."); }
  }
  function setSound(on) {
    soundOn = on;
    el("relaxSound").setAttribute("aria-pressed", String(on));
    el("relaxSound").textContent = on ? "♧ Suoni attivi" : "♧ Suoni ambiente";
    if (on) startAmbient(); else stopAmbient();
  }
  el("relaxSound").onclick = () => setSound(!soundOn);
  atmosphereSelect.onchange = () => { atmosphere = atmosphereSelect.value; applyAtmosphere(); };
  applyAtmosphere(); applyFire();

  let immersive = false;
  function setImmersive(on) {
    immersive = on;
    document.body.classList.toggle("relax-immersive", on);
    el("relaxImmerse").setAttribute("aria-pressed", String(on));
    el("relaxImmerse").textContent = on ? "← Esci dal relax" : "⛶ Accomodati";
    if (on) studio.scrollIntoView({block:"center",behavior:"smooth"});
  }
  el("relaxImmerse").onclick = () => {
    setImmersive(!immersive);
    if (immersive) document.getElementById("wingRight").requestFullscreen?.().catch(() => {});
    else if (document.fullscreenElement === document.getElementById("wingRight")) document.exitFullscreen().catch(() => {});
  };
  document.addEventListener("fullscreenchange", () => {
    if (!document.fullscreenElement && immersive) setImmersive(false);
  });
  document.addEventListener("keydown", e => { if (e.key === "Escape" && immersive) setImmersive(false); });

  let slideshowTimer, slideIndex = 0, slideImage, collectionSlides = [];
  function showSlide() {
    const images = Array.from(document.querySelectorAll(".gallery-frame .slot-img"))
      .filter(img => img.getAttribute("src") && !img.classList.contains("hidden"))
      .map(img => img.src).concat(collectionSlides);
    const frame = document.querySelector('.gallery-frame[data-photo-slot="right_main"] .frame-mat');
    if (!images.length || !frame) { status("Aggiungi foto alla galleria per avviare la sequenza."); setSlides(false); return; }
    if (!slideImage) {
      slideImage = document.createElement("img");
      slideImage.className = "relax-slide-overlay";
      slideImage.alt = "Foto della galleria";
      frame.appendChild(slideImage);
    }
    slideImage.src = images[slideIndex++ % images.length];
  }
  function setSlides(on) {
    clearInterval(slideshowTimer);
    slideshowTimer = null;
    if (!on) { slideImage?.remove(); slideImage = null; }
    el("relaxSlideshow").setAttribute("aria-pressed", String(on));
    el("relaxSlideshow").textContent = on ? "■ Ferma proiezione" : "▣ Foto in sequenza";
    if (on) {
      slideIndex = 0; showSlide();
      if (slideImage) {
        slideshowTimer = setInterval(showSlide, 10000);
        status("Proiezione attiva · una foto ogni 10 secondi.");
      }
    }
  }
  el("relaxSlideshow").onclick = async () => {
    if (slideshowTimer) { setSlides(false); status("Proiezione fermata."); return; }
    try {
      const response = await fetch("/api/photos");
      if (!response.ok) throw new Error();
      collectionSlides = ((await response.json()).photos || []).map(p => "/api/photos/" + p.id);
    } catch { status("Impossibile caricare la raccolta Foto."); return; }
    if (document.body.dataset.view === "destra") setSlides(true);
  };
  new MutationObserver(() => {
    if (document.body.dataset.view !== "destra") {
      if (immersive) setImmersive(false);
      if (soundOn) setSound(false);
      if (!audio.paused) audio.pause();
      if (slideshowTimer) setSlides(false);
    }
  }).observe(document.body, { attributes:true, attributeFilter:["data-view"] });
})();
