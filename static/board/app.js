(() => {
  "use strict";

  // ==================== CONSTANTS & HELPERS ====================
  const NODE_META = {
    photo:    { badge: "📸 Foto / Scena", defaultW: 230, defaultH: 250 },
    note:     { badge: "📝 Nota", defaultW: 210, defaultH: 150 },
    core:     { badge: "🎯 Idea Centrale", defaultW: 250, defaultH: 135 },
    person:   { badge: "👤 Soggetto", defaultW: 220, defaultH: 135 },
    evidence: { badge: "🔍 Evidenza", defaultW: 220, defaultH: 135 },
    cause:    { badge: "⚠️ Causa / Problema", defaultW: 230, defaultH: 140 },
    solution: { badge: "✅ Soluzione / Azione", defaultW: 230, defaultH: 140 },
    location: { badge: "📍 Luogo / Mappa", defaultW: 235, defaultH: 150 },
    resource: { badge: "🧰 Risorsa / Asset", defaultW: 230, defaultH: 145 },
    device:   { badge: "💻 PC / Server", defaultW: 230, defaultH: 145 },
    phone:    { badge: "📱 Telefono", defaultW: 225, defaultH: 145 },
    network:  { badge: "🌐 Internet / Rete", defaultW: 230, defaultH: 145 },
    symbol:   { badge: "⭐ Simbolo", defaultW: 86, defaultH: 86 }
  };

  const STAMPS = {
    "": "",
    verified: "VERIFICATO",
    suspect: "SOSPETTO",
    rootcause: "CAUSA RADICE",
    resolved: "RISOLTO",
    hypothesis: "IPOTESI"
  };

  const SYMBOLS = [
    "⭐", "❗", "❓", "🔥", "🎯",
    "🔑", "🔒", "⚠️", "💡", "⚡",
    "📌", "🕒", "💰", "📞", "🎥",
    "🧬", "🛡️", "🚀", "❌", "✅"
  ];

  const COLOR_TO_MARKER = {
    "#e63946": "url(#arrow-red)",
    "#3a86ff": "url(#arrow-blue)",
    "#2ec4b6": "url(#arrow-green)",
    "#ffbe0b": "url(#arrow-yellow)",
    "#9b5de5": "url(#arrow-purple)",
    "#e5e7eb": "url(#arrow-white)"
  };

  const uid = (prefix = "id") => `${prefix}_${Math.random().toString(36).slice(2, 9)}`;
  const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

  // ==================== STATE ====================
  let boardsList = [];
  let board = null;
  let authState = { authenticated: false, role: "user", displayName: "", userId: "", isDefaultPin: false, clientInfo: {} };
  let caseFilter = { status: "all", urgentOnly: false, query: "" };
  let searchScope = "current"; // current | all
  let view = { x: window.innerWidth / 2, y: window.innerHeight / 2, zoom: 1 };
  let activeTool = "select"; // select | pan | connect
  let defaultEdgeColor = "#e63946";
  let defaultEdgeCurve = "catenary";

  let selectedNodeIds = new Set();
  let selectedZoneId = null;
  let selectedEdgeId = null;
  let focusNodeId = null;

  let historyStack = [];
  let redoStack = [];
  let saveTimer = null;

  // Interaction state
  let dragState = null;
  let spacePressed = false;
  let lastMouseWorld = { x: 0, y: 0 };

  // ==================== DOM REFS ====================
  const $ = (sel) => document.querySelector(sel);
  const viewport = $("#viewport");
  const world = $("#world");
  const zonesLayer = $("#zonesLayer");
  const edgesLayer = $("#edgesLayer");
  const nodesLayer = $("#nodesLayer");
  const marqueeBox = $("#marqueeBox");
  const inspector = $("#inspector");
  const inspectorTitle = $("#inspectorTitle");
  const inspectorContent = $("#inspectorContent");
  const boardTitleInput = $("#boardTitleInput");
  const saveIndicator = $("#saveIndicator");
  const themeSelect = $("#themeSelect");
  const zoomLabel = $("#zoomLabel");
  const minimapCanvas = $("#minimapCanvas");
  const minimapCtx = minimapCanvas.getContext("2d");

  // ==================== API & PERSISTENCE ====================
  const isAdmin = () => authState.role === "admin";
  const canEdit = () => isAdmin() || (board && board.permission === "edit");

  async function apiFetch(url, options = {}) {
    const res = await fetch(url, {
      headers: { "Content-Type": "application/json", ...(options.headers || {}) },
      ...options
    });
    if (res.status === 401) {
      showAuthGate(authState.clientInfo);
      throw new Error("Non autenticato");
    }
    if (!res.ok) {
      let msg = `HTTP ${res.status}`;
      try { const j = await res.json(); if (j.error) msg = j.error; } catch {}
      throw new Error(msg);
    }
    return res.json();
  }

  async function refreshBoardsList() {
    const data = await apiFetch("/api/police/boards");
    boardsList = data.boards || [];
  }

  async function loadBoard(id) {
    if (saveTimer !== null) await saveCurrentBoard();
    const data = await apiFetch(`/api/police/boards/${encodeURIComponent(id)}`);
    setActiveBoard(data, true);
    if (window.parent !== window) window.parent.postMessage({type:"archive-board-activity", id:data.id, label:data.title}, location.origin);
  }

  async function createBoardFromTemplate(tplId) {
    const tpl = window.BOARD_TEMPLATES.find((t) => t.id === tplId)
      || window.BOARD_TEMPLATES.find((t) => t.id === "blank")
      || window.BOARD_TEMPLATES[0];
    const data = tpl.build();
    data.id = uid("board");
    data.updatedAt = Date.now();
    await apiFetch("/api/police/boards", { method: "POST", body: JSON.stringify(data) });
    await refreshBoardsList();
    setActiveBoard(data, true);
  }

  async function saveCurrentBoard() {
    clearTimeout(saveTimer);
    saveTimer = null;
    if (!board || !canEdit()) return;
    const current = board;
    saveIndicator.textContent = "Salvataggio...";
    saveIndicator.classList.add("saving");
    try {
      await apiFetch(`/api/police/boards/${encodeURIComponent(current.id)}`, {
        method: "PUT", body: JSON.stringify(current)
      });
      const entry = boardsList.find((b) => b.id === current.id);
      if (entry) entry.title = current.title;
      if (board === current && !saveTimerPending()) {
        saveIndicator.textContent = "Salvato";
        saveIndicator.classList.remove("saving");
      }
    } catch (err) {
      if (board === current) {
        saveIndicator.textContent = "Errore salvataggio";
        saveIndicator.classList.remove("saving");
      }
    }
  }

  function saveTimerPending() { return saveTimer !== null; }

  function scheduleSave() {
    if (!board || !canEdit()) return;
    saveIndicator.textContent = "Salvataggio...";
    saveIndicator.classList.add("saving");
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { saveTimer = null; saveCurrentBoard(); }, 450);
  }

  function setActiveBoard(data, resetHistory = false) {
    board = {
      id: data.id || uid("board"),
      title: data.title || "Lavagna",
      code: data.code || "",
      mode: data.mode || "investigation",
      status: data.status || "open",
      urgent: !!data.urgent,
      summary: data.summary || "",
      theme: data.theme || "corkboard",
      permission: data.permission || (isAdmin() ? "edit" : "view"),
      zones: data.zones || [],
      nodes: data.nodes || [],
      edges: data.edges || []
    };
    const ro = !canEdit();
    document.body.classList.toggle("readonly-mode", ro);
    $("#readOnlyBadge").classList.toggle("hidden", !ro);
    boardTitleInput.disabled = ro;
    $("#btnSaveBoard").disabled = ro;
    selectedNodeIds.clear();
    selectedZoneId = null;
    selectedEdgeId = null;
    focusNodeId = null;
    if (resetHistory) {
      historyStack = [];
      redoStack = [];
    }
    boardTitleInput.value = board.title;
    applyTheme(board.theme);
    renderAll();
    fitAll(false);
    updateInspector();
  }

  function applyTheme(theme) {
    document.body.classList.remove("theme-corkboard", "theme-midnight", "theme-studio");
    document.body.classList.add(`theme-${theme || "corkboard"}`);
    themeSelect.value = theme || "corkboard";
  }

  // ==================== UNDO / REDO ====================
  function pushHistory() {
    if (!board) return;
    historyStack.push(JSON.stringify({
      zones: board.zones,
      nodes: board.nodes,
      edges: board.edges
    }));
    if (historyStack.length > 50) historyStack.shift();
    redoStack = [];
  }

  function undo() {
    if (!historyStack.length || !board) return;
    redoStack.push(JSON.stringify({ zones: board.zones, nodes: board.nodes, edges: board.edges }));
    const prev = JSON.parse(historyStack.pop());
    board.zones = prev.zones;
    board.nodes = prev.nodes;
    board.edges = prev.edges;
    selectedNodeIds.clear();
    selectedEdgeId = null;
    selectedZoneId = null;
    renderAll();
    updateInspector();
    scheduleSave();
  }

  function redo() {
    if (!redoStack.length || !board) return;
    historyStack.push(JSON.stringify({ zones: board.zones, nodes: board.nodes, edges: board.edges }));
    const next = JSON.parse(redoStack.pop());
    board.zones = next.zones;
    board.nodes = next.nodes;
    board.edges = next.edges;
    selectedNodeIds.clear();
    selectedEdgeId = null;
    selectedZoneId = null;
    renderAll();
    updateInspector();
    scheduleSave();
  }

  // ==================== COORDINATES & CAMERA ====================
  function screenToWorld(sx, sy) {
    return {
      x: (sx - view.x) / view.zoom,
      y: (sy - view.y) / view.zoom
    };
  }

  function applyTransform() {
    world.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`;
    zoomLabel.textContent = `${Math.round(view.zoom * 100)}%`;
    renderMinimap();
  }

  function zoomAt(factor, cx, cy) {
    const newZoom = clamp(view.zoom * factor, 0.15, 3.0);
    const ratio = newZoom / view.zoom;
    view.x = cx - (cx - view.x) * ratio;
    view.y = cy - (cy - view.y) * ratio;
    view.zoom = newZoom;
    applyTransform();
  }

  function panView(dx, dy) {
    // Mantiene lo spostamento coerente rispetto al contenuto anche a zoom diversi.
    view.x += dx * view.zoom;
    view.y += dy * view.zoom;
    applyTransform();
  }

  function fitAll(animate = true) {
    if (!board) return;
    const items = [...board.nodes, ...board.zones];
    if (!items.length) {
      view = { x: window.innerWidth / 2, y: window.innerHeight / 2, zoom: 1 };
      applyTransform();
      return;
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    items.forEach((it) => {
      minX = Math.min(minX, it.x);
      minY = Math.min(minY, it.y);
      maxX = Math.max(maxX, it.x + it.w);
      maxY = Math.max(maxY, it.y + it.h);
    });
    const pad = 110;
    const bw = Math.max(200, maxX - minX + pad * 2);
    const bh = Math.max(200, maxY - minY + pad * 2);
    const vw = window.innerWidth - 130;
    const vh = window.innerHeight - 90;
    const targetZoom = clamp(Math.min(vw / bw, vh / bh), 0.2, 1.35);
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    view.zoom = targetZoom;
    view.x = window.innerWidth / 2 - cx * targetZoom;
    view.y = (window.innerHeight + 40) / 2 - cy * targetZoom;
    if (animate) {
      world.style.transition = "transform 0.28s cubic-bezier(0.22, 1, 0.36, 1)";
      setTimeout(() => (world.style.transition = ""), 300);
    }
    applyTransform();
  }

  function flyToNode(node) {
    const cx = node.x + node.w / 2;
    const cy = node.y + node.h / 2;
    view.zoom = Math.max(view.zoom, 0.95);
    view.x = window.innerWidth / 2 - cx * view.zoom;
    view.y = window.innerHeight / 2 - cy * view.zoom;
    world.style.transition = "transform 0.3s cubic-bezier(0.22, 1, 0.36, 1)";
    setTimeout(() => (world.style.transition = ""), 320);
    applyTransform();
  }

  // ==================== RENDERING ====================
  function renderAll() {
    renderZones();
    renderNodes();
    renderEdges();
    applyTransform();
  }

  function getFocusSets() {
    if (!focusNodeId || !board) return null;
    const nodes = new Set([focusNodeId]);
    const edges = new Set();
    board.edges.forEach((e) => {
      if (e.from === focusNodeId || e.to === focusNodeId) {
        edges.add(e.id);
        nodes.add(e.from);
        nodes.add(e.to);
      }
    });
    return { nodes, edges };
  }

  function renderZones() {
    zonesLayer.innerHTML = "";
    if (!board) return;
    board.zones.forEach((z) => {
      const el = document.createElement("div");
      el.className = "board-zone" + (selectedZoneId === z.id ? " selected" : "");
      el.dataset.zoneId = z.id;
      el.style.left = `${z.x}px`;
      el.style.top = `${z.y}px`;
      el.style.width = `${z.w}px`;
      el.style.height = `${z.h}px`;
      if (z.color) el.style.background = z.color;

      const label = document.createElement("div");
      label.className = "zone-label";
      label.textContent = z.title || "Zona";
      el.appendChild(label);

      const resize = document.createElement("div");
      resize.className = "resize-handle";
      resize.dataset.resizeZone = z.id;
      el.appendChild(resize);

      zonesLayer.appendChild(el);
    });
  }

  function renderNodes() {
    nodesLayer.innerHTML = "";
    if (!board) return;
    const focus = getFocusSets();

    board.nodes.forEach((n) => {
      const el = document.createElement("div");
      const isSelected = selectedNodeIds.has(n.id);
      const isDimmed = focus && !focus.nodes.has(n.id);

      let variantClass = "node-card";
      if (n.type === "photo") variantClass = "node-photo";
      else if (n.type === "note") variantClass = "node-note";
      else if (n.type === "core") variantClass = "node-core";
      else if (n.type === "symbol") variantClass = "node-symbol";
      else if (n.type === "location") variantClass = "node-card node-location-accent";
      else if (n.type === "resource") variantClass = "node-card node-resource-accent";
      else if (["device", "phone", "network"].includes(n.type)) variantClass = "node-card node-tech-accent";

      el.className = `board-node ${variantClass}${isSelected ? " selected" : ""}${isDimmed ? " dimmed" : ""}`;
      el.dataset.nodeId = n.id;
      el.style.left = `${n.x}px`;
      el.style.top = `${n.y}px`;
      el.style.width = `${n.w}px`;
      el.style.height = `${n.h}px`;

      if (n.type === "note" && n.color) {
        el.style.background = n.color;
      } else if (n.type !== "photo" && n.type !== "core" && n.type !== "symbol" && n.color) {
        el.style.background = n.color;
      }

      // Pushpin
      if (n.type !== "symbol") {
        const pin = document.createElement("div");
        pin.className = "node-pin";
        pin.style.setProperty("--pin-color", n.pinColor || "#e63946");
        el.appendChild(pin);
      }

      // Connection ports
      ["top", "right", "bottom", "left"].forEach((pos) => {
        const port = document.createElement("div");
        port.className = `port port-${pos}`;
        port.dataset.portNode = n.id;
        el.appendChild(port);
      });

      if (n.type === "symbol") {
        const glyph = document.createElement("div");
        glyph.className = "symbol-glyph";
        glyph.textContent = n.symbol || "⭐";
        el.appendChild(glyph);
        if (n.title) {
          const cap = document.createElement("div");
          cap.className = "symbol-caption";
          cap.textContent = n.title;
          el.appendChild(cap);
        }
      } else {
        // Header row: badge + stamp
        const header = document.createElement("div");
        header.className = "node-header-row";
        const badge = document.createElement("span");
        badge.className = "node-badge";
        badge.textContent = (NODE_META[n.type] || NODE_META.evidence).badge;
        header.appendChild(badge);

        if (n.stamp && STAMPS[n.stamp]) {
          const st = document.createElement("span");
          st.className = `stamp-pill stamp-${n.stamp}`;
          st.textContent = STAMPS[n.stamp];
          header.appendChild(st);
        }
        el.appendChild(header);

        // Photo media
        if (n.type === "photo") {
          const wrap = document.createElement("div");
          wrap.className = "node-photo-img-wrap";
          if (n.image) {
            const img = document.createElement("img");
            img.src = n.image;
            img.alt = n.title || "Immagine";
            wrap.appendChild(img);
          } else {
            wrap.innerHTML = `<span style="color:#64748b;font-size:12px;">Nessuna immagine</span>`;
          }
          const zoomBtn = document.createElement("button");
          zoomBtn.className = "photo-zoom-btn";
          zoomBtn.textContent = "🔍 Ingrandisci";
          zoomBtn.title = "Apri in modale";
          zoomBtn.addEventListener("mousedown", (ev) => ev.stopPropagation());
          zoomBtn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            openLightbox(n.id);
          });
          wrap.appendChild(zoomBtn);
          el.appendChild(wrap);
        }

        // Title & Text
        if (n.title) {
          const title = document.createElement("div");
          title.className = "node-title";
          title.textContent = n.title;
          el.appendChild(title);
        }
        if (n.text && n.type !== "photo") {
          const body = document.createElement("div");
          body.className = "node-body";
          body.textContent = n.text;
          el.appendChild(body);
        }

        if (n.metaInfo && n.type !== "photo") {
          const metaEl = document.createElement("div");
          metaEl.style.fontSize = "11px";
          metaEl.style.color = "#93c5fd";
          metaEl.style.marginTop = "4px";
          metaEl.textContent = n.metaInfo;
          el.appendChild(metaEl);
        }

        // Footer link / map / details
        const hasMap = !!(n.locationName || (n.lat && n.lng));
        if (n.link || hasMap || (n.type === "photo" && n.text)) {
          const footer = document.createElement("div");
          footer.className = "node-footer-row";
          const leftGroup = document.createElement("div");
          leftGroup.style.display = "flex";
          leftGroup.style.gap = "4px";
          if (n.link) {
            const a = document.createElement("a");
            a.className = "node-link-pill";
            a.href = n.link;
            a.target = "_blank";
            a.rel = "noopener noreferrer";
            a.textContent = "🔗 Link";
            a.addEventListener("mousedown", (e) => e.stopPropagation());
            leftGroup.appendChild(a);
          }
          if (hasMap) {
            const mapBtn = document.createElement("button");
            mapBtn.className = "node-link-pill";
            mapBtn.style.border = "none";
            mapBtn.style.cursor = "pointer";
            mapBtn.textContent = "🗺️ Mappa";
            mapBtn.title = "Apri posizione su Mappa Open";
            mapBtn.addEventListener("mousedown", (ev) => ev.stopPropagation());
            mapBtn.addEventListener("click", (ev) => {
              ev.stopPropagation();
              openLightbox(n.id);
            });
            leftGroup.appendChild(mapBtn);
          }
          footer.appendChild(leftGroup);

          if ((n.type === "photo" && n.text) || hasMap) {
            const detailBtn = document.createElement("button");
            detailBtn.className = "node-link-pill";
            detailBtn.style.border = "none";
            detailBtn.style.cursor = "pointer";
            detailBtn.textContent = "📄 Dettagli";
            detailBtn.addEventListener("mousedown", (ev) => ev.stopPropagation());
            detailBtn.addEventListener("click", (ev) => {
              ev.stopPropagation();
              openLightbox(n.id);
            });
            footer.appendChild(detailBtn);
          }
          el.appendChild(footer);
        }
      }

      // Resize handle
      const resize = document.createElement("div");
      resize.className = "resize-handle";
      resize.dataset.resizeNode = n.id;
      el.appendChild(resize);

      nodesLayer.appendChild(el);
    });
  }

  function getAnchorPoint(node) {
    return {
      x: node.x + node.w / 2,
      y: node.type === "symbol" ? node.y + node.h / 2 : node.y + 8
    };
  }

  function computeEdgePath(p1, p2, curveType) {
    const x1 = p1.x, y1 = p1.y;
    const x2 = p2.x, y2 = p2.y;
    const dx = x2 - x1;
    const dy = y2 - y1;
    const dist = Math.hypot(dx, dy);

    if (curveType === "straight") {
      return {
        d: `M ${x1} ${y1} L ${x2} ${y2}`,
        mx: (x1 + x2) / 2,
        my: (y1 + y2) / 2
      };
    }
    if (curveType === "bezier") {
      const cOffset = Math.max(40, Math.abs(dx) * 0.45);
      const d = `M ${x1} ${y1} C ${x1 + cOffset} ${y1}, ${x2 - cOffset} ${y2}, ${x2} ${y2}`;
      return { d, mx: (x1 + x2) / 2, my: (y1 + y2) / 2 };
    }
    // Default: catenary hanging string
    const sag = Math.min(95, Math.max(18, dist * 0.16));
    const cx = (x1 + x2) / 2;
    const cy = (y1 + y2) / 2 + sag;
    const d = `M ${x1} ${y1} Q ${cx} ${cy} ${x2} ${y2}`;
    // Midpoint of quadratic bezier at t=0.5
    const mx = 0.25 * x1 + 0.5 * cx + 0.25 * x2;
    const my = 0.25 * y1 + 0.5 * cy + 0.25 * y2;
    return { d, mx, my };
  }

  function renderEdges() {
    // Preserve <defs>
    const defs = edgesLayer.querySelector("defs");
    edgesLayer.innerHTML = "";
    if (defs) edgesLayer.appendChild(defs);
    if (!board) return;

    const focus = getFocusSets();
    const nodeMap = new Map(board.nodes.map((n) => [n.id, n]));

    board.edges.forEach((e) => {
      const n1 = nodeMap.get(e.from);
      const n2 = nodeMap.get(e.to);
      if (!n1 || !n2) return;

      const p1 = getAnchorPoint(n1);
      const p2 = getAnchorPoint(n2);
      const { d, mx, my } = computeEdgePath(p1, p2, e.curve || "catenary");

      const g = document.createElementNS("http://www.w3.org/2000/svg", "g");
      const isSelected = selectedEdgeId === e.id;
      const isDimmed = focus && !focus.edges.has(e.id);
      g.setAttribute("class", `edge-group${isSelected ? " selected" : ""}${isDimmed ? " dimmed" : ""}`);
      g.dataset.edgeId = e.id;

      const shadow = document.createElementNS("http://www.w3.org/2000/svg", "path");
      shadow.setAttribute("class", "edge-shadow");
      shadow.setAttribute("d", d);

      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("class", "edge-path");
      path.setAttribute("d", d);
      path.setAttribute("stroke", e.color || "#e63946");
      if (e.style === "dashed") path.setAttribute("stroke-dasharray", "8 6");
      else if (e.style === "dotted") path.setAttribute("stroke-dasharray", "3 6");
      if (e.arrow) {
        path.setAttribute("marker-end", COLOR_TO_MARKER[e.color] || "url(#arrow-red)");
      }

      const hit = document.createElementNS("http://www.w3.org/2000/svg", "path");
      hit.setAttribute("class", "edge-hit");
      hit.setAttribute("d", d);

      g.appendChild(shadow);
      g.appendChild(path);
      g.appendChild(hit);

      if (e.label) {
        const w = Math.max(44, e.label.length * 7.2 + 16);
        const rect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
        rect.setAttribute("class", "edge-label-bg");
        rect.setAttribute("x", mx - w / 2);
        rect.setAttribute("y", my - 11);
        rect.setAttribute("width", w);
        rect.setAttribute("height", 22);

        const text = document.createElementNS("http://www.w3.org/2000/svg", "text");
        text.setAttribute("class", "edge-label-text");
        text.setAttribute("x", mx);
        text.setAttribute("y", my);
        text.textContent = e.label;

        g.appendChild(rect);
        g.appendChild(text);
      }

      edgesLayer.appendChild(g);
    });
  }

  // ==================== MINIMAP ====================
  function renderMinimap() {
    const cw = minimapCanvas.width;
    const ch = minimapCanvas.height;
    minimapCtx.clearRect(0, 0, cw, ch);
    if (!board) return;

    const items = [...board.nodes, ...board.zones];
    let minX = -600, minY = -400, maxX = 600, maxY = 400;
    items.forEach((it) => {
      minX = Math.min(minX, it.x - 100);
      minY = Math.min(minY, it.y - 100);
      maxX = Math.max(maxX, it.x + it.w + 100);
      maxY = Math.max(maxY, it.y + it.h + 100);
    });
    const spanX = maxX - minX;
    const spanY = maxY - minY;
    const scale = Math.min(cw / spanX, ch / spanY);
    const ox = (cw - spanX * scale) / 2 - minX * scale;
    const oy = (ch - spanY * scale) / 2 - minY * scale;

    // Zones
    board.zones.forEach((z) => {
      minimapCtx.fillStyle = "rgba(255,255,255,0.08)";
      minimapCtx.fillRect(z.x * scale + ox, z.y * scale + oy, z.w * scale, z.h * scale);
    });

    // Edges
    const nodeMap = new Map(board.nodes.map((n) => [n.id, n]));
    board.edges.forEach((e) => {
      const a = nodeMap.get(e.from), b = nodeMap.get(e.to);
      if (!a || !b) return;
      minimapCtx.strokeStyle = e.color || "#e63946";
      minimapCtx.lineWidth = 1;
      minimapCtx.beginPath();
      minimapCtx.moveTo((a.x + a.w / 2) * scale + ox, (a.y + a.h / 2) * scale + oy);
      minimapCtx.lineTo((b.x + b.w / 2) * scale + ox, (b.y + b.h / 2) * scale + oy);
      minimapCtx.stroke();
    });

    // Nodes
    board.nodes.forEach((n) => {
      minimapCtx.fillStyle = selectedNodeIds.has(n.id) ? "#3a86ff" : (n.pinColor || "#e2e8f0");
      minimapCtx.fillRect(n.x * scale + ox, n.y * scale + oy, Math.max(3, n.w * scale), Math.max(3, n.h * scale));
    });

    // Current viewport rect
    const tl = screenToWorld(0, 0);
    const br = screenToWorld(window.innerWidth, window.innerHeight);
    minimapCtx.strokeStyle = "#facc15";
    minimapCtx.lineWidth = 1.5;
    minimapCtx.strokeRect(
      tl.x * scale + ox,
      tl.y * scale + oy,
      (br.x - tl.x) * scale,
      (br.y - tl.y) * scale
    );
  }

  // ==================== INSPECTOR ====================
  function updateInspector() {
    if (selectedNodeIds.size === 1) {
      const nodeId = [...selectedNodeIds][0];
      const n = board.nodes.find((item) => item.id === nodeId);
      if (!n) return hideInspector();
      inspector.classList.remove("hidden");
      inspectorTitle.textContent = (NODE_META[n.type] || NODE_META.evidence).badge;

      inspectorContent.innerHTML = `
        <div class="field-group">
          <label>Titolo</label>
          <input id="insTitle" type="text" value="${escapeAttr(n.title || "")}" />
        </div>
        ${n.type !== "symbol" ? `
        <div class="field-group">
          <label>Descrizione / Note</label>
          <textarea id="insText">${escapeHtml(n.text || "")}</textarea>
        </div>` : `
        <div class="field-group">
          <label>Simbolo</label>
          <input id="insSymbol" type="text" value="${escapeAttr(n.symbol || "⭐")}" />
        </div>`}
        ${n.type === "photo" ? `
        <div class="field-group">
          <label>Immagine</label>
          <div style="display:flex;gap:6px;">
            <button id="insUploadImg" class="btn btn-primary-soft" style="flex:1;">📁 Carica File</button>
            <button id="insOpenModal" class="btn btn-ghost">🔍 Modale</button>
          </div>
          <input id="insImgUrl" type="url" placeholder="Oppure incolla URL immagine..." value="${escapeAttr((n.image || "").startsWith("data:") ? "" : (n.image || ""))}" />
        </div>` : ""}
        <div class="field-group">
          <label>Dettagli Tecnici / Risorsa (IP, Tel, Ruolo, Budget)</label>
          <input id="insMetaInfo" type="text" placeholder="es. +39 333... / 192.168.1.5 / Resp. IT" value="${escapeAttr(n.metaInfo || "")}" />
        </div>
        <div class="field-group">
          <label>Posizione su Mappa Open (OpenStreetMap)</label>
          <div style="display:flex;gap:5px;">
            <input id="insLocName" type="text" placeholder="Indirizzo o città (es. Roma, Via Nazionale)" value="${escapeAttr(n.locationName || "")}" />
            <button id="insGeoFind" class="btn btn-primary-soft" title="Cerca coordinate su OpenStreetMap">🔎</button>
          </div>
          <div style="display:flex;gap:5px;margin-top:4px;">
            <input id="insLat" type="text" placeholder="Latitudine" value="${escapeAttr(n.lat || "")}" />
            <input id="insLng" type="text" placeholder="Longitudine" value="${escapeAttr(n.lng || "")}" />
          </div>
        </div>
        <div class="field-group">
          <label>Link Esterno (opzionale)</label>
          <input id="insLink" type="url" placeholder="https://..." value="${escapeAttr(n.link || "")}" />
        </div>
        <div class="field-group">
          <label>Tag (separati da virgola)</label>
          <input id="insTags" type="text" placeholder="es. movente, urgente, fase1" value="${escapeAttr((n.tags || []).join(", "))}" />
        </div>
        <div class="field-group">
          <label>Timbro Stato</label>
          <select id="insStamp">
            <option value="">Nessuno</option>
            <option value="verified" ${n.stamp === "verified" ? "selected" : ""}>VERIFICATO</option>
            <option value="suspect" ${n.stamp === "suspect" ? "selected" : ""}>SOSPETTO</option>
            <option value="rootcause" ${n.stamp === "rootcause" ? "selected" : ""}>CAUSA RADICE</option>
            <option value="resolved" ${n.stamp === "resolved" ? "selected" : ""}>RISOLTO</option>
            <option value="hypothesis" ${n.stamp === "hypothesis" ? "selected" : ""}>IPOTESI</option>
          </select>
        </div>
        <div class="field-group">
          <label>Colore Puntina</label>
          <div class="color-dots" id="insPinColors">
            ${["#e63946", "#3a86ff", "#2ec4b6", "#ffbe0b", "#9b5de5", "#e5e7eb"].map((c) =>
              `<button class="color-dot ${(n.pinColor || "#e63946") === c ? "active" : ""}" data-pin="${c}" style="--c:${c}"></button>`
            ).join("")}
          </div>
        </div>
        ${n.type === "note" ? `
        <div class="field-group">
          <label>Colore Post-it</label>
          <div class="color-dots" id="insNoteColors">
            ${["#fef08a", "#fecaca", "#bbf7d0", "#bae6fd", "#e9d5ff"].map((c) =>
              `<button class="color-dot ${(n.color || "#fef08a") === c ? "active" : ""}" data-notecolor="${c}" style="--c:${c}"></button>`
            ).join("")}
          </div>
        </div>` : ""}
        <div class="inspector-actions">
          <button id="insFocusBtn" class="btn btn-primary-soft" style="flex:1;">🎯 Isola Collegamenti</button>
          <button id="insDeleteNode" class="btn btn-danger-ghost">🗑️ Elimina</button>
        </div>
      `;

      $("#insTitle").addEventListener("input", (e) => { n.title = e.target.value; renderNodes(); scheduleSave(); });
      if ($("#insText")) $("#insText").addEventListener("input", (e) => { n.text = e.target.value; renderNodes(); scheduleSave(); });
      if ($("#insSymbol")) $("#insSymbol").addEventListener("input", (e) => { n.symbol = e.target.value; renderNodes(); scheduleSave(); });
      $("#insMetaInfo").addEventListener("input", (e) => { n.metaInfo = e.target.value; renderNodes(); scheduleSave(); });
      $("#insLocName").addEventListener("input", (e) => { n.locationName = e.target.value; renderNodes(); scheduleSave(); });
      $("#insLat").addEventListener("input", (e) => { n.lat = e.target.value.trim(); renderNodes(); scheduleSave(); });
      $("#insLng").addEventListener("input", (e) => { n.lng = e.target.value.trim(); renderNodes(); scheduleSave(); });
      $("#insGeoFind").addEventListener("click", async () => {
        const q = $("#insLocName").value.trim();
        if (!q) return;
        try {
          const r = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(q)}`);
          const arr = await r.json();
          if (arr && arr[0]) {
            n.lat = Number(arr[0].lat).toFixed(5);
            n.lng = Number(arr[0].lon).toFixed(5);
            $("#insLat").value = n.lat;
            $("#insLng").value = n.lng;
            renderNodes();
            scheduleSave();
          } else {
            alert("Località non trovata su OpenStreetMap.");
          }
        } catch {
          alert("Impossibile contattare OpenStreetMap (verifica connessione internet).");
        }
      });
      $("#insLink").addEventListener("input", (e) => { n.link = e.target.value.trim(); renderNodes(); scheduleSave(); });
      $("#insTags").addEventListener("input", (e) => {
        n.tags = e.target.value.split(",").map((s) => s.trim()).filter(Boolean);
        scheduleSave();
      });
      $("#insStamp").addEventListener("change", (e) => { pushHistory(); n.stamp = e.target.value; renderNodes(); scheduleSave(); });

      if ($("#insUploadImg")) {
        $("#insUploadImg").addEventListener("click", () => {
          $("#imageFileInput").dataset.targetNode = n.id;
          $("#imageFileInput").click();
        });
        $("#insOpenModal").addEventListener("click", () => openLightbox(n.id));
        $("#insImgUrl").addEventListener("change", (e) => {
          if (e.target.value.trim()) {
            pushHistory();
            n.image = e.target.value.trim();
            renderNodes();
            scheduleSave();
          }
        });
      }

      inspectorContent.querySelectorAll("[data-pin]").forEach((btn) => {
        btn.addEventListener("click", () => {
          pushHistory();
          n.pinColor = btn.dataset.pin;
          renderNodes();
          updateInspector();
          scheduleSave();
        });
      });

      inspectorContent.querySelectorAll("[data-notecolor]").forEach((btn) => {
        btn.addEventListener("click", () => {
          pushHistory();
          n.color = btn.dataset.notecolor;
          renderNodes();
          updateInspector();
          scheduleSave();
        });
      });

      $("#insFocusBtn").addEventListener("click", () => toggleFocusOnNode(n.id));
      $("#insDeleteNode").addEventListener("click", deleteSelection);
      return;
    }

    if (selectedEdgeId) {
      const e = board.edges.find((item) => item.id === selectedEdgeId);
      if (!e) return hideInspector();
      inspector.classList.remove("hidden");
      inspectorTitle.textContent = "🧶 Filo / Collegamento";
      inspectorContent.innerHTML = `
        <div class="field-group">
          <label>Etichetta sul filo</label>
          <input id="insEdgeLabel" type="text" placeholder="es. finanzia, causa, alibi..." value="${escapeAttr(e.label || "")}" />
        </div>
        <div class="field-group">
          <label>Colore del filo</label>
          <div class="color-dots">
            ${["#e63946", "#3a86ff", "#2ec4b6", "#ffbe0b", "#9b5de5", "#e5e7eb"].map((c) =>
              `<button class="color-dot ${(e.color || "#e63946") === c ? "active" : ""}" data-ecolor="${c}" style="--c:${c}"></button>`
            ).join("")}
          </div>
        </div>
        <div class="field-group">
          <label>Tratto</label>
          <select id="insEdgeStyle">
            <option value="solid" ${e.style === "solid" ? "selected" : ""}>Continuo (Certo)</option>
            <option value="dashed" ${e.style === "dashed" ? "selected" : ""}>Tratteggiato (Ipotesi)</option>
            <option value="dotted" ${e.style === "dotted" ? "selected" : ""}>Punteggiato (Debole)</option>
          </select>
        </div>
        <div class="field-group">
          <label>Geometria</label>
          <select id="insEdgeCurve">
            <option value="catenary" ${(e.curve || "catenary") === "catenary" ? "selected" : ""}>Filo Morbido</option>
            <option value="straight" ${e.curve === "straight" ? "selected" : ""}>Linea Tesa</option>
            <option value="bezier" ${e.curve === "bezier" ? "selected" : ""}>Curva Schema</option>
          </select>
        </div>
        <label style="display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer;">
          <input id="insEdgeArrow" type="checkbox" ${e.arrow ? "checked" : ""} /> Mostra freccia direzionale
        </label>
        <div class="inspector-actions">
          <button id="insFlipEdge" class="btn btn-ghost" style="flex:1;">⇄ Inverti</button>
          <button id="insDeleteEdge" class="btn btn-danger-ghost">🗑️ Elimina</button>
        </div>
      `;
      $("#insEdgeLabel").addEventListener("input", (ev) => { e.label = ev.target.value; renderEdges(); scheduleSave(); });
      inspectorContent.querySelectorAll("[data-ecolor]").forEach((btn) => {
        btn.addEventListener("click", () => {
          pushHistory();
          e.color = btn.dataset.ecolor;
          renderEdges();
          updateInspector();
          scheduleSave();
        });
      });
      $("#insEdgeStyle").addEventListener("change", (ev) => { pushHistory(); e.style = ev.target.value; renderEdges(); scheduleSave(); });
      $("#insEdgeCurve").addEventListener("change", (ev) => { pushHistory(); e.curve = ev.target.value; renderEdges(); scheduleSave(); });
      $("#insEdgeArrow").addEventListener("change", (ev) => { pushHistory(); e.arrow = ev.target.checked; renderEdges(); scheduleSave(); });
      $("#insFlipEdge").addEventListener("click", () => {
        pushHistory();
        [e.from, e.to] = [e.to, e.from];
        renderEdges();
        scheduleSave();
      });
      $("#insDeleteEdge").addEventListener("click", deleteSelection);
      return;
    }

    if (selectedZoneId) {
      const z = board.zones.find((item) => item.id === selectedZoneId);
      if (!z) return hideInspector();
      inspector.classList.remove("hidden");
      inspectorTitle.textContent = "⬛ Zona / Gruppo";
      inspectorContent.innerHTML = `
        <div class="field-group">
          <label>Nome Zona</label>
          <input id="insZoneTitle" type="text" value="${escapeAttr(z.title || "")}" />
        </div>
        <div class="field-group">
          <label>Colore Sfondo</label>
          <div class="color-dots">
            ${[
              "rgba(230, 57, 70, 0.12)",
              "rgba(58, 134, 255, 0.12)",
              "rgba(46, 196, 182, 0.12)",
              "rgba(255, 190, 11, 0.12)",
              "rgba(15, 23, 42, 0.22)"
            ].map((c) => `<button class="color-dot" data-zcolor="${c}" style="--c:${c}"></button>`).join("")}
          </div>
        </div>
        <div class="inspector-actions">
          <button id="insDeleteZone" class="btn btn-danger-ghost" style="width:100%;">🗑️ Elimina Zona</button>
        </div>
      `;
      $("#insZoneTitle").addEventListener("input", (ev) => { z.title = ev.target.value; renderZones(); scheduleSave(); });
      inspectorContent.querySelectorAll("[data-zcolor]").forEach((btn) => {
        btn.addEventListener("click", () => { pushHistory(); z.color = btn.dataset.zcolor; renderZones(); scheduleSave(); });
      });
      $("#insDeleteZone").addEventListener("click", deleteSelection);
      return;
    }

    hideInspector();
  }

  function hideInspector() {
    inspector.classList.add("hidden");
  }

  // ==================== NODE & EDGE CREATION ====================
  function addNode(type, opts = {}) {
    if (!board || !canEdit()) return null;
    pushHistory();
    const meta = NODE_META[type] || NODE_META.evidence;
    const center = screenToWorld(window.innerWidth / 2, window.innerHeight / 2);
    const jitter = () => (Math.random() - 0.5) * 40;
    const node = {
      id: uid("n"),
      type,
      x: opts.x ?? (center.x - meta.defaultW / 2 + jitter()),
      y: opts.y ?? (center.y - meta.defaultH / 2 + jitter()),
      w: opts.w ?? meta.defaultW,
      h: opts.h ?? meta.defaultH,
      title: opts.title ?? (type === "symbol" ? "" : "Nuovo Elemento"),
      text: opts.text ?? "",
      image: opts.image ?? "",
      symbol: opts.symbol ?? "⭐",
      color: opts.color ?? (type === "note" ? "#fef08a" : ""),
      pinColor: opts.pinColor ?? defaultEdgeColor,
      stamp: "",
      tags: [],
      link: ""
    };
    board.nodes.push(node);
    selectedNodeIds = new Set([node.id]);
    selectedEdgeId = null;
    selectedZoneId = null;
    renderAll();
    updateInspector();
    scheduleSave();
    return node;
  }

  function addZone() {
    if (!board || !canEdit()) return;
    pushHistory();
    const center = screenToWorld(window.innerWidth / 2, window.innerHeight / 2);
    const z = {
      id: uid("z"),
      x: center.x - 180,
      y: center.y - 130,
      w: 360,
      h: 260,
      title: "Nuovo Gruppo",
      color: "rgba(58, 134, 255, 0.12)"
    };
    board.zones.push(z);
    selectedNodeIds.clear();
    selectedEdgeId = null;
    selectedZoneId = z.id;
    renderAll();
    updateInspector();
    scheduleSave();
  }

  function addEdge(fromId, toId) {
    if (!board || !canEdit() || fromId === toId) return;
    const exists = board.edges.some((e) => (e.from === fromId && e.to === toId) || (e.from === toId && e.to === fromId));
    if (exists) return;
    pushHistory();
    const edge = {
      id: uid("e"),
      from: fromId,
      to: toId,
      color: defaultEdgeColor,
      style: "solid",
      curve: defaultEdgeCurve,
      arrow: true,
      label: ""
    };
    board.edges.push(edge);
    selectedNodeIds.clear();
    selectedZoneId = null;
    selectedEdgeId = edge.id;
    renderEdges();
    renderMinimap();
    updateInspector();
    scheduleSave();
  }

  function deleteSelection() {
    if (!board || !canEdit()) return;
    if (selectedNodeIds.size) {
      pushHistory();
      board.nodes = board.nodes.filter((n) => !selectedNodeIds.has(n.id));
      board.edges = board.edges.filter((e) => !selectedNodeIds.has(e.from) && !selectedNodeIds.has(e.to));
      if (focusNodeId && selectedNodeIds.has(focusNodeId)) focusNodeId = null;
      selectedNodeIds.clear();
    } else if (selectedEdgeId) {
      pushHistory();
      board.edges = board.edges.filter((e) => e.id !== selectedEdgeId);
      selectedEdgeId = null;
    } else if (selectedZoneId) {
      pushHistory();
      board.zones = board.zones.filter((z) => z.id !== selectedZoneId);
      selectedZoneId = null;
    } else {
      return;
    }
    renderAll();
    updateInspector();
    scheduleSave();
  }

  // ==================== FOCUS MODE ====================
  function toggleFocusOnNode(nodeId = null) {
    const target = nodeId || (selectedNodeIds.size === 1 ? [...selectedNodeIds][0] : null);
    if (focusNodeId && (!target || focusNodeId === target)) {
      focusNodeId = null;
    } else if (target) {
      focusNodeId = target;
    } else {
      focusNodeId = null;
    }
    $("#btnFocusToggle").classList.toggle("active-toggle", !!focusNodeId);
    renderNodes();
    renderEdges();
  }

  // ==================== IMAGE UPLOAD / PASTE / DROP ====================
  async function uploadImageDataUrl(dataUrl) {
    try {
      const res = await apiFetch("/api/police/upload", {
        method: "POST",
        body: JSON.stringify({ dataUrl, caseId: board?.id || "" })
      });
      return res.url;
    } catch {
      return dataUrl; // Fallback if offline
    }
  }

  function handleImageFiles(files, dropPosWorld = null) {
    Array.from(files).forEach((file, idx) => {
      if (!file.type.startsWith("image/")) return;
      const reader = new FileReader();
      reader.onload = async () => {
        const url = await uploadImageDataUrl(reader.result);
        const targetId = $("#imageFileInput").dataset.targetNode;
        if (targetId && idx === 0) {
          delete $("#imageFileInput").dataset.targetNode;
          const n = board.nodes.find((item) => item.id === targetId);
          if (n) {
            pushHistory();
            n.image = url;
            renderNodes();
            scheduleSave();
            return;
          }
        }
        const pos = dropPosWorld || screenToWorld(window.innerWidth / 2, window.innerHeight / 2);
        addNode("photo", {
          x: pos.x - 115 + idx * 24,
          y: pos.y - 125 + idx * 24,
          title: file.name.replace(/\.[^.]+$/, ""),
          image: url
        });
      };
      reader.readAsDataURL(file);
    });
  }

  // ==================== LIGHTBOX MODAL ====================
  function openLightbox(nodeId) {
    const n = board.nodes.find((item) => item.id === nodeId);
    if (!n) return;
    $("#lbBadge").textContent = (NODE_META[n.type] || NODE_META.evidence).badge;
    $("#lbTitle").textContent = n.title || "Senza Titolo";
    const stampEl = $("#lbStamp");
    if (n.stamp && STAMPS[n.stamp]) {
      stampEl.textContent = STAMPS[n.stamp];
      stampEl.className = `stamp-pill stamp-${n.stamp}`;
      stampEl.classList.remove("hidden");
    } else {
      stampEl.classList.add("hidden");
    }

    const linkEl = $("#lbExtLink");
    if (n.link) {
      linkEl.href = n.link;
      linkEl.classList.remove("hidden");
    } else {
      linkEl.classList.add("hidden");
    }

    const mediaPane = $("#lbMediaPane");
    if (n.image) {
      $("#lbImage").src = n.image;
      mediaPane.classList.remove("hidden");
    } else {
      mediaPane.classList.add("hidden");
    }

    const mapLinkEl = $("#lbMapLink");
    const mapPane = $("#lbMapPane");
    if (n.lat && n.lng) {
      const lat = parseFloat(n.lat), lng = parseFloat(n.lng);
      const osmUrl = `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lng}#map=16/${lat}/${lng}`;
      const bbox = `${lng - 0.008},${lat - 0.005},${lng + 0.008},${lat + 0.005}`;
      $("#lbMapFrame").src = `https://www.openstreetmap.org/export/embed.html?bbox=${bbox}&layer=mapnik&marker=${lat},${lng}`;
      mapLinkEl.href = osmUrl;
      mapLinkEl.classList.remove("hidden");
      mapPane.classList.remove("hidden");
    } else if (n.locationName) {
      mapLinkEl.href = `https://www.openstreetmap.org/search?query=${encodeURIComponent(n.locationName)}`;
      mapLinkEl.classList.remove("hidden");
      mapPane.classList.add("hidden");
    } else {
      mapLinkEl.classList.add("hidden");
      mapPane.classList.add("hidden");
    }

    $("#lbText").textContent = n.text || "Nessuna descrizione inserita.";
    const tagsEl = $("#lbTags");
    tagsEl.innerHTML = "";
    if (n.tags && n.tags.length) {
      $("#lbTagsWrap").classList.remove("hidden");
      n.tags.forEach((t) => {
        const chip = document.createElement("span");
        chip.className = "tag-chip";
        chip.textContent = `#${t}`;
        tagsEl.appendChild(chip);
      });
    } else {
      $("#lbTagsWrap").classList.add("hidden");
    }

    const conns = board.edges.filter((e) => e.from === n.id || e.to === n.id);
    $("#lbConnCount").textContent = String(conns.length);
    const connList = $("#lbConnections");
    connList.innerHTML = "";
    const nodeMap = new Map(board.nodes.map((item) => [item.id, item]));
    conns.forEach((e) => {
      const otherId = e.from === n.id ? e.to : e.from;
      const other = nodeMap.get(otherId);
      if (!other) return;
      const row = document.createElement("div");
      row.className = "lb-conn-item";
      row.innerHTML = `
        <span><span style="color:${e.color};">●</span> ${escapeHtml(other.title || "Elemento")}</span>
        <small style="color:#94a3b8;">${escapeHtml(e.label || "collegato")}</small>
      `;
      row.addEventListener("click", () => {
        $("#lightboxModal").classList.add("hidden");
        selectedNodeIds = new Set([other.id]);
        renderNodes();
        updateInspector();
        flyToNode(other);
      });
      connList.appendChild(row);
    });

    $("#lightboxModal").classList.remove("hidden");
  }

  // ==================== POINTER / CANVAS INTERACTIONS ====================
  function setTool(tool) {
    activeTool = tool;
    document.querySelectorAll(".tool-btn").forEach((b) => b.classList.toggle("active", b.dataset.tool === tool));
    viewport.classList.toggle("mode-pan", tool === "pan");
    viewport.classList.toggle("mode-connect", tool === "connect");
    document.body.classList.toggle("connecting", tool === "connect");
  }

  viewport.addEventListener("mousedown", (e) => {
    // Close popovers
    $("#symbolPopover").classList.add("hidden");
    $("#exportDropdown").classList.add("hidden");

    const worldPos = screenToWorld(e.clientX, e.clientY);

    // Middle click or Space+Left or Pan tool -> Pan
    if (e.button === 1 || (e.button === 0 && (spacePressed || activeTool === "pan"))) {
      dragState = { type: "pan", startX: e.clientX, startY: e.clientY, origX: view.x, origY: view.y };
      viewport.classList.add("panning");
      return;
    }
    if (e.button !== 0) return;

    // Resize node
    const resizeNodeId = e.target.dataset?.resizeNode;
    if (resizeNodeId && canEdit()) {
      const n = board.nodes.find((item) => item.id === resizeNodeId);
      if (!n) return;
      pushHistory();
      dragState = { type: "resizeNode", node: n, startX: worldPos.x, startY: worldPos.y, origW: n.w, origH: n.h };
      return;
    }

    // Resize zone
    const resizeZoneId = e.target.dataset?.resizeZone;
    if (resizeZoneId && canEdit()) {
      const z = board.zones.find((item) => item.id === resizeZoneId);
      if (!z) return;
      pushHistory();
      dragState = { type: "resizeZone", zone: z, startX: worldPos.x, startY: worldPos.y, origW: z.w, origH: z.h };
      return;
    }

    // Port connection drag
    const portNodeId = e.target.dataset?.portNode;
    if (portNodeId && canEdit()) {
      startTempWire(portNodeId, worldPos);
      return;
    }

    // Node click / drag / connect
    const nodeEl = e.target.closest(".board-node");
    if (nodeEl) {
      const nid = nodeEl.dataset.nodeId;
      if (activeTool === "connect" && canEdit()) {
        startTempWire(nid, worldPos);
        return;
      }
      if (e.shiftKey) {
        if (selectedNodeIds.has(nid)) selectedNodeIds.delete(nid);
        else selectedNodeIds.add(nid);
      } else if (!selectedNodeIds.has(nid)) {
        selectedNodeIds = new Set([nid]);
      }
      selectedEdgeId = null;
      selectedZoneId = null;
      syncSelectionClasses();
      updateInspector();

      if (canEdit()) {
        const snapshot = [...selectedNodeIds].map((id) => {
          const node = board.nodes.find((item) => item.id === id);
          return { node, origX: node.x, origY: node.y };
        });
        dragState = { type: "moveNodes", startX: worldPos.x, startY: worldPos.y, items: snapshot, moved: false };
      }
      return;
    }

    // Edge click
    const edgeEl = e.target.closest(".edge-group");
    if (edgeEl) {
      selectedEdgeId = edgeEl.dataset.edgeId;
      selectedNodeIds.clear();
      selectedZoneId = null;
      renderAll();
      updateInspector();
      return;
    }

    // Zone click / drag
    const zoneEl = e.target.closest(".board-zone");
    if (zoneEl) {
      const zid = zoneEl.dataset.zoneId;
      const z = board.zones.find((item) => item.id === zid);
      selectedZoneId = zid;
      selectedNodeIds.clear();
      selectedEdgeId = null;
      renderAll();
      updateInspector();
      if (canEdit()) {
        dragState = { type: "moveZone", zone: z, startX: worldPos.x, startY: worldPos.y, origX: z.x, origY: z.y, moved: false };
      }
      return;
    }

    // Empty canvas -> Marquee select
    if (!e.shiftKey) selectedNodeIds.clear();
    selectedEdgeId = null;
    selectedZoneId = null;
    renderAll();
    updateInspector();
    dragState = { type: "marquee", startSX: e.clientX, startSY: e.clientY, startWX: worldPos.x, startWY: worldPos.y };
    marqueeBox.style.left = `${e.clientX}px`;
    marqueeBox.style.top = `${e.clientY}px`;
    marqueeBox.style.width = "0px";
    marqueeBox.style.height = "0px";
    marqueeBox.classList.remove("hidden");
  });

  function syncSelectionClasses() {
    nodesLayer.querySelectorAll(".board-node").forEach((el) => {
      el.classList.toggle("selected", selectedNodeIds.has(el.dataset.nodeId));
    });
    zonesLayer.querySelectorAll(".board-zone").forEach((el) => {
      el.classList.toggle("selected", selectedZoneId === el.dataset.zoneId);
    });
    edgesLayer.querySelectorAll(".edge-group").forEach((el) => {
      el.classList.toggle("selected", selectedEdgeId === el.dataset.edgeId);
    });
    renderMinimap();
  }

  function startTempWire(fromNodeId, worldPos) {
    const line = document.createElementNS("http://www.w3.org/2000/svg", "path");
    line.setAttribute("stroke", defaultEdgeColor);
    line.setAttribute("stroke-width", "3");
    line.setAttribute("stroke-dasharray", "6 4");
    line.setAttribute("fill", "none");
    edgesLayer.appendChild(line);
    dragState = { type: "connect", fromId: fromNodeId, tempLine: line };
    updateTempWire(worldPos);
  }

  function updateTempWire(worldPos) {
    const n1 = board.nodes.find((item) => item.id === dragState.fromId);
    if (!n1) return;
    const p1 = getAnchorPoint(n1);
    const { d } = computeEdgePath(p1, worldPos, defaultEdgeCurve);
    dragState.tempLine.setAttribute("d", d);
  }

  window.addEventListener("mousemove", (e) => {
    const worldPos = screenToWorld(e.clientX, e.clientY);
    lastMouseWorld = worldPos;
    if (!dragState) return;

    if (dragState.type === "pan") {
      view.x = dragState.origX + (e.clientX - dragState.startX);
      view.y = dragState.origY + (e.clientY - dragState.startY);
      applyTransform();
    } else if (dragState.type === "moveNodes") {
      const dx = worldPos.x - dragState.startX;
      const dy = worldPos.y - dragState.startY;
      if (!dragState.moved && (Math.abs(dx) > 2 || Math.abs(dy) > 2)) {
        pushHistory();
        dragState.moved = true;
      }
      dragState.items.forEach(({ node, origX, origY }) => {
        node.x = origX + dx;
        node.y = origY + dy;
        const el = nodesLayer.querySelector(`[data-node-id="${node.id}"]`);
        if (el) {
          el.style.left = `${node.x}px`;
          el.style.top = `${node.y}px`;
        }
      });
      renderEdges();
      renderMinimap();
    } else if (dragState.type === "moveZone") {
      const dx = worldPos.x - dragState.startX;
      const dy = worldPos.y - dragState.startY;
      if (!dragState.moved && (Math.abs(dx) > 2 || Math.abs(dy) > 2)) {
        pushHistory();
        dragState.moved = true;
      }
      dragState.zone.x = dragState.origX + dx;
      dragState.zone.y = dragState.origY + dy;
      renderZones();
      renderMinimap();
    } else if (dragState.type === "resizeNode") {
      dragState.node.w = Math.max(80, dragState.origW + (worldPos.x - dragState.startX));
      dragState.node.h = Math.max(70, dragState.origH + (worldPos.y - dragState.startY));
      renderNodes();
      renderEdges();
    } else if (dragState.type === "resizeZone") {
      dragState.zone.w = Math.max(180, dragState.origW + (worldPos.x - dragState.startX));
      dragState.zone.h = Math.max(140, dragState.origH + (worldPos.y - dragState.startY));
      renderZones();
    } else if (dragState.type === "connect") {
      updateTempWire(worldPos);
    } else if (dragState.type === "marquee") {
      const x = Math.min(dragState.startSX, e.clientX);
      const y = Math.min(dragState.startSY, e.clientY);
      const w = Math.abs(e.clientX - dragState.startSX);
      const h = Math.abs(e.clientY - dragState.startSY);
      marqueeBox.style.left = `${x}px`;
      marqueeBox.style.top = `${y}px`;
      marqueeBox.style.width = `${w}px`;
      marqueeBox.style.height = `${h}px`;
    }
  });

  window.addEventListener("mouseup", (e) => {
    if (!dragState) return;
    if (dragState.type === "pan") {
      viewport.classList.remove("panning");
    } else if ((dragState.type === "moveNodes" || dragState.type === "moveZone") && dragState.moved) {
      scheduleSave();
    } else if (dragState.type === "resizeNode" || dragState.type === "resizeZone") {
      scheduleSave();
    } else if (dragState.type === "connect") {
      dragState.tempLine.remove();
      const targetNode = document.elementFromPoint(e.clientX, e.clientY)?.closest(".board-node");
      if (targetNode) {
        addEdge(dragState.fromId, targetNode.dataset.nodeId);
      }
    } else if (dragState.type === "marquee") {
      marqueeBox.classList.add("hidden");
      const endW = screenToWorld(e.clientX, e.clientY);
      const minX = Math.min(dragState.startWX, endW.x);
      const maxX = Math.max(dragState.startWX, endW.x);
      const minY = Math.min(dragState.startWY, endW.y);
      const maxY = Math.max(dragState.startWY, endW.y);
      if (maxX - minX > 6 && maxY - minY > 6) {
        board.nodes.forEach((n) => {
          if (n.x + n.w > minX && n.x < maxX && n.y + n.h > minY && n.y < maxY) {
            selectedNodeIds.add(n.id);
          }
        });
        renderNodes();
        updateInspector();
      }
    }
    dragState = null;
  });

  viewport.addEventListener("dblclick", (e) => {
    const nodeEl = e.target.closest(".board-node");
    if (!nodeEl) return;
    const n = board.nodes.find((item) => item.id === nodeEl.dataset.nodeId);
    if (!n) return;
    if (n.type === "photo" || n.image) {
      openLightbox(n.id);
    } else {
      selectedNodeIds = new Set([n.id]);
      updateInspector();
      const titleInput = $("#insTitle");
      if (titleInput) titleInput.focus();
    }
  });

  viewport.addEventListener("wheel", (e) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.1 : 0.9;
    zoomAt(factor, e.clientX, e.clientY);
  }, { passive: false });

  // Minimap click-to-pan
  minimapCanvas.addEventListener("mousedown", (e) => {
    if (!board) return;
    const rect = minimapCanvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const items = [...board.nodes, ...board.zones];
    let minX = -600, minY = -400, maxX = 600, maxY = 400;
    items.forEach((it) => {
      minX = Math.min(minX, it.x - 100);
      minY = Math.min(minY, it.y - 100);
      maxX = Math.max(maxX, it.x + it.w + 100);
      maxY = Math.max(maxY, it.y + it.h + 100);
    });
    const spanX = maxX - minX, spanY = maxY - minY;
    const scale = Math.min(minimapCanvas.width / spanX, minimapCanvas.height / spanY);
    const ox = (minimapCanvas.width - spanX * scale) / 2 - minX * scale;
    const oy = (minimapCanvas.height - spanY * scale) / 2 - minY * scale;
    const wx = (mx - ox) / scale;
    const wy = (my - oy) / scale;
    view.x = window.innerWidth / 2 - wx * view.zoom;
    view.y = window.innerHeight / 2 - wy * view.zoom;
    applyTransform();
  });

  // ==================== DRAG & DROP / PASTE ====================
  window.addEventListener("dragover", (e) => {
    if (e.dataTransfer?.types?.includes("Files")) {
      e.preventDefault();
      $("#dropOverlay").classList.remove("hidden");
    }
  });
  window.addEventListener("dragleave", (e) => {
    if (e.target === $("#dropOverlay")) $("#dropOverlay").classList.add("hidden");
  });
  window.addEventListener("drop", (e) => {
    $("#dropOverlay").classList.add("hidden");
    if (e.dataTransfer?.files?.length) {
      e.preventDefault();
      handleImageFiles(e.dataTransfer.files, screenToWorld(e.clientX, e.clientY));
    }
  });
  window.addEventListener("paste", (e) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const files = [];
    for (const item of items) {
      if (item.type.startsWith("image/")) files.push(item.getAsFile());
    }
    if (files.length) handleImageFiles(files, lastMouseWorld);
  });

  // ==================== KEYBOARD SHORTCUTS ====================
  window.addEventListener("keydown", (e) => {
    if (e.code === "Space" && !isTyping()) {
      spacePressed = true;
      viewport.classList.add("mode-pan");
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
      e.preventDefault();
      openSearchModal();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      undo();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
      e.preventDefault();
      redo();
      return;
    }
    if (isTyping()) return;

    if (e.key.toLowerCase() === "v") setTool("select");
    else if (e.key.toLowerCase() === "h") setTool("pan");
    else if (e.key.toLowerCase() === "c") setTool("connect");
    else if (e.key === "0") fitAll();
    else if (e.key.toLowerCase() === "f") toggleFocusOnNode();
    else if (e.key === "Delete" || e.key === "Backspace") deleteSelection();
    else if (e.key === "Escape") {
      document.querySelectorAll(".modal-backdrop").forEach((m) => m.classList.add("hidden"));
      $("#symbolPopover").classList.add("hidden");
      if (focusNodeId) toggleFocusOnNode(null);
    }
  });

  window.addEventListener("keyup", (e) => {
    if (e.code === "Space") {
      spacePressed = false;
      if (activeTool !== "pan") viewport.classList.remove("mode-pan");
    }
  });

  function isTyping() {
    const tag = document.activeElement?.tagName;
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || document.activeElement?.isContentEditable;
  }

  // ==================== EXPORT PNG / JSON ====================
  function exportJson() {
    if (!board) return;
    const blob = new Blob([JSON.stringify(board, null, 2)], { type: "application/json" });
    downloadBlob(blob, `${(board.title || "policeboard").replace(/\s+/g, "_")}.json`);
  }

  async function exportPng() {
    if (!board) return;
    const items = [...board.nodes, ...board.zones];
    if (!items.length) return;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    items.forEach((it) => {
      minX = Math.min(minX, it.x);
      minY = Math.min(minY, it.y);
      maxX = Math.max(maxX, it.x + it.w);
      maxY = Math.max(maxY, it.y + it.h);
    });
    const pad = 80;
    const w = Math.ceil(maxX - minX + pad * 2);
    const h = Math.ceil(maxY - minY + pad * 2);
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");

    // Background
    ctx.fillStyle = board.theme === "studio" ? "#f1f5f9" : (board.theme === "midnight" ? "#0b101b" : "#6f4e30");
    ctx.fillRect(0, 0, w, h);
    ctx.translate(-minX + pad, -minY + pad);

    // Zones
    board.zones.forEach((z) => {
      ctx.fillStyle = z.color || "rgba(255,255,255,0.08)";
      ctx.fillRect(z.x, z.y, z.w, z.h);
      ctx.strokeStyle = "rgba(255,255,255,0.35)";
      ctx.setLineDash([8, 6]);
      ctx.strokeRect(z.x, z.y, z.w, z.h);
      ctx.setLineDash([]);
      ctx.fillStyle = "#ffffff";
      ctx.font = "bold 13px sans-serif";
      ctx.fillText(z.title || "", z.x + 12, z.y - 6);
    });

    // Edges
    const nodeMap = new Map(board.nodes.map((n) => [n.id, n]));
    board.edges.forEach((e) => {
      const a = nodeMap.get(e.from), b = nodeMap.get(e.to);
      if (!a || !b) return;
      const p1 = getAnchorPoint(a), p2 = getAnchorPoint(b);
      ctx.strokeStyle = e.color || "#e63946";
      ctx.lineWidth = 3;
      if (e.style === "dashed") ctx.setLineDash([8, 6]);
      else if (e.style === "dotted") ctx.setLineDash([3, 6]);
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      if ((e.curve || "catenary") === "catenary") {
        const sag = Math.min(95, Math.max(18, Math.hypot(p2.x - p1.x, p2.y - p1.y) * 0.16));
        ctx.quadraticCurveTo((p1.x + p2.x) / 2, (p1.y + p2.y) / 2 + sag, p2.x, p2.y);
      } else {
        ctx.lineTo(p2.x, p2.y);
      }
      ctx.stroke();
      ctx.setLineDash([]);
    });

    // Nodes
    for (const n of board.nodes) {
      ctx.fillStyle = n.type === "note" ? (n.color || "#fef08a") : (n.type === "photo" ? "#f8fafc" : "#1e293b");
      ctx.fillRect(n.x, n.y, n.w, n.h);
      ctx.strokeStyle = "rgba(255,255,255,0.25)";
      ctx.strokeRect(n.x, n.y, n.w, n.h);

      if (n.type === "photo" && n.image) {
        try {
          const img = await loadImg(n.image);
          ctx.drawImage(img, n.x + 10, n.y + 28, n.w - 20, Math.max(60, n.h - 75));
        } catch {}
      }

      ctx.fillStyle = (n.type === "note" || n.type === "photo") ? "#0f172a" : "#f8fafc";
      ctx.font = "bold 14px sans-serif";
      ctx.fillText((n.type === "symbol" ? `${n.symbol} ` : "") + (n.title || ""), n.x + 12, n.y + (n.type === "photo" ? n.h - 24 : 34), n.w - 24);
    }

    canvas.toBlob((blob) => {
      if (blob) downloadBlob(blob, `${(board.title || "policeboard").replace(/\s+/g, "_")}.png`);
    });
  }

  function exportDocx() {
    if (!board) return;
    window.location.href = `/api/police/cases/${encodeURIComponent(board.id)}/export-docx`;
  }

  function exportSvg() {
    if (!board) return;
    const items = [...board.nodes, ...board.zones];
    if (!items.length) return;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    items.forEach((it) => {
      minX = Math.min(minX, it.x);
      minY = Math.min(minY, it.y);
      maxX = Math.max(maxX, it.x + it.w);
      maxY = Math.max(maxY, it.y + it.h);
    });
    const pad = 80;
    const vw = Math.ceil(maxX - minX + pad * 2);
    const vh = Math.ceil(maxY - minY + pad * 2);
    const bg = board.theme === "studio" ? "#f1f5f9" : (board.theme === "midnight" ? "#0b101b" : "#6f4e30");
    const parts = [
      `<svg xmlns="http://www.w3.org/2000/svg" width="${vw}" height="${vh}" viewBox="${minX - pad} ${minY - pad} ${vw} ${vh}">`,
      `<rect x="${minX - pad}" y="${minY - pad}" width="${vw}" height="${vh}" fill="${bg}"/>`
    ];
    board.zones.forEach((z) => {
      parts.push(`<rect x="${z.x}" y="${z.y}" width="${z.w}" height="${z.h}" rx="14" fill="${z.color || "rgba(255,255,255,0.08)"}" stroke="rgba(255,255,255,0.35)" stroke-width="2" stroke-dasharray="8 6"/>`);
      parts.push(`<text x="${z.x + 12}" y="${z.y - 6}" fill="#fff" font-family="sans-serif" font-size="13" font-weight="bold">${escapeHtml(z.title || "")}</text>`);
    });
    const nodeMap = new Map(board.nodes.map((n) => [n.id, n]));
    board.edges.forEach((e) => {
      const a = nodeMap.get(e.from), b = nodeMap.get(e.to);
      if (!a || !b) return;
      const { d, mx, my } = computeEdgePath(getAnchorPoint(a), getAnchorPoint(b), e.curve || "catenary");
      const dash = e.style === "dashed" ? ' stroke-dasharray="8 6"' : (e.style === "dotted" ? ' stroke-dasharray="3 6"' : "");
      parts.push(`<path d="${d}" fill="none" stroke="${e.color || "#e63946"}" stroke-width="3"${dash}/>`);
      if (e.label) {
        parts.push(`<rect x="${mx - 45}" y="${my - 11}" width="90" height="22" rx="6" fill="#0f172a"/><text x="${mx}" y="${my + 4}" fill="#fff" font-family="sans-serif" font-size="11" text-anchor="middle">${escapeHtml(e.label)}</text>`);
      }
    });
    board.nodes.forEach((n) => {
      const fill = n.type === "note" ? (n.color || "#fef08a") : (n.type === "photo" ? "#f8fafc" : "#1e293b");
      const fg = (n.type === "note" || n.type === "photo") ? "#0f172a" : "#f8fafc";
      parts.push(`<rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="10" fill="${fill}" stroke="rgba(255,255,255,0.28)" stroke-width="1.5"/>`);
      parts.push(`<text x="${n.x + 12}" y="${n.y + 26}" fill="${fg}" font-family="sans-serif" font-size="13" font-weight="bold">${escapeHtml(n.title || n.symbol || "")}</text>`);
      if (n.text) {
        parts.push(`<text x="${n.x + 12}" y="${n.y + 46}" fill="${fg}" font-family="sans-serif" font-size="11" opacity="0.85">${escapeHtml(n.text.slice(0, 60))}</text>`);
      }
    });
    parts.push("</svg>");
    downloadBlob(new Blob([parts.join("")], { type: "image/svg+xml;charset=utf-8" }), `${(board.title || "policeboard").replace(/\s+/g, "_")}.svg`);
  }

  function loadImg(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = src;
    });
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // ==================== SEARCH MODAL ====================
  function openSearchModal() {
    $("#searchModal").classList.remove("hidden");
    $("#searchInput").value = "";
    renderSearchResults("");
    setTimeout(() => $("#searchInput").focus(), 40);
  }

  async function renderSearchResults(query) {
    const q = query.trim().toLowerCase();
    const resEl = $("#searchResults");
    resEl.innerHTML = "";
    if (searchScope === "all") {
      if (!q) {
        resEl.innerHTML = `<div style="padding:14px;color:#94a3b8;text-align:center;">Digita una parola chiave per cercare su tutti i casi accessibili...</div>`;
        return;
      }
      const data = await apiFetch(`/api/police/search?q=${encodeURIComponent(q)}`);
      if (!data.results.length) {
        resEl.innerHTML = `<div style="padding:14px;color:#94a3b8;text-align:center;">Nessun risultato trovato su tutti i casi</div>`;
        return;
      }
      data.results.forEach((item) => {
        const row = document.createElement("div");
        row.className = "search-item";
        row.innerHTML = `
          <div>
            <strong>${escapeHtml(item.title)}</strong>
            <div style="font-size:12px;color:#94a3b8;">${escapeHtml(item.snippet || "")}</div>
          </div>
          <span class="node-badge">${escapeHtml(item.caseCode || item.caseTitle)}</span>
        `;
        row.addEventListener("click", async () => {
          $("#searchModal").classList.add("hidden");
          if (!board || board.id !== item.caseId) await loadBoard(item.caseId);
          if (item.nodeId) {
            const target = board.nodes.find((n) => n.id === item.nodeId);
            if (target) {
              selectedNodeIds = new Set([target.id]);
              renderNodes();
              updateInspector();
              flyToNode(target);
            }
          }
        });
        resEl.appendChild(row);
      });
      return;
    }

    if (!board) return;
    const matches = board.nodes.filter((n) => {
      if (!q) return true;
      return (
        (n.title || "").toLowerCase().includes(q) ||
        (n.text || "").toLowerCase().includes(q) ||
        (n.locationName || "").toLowerCase().includes(q) ||
        (n.metaInfo || "").toLowerCase().includes(q) ||
        (n.tags || []).some((t) => t.toLowerCase().includes(q))
      );
    });
    if (!matches.length) {
      resEl.innerHTML = `<div style="padding:14px;color:#94a3b8;text-align:center;">Nessun risultato trovato nel caso corrente</div>`;
      return;
    }
    matches.slice(0, 25).forEach((n) => {
      const row = document.createElement("div");
      row.className = "search-item";
      row.innerHTML = `
        <div>
          <strong>${escapeHtml(n.title || "Senza titolo")}</strong>
          <div style="font-size:12px;color:#94a3b8;">${escapeHtml((n.text || n.locationName || n.metaInfo || "").slice(0, 70))}</div>
        </div>
        <span class="node-badge">${(NODE_META[n.type] || NODE_META.evidence).badge}</span>
      `;
      row.addEventListener("click", () => {
        $("#searchModal").classList.add("hidden");
        selectedNodeIds = new Set([n.id]);
        renderNodes();
        updateInspector();
        flyToNode(n);
      });
      resEl.appendChild(row);
    });
  }

  // ==================== UI WIRING ====================
  function bindUI() {
    // Tools
    document.querySelectorAll(".tool-btn").forEach((btn) => {
      btn.addEventListener("click", () => setTool(btn.dataset.tool));
    });

    // Default edge colors & curve
    $("#defaultEdgeColors").querySelectorAll(".color-dot").forEach((dot) => {
      dot.addEventListener("click", () => {
        $("#defaultEdgeColors").querySelectorAll(".color-dot").forEach((d) => d.classList.remove("active"));
        dot.classList.add("active");
        defaultEdgeColor = dot.dataset.color;
      });
    });
    $("#defaultEdgeCurve").addEventListener("change", (e) => {
      defaultEdgeCurve = e.target.value;
    });

    // Palette items
    document.querySelectorAll(".palette-item[data-add]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const type = btn.dataset.add;
        if (type === "zone") addZone();
        else if (type === "photo") {
          const created = addNode("photo", { title: "Nuova Foto / Scena" });
          $("#imageFileInput").dataset.targetNode = created.id;
          $("#imageFileInput").click();
        } else {
          const defaults = {
            note: { title: "Nota Rapida", text: "Scrivi qui i tuoi appunti..." },
            core: { title: "IDEA CENTRALE", text: "Punto di partenza da espandere." },
            person: { title: "Nome Soggetto", text: "Ruolo, relazioni, note..." },
            evidence: { title: "Nuova Evidenza", text: "Dettagli oggettivi o dati." },
            cause: { title: "Causa / Problema", text: "Fattore critico individuato." },
            solution: { title: "Soluzione / Azione", text: "Nuovo approccio risolutivo." },
            location: { title: "Luogo / Indirizzo", text: "Dettagli posizione o contesto geografico." },
            resource: { title: "Risorsa / Asset", text: "Disponibilità, ruolo o allocazione." },
            device: { title: "PC / Server", text: "Sistema operativo, ruolo, note tecniche." },
            phone: { title: "Telefono / Contatto", text: "Intestatario, operatore o note." },
            network: { title: "Account / Rete / URL", text: "Piattaforma, dominio o endpoint." }
          };
          addNode(type, defaults[type] || {});
        }
      });
    });

    // Symbol picker
    const symbolGrid = $("#symbolGrid");
    SYMBOLS.forEach((sym) => {
      const b = document.createElement("button");
      b.className = "symbol-choice";
      b.textContent = sym;
      b.addEventListener("click", () => {
        addNode("symbol", { symbol: sym, title: "" });
        $("#symbolPopover").classList.add("hidden");
      });
      symbolGrid.appendChild(b);
    });
    $("#btnSymbolPicker").addEventListener("click", () => $("#symbolPopover").classList.toggle("hidden"));
    $("#btnCloseSymbolPopover").addEventListener("click", () => $("#symbolPopover").classList.add("hidden"));

    // File input
    $("#imageFileInput").addEventListener("change", (e) => {
      if (e.target.files?.length) handleImageFiles(e.target.files);
      e.target.value = "";
    });

    // Board controls
    $("#btnSaveBoard").addEventListener("click", () => saveCurrentBoard());
    boardTitleInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); saveCurrentBoard(); }
    });
    boardTitleInput.addEventListener("input", (e) => {
      if (!board || !canEdit()) return;
      board.title = e.target.value;
      scheduleSave();
    });
    themeSelect.addEventListener("change", (e) => {
      if (!board || !canEdit()) return;
      board.theme = e.target.value;
      applyTheme(board.theme);
      scheduleSave();
    });

    // Topbar actions
    $("#btnUndo").addEventListener("click", undo);
    $("#btnRedo").addEventListener("click", redo);
    $("#btnFocusToggle").addEventListener("click", () => toggleFocusOnNode());
    $("#btnSearch").addEventListener("click", openSearchModal);
    $("#btnFitAll").addEventListener("click", () => fitAll(true));
    $("#btnZoomFit").addEventListener("click", () => fitAll(true));
    $("#btnZoomIn").addEventListener("click", () => zoomAt(1.2, window.innerWidth / 2, window.innerHeight / 2));
    $("#btnZoomOut").addEventListener("click", () => zoomAt(0.83, window.innerWidth / 2, window.innerHeight / 2));
    $("#zoomLabel").addEventListener("click", () => { view.zoom = 1; applyTransform(); });
    $("#panControls").addEventListener("click", (e) => {
      const direction = e.target.closest("[data-pan]")?.dataset.pan;
      const step = e.shiftKey ? 240 : 80;
      const offsets = { up: [0, step], down: [0, -step], left: [step, 0], right: [-step, 0] };
      if (direction && offsets[direction]) panView(...offsets[direction]);
    });

    // Fullscreen
    $("#btnFullscreen")?.addEventListener("click", () => {
      if (!document.fullscreenElement) {
        document.documentElement.requestFullscreen().catch(() => {});
      } else {
        document.exitFullscreen().catch(() => {});
      }
    });

    $("#btnCloseInspector").addEventListener("click", () => {
      selectedNodeIds.clear();
      selectedEdgeId = null;
      selectedZoneId = null;
      renderAll();
      hideInspector();
    });

    // Export dropdown
    $("#btnExportMenu").addEventListener("click", (e) => {
      e.stopPropagation();
      $("#exportDropdown").classList.toggle("hidden");
    });
    $("#btnExportDocx").addEventListener("click", exportDocx);
    $("#btnExportSvg").addEventListener("click", exportSvg);
    $("#btnExportPng").addEventListener("click", exportPng);
    $("#btnExportJson").addEventListener("click", exportJson);
    $("#btnImportJson").addEventListener("click", () => $("#importJsonInput").click());
    $("#importJsonInput").addEventListener("change", (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async () => {
        try {
          const data = JSON.parse(reader.result);
          data.id = uid("board");
          await apiFetch("/api/police/boards", { method: "POST", body: JSON.stringify(data) });
          await refreshBoardsList();
          setActiveBoard(data, true);
        } catch (err) {
          alert(err.message || "File JSON non valido.");
        }
      };
      reader.readAsText(file);
      e.target.value = "";
    });

    // Cases, Docs, Admin modals
    $("#btnCasesModal").addEventListener("click", openCasesModal);
    $("#btnCloseCasesModal").addEventListener("click", () => $("#casesModal").classList.add("hidden"));
    $("#btnShowNewCaseForm").addEventListener("click", showNewCaseForm);
    $("#casesSearchInput").addEventListener("input", (e) => {
      caseFilter.query = e.target.value;
      renderCasesList();
    });
    $("#casesUrgentOnly").addEventListener("change", (e) => {
      caseFilter.urgentOnly = e.target.checked;
      renderCasesList();
    });
    document.querySelectorAll(".filter-pill[data-status]").forEach((pill) => {
      pill.addEventListener("click", () => {
        document.querySelectorAll(".filter-pill[data-status]").forEach((p) => p.classList.remove("active"));
        pill.classList.add("active");
        caseFilter.status = pill.dataset.status;
        renderCasesList();
      });
    });

    $("#btnDocsModal").addEventListener("click", openDocsModal);
    $("#btnCloseDocsModal").addEventListener("click", () => $("#docsModal").classList.add("hidden"));
    $("#btnUploadDoc").addEventListener("click", () => $("#docFileInput").click());
    $("#docFileInput").addEventListener("change", handleDocUpload);

    $("#btnAdminModal").addEventListener("click", openAdminModal);
    $("#btnCloseAdminModal").addEventListener("click", () => $("#adminModal").classList.add("hidden"));
    $("#btnSaveNewPin").addEventListener("click", saveNewAdminPin);
    $("#addUserForm").addEventListener("submit", handleAddLanUser);

    // Auth Gate
    $("#pinLoginForm").addEventListener("submit", handlePinLogin);
    $("#btnLogout").addEventListener("click", handleLogout);

    // Modals close
    $("#btnCloseLightbox").addEventListener("click", () => $("#lightboxModal").classList.add("hidden"));
    $("#btnCloseSearchModal").addEventListener("click", () => $("#searchModal").classList.add("hidden"));
    $("#btnHelp").addEventListener("click", () => $("#helpModal").classList.remove("hidden"));
    $("#btnCloseHelpModal").addEventListener("click", () => $("#helpModal").classList.add("hidden"));
    $("#searchInput").addEventListener("input", (e) => renderSearchResults(e.target.value));
    document.querySelectorAll(".filter-pill[data-search-scope]").forEach((pill) => {
      pill.addEventListener("click", () => {
        document.querySelectorAll(".filter-pill[data-search-scope]").forEach((p) => p.classList.remove("active"));
        pill.classList.add("active");
        searchScope = pill.dataset.searchScope;
        renderSearchResults($("#searchInput").value);
      });
    });

    document.querySelectorAll(".modal-backdrop").forEach((m) => {
      m.addEventListener("click", (e) => {
        if (e.target === m) m.classList.add("hidden");
      });
    });
  }

  // ==================== AUTH GATE & ADMIN ====================
  function showAuthGate(clientInfo = {}) {
    const grid = $("#authClientInfo");
    grid.innerHTML = `
      <div><strong>IP:</strong> ${escapeHtml(clientInfo.ip || "N/D")}</div>
      <div><strong>Host:</strong> ${escapeHtml(clientInfo.hostname || "N/D")}</div>
      <div><strong>MAC:</strong> ${escapeHtml(clientInfo.mac || "N/D")}</div>
      <div><strong>OS User:</strong> ${escapeHtml(clientInfo.os_user || "N/D")}</div>
    `;
    $("#pinError").classList.add("hidden");
    $("#adminPinInput").value = "";
    $("#authGate").classList.remove("hidden");
    setTimeout(() => $("#adminPinInput").focus(), 50);
  }

  async function handlePinLogin(e) {
    e.preventDefault();
    const pin = $("#adminPinInput").value.trim();
    const errEl = $("#pinError");
    errEl.classList.add("hidden");
    try {
      const res = await fetch("/api/police/auth/pin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pin })
      });
      const data = await res.json();
      if (!res.ok) {
        errEl.textContent = data.error || "PIN non valido";
        errEl.classList.remove("hidden");
        return;
      }
      $("#authGate").classList.add("hidden");
      await bootstrapSession();
    } catch {
      errEl.textContent = "Errore di connessione al server";
      errEl.classList.remove("hidden");
    }
  }

  async function handleLogout() {
    await fetch("/api/police/auth/logout", { method: "POST" });
    showAuthGate(authState.clientInfo);
  }

  async function openAdminModal() {
    $("#defaultPinWarning").classList.toggle("hidden", !authState.isDefaultPin);
    $("#pinSaveStatus").classList.add("hidden");
    $("#newAdminPinInput").value = "";
    $("#adminModal").classList.remove("hidden");
    await refreshUsersList();
  }

  async function saveNewAdminPin() {
    const newPin = $("#newAdminPinInput").value.trim();
    const statusEl = $("#pinSaveStatus");
    if (newPin.length < 4) {
      alert("Il PIN deve avere almeno 4 caratteri.");
      return;
    }
    await apiFetch("/api/police/auth/change-pin", { method: "POST", body: JSON.stringify({ newPin }) });
    authState.isDefaultPin = false;
    $("#defaultPinWarning").classList.add("hidden");
    $("#newAdminPinInput").value = "";
    statusEl.textContent = "PIN aggiornato!";
    statusEl.classList.remove("hidden");
  }

  async function refreshUsersList() {
    const data = await apiFetch("/api/police/users");
    const list = $("#usersList");
    list.innerHTML = "";
    if (!data.users.length) {
      list.innerHTML = `<div style="color:#94a3b8;font-size:12.5px;">Nessun utente LAN autorizzato. Aggiungine uno qui sopra!</div>`;
      return;
    }
    data.users.forEach((u) => {
      const row = document.createElement("div");
      row.className = "user-row";
      row.innerHTML = `
        <div>
          <strong>${escapeHtml(u.display_name)}</strong>
          <div style="font-size:11.5px;color:#94a3b8;">
            ${u.ip_address ? `IP: <code>${escapeHtml(u.ip_address)}</code> ` : ""}
            ${u.hostname ? `Host: <code>${escapeHtml(u.hostname)}</code> ` : ""}
            ${u.mac_address ? `MAC: <code>${escapeHtml(u.mac_address)}</code> ` : ""}
            ${u.os_user ? `OS: <code>${escapeHtml(u.os_user)}</code>` : ""}
          </div>
        </div>
        <button class="btn btn-danger-ghost" data-del-user="${u.id}">🗑️ Rimuovi</button>
      `;
      row.querySelector("[data-del-user]").addEventListener("click", async () => {
        await apiFetch(`/api/police/users/${encodeURIComponent(u.id)}`, { method: "DELETE" });
        await refreshUsersList();
      });
      list.appendChild(row);
    });
  }

  async function handleAddLanUser(e) {
    e.preventDefault();
    const payload = {
      display_name: $("#usrName").value.trim(),
      ip_address: $("#usrIp").value.trim(),
      hostname: $("#usrHost").value.trim(),
      mac_address: $("#usrMac").value.trim(),
      os_user: $("#usrOs").value.trim(),
      role: "user",
      active: true
    };
    if (!payload.ip_address && !payload.hostname && !payload.mac_address && !payload.os_user) {
      alert("Inserisci almeno un identificativo (IP, Nome Macchina, MAC o Utente OS).");
      return;
    }
    await apiFetch("/api/police/users", { method: "POST", body: JSON.stringify(payload) });
    $("#addUserForm").reset();
    await refreshUsersList();
  }

  // ==================== GESTIONE CASI MODAL ====================
  async function openCasesModal() {
    await refreshBoardsList();
    $("#btnShowNewCaseForm").classList.toggle("hidden", !isAdmin());
    $("#casesSearchInput").value = caseFilter.query;
    $("#casesUrgentOnly").checked = caseFilter.urgentOnly;
    $("#caseDetailPane").classList.add("hidden");
    renderCasesList();
    $("#casesModal").classList.remove("hidden");
  }

  function renderCasesList() {
    const pane = $("#casesListPane");
    pane.innerHTML = "";
    const q = caseFilter.query.trim().toLowerCase();
    const items = boardsList.filter((c) => {
      if (caseFilter.status !== "all" && c.status !== caseFilter.status) return false;
      if (caseFilter.urgentOnly && !c.urgent) return false;
      if (q) {
        const hay = `${c.title} ${c.code} ${c.summary} ${c.category}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (!items.length) {
      pane.innerHTML = `<div style="padding:20px;color:#94a3b8;text-align:center;">Nessun caso trovato con i filtri attuali.</div>`;
      return;
    }

    items.forEach((c) => {
      const row = document.createElement("div");
      row.className = `case-row${c.urgent ? " urgent" : ""}`;
      row.innerHTML = `
        <div class="case-row-top">
          <div class="case-badges">
            <span class="node-badge">${escapeHtml(c.code || "CASO")}</span>
            <span class="status-pill ${c.status === "closed" ? "status-closed" : "status-open"}">
              ${c.status === "closed" ? "🔒 Chiuso" : "🟢 Aperto"}
            </span>
            ${c.urgent ? `<span class="urgent-pill">🔥 URGENTE</span>` : ""}
            <span class="node-badge">${c.permission === "edit" ? "✏️ Modifica" : "👁️ Lettura"}</span>
          </div>
          <div class="case-row-actions">
            <button class="btn btn-primary-soft" data-open-case="${c.id}">Apri Lavagna</button>
            ${(isAdmin() || c.permission === "edit") ? `<button class="btn btn-ghost" data-edit-case="${c.id}">⚙️ Dettagli</button>` : ""}
          </div>
        </div>
        <div style="font-weight:700;font-size:15px;">${escapeHtml(c.title)}</div>
        ${c.summary ? `<div style="font-size:12.5px;color:#94a3b8;">${escapeHtml(c.summary)}</div>` : ""}
        <div style="font-size:11.5px;color:#64748b;">
          📌 ${c.nodeCount} schede · 🧶 ${c.edgeCount} fili · 📎 ${c.docCount || 0} documenti
        </div>
      `;
      row.querySelector("[data-open-case]").addEventListener("click", async () => {
        $("#casesModal").classList.add("hidden");
        await loadBoard(c.id);
      });
      const editBtn = row.querySelector("[data-edit-case]");
      if (editBtn) {
        editBtn.addEventListener("click", () => openCaseDetailEditor(c));
      }
      pane.appendChild(row);
    });
  }

  function showNewCaseForm() {
    const detail = $("#caseDetailPane");
    detail.classList.remove("hidden");
    detail.innerHTML = `
      <h3 style="margin:0;">✨ Crea Nuovo Caso / Procedura</h3>
      <div class="field-group">
        <label>Modello di partenza</label>
        <select id="ncTemplate">
          ${window.BOARD_TEMPLATES.map((t) => `<option value="${t.id}" ${t.id === "blank" ? "selected" : ""}>${t.icon} ${escapeHtml(t.title)}</option>`).join("")}
        </select>
      </div>
      <div class="field-group">
        <label>Codice Caso</label>
        <input id="ncCode" type="text" value="CASO-${Math.floor(100 + Math.random() * 900)}" />
      </div>
      <div class="field-group">
        <label>Titolo</label>
        <input id="ncTitle" type="text" placeholder="Es. Analisi Guasto Linea / Caso Rossi..." />
      </div>
      <div class="field-group">
        <label>Descrizione / Contesto</label>
        <textarea id="ncSummary" placeholder="Obiettivo, metodo o contesto del caso..."></textarea>
      </div>
      <label style="display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer;">
        <input id="ncUrgent" type="checkbox" /> 🔥 Contrassegna come URGENTE
      </label>
      <button id="btnCreateNewCase" class="btn btn-accent">Crea &amp; Apri Lavagna</button>
    `;
    $("#btnCreateNewCase").addEventListener("click", async () => {
      const tplId = $("#ncTemplate").value;
      const tpl = window.BOARD_TEMPLATES.find((t) => t.id === tplId)
        || window.BOARD_TEMPLATES.find((t) => t.id === "blank")
        || window.BOARD_TEMPLATES[0];
      const data = tpl.build();
      data.id = uid("board");
      data.code = $("#ncCode").value.trim() || `CASO-${Date.now().toString().slice(-4)}`;
      if ($("#ncTitle").value.trim()) data.title = $("#ncTitle").value.trim();
      data.summary = $("#ncSummary").value.trim();
      data.urgent = $("#ncUrgent").checked;
      data.status = "open";
      await apiFetch("/api/police/boards", { method: "POST", body: JSON.stringify(data) });
      await refreshBoardsList();
      $("#casesModal").classList.add("hidden");
      setActiveBoard(data, true);
    });
  }

  async function openCaseDetailEditor(c) {
    const detail = $("#caseDetailPane");
    detail.classList.remove("hidden");
    let permsHtml = "";
    if (isAdmin()) {
      const pRes = await apiFetch(`/api/police/cases/${encodeURIComponent(c.id)}/permissions`);
      permsHtml = `
        <div class="field-group" style="margin-top:8px;">
          <label>Permessi Utenti LAN</label>
          <div id="casePermsList" style="display:flex;flex-direction:column;gap:6px;">
            ${pRes.permissions.length ? pRes.permissions.map((p) => `
              <div class="perm-row">
                <span>${escapeHtml(p.display_name)}</span>
                <select data-perm-user="${p.user_id}" style="width:130px;">
                  <option value="none" ${p.permission === "none" ? "selected" : ""}>Nessun accesso</option>
                  <option value="view" ${p.permission === "view" ? "selected" : ""}>👁️ Solo Lettura</option>
                  <option value="edit" ${p.permission === "edit" ? "selected" : ""}>✏️ Modifica</option>
                </select>
              </div>
            `).join("") : `<small style="color:#94a3b8;">Nessun utente LAN configurato.</small>`}
          </div>
        </div>
      `;
    }

    detail.innerHTML = `
      <h3 style="margin:0;">⚙️ Dettagli Caso</h3>
      <div class="field-group">
        <label>Codice</label>
        <input id="edCode" type="text" value="${escapeAttr(c.code || "")}" />
      </div>
      <div class="field-group">
        <label>Titolo</label>
        <input id="edTitle" type="text" value="${escapeAttr(c.title || "")}" />
      </div>
      <div class="field-group">
        <label>Stato</label>
        <select id="edStatus">
          <option value="open" ${c.status === "open" ? "selected" : ""}>🟢 Aperto</option>
          <option value="closed" ${c.status === "closed" ? "selected" : ""}>🔒 Chiuso</option>
        </select>
      </div>
      <div class="field-group">
        <label>Sommario / Metodo</label>
        <textarea id="edSummary">${escapeHtml(c.summary || "")}</textarea>
      </div>
      <label style="display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer;">
        <input id="edUrgent" type="checkbox" ${c.urgent ? "checked" : ""} /> 🔥 Caso URGENTE
      </label>
      ${permsHtml}
      <div style="display:flex;gap:8px;margin-top:8px;">
        <button id="btnSaveCaseMeta" class="btn btn-accent" style="flex:1;">💾 Salva Modifiche</button>
        ${isAdmin() ? `<button id="btnDeleteCaseMeta" class="btn btn-danger-ghost">🗑️ Elimina</button>` : ""}
      </div>
    `;

    $("#btnSaveCaseMeta").addEventListener("click", async () => {
      await apiFetch(`/api/police/cases/${encodeURIComponent(c.id)}/meta`, {
        method: "PATCH",
        body: JSON.stringify({
          code: $("#edCode").value.trim(),
          title: $("#edTitle").value.trim(),
          status: $("#edStatus").value,
          summary: $("#edSummary").value.trim(),
          urgent: $("#edUrgent").checked
        })
      });
      if (isAdmin()) {
        const permList = [];
        detail.querySelectorAll("[data-perm-user]").forEach((sel) => {
          permList.push({ user_id: sel.dataset.permUser, permission: sel.value });
        });
        await apiFetch(`/api/police/cases/${encodeURIComponent(c.id)}/permissions`, {
          method: "PUT",
          body: JSON.stringify({ permissions: permList })
        });
      }
      await refreshBoardsList();
      if (board && board.id === c.id) {
        board.title = $("#edTitle").value.trim();
        boardTitleInput.value = board.title;
      }
      renderCasesList();
      detail.classList.add("hidden");
    });

    const delBtn = $("#btnDeleteCaseMeta");
    if (delBtn) {
      delBtn.addEventListener("click", async () => {
        if (!confirm(`Eliminare definitivamente "${c.title}" e tutti i suoi documenti?`)) return;
        await apiFetch(`/api/police/boards/${encodeURIComponent(c.id)}`, { method: "DELETE" });
        await refreshBoardsList();
        detail.classList.add("hidden");
        renderCasesList();
        if (board && board.id === c.id) {
          if (boardsList.length) await loadBoard(boardsList[0].id);
          else await createBoardFromTemplate("blank");
        }
      });
    }
  }

  // ==================== DOCUMENTI DEL CASO MODAL ====================
  async function openDocsModal() {
    if (!board) return;
    $("#docsUploadBar").classList.toggle("hidden", !canEdit());
    $("#docsModal").classList.remove("hidden");
    await refreshDocsList();
  }

  async function refreshDocsList() {
    if (!board) return;
    const data = await apiFetch(`/api/police/cases/${encodeURIComponent(board.id)}/documents`);
    const list = $("#docsList");
    list.innerHTML = "";
    if (!data.documents.length) {
      list.innerHTML = `<div style="padding:18px;color:#94a3b8;text-align:center;">Nessun documento associato a questo caso.</div>`;
      return;
    }
    data.documents.forEach((doc) => {
      const kb = Math.max(1, Math.round((doc.size_bytes || 0) / 1024));
      const row = document.createElement("div");
      row.className = "doc-item";
      row.innerHTML = `
        <div>
          <strong>📄 ${escapeHtml(doc.original_name)}</strong>
          <div style="font-size:11.5px;color:#94a3b8;">${kb} KB · Caricato da ${escapeHtml(doc.uploaded_by)}</div>
        </div>
        <div style="display:flex;gap:6px;">
          <a class="btn btn-primary-soft" href="/api/police/documents/${encodeURIComponent(doc.id)}/download">⬇️ Scarica</a>
          ${canEdit() ? `<button class="btn btn-danger-ghost" data-del-doc="${doc.id}">🗑️</button>` : ""}
        </div>
      `;
      const del = row.querySelector("[data-del-doc]");
      if (del) {
        del.addEventListener("click", async () => {
          await apiFetch(`/api/police/documents/${encodeURIComponent(doc.id)}`, { method: "DELETE" });
          await refreshDocsList();
        });
      }
      list.appendChild(row);
    });
  }

  function handleDocUpload(e) {
    if (!board || !canEdit()) return;
    Array.from(e.target.files || []).forEach((file) => {
      const reader = new FileReader();
      reader.onload = async () => {
        await apiFetch(`/api/police/cases/${encodeURIComponent(board.id)}/documents`, {
          method: "POST",
          body: JSON.stringify({
            originalName: file.name,
            mimeType: file.type || "application/octet-stream",
            dataBase64: reader.result
          })
        });
        await refreshDocsList();
      };
      reader.readAsDataURL(file);
    });
    e.target.value = "";
  }

  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c]));
  }
  function escapeAttr(str) {
    return escapeHtml(str);
  }

  // ==================== BOOTSTRAP ====================
  async function bootstrapSession() {
    const me = await fetch("/api/police/auth/me").then((r) => r.json());
    authState = me;
    if (!me.authenticated) {
      showAuthGate(me.clientInfo || {});
      return;
    }
    $("#authGate").classList.add("hidden");
    $("#btnAdminModal").classList.toggle("hidden", me.role !== "admin");
    $("#userPill").textContent = me.role === "admin" ? "🛡️ ADMIN" : `👤 ${me.displayName}`;
    $("#userPill").classList.toggle("hidden", me.role === "admin");

    await refreshBoardsList();
    if (boardsList.length > 0) {
      const requested = new URLSearchParams(location.search).get("board");
      await loadBoard((boardsList.find(b => b.id === requested) || boardsList[0]).id);
    } else if (me.role === "admin") {
      await createBoardFromTemplate("blank");
    } else {
      board = null;
      renderAll();
      alert("Nessun caso ancora assegnato al tuo utente. Chiedi ad ADMIN di associarti un caso.");
    }
  }

  async function init() {
    bindUI();
    await bootstrapSession();
  }

  init().catch((err) => {
    console.error("Errore inizializzazione:", err);
  });
})();
