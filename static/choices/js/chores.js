/**
 * Gestore delle Guide d'uso, Manuali e Procedure per Faccende Domestiche.
 */

const ChoresView = {
  currentPlannerId: null,
  guides: [],

  loadForPlanner: async function(plannerId) {
    this.currentPlannerId = plannerId;
    await this.fetchGuides();
  },

  fetchGuides: async function() {
    try {
      const res = await fetch(`/taccuini/api/planners/${this.currentPlannerId}/chores`);
      if (!res.ok) return;
      this.guides = await res.json();
      this.renderGuides();
    } catch (e) {
      console.error('Errore guide faccende:', e);
    }
  },

  renderGuides: function() {
    const grid = document.getElementById('chores-grid');
    if (!grid) return;

    if (this.guides.length === 0) {
      grid.innerHTML = `
        <div style="grid-column: 1/-1; text-align: center; color: #786657; padding: 40px;">
          <i class="ph ph-broom" style="font-size: 2.5rem; margin-bottom: 8px; display:block;"></i>
          Nessuna guida per la casa o checklist faccende presente.<br>
          <button type="button" class="btn-primary" style="margin-top: 14px;" onclick="ChoresView.openCreateModal()">
            <i class="ph ph-plus"></i> Crea Nuova Guida o Procedura
          </button>
        </div>
      `;
      return;
    }

    grid.innerHTML = this.guides.map(g => {
      const steps = g.steps || [];
      const completedCount = steps.filter(s => s.done).length;

      return `
      <div class="chore-guide-card">
        <div style="display:flex; justify-content:space-between; align-items:flex-start;">
          <div>
            <span style="font-size: 0.72rem; text-transform: uppercase; color: #887; font-weight: 600;">${escapeHtml(g.category)} ${g.frequency ? '• ' + escapeHtml(g.frequency) : ''}</span>
            <div class="chore-guide-title">${escapeHtml(g.title)}</div>
          </div>
          <button type="button" class="btn-quick-act danger" onclick="ChoresView.deleteGuide(${g.id}, '${escapeHtml(g.title)}')">
            <i class="ph ph-trash"></i>
          </button>
        </div>

        ${g.summary ? `<p style="font-size: 0.85rem; color: #555; line-height: 1.4;">${escapeHtml(g.summary)}</p>` : ''}

        ${steps.length > 0 ? `
          <div style="display:flex; justify-content:space-between; align-items:center; font-size:0.78rem; font-weight:600; color:#6b5c50; margin-top:4px;">
            <span>Passaggi Checklist (${completedCount}/${steps.length})</span>
            <button type="button" onclick="ChoresView.resetSteps(${g.id})" style="background:none; border:none; color:#0284c7; cursor:pointer; font-size:0.75rem;">
              <i class="ph ph-arrow-counter-clockwise"></i> Ripristina
            </button>
          </div>
          <div class="chore-steps-list">
            ${steps.map(s => `
              <div class="chore-step-row ${s.done ? 'done' : ''}" onclick="ChoresView.toggleStep(${g.id}, ${s.order})">
                <span class="chore-step-box"><i class="ph ${s.done ? 'ph-check-square-fill' : 'ph-square'}"></i></span>
                <span style="font-size: 0.85rem; flex: 1;">${escapeHtml(s.instruction)}</span>
              </div>
            `).join('')}
          </div>
        ` : ''}

        ${g.content_md ? `
          <div style="margin-top: 10px; padding: 10px; background: #faf8f5; border-radius: 6px; font-size: 0.82rem; color: #443;">
            ${MarkdownEngine.render(g.content_md)}
          </div>
        ` : ''}
      </div>
      `;
    }).join('');
  },

  toggleStep: async function(guideId, stepOrder) {
    if (window.SoundFX) SoundFX.playTabClick();
    try {
      const res = await fetch(`/taccuini/api/chores/${guideId}/toggle-step?step_order=${stepOrder}`, { method: 'POST' });
      if (!res.ok) return;
      await this.fetchGuides();
    } catch (e) {
      console.error(e);
    }
  },

  resetSteps: async function(guideId) {
    if (window.SoundFX) SoundFX.playPageTurn();
    try {
      await fetch(`/taccuini/api/chores/${guideId}/reset-steps`, { method: 'POST' });
      await this.fetchGuides();
    } catch (e) {
      console.error(e);
    }
  },

  openCreateModal: function() {
    document.getElementById('chore-form-title').value = '';
    document.getElementById('chore-form-category').value = 'Faccende Domestiche';
    document.getElementById('chore-form-freq').value = 'Settimanale';
    document.getElementById('chore-form-summary').value = '';
    document.getElementById('chore-form-steps').value = '1. Controllare filtri e componenti\n2. Eseguire pulizia con detergente neutro\n3. Asciugare con panno in microfibra';
    document.getElementById('chore-form-notes').value = '';
    document.getElementById('modal-chore-create').classList.add('active');
  },

  saveGuide: async function(e) {
    e.preventDefault();
    const title = document.getElementById('chore-form-title').value.trim();
    if (!title) return;

    // Converti linee dei passaggi in JSON
    const stepsRaw = document.getElementById('chore-form-steps').value.split('\n');
    const stepsArray = [];
    let orderCounter = 1;
    stepsRaw.forEach(line => {
      line = line.trim().replace(/^[0-9]+[\.\)\-]\s*/, '');
      if (line.length > 0) {
        stepsArray.push({ order: orderCounter++, instruction: line, done: false });
      }
    });

    const payload = {
      planner_id: this.currentPlannerId,
      title,
      category: document.getElementById('chore-form-category').value,
      frequency: document.getElementById('chore-form-freq').value,
      summary: document.getElementById('chore-form-summary').value.trim(),
      steps_json: JSON.stringify(stepsArray),
      content_md: document.getElementById('chore-form-notes').value.trim()
    };

    try {
      const res = await fetch('/taccuini/api/chores', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (!res.ok) throw new Error('Errore salvataggio guida');
      document.getElementById('modal-chore-create').classList.remove('active');
      await this.fetchGuides();
      if (window.SoundFX) SoundFX.playPenScritch();
    } catch (err) {
      alert(err.message);
    }
  },

  deleteGuide: async function(id, title) {
    if (!await ConfirmDialog.open(`Rimuovere la guida "${title}"?`)) return;
    try {
      await fetch(`/taccuini/api/chores/${id}`, { method: 'DELETE' });
      await this.fetchGuides();
    } catch (e) {
      alert(e.message);
    }
  }
};

window.ChoresView = ChoresView;

