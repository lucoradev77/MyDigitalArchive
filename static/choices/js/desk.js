/**
 * Gestore della Scrivania (Desk View), Schermo PC e Taccuini 3D.
 */

const DeskView = {
  planners: [],
  favorites: new Set(),
  toggleFavorite: async function(id) {
    const res = await fetch('/taccuini/api/favorites/' + id, {method:'POST'});
    if (res.ok) {
      const data = await res.json();
      if (data.favorite) this.favorites.add(id); else this.favorites.delete(id);
      this.renderPlanners();
    }
  },
  selectedCategory: 'all',
  plannerSearchQuery: '',
  currentEditingId: null,
  currentMainView: 'planners', // 'planners' oppure 'dashboard'

  init: function() {
    this.startClock();
    this.loadDeskSummary();
    this.loadPlanners();
    this.setupEventListeners();

    // Ripristina la scelta tra Dashboard e I tuoi taccuini & Agende
    const savedView = localStorage.getItem('desk_main_view') || 'planners';
    this.switchMainView(savedView, false);
  },

  switchMainView: function(view, playSound = true) {
    this.currentMainView = view;
    localStorage.setItem('desk_main_view', view);

    const pcContainer = document.getElementById('pc-station-container');
    const shelfSection = document.getElementById('planners-shelf-section');
    const btnPlanners = document.getElementById('btn-switch-planners');
    const btnDashboard = document.getElementById('btn-switch-dashboard');

    if (view === 'dashboard') {
      if (pcContainer) pcContainer.style.display = 'flex';
      if (shelfSection) shelfSection.style.display = 'none';
      if (btnDashboard) btnDashboard.classList.add('active');
      if (btnPlanners) btnPlanners.classList.remove('active');
    } else {
      if (pcContainer) pcContainer.style.display = 'none';
      if (shelfSection) shelfSection.style.display = 'flex';
      if (btnPlanners) btnPlanners.classList.add('active');
      if (btnDashboard) btnDashboard.classList.remove('active');
    }

    if (playSound && window.SoundFX) {
      SoundFX.playTabClick();
    }
  },

  startClock: function() {
    const updateTime = () => {
      const now = new Date();
      const options = { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' };
      const dateStr = now.toLocaleDateString('it-IT', options);
      const timeStr = now.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

      const dateEl = document.getElementById('pc-screen-date');
      const timeEl = document.getElementById('pc-screen-time');
      if (dateEl) dateEl.innerText = dateStr.charAt(0).toUpperCase() + dateStr.slice(1);
      if (timeEl) timeEl.innerText = timeStr;
    };
    updateTime();
    setInterval(updateTime, 1000);
  },

  loadDeskSummary: async function() {
    try {
      const res = await fetch('/taccuini/api/desk/summary');
      if (!res.ok) return;
      const data = await res.json();

      // Aggiorna metriche rapide striscia superiore Dashboard
      const mPlanners = document.getElementById('dash-metric-planners');
      if (mPlanners) mPlanners.innerText = data.planners_count || 0;
      const mPages = document.getElementById('dash-metric-pages');
      if (mPages) mPages.innerText = data.pages_count || 0;
      const mDeadlines = document.getElementById('dash-metric-deadlines');
      if (mDeadlines) mDeadlines.innerText = data.upcoming_deadlines ? data.upcoming_deadlines.length : 0;
      const mMaint = document.getElementById('dash-metric-maint');
      if (mMaint) mMaint.innerText = data.urgent_maintenance ? data.urgent_maintenance.length : 0;

      // Aggiorna elenco scadenze imminenti sulla Dashboard
      const deadlinesListEl = document.getElementById('pc-widget-deadlines');
      if (deadlinesListEl) {
        if (!data.upcoming_deadlines || data.upcoming_deadlines.length === 0) {
          deadlinesListEl.innerHTML = '<div style="font-size:0.85rem; color:#a89a8a; padding:12px; text-align:center;">Nessuna scadenza fiscale in sospeso.</div>';
        } else {
          deadlinesListEl.innerHTML = data.upcoming_deadlines.map(d => `
            <div class="dash-item-row urgent" onclick="App.openPlanner(${d.planner_id}, 'deadlines')" title="Clicca per aprire nel taccuino">
              <span style="font-weight:600;"><i class="ph ph-warning-circle" style="color:#ef4444; margin-right:6px;"></i> ${escapeHtml(d.title)}</span>
              <span style="font-size:0.8rem; font-weight:700; color:#ffd700;">${d.due_date} (${d.amount.toFixed(2)} €)</span>
            </div>
          `).join('');
        }
      }

      // Aggiorna manutenzioni imminenti sulla Dashboard
      const maintListEl = document.getElementById('pc-widget-maintenance');
      if (maintListEl) {
        if (!data.urgent_maintenance || data.urgent_maintenance.length === 0) {
          maintListEl.innerHTML = '<div style="font-size:0.85rem; color:#a89a8a; padding:12px; text-align:center;">Tutti gli impianti sono regolari.</div>';
        } else {
          maintListEl.innerHTML = data.urgent_maintenance.map(m => `
            <div class="dash-item-row soon" onclick="App.openPlanner(${m.planner_id}, 'maintenance')" title="Clicca per aprire nel taccuino">
              <span style="font-weight:600;"><i class="ph ph-wrench" style="color:#f59e0b; margin-right:6px;"></i> ${escapeHtml(m.title)}</span>
              <span style="font-size:0.8rem; color:#ffd700;">${m.next_due_date || 'Da definire'}</span>
            </div>
          `).join('');
        }
      }

      // Aggiorna ultime pagine consultate
      const recentPagesEl = document.getElementById('pc-widget-pages');
      if (recentPagesEl) {
        if (!data.recent_pages || data.recent_pages.length === 0) {
          recentPagesEl.innerHTML = '<div style="font-size:0.85rem; color:#a89a8a; padding:12px; text-align:center;">Nessuna pagina recente.</div>';
        } else {
          recentPagesEl.innerHTML = data.recent_pages.map(p => `
            <div class="dash-item-row ok" onclick="App.openPlanner(${p.planner_id}, 'notes', ${p.id})" title="Clicca per visualizzare">
              <span style="font-weight:600;"><i class="ph ph-file-text" style="color:#38bdf8; margin-right:6px;"></i> ${escapeHtml(p.title)}</span>
              <span style="font-size:0.8rem; color:#a89a8a;">${p.date}</span>
            </div>
          `).join('');
        }
      }

      // Contatore taccuini
      const countEl = document.getElementById('shelf-planners-count');
      if (countEl) countEl.innerText = `${data.planners_count} taccuini attivi`;
    } catch (e) {
      console.error('Errore caricamento riepilogo scrivania:', e);
    }
  },

  loadPlanners: async function() {
    try {
      const res = await fetch('/taccuini/api/planners');
      if (!res.ok) return;
      this.planners = await res.json();
      const fav = await fetch('/taccuini/api/favorites');
      if (fav.ok) this.favorites = new Set((await fav.json()).map(p => p.id));
      this.renderPlanners();
      this.renderCategoryFilters();
    } catch (e) {
      console.error('Errore caricamento taccuini:', e);
    }
  },

  renderCategoryFilters: function() {
    const categories = ['all'];
    this.planners.forEach(p => {
      if (p.category && !categories.includes(p.category)) {
        categories.push(p.category);
      }
    });

    const filterBar = document.getElementById('category-filter-bar');
    if (!filterBar) return;

    const label = this.selectedCategory === 'all' ? 'Tutti i Taccuini' : this.selectedCategory;
    filterBar.innerHTML = `
      <label class="planner-search-box"><i class="ph ph-magnifying-glass"></i>
        <input type="search" value="${escapeHtml(this.plannerSearchQuery)}" placeholder="Cerca taccuini..." aria-label="Cerca taccuini" oninput="DeskView.searchPlanners(this.value)">
      </label>
      <label class="planner-category-select-wrap"><span class="sr-only">Categoria taccuini</span>
        <select class="planner-category-select" aria-label="Filtra per categoria" onchange="DeskView.filterCategory(this.value)">
          ${categories.map(cat => `<option value="${escapeHtml(cat)}" ${cat === this.selectedCategory ? 'selected' : ''}>${escapeHtml(cat === 'all' ? 'Tutti i Taccuini' : cat)}</option>`).join('')}
        </select>
        <i class="ph ph-caret-down"></i>
      </label>`;
  },

  filterCategory: function(cat) {
    this.selectedCategory = cat;
    this.renderCategoryFilters();
    this.renderPlanners();
  },

  searchPlanners: function(query) {
    this.plannerSearchQuery = query;
    this.renderPlanners();
  },

  renderPlanners: function() {
    const grid = document.getElementById('planners-grid');
    if (!grid) return;

    const query = this.plannerSearchQuery.trim().toLocaleLowerCase();
    const filtered = this.planners.filter(p => {
      const inCategory = this.selectedCategory === 'all' || p.category === this.selectedCategory;
      const text = `${p.title || ''} ${p.category || ''} ${p.description || ''}`.toLocaleLowerCase();
      return inCategory && (!query || text.includes(query));
    });

    let html = '';

    filtered.forEach(p => {
      const patternClass = `pattern-${p.pattern || 'leather'}`;
      html += `
      <div class="notebook-item" onclick="DeskView.onPlannerClick(event, ${p.id})" data-id="${p.id}" title="Clicca per aprire '${escapeHtml(p.title)}'">
        <div class="notebook-cover ${patternClass}" style="background-color: ${p.color};">
          <div class="notebook-spine"></div>
          
          <div class="notebook-header-band">
            <span class="notebook-category-badge">${escapeHtml(p.category)}</span>
            <span class="notebook-icon"><i class="ph ${p.is_private ? 'ph-lock-key' : 'ph-notebook'}"></i></span>
          </div>

          <div class="notebook-title-emboss">
            <h4>${escapeHtml(p.title)}</h4>
            ${p.description ? `<p class="notebook-desc-emboss">${escapeHtml(p.description)}</p>` : ''}
          </div>

          <div class="notebook-footer-stats">
            <div class="notebook-stat-item" title="Pagine scritte">
              <i class="ph ph-file-text"></i>
              <span>${p.pages_count || 0} pag.</span>
            </div>
            <div class="notebook-stat-item" title="Manutenzioni attive">
              <i class="ph ph-wrench"></i>
              <span>${p.maintenance_count || 0}</span>
            </div>
            <div class="notebook-stat-item" title="Scadenze in sospeso">
              <i class="ph ph-calendar-check"></i>
              <span>${p.deadlines_count || 0}</span>
            </div>
          </div>

          <div class="notebook-ribbon" style="background-color: ${p.accent_color || '#d4af37'};"></div>
        </div>

        <button type="button" class="notebook-favorite" onclick="event.stopPropagation(); DeskView.toggleFavorite(${p.id})" title="${this.favorites.has(p.id) ? 'Rimuovi dai preferiti' : 'Aggiungi ai preferiti'}" aria-pressed="${this.favorites.has(p.id)}">${this.favorites.has(p.id) ? '★' : '☆'}</button>
        <div class="notebook-quick-actions" onclick="event.stopPropagation()">
          <button type="button" class="btn-quick-act" ${p.is_private ? 'style="display:none"' : ''} onclick="DeskView.editPlanner(${p.id})" title="Modifica copertina e titolo">
            <i class="ph ph-pencil-simple"></i>
          </button>
          <button type="button" class="btn-quick-act danger" onclick="DeskView.deletePlanner(${p.id}, '${escapeHtml(p.title)}')" title="Elimina taccuino">
            <i class="ph ph-trash"></i>
          </button>
        </div>
      </div>
      `;
    });

    // Scheda per creare un nuovo taccuino
    html += `
      <div class="notebook-item notebook-item-add" onclick="DeskView.openCreateModal()" title="Crea un nuovo taccuino per la tua scrivania">
        <div class="add-circle"><i class="ph ph-plus"></i></div>
        <span style="font-weight: 600; font-size: 0.95rem;">Aggiungi Taccuino</span>
        <span style="font-size: 0.78rem; opacity: 0.8;">Crea una nuova agenda colorata</span>
      </div>
    `;

    grid.innerHTML = html;
  },

  onPlannerClick: function(e, plannerId) {
    if (window.SoundFX) SoundFX.playBookOpen();
    App.openPlanner(plannerId);
  },

  openCreateModal: function() {
    this.currentEditingId = null;
    document.getElementById('planner-private-option').style.display = this.planners.some(p => p.is_private) ? 'none' : '';
    document.getElementById('modal-planner-title').innerText = 'Nuovo Taccuino per la Scrivania';
    document.getElementById('planner-form-title').value = '';
    document.getElementById('planner-form-category').value = 'Casa & Manutenzione';
    document.getElementById('planner-form-desc').value = '';
    document.getElementById('planner-form-color').value = '#1e3a8a';
    document.getElementById('planner-form-pattern').value = 'leather';
    document.getElementById('planner-form-private').checked = false;
    document.getElementById('planner-form-pin').value = '';
    this.togglePrivateOption(false);
    this.updateColorPaletteSelection('#1e3a8a');
    document.getElementById('modal-planner').classList.add('active');
  },

  editPlanner: function(id) {
    const p = this.planners.find(item => item.id === id);
    if (!p) return;
    this.currentEditingId = id;
    document.getElementById('modal-planner-title').innerText = 'Modifica Taccuino';
    document.getElementById('planner-form-title').value = p.title;
    document.getElementById('planner-form-category').value = p.category;
    document.getElementById('planner-form-desc').value = p.description || '';
    document.getElementById('planner-form-color').value = p.color;
    document.getElementById('planner-form-pattern').value = p.pattern || 'leather';
    document.getElementById('planner-private-option').style.display = 'none';
    this.updateColorPaletteSelection(p.color);
    document.getElementById('modal-planner').classList.add('active');
  },

  togglePrivateOption: function(enabled) {
    const pinFields = document.getElementById('planner-private-pin-fields');
    const pinInput = document.getElementById('planner-form-pin');
    if (pinFields) pinFields.style.display = enabled ? 'block' : 'none';
    if (pinInput) pinInput.required = enabled;
  },

  closeModal: function() {
    document.getElementById('modal-planner').classList.remove('active');
    document.getElementById('planner-form-pin').value = '';
  },

  updateColorPaletteSelection: function(selectedColor) {
    const swatches = document.querySelectorAll('.color-swatch');
    swatches.forEach(s => {
      if (s.dataset.color.toLowerCase() === selectedColor.toLowerCase()) {
        s.classList.add('selected');
      } else {
        s.classList.remove('selected');
      }
    });
  },

  savePlannerForm: async function(e) {
    e.preventDefault();
    const title = document.getElementById('planner-form-title').value.trim();
    const category = document.getElementById('planner-form-category').value.trim() || 'Generale';
    const description = document.getElementById('planner-form-desc').value.trim();
    const color = document.getElementById('planner-form-color').value;
    const pattern = document.getElementById('planner-form-pattern').value;

    if (!title) {
      alert('Inserisci un titolo per il taccuino!');
      return;
    }

    const isPrivate = !this.currentEditingId && document.getElementById('planner-form-private').checked;
    const pin = document.getElementById('planner-form-pin').value;
    if (isPrivate && pin.length < 8) {
      alert('Il PIN deve contenere almeno 8 caratteri.');
      return;
    }
    if (isPrivate && !['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname)) {
      alert('Per proteggere il PIN, crea il taccuino privato aprendo l’app sul PC con http://127.0.0.1:8125.');
      return;
    }
    const payload = { title, category, description, color, pattern };
    if (isPrivate) payload.private_pin = pin;

    try {
      if (this.currentEditingId) {
        // Aggiorna
        const res = await fetch(`/taccuini/api/planners/${this.currentEditingId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        if (!res.ok) throw new Error('Errore durante il salvataggio');
      } else {
        // Crea nuovo
        const res = await fetch('/taccuini/api/planners', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        if (!res.ok) {
          const error = await res.json();
          throw new Error(error.detail || 'Errore durante la creazione');
        }
        await res.json();
      }

      this.closeModal();
      await this.loadPlanners();
      await this.loadDeskSummary();
      if (window.SoundFX) SoundFX.playPageTurn();
    } catch (err) {
      alert(err.message);
    }
  },

  deletePlanner: async function(id, title) {
    if (!await ConfirmDialog.open(`Sei sicuro di voler eliminare il taccuino "${title}" e tutte le relative pagine e dati?`)) {
      return;
    }

    try {
      const token = sessionStorage.getItem(`planner-token-${id}`);
      const headers = token ? { 'X-Planner-Token': token } : {};
      const res = await fetch(`/taccuini/api/planners/${id}`, { method: 'DELETE', headers });
      if (!res.ok) throw new Error('Errore eliminazione');
      await this.loadPlanners();
      await this.loadDeskSummary();
      if (window.SoundFX) SoundFX.playPageTurn();
    } catch (err) {
      alert(err.message);
    }
  },

  setupEventListeners: function() {
    // Swatches colore nella modale
    const swatches = document.querySelectorAll('.color-swatch');
    swatches.forEach(swatch => {
      swatch.addEventListener('click', () => {
        const color = swatch.dataset.color;
        document.getElementById('planner-form-color').value = color;
        this.updateColorPaletteSelection(color);
      });
    });

    const form = document.getElementById('planner-form');
    if (form) {
      form.addEventListener('submit', (e) => this.savePlannerForm(e));
    }
  }
};

window.DeskView = DeskView;

