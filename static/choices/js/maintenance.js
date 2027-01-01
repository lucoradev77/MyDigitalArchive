/**
 * Gestore delle Manutenzioni Casa (impianti, caldaia, filtri, elettrodomestici).
 */

const MaintenanceView = {
  currentPlannerId: null,
  tasks: [],
  selectedTaskId: null,

  loadForPlanner: async function(plannerId) {
    this.currentPlannerId = plannerId;
    await this.fetchTasks();
  },

  fetchTasks: async function() {
    try {
      const res = await fetch(`/taccuini/api/planners/${this.currentPlannerId}/maintenance`);
      if (!res.ok) return;
      this.tasks = await res.json();
      this.renderTasks();
    } catch (e) {
      console.error('Errore manutenzioni:', e);
    }
  },

  renderTasks: function() {
    const grid = document.getElementById('maintenance-grid');
    if (!grid) return;

    if (this.tasks.length === 0) {
      grid.innerHTML = `
        <div style="grid-column: 1/-1; text-align: center; color: #786657; padding: 40px;">
          <i class="ph ph-wrench" style="font-size: 2.5rem; margin-bottom: 8px; display:block;"></i>
          Nessuna attività di manutenzione registrata in questo taccuino.<br>
          <button type="button" class="btn-primary" style="margin-top: 14px;" onclick="MaintenanceView.openCreateModal()">
            <i class="ph ph-plus"></i> Aggiungi Impianto o Manutenzione
          </button>
        </div>
      `;
      return;
    }

    grid.innerHTML = this.tasks.map(t => {
      const status = t.computed_status || 'ok';
      const statusLabels = {
        'ok': 'Regolare',
        'due_soon': 'In Scadenza',
        'overdue': 'Scaduto!'
      };

      return `
      <div class="maint-card ${status}">
        <div class="maint-card-top">
          <div>
            <span style="font-size: 0.72rem; text-transform: uppercase; color: #887; font-weight: 600;">${escapeHtml(t.category)} ${t.location ? '• ' + escapeHtml(t.location) : ''}</span>
            <div class="maint-card-title">${escapeHtml(t.title)}</div>
          </div>
          <span class="maint-status-pill ${status}">${statusLabels[status]}</span>
        </div>

        <div class="maint-info-row">
          <span><i class="ph ph-calendar"></i> Prossimo Controllo:</span>
          <strong>${t.next_due_date || 'Non pianificato'}</strong>
        </div>

        <div class="maint-info-row">
          <span><i class="ph ph-clock-counter-clockwise"></i> Ultimo Intervento:</span>
          <span>${t.last_done_date || 'Mai registrato'}</span>
        </div>

        <div class="maint-info-row">
          <span><i class="ph ph-user-gear"></i> Tecnico / Ditta:</span>
          <span>${t.technician_name ? escapeHtml(t.technician_name) : 'Fai-da-te'}</span>
        </div>

        ${t.notes ? `<div class="maint-notes">${escapeHtml(t.notes)}</div>` : ''}

        <div class="maint-actions-row">
          <button type="button" class="btn-log-intervention" onclick="MaintenanceView.openLogModal(${t.id}, '${escapeHtml(t.title)}')">
            <i class="ph ph-check-circle"></i> Registra Intervento
          </button>
          <button type="button" class="btn-quick-act danger" onclick="MaintenanceView.deleteTask(${t.id}, '${escapeHtml(t.title)}')">
            <i class="ph ph-trash"></i>
          </button>
        </div>
      </div>
      `;
    }).join('');
  },

  openCreateModal: function() {
    document.getElementById('maint-form-title').value = '';
    document.getElementById('maint-form-category').value = 'Riscaldamento';
    document.getElementById('maint-form-location').value = '';
    document.getElementById('maint-form-freq').value = '12';
    document.getElementById('maint-form-last-done').value = '';
    document.getElementById('maint-form-next-due').value = '';
    document.getElementById('maint-form-tech').value = '';
    document.getElementById('maint-form-cost').value = '0';
    document.getElementById('maint-form-notes').value = '';
    document.getElementById('modal-maint-create').classList.add('active');
  },

  saveTask: async function(e) {
    e.preventDefault();
    const title = document.getElementById('maint-form-title').value.trim();
    if (!title) return;

    const payload = {
      planner_id: this.currentPlannerId,
      title,
      category: document.getElementById('maint-form-category').value,
      location: document.getElementById('maint-form-location').value.trim(),
      frequency_months: parseInt(document.getElementById('maint-form-freq').value) || 12,
      last_done_date: document.getElementById('maint-form-last-done').value || null,
      next_due_date: document.getElementById('maint-form-next-due').value || null,
      technician_name: document.getElementById('maint-form-tech').value.trim(),
      estimated_cost: parseFloat(document.getElementById('maint-form-cost').value) || 0,
      notes: document.getElementById('maint-form-notes').value.trim()
    };

    try {
      const res = await fetch('/taccuini/api/maintenance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (!res.ok) throw new Error('Errore creazione manutenzione');
      document.getElementById('modal-maint-create').classList.remove('active');
      await this.fetchTasks();
      if (window.SoundFX) SoundFX.playPenScritch();
    } catch (err) {
      alert(err.message);
    }
  },

  openLogModal: function(taskId, title) {
    this.selectedTaskId = taskId;
    document.getElementById('log-task-title').innerText = title;
    document.getElementById('log-form-date').value = new Date().toISOString().split('T')[0];
    document.getElementById('log-form-cost').value = '0';
    document.getElementById('log-form-tech').value = '';
    document.getElementById('log-form-notes').value = '';
    document.getElementById('modal-maint-log').classList.add('active');
  },

  saveInterventionLog: async function(e) {
    e.preventDefault();
    if (!this.selectedTaskId) return;

    const payload = {
      task_id: this.selectedTaskId,
      done_date: document.getElementById('log-form-date').value,
      cost: parseFloat(document.getElementById('log-form-cost').value) || 0,
      technician: document.getElementById('log-form-tech').value.trim(),
      notes: document.getElementById('log-form-notes').value.trim(),
      update_next_due: true
    };

    try {
      const res = await fetch(`/taccuini/api/maintenance/${this.selectedTaskId}/log`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (!res.ok) throw new Error('Errore registrazione');
      document.getElementById('modal-maint-log').classList.remove('active');
      await this.fetchTasks();
      if (window.SoundFX) SoundFX.playPenScritch();
    } catch (err) {
      alert(err.message);
    }
  },

  deleteTask: async function(id, title) {
    if (!await ConfirmDialog.open(`Rimuovere la scheda di manutenzione "${title}"?`)) return;
    try {
      await fetch(`/taccuini/api/maintenance/${id}`, { method: 'DELETE' });
      await this.fetchTasks();
    } catch (e) {
      alert(e.message);
    }
  }
};

window.MaintenanceView = MaintenanceView;

