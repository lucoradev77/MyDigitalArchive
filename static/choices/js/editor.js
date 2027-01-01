/**
 * Gestore dell'Editor delle Pagine, Formattazione Markdown, Font Calligrafici e Allegati.
 */

const EditorView = {
  currentPlannerId: null,
  currentPageId: null,
  pages: [],
  searchQuery: '',
  sortBy: 'date_desc',
  isEditing: false, // Default: Modalità Lettura (solo anteprima Markdown)

  requestHeaders: function(json = false) {
    const headers = json ? { 'Content-Type': 'application/json' } : {};
    const token = this.currentPlannerId ? sessionStorage.getItem(`planner-token-${this.currentPlannerId}`) : null;
    if (token) headers['X-Planner-Token'] = token;
    return headers;
  },

  clearPrivateData: function() {
    this.pages = [];
    this.currentPageId = null;
    this.currentPlannerId = null;
    const list = document.getElementById('pages-list-container');
    const editor = document.getElementById('page-editor-textarea');
    const title = document.getElementById('page-input-title');
    const date = document.getElementById('page-input-date');
    const tags = document.getElementById('page-input-tags');
    const preview = document.getElementById('page-rendered-preview');
    if (list) list.replaceChildren();
    if (editor) editor.value = '';
    if (title) title.value = '';
    if (date) date.value = '';
    if (tags) tags.value = '';
    if (preview) preview.replaceChildren();
  },

  loadForPlanner: async function(plannerId, selectPageId = null) {
    this.currentPlannerId = plannerId;
    this.isEditing = false;
    await this.fetchPages();
    if (selectPageId) {
      this.selectPage(selectPageId);
    } else if (this.pages.length > 0) {
      this.selectPage(this.pages[0].id);
    } else {
      this.createNewPage();
    }
  },

  fetchPages: async function() {
    try {
      let url = `/taccuini/api/planners/${this.currentPlannerId}/pages?sort_by=${this.sortBy}`;
      if (this.searchQuery) {
        url += `&q=${encodeURIComponent(this.searchQuery)}`;
      }
      const res = await fetch(url, { headers: this.requestHeaders() });
      if (!res.ok) return;
      this.pages = await res.json();
      this.renderPagesList();
    } catch (e) {
      console.error('Errore caricamento pagine:', e);
    }
  },

  renderPagesList: function() {
    const listEl = document.getElementById('pages-list-container');
    if (!listEl) return;

    if (this.pages.length === 0) {
      listEl.innerHTML = `
        <div style="text-align: center; color: #8c7b6c; padding: 24px 10px; font-size: 0.82rem;">
          <i class="ph ph-notepad" style="font-size: 2rem; margin-bottom: 6px; display:block;"></i>
          Nessuna pagina trovata.<br>Clicca "Nuova Pagina" per iniziare a scrivere.
        </div>
      `;
      return;
    }

    listEl.innerHTML = this.pages.map(p => {
      const isActive = this.currentPageId === p.id ? 'active' : '';
      const tagsList = p.tags ? p.tags.split(',').filter(t => t.trim().length > 0) : [];
      const snippet = p.content_md ? p.content_md.replace(/[#*`_~]/g, '').slice(0, 60) : 'Nessun testo...';

      return `
      <div class="page-list-card ${isActive}" onclick="EditorView.selectPage(${p.id})">
        <div class="page-card-header">
          <span class="page-card-date">${p.date}</span>
          <button type="button" class="btn-star" onclick="event.stopPropagation(); EditorView.toggleFavorite(${p.id})" style="background:none;border:none;cursor:pointer;color:${p.is_favorite ? '#f59e0b' : '#cbd5e1'}; font-size:1.1rem;">
            <i class="ph ${p.is_favorite ? 'ph-star-fill' : 'ph-star'}"></i>
          </button>
        </div>
        <div class="page-card-title">${escapeHtml(p.title)}</div>
        <div class="page-card-snippet">${escapeHtml(snippet)}</div>
        ${tagsList.length > 0 ? `
          <div class="page-card-tags">
            ${tagsList.map(t => `<span class="tag-badge">#${escapeHtml(t.trim())}</span>`).join('')}
          </div>
        ` : ''}
      </div>
      `;
    }).join('');
  },

  selectPage: async function(pageId) {
    if (window.SoundFX) SoundFX.playPageTurn();
    this.toggleEditorFullscreen(false);
    this.currentPageId = pageId;
    this.isEditing = false; // All'apertura mostra la visualizzazione pulita
    this.renderPagesList();

    try {
      const res = await fetch(`/taccuini/api/pages/${pageId}`, { headers: this.requestHeaders() });
      if (!res.ok) return;
      const page = await res.json();

      // Dati per modalità modifica
      document.getElementById('page-input-title').value = page.title;
      document.getElementById('page-input-date').value = page.date;
      document.getElementById('page-input-tags').value = page.tags || '';
      document.getElementById('page-editor-textarea').value = page.content_md || '';

      // Dati per modalità lettura
      const readingTitleEl = document.getElementById('reading-page-title');
      if (readingTitleEl) readingTitleEl.innerText = page.title;
      const readingDateEl = document.getElementById('reading-page-date');
      if (readingDateEl) readingDateEl.innerText = page.date;
      const readingTagsEl = document.getElementById('reading-page-tags');
      if (readingTagsEl) {
        const tags = page.tags ? page.tags.split(',').filter(t => t.trim().length > 0) : [];
        readingTagsEl.innerHTML = tags.map(t => `<span class="tag-badge">#${escapeHtml(t.trim())}</span>`).join(' ');
      }

      // Font Style, Size e Ink
      this.setFontStyle(page.font_style || 'handwriting-1', false);
      this.setFontSize(page.font_size || 'medium', false);
      this.setInkColor(page.ink_color || '#1c2541', false);

      this.updateLivePreview();
      this.updateModeUI();
    } catch (e) {
      console.error('Errore selezione pagina:', e);
    }
  },

  enterEditMode: function() {
    if (window.SoundFX) SoundFX.playPenScritch();
    this.isEditing = true;
    this.updateModeUI();
    this.enableImageResizing(document.getElementById('page-rendered-preview'));
    const textarea = document.getElementById('page-editor-textarea');
    if (textarea) textarea.focus();
  },

  cancelEditMode: function() {
    this.toggleEditorFullscreen(false);
    this.isEditing = false;
    this.updateModeUI();
  },

  toggleEditorFullscreen: function(forceState) {
    const pageView = document.getElementById('note-page-view');
    const button = document.getElementById('btn-editor-fullscreen');
    if (!pageView) return;

    const isFullscreen = forceState !== undefined
      ? forceState
      : !pageView.classList.contains('editor-fullscreen');

    pageView.classList.toggle('editor-fullscreen', isFullscreen);
    if (button) {
      button.innerHTML = isFullscreen
        ? '<i class="ph ph-arrows-in"></i>'
        : '<i class="ph ph-arrows-out"></i>';
      button.title = isFullscreen
        ? 'Riduci editor e anteprima'
        : 'Espandi editor e anteprima';
      button.setAttribute('aria-label', button.title);
    }
  },

  updateModeUI: function() {
    const pageView = document.getElementById('note-page-view');
    if (!pageView) return;
    if (this.isEditing) {
      pageView.classList.remove('mode-reading');
      pageView.classList.add('mode-editing');
    } else {
      pageView.classList.remove('mode-editing');
      pageView.classList.add('mode-reading');
    }
  },

  createNewPage: function() {
    if (window.SoundFX) SoundFX.playPageTurn();
    this.currentPageId = null;
    this.isEditing = true; // Quando si crea una nuova pagina, si entra subito in modifica
    this.renderPagesList();

    const todayStr = new Date().toISOString().split('T')[0];
    document.getElementById('page-input-title').value = 'Nuova Pagina';
    document.getElementById('page-input-date').value = todayStr;
    document.getElementById('page-input-tags').value = '';
    document.getElementById('page-editor-textarea').value = `# Nuova Pagina del ${todayStr}\n\nScrivi qui i tuoi appunti, istruzioni o codice...\n\n- [ ] Primo punto da fare\n- [ ] Secondo punto\n\n`;

    const readingTitleEl = document.getElementById('reading-page-title');
    if (readingTitleEl) readingTitleEl.innerText = 'Nuova Pagina';
    const readingDateEl = document.getElementById('reading-page-date');
    if (readingDateEl) readingDateEl.innerText = todayStr;
    const readingTagsEl = document.getElementById('reading-page-tags');
    if (readingTagsEl) readingTagsEl.innerHTML = '';

    this.setFontStyle('handwriting-1', false);
    this.setFontSize('medium', false);
    this.setInkColor('#1c2541', false);

    this.updateLivePreview();
    this.updateModeUI();
    document.getElementById('page-input-title').focus();
  },

  saveCurrentPage: async function(options = {}) {
    const keepEditing = options.keepEditing === true;
    const title = document.getElementById('page-input-title').value.trim() || 'Senza Titolo';
    const date = document.getElementById('page-input-date').value || new Date().toISOString().split('T')[0];
    const tags = document.getElementById('page-input-tags').value.trim();
    const content_md = document.getElementById('page-editor-textarea').value;
    const font_style = document.getElementById('font-style-select').value;
    const font_size = document.querySelector('.btn-font-size.active')?.dataset.size || 'medium';
    const ink_color = document.querySelector('.ink-dot.selected')?.dataset.color || '#1c2541';

    const payload = {
      title,
      date,
      tags,
      content_md,
      font_style,
      font_size,
      ink_color
    };

    try {
      if (this.currentPageId) {
        // Aggiorna
        const res = await fetch(`/taccuini/api/pages/${this.currentPageId}`, {
          method: 'PUT',
          headers: this.requestHeaders(true),
          body: JSON.stringify(payload)
        });
        if (!res.ok) throw new Error('Errore salvataggio pagina');
      } else {
        // Crea nuova
        payload.planner_id = this.currentPlannerId;
        const res = await fetch('/taccuini/api/pages', {
          method: 'POST',
          headers: this.requestHeaders(true),
          body: JSON.stringify(payload)
        });
        if (!res.ok) throw new Error('Errore creazione pagina');
        const newPage = await res.json();
        this.currentPageId = newPage.id;
      }

      if (window.SoundFX) SoundFX.playPenScritch();
      
      // L'upload salva anche il Markdown inserito, ma lascia aperto l'editor.
      if (!keepEditing) {
        this.toggleEditorFullscreen(false);
        this.isEditing = false;
      }
      await this.fetchPages();
      if (keepEditing) {
        this.updateModeUI();
        this.renderPagesList();
      } else {
        this.selectPage(this.currentPageId);
      }

      // Feedback visivo salvataggio
      const saveBtn = document.getElementById('btn-save-page');
      if (saveBtn) {
        const orig = saveBtn.innerHTML;
        saveBtn.innerHTML = '<i class="ph ph-check"></i> Salvato!';
        setTimeout(() => saveBtn.innerHTML = orig, 1800);
      }
    } catch (e) {
      alert(e.message);
    }
  },

  deleteCurrentPage: async function() {
    if (!this.currentPageId) return;
    if (!await ConfirmDialog.open('Sei sicuro di voler eliminare questa pagina?')) return;

    try {
      const res = await fetch(`/taccuini/api/pages/${this.currentPageId}`, { method: 'DELETE', headers: this.requestHeaders() });
      if (!res.ok) throw new Error('Errore eliminazione');
      this.currentPageId = null;
      await this.fetchPages();
      if (this.pages.length > 0) {
        this.selectPage(this.pages[0].id);
      } else {
        this.createNewPage();
      }
    } catch (e) {
      alert(e.message);
    }
  },

  getExportDocument: function() {
    const title = document.getElementById('reading-page-title')?.textContent || 'Pagina';
    const date = document.getElementById('reading-page-date')?.textContent || '';
    const content = document.getElementById('page-rendered-preview')?.innerHTML || '';
    return { title, date, content };
  },

  printCurrentPage: function() {
    const page = this.getExportDocument();
    const printWindow = window.open('', '_blank');
    if (!printWindow) {
      alert('Consenti i popup per aprire la pagina di stampa.');
      return;
    }
    printWindow.document.write(`<!doctype html><html lang="it"><head><meta charset="utf-8"><title>${escapeHtml(page.title)}</title>
      <link rel="stylesheet" href="/static/choices/css/markdown.css"><style>
      body{font:16px Georgia,serif;color:#1c2541;max-width:850px;margin:40px auto;padding:0 24px}
      h1{font-size:28px;border-bottom:1px solid #ddd;padding-bottom:12px}.date{color:#666;font-size:13px;margin-bottom:24px}
      .code-terminal-card{border:1px solid #ccc;border-radius:6px;padding:12px;margin:16px 0}.code-terminal-header{font-weight:bold;margin-bottom:8px}
      @media print{body{margin:0 auto}.code-terminal-card{break-inside:avoid}}
      </style></head><body><h1>${escapeHtml(page.title)}</h1><div class="date">${escapeHtml(page.date)}</div>${page.content}</body></html>`);
    printWindow.document.close();
    printWindow.focus();
    printWindow.setTimeout(() => printWindow.print(), 400);
  },

  exportCurrentPageToWord: function() {
    const page = this.getExportDocument();
    const documentHtml = `<!doctype html><html lang="it"><head><meta charset="utf-8"><style>
      body{font-family:Calibri,Arial,sans-serif;color:#1c2541}h1{border-bottom:1px solid #ddd;padding-bottom:8px}
      pre{background:#f4f4f4;border:1px solid #ddd;padding:12px;white-space:pre-wrap}blockquote{border-left:3px solid #b8860b;padding-left:12px}
      table{border-collapse:collapse}td,th{border:1px solid #aaa;padding:6px}
      </style></head><body><h1>${escapeHtml(page.title)}</h1><p><small>${escapeHtml(page.date)}</small></p>${page.content}</body></html>`;
    const blob = new Blob(['\ufeff', documentHtml], { type: 'application/msword;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${(page.title || 'pagina').replace(/[\\/:*?"<>|]+/g, '-').trim() || 'pagina'}.doc`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  },

  toggleFavorite: async function(pageId) {
    try {
      const res = await fetch(`/taccuini/api/pages/${pageId}/toggle-favorite`, { method: 'POST', headers: this.requestHeaders() });
      if (!res.ok) return;
      await this.fetchPages();
    } catch (e) {
      console.error(e);
    }
  },

  updateLivePreview: function() {
    const textarea = document.getElementById('page-editor-textarea');
    const preview = document.getElementById('page-rendered-preview');
    if (!textarea || !preview) return;

    const md = textarea.value;
    preview.innerHTML = MarkdownEngine.render(md);
    this.enableImageResizing(preview);
  },

  enableImageResizing: function(preview) {
    if (!preview || !this.isEditing) return;
    preview.querySelectorAll('.md-image-card').forEach(card => {
      if (card.dataset.resizeReady) return;
      card.dataset.resizeReady = 'true';
      card.classList.add('md-image-resizable');
      card.addEventListener('pointerdown', () => {
        card.dataset.resizeStart = `${card.getBoundingClientRect().width},${card.getBoundingClientRect().height}`;
      });
      card.addEventListener('pointerup', () => {
        const start = (card.dataset.resizeStart || '').split(',').map(Number);
        const rect = card.getBoundingClientRect();
        if (start.length === 2 && (Math.abs(rect.width - start[0]) > 2 || Math.abs(rect.height - start[1]) > 2)) {
          this.saveImageMarkdownWidth(card);
        }
      });
    });
  },

  updateImageMarkdownWidth: function(card) {
    const textarea = document.getElementById('page-editor-textarea');
    const image = card.querySelector('img');
    if (!textarea || !image || !image.naturalWidth || !image.width) return;
    const width = Math.round(card.getBoundingClientRect().width);
    const url = image.getAttribute('src');
    const alt = image.getAttribute('alt') || '';
    const imageMarkdown = new RegExp(`!\\[${escapeRegExp(alt)}\\]\\(${escapeRegExp(url)}\\)(?:\\{width=\\d+(?:px)?\\})?`);
    if (!imageMarkdown.test(textarea.value)) return;
    textarea.value = textarea.value.replace(imageMarkdown, `![${alt}](${url}){width=${width}}`);
  },

  saveImageMarkdownWidth: async function(card) {
    this.updateImageMarkdownWidth(card);
    await this.saveCurrentPage({ keepEditing: true });
  },

  toggleMarkdownHelp: function() {
    const help = document.getElementById('markdown-help');
    const button = document.querySelector('.md-help-button');
    if (!help || !button) return;
    const isOpening = help.hidden;
    help.hidden = !isOpening;
    help.style.display = isOpening ? 'block' : 'none';
    button.setAttribute('aria-expanded', String(isOpening));
  },

  setFontStyle: function(styleName, triggerSave = false) {
    const select = document.getElementById('font-style-select');
    if (select) select.value = styleName;

    const preview = document.getElementById('page-rendered-preview');
    const textarea = document.getElementById('page-editor-textarea');

    const allFontClasses = ['font-handwriting-1', 'font-handwriting-2', 'font-handwriting-3', 'font-handwriting-4', 'font-handwriting-5', 'font-handwriting-6', 'font-typewriter', 'font-serif', 'font-sans'];
    allFontClasses.forEach(c => {
      if (preview) preview.classList.remove(c);
      if (textarea) textarea.classList.remove(c);
    });

    const availableStyles = ['handwriting-1', 'handwriting-2', 'handwriting-3', 'handwriting-4', 'handwriting-5', 'handwriting-6', 'typewriter', 'serif', 'sans'];
    const selectedStyle = availableStyles.includes(styleName) ? styleName : 'handwriting-1';
    if (preview) preview.classList.add(`font-${selectedStyle}`);
    if (textarea) textarea.classList.add(`font-${selectedStyle}`);
    if (select) select.value = selectedStyle;
  },

  setFontSize: function(sizeName, triggerSave = false) {
    const btns = document.querySelectorAll('.btn-font-size');
    btns.forEach(b => {
      if (b.dataset.size === sizeName) b.classList.add('active');
      else b.classList.remove('active');
    });

    const preview = document.getElementById('page-rendered-preview');
    if (preview) {
      preview.classList.remove('size-small', 'size-medium', 'size-large');
      preview.classList.add(`size-${sizeName}`);
    }
  },

  setInkColor: function(colorHex, triggerSave = false) {
    const dots = document.querySelectorAll('.ink-dot');
    dots.forEach(d => {
      if (d.dataset.color.toLowerCase() === colorHex.toLowerCase()) d.classList.add('selected');
      else d.classList.remove('selected');
    });

    const preview = document.getElementById('page-rendered-preview');
    if (preview) {
      preview.style.color = colorHex;
    }
  },

  // Inserimento rapido markdown
  insertMarkdown: function(syntax) {
    const textarea = document.getElementById('page-editor-textarea');
    if (!textarea) return;

    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const text = textarea.value;
    const selected = text.substring(start, end);

    let replacement = '';
    let cursorOffset = 0;

    switch (syntax) {
      case 'h1':
        replacement = `# ${selected || 'Titolo Intestazione'}\n`;
        break;
      case 'h2':
        replacement = `## ${selected || 'Sottotitolo'}\n`;
        break;
      case 'bold':
        replacement = `**${selected || 'testo in grassetto'}**`;
        cursorOffset = 2;
        break;
      case 'italic':
        replacement = `*${selected || 'testo in corsivo'}*`;
        cursorOffset = 1;
        break;
      case 'checklist':
        replacement = `- [ ] ${selected || 'Attività da svolgere'}\n`;
        break;
      case 'list':
        replacement = `- ${selected || 'Elemento elenco'}\n`;
        break;
      case 'quote':
        replacement = `> ${selected || 'Nota importante o promemoria...'}\n`;
        break;
      case 'bash':
        replacement = `\n\`\`\`bash\n# Comando o script Bash\n$ ${selected || 'sudo systemctl status servizio'}\n\`\`\`\n`;
        break;
      case 'python':
        replacement = `\n\`\`\`python\n\n\`\`\`\n`;
        cursorOffset = replacement.indexOf('\n\n') + 1;
        break;
      case 'csharp':
        replacement = `\n\`\`\`csharp\n\n\`\`\`\n`;
        cursorOffset = replacement.indexOf('\n\n') + 1;
        break;
      case 'code': {
        const language = (window.prompt('Linguaggio del codice? (es. html, razor, css, javascript)', 'html') || '').trim().toLowerCase();
        if (!language || !/^[a-z0-9_+#.-]+$/.test(language)) return;
        replacement = `\n\`\`\`${language}\n\n\`\`\`\n`;
        cursorOffset = replacement.indexOf('\n\n') + 1;
        break;
      }
      case 'table':
        replacement = `\n| Componente | Frequenza | Stato |\n| :--- | :--- | :--- |\n| Caldaia | Annuale | Regolare |\n| Filtro Aria | 6 Mesi | In scadenza |\n\n`;
        break;
    }

    textarea.value = text.substring(0, start) + replacement + text.substring(end);
    textarea.focus();
    if (syntax === 'python' || syntax === 'csharp' || syntax === 'code') {
      const cursor = start + cursorOffset;
      textarea.setSelectionRange(cursor, cursor);
    }
    this.updateLivePreview();
  },

  // Upload immagine / allegato e inserimento Markdown
  uploadImageFromFilePicker: function(event) {
    const file = event.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async (e) => {
      const base64Data = e.target.result;
      const payload = {
        planner_id: this.currentPlannerId,
        page_id: this.currentPageId,
        filename: file.name,
        mime_type: file.type || 'application/octet-stream',
        base64_data: base64Data,
        description: `Immagine inserita nella pagina`
      };

      try {
        const res = await fetch('/taccuini/api/attachments/upload', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        if (!res.ok) throw new Error('Errore durante il caricamento');
        const data = await res.json();

        // Inserisci tag markdown nell'editor
        const tag = data.is_image ? `\n![${data.filename}](${data.url})\n` : `\n📎 [Scarica ${data.filename}](${data.url})\n`;
        const textarea = document.getElementById('page-editor-textarea');
        const start = textarea.selectionStart;
        textarea.value = textarea.value.substring(0, start) + tag + textarea.value.substring(start);
        this.updateLivePreview();
        await this.saveCurrentPage({ keepEditing: true });
      } catch (err) {
        alert(err.message);
      }
    };
    reader.readAsDataURL(file);
    event.target.value = ''; // Reset per consentire nuovo upload
  }
};

window.EditorView = EditorView;

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

