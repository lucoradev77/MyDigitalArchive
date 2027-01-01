/**
 * Gestore dell'Agenda Aperta (Planner View) e navigazione a linguette laterali.
 */

const PlannerView = {
  currentPlanner: null,
  privateIdleTimer: null,
  privateActivityHandler: null,
  pinResolver: null,
  activeTab: 'notes', // notes, maintenance, chores, deadlines, attachments

  open: async function(plannerId, initialTab = 'notes', pageId = null) {
    try {
      const res = await fetch(`/taccuini/api/planners/${plannerId}`);
      if (!res.ok) throw new Error('Impossibile caricare il taccuino');
      this.currentPlanner = await res.json();

      if (this.currentPlanner.is_private) {
        let pinError = '';
        let result;
        while (true) {
          const pin = await this.requestPin(pinError);
          if (pin === null) return;
          const unlock = await fetch(`/taccuini/api/planners/${plannerId}/unlock`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ pin })
          });
          result = await unlock.json();
          if (unlock.ok) break;
          pinError = result.detail || 'PIN non corretto';
        }
        sessionStorage.setItem(`planner-token-${plannerId}`, result.token);
        this.startPrivateIdleLock();
        document.querySelectorAll('.planner-tabs-rail .tab-divider-item').forEach(tab => {
          tab.style.display = tab.dataset.tab === 'notes' ? '' : 'none';
        });
      } else {
        document.querySelectorAll('.planner-section-panel').forEach(panel => panel.style.display = '');
        document.querySelectorAll('.planner-tabs-rail .tab-divider-item').forEach(tab => tab.style.display = '');
      }

      this.updateNavbar();
      const paperSpread = document.getElementById('planner-paper-spread');
      this.updateRuledControls(!!paperSpread?.classList.contains('texture-ruled'));
      this.switchTab(initialTab);

      // Inizializza o aggiorna le sottosezioni
      if (window.EditorView) EditorView.loadForPlanner(plannerId, pageId);
      if (!this.currentPlanner.is_private) {
        if (window.MaintenanceView) MaintenanceView.loadForPlanner(plannerId);
        if (window.ChoresView) ChoresView.loadForPlanner(plannerId);
        if (window.DeadlinesView) DeadlinesView.loadForPlanner(plannerId);
        if (window.AttachmentsView) AttachmentsView.loadForPlanner(plannerId);
      }
      document.querySelectorAll('.planner-section-panel').forEach(panel => {
        panel.style.display = this.currentPlanner.is_private
          ? (panel.id === 'section-notes' ? '' : 'none')
          : '';
      });

      document.getElementById('planner-view-wrapper').classList.add('active');
    } catch (e) {
      alert(e.message);
    }
  },

  requestPin: function(message = '') {
    const modal = document.getElementById('modal-private-pin');
    const input = document.getElementById('private-pin-input');
    const error = document.getElementById('private-pin-error');
    input.value = '';
    error.textContent = message;
    error.style.display = message ? 'block' : 'none';
    modal.classList.add('active');
    setTimeout(() => input.focus(), 0);
    return new Promise(resolve => { this.pinResolver = resolve; });
  },

  submitPin: function(event) {
    event.preventDefault();
    const input = document.getElementById('private-pin-input');
    if (!input.reportValidity()) return;
    const pin = input.value;
    input.value = '';
    document.getElementById('modal-private-pin').classList.remove('active');
    if (this.pinResolver) { this.pinResolver(pin); this.pinResolver = null; }
  },

  cancelPin: function() {
    document.getElementById('private-pin-input').value = '';
    document.getElementById('modal-private-pin').classList.remove('active');
    if (this.pinResolver) { this.pinResolver(null); this.pinResolver = null; }
  },

  close: function() {
    if (window.SoundFX) SoundFX.playPageTurn();
    if (this.currentPlanner?.is_private) {
      this.stopPrivateIdleLock();
      const key = `planner-token-${this.currentPlanner.id}`;
      const token = sessionStorage.getItem(key);
      sessionStorage.removeItem(key);
      if (token) fetch(`/taccuini/api/planners/${this.currentPlanner.id}/lock`, { method: 'POST', headers: { 'X-Planner-Token': token } });
      if (window.EditorView) EditorView.clearPrivateData();
    }
    document.getElementById('planner-view-wrapper').classList.remove('active');
    document.querySelectorAll('.planner-tabs-rail .tab-divider-item, .planner-section-panel').forEach(el => { el.style.display = ''; });
    DeskView.loadPlanners();
    DeskView.loadDeskSummary();
    this.currentPlanner = null;
  },

  startPrivateIdleLock: function() {
    this.stopPrivateIdleLock();
    this.privateActivityHandler = () => {
      clearTimeout(this.privateIdleTimer);
      this.privateIdleTimer = setTimeout(() => this.close(), 20 * 60 * 1000);
    };
    ['pointerdown', 'keydown', 'touchstart'].forEach(eventName => document.addEventListener(eventName, this.privateActivityHandler, { passive: true }));
    this.privateActivityHandler();
  },

  stopPrivateIdleLock: function() {
    clearTimeout(this.privateIdleTimer);
    if (this.privateActivityHandler) {
      ['pointerdown', 'keydown', 'touchstart'].forEach(eventName => document.removeEventListener(eventName, this.privateActivityHandler));
      this.privateActivityHandler = null;
    }
  },

  updateNavbar: function() {
    if (!this.currentPlanner) return;
    document.getElementById('open-planner-title').innerText = this.currentPlanner.title;
    document.getElementById('open-planner-cat').innerText = this.currentPlanner.category;
    const colorCircle = document.getElementById('open-planner-color-circle');
    if (colorCircle) colorCircle.style.backgroundColor = this.currentPlanner.color;

    // Aggiorna colore dorso raccoglitore
    const frame = document.querySelector('.planner-binder-frame');
    if (frame) {
      frame.style.borderColor = this.currentPlanner.color;
    }
  },

  switchTab: function(tabName) {
    if (this.currentPlanner?.is_private && tabName !== 'notes') return;
    if (window.SoundFX) SoundFX.playTabClick();
    this.activeTab = tabName;

    // Aggiorna classi active sulle linguette laterali (tabs rail)
    const tabs = document.querySelectorAll('.tab-divider-item');
    tabs.forEach(t => {
      if (t.dataset.tab === tabName) {
        t.classList.add('active');
      } else {
        t.classList.remove('active');
      }
    });

    // Mostra/Nascondi pannelli delle sezioni
    const panels = document.querySelectorAll('.planner-section-panel');
    panels.forEach(p => {
      if (p.id === `section-${tabName}`) {
        p.classList.add('active');
      } else {
        p.classList.remove('active');
      }
    });

    // Se passiamo a notes, mostra sidebar delle pagine; altrimenti possiamo comprimerla o adattarla
    const sidebar = document.getElementById('planner-spread-sidebar');
    if (sidebar) {
      sidebar.style.display = (tabName === 'notes') ? 'flex' : 'none';
    }
    const rings = document.querySelector('.binder-spine-rings');
    if (rings) {
      rings.style.display = (tabName === 'notes') ? 'flex' : 'none';
    }
  },

  setPaperTexture: function(textureName) {
    const spread = document.getElementById('planner-paper-spread');
    if (!spread) return;
    spread.className = `planner-paper-spread texture-${textureName}`;
    this.updateRuledControls(textureName === 'ruled');
    if (window.SoundFX) SoundFX.playPageTurn();
  },

  updateRuledControls: function(isRuled) {
    const controls = document.getElementById('ruled-controls');
    const pageView = document.getElementById('note-page-view');
    if (controls) controls.classList.toggle('visible', isRuled);
    if (pageView) pageView.classList.toggle('ruled-alignment', isRuled);
    const start = Number(localStorage.getItem('ruled_start_offset') ?? 0);
    const spacing = Number(localStorage.getItem('ruled_line_spacing') ?? 32);
    this.setRuledStart(start, false);
    this.setRuledSpacing(spacing, false);
  },

  setRuledStart: function(value, persist = true) {
    const offset = Math.min(12, Math.max(-12, Number(value) || 0));
    const pageView = document.getElementById('note-page-view');
    const input = document.getElementById('ruled-start-input');
    const output = document.getElementById('ruled-start-value');
    if (pageView) pageView.style.setProperty('--ruled-start', `${offset}px`);
    if (input) input.value = offset;
    if (output) output.value = `${offset} px`;
    if (persist) localStorage.setItem('ruled_start_offset', String(offset));
  },

  setRuledSpacing: function(value, persist = true) {
    const spacing = Math.min(42, Math.max(24, Number(value) || 32));
    const pageView = document.getElementById('note-page-view');
    const input = document.getElementById('ruled-spacing-input');
    const output = document.getElementById('ruled-spacing-value');
    if (pageView) pageView.style.setProperty('--ruled-spacing', `${spacing}px`);
    if (input) input.value = spacing;
    if (output) output.value = `${spacing} px`;
    if (persist) localStorage.setItem('ruled_line_spacing', String(spacing));
  }
};

window.PlannerView = PlannerView;

