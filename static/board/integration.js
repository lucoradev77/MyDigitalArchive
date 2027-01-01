(() => {
  window.addEventListener("keydown", e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k" && window.parent !== window) {
      e.preventDefault();
      e.stopImmediatePropagation();
      window.parent.postMessage({type:"archive-open-search"}, location.origin);
    }
  }, true);
  const toolbar = document.getElementById("topbar");
  function resizeToolbar() {
    document.documentElement.style.setProperty("--archive-toolbar-bottom", (toolbar.getBoundingClientRect().bottom + 8) + "px");
  }
  new ResizeObserver(resizeToolbar).observe(toolbar);
  resizeToolbar();
  document.querySelectorAll("[data-archive-view]").forEach(button => {
    button.onclick = async () => {
      if (document.fullscreenElement) {
        try { await document.exitFullscreen(); } catch {}
      }
      if (window.parent !== window) {
        window.parent.postMessage({type:"archive-board-navigation", view:button.dataset.archiveView}, location.origin);
      } else {
        location.href = "/";
      }
    };
  });
})();
