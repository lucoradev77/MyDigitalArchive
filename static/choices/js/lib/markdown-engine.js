/**
 * Markdown Engine & Code Syntax Highlighter autonomo per 'Scrivania & Agende'.
 * Funziona al 100% offline e supporta evidenziazione Bash/Shell, Python, SQL, tabelle, checklist e immagini.
 */

const MarkdownEngine = {
  // Parsing completo Markdown -> HTML
  render: function(md) {
    if (!md) return '';
    let text = md;

    // Normalizza ritorni a capo
    text = text.replace(/\r\n/g, '\n');

    // 1. Blocchi di codice ```lang ... ```
    const codeBlocks = [];
    text = text.replace(/```([a-zA-Z0-9_\-\+]*)\n([\s\S]*?)```/g, function(match, lang, code) {
      const id = `§§CODEBLOCK${codeBlocks.length}§§`;
      codeBlocks.push({ lang: (lang || 'bash').toLowerCase().trim(), code: code });
      return id;
    });

    // 2. Codice inline `...` (usa delimitatori senza underscore per evitare conflitti con corsivo)
    const inlineCodes = [];
    text = text.replace(/`([^`\n]+)`/g, function(match, code) {
      const id = `§§INLINECODE${inlineCodes.length}§§`;
      inlineCodes.push(code);
      return id;
    });

    // Metti da parte immagini e link già convertiti: i simboli Markdown nei
    // loro attributi (per esempio gli underscore dei nomi file) non vanno interpretati.
    const inlineElements = [];
    const storeInlineElement = (html) => {
      const id = `§§INLINEELEMENT${inlineElements.length}§§`;
      inlineElements.push(html);
      return id;
    };

    // 3. Immagini: ![alt](url "title")
    text = text.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)(?:\{width=(\d+)(?:px)?\})?/g, function(match, alt, url, title, width) {
      const t = title ? ` title="${escapeHtml(title)}"` : '';
      const dimensions = width ? ` data-width="${Math.min(1200, Math.max(80, Number(width)))}" style="width:${Math.min(1200, Math.max(80, Number(width)))}px"` : '';
      const downloadName = escapeHtml(decodeURIComponent(url.split('/').pop().split('?')[0] || 'immagine'));
      return storeInlineElement(`<div class="md-image-card"${dimensions}>
        <a href="${escapeHtml(url)}" target="_blank" title="Clicca per ingrandire">
          <img src="${escapeHtml(url)}" alt="${escapeHtml(alt)}"${t} loading="lazy" />
        </a>
        <a class="md-image-download" href="${escapeHtml(url)}" download="${downloadName}" title="Scarica immagine"><i class="ph ph-download-simple"></i> Scarica immagine</a>
      </div>`);
    });

    // 4. Link: [testo](url)
    text = text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, function(match, label, url) {
      return storeInlineElement(`<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" class="md-link"><i class="ph ph-arrow-square-out"></i> ${escapeHtml(label)}</a>`);
    });

    // 5. Linee orizzontali
    text = text.replace(/^(\s*[-*_]){3,}\s*$/gm, '<hr class="md-hr" />');

    // 6. Intestazioni
    text = text.replace(/^###### (.*$)/gim, '<h6 class="md-h6">$1</h6>');
    text = text.replace(/^##### (.*$)/gim, '<h5 class="md-h5">$1</h5>');
    text = text.replace(/^#### (.*$)/gim, '<h4 class="md-h4">$1</h4>');
    text = text.replace(/^### (.*$)/gim, '<h3 class="md-h3">$1</h3>');
    text = text.replace(/^## (.*$)/gim, '<h2 class="md-h2">$1</h2>');
    text = text.replace(/^# (.*$)/gim, '<h1 class="md-h1">$1</h1>');

    // 7. Tabelle Markdown
    text = text.replace(/((?:^\|[^\n]+\|\r?\n)+)/gm, function(tableText) {
      return renderTable(tableText);
    });

    // 8. Citazioni / Blockquotes (> testo)
    text = text.replace(/((?:^>[ \t]?[^\n]+\r?\n?)+)/gm, function(quoteBlock) {
      const lines = quoteBlock.split('\n')
        .map(l => l.replace(/^>[ \t]?/, ''))
        .join('<br>');
      return `<blockquote class="md-quote"><div class="md-quote-stripe"></div><div class="md-quote-text">${lines}</div></blockquote>`;
    });

    // 9. Checklist (- [ ] o - [x])
    text = text.replace(/^(\s*)[-*+]\s+\[([ xX])\]\s+(.*)$/gim, function(match, space, checked, label) {
      const isChecked = checked.toLowerCase() === 'x';
      return `<div class="md-checklist-item ${isChecked ? 'completed' : ''}">
        <span class="md-checkbox ${isChecked ? 'checked' : ''}"><i class="ph ${isChecked ? 'ph-check-square' : 'ph-square'}"></i></span>
        <span class="md-checklist-label">${label}</span>
      </div>`;
    });

    // 10. Liste puntate standard (- o * o +)
    text = text.replace(/^(\s*)[-*+]\s+(.*)$/gim, function(match, space, item) {
      return `<li class="md-li">${item}</li>`;
    });
    text = text.replace(/((?:<li class="md-li">.*<\/li>\s*)+)/g, '<ul class="md-ul">$1</ul>');

    text = text.replace(/(?:^\d+\.\s+[^\n]+(?:\n|$))+/gm, function(block) {
      const start = parseInt(block, 10) || 1;
      const items = block.trimEnd().split('\n').map(line => '<li>' + line.replace(/^\d+\.\s+/, '') + '</li>');
      return '<ol start="' + start + '">' + items.join('') + '</ol>';
    });

    // 11. Grassetto, corsivo, barrato
    text = text.replace(/\*\*\*([^*]+)\*\*\*/g, '<strong><em>$1</em></strong>');
    text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    text = text.replace(/__([^_]+)__/g, '<strong>$1</strong>');
    text = text.replace(/\*([^*]+)\*/g, '<em>$1</em>');
    text = text.replace(/_([^_]+)_/g, '<em>$1</em>');
    text = text.replace(/~~([^~]+)~~/g, '<del>$1</del>');

    // 12. Paragrafi
    const paragraphs = text.split(/\n{2,}/);
    text = paragraphs.map(p => {
      p = p.trim();
      if (!p) return '';
      // Non avvolgere se è già un blocco HTML o un placeholder di codice
      if (p.startsWith('<h') || p.startsWith('<blockquote') || p.startsWith('<table') ||
          p.startsWith('<ul') || p.startsWith('<ol') || p.startsWith('<hr') ||
          p.startsWith('<div class="md-checklist') || p.startsWith('<div class="md-image') ||
          p.startsWith('§§CODEBLOCK')) {
        return p;
      }
      return `<p class="md-p">${p.replace(/\n/g, '<br>')}</p>`;
    }).join('\n');

    // Ripristina inline code in modo globale sicuro
    inlineCodes.forEach((code, idx) => {
      const token = `§§INLINECODE${idx}§§`;
      while (text.includes(token)) {
        text = text.replace(token, `<code class="md-inline-code">${escapeHtml(code)}</code>`);
      }
    });

    // Ripristina blocchi di codice con evidenziazione avanzata
    codeBlocks.forEach((block, idx) => {
      const highlighted = highlightCode(block.code, block.lang);
      const isBash = block.lang === 'bash' || block.lang === 'sh' || block.lang === 'shell';
      const langLabel = isBash ? 'Bash Terminal' : (block.lang ? block.lang.toUpperCase() : 'Codice');
      const icon = isBash ? 'ph-terminal-window' : 'ph-code';

      const blockHtml = `
      <div class="code-terminal-card" data-lang="${block.lang}">
        <div class="code-terminal-header">
          <div class="terminal-dots">
            <span class="dot red"></span>
            <span class="dot yellow"></span>
            <span class="dot green"></span>
          </div>
          <div class="terminal-title">
            <i class="ph ${icon}"></i>
            <span>${escapeHtml(langLabel)}</span>
          </div>
          <button type="button" class="btn-copy-code" onclick="MarkdownEngine.copyCode(this)" title="Copia codice">
            <i class="ph ph-copy"></i>
            <span>Copia</span>
          </button>
        </div>
        <div class="code-terminal-body">
          <pre class="code-pre"><code class="language-${block.lang}">${highlighted}</code></pre>
        </div>
      </div>`;
      const token = `§§CODEBLOCK${idx}§§`;
      while (text.includes(token)) {
        text = text.replace(token, blockHtml);
      }
    });

    inlineElements.forEach((html, idx) => {
      const token = `§§INLINEELEMENT${idx}§§`;
      while (text.includes(token)) {
        text = text.replace(token, html);
      }
    });

    return text;
  },

  // Copia codice negli appunti
  copyCode: function(btn) {
    const card = btn.closest('.code-terminal-card');
    if (!card) return;
    const codeEl = card.querySelector('code');
    const text = codeEl.innerText || codeEl.textContent;
    navigator.clipboard.writeText(text).then(() => {
      const originalHTML = btn.innerHTML;
      btn.innerHTML = `<i class="ph ph-check" style="color: #4ade80;"></i> <span style="color: #4ade80;">Copiato!</span>`;
      setTimeout(() => {
        btn.innerHTML = originalHTML;
      }, 2000);
    });
  }
};

// Funzione di parsing tabelle
function renderTable(tableText) {
  const lines = tableText.trim().split('\n').filter(l => l.trim().length > 0);
  if (lines.length < 2) return tableText;

  let html = '<div class="md-table-wrapper"><table class="md-table">';
  let inThead = true;

  lines.forEach((line, index) => {
    // Linea divisoria tra intestazione e righe (|:---|:---:|---:|)
    if (line.match(/^\|?\s*[:\s-]+\s*(\|\s*[:\s-]+\s*)*\|?$/)) {
      inThead = false;
      return;
    }

    const cells = line.split('|').slice(1, -1);
    if (cells.length === 0) return;

    if (index === 0) {
      html += '<thead><tr>';
      cells.forEach(c => {
        html += `<th>${escapeHtml(c.trim())}</th>`;
      });
      html += '</tr></thead><tbody>';
    } else {
      html += '<tr>';
      cells.forEach(c => {
        html += `<td>${escapeHtml(c.trim())}</td>`;
      });
      html += '</tr>';
    }
  });

  html += '</tbody></table></div>';
  return html;
}

// Evidenziazione sintattica avanzata (Bash, Python, SQL, JS, HTML, JSON)
function highlightCode(code, lang) {
  let escaped = escapeHtml(code.trim());

  if (lang === 'bash' || lang === 'sh' || lang === 'shell') {
    // Evidenzia righe di commento
    escaped = escaped.replace(/(^|\n)(#[^\n]*)/g, '$1<span class="tok-comment">$2</span>');
    // Prompt bash '$ ' o '# ' a inizio riga
    escaped = escaped.replace(/(^|\n)(\$\s+|#\s+)/g, '$1<span class="tok-prompt">$2</span>');
    // Comandi e comandi comuni di sistema
    const bashCommands = /\b(sudo|systemctl|apt|apt-get|pacman|curl|wget|tar|gzip|gpg|grep|awk|sed|echo|cat|chmod|chown|df|du|ls|cd|pwd|mkdir|rm|cp|mv|find|mosquitto_sub|mosquitto_pub|git|python|python3|pip|uvicorn|docker|journalctl|service|export|source|alias)\b/g;
    escaped = escaped.replace(bashCommands, '<span class="tok-cmd">$1</span>');
    // Opzioni e flag (es. -czvf, --no-pager, -h)
    escaped = escaped.replace(/(\s)(--?[a-zA-Z0-9_\-]+)/g, '$1<span class="tok-flag">$2</span>');
    // Stringhe tra virgolette
    escaped = escaped.replace(/(&quot;.*?&quot;|&#39;.*?&#39;)/g, '<span class="tok-string">$1</span>');
    // Variabili $VAR o ${VAR}
    escaped = escaped.replace(/(\$[a-zA-Z0-9_]+|\$\{[^}]+\})/g, '<span class="tok-var">$1</span>');
    return escaped;
  }

  if (lang === 'csharp' || lang === 'cs' || lang === 'c#') {
    escaped = escaped.replace(/(\/\/[^\n]*)/g, '<span class="tok-comment">$1</span>');
    escaped = escaped.replace(/(&quot;.*?&quot;|&#39;.*?&#39;)/g, '<span class="tok-string">$1</span>');
    const csKeywords = /\b(using|namespace|class|struct|interface|public|private|protected|internal|static|void|int|string|bool|var|new|return|if|else|for|foreach|while|async|await|Task|try|catch|throw|null|true|false)\b/g;
    escaped = escaped.replace(csKeywords, '<span class="tok-keyword">$1</span>');
    escaped = escaped.replace(/\b([0-9]+)\b/g, '<span class="tok-number">$1</span>');
    return escaped;
  }

  if (lang === 'python' || lang === 'py') {
    // Commenti
    escaped = escaped.replace(/(#[^\n]*)/g, '<span class="tok-comment">$1</span>');
    // Stringhe
    escaped = escaped.replace(/(&quot;.*?&quot;|&#39;.*?&#39;)/g, '<span class="tok-string">$1</span>');
    // Parole chiave
    const pyKeywords = /\b(def|class|import|from|return|if|elif|else|for|while|in|as|try|except|finally|with|lambda|yield|raise|pass|break|continue|None|True|False|async|await)\b/g;
    escaped = escaped.replace(pyKeywords, '<span class="tok-keyword">$1</span>');
    // Funzioni incorporate
    const pyBuiltins = /\b(print|range|len|dict|list|set|int|float|str|round|max|min|open|super|isinstance|sum)\b/g;
    escaped = escaped.replace(pyBuiltins, '<span class="tok-builtin">$1</span>');
    // Numeri
    escaped = escaped.replace(/\b([0-9]+(\.[0-9]+)?)\b/g, '<span class="tok-number">$1</span>');
    return escaped;
  }

  if (lang === 'sql') {
    // Commenti SQL
    escaped = escaped.replace(/(--[^\n]*)/g, '<span class="tok-comment">$1</span>');
    // Stringhe
    escaped = escaped.replace(/(&#39;.*?&#39;|&quot;.*?&quot;)/g, '<span class="tok-string">$1</span>');
    // Parole chiave SQL
    const sqlKeywords = /\b(SELECT|FROM|WHERE|INSERT|INTO|UPDATE|SET|DELETE|JOIN|LEFT|RIGHT|INNER|ON|GROUP|BY|ORDER|ASC|DESC|LIMIT|CREATE|TABLE|PRIMARY|KEY|AUTOINCREMENT|REFERENCES|NULL|DEFAULT|COUNT|SUM|AVG|MAX|MIN|AND|OR|NOT|IN|LIKE|AS|IS)\b/gi;
    escaped = escaped.replace(sqlKeywords, '<span class="tok-keyword">$1</span>');
    return escaped;
  }

  if (lang === 'json') {
    escaped = escaped.replace(/(&quot;.*?&quot;)(?=\s*:)/g, '<span class="tok-json-key">$1</span>');
    escaped = escaped.replace(/:\s*(&quot;.*?&quot;)/g, ': <span class="tok-string">$1</span>');
    escaped = escaped.replace(/:\s*\b(true|false|null)\b/g, ': <span class="tok-keyword">$1</span>');
    escaped = escaped.replace(/:\s*\b([0-9]+(\.[0-9]+)?)\b/g, ': <span class="tok-number">$1</span>');
    return escaped;
  }

  return escaped;
}

function escapeHtml(str) {
  if (!str) return '';
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

window.MarkdownEngine = MarkdownEngine;

