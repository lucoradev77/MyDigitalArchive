/**
 * Applicazione Principale 'Scrivania & Agende' (The Choices).
 * Punto di ingresso e coordinatore generale dell'interfaccia.
 */

const App = {
  currentTheme: 'wood-dark',

  init: function() {
    this.restorePreferences();
    DeskView.init();
    const plannerId = Number(new URLSearchParams(location.search).get('planner'));
    if (Number.isSafeInteger(plannerId) && plannerId > 0) this.openPlanner(plannerId);
    this.setupGlobalEvents();
    this.updateAudioButtonState();
  },

  restorePreferences: function() {
    // Tema Sfondo Scrivania
    const savedTheme = localStorage.getItem('agende_desk_theme') || 'wood-dark';
    this.setDeskTheme(savedTheme, false);

    // Immagine personalizzata se presente
    const customBg = localStorage.getItem('agende_custom_wallpaper');
    if (savedTheme === 'custom' && customBg) {
      const surface = document.querySelector('.desk-surface');
      if (surface) {
        surface.style.backgroundImage = `url(${customBg})`;
      }
    }

    this.syncPlannerBackground();

  },

  syncPlannerBackground: function() {
    const surface = document.querySelector('.desk-surface');
    const planner = document.getElementById('planner-view-wrapper');
    if (!surface || !planner) return;

    const surfaceStyle = window.getComputedStyle(surface);
    planner.style.backgroundColor = surfaceStyle.backgroundColor;
    planner.style.backgroundImage = surfaceStyle.backgroundImage;
    planner.style.backgroundSize = surfaceStyle.backgroundSize;
    planner.style.backgroundPosition = surfaceStyle.backgroundPosition;
    planner.style.backgroundRepeat = surfaceStyle.backgroundRepeat;
    planner.style.backgroundAttachment = surfaceStyle.backgroundAttachment;
  },

  toggleFullScreen: function() {
    if (window.SoundFX) SoundFX.playTabClick();
    if (window.pywebview?.api?.toggle_fullscreen) {
      window.pywebview.api.toggle_fullscreen().catch(() => {});
      return;
    }
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen().catch(() => {});
    } else {
      if (document.exitFullscreen) {
        document.exitFullscreen();
      }
    }
  },

  openSettingsModal: function() {
    if (window.SoundFX) SoundFX.playTabClick();
    document.getElementById('modal-settings').classList.add('active');
  },

  closeSettingsModal: function() {
    document.getElementById('modal-settings').classList.remove('active');
  },

  switchSettingsTab: function(tab) {
    if (window.SoundFX) SoundFX.playTabClick();
    const btnThemes = document.getElementById('tab-btn-themes');
    const btnBackup = document.getElementById('tab-btn-backup');
    const btnMocks = document.getElementById('tab-btn-mocks');
    const panelThemes = document.getElementById('settings-panel-themes');
    const panelBackup = document.getElementById('settings-panel-backup');
    const panelMocks = document.getElementById('settings-panel-mocks');

    const selected = { themes: [btnThemes, panelThemes], backup: [btnBackup, panelBackup], mocks: [btnMocks, panelMocks] };
    Object.entries(selected).forEach(([name, [button, panel]]) => {
      button.classList.toggle('active', name === tab);
      panel.style.display = name === tab ? 'block' : 'none';
    });
  },

  setDeskTheme: function(themeName, playSound = true) {
    if (playSound && window.SoundFX) SoundFX.playTabClick();
    this.currentTheme = themeName;
    localStorage.setItem('agende_desk_theme', themeName);

    const surface = document.querySelector('.desk-surface');
    if (!surface) return;

    surface.classList.remove('theme-wood-dark', 'theme-wood-light', 'theme-slate', 'theme-custom');
    surface.classList.add(`theme-${themeName}`);

    if (themeName !== 'custom') {
      surface.style.backgroundImage = '';
    }

    this.syncPlannerBackground();

    // Aggiorna stato attivo nella modale
    document.querySelectorAll('.theme-card-choice').forEach(card => card.classList.remove('active'));
    const activeCard = document.getElementById(`theme-card-${themeName}`);
    if (activeCard) activeCard.classList.add('active');
  },

  handleCustomWallpaperUpload: function(event) {
    const file = event.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (e) => {
      const dataUrl = e.target.result;
      localStorage.setItem('agende_custom_wallpaper', dataUrl);
      const surface = document.querySelector('.desk-surface');
      if (surface) {
        surface.classList.remove('theme-wood-dark', 'theme-wood-light', 'theme-slate');
        surface.classList.add('theme-custom');
        surface.style.backgroundImage = `url(${dataUrl})`;
      }
      this.currentTheme = 'custom';
      localStorage.setItem('agende_desk_theme', 'custom');
      this.syncPlannerBackground();
      document.querySelectorAll('.theme-card-choice').forEach(card => card.classList.remove('active'));
      alert('Sfondo personalizzato applicato con successo!');
    };
    reader.readAsDataURL(file);
  },

  handleDatabaseRestore: function(event) {
    const file = event.target.files[0];
    if (!file) return;

    if (!confirm('ATTENZIONE: Il ripristino sovrascriverà il database attuale con quello del file selezionato. Vuoi continuare?')) {
      event.target.value = '';
      return;
    }

    const reader = new FileReader();
    reader.onload = async (e) => {
      const base64Data = e.target.result;
      try {
        const res = await fetch('/taccuini/api/system/restore', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ base64_data: base64Data })
        });
        const result = await res.json();
        if (!res.ok) throw new Error(result.detail || 'Errore durante il ripristino');

        alert(result.message);
        this.closeSettingsModal();
        window.location.reload();
      } catch (err) {
        alert(err.message);
      }
    };
    reader.readAsDataURL(file);
    event.target.value = '';
  },

  resetMockData: async function(recreateMocks) {
    const action = recreateMocks
      ? 'Verranno rimossi tutti i dati attuali e ricreati i taccuini dimostrativi MOCK.'
      : 'Verranno rimossi tutti i taccuini e i relativi dati.';
    const confirmed = await ConfirmDialog.open(`${action} Prima verrà salvato un backup automatico del database.`, {
      title: recreateMocks ? '<i class="ph ph-flask"></i> Ricreare i dati MOCK?' : '<i class="ph ph-warning"></i> Eliminare tutti i taccuini?',
      acceptLabel: recreateMocks ? 'Ricrea i MOCK' : 'Elimina tutto',
      danger: !recreateMocks
    });
    if (!confirmed) return;

    try {
      const res = await fetch('/taccuini/api/system/reset-mock-data', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ recreate_mocks: recreateMocks })
      });
      const result = await res.json();
      if (!res.ok) throw new Error(result.detail || 'Operazione non riuscita');
      alert(result.message);
      this.closeSettingsModal();
      window.location.reload();
    } catch (err) {
      alert(err.message);
    }
  },

  openPlanner: function(plannerId, initialTab = 'notes', pageId = null) {
    PlannerView.open(plannerId, initialTab, pageId);
  },

  closePlanner: function() {
    PlannerView.close();
  },

  toggleAudio: function() {
    if (!window.SoundFX) return;
    const isEnabled = SoundFX.toggle();
    this.updateAudioButtonState();
    if (isEnabled) SoundFX.playTabClick();
  },

  updateAudioButtonState: function() {
    const isEnabled = window.SoundFX ? SoundFX.enabled : true;
    const btns = document.querySelectorAll('.btn-sound-toggle');
    btns.forEach(btn => {
      btn.innerHTML = isEnabled 
        ? '<i class="ph ph-speaker-high"></i>'
        : '<i class="ph ph-speaker-slash"></i>';
      btn.title = isEnabled ? 'Disattiva gli effetti sonori' : 'Attiva gli effetti sonori';
      btn.setAttribute('aria-label', btn.title);
      btn.style.color = isEnabled ? '#f5eedc' : '#94a3b8';
    });
  },

  setupGlobalEvents: function() {
    // Scorciatoie da tastiera globali
    window.addEventListener('keydown', (e) => {
      if (e.key === 'F11') {
        e.preventDefault();
        this.toggleFullScreen();
        return;
      }
      // ESC: chiudi modali o torna alla scrivania
      if (e.key === 'Escape') {
        const editorFullscreen = document.getElementById('note-page-view')?.classList.contains('editor-fullscreen');
        const activeModal = document.querySelector('.modal-overlay.active');
        if (editorFullscreen) {
          EditorView.toggleEditorFullscreen(false);
        } else if (activeModal) {
          activeModal.classList.remove('active');
        } else if (document.getElementById('planner-view-wrapper').classList.contains('active')) {
          this.closePlanner();
        }
      }

      // CTRL+S: salva pagina se siamo nell'editor
      if ((e.ctrlKey || e.metaKey) && e.key === 's') {
        const plannerActive = document.getElementById('planner-view-wrapper').classList.contains('active');
        if (plannerActive && PlannerView.activeTab === 'notes') {
          e.preventDefault();
          EditorView.saveCurrentPage();
        }
      }
    });

    // Chiusura modali cliccando sull'overlay scuro esterno
    document.querySelectorAll('.modal-overlay').forEach(modal => {
      modal.addEventListener('click', (e) => {
        if (e.target === modal) {
          modal.classList.remove('active');
        }
      });
    });

    // Form submissions
    const maintForm = document.getElementById('maint-create-form');
    if (maintForm) maintForm.addEventListener('submit', (e) => MaintenanceView.saveTask(e));

    const maintLogForm = document.getElementById('maint-log-form');
    if (maintLogForm) maintLogForm.addEventListener('submit', (e) => MaintenanceView.saveInterventionLog(e));

    const choreForm = document.getElementById('chore-create-form');
    if (choreForm) choreForm.addEventListener('submit', (e) => ChoresView.saveGuide(e));

    const deadlineForm = document.getElementById('deadline-create-form');
    if (deadlineForm) deadlineForm.addEventListener('submit', (e) => DeadlinesView.saveDeadline(e));

    // Upload zona drag & drop per allegati
    const dropZone = document.getElementById('attachment-drop-zone');
    if (dropZone) {
      dropZone.addEventListener('dragover', (e) => {
        e.preventDefault();
        dropZone.style.borderColor = '#10b981';
      });
      dropZone.addEventListener('dragleave', (e) => {
        e.preventDefault();
        dropZone.style.borderColor = '#b8860b';
      });
      dropZone.addEventListener('drop', (e) => {
        e.preventDefault();
        dropZone.style.borderColor = '#b8860b';
        if (e.dataTransfer.files && e.dataTransfer.files[0]) {
          AttachmentsView.handleFileUpload(e.dataTransfer.files[0]);
        }
      });
    }

    // Input di ricerca rapida con debounce
    const searchInput = document.getElementById('page-search-input');
    if (searchInput) {
      let debounceTimeout = null;
      searchInput.addEventListener('input', (e) => {
        clearTimeout(debounceTimeout);
        debounceTimeout = setTimeout(() => {
          EditorView.searchQuery = e.target.value.trim();
          EditorView.fetchPages();
        }, 250);
      });
    }

    // Select di ordinamento pagine
    const sortSelect = document.getElementById('page-sort-select');
    if (sortSelect) {
      sortSelect.addEventListener('change', (e) => {
        EditorView.sortBy = e.target.value;
        EditorView.fetchPages();
      });
    }
  }
};

window.App = App;

// Avvia all'avvenuto caricamento del DOM
document.addEventListener('DOMContentLoaded', () => {
  App.init();
});

window.addEventListener("keydown", event => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    window.open("/?search=1", "_blank", "noopener");
  }
}, true);
