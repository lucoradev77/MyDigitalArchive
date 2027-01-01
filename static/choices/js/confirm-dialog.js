const ConfirmDialog = {
  resolver: null,
  open: function(message, options = {}) {
    const modal = document.getElementById('modal-confirm-delete');
    document.getElementById('confirm-delete-title').innerHTML = options.title || '<i class="ph ph-warning"></i> Conferma eliminazione';
    document.getElementById('confirm-delete-message').textContent = message;
    const accept = document.getElementById('confirm-delete-accept');
    accept.textContent = options.acceptLabel || 'Elimina';
    accept.classList.toggle('confirm-action-neutral', options.danger === false);
    modal.classList.add('active');
    accept.focus();
    return new Promise(resolve => { this.resolver = resolve; });
  },
  close: function(confirmed) {
    const modal = document.getElementById('modal-confirm-delete');
    if (modal) modal.classList.remove('active');
    if (this.resolver) { this.resolver(confirmed); this.resolver = null; }
  }
};
window.ConfirmDialog = ConfirmDialog;
