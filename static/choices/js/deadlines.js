/**
 * Gestore dello Scadenziario, Tasse, Tributi e Pagamenti.
 */

const DeadlinesView = {
  currentPlannerId: null,
  deadlines: [],

  loadForPlanner: async function(plannerId) {
    this.currentPlannerId = plannerId;
    await this.fetchDeadlines();
  },

  fetchDeadlines: async function() {
    try {
      const res = await fetch(`/taccuini/api/planners/${this.currentPlannerId}/deadlines`);
      if (!res.ok) return;
      this.deadlines = await res.json();
      this.renderDeadlines();
    } catch (e) {
      console.error('Errore scadenziario:', e);
    }
  },

  renderDeadlines: function() {
    const tableBody = document.getElementById('deadlines-tbody');
    if (!tableBody) return;

    let totalPending = 0;
    let overdueCount = 0;
    let paidCount = 0;

    this.deadlines.forEach(d => {
      if (d.is_paid) {
        paidCount++;
      } else {
        totalPending += d.amount || 0;
        if (d.status === 'overdue') overdueCount++;
      }
    });

    document.getElementById('stat-deadlines-pending').innerText = `${totalPending.toFixed(2)} €`;
    document.getElementById('stat-deadlines-overdue').innerText = `${overdueCount} scadenze`;
    document.getElementById('stat-deadlines-paid').innerText = `${paidCount} pagate`;

    if (this.deadlines.length === 0) {
      tableBody.innerHTML = `
        <tr>
          <td colspan="6" style="text-align: center; color: #887; padding: 30px;">
            Nessuna scadenza o tassa annotata in questa agenda.<br>
            <button type="button" class="btn-primary" style="margin-top: 10px;" onclick="DeadlinesView.openCreateModal()">
              <i class="ph ph-plus"></i> Inserisci Scadenza
            </button>
          </td>
        </tr>
      `;
      return;
    }

    tableBody.innerHTML = this.deadlines.map(d => {
      const isPaid = d.is_paid === 1;
      const statusClass = isPaid ? 'paid' : (d.status === 'overdue' ? 'overdue' : 'upcoming');
      const statusBadge = isPaid 
        ? `<span class="maint-status-pill ok"><i class="ph ph-check"></i> Pagato (${d.paid_date || 'OK'})</span>`
        : (d.status === 'overdue' 
          ? `<span class="maint-status-pill overdue"><i class="ph ph-warning"></i> Scaduta!</span>` 
          : `<span class="maint-status-pill due_soon"><i class="ph ph-clock"></i> In Attesa</span>`);

      return `
      <tr class="${statusClass}">
        <td>
          <input type="checkbox" ${isPaid ? 'checked' : ''} onchange="DeadlinesView.togglePaid(${d.id})" style="cursor:pointer; transform:scale(1.2);" title="Segna come pagata o da pagare" />
        </td>
        <td>
          <div style="font-weight: 700; color: #222;">${escapeHtml(d.title)}</div>
          <div style="font-size: 0.75rem; color: #777;">${escapeHtml(d.category)} • ${escapeHtml(d.payment_method || 'Bonifico')}</div>
        </td>
        <td><strong>${d.due_date}</strong></td>
        <td><strong style="color: ${isPaid ? '#6b7280' : '#1e3a8a'}; font-size: 1rem;">${d.amount ? d.amount.toFixed(2) + ' €' : '-'}</strong></td>
        <td>${statusBadge}</td>
        <td>
          <button type="button" class="btn-quick-act danger" onclick="DeadlinesView.deleteDeadline(${d.id}, '${escapeHtml(d.title)}')">
            <i class="ph ph-trash"></i>
          </button>
        </td>
      </tr>
      `;
    }).join('');
  },

  togglePaid: async function(id) {
    if (window.SoundFX) SoundFX.playTabClick();
    try {
      await fetch(`/taccuini/api/deadlines/${id}/toggle-paid`, { method: 'POST' });
      await this.fetchDeadlines();
    } catch (e) {
      console.error(e);
    }
  },

  openCreateModal: function() {
    document.getElementById('deadline-form-title').value = '';
    document.getElementById('deadline-form-category').value = 'Tasse & Tributi';
    document.getElementById('deadline-form-date').value = new Date().toISOString().split('T')[0];
    document.getElementById('deadline-form-amount').value = '100.00';
    document.getElementById('deadline-form-method').value = 'PagoPA';
    document.getElementById('deadline-form-notes').value = '';
    document.getElementById('modal-deadline-create').classList.add('active');
  },

  saveDeadline: async function(e) {
    e.preventDefault();
    const title = document.getElementById('deadline-form-title').value.trim();
    if (!title) return;

    const payload = {
      planner_id: this.currentPlannerId,
      title,
      category: document.getElementById('deadline-form-category').value,
      due_date: document.getElementById('deadline-form-date').value,
      amount: parseFloat(document.getElementById('deadline-form-amount').value) || 0.0,
      payment_method: document.getElementById('deadline-form-method').value,
      notes: document.getElementById('deadline-form-notes').value.trim()
    };

    try {
      const res = await fetch('/taccuini/api/deadlines', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (!res.ok) throw new Error('Errore salvataggio scadenza');
      document.getElementById('modal-deadline-create').classList.remove('active');
      await this.fetchDeadlines();
      if (window.SoundFX) SoundFX.playPenScritch();
    } catch (err) {
      alert(err.message);
    }
  },

  deleteDeadline: async function(id, title) {
    if (!await ConfirmDialog.open(`Rimuovere la scadenza "${title}"?`)) return;
    try {
      await fetch(`/taccuini/api/deadlines/${id}`, { method: 'DELETE' });
      await this.fetchDeadlines();
    } catch (e) {
      alert(e.message);
    }
  }
};

window.DeadlinesView = DeadlinesView;

