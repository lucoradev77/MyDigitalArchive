/* MyDigitalArchive — Interactive First-Person Archive Room */
(() => {
  "use strict";

  const state = {
    view: "room",
    deskHidden: false,
    lampOn: true,
    cabinetOpen: false,
    binders: [],
    tools: [],
    reminders: [],
    todos: [],
    todoFilter: "all",
    calYear: new Date().getFullYear(),
    calMonth: new Date().getMonth(),
    calSelectedDate: "",
    ocrDocs: [],
    stats: {},
    ocrStatus: {},
    deskPhotoUrl: "",
    wallPhotos: {},
    pendingPhotoSlot: "",
    timerSeconds: 25 * 60,
    timerRunning: false,
    timerInterval: null,
    currentBinder: null,
    currentSubpath: "",
    currentItems: [],
    currentPreview: null,
    lastOcrMeta: null,
    binderPollTimer: null,
    lastBinderSig: "",
  };

  const $ = (id) => document.getElementById(id);
  function readActivity() {
    try { return JSON.parse(localStorage.getItem("archive_activity") || "[]"); } catch { return []; }
  }
  function recordActivity(type, id, label) {
    try {
      const items = readActivity().filter(x => !(x.type === type && String(x.id) === String(id)));
      items.unshift({type,id,label,at:Date.now()});
      localStorage.setItem("archive_activity", JSON.stringify(items.slice(0,50)));
    } catch {}
  }
  window.archiveRecordActivity = recordActivity;

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function toast(message, isError = false) {
    const container = $("toastContainer");
    const el = document.createElement("div");
    el.className = "toast" + (isError ? " error" : "");
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = "0";
      el.style.transition = "opacity 0.25s";
      setTimeout(() => el.remove(), 260);
    }, 3200);
  }

  async function api(url, options = {}) {
    const opts = { ...options };
    if (opts.body && !(opts.body instanceof FormData) && typeof opts.body !== "string") {
      opts.headers = { "Content-Type": "application/json", ...(opts.headers || {}) };
      opts.body = JSON.stringify(opts.body);
    }
    const res = await fetch(url, opts);
    if (!res.ok) {
      let msg = `Errore HTTP ${res.status}`;
      try {
        const err = await res.json();
        if (err.error) msg = err.error;
      } catch (_) {}
      throw new Error(msg);
    }
    const ct = res.headers.get("content-type") || "";
    return ct.includes("application/json") ? res.json() : res;
  }

  function openModal(id) {
    $(id).classList.remove("hidden");
  }

  function closeModal(id) {
    $(id).classList.add("hidden");
    if (id === "binderModal") stopBinderAutoRefresh();
  }

  function closeAllModals() {
    document.querySelectorAll(".modal-backdrop").forEach((el) => el.classList.add("hidden"));
    stopBinderAutoRefresh();
  }

  function applyTheme(theme) {
    const allowed = ["studio", "chiaro", "notte", "smeraldo"];
    const next = allowed.includes(theme) ? theme : "studio";
    document.body.dataset.theme = next;
    try { localStorage.setItem("archivio_theme", next); } catch (_) {}
    document.querySelectorAll(".theme-dot").forEach((dot) => {
      dot.classList.toggle("active", dot.dataset.themeSet === next);
      dot.setAttribute("aria-pressed", String(dot.dataset.themeSet === next));
    });
  }

  window.archiveApplyTheme = applyTheme;

  function toggleFullscreen() {
    if (window.pywebview?.api?.toggle_fullscreen) {
      window.pywebview.api.toggle_fullscreen().then(active => {
        $("btnToggleFullscreen").title = active ? "Esci da schermo intero (F11)" : "Schermo intero (F11)";
      }).catch(() => toast("Impossibile cambiare modalità schermo.", true));
      return;
    }
    if (!document.fullscreenElement) {
      if (!document.documentElement.requestFullscreen) { toast("Schermo intero non disponibile.", true); return; }
      document.documentElement.requestFullscreen().catch(() => toast("Schermo intero non disponibile.", true));
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  }

  function startBinderAutoRefresh() {
    stopBinderAutoRefresh();
    state.binderPollTimer = setInterval(async () => {
      if (!state.currentBinder || $("binderModal").classList.contains("hidden")) {
        stopBinderAutoRefresh();
        return;
      }
      if (!state.currentBinder.path) return;
      try {
        const sort = $("binderSortSelect").value || "name";
        const data = await api(
          `/api/binders/${state.currentBinder.id}/files?subpath=${encodeURIComponent(state.currentSubpath)}&sort=${encodeURIComponent(sort)}`
        );
        const items = data.items || [];
        const sig = items.map((i) => `${i.subpath}|${i.size}|${i.modified}`).join(";");
        if (sig !== state.lastBinderSig) {
          state.lastBinderSig = sig;
          state.currentItems = items;
          renderBinderFileList();
          loadBootstrap();
        }
      } catch (_) {}
    }, 4000);
  }

  function stopBinderAutoRefresh() {
    if (state.binderPollTimer) {
      clearInterval(state.binderPollTimer);
      state.binderPollTimer = null;
    }
  }

  function zoneLabel(zone) {
    if (zone === "archivio") return "Solo Archivio globale";
    if (zone === "scrivania") return "Scrivania · In corso";
    if (zone === "mobile") return "Mobile · In evidenza";
    return "Scaffale";
  }

  function locLabel(type, provider) {
    if (type === "network") return "Rete";
    if (type === "cloud") return provider ? `Cloud · ${provider}` : "Cloud";
    return "Locale";
  }

  // ==================== ROOM CAMERA & PARALLAX ====================
  let deskWasReduced = false;
  function updateDeskModeSwitch() {
    const button = $("deskModeSwitch");
    if (!button) return;
    const mode = state.deskHidden ? "hidden" : state.view === "scrivania" ? "expanded" : "compact";
    const labels = {compact:"Compatta", expanded:"Espansa", hidden:"Nascosta"};
    const next = {compact:"Espandi la scrivania", expanded:"Nascondi la scrivania", hidden:"Mostra la scrivania compatta"};
    button.dataset.mode = mode;
    button.querySelector(".desk-mode-label").textContent = labels[mode];
    const left = $("deskModeLeft");
    const right = $("deskModeRight");
    if (left && right) {
      left.textContent = mode === "expanded" ? "↓" : "↑";
      left.title = mode === "expanded" ? "Riduci scrivania" : mode === "hidden" ? "Mostra scrivania" : deskWasReduced ? "Nascondi scrivania" : "Espandi scrivania";
      if (mode === "compact" && deskWasReduced) left.textContent = "↓";
      left.setAttribute("aria-label", left.title);
      right.title = "Nascondi scrivania";
      right.setAttribute("aria-label", right.title);
    }
  }

  function setDeskHidden(hidden) {
    state.deskHidden = Boolean(hidden);
    document.body.dataset.deskHidden = state.deskHidden ? "true" : "false";
    updateDeskModeSwitch();
  }

  function setView(view) {
    const activityViews = {lettura:"Lettura", lavagna:"Lavagna", foto:"Foto", sinistra:"Agenda", collegamenti:"Collegamenti", destra:"Relax", scrivania:"Scrivania"};
    if (activityViews[view] && state.view !== view) recordActivity("view", view, activityViews[view]);
    $("mdEditorRoom").hidden = view !== "mdeditor";
    if (view === "mdeditor") window.dispatchEvent(new Event("md-editor-open"));
    $("archiveRoom").hidden = view !== "archivio";
    $("connectionsRoom").hidden = view !== "collegamenti";
    if (view === "collegamenti") window.dispatchEvent(new Event("connections-open"));
    document.getElementById("photoRoom").hidden = view !== "foto";
    if (view === "foto") window.dispatchEvent(new Event("photo-room-open"));
    document.getElementById("readingRoom").hidden = view !== "lettura";
    document.getElementById("boardRoom").hidden = view !== "lavagna";
    if (view === "lettura") loadBooks();
    if (view === "lavagna" && !$("boardFrame").src) $("boardFrame").src = "/static/board/index.html";
    state.view = view;
    document.body.dataset.view = view;
    const leftNav = $("btnGoLeft");
    const returning = view === "destra";
    leftNav.querySelector(".wing-nav-label").textContent = returning ? "Ritorna" : "Collegamenti";
    leftNav.title = returning ? "Ritorna alla stanza" : "Apri Collegamenti (←)";
    leftNav.setAttribute("aria-label", leftNav.title);
    if (view === "archivio") renderArchive();
    document.querySelectorAll(".hud-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.viewTarget === view);
    });
    if (view === "scaffale" || view === "mobile") {
      setDeskHidden(true);
    } else if (view === "room" || view === "scrivania") {
      setDeskHidden(false);
    }
    if (view === "mobile" && !state.cabinetOpen) {
      setCabinetOpen(true);
    }
    if (view === "sinistra") {
      renderCalendar();
      renderTodoList();
    }
  }

  window.addEventListener("message", event => {
    if (event.origin !== location.origin || event.source !== $("boardFrame").contentWindow) return;
    if (event.data?.type === "archive-open-search") { openHomeModal(); return; }
    if (event.data?.type === "archive-board-activity") {
      recordActivity("board", event.data.id, event.data.label);
      return;
    }
    if (event.data?.type === "archive-board-navigation" && ["room", "destra", "lettura"].includes(event.data.view)) {
      setView(event.data.view);
    }
  });

  // ==================== DYNAMIC WINDOW SKY BY TIME OF DAY ====================
  function updateWindowSky() {
    const now = new Date();
    const h = now.getHours();
    let timeKey = "giorno";
    let label = "Giorno";
    if (h >= 5 && h < 8) {
      timeKey = "alba";
      label = "Alba";
    } else if (h >= 8 && h < 12) {
      timeKey = "mattina";
      label = "Mattina di sole";
    } else if (h >= 12 && h < 16) {
      timeKey = "giorno";
      label = "Mezzogiorno soleggiato";
    } else if (h >= 16 && h < 19) {
      timeKey = "pomeriggio";
      label = "Tardo pomeriggio";
    } else if (h >= 19 && h < 21) {
      timeKey = "tramonto";
      label = "Tramonto";
    } else {
      timeKey = "notte";
      label = "Notte";
    }
    document.body.dataset.time = timeKey;
    const win = $("studioWindow");
    if (win) {
      const hh = String(now.getHours()).padStart(2, "0");
      const mm = String(now.getMinutes()).padStart(2, "0");
      win.title = `${label} (${hh}:${mm})`;
    }
  }

  function updateDeskClock() {
    const now = new Date();
    const s = now.getSeconds();
    const m = now.getMinutes();
    const h = now.getHours() % 12;

    const secAngle = s * 6;
    const minAngle = m * 6 + s * 0.1;
    const hourAngle = h * 30 + m * 0.5;

    const hHand = $("clockHourHand");
    const mHand = $("clockMinHand");
    const sHand = $("clockSecHand");
    if (hHand) hHand.setAttribute("transform", `rotate(${hourAngle} 60 60)`);
    if (mHand) mHand.setAttribute("transform", `rotate(${minAngle} 60 60)`);
    if (sHand) sHand.setAttribute("transform", `rotate(${secAngle} 60 60)`);

    const dig = $("clockDigitalTime");
    if (dig) dig.textContent = `${pad2(now.getHours())}:${pad2(m)}:${pad2(s)}`;
    const dateEl = $("clockDigitalDate");
    if (dateEl) {
      dateEl.textContent = now.toLocaleDateString("it-IT", {
        weekday: "short",
        day: "numeric",
        month: "short",
      });
    }
  }

  function setCabinetOpen(open) {
    state.cabinetOpen = Boolean(open);
    $("cabinetBody").classList.toggle("open", state.cabinetOpen);
    $("btnToggleCabinet").textContent = state.cabinetOpen ? "Chiudi ante" : "Apri ante";
  }

  function initParallax() {
    const stage = $("roomStage");
    let targetX = 0;
    let targetY = 0;
    let curX = 0;
    let curY = 0;

    window.addEventListener("mousemove", (e) => {
      if (e.target.closest?.("#wallDeadlineCalendar, #roomLightSwitch, .cabinet-body, .wall-artwork, .artwork-screen-controls, .shelf-timer-clock, .scene-hit-target")) {
        targetX = curX;
        targetY = curY;
        return;
      }
      const hasModal = Array.from(document.querySelectorAll(".modal-backdrop")).some(
        (m) => !m.classList.contains("hidden")
      );
      if (hasModal || state.view !== "room") {
        targetX = 0;
        targetY = 0;
        return;
      }
      const nx = e.clientX / window.innerWidth - 0.5;
      const ny = e.clientY / window.innerHeight - 0.5;
      targetY = nx * 4.5;
      targetX = -ny * 3.0;
    });

    function tick() {
      curX += (targetX - curX) * 0.08;
      curY += (targetY - curY) * 0.08;
      stage.style.setProperty("--px", `${curX.toFixed(2)}deg`);
      stage.style.setProperty("--py", `${curY.toFixed(2)}deg`);
      requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  }

  // ==================== AMBIENT DUST MOTES ====================
  function initDustCanvas() {
    const canvas = $("dustCanvas");
    const ctx = canvas.getContext("2d");
    let w = (canvas.width = window.innerWidth);
    let h = (canvas.height = window.innerHeight);

    const motes = Array.from({ length: 42 }, () => ({
      x: Math.random() * w,
      y: Math.random() * h,
      r: 0.7 + Math.random() * 1.9,
      vx: (Math.random() - 0.35) * 0.22,
      vy: -0.08 - Math.random() * 0.2,
      a: 0.14 + Math.random() * 0.34,
    }));

    window.addEventListener("resize", () => {
      w = canvas.width = window.innerWidth;
      h = canvas.height = window.innerHeight;
    });

    function draw() {
      ctx.clearRect(0, 0, w, h);
      for (const m of motes) {
        m.x += m.vx;
        m.y += m.vy;
        if (m.y < -10) m.y = h + 10;
        if (m.x > w + 10) m.x = -10;
        if (m.x < -10) m.x = w + 10;
        ctx.beginPath();
        ctx.fillStyle = `rgba(255, 224, 155, ${m.a})`;
        ctx.arc(m.x, m.y, m.r, 0, Math.PI * 2);
        ctx.fill();
      }
      requestAnimationFrame(draw);
    }
    requestAnimationFrame(draw);
  }

  // ==================== RENDERING THE ROOM ====================
  async function loadBootstrap() {
    try {
      const data = await api("/api/bootstrap");
      state.binders = data.binders || [];
      state.tools = data.tools || [];
      state.reminders = data.reminders || [];
      state.todos = data.todos || [];
      state.ocrDocs = data.ocr_docs || [];
      state.stats = data.stats || {};
      state.ocrStatus = data.ocr_status || {};
      state.wallPhotos = data.wall_photos || {};
      state.deskPhotoUrl = data.desk_photo_url || state.wallPhotos.desk || "";
      renderAll();
    } catch (err) {
      toast("Errore caricamento archivio: " + err.message, true);
    }
  }

  function createSpineElement(binder) {
    const btn = document.createElement("button");
    btn.className = "binder-spine";
    btn.dataset.binderId = String(binder.id);
    if (["scaffale", "mobile"].includes(binder.zone)) {
      btn.draggable = true;
      btn.addEventListener("dragstart", event => {
        event.dataTransfer.setData("text/plain", String(binder.id));
        event.dataTransfer.effectAllowed = "move";
        btn.classList.add("spine-dragging");
      });
      btn.addEventListener("dragend", () => {
        btn.classList.remove("spine-dragging");
        document.querySelectorAll(".shelf-drop-active").forEach(row => row.classList.remove("shelf-drop-active"));
      });
    }
    btn.style.setProperty("--binder-color", binder.color || "#7b3f2a");
    btn.setAttribute("aria-label", binder.name);
    const showTitle = () => {
      let tip = document.getElementById("spineTooltip");
      if (!tip) {
        tip = document.createElement("div");
        tip.id = "spineTooltip";
        tip.className = "spine-tooltip";
        tip.setAttribute("aria-hidden", "true");
        document.body.appendChild(tip);
      }
      tip.textContent = binder.name;
      const rect = btn.getBoundingClientRect();
      tip.hidden = false;
      tip.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - tip.offsetWidth - 8)) + "px";
      tip.style.top = Math.max(8, rect.top - tip.offsetHeight - 8) + "px";
    };
    const hideTitle = () => {
      const tip = document.getElementById("spineTooltip");
      if (tip) tip.hidden = true;
    };
    btn.addEventListener("mouseenter", showTitle);
    btn.addEventListener("mouseleave", hideTitle);
    btn.addEventListener("focus", showTitle);
    btn.addEventListener("blur", hideTitle);
    const tag = binder.label || (binder.location_type === "cloud" ? "CLOUD" : binder.location_type === "network" ? "RETE" : "DOC");
    btn.innerHTML = `
      <span class="spine-label-box">${escapeHtml(tag)}</span>
      <span class="spine-title">${escapeHtml(binder.name)}</span>
      <span class="spine-hole"></span>
    `;
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      hideTitle();
      if (state.view === "room" && ["scaffale", "mobile"].includes(binder.zone)) {
        setView(binder.zone);
      } else {
        openBinderModal(binder);
      }
    });
    return btn;
  }

  async function moveArchiveBinder(id, zone) {
    const binder = state.binders.find(b => String(b.id) === String(id));
    if (!binder || binder.zone === zone || !["scrivania", "mobile", "scaffale", "archivio"].includes(zone)) return;
    try {
      await api(`/api/binders/${binder.id}`, {method: "PUT", body: {zone}});
      await loadBootstrap();
      toast(zone === "archivio" ? "Faldone spostato nell’Archivio globale." : "Posizione del faldone aggiornata.");
    } catch (err) {
      toast(err.message, true);
    }
  }

  function renderArchive() {
    const cabinet = $("archiveCabinet");
    const query = $("archiveSearch").value.trim().toLocaleLowerCase("it");
    const type = $("archiveType").value;
    const zone = $("archiveZone").value;
    const sort = $("archiveSort").value;
    const matches = state.binders
      .filter(b => (!zone || b.zone === zone) && (!type || b.location_type === type) &&
        [b.name, b.label, b.description].some(v => String(v || "").toLocaleLowerCase("it").includes(query)))
      .sort((a, b) => {
        if (sort.startsWith("updated-")) {
          const dateOrder = String(a.updated_at || "").localeCompare(String(b.updated_at || ""));
          return (sort === "updated-desc" ? -dateOrder : dateOrder) || a.name.localeCompare(b.name, "it");
        }
        return (sort === "name-desc" ? -1 : 1) * a.name.localeCompare(b.name, "it");
      });
    cabinet.replaceChildren();
    $("archiveCount").textContent = `${matches.length} di ${state.binders.length} faldoni`;
    matches.forEach(b => {
      const card = document.createElement("article");
      card.className = "archive-folder";
      card.style.setProperty("--folder-color", b.color || "#805039");
      const open = document.createElement("button");
      open.className = "archive-folder-open";
      open.textContent = b.name;
      open.title = "Apri " + b.name;
      open.onclick = () => openBinderModal(b);
      const meta = document.createElement("small");
      meta.textContent = [{scrivania:"Scrivania", mobile:"Mobile", scaffale:"Scaffale", archivio:"Solo Archivio globale"}[b.zone], b.label, locLabel(b.location_type, b.cloud_provider)].filter(Boolean).join(" · ");
      const modified = document.createElement("small");
      modified.textContent = "Modificato: " + (b.updated_at ? new Date(b.updated_at.replace(" ", "T")).toLocaleString("it-IT", {dateStyle:"short", timeStyle:"short"}) : "Data non disponibile");
      const destination = document.createElement("select");
      destination.setAttribute("aria-label", "Sposta " + b.name);
      destination.innerHTML = '<option value="">Sposta in…</option><option value="scrivania">Scrivania</option><option value="mobile">Mobile</option><option value="scaffale">Scaffale</option><option value="archivio">Solo Archivio globale</option>';
      destination.querySelector(`option[value="${b.zone}"]`)?.remove();
      destination.onchange = () => moveArchiveBinder(b.id, destination.value);
      const remove = document.createElement("button");
      remove.className = "archive-remove";
      remove.textContent = "Elimina";
      remove.onclick = () => showDeleteBinder(b);
      card.append(open, meta, modified, destination, remove);
      cabinet.append(card);
    });
    if (!matches.length) cabinet.textContent = "Nessun faldone corrispondente.";
  }

  function addDecoBooks(container, seedCount = 3) {
    const colors = ["#3b2c25", "#2c3d35", "#353949", "#4f3328", "#473b2c"];
    for (let i = 0; i < seedCount; i++) {
      const d = document.createElement("div");
      d.className = "deco-book";
      d.style.setProperty("--bk", colors[(i + seedCount) % colors.length]);
      d.style.height = `${62 + ((i * 17) % 24)}%`;
      container.appendChild(d);
    }
  }

  function renderDeadlineCalendar() {
    const now = new Date();
    const dateKey = d => d.getFullYear() + "-" + pad2(d.getMonth()+1) + "-" + pad2(d.getDate());
    const today = dateKey(now);
    const limit = dateKey(new Date(now.getFullYear(), now.getMonth(), now.getDate()+3));
    const open = state.todos.filter(t => !t.done && t.due_date);
    const urgent = open.filter(t => t.due_date <= today).length;
    const soon = open.filter(t => t.due_date > today && t.due_date <= limit).length;
    const calendar = $("wallDeadlineCalendar");
    calendar.dataset.status = urgent ? "red" : soon ? "orange" : "green";
    $("deadlineMonth").textContent = now.toLocaleDateString("it-IT", {month:"short", weekday:"short"});
    $("deadlineDay").textContent = now.getDate();
    const label = urgent ? urgent + " scadute / oggi" : soon ? soon + " entro 3 giorni" : "Nessuna in arrivo";
    $("deadlineLabel").textContent = label;
    calendar.title = "To-Do · " + label + " · Apri Agenda";
  }

  let cabinetShelfCount = 1;
  try { cabinetShelfCount = localStorage.getItem("archive_cabinet_shelves") === "2" ? 2 : 1; } catch {}

  function shelfLayout(zone, count) {
    const rows = Array.from({length: count}, () => []);
    const binders = state.binders.filter(b => b.zone === zone);
    const remaining = new Map(binders.map(b => [String(b.id), b]));
    let saved = [];
    try { saved = JSON.parse(localStorage.getItem("archive_shelf_layout_" + zone) || "[]"); } catch {}
    if (Array.isArray(saved)) saved.forEach((ids, index) => {
      if (!Array.isArray(ids)) return;
      ids.forEach(id => {
        const binder = remaining.get(String(id));
        if (!binder) return;
        rows[index % count].push(binder);
        remaining.delete(String(id));
      });
    });
    let index = 0;
    for (const binder of remaining.values()) rows[index++ % count].push(binder);
    return rows;
  }

  function moveOnShelf(zone, id, row, position) {
    const count = zone === "mobile" ? cabinetShelfCount : 3;
    const layout = shelfLayout(zone, count);
    const binder = layout.flat().find(b => String(b.id) === String(id));
    if (!binder || row < 0 || row >= count) return;
    layout.forEach(items => {
      const index = items.findIndex(b => String(b.id) === String(id));
      if (index >= 0) items.splice(index, 1);
    });
    layout[row].splice(Math.max(0, Math.min(position, layout[row].length)), 0, binder);
    try {
      localStorage.setItem("archive_shelf_layout_" + zone, JSON.stringify(layout.map(items => items.map(b => b.id))));
    } catch { toast("Impossibile memorizzare la posizione.", true); return; }
    renderAll();
  }

  function bindShelfDrops() {
    const groups = [
      ["scaffale", ["shelfRow1", "shelfRow2", "shelfRow3"]],
      ["mobile", ["cabinetBindersRow", "cabinetBindersRow2"]]
    ];
    for (const [zone, ids] of groups) ids.forEach((id, row) => {
      const element = $(id);
      element.addEventListener("dragover", event => {
        if (state.view !== zone) return;
        event.preventDefault();
        element.classList.add("shelf-drop-active");
      });
      element.addEventListener("dragleave", event => {
        if (!element.contains(event.relatedTarget)) element.classList.remove("shelf-drop-active");
      });
      element.addEventListener("drop", event => {
        element.classList.remove("shelf-drop-active");
        if (state.view !== zone) return;
        event.preventDefault();
        const id = event.dataTransfer.getData("text/plain");
        const spines = Array.from(element.querySelectorAll(".binder-spine")).filter(el => el.dataset.binderId !== id);
        const index = spines.findIndex(el => {
          const rect = el.getBoundingClientRect();
          return event.clientX < rect.left + rect.width / 2;
        });
        moveOnShelf(zone, id, row, index < 0 ? spines.length : index);
      });
    });
  }

  function chooseBinderPosition(binder) {
    const zone = binder.zone;
    if (!["mobile", "scaffale"].includes(zone)) return;
    const layout = shelfLayout(zone, zone === "mobile" ? cabinetShelfCount : 3);
    const dialog = document.createElement("dialog");
    dialog.className = "shelf-position-dialog";
    dialog.innerHTML = '<form><h3>Posizione del faldone</h3><label>Mensola <select name="row"></select></label><label>Posizione <select name="position"></select></label><div><button type="button" class="btn small">Annulla</button> <button class="btn small primary">Sposta</button></div></form>';
    const form = dialog.querySelector("form");
    const rowSelect = form.elements.row;
    const position = form.elements.position;
    layout.forEach((items, index) => rowSelect.add(new Option("Mensola " + (index + 1), index)));
    const current = layout.findIndex(items => items.some(b => b.id === binder.id));
    rowSelect.value = String(Math.max(0, current));
    function updatePositions() {
      const items = layout[Number(rowSelect.value)].filter(b => b.id !== binder.id);
      position.replaceChildren();
      for (let i = 0; i <= items.length; i++) position.add(new Option(String(i + 1), i));
      if (Number(rowSelect.value) === current) position.value = String(layout[current].findIndex(b => b.id === binder.id));
    }
    rowSelect.addEventListener("change", updatePositions);
    updatePositions();
    form.querySelector('button[type="button"]').onclick = () => dialog.close();
    form.onsubmit = event => {
      event.preventDefault();
      moveOnShelf(zone, binder.id, Number(rowSelect.value), Number(position.value));
      dialog.close();
    };
    dialog.addEventListener("close", () => dialog.remove(), {once: true});
    document.body.appendChild(dialog);
    dialog.showModal();
  }

  function renderCabinetShelves() {
    const rows = [$("cabinetBindersRow"), $("cabinetBindersRow2")];
    $("cabinetShelfCount").value = String(cabinetShelfCount);
    $("cabinetMiddleShelf").hidden = cabinetShelfCount === 1;
    rows[1].hidden = cabinetShelfCount === 1;
    rows.forEach(row => row.replaceChildren());
    const binders = state.binders.filter(b => b.zone === "mobile");
    shelfLayout("mobile", cabinetShelfCount).forEach((items, index) =>
      items.forEach(binder => rows[index].appendChild(createSpineElement(binder))));
    rows.slice(0, cabinetShelfCount).forEach(row => {
      if (!row.children.length) {
        const empty = document.createElement("span");
        empty.className = "cabinet-empty";
        empty.textContent = "Nessun faldone";
        row.appendChild(empty);
      } else {
        addDecoBooks(row, 2);
      }
    });
  }

  function renderAll() {
    renderArchive();
    renderDeadlineCalendar();
    // HUD counts & wall board
    $("countScrivania").textContent = state.stats.scrivania ?? 0;
    $("countMobile").textContent = state.stats.mobile ?? 0;
    $("countScaffale").textContent = state.stats.scaffale ?? 0;
    $("notesBadgeText").textContent = `${state.stats.active_reminders ?? 0} attivi · ${state.stats.total_reminders ?? 0} tot`;
    $("ocrBadgeText").textContent = state.ocrStatus.ocr_ready ? "OCR ita+eng pronto" : "PDF / DOCX / Testo";
    renderDeskPhoto();
    renderWallGallery();
    renderCalendar();
    renderTodoList();

    // Scaffale (3 shelves)
    const shelfRows = [$("shelfRow1"), $("shelfRow2"), $("shelfRow3")];
    shelfRows.forEach((r) => (r.innerHTML = ""));
    shelfLayout("scaffale", 3).forEach((items, index) =>
      items.forEach(binder => shelfRows[index].appendChild(createSpineElement(binder))));
    shelfRows.forEach((r, idx) => addDecoBooks(r, Math.max(2, 5 - r.children.length - (idx % 2))));

    // Mobile con faldoni
    renderCabinetShelves();

    // Scrivania (active folder cards)
    const deskRow = $("deskBindersRow");
    deskRow.innerHTML = "";
    const deskBinders = state.binders.filter((b) => b.zone === "scrivania");
    deskBinders.forEach((b) => {
      const card = document.createElement("button");
      card.className = "desk-folder-card";
      card.style.setProperty("--binder-color", b.color || "#8b4528");
      card.dataset.tab = b.label || "IN CORSO";
      const meta = b.accessible
        ? b.item_count !== null
          ? `${b.item_count} elementi`
          : locLabel(b.location_type, b.cloud_provider)
        : "Percorso non raggiungibile";
      card.innerHTML = `
        <strong>${escapeHtml(b.name)}</strong>
        <small>${escapeHtml(locLabel(b.location_type, b.cloud_provider))} · ${escapeHtml(meta)}</small>
      `;
      card.addEventListener("click", () => openBinderModal(b));
      deskRow.appendChild(card);
    });
    const addDesk = document.createElement("button");
    addDesk.className = "desk-folder-card";
    addDesk.style.setProperty("--binder-color", "rgba(255,255,255,0.06)");
    addDesk.style.borderStyle = "dashed";
    addDesk.style.minWidth = "140px";
    addDesk.dataset.tab = "NUOVO";
    addDesk.innerHTML = `<strong>+ Nuova pratica</strong><small>Aggiungi alla scrivania</small>`;
    addDesk.addEventListener("click", () => openBinderForm(null, "scrivania"));
    deskRow.appendChild(addDesk);

    // Populate Desk upload target selector (prefer scrivania binders first, then any local/network binder)
    const uploadSel = $("deskUploadTarget");
    if (uploadSel) {
      const targetBinders = state.binders.filter((b) => b.path && b.accessible);
      targetBinders.sort((a, b) => (a.zone === "scrivania" ? 0 : 1) - (b.zone === "scrivania" ? 0 : 1));
      const prevVal = uploadSel.value;
      uploadSel.innerHTML = targetBinders.length
        ? targetBinders
            .map(
              (b) => `<option value="${b.id}">${escapeHtml(b.name)} (${escapeHtml(b.zone)})</option>`
            )
            .join("")
        : `<option value="">Crea prima un faldone con cartella locale</option>`;
      if (prevVal && targetBinders.some((b) => String(b.id) === prevVal)) {
        uploadSel.value = prevVal;
      }
    }

    // Dock Tools
    const dock = $("dockToolsRow");
    dock.innerHTML = "";
    state.tools.forEach((tool) => {
      const btn = document.createElement("button");
      btn.className = "dock-tool-btn";
      btn.style.setProperty("--tool-accent", tool.accent || "#c98a3b");
      btn.title = `${tool.description || tool.name}\n${tool.resolved_target || tool.target_path}`;
      btn.innerHTML = `
        <span class="dock-tool-dot"></span>
        <span class="dock-tool-text">
          <strong>${escapeHtml(tool.name)}</strong>
          <small>${escapeHtml(tool.subtitle || (tool.available ? "Pronto" : "Percorso mancante"))}</small>
        </span>
      `;
      btn.addEventListener("click", () => launchTool(tool.id, tool.name));
      dock.appendChild(btn);
    });
  }

  // ==================== OPEN RING-BINDER VIEWER ====================
  async function openBinderModal(binder, initialSubpath = "", previewSubpath = "") {
    recordActivity("binder", binder.id, binder.name);
    state.currentBinder = binder;
    state.currentSubpath = initialSubpath;
    state.currentPreview = null;

    $("binderModalSwatch").style.background = binder.color || "#8b4528";
    $("binderModalZone").textContent = zoneLabel(binder.zone);
    $("btnBinderPosition").hidden = !["mobile", "scaffale"].includes(binder.zone);
    $("btnArchiveCurrentBinder").hidden = binder.zone === "archivio";
    $("binderModalLocType").textContent = locLabel(binder.location_type, binder.cloud_provider);
    $("binderModalTitle").textContent = binder.name;
    $("binderModalDesc").textContent = binder.description || binder.path || binder.cloud_url || "";
    $("binderFilterInput").value = "";

    resetPreviewPane();
    openModal("binderModal");
    await loadBinderFiles(initialSubpath);
    startBinderAutoRefresh();
    if (previewSubpath) {
      await loadFilePreview(previewSubpath);
    }
  }

  function resetPreviewPane() {
    $("previewFileName").textContent = "Seleziona un documento";
    $("previewFileMeta").textContent = "Anteprima PDF, immagini, DOCX e testi";
    $("previewActions").classList.add("hidden");
    $("previewStage").innerHTML = `
      <div class="preview-empty">
        <svg viewBox="0 0 24 24" width="44" height="44" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h5"/></svg>
        <p>Clicca un file a sinistra per visualizzare l'anteprima qui.</p>
      </div>
    `;
  }

  async function loadBinderFiles(subpath = "") {
    if (!state.currentBinder) return;
    state.currentSubpath = subpath;
    const sort = $("binderSortSelect").value || "name";
    const list = $("binderFileList");
    list.innerHTML = `<div class="muted-hint" style="color:#5c4d3e;">Caricamento contenuto…</div>`;
    renderBreadcrumbs(subpath);

    try {
      const data = await api(
        `/api/binders/${state.currentBinder.id}/files?subpath=${encodeURIComponent(subpath)}&sort=${encodeURIComponent(sort)}`
      );
      if (data.cloud_only) {
        state.currentItems = [];
        const url = state.currentBinder.cloud_url;
        list.innerHTML = `
          <div class="preview-empty">
            <p><strong>Faldone Cloud online</strong></p>
            <p>${escapeHtml(state.currentBinder.cloud_provider || "Servizio cloud")} — ${url ? escapeHtml(url) : "nessun URL impostato"}</p>
            ${url ? `<button class="btn primary" id="btnOpenCloudDirect">Apri nel browser</button>` : ""}
          </div>`;
        const b = $("btnOpenCloudDirect");
        if (b) b.addEventListener("click", () => openBinderFolder());
        return;
      }
      state.currentItems = data.items || [];
      state.lastBinderSig = state.currentItems.map((i) => `${i.subpath}|${i.size}|${i.modified}`).join(";");
      renderBinderFileList();
    } catch (err) {
      state.currentItems = [];
      list.innerHTML = `<div class="preview-empty" style="color:#8c2d25;"><p>${escapeHtml(err.message)}</p><button class="btn small" id="btnFixPath">Modifica percorso</button></div>`;
      const fix = $("btnFixPath");
      if (fix) fix.addEventListener("click", () => openBinderForm(state.currentBinder));
    }
  }

  function renderWallGallery() {
    const artwork = document.querySelector(".wall-artwork");
    const artworkPhoto = $("wallArtworkPhoto");
    const artworkUrl = state.wallPhotos.artwork || "";
    artworkPhoto.classList.toggle("hidden", !artworkUrl);
    artwork.querySelector("svg").classList.toggle("hidden", Boolean(artworkUrl));
    $("resetArtwork").hidden = !artworkUrl;
    if (artworkUrl) artworkPhoto.src = artworkUrl;
    else artworkPhoto.removeAttribute("src");
    document.querySelectorAll(".gallery-frame[data-photo-slot]").forEach((frame) => {
      const slot = frame.dataset.photoSlot;
      const url = state.wallPhotos[slot] || "";
      const img = frame.querySelector(".slot-img");
      const placeholder = frame.querySelector(".slot-placeholder");
      const removeBtn = frame.querySelector(".frame-remove-btn");
      if (!img || !placeholder || !removeBtn) return;
      if (url) {
        img.src = url;
        img.classList.remove("hidden");
        placeholder.classList.add("hidden");
        removeBtn.classList.remove("hidden");
      } else {
        img.removeAttribute("src");
        img.classList.add("hidden");
        placeholder.classList.remove("hidden");
        removeBtn.classList.add("hidden");
      }
    });
  }

  // ==================== LEFT WING: CALENDAR, TO-DO & FOCUS TIMER ====================
  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  function renderCalendar() {
    const grid = $("calGrid");
    const title = $("calMonthTitle");
    if (!grid || !title) return;

    const year = state.calYear;
    const month = state.calMonth;
    const monthDate = new Date(year, month, 1);
    title.textContent = monthDate.toLocaleDateString("it-IT", { month: "long", year: "numeric" });

    const firstWeekday = (monthDate.getDay() + 6) % 7; // Mon=0 .. Sun=6
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const today = new Date();
    const todayStr = `${today.getFullYear()}-${pad2(today.getMonth() + 1)}-${pad2(today.getDate())}`;
    $("openPaperAgenda").dataset.day = state.calSelectedDate || todayStr;

    const todoDates = new Set(state.todos.filter((t) => !t.done && t.due_date).map((t) => t.due_date));
    const remDates = new Set(state.reminders.filter((r) => !r.done && r.due_date).map((r) => r.due_date));

    grid.innerHTML = "";
    for (let i = 0; i < firstWeekday; i++) {
      const empty = document.createElement("div");
      empty.className = "cal-day empty";
      grid.appendChild(empty);
    }

    for (let d = 1; d <= daysInMonth; d++) {
      const dateStr = `${year}-${pad2(month + 1)}-${pad2(d)}`;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "cal-day";
      if (dateStr === todayStr) btn.classList.add("today");
      if (dateStr === state.calSelectedDate) btn.classList.add("selected");
      btn.textContent = String(d);

      const hasTodo = todoDates.has(dateStr);
      const hasRem = remDates.has(dateStr);
      if (hasTodo || hasRem) {
        const dots = document.createElement("span");
        dots.className = "cal-dot-row";
        if (hasTodo) dots.innerHTML += `<i class="cal-dot" title="To-Do in scadenza"></i>`;
        if (hasRem) dots.innerHTML += `<i class="cal-dot rem" title="Promemoria in scadenza"></i>`;
        btn.appendChild(dots);
      }

      btn.addEventListener("click", () => {
        state.calSelectedDate = dateStr;
        const todoDateInput = $("todoDateInput");
        if (todoDateInput) todoDateInput.value = dateStr;
        renderCalendar();
      });
      grid.appendChild(btn);
    }

    renderCalendarDayDetail(state.calSelectedDate || todayStr);
  }

  function renderCalendarDayDetail(dateStr) {
    const box = $("calDayDetail");
    if (!box) return;
    const dayTodos = state.todos.filter((t) => t.due_date === dateStr);
    const dayRems = state.reminders.filter((r) => r.due_date === dateStr);
    const formatted = new Date(dateStr + "T12:00:00").toLocaleDateString("it-IT", {
      weekday: "short",
      day: "numeric",
      month: "long",
    });
    if (!dayTodos.length && !dayRems.length) {
      box.innerHTML = `<small><strong>${escapeHtml(formatted)}</strong> — Nessuna scadenza programmata.</small>`;
      return;
    }
    const items = [
      ...dayTodos.map((t) => `<div class="cal-detail-item"><span>${t.done ? "✓ " : "• "}${escapeHtml(t.text)}</span><small>To-Do</small></div>`),
      ...dayRems.map((r) => `<div class="cal-detail-item"><span>${r.done ? "✓ " : "★ "}${escapeHtml(r.title)}</span><small>Nota</small></div>`),
    ];
    box.innerHTML = `<small><strong>${escapeHtml(formatted)}</strong></small>${items.join("")}`;
  }

  function renderTodoList() {
    const list = $("todoList");
    const badge = $("todoCountBadge");
    if (!list) return;
    const openCount = state.todos.filter((t) => !t.done).length;
    if (badge) badge.textContent = `${openCount} da fare`;

    const items = state.todos.filter((t) => {
      if (state.todoFilter === "open") return !t.done;
      if (state.todoFilter === "done") return t.done;
      return true;
    });
    if (!items.length) {
      list.innerHTML = `<p class="muted-hint" style="padding:12px;">Nessuna attività in questa vista.</p>`;
      return;
    }
    list.innerHTML = items
      .map(
        (t) => `
      <div class="todo-item ${t.done ? "done" : ""}">
        <input type="checkbox" data-todo-toggle="${t.id}" ${t.done ? "checked" : ""} />
        <span class="todo-prio-dot ${escapeHtml(t.priority)}" title="Priorità ${escapeHtml(t.priority)}"></span>
        <div class="todo-main">
          <span class="todo-text">${escapeHtml(t.text)}</span>
          ${t.due_date ? `<small class="todo-date">Scade: ${escapeHtml(t.due_date)}</small>` : ""}
        </div>
        <button type="button" class="todo-del" data-todo-del="${t.id}" title="Elimina">✕</button>
      </div>`
      )
      .join("");

    list.querySelectorAll("[data-todo-toggle]").forEach((chk) => {
      chk.addEventListener("change", async () => {
        const id = Number(chk.dataset.todoToggle);
        try {
          await api(`/api/todos/${id}`, { method: "PUT", body: { done: chk.checked } });
          await loadBootstrap();
        } catch (err) {
          toast(err.message, true);
        }
      });
    });
    list.querySelectorAll("[data-todo-del]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = Number(btn.dataset.todoDel);
        try {
          await api(`/api/todos/${id}`, { method: "DELETE" });
          await loadBootstrap();
        } catch (err) {
          toast(err.message, true);
        }
      });
    });
  }

  function updateTimerDisplay() {
    const el = $("timerDisplay");
    if (!el) return;
    const m = Math.floor(state.timerSeconds / 60);
    const s = state.timerSeconds % 60;
    el.textContent = `${pad2(m)}:${pad2(s)}`;
  }

  function playTimerChime() {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(523.25, ctx.currentTime);
      osc.frequency.setValueAtTime(659.25, ctx.currentTime + 0.16);
      gain.gain.setValueAtTime(0.18, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.6);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.65);
    } catch (_) {}
  }

  function toggleTimer() {
    const btn = $("btnTimerToggle");
    if (state.timerRunning) {
      clearInterval(state.timerInterval);
      state.timerInterval = null;
      state.timerRunning = false;
      if (btn) btn.textContent = "Riprendi";
      return;
    }
    if (state.timerSeconds <= 0) state.timerSeconds = 25 * 60;
    state.timerRunning = true;
    if (btn) btn.textContent = "Pausa";
    state.timerInterval = setInterval(() => {
      state.timerSeconds -= 1;
      updateTimerDisplay();
      if (state.timerSeconds <= 0) {
        clearInterval(state.timerInterval);
        state.timerInterval = null;
        state.timerRunning = false;
        if (btn) btn.textContent = "Avvia";
        playTimerChime();
        toast("Timer Focus completato!");
      }
    }, 1000);
  }

  function resetTimer(minutes = 25, modeLabel = "Studio") {
    clearInterval(state.timerInterval);
    state.timerInterval = null;
    state.timerRunning = false;
    state.timerSeconds = minutes * 60;
    updateTimerDisplay();
    const btn = $("btnTimerToggle");
    if (btn) btn.textContent = "Avvia";
    const badge = $("timerModeBadge");
    if (badge) badge.textContent = modeLabel;
  }

  function renderDeskPhoto() {
    // Lo spazio del portafoto sulla scrivania ospita ora i taccuini.
  }

  function renderBreadcrumbs(subpath, activeFileName = "") {
    const bc = $("binderBreadcrumbs");
    if (!bc) return;
    bc.innerHTML = "";

    const addSep = () => {
      const sep = document.createElement("span");
      sep.className = "bc-sep";
      sep.textContent = "›";
      bc.appendChild(sep);
    };

    const roomBtn = document.createElement("button");
    roomBtn.type = "button";
    roomBtn.textContent = "Stanza";
    roomBtn.title = "Torna alla vista d'insieme della stanza";
    roomBtn.addEventListener("click", () => {
      closeModal("binderModal");
      setView("room");
    });
    bc.appendChild(roomBtn);

    if (!state.currentBinder) return;

    const zoneNames = {
      scrivania: "Scrivania",
      mobile: "Mobile Faldoni",
      scaffale: "Scaffale",
      archivio: "Archivio globale",
    };
    addSep();
    const zoneBtn = document.createElement("button");
    zoneBtn.type = "button";
    zoneBtn.textContent = zoneNames[state.currentBinder.zone] || state.currentBinder.zone;
    zoneBtn.title = `Vai a ${zoneBtn.textContent}`;
    zoneBtn.addEventListener("click", () => {
      closeModal("binderModal");
      setView(state.currentBinder.zone || "room");
    });
    bc.appendChild(zoneBtn);

    addSep();
    const binderBtn = document.createElement("button");
    binderBtn.type = "button";
    binderBtn.textContent = state.currentBinder.name;
    binderBtn.title = "Torna alla cartella principale del faldone";
    binderBtn.addEventListener("click", () => {
      state.currentPreview = null;
      resetPreviewPane();
      loadBinderFiles("");
    });
    bc.appendChild(binderBtn);

    const parts = (subpath || "").split("/").filter(Boolean);
    let acc = "";
    parts.forEach((part, idx) => {
      acc = acc ? `${acc}/${part}` : part;
      const target = acc;
      addSep();
      const isLastFolder = idx === parts.length - 1 && !activeFileName;
      if (isLastFolder) {
        const cur = document.createElement("span");
        cur.className = "bc-current";
        cur.textContent = part;
        bc.appendChild(cur);
      } else {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = part;
        b.addEventListener("click", () => {
          state.currentPreview = null;
          resetPreviewPane();
          loadBinderFiles(target);
        });
        bc.appendChild(b);
      }
    });

    if (activeFileName) {
      addSep();
      const fileEl = document.createElement("span");
      fileEl.className = "bc-current";
      fileEl.textContent = activeFileName;
      bc.appendChild(fileEl);
    }
  }

  function renderBinderFileList() {
    const list = $("binderFileList");
    const filter = ($("binderFilterInput").value || "").trim().toLowerCase();
    const items = filter
      ? state.currentItems.filter((it) => it.name.toLowerCase().includes(filter))
      : state.currentItems;

    if (items.length === 0) {
      list.innerHTML = `<div class="preview-empty"><p>${filter ? "Nessun file corrisponde al filtro." : "Questa cartella è vuota."}</p></div>`;
      return;
    }

    list.innerHTML = "";
    items.forEach((item) => {
      const wrap = document.createElement("div");
      wrap.className = "file-row-wrap" + (state.currentPreview?.subpath === item.subpath ? " active" : "");

      const btn = document.createElement("button");
      btn.className = "file-row";
      const badgeLabel = item.is_dir ? "DIR" : (item.ext.replace(".", "") || "FILE").slice(0, 4);
      btn.innerHTML = `
        <span class="file-badge ${escapeHtml(item.preview_type)}">${escapeHtml(badgeLabel)}</span>
        <span class="file-meta">
          <strong>${escapeHtml(item.name)}</strong>
          <small>${escapeHtml(item.size_label)} · ${escapeHtml(item.modified)}</small>
        </span>
      `;
      btn.addEventListener("click", () => {
        if (item.is_dir) {
          loadBinderFiles(item.subpath);
        } else {
          loadFilePreview(item.subpath);
        }
      });
      if (!item.is_dir) {
        btn.addEventListener("dblclick", (e) => {
          e.stopPropagation();
          openFileBySubpath(item.subpath, item.name);
        });
      }

      const actions = document.createElement("div");
      actions.className = "file-row-actions";

      const openBtn = document.createElement("button");
      openBtn.className = "row-action-btn";
      openBtn.title = item.is_dir ? "Apri cartella in Explorer" : "Apri file con programma predefinito";
      openBtn.textContent = "↗";
      openBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        openFileBySubpath(item.subpath, item.name);
      });

      const renameBtn = document.createElement("button");
      renameBtn.className = "row-action-btn";
      renameBtn.title = "Rinomina";
      renameBtn.textContent = "✎";
      renameBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        renameBinderItem(item);
      });

      const delBtn = document.createElement("button");
      delBtn.className = "row-action-btn danger";
      delBtn.title = "Elimina";
      delBtn.textContent = "🗑";
      delBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        deleteBinderItem(item);
      });

      actions.append(openBtn, renameBtn, delBtn);
      wrap.append(btn, actions);
      list.appendChild(wrap);
    });
  }

  async function openFileBySubpath(subpath, name = "") {
    if (!state.currentBinder) return;
    try {
      await api(`/api/binders/${state.currentBinder.id}/open-file`, {
        method: "POST",
        body: { subpath },
      });
      toast(`Apertura di ${name || subpath}…`);
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function renameBinderItem(item) {
    if (!state.currentBinder) return;
    const newName = prompt(`Nuovo nome per "${item.name}":`, item.name);
    if (!newName || newName.trim() === "" || newName.trim() === item.name) return;
    try {
      const res = await api(`/api/binders/${state.currentBinder.id}/rename-item`, {
        method: "POST",
        body: { subpath: item.subpath, new_name: newName.trim() },
      });
      toast(`Rinominato in "${res.new_name}"`);
      if (state.currentPreview?.subpath === item.subpath) {
        state.currentPreview.subpath = res.new_subpath;
        state.currentPreview.name = res.new_name;
        $("previewFileName").textContent = res.new_name;
      }
      await loadBinderFiles(state.currentSubpath);
      loadBootstrap();
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function deleteBinderItem(item) {
    if (!state.currentBinder) return;
    const kind = item.is_dir ? "la cartella (e tutto il suo contenuto)" : "il file";
    if (!confirm(`Vuoi eliminare definitivamente ${kind} "${item.name}"?`)) return;
    try {
      await api(`/api/binders/${state.currentBinder.id}/delete-item`, {
        method: "POST",
        body: { subpath: item.subpath },
      });
      toast(`Eliminato "${item.name}"`);
      if (state.currentPreview?.subpath === item.subpath) {
        state.currentPreview = null;
        resetPreviewPane();
      }
      await loadBinderFiles(state.currentSubpath);
      loadBootstrap();
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function loadFilePreview(subpath) {
    if (state.currentBinder) recordActivity("file", JSON.stringify([state.currentBinder.id, subpath]), subpath.split("/").pop());
    if (!state.currentBinder) return;
    const stage = $("previewStage");
    stage.innerHTML = `<div class="preview-empty"><p>Caricamento anteprima…</p></div>`;
    try {
      const data = await api(
        `/api/binders/${state.currentBinder.id}/file/preview?subpath=${encodeURIComponent(subpath)}`
      );
      state.currentPreview = data;
      renderBinderFileList();
      renderBreadcrumbs(state.currentSubpath, data.name);

      $("previewFileName").textContent = data.name;
      $("previewFileMeta").textContent = `${data.size_label} · Modificato ${data.modified}`;
      $("previewActions").classList.remove("hidden");
      const canOcr = ["pdf", "image", "docx", "text"].includes(data.preview_type);
      $("btnPreviewOcr").classList.toggle("hidden", !canOcr);

      if (data.preview_type === "pdf") {
        stage.innerHTML = `<iframe src="${escapeHtml(data.raw_url)}" title="${escapeHtml(data.name)}"></iframe>`;
      } else if (data.preview_type === "image") {
        stage.innerHTML = `<img class="preview-img" src="${escapeHtml(data.raw_url)}" alt="${escapeHtml(data.name)}" />`;
      } else if (data.preview_type === "text") {
        stage.innerHTML = `<pre class="preview-text">${escapeHtml(data.text || "")}</pre>`;
      } else if (data.preview_type === "docx") {
        const blocksHtml = (data.blocks || [])
          .map((b) => `<${b.type}>${escapeHtml(b.text)}</${b.type}>`)
          .join("");
        const tablesHtml = (data.tables || [])
          .map(
            (tbl) =>
              `<table>${tbl
                .map((row) => `<tr>${row.map((c) => `<td>${escapeHtml(c)}</td>`).join("")}</tr>`)
                .join("")}</table>`
          )
          .join("");
        stage.innerHTML = `<div class="preview-docx">${blocksHtml || "<p><em>Documento Word vuoto.</em></p>"}${tablesHtml}</div>`;
      } else if (data.preview_type === "audio") {
        stage.innerHTML = `<div class="preview-empty"><audio controls src="${escapeHtml(data.raw_url)}" style="width:90%;"></audio></div>`;
      } else if (data.preview_type === "video") {
        stage.innerHTML = `<video controls src="${escapeHtml(data.raw_url)}" style="max-width:100%;max-height:100%;margin:auto;"></video>`;
      } else {
        stage.innerHTML = `
          <div class="preview-empty">
            <p><strong>Anteprima integrata non disponibile per ${escapeHtml(data.ext || "questo formato")}</strong></p>
            <p>${escapeHtml(data.message || "Puoi aprirlo direttamente con il programma predefinito di Windows.")}</p>
            <button class="btn primary" id="btnFallbackOpen">Apri con programma predefinito</button>
          </div>`;
        $("btnFallbackOpen").addEventListener("click", () => openCurrentFileOs());
      }
    } catch (err) {
      stage.innerHTML = `<div class="preview-empty" style="color:#8c2d25;"><p>${escapeHtml(err.message)}</p></div>`;
    }
  }

  async function openBinderFolder() {
    if (!state.currentBinder) return;
    try {
      await api(`/api/binders/${state.currentBinder.id}/open-folder`, {
        method: "POST",
        body: { subpath: state.currentSubpath },
      });
      toast("Cartella / collegamento aperto.");
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function openCurrentFileOs() {
    if (!state.currentBinder || !state.currentPreview) return;
    try {
      await api(`/api/binders/${state.currentBinder.id}/open-file`, {
        method: "POST",
        body: { subpath: state.currentPreview.subpath },
      });
      toast(`Apertura di ${state.currentPreview.name}…`);
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function revealCurrentFile() {
    if (!state.currentBinder || !state.currentPreview) return;
    try {
      await api(`/api/binders/${state.currentBinder.id}/reveal-file`, {
        method: "POST",
        body: { subpath: state.currentPreview.subpath },
      });
    } catch (err) {
      toast(err.message, true);
    }
  }

  // ==================== BINDER CREATE / EDIT ====================
  function openBinderForm(binder = null, defaultZone = "scaffale") {
    $("binderFormTitle").textContent = binder ? "Modifica Faldone" : "Nuovo Faldone";
    $("bfId").value = binder?.id || "";
    $("bfName").value = binder?.name || "";
    $("bfLabel").value = binder?.label || "";
    $("bfZone").value = binder?.zone || defaultZone;
    $("bfLocType").value = binder?.location_type || "local";
    $("bfPath").value = binder?.path || "";
    $("bfCloudProvider").value = binder?.cloud_provider || "";
    $("bfCloudUrl").value = binder?.cloud_url || "";
    $("bfDesc").value = binder?.description || "";
    const color = binder?.color || "#8b4528";
    $("bfColor").value = color;
    document.querySelectorAll("#bfColorSwatches .swatch").forEach((sw) => {
      sw.classList.toggle("selected", sw.dataset.color === color);
    });
    openModal("binderFormModal");
  }

  async function submitBinderForm(e) {
    e.preventDefault();
    const id = $("bfId").value;
    const payload = {
      name: $("bfName").value.trim(),
      label: $("bfLabel").value.trim(),
      zone: $("bfZone").value,
      location_type: $("bfLocType").value,
      path: $("bfPath").value.trim(),
      cloud_provider: $("bfCloudProvider").value.trim(),
      cloud_url: $("bfCloudUrl").value.trim(),
      color: $("bfColor").value,
      description: $("bfDesc").value.trim(),
    };
    try {
      if (id) {
        const updated = await api(`/api/binders/${id}`, { method: "PUT", body: payload });
        toast("Faldone aggiornato.");
        if (state.currentBinder?.id === Number(id)) {
          state.currentBinder = updated;
          $("binderModalTitle").textContent = updated.name;
          $("binderModalZone").textContent = zoneLabel(updated.zone);
          $("binderModalLocType").textContent = locLabel(updated.location_type, updated.cloud_provider);
          $("binderModalDesc").textContent = updated.description || updated.path || updated.cloud_url || "";
          $("binderModalSwatch").style.background = updated.color;
          loadBinderFiles("");
        }
      } else {
        await api("/api/binders", { method: "POST", body: payload });
        toast("Faldone aggiunto alla stanza!");
      }
      closeModal("binderFormModal");
      await loadBootstrap();
    } catch (err) {
      toast(err.message, true);
    }
  }

  let deletingBinder = null;
  async function showDeleteBinder(binder) {
    const dialog = $("deleteBinderDialog");
    deletingBinder = binder;
    $("deleteBinderName").textContent = binder.name;
    $("deleteRelated").checked = false;
    $("deleteFiles").checked = false;
    $("deleteFiles").disabled = true;
    $("deleteConfirmName").value = "";
    $("deleteNameWrap").hidden = true;
    $("deleteBinderError").textContent = "";
    $("deleteRelatedCount").textContent = "Caricamento dati associati…";
    $("deleteFolderInfo").textContent = "Verifica cartella…";
    $("confirmDeleteBinder").disabled = true;
    if (!dialog.open) dialog.showModal();
    try {
      const info = await api(`/api/binders/${binder.id}/delete-info`);
      if (deletingBinder !== binder || !dialog.open) return;
      $("deleteRelatedCount").textContent = `${info.reminders} promemoria · ${info.ocr} testi OCR. Senza selezione resteranno nel database, scollegati dal faldone.`;
      $("deleteFiles").disabled = !info.folder;
      $("deleteFolderInfo").textContent = info.folder
        ? `Cartella: ${info.folder}. La cancellazione è definitiva e può propagarsi ai servizi di sincronizzazione.`
        : info.physical_unavailable;
      $("confirmDeleteBinder").disabled = false;
    } catch (err) {
      if (deletingBinder === binder) $("deleteBinderError").textContent = err.message;
    }
  }

  function deleteCurrentBinder() {
    if (state.currentBinder) showDeleteBinder(state.currentBinder);
  }

  async function confirmBinderDeletion(event) {
    event.preventDefault();
    const binder = deletingBinder;
    if (!binder) return;
    const files = $("deleteFiles").checked;
    if (files && $("deleteConfirmName").value !== binder.name) {
      $("deleteBinderError").textContent = "Riscrivi esattamente il nome del faldone.";
      return;
    }
    $("confirmDeleteBinder").disabled = true;
    $("cancelDeleteBinder").disabled = true;
    try {
      await api(`/api/binders/${binder.id}`, {method:"DELETE", body:{
        delete_files: files, delete_related: $("deleteRelated").checked, confirm_name: $("deleteConfirmName").value
      }});
      $("deleteBinderDialog").close();
      if (state.currentBinder?.id === binder.id) {
        closeModal("binderModal");
        state.currentBinder = null;
      }
      toast("Faldone eliminato.");
      await loadBootstrap();
    } catch (err) {
      $("deleteBinderError").textContent = err.message;
    } finally {
      $("confirmDeleteBinder").disabled = false;
      $("cancelDeleteBinder").disabled = false;
    }
  }

  // ==================== HOME & GLOBAL SEARCH ====================
  function openHomeModal() {
    const grid = $("homeStatsGrid");
    grid.innerHTML = `
      <div class="stat-card"><strong>${state.stats.scrivania ?? 0}</strong><span>Sulla Scrivania</span></div>
      <div class="stat-card"><strong>${state.stats.mobile ?? 0}</strong><span>Nel Mobile</span></div>
      <div class="stat-card"><strong>${state.stats.scaffale ?? 0}</strong><span>Sullo Scaffale</span></div>
      <div class="stat-card"><strong>${(state.stats.active_reminders ?? 0) + (state.stats.ocr_docs ?? 0)}</strong><span>Note + Testi OCR</span></div>
    `;
    openModal("homeModal");
    if (!$("globalSearchInput").value.trim()) renderActivity();
    setTimeout(() => $("globalSearchInput").focus(), 40);
  }

  let searchTimer = null;
  function renderActivity() {
    const area = $("globalSearchResults");
    area.innerHTML = '<div class="result-group"><h4>Cronologia recente</h4></div>';
    const group = area.firstElementChild;
    const items = readActivity();
    if (!items.length) { group.append("Nessuna attività recente."); return; }
    items.forEach(item => {
      const b = document.createElement("button");
      b.className = "result-item";
      b.textContent = item.label + " · " + new Date(item.at).toLocaleString("it-IT");
      b.onclick = () => openActivity(item);
      group.append(b);
    });
  }
  async function openActivity(item) {
    closeModal("homeModal");
    if (item.type === "view") setView(item.id);
    else if (item.type === "binder") {
      const binder = state.binders.find(b => String(b.id) === String(item.id));
      if (binder) openBinderModal(binder);
      else toast("Faldone non più disponibile.", true);
    } else if (item.type === "file") {
      try {
        const [binderId, subpath] = JSON.parse(item.id);
        const binder = state.binders.find(b => b.id === binderId);
        if (binder) openBinderModal(binder, subpath.includes("/") ? subpath.slice(0,subpath.lastIndexOf("/")) : "", subpath);
        else toast("Faldone non più disponibile.", true);
      } catch { toast("File non più disponibile.", true); }
    } else if (item.type === "book") {
      try {
        const books = (await api("/api/reading/books")).books;
        const book = books.find(b => b.id === item.id);
        if (book) openBook(book); else toast("Libro non più disponibile.", true);
      } catch(e) { toast(e.message,true); }
    } else if (item.type === "photo") {
      setView("foto");
      window.dispatchEvent(new CustomEvent("archive-open-photo", {detail:item.id}));
    } else if (item.type === "board") {
      $("boardFrame").src = "/static/board/index.html?board=" + encodeURIComponent(item.id);
      setView("lavagna");
    } else if (item.type === "notebook") {
      recordActivity("notebook", item.id, item.label);
      location.href = "/taccuini/?planner=" + encodeURIComponent(item.id);
    } else if (item.type === "todo") {
      setView("sinistra");
    }
  }
  function handleGlobalSearchInput() {
    clearTimeout(searchTimer);
    const q = $("globalSearchInput").value.trim();
    if (!q) {
      renderActivity();
      return;
    }
    searchTimer = setTimeout(async () => {
      try {
        const [base, books, photos, boards, notebooks] = await Promise.allSettled([
          api(`/api/search?q=${encodeURIComponent(q)}`), api("/api/reading/books"), api("/api/photos"), api("/api/police/boards"), api("/taccuini/api/search-index")
        ]);
        if ($("globalSearchInput").value.trim() !== q) return;
        const normalize = s => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();
        const matches = text => normalize(q).split(/\s+/).every(word => normalize(text).includes(word));
        const res = base.status === "fulfilled" ? base.value : {query:q};
        res.extra = [
          ...(books.value?.books || []).filter(b => matches(b.title+" "+b.filename)).map(b => ({type:"book",id:b.id,label:b.title})),
          ...(photos.value?.photos || []).filter(p => matches(p.name)).map(p => ({type:"photo",id:p.id,label:p.name})),
          ...(boards.value?.boards || []).filter(b => matches(b.title+" "+(b.summary || "")+" "+JSON.stringify(b.nodes || []))).map(b => ({type:"board",id:b.id,label:b.title})),
          ...(notebooks.value || []).filter(n => matches(n.title)).map(n => ({type:"notebook",id:n.id,label:n.title})),
          ...state.todos.filter(t => matches(t.text)).map(t => ({type:"todo",id:t.id,label:t.text}))
        ];
        renderSearchResults(res);
      } catch (err) {
        toast(err.message, true);
      }
    }, 180);
  }

  function renderSearchResults(res) {
    const area = $("globalSearchResults");
    const sections = [];
    if (res.extra?.length) sections.push('<div class="result-group"><h4>Libri, foto, lavagne e attività</h4>' +
      res.extra.slice(0,100).map((item,i) => '<button class="result-item" data-extra-result="'+i+'"><strong>'+escapeHtml(item.label)+'</strong><small>'+escapeHtml({book:"Libro",photo:"Foto",board:"Lavagna",notebook:"Taccuino",todo:"To-Do"}[item.type])+' →</small></button>').join("") + '</div>');

    if (res.binders?.length) {
      sections.push(`
        <div class="result-group">
          <h4>Faldoni (${res.binders.length})</h4>
          ${res.binders
            .map(
              (b) => `<button class="result-item" data-open-binder="${b.id}">
                <span><strong>${escapeHtml(b.name)}</strong><br><small>${escapeHtml(zoneLabel(b.zone))} · ${escapeHtml(b.path || b.cloud_url || "Cloud")}</small></span>
                <small>Apri →</small>
              </button>`
            )
            .join("")}
        </div>`);
    }
    if (res.files?.length) {
      sections.push(`
        <div class="result-group">
          <h4>File trovati nelle cartelle (${res.files.length})</h4>
          ${res.files
            .map(
              (f) => `<button class="result-item" data-open-file-binder="${f.binder_id}" data-open-file-sub="${escapeHtml(f.subpath)}">
                <span><strong>${escapeHtml(f.name)}</strong><br><small>${escapeHtml(f.binder_name)} · ${escapeHtml(f.subpath)}</small></span>
                <small>${escapeHtml(f.size_label)}</small>
              </button>`
            )
            .join("")}
        </div>`);
    }
    if (res.reminders?.length) {
      sections.push(`
        <div class="result-group">
          <h4>Promemoria SQLite (${res.reminders.length})</h4>
          ${res.reminders
            .map(
              (r) => `<button class="result-item" data-open-rem="1">
                <span><strong>${escapeHtml(r.title)}</strong><br><small>${escapeHtml((r.content || "").slice(0, 90))}</small></span>
                <small>${escapeHtml(r.priority)}</small>
              </button>`
            )
            .join("")}
        </div>`);
    }
    if (res.ocr_docs?.length) {
      sections.push(`
        <div class="result-group">
          <h4>Testi OCR archiviati (${res.ocr_docs.length})</h4>
          ${res.ocr_docs
            .map(
              (d) => `<button class="result-item" data-open-ocr-doc="${d.id}">
                <span><strong>${escapeHtml(d.title)}</strong><br><small>${escapeHtml(d.snippet || "")}</small></span>
                <small>${escapeHtml(d.created_at)}</small>
              </button>`
            )
            .join("")}
        </div>`);
    }
    if (res.tools?.length) {
      sections.push(`
        <div class="result-group">
          <h4>Programmi collegati (${res.tools.length})</h4>
          ${res.tools
            .map(
              (t) => `<button class="result-item" data-launch-tool="${t.id}" data-tool-name="${escapeHtml(t.name)}">
                <span><strong>${escapeHtml(t.name)}</strong><br><small>${escapeHtml(t.subtitle || "")}</small></span>
                <small>Avvia ↗</small>
              </button>`
            )
            .join("")}
        </div>`);
    }

    area.innerHTML = sections.length
      ? sections.join("")
      : `<p class="muted-hint">Nessun risultato trovato per "${escapeHtml(res.query)}".</p>`;
    area.querySelectorAll("[data-extra-result]").forEach(b => b.onclick = () => openActivity(res.extra[Number(b.dataset.extraResult)]));

    area.querySelectorAll("[data-open-binder]").forEach((el) => {
      el.addEventListener("click", () => {
        const b = state.binders.find((x) => x.id === Number(el.dataset.openBinder));
        if (b) {
          closeModal("homeModal");
          openBinderModal(b);
        }
      });
    });
    area.querySelectorAll("[data-open-file-binder]").forEach((el) => {
      el.addEventListener("click", () => {
        const b = state.binders.find((x) => x.id === Number(el.dataset.openFileBinder));
        const sub = el.dataset.openFileSub || "";
        const parentSub = sub.includes("/") ? sub.slice(0, sub.lastIndexOf("/")) : "";
        if (b) {
          closeModal("homeModal");
          openBinderModal(b, parentSub, sub);
        }
      });
    });
    area.querySelectorAll("[data-open-rem]").forEach((el) => {
      el.addEventListener("click", () => {
        closeModal("homeModal");
        openRemindersModal();
      });
    });
    area.querySelectorAll("[data-open-ocr-doc]").forEach((el) => {
      el.addEventListener("click", () => {
        closeModal("homeModal");
        openOcrModal(Number(el.dataset.openOcrDoc));
      });
    });
    area.querySelectorAll("[data-launch-tool]").forEach((el) => {
      el.addEventListener("click", () => launchTool(Number(el.dataset.launchTool), el.dataset.toolName));
    });
  }

  // ==================== OCR / CONVERSION ====================
  async function openOcrModal(loadDocId = null) {
    const st = state.ocrStatus;
    $("ocrEngineStatus").textContent = st.ocr_ready
      ? `Tesseract pronto (${(st.languages || []).join("+")})`
      : "OCR limitato (PDF digitali/DOCX attivi)";
    renderOcrArchiveList();
    openModal("ocrModal");
    if (loadDocId) {
      try {
        const doc = await api(`/api/ocr/docs/${loadDocId}`);
        $("ocrTitleInput").value = doc.title;
        $("ocrResultText").value = doc.extracted_text;
        $("ocrMetaNote").textContent = `Caricato da archivio SQLite (${doc.created_at})`;
      } catch (err) {
        toast(err.message, true);
      }
    }
  }

  function renderOcrArchiveList() {
    const list = $("ocrArchiveList");
    if (!state.ocrDocs.length) {
      list.innerHTML = `<small style="color:var(--text-muted)">Nessun testo estratto ancora salvato.</small>`;
      return;
    }
    list.innerHTML = state.ocrDocs
      .map(
        (d) => `<button class="result-item" data-load-ocr="${d.id}" style="margin:0;padding:7px 10px;">
          <span><strong style="font-size:12px;">${escapeHtml(d.title)}</strong><br><small>${escapeHtml(d.created_at)}</small></span>
          <small>${d.used_ocr ? "OCR" : "TXT"}</small>
        </button>`
      )
      .join("");
    list.querySelectorAll("[data-load-ocr]").forEach((btn) => {
      btn.addEventListener("click", () => openOcrModal(Number(btn.dataset.loadOcr)));
    });
  }

  async function runOcrUpload(file) {
    const fd = new FormData();
    fd.append("file", file);
    $("ocrMetaNote").textContent = `Elaborazione di ${file.name}…`;
    try {
      const res = await api("/api/ocr/extract", { method: "POST", body: fd });
      state.lastOcrMeta = res;
      $("ocrTitleInput").value = res.title || "";
      $("ocrResultText").value = res.text || "";
      $("ocrMetaNote").textContent = `${res.note} (${res.char_count} caratteri)`;
      toast("Testo estratto con successo!");
    } catch (err) {
      $("ocrMetaNote").textContent = err.message;
      toast(err.message, true);
    }
  }

  async function runOcrFromPreview() {
    if (!state.currentBinder || !state.currentPreview) return;
    openOcrModal();
    $("ocrMetaNote").textContent = `Estrazione da ${state.currentPreview.name}…`;
    try {
      const res = await api("/api/ocr/extract", {
        method: "POST",
        body: { binder_id: state.currentBinder.id, subpath: state.currentPreview.subpath },
      });
      state.lastOcrMeta = res;
      $("ocrTitleInput").value = res.title || "";
      $("ocrResultText").value = res.text || "";
      $("ocrMetaNote").textContent = `${res.note} (${res.char_count} caratteri)`;
      toast("Testo estratto dal faldone!");
    } catch (err) {
      $("ocrMetaNote").textContent = err.message;
      toast(err.message, true);
    }
  }

  async function saveOcrToDb() {
    const title = $("ocrTitleInput").value.trim() || "Documento estratto";
    const text = $("ocrResultText").value.trim();
    if (!text) return toast("Nessun testo da salvare.", true);
    try {
      await api("/api/ocr/save-note", {
        method: "POST",
        body: {
          title,
          text,
          binder_id: state.lastOcrMeta?.binder_id || null,
          source_name: state.lastOcrMeta?.source_name || "",
          source_path: state.lastOcrMeta?.source_path || "",
          page_count: state.lastOcrMeta?.page_count || null,
          used_ocr: state.lastOcrMeta?.used_ocr || false,
          notes: state.lastOcrMeta?.note || "",
          create_reminder: $("ocrCreateReminder").checked,
        },
      });
      toast("Salvato nell'archivio SQLite!");
      await loadBootstrap();
      renderOcrArchiveList();
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function exportOcrFile(format) {
    const title = $("ocrTitleInput").value.trim() || "estratto";
    const text = $("ocrResultText").value;
    if (!text.trim()) return toast("Nessun testo da esportare.", true);
    try {
      const res = await fetch("/api/ocr/export-file", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title, text, format }),
      });
      if (!res.ok) throw new Error("Esportazione non riuscita");
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${title}.${format}`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      toast(err.message, true);
    }
  }

  // ==================== REMINDERS (SQLite) ====================
  function openRemindersModal() {
    renderRemindersList();
    openModal("remindersModal");
  }

  function resetReminderForm() {
    $("remId").value = "";
    $("remTitle").value = "";
    $("remContent").value = "";
    $("remPriority").value = "media";
    $("remDue").value = "";
    $("remTags").value = "";
    $("remPinned").checked = false;
    $("reminderFormTitle").textContent = "Nuovo promemoria";
    $("btnCancelRemEdit").classList.add("hidden");
  }

  function renderRemindersList() {
    const list = $("remindersList");
    const q = ($("remFilterInput").value || "").trim().toLowerCase();
    const items = q
      ? state.reminders.filter((r) => `${r.title} ${r.content} ${r.tags}`.toLowerCase().includes(q))
      : state.reminders;
    if (!items.length) {
      list.innerHTML = `<p class="muted-hint">Nessun promemoria trovato.</p>`;
      return;
    }
    list.innerHTML = items
      .map(
        (r) => `
      <div class="reminder-card ${r.pinned ? "pinned" : ""} ${r.done ? "done" : ""}">
        <div class="rem-card-head">
          <strong>${r.pinned ? "📌 " : ""}${escapeHtml(r.title)}</strong>
          <div class="btn-group">
            <button class="btn small" data-rem-toggle="${r.id}">${r.done ? "Ripristina" : "Fatto"}</button>
            <button class="btn small" data-rem-edit="${r.id}">Modifica</button>
            <button class="btn small" data-rem-del="${r.id}">✕</button>
          </div>
        </div>
        ${r.content ? `<div class="rem-card-body">${escapeHtml(r.content)}</div>` : ""}
        <div class="rem-card-foot">
          <span>Priorità: <strong>${escapeHtml(r.priority)}</strong>${r.tags ? ` · #${escapeHtml(r.tags)}` : ""}</span>
          <span>${r.due_date ? `Scade: ${escapeHtml(r.due_date)}` : escapeHtml(r.updated_at)}</span>
        </div>
      </div>`
      )
      .join("");

    list.querySelectorAll("[data-rem-toggle]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const r = state.reminders.find((x) => x.id === Number(btn.dataset.remToggle));
        if (!r) return;
        await api(`/api/reminders/${r.id}`, { method: "PUT", body: { done: !r.done } });
        await loadBootstrap();
        renderRemindersList();
      });
    });
    list.querySelectorAll("[data-rem-edit]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const r = state.reminders.find((x) => x.id === Number(btn.dataset.remEdit));
        if (!r) return;
        $("remId").value = r.id;
        $("remTitle").value = r.title;
        $("remContent").value = r.content || "";
        $("remPriority").value = r.priority || "media";
        $("remDue").value = r.due_date || "";
        $("remTags").value = r.tags || "";
        $("remPinned").checked = Boolean(r.pinned);
        $("reminderFormTitle").textContent = "Modifica promemoria";
        $("btnCancelRemEdit").classList.remove("hidden");
      });
    });
    list.querySelectorAll("[data-rem-del]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        await api(`/api/reminders/${btn.dataset.remDel}`, { method: "DELETE" });
        await loadBootstrap();
        renderRemindersList();
        toast("Promemoria eliminato.");
      });
    });
  }

  async function submitReminderForm(e) {
    e.preventDefault();
    const id = $("remId").value;
    const payload = {
      title: $("remTitle").value.trim(),
      content: $("remContent").value.trim(),
      priority: $("remPriority").value,
      due_date: $("remDue").value,
      tags: $("remTags").value.trim(),
      pinned: $("remPinned").checked,
    };
    try {
      if (id) {
        await api(`/api/reminders/${id}`, { method: "PUT", body: payload });
        toast("Promemoria aggiornato.");
      } else {
        await api("/api/reminders", { method: "POST", body: payload });
        toast("Promemoria salvato in SQLite.");
      }
      resetReminderForm();
      await loadBootstrap();
      renderRemindersList();
    } catch (err) {
      toast(err.message, true);
    }
  }

  // ==================== EXTERNAL TOOLS ====================
  async function launchTool(id, name) {
    try {
      await api(`/api/tools/${id}/launch`, { method: "POST" });
      toast(`Avvio di ${name}…`);
    } catch (err) {
      toast(err.message, true);
    }
  }

  function openToolsModal() {
    renderToolsModalList();
    openModal("toolsModal");
  }

  function renderToolsModalList() {
    const list = $("toolsExistingList");
    list.innerHTML = state.tools
      .map(
        (t) => `
      <div class="tool-row-card">
        <div class="tool-row-info">
          <strong>${escapeHtml(t.name)}</strong> ${t.subtitle ? `<span class="pill amber">${escapeHtml(t.subtitle)}</span>` : ""}
          <small>${escapeHtml(t.description || "")}</small>
          <small style="opacity:0.7;">${escapeHtml(t.resolved_target || t.target_path)} · ${t.available ? "✓ Trovato" : "⚠ Non trovato"}</small>
        </div>
        <div class="btn-group">
          <button class="btn small primary" data-tool-launch="${t.id}" data-tool-name="${escapeHtml(t.name)}">Avvia</button>
          <button class="btn small" data-tool-del="${t.id}">Rimuovi</button>
        </div>
      </div>`
      )
      .join("");
    list.querySelectorAll("[data-tool-launch]").forEach((btn) => {
      btn.addEventListener("click", () => launchTool(Number(btn.dataset.toolLaunch), btn.dataset.toolName));
    });
    list.querySelectorAll("[data-tool-del]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!confirm("Rimuovere questo collegamento dalla scrivania?")) return;
        await api(`/api/tools/${btn.dataset.toolDel}`, { method: "DELETE" });
        await loadBootstrap();
        renderToolsModalList();
      });
    });
  }

  async function submitToolForm(e) {
    e.preventDefault();
    try {
      await api("/api/tools", {
        method: "POST",
        body: {
          name: $("tfName").value.trim(),
          subtitle: $("tfSubtitle").value.trim(),
          target_path: $("tfTarget").value.trim(),
          description: $("tfDesc").value.trim(),
          accent: $("tfAccent").value,
        },
      });
      $("toolForm").reset();
      $("tfAccent").value = "#c98a3b";
      await loadBootstrap();
      renderToolsModalList();
      toast("Programma collegato alla scrivania!");
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function uploadFilesToBinder(binderId, fileList, subpath = "", reloadModal = false, preserveRelPath = false) {
    if (!binderId) {
      toast("Seleziona o crea prima un faldone con una cartella accessibile.", true);
      return;
    }
    const files = Array.from(fileList || []);
    if (!files.length) return;
    const fd = new FormData();
    if (subpath) fd.append("subpath", subpath);
    files.forEach((f) => {
      fd.append("files", f);
      fd.append("relative_paths", preserveRelPath && f.webkitRelativePath ? f.webkitRelativePath : "");
    });
    try {
      const res = await api(`/api/binders/${binderId}/upload`, { method: "POST", body: fd });
      const count = res.saved?.length || files.length;
      toast(count === 1 ? `Aggiunto "${res.saved[0].name}" al faldone!` : `Aggiunti ${count} file al faldone!`);
      await loadBootstrap();
      if (reloadModal && state.currentBinder?.id === Number(binderId)) {
        await loadBinderFiles(state.currentSubpath);
      }
    } catch (err) {
      toast("Errore caricamento: " + err.message, true);
    }
  }

  let libraryBooks = [];
  async function loadBooks() {
    try {
      const data = await api("/api/reading/books");
      libraryBooks = data.books || [];
      renderLibraryBooks();
    } catch(e) { toast(e.message,true); }
  }
  function renderLibraryBooks() {
      const query = $("bookSearch").value.trim().toLocaleLowerCase("it");
      const sort = $("bookSort").value;
      const collator = new Intl.Collator("it", { sensitivity: "base", numeric: true });
      const books = libraryBooks.filter(book =>
        [book.title, book.filename].some(value => (value || "").toLocaleLowerCase("it").includes(query))
      );
      books.sort((a,b) => {
        if (sort === "recent") return b.added_order - a.added_order;
        if (sort === "oldest") return a.added_order - b.added_order;
        if (sort === "filename") return collator.compare(a.filename,b.filename);
        if (sort === "format") return collator.compare(a.format,b.format) || collator.compare(a.title,b.title);
        return (sort === "title-desc" ? -1 : 1) * collator.compare(a.title,b.title);
      });
      $("bookResultCount").textContent = books.length + " di " + libraryBooks.length + " libri";
      const shelf = $("bookShelf");
      shelf.replaceChildren();
      if (!books.length) {
        shelf.innerHTML = query
          ? '<div class="empty-books"><h2>Nessun libro trovato</h2><p>Prova un’altra ricerca.</p></div>'
          : '<div class="empty-books">📖<h2>La libreria ti aspetta</h2><p>Seleziona i tuoi PDF ed EPUB per riempire il primo ripiano.</p></div>';
      }
      books.forEach(book => {
        const card = document.createElement("article");
        card.className = "book-card";
        const open = document.createElement("button");
        open.className = "book-cover";
        open.style.setProperty("--cover-hue", String([...book.title].reduce((a,c)=>a+c.charCodeAt(0),0)%360));
        open.setAttribute("aria-label", "Apri " + book.title);
        open.title = book.filename && book.filename !== book.title ? book.title + " · " + book.filename : book.title;
        open.innerHTML = '<span class="cover-fallback" aria-hidden="true">✦<span class="cover-ornament">◇</span><small>'+book.format+'</small></span><img alt="">';
        const img = open.querySelector("img");
        img.onerror = () => img.remove();
        img.src = "/reading/"+book.id+"/cover";
        open.disabled = !book.available;
        open.onclick = () => openBook(book);
        const remove = document.createElement("button");
        remove.className = "remove-book"; remove.textContent = "Rimuovi dalla libreria";
        remove.onclick = async () => {
          if (!confirm("Rimuovere il libro dalla libreria? Il file originale resta intatto.")) return;
          try { await api("/api/reading/books/"+book.id,{method:"DELETE"}); loadBooks(); } catch(e){toast(e.message,true);}
        };
        card.append(open,remove); shelf.append(card);
      });
  }
  let reading = null, chapter = 0;
  async function openBook(book) {
    recordActivity("book", book.id, book.title);
    try {
      reading = {book, ...await api("/api/reading/books/"+book.id)};
      chapter = reading.progress.chapter || 0;
      $("readerName").textContent = reading.title;
      $("bookReader").showModal(); showChapter();
    } catch(e) { toast(e.message,true); }
  }
  function showChapter() {
    if (!reading) return;
    const pdf = reading.book.format === "PDF";
    const count = reading.chapters.length;
    if (pdf) $("readerFrame").removeAttribute("sandbox");
    else $("readerFrame").setAttribute("sandbox", "allow-same-origin");
    $("readerFrame").src = "/reading/"+reading.book.id+"/"+(pdf ? "document.pdf" : reading.chapters[chapter].split("/").map(encodeURIComponent).join("/"));
    $("prevChapter").hidden = $("nextChapter").hidden = $("chapterLabel").hidden = pdf;
    $("prevChapter").disabled = chapter <= 0;
    $("nextChapter").disabled = chapter >= count-1;
    $("chapterLabel").textContent = (chapter+1)+" / "+count;
    if (!pdf) api("/api/reading/books/"+reading.book.id,{method:"PUT",body:{chapter}}).catch(e=>toast(e.message,true));
  }
  function initExtraRooms() {
    $("bookSearch").addEventListener("input", renderLibraryBooks);
    $("bookSort").addEventListener("change", renderLibraryBooks);
    $("chooseBooks").onclick = async () => {
      try { await api("/api/reading/choose",{method:"POST"}); loadBooks(); }
      catch(e){toast(e.message,true); $("bookInput").click();}
    };
    $("uploadBooks").onclick = () => $("bookInput").click();
    $("bookInput").onchange = async () => {
      const fd = new FormData(); [...$("bookInput").files].forEach(f=>fd.append("files",f));
      try { await api("/api/reading/books",{method:"POST",body:fd}); loadBooks(); }
      catch(e){toast(e.message,true);} finally {$("bookInput").value="";}
    };
    $("prevChapter").onclick = () => {if(chapter>0){chapter--;showChapter();}};
    $("nextChapter").onclick = () => {if(chapter<reading.chapters.length-1){chapter++;showChapter();}};
    $("closeReader").onclick = () => $("bookReader").close();
    $("bookReader").onclose = () => { $("readerFrame").src="about:blank"; reading=null; };
    let renameZone = "";
    document.querySelectorAll("[data-rename-zone]").forEach(edit => {
      edit.onclick = () => {
        renameZone = edit.dataset.renameZone;
        $("plaqueNameInput").value = document.querySelector('.zone-plaque[data-view-target="'+renameZone+'"] strong').textContent;
        $("renamePlaqueDialog").showModal();
        $("plaqueNameInput").select();
      };
    });
    $("cancelPlaqueRename").onclick = () => $("renamePlaqueDialog").close();
    $("renamePlaqueForm").onsubmit = async e => {
      e.preventDefault();
      const title = $("plaqueNameInput").value.trim();
      if (!title || !renameZone) return;
      try {
        const labels = await api("/api/room-labels",{method:"PUT",body:{zone:renameZone,title}});
        applyLabels(labels); $("renamePlaqueDialog").close(); toast("Nome salvato");
      } catch(err) { toast(err.message,true); }
    };
    api("/api/room-labels").then(applyLabels).catch(()=>{});
  }
  function applyLabels(labels) {
    Object.entries(labels).forEach(([zone,title])=>{
      const strong=document.querySelector('.zone-plaque[data-view-target="'+zone+'"] strong');
      if(strong) strong.textContent=title;
    });
  }

  // ==================== WIRE EVENTS ====================
  function bindEvents() {
    $("deskOpenTodo").onclick = () => $("wallDeadlineCalendar").click();
    $("deskOpenPaperAgenda").onclick = () => {
      const now = new Date();
      $("openPaperAgenda").dataset.day = now.getFullYear() + "-" + pad2(now.getMonth()+1) + "-" + pad2(now.getDate());
      $("openPaperAgenda").click();
    };
    $("btnBinderPosition").onclick = () => {
      if (state.currentBinder) chooseBinderPosition(state.currentBinder);
    };
    $("protectBinder").onclick = () => {
      if (state.currentBinder) window.dispatchEvent(new CustomEvent("open-vault", {detail:state.currentBinder.path || ""}));
    };
    $("wallDeadlineCalendar").addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      const now = new Date();
      state.calYear = now.getFullYear();
      state.calMonth = now.getMonth();
      state.calSelectedDate = now.getFullYear() + "-" + pad2(now.getMonth()+1) + "-" + pad2(now.getDate());
      setView("sinistra");
    });
    document.querySelectorAll("[data-view-target]").forEach((el) => {
      el.addEventListener("click", () => setView(el.dataset.viewTarget));
    });
    for (const [id, view] of [["zoneScaffale", "scaffale"], ["zoneMobile", "mobile"]]) {
      $(id).addEventListener("click", (event) => {
        if (state.view !== "room") return;
        if (event.target.closest("#shelfTimerClock, #shelfRadio")) return;
        if (view === "mobile" && event.target.closest("#cabinetDoorLeft, #cabinetDoorRight, #btnToggleCabinet")) return;
        event.preventDefault();
        event.stopPropagation();
        const nav = document.querySelector('.hud-btn[data-view-target="' + view + '"]');
        if (nav) nav.click();
      }, true);
    }
    document.querySelectorAll("[data-action='view-room']").forEach((el) => {
      el.addEventListener("click", () => setView("room"));
    });
    document.querySelectorAll("[data-close]").forEach((el) => {
      el.addEventListener("click", () => closeModal(el.dataset.close));
    });
    document.querySelectorAll(".modal-backdrop").forEach((backdrop) => {
      backdrop.addEventListener("click", (e) => {
        if (e.target === backdrop) backdrop.classList.add("hidden");
      });
    });

    document.querySelectorAll("[data-extra-back]").forEach(b => b.onclick = () => setView("destra"));
    document.querySelectorAll("[data-extra-target]").forEach(b => b.onclick = () => setView(b.dataset.extraTarget));
    initExtraRooms();

    $("cabinetShelfCount").addEventListener("change", event => {
      cabinetShelfCount = event.target.value === "2" ? 2 : 1;
      try { localStorage.setItem("archive_cabinet_shelves", String(cabinetShelfCount)); } catch {}
      renderCabinetShelves();
    });

    // Lamp toggle
    $("btnToggleLamp").addEventListener("click", () => {
      state.lampOn = !state.lampOn;
      document.documentElement.style.setProperty("--lamp-on", state.lampOn ? "1" : "0");
      document.body.classList.toggle("desk-lamp-off", !state.lampOn);
      $("btnToggleLamp").setAttribute("aria-pressed", String(state.lampOn));
    });

    // Theme switcher, desk visibility & Fullscreen
    document.querySelectorAll(".theme-dot").forEach((dot) => {
      dot.addEventListener("click", () => applyTheme(dot.dataset.themeSet));
    });
    $("deskModeLeft").onclick = () => {
      if (state.deskHidden) {
        deskWasReduced = false;
        setView("room");
      } else if (state.view === "scrivania") {
        deskWasReduced = true;
        setView("room");
      } else if (deskWasReduced) {
        deskWasReduced = false;
        setDeskHidden(true);
      } else {
        setView("scrivania");
      }
      updateDeskModeSwitch();
    };
    $("deskModeCenter").onclick = () => {
      deskWasReduced = false;
      setView("room");
      updateDeskModeSwitch();
    };
    $("deskModeRight").onclick = () => {
      if (!state.deskHidden) {
        if (state.view === "scrivania") setView("room");
        setDeskHidden(true);
      }
      deskWasReduced = false;
      updateDeskModeSwitch();
    };
    updateDeskModeSwitch();
    $("btnToggleFullscreen").addEventListener("click", toggleFullscreen);

    // Windows Calculator gadget
    $("btnOpenCalc").addEventListener("click", async () => {
      try {
        await api("/api/tools/launch-calc", { method: "POST" });
        toast("Apertura Calcolatrice di Windows…");
      } catch (err) {
        toast(err.message, true);
      }
    });

    // Help / About (?) button
    $("btnOpenHelp").addEventListener("click", () => openModal("helpModal"));
    $("shelfRadio").onclick = () => $("radioDialog").showModal();
    $("closeRadio").onclick = () => $("radioDialog").close();
    document.querySelectorAll("[data-radio-url]").forEach(button => {
      button.onclick = async () => {
        try {
          await api("/api/tools/open-url", {method: "POST", body: {url: button.dataset.radioUrl}});
          $("radioStatus").textContent = "Servizio aperto nel browser.";
        } catch (err) { $("radioStatus").textContent = err.message; }
      };
    });
    const exitDialog = $("exitChoiceDialog");
    const exitError = $("exitChoiceError");
    $("cancelExitChoice").onclick = () => exitDialog.close();
    async function performExitChoice(method) {
      exitError.hidden = true;
      const buttons = exitDialog.querySelectorAll("button");
      buttons.forEach(button => { button.disabled = true; });
      try {
        await window.pywebview.api[method]();
        exitDialog.close();
      } catch {
        exitError.textContent = "Impossibile completare l’operazione. Riprova.";
        exitError.hidden = false;
      } finally {
        buttons.forEach(button => { button.disabled = false; });
      }
    }
    $("minimizeExitChoice").onclick = () => performExitChoice("minimize_to_tray");
    $("confirmExitChoice").onclick = () => performExitChoice("exit_app");
    const enableDesktopExit = () => {
      if (!window.pywebview?.api?.exit_app) return;
      $("exitDesktopApp").hidden = false;
      $("minimizeExitChoice").hidden = !window.pywebview.api.minimize_to_tray;
      $("exitDesktopApp").onclick = () => {
        exitError.hidden = true;
        exitDialog.showModal();
      };
    };
    window.addEventListener("pywebviewready", enableDesktopExit);
    enableDesktopExit();

    // Antique Brass Globe -> Google Maps (via backend webbrowser.open + fallback)
    $("btnOpenMaps").addEventListener("click", async (e) => {
      e.stopPropagation();
      try {
        await api("/api/tools/open-url", { method: "POST", body: { url: "https://www.google.com/maps" } });
        toast("Apertura Google Maps…");
      } catch (_) {
        window.open("https://www.google.com/maps", "_blank", "noopener");
      }
    });

    // Side Wing Navigation
    $("btnGoLeft").addEventListener("click", () => setView(state.view === "destra" ? "room" : "collegamenti"));
    $("archiveNew").addEventListener("click", () => openBinderForm(null, "archivio"));
    $("btnArchiveCurrentBinder").addEventListener("click", () => {
      if (!state.currentBinder || state.currentBinder.zone === "archivio") return;
      const id = state.currentBinder.id;
      closeModal("binderModal");
      moveArchiveBinder(id, "archivio");
    });
    ["archiveSearch", "archiveType", "archiveZone", "archiveSort"].forEach(id =>
      $(id).addEventListener("input", renderArchive));
    $("deleteBinderForm").addEventListener("submit", confirmBinderDeletion);
    $("cancelDeleteBinder").onclick = () => $("deleteBinderDialog").close();
    $("deleteFiles").onchange = () => {
      $("deleteNameWrap").hidden = !$("deleteFiles").checked;
      $("deleteBinderError").textContent = "";
      if ($("deleteFiles").checked) $("deleteConfirmName").focus();
    };
    $("btnGoRight").addEventListener("click", () => setView("destra"));

    // Left Wing: Calendar
    $("btnCalPrev").addEventListener("click", () => {
      state.calMonth -= 1;
      if (state.calMonth < 0) {
        state.calMonth = 11;
        state.calYear -= 1;
      }
      renderCalendar();
    });
    $("btnCalNext").addEventListener("click", () => {
      state.calMonth += 1;
      if (state.calMonth > 11) {
        state.calMonth = 0;
        state.calYear += 1;
      }
      renderCalendar();
    });

    // Left Wing: To-Do List
    $("todoAddForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const text = $("todoTextInput").value.trim();
      if (!text) return;
      try {
        await api("/api/todos", {
          method: "POST",
          body: {
            text,
            due_date: $("todoDateInput").value,
            priority: $("todoPrioritySelect").value,
          },
        });
        $("todoTextInput").value = "";
        await loadBootstrap();
        toast("Attività aggiunta alla lista To-Do.");
      } catch (err) {
        toast(err.message, true);
      }
    });
    document.querySelectorAll(".todo-filter-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.todoFilter = btn.dataset.todoFilter;
        document.querySelectorAll(".todo-filter-btn").forEach((b) => b.classList.toggle("active", b === btn));
        renderTodoList();
      });
    });

    // Left Wing: Focus Timer
    $("btnTimerToggle").addEventListener("click", toggleTimer);
    $("btnTimerReset").addEventListener("click", () => resetTimer(25, "Studio"));
    document.querySelectorAll("[data-timer-min]").forEach((btn) => {
      btn.addEventListener("click", () => {
        resetTimer(Number(btn.dataset.timerMin), btn.dataset.timerMode || "Studio");
      });
    });

    // Left Wing: Scratchpad (auto-saved in localStorage)
    const scratch = $("wingScratchpad");
    try {
      scratch.value = localStorage.getItem("archivio_scratchpad") || "";
    } catch (_) {}
    scratch.addEventListener("input", () => {
      try {
        localStorage.setItem("archivio_scratchpad", scratch.value);
        const hint = $("scratchSavedHint");
        if (hint) hint.textContent = "Salvato ✓";
      } catch (_) {}
    });

    // Right Wing: Gallery Wall Custom Photo Upload
    const wallInput = $("wallPhotoInput");
    $("changeArtwork").onclick = () => {
      state.pendingPhotoSlot = "artwork";
      wallInput.click();
    };
    $("resetArtwork").onclick = async () => {
      try {
        await api("/api/wall-photos/artwork", {method: "DELETE"});
        delete state.wallPhotos.artwork;
        renderWallGallery();
        toast("Quadro predefinito ripristinato.");
      } catch (err) { toast(err.message, true); }
    };
    document.querySelectorAll(".gallery-frame[data-photo-slot]").forEach((frame) => {
      frame.addEventListener("click", (e) => {
        if (e.target.closest(".frame-remove-btn")) return;
        state.pendingPhotoSlot = frame.dataset.photoSlot;
        wallInput.click();
      });
      frame.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          state.pendingPhotoSlot = frame.dataset.photoSlot;
          wallInput.click();
        }
      });
    });
    wallInput.addEventListener("change", async () => {
      const file = wallInput.files?.[0];
      const slot = state.pendingPhotoSlot;
      wallInput.value = "";
      if (!file || !slot) return;
      const fd = new FormData();
      fd.append("photo", file);
      try {
        const res = await api(`/api/wall-photos/${slot}`, { method: "POST", body: fd });
        state.wallPhotos[slot] = res.url;
        renderWallGallery();
        toast("Immagine salvata nella galleria!");
      } catch (err) {
        toast(err.message, true);
      }
    });
    document.querySelectorAll(".frame-remove-btn[data-remove-slot]").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const slot = btn.dataset.removeSlot;
        try {
          await api(`/api/wall-photos/${slot}`, { method: "DELETE" });
          delete state.wallPhotos[slot];
          renderWallGallery();
          toast("Immagine rimossa.");
        } catch (err) {
          toast(err.message, true);
        }
      });
    });

    // Main buttons
    $("roomOpenRecycle").addEventListener("click", async () => {
      try {
        await api("/api/open-recycle-bin", {method:"POST"});
        toast("Apertura del Cestino di Windows…");
      }
      catch (err) { toast(err.message, true); }
    });
    $("btnOpenHome").addEventListener("click", openHomeModal);
    $("btnNewBinder").addEventListener("click", () =>
      openBinderForm(null, state.view === "room" ? "scaffale" : state.view)
    );
    $("btnOpenOcr").addEventListener("click", () => openOcrModal());
    $("btnOpenReminders").addEventListener("click", openRemindersModal);
    $("btnOpenTools").addEventListener("click", openToolsModal);

    // Binder modal
    $("binderFilterInput").addEventListener("input", renderBinderFileList);
    $("binderSortSelect").addEventListener("change", () => loadBinderFiles(state.currentSubpath));
    $("btnOpenBinderFolder").addEventListener("click", openBinderFolder);
    $("btnUploadBinderFile").addEventListener("click", () => $("binderFileUploadInput").click());
    $("binderFileUploadInput").addEventListener("change", (e) => {
      if (state.currentBinder && e.target.files?.length) {
        uploadFilesToBinder(state.currentBinder.id, e.target.files, state.currentSubpath, true, false);
      }
      e.target.value = "";
    });
    $("btnUploadBinderFolder").addEventListener("click", () => $("binderFolderUploadInput").click());
    $("binderFolderUploadInput").addEventListener("change", (e) => {
      if (state.currentBinder && e.target.files?.length) {
        uploadFilesToBinder(state.currentBinder.id, e.target.files, state.currentSubpath, true, true);
      }
      e.target.value = "";
    });
    // Drag & drop directly onto the binder's file list
    const binderListEl = $("binderFileList");
    binderListEl.addEventListener("dragover", (e) => {
      e.preventDefault();
      binderListEl.classList.add("drag");
    });
    binderListEl.addEventListener("dragleave", () => binderListEl.classList.remove("drag"));
    binderListEl.addEventListener("drop", (e) => {
      e.preventDefault();
      binderListEl.classList.remove("drag");
      if (state.currentBinder && e.dataTransfer.files?.length) {
        uploadFilesToBinder(state.currentBinder.id, e.dataTransfer.files, state.currentSubpath, true, false);
      }
    });
    $("btnEditCurrentBinder").addEventListener("click", () => openBinderForm(state.currentBinder));
    $("btnDeleteCurrentBinder").addEventListener("click", deleteCurrentBinder);
    $("btnPreviewOcr").addEventListener("click", runOcrFromPreview);
    $("btnPreviewReveal").addEventListener("click", revealCurrentFile);
    $("btnPreviewOpenOs").addEventListener("click", openCurrentFileOs);

    // Desk workbench quick actions & drag-and-drop file upload
    $("btnDeskAddFiles").addEventListener("click", () => {
      if (state.view !== "scrivania") setView("scrivania");
      $("deskFileInput").click();
    });
    $("btnDeskNewNote").addEventListener("click", () => openRemindersModal());
    $("btnDeskNewFolder").addEventListener("click", () => openBinderForm(null, "scrivania"));
    const deskInput = $("deskFileInput");
    const deskDrop = $("deskDropzone");
    deskInput.addEventListener("change", () => {
      const targetId = Number($("deskUploadTarget").value || 0);
      if (deskInput.files?.length) uploadFilesToBinder(targetId, deskInput.files, "", false);
      deskInput.value = "";
    });
    deskDrop.addEventListener("dragover", (e) => {
      e.preventDefault();
      deskDrop.classList.add("drag");
    });
    deskDrop.addEventListener("dragleave", () => deskDrop.classList.remove("drag"));
    deskDrop.addEventListener("drop", (e) => {
      e.preventDefault();
      deskDrop.classList.remove("drag");
      const targetId = Number($("deskUploadTarget").value || 0);
      if (e.dataTransfer.files?.length) uploadFilesToBinder(targetId, e.dataTransfer.files, "", false);
    });

    // Binder form
    $("binderForm").addEventListener("submit", submitBinderForm);
    document.querySelectorAll("#bfColorSwatches .swatch").forEach((sw) => {
      sw.addEventListener("click", () => {
        $("bfColor").value = sw.dataset.color;
        document.querySelectorAll("#bfColorSwatches .swatch").forEach((x) => x.classList.remove("selected"));
        sw.classList.add("selected");
      });
    });
    $("btnBrowseFolder").addEventListener("click", async () => {
      try {
        const res = await api("/api/browse-folder", { method: "POST" });
        if (res.path) $("bfPath").value = res.path;
      } catch (err) {
        toast(err.message, true);
      }
    });

    // Global search
    $("globalSearchInput").addEventListener("input", handleGlobalSearchInput);

    // OCR
    const dropzone = $("ocrDropzone");
    const fileInput = $("ocrFileInput");
    fileInput.addEventListener("change", () => {
      if (fileInput.files?.[0]) runOcrUpload(fileInput.files[0]);
      fileInput.value = "";
    });
    dropzone.addEventListener("dragover", (e) => {
      e.preventDefault();
      dropzone.classList.add("drag");
    });
    dropzone.addEventListener("dragleave", () => dropzone.classList.remove("drag"));
    dropzone.addEventListener("drop", (e) => {
      e.preventDefault();
      dropzone.classList.remove("drag");
      if (e.dataTransfer.files?.[0]) runOcrUpload(e.dataTransfer.files[0]);
    });
    $("btnOcrSaveDb").addEventListener("click", saveOcrToDb);
    $("btnOcrExportTxt").addEventListener("click", () => exportOcrFile("txt"));
    $("btnOcrExportMd").addEventListener("click", () => exportOcrFile("md"));
    $("btnOcrExportDocx").addEventListener("click", () => exportOcrFile("docx"));

    // Reminders
    $("reminderForm").addEventListener("submit", submitReminderForm);
    $("btnCancelRemEdit").addEventListener("click", resetReminderForm);
    $("remFilterInput").addEventListener("input", renderRemindersList);

    // Tools
    $("toolForm").addEventListener("submit", submitToolForm);

    // Keyboard shortcuts
    window.addEventListener("keydown", (e) => {
      if (e.key === "F11") {
        e.preventDefault();
        toggleFullscreen();
        return;
      }
      const tag = (e.target?.tagName || "").toLowerCase();
      const typing = ["input", "textarea", "select"].includes(tag);
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        openHomeModal();
        return;
      }
      if ($("bookReader").open) return;
      if (e.key === "Escape") {
        if (document.querySelector("dialog[open]")) return;
        const anyOpen = Array.from(document.querySelectorAll(".modal-backdrop")).some(
          (m) => !m.classList.contains("hidden")
        );
        if (anyOpen) closeAllModals();
        else if (state.view !== "room") setView("room");
        return;
      }
      if (state.view === "mdeditor") return;
      if (!typing && !e.ctrlKey && !e.metaKey) {
        if (e.key === "1") setView("room");
        else if (e.key === "2") setView("scrivania");
        else if (e.key === "3") setView("mobile");
        else if (e.key === "4") setView("scaffale");
        else if (e.key === "ArrowLeft") {
          if (state.view === "room") setView("collegamenti");
          else if (state.view === "destra") setView("room");
        } else if (e.key === "ArrowRight") {
          if (state.view === "room") setView("destra");
          else if (state.view === "sinistra" || state.view === "collegamenti") setView("room");
        }
      }
    });
  }

  // I comandi sulla scena reagiscono al contatto iniziale, prima che la
  // prospettiva animata possa spostare il bersaglio sotto il puntatore.
  function bindSceneControls() {
    const controls = [];
    const artwork = document.querySelector(".wall-artwork");
    const artworkActions = artwork.querySelector(".artwork-actions");
    const artworkHit = document.createElement("div");
    artworkHit.className = "artwork-screen-controls";
    artworkHit.setAttribute("aria-label", "Comandi del quadro");
    artworkHit.appendChild(artworkActions);
    document.body.appendChild(artworkHit);
    artworkHit.addEventListener("click", event => {
      if (!event.target.closest("button")) $("changeArtwork").click();
    });
    function alignArtworkControls(view, lowerLimit) {
      const rect = artwork.getBoundingClientRect();
      const visible = view === "room" && rect.width > 0 && rect.height > 0 &&
        rect.right > 0 && rect.left < innerWidth && rect.bottom > 0 && rect.top < lowerLimit;
      artworkHit.hidden = !visible;
      if (!visible) return;
      const left = Math.max(0, rect.left), top = Math.max(0, rect.top);
      Object.assign(artworkHit.style, {
        left: left + "px", top: top + "px",
        width: Math.min(innerWidth, rect.right) - left + "px",
        height: Math.min(lowerLimit, rect.bottom) - top + "px"
      });
    }
    function activate(id, label, action) {
      const element = $(id);
      if (!element) return;
      // I controlli 3D restano nella parete. Un pulsante sul piano dello
      // schermo ne segue la proiezione e riceve i clic anche in WebView2.
      const hit = document.createElement("button");
      hit.type = "button";
      hit.className = "scene-hit-target";
      hit.dataset.sceneControl = id;
      hit.setAttribute("aria-label", label);
      hit.title = label;
      if (id === "roomLightSwitch") hit.setAttribute("role", "switch");
      if (!["shelfSceneTarget", "cabinetBody", "shelfTimerClock"].includes(id)) {
        element.setAttribute("aria-hidden", "true");
        element.tabIndex = -1;
      }
      hit.addEventListener("click", event => {
        event.stopPropagation();
        action(event);
        if (id === "roomLightSwitch") {
          hit.setAttribute("aria-checked", String(!document.body.classList.contains("room-light-off")));
        }
      });
      if (id === "roomLightSwitch") hit.setAttribute("aria-checked", "true");
      document.body.appendChild(hit);
      controls.push({element, hit});
      return hit;
    }
    // Il bersaglio sul piano dello schermo segue lo scaffale durante
    // l'animazione della prospettiva e riceve il clic in tutta la sua area.
    const shelfHit = activate("shelfSceneTarget", "Apri Scaffale", () => {
      document.querySelector('.hud-btn[data-view-target="scaffale"]').click();
    });
    activate("shelfTimerClock", "Orologio e timer", () => $("shelfTimerClock").click());
    activate("shelfRadio", "Apri radio", () => $("shelfRadio").click());
    function mobileSpineAt(event) {
      if (!state.cabinetOpen || !event || (event.type === "click" && !event.detail)) return null;
      return Array.from(document.querySelectorAll("#cabinetBody .binder-spine")).find(el => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && event.clientX >= r.left && event.clientX <= r.right &&
          event.clientY >= r.top && event.clientY <= r.bottom;
      });
    }
    const mobileHit = activate("cabinetBody", "Apri Mobile", event => {
      const spine = mobileSpineAt(event);
      if (spine) {
        const binder = state.binders.find(b => String(b.id) === spine.dataset.binderId);
        if (binder) { openBinderModal(binder); return; }
      }
      document.querySelector('.hud-btn[data-view-target="mobile"]').click();
    });
    if (mobileHit) {
      mobileHit.addEventListener("pointermove", event => {
        const spine = mobileSpineAt(event);
        mobileHit.title = spine?.getAttribute("aria-label") || "Apri Mobile";
        mobileHit.setAttribute("aria-label", spine ? "Apri " + mobileHit.title : "Apri Mobile");
      });
    }
    if (shelfHit) {
      shelfHit.addEventListener("pointermove", event => {
        const spine = Array.from(document.querySelectorAll("#shelfSceneTarget .binder-spine"))
          .find(el => {
            const r = el.getBoundingClientRect();
            return event.clientX >= r.left && event.clientX <= r.right &&
              event.clientY >= r.top && event.clientY <= r.bottom;
          });
        shelfHit.title = spine?.getAttribute("aria-label") || "Apri Scaffale";
      });
    }
    activate("roomLightSwitch", "Luce della stanza", () => {
      const off = document.body.classList.toggle("room-light-off");
      $("roomLightSwitch").setAttribute("aria-checked", String(!off));
      $("roomLightSwitch").title = off ? "Accendi la luce della stanza" : "Spegni la luce della stanza";
    });
    ["cabinetDoorLeft", "cabinetDoorRight", "btnToggleCabinet"].forEach(id =>
      activate(id, "Apri o chiudi ante", () => setCabinetOpen(!state.cabinetOpen))
    );
    function alignControls() {
      const view = document.body.dataset.view;
      const desk = document.querySelector(".desk-surface");
      const lowerLimit = desk && document.body.dataset.deskHidden !== "true"
        ? Math.min(innerHeight, desk.getBoundingClientRect().top) : innerHeight;
      alignArtworkControls(view, lowerLimit);
      const bounds = controls.map(({element}) => element.getBoundingClientRect());
      for (const [index, {hit}] of controls.entries()) {
        const rect = bounds[index];
        const control = hit.dataset.sceneControl;
        const doorControl = control === "cabinetDoorLeft" || control === "cabinetDoorRight";
        const visible = !(doorControl && state.cabinetOpen) &&
          (control === "cabinetBody" ? (view === "room" || view === "scaffale") :
          control === "shelfSceneTarget" ? view === "room" :
          ["shelfTimerClock", "shelfRadio"].includes(control) ? (view === "room" || view === "scaffale") : (view === "room" || view === "mobile")) &&
          rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.left < innerWidth &&
          rect.bottom > 0 && rect.top < lowerLimit;
        hit.hidden = !visible;
        if (!visible) continue;
        const left = Math.max(0, rect.left), top = Math.max(0, rect.top);
        Object.assign(hit.style, {
          left: left + "px", top: top + "px",
          width: Math.min(innerWidth, rect.right) - left + "px",
          height: Math.min(lowerLimit, rect.bottom) - top + "px"
        });
      }
      requestAnimationFrame(alignControls);
    }
    requestAnimationFrame(alignControls);
  }

  bindSceneControls();
  async function checkReleaseInfo() {
    try {
      const info = await api("/api/release-status");
      $("currentAppVersion").textContent = info.current;
      const available = Boolean(info.update_available);
      $("btnOpenHelp").classList.toggle("release-available", available);
      $("btnOpenHelp").title = available ? "Nuova versione " + info.latest + " disponibile" : "Guida e informazioni su MyDigitalArchive";
      $("btnOpenHelp").setAttribute("aria-label", $("btnOpenHelp").title);
      $("releaseInfo").classList.toggle("release-available", available);
      $("openReleasePage").hidden = !available;
      $("releaseStatus").textContent = !info.latest ? "Impossibile verificare GitHub al momento."
        : !info.comparable ? "Ultima release disponibile " + info.latest + "."
        : available ? "Nuova versione disponibile " + info.latest
        : "Ultima release " + info.latest + ". La versione installata è aggiornata.";
      $("openReleasePage").onclick = async () => {
        try {
          await api("/api/tools/open-url", {method: "POST", body: {url: info.url}});
        } catch (err) { toast(err.message, true); }
      };
    } catch {
      $("releaseStatus").textContent = "Impossibile verificare la versione al momento.";
    }
  }
  checkReleaseInfo();
  setInterval(checkReleaseInfo, 3600000);
  // Init
  try {
    applyTheme(localStorage.getItem("archivio_theme") || "studio");
  } catch (_) {
    applyTheme("studio");
  }
  updateWindowSky();
  updateDeskClock();
  setInterval(updateWindowSky, 60000);
  setInterval(renderDeadlineCalendar, 60000);
  setInterval(updateDeskClock, 1000);
  bindEvents();
  if (new URLSearchParams(location.search).has("search")) openHomeModal();
  initParallax();
  initDustCanvas();
  loadBootstrap();
})();

