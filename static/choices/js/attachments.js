/**
 * Gestore dell'Archivio Allegati, Ricevute, Foto e Manuali PDF.
 */

const AttachmentsView = {
  currentPlannerId: null,
  attachments: [],
  activeFilter: 'all',
  searchQuery: '',

  loadForPlanner: async function(plannerId) {
    this.currentPlannerId = plannerId;
    await this.fetchAttachments();
  },

  fetchAttachments: async function() {
    try {
      const res = await fetch(`/taccuini/api/attachments/planner/${this.currentPlannerId}`);
      if (!res.ok) return;
      this.attachments = await res.json();
      this.renderAttachments();
    } catch (e) {
      console.error('Errore allegati:', e);
    }
  },

  renderAttachments: function() {
    const grid = document.getElementById('attachments-grid');
    if (!grid) return;

    if (this.attachments.length === 0) {
      grid.innerHTML = `
        <div style="grid-column: 1/-1; text-align: center; color: #887; padding: 30px;">
          Nessun file o documento allegato in questo taccuino.<br>
          Trascina un file nella casella sopra o clicca per caricare.
        </div>
      `;
      return;
    }

    const filtered = this.attachments.filter(a => {
      const kind = this.getFileCategory(a);
      const matchesType = this.activeFilter === 'all' || this.activeFilter === kind ||
        (this.activeFilter === 'documents' && ['documents', 'pdf'].includes(kind));
      const query = this.searchQuery.trim().toLocaleLowerCase();
      const matchesQuery = !query || `${a.filename || ''} ${a.description || ''} ${a.mime_type || ''}`.toLocaleLowerCase().includes(query);
      return matchesType && matchesQuery;
    });
    if (filtered.length === 0) {
      grid.innerHTML = '<div class="attachments-empty-filter">Nessun file corrisponde ai filtri selezionati.</div>';
      return;
    }

    grid.innerHTML = filtered.map(a => {
      const isImg = a.mime_type && a.mime_type.startsWith('image/');
      const sizeKb = (a.file_size / 1024).toFixed(1);

      return `
      <div class="attachment-file-card">
        <div class="attachment-preview-box">
          ${isImg 
            ? `<img src="${a.url}" alt="${escapeHtml(a.filename)}" loading="lazy" />` 
            : `<i class="ph ph-file-pdf" style="font-size: 3rem; color: #dc2626;"></i>`}
        </div>
        <div class="attachment-details">
          <span class="attachment-name" title="${escapeHtml(a.filename)}">${escapeHtml(a.filename)}</span>
          <span style="font-size: 0.72rem; color: #887;">${sizeKb} KB • ${a.created_at ? a.created_at.split(' ')[0] : ''}</span>
          
          <div style="display:flex; justify-content:space-between; align-items:center; margin-top:8px;">
            <button type="button" class="btn-desk-action" style="padding:3px 8px; font-size:0.75rem;" onclick="AttachmentsView.copyMarkdownLink('${escapeHtml(a.filename)}', '${a.url}', ${isImg})" title="Copia codice Markdown per incollare nella pagina">
              <i class="ph ph-copy"></i> Copia MD
            </button>
            <a href="${a.url}" target="_blank" download="${escapeHtml(a.filename)}" class="btn-quick-act" title="Scarica file">
              <i class="ph ph-download-simple"></i>
            </a>
            <button type="button" class="btn-quick-act danger" onclick="AttachmentsView.deleteAttachment(${a.id})" title="Elimina allegato">
              <i class="ph ph-trash"></i>
            </button>
          </div>
        </div>
      </div>
      `;
    }).join('');
  },

  getFileCategory: function(file) {
    const name = (file.filename || '').toLowerCase();
    const mime = (file.mime_type || '').toLowerCase();
    const ext = name.includes('.') ? name.split('.').pop() : '';
    if (mime.startsWith('image/') || ['png','jpg','jpeg','gif','webp','bmp','svg','heic'].includes(ext)) return 'images';
    if (mime === 'application/pdf' || ext === 'pdf') return 'pdf';
    if (['zip','rar','7z','tar','gz'].includes(ext) || /zip|compressed|archive/.test(mime)) return 'archives';
    if (['py','cs','js','ts','html','htm','css','scss','razor','cshtml','json','xml','sql','sh','bat','ps1','java','cpp','c','go','rs','php','yaml','yml'].includes(ext) || /text\/x-|javascript|json|xml/.test(mime)) return 'code';
    return 'documents';
  },

  setFilter: function(filter, button) {
    this.activeFilter = filter;
    document.querySelectorAll('.attachment-filter-btn').forEach(b => b.classList.toggle('active', b === button));
    this.renderAttachments();
  },

  setSearch: function(query) {
    this.searchQuery = query;
    this.renderAttachments();
  },

  copyMarkdownLink: function(filename, url, isImage) {
    const md = isImage ? `![${filename}](${url})` : `📎 [${filename}](${url})`;
    navigator.clipboard.writeText(md).then(() => {
      alert(`Codice Markdown copiato negli appunti:\n${md}\n\nPuoi incollarlo in qualsiasi pagina del diario!`);
    });
  },

  handleFileUpload: function(file) {
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async (e) => {
      const base64Data = e.target.result;
      const payload = {
        planner_id: this.currentPlannerId,
        filename: file.name,
        mime_type: file.type || 'application/octet-stream',
        base64_data: base64Data,
        description: 'File caricato dall archivio allegati'
      };

      try {
        const res = await fetch('/taccuini/api/attachments/upload', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        if (!res.ok) throw new Error('Errore durante il caricamento');
        await this.fetchAttachments();
        if (window.SoundFX) SoundFX.playPenScritch();
      } catch (err) {
        alert(err.message);
      }
    };
    reader.readAsDataURL(file);
  },

  deleteAttachment: async function(id) {
    if (!await ConfirmDialog.open('Eliminare definitivamente questo allegato?')) return;
    try {
      await fetch(`/taccuini/api/attachments/${id}`, { method: 'DELETE' });
      await this.fetchAttachments();
    } catch (e) {
      alert(e.message);
    }
  }
};

window.AttachmentsView = AttachmentsView;

