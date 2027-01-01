(() => {
  async function loadFavorites() {
    const list = document.getElementById("deskFavoriteList");
    if (!list) return;
    try {
      const response = await fetch("/taccuini/api/favorites", {cache:"no-store"});
      if (!response.ok) throw new Error();
      const items = await response.json();
      list.replaceChildren();
      if (!items.length) {
        const hint = document.createElement("small");
        hint.textContent = "Segna ★ sui taccuini per ritrovarli qui.";
        list.append(hint);
      }
      for (const item of items) {
        const link = document.createElement("a");
        link.className = "favorite-link";
        link.href = "/taccuini/?planner=" + encodeURIComponent(item.id);
        const dot = document.createElement("span");
        dot.className = "favorite-dot";
        if (/^#[0-9a-f]{6}$/i.test(item.color)) dot.style.backgroundColor = item.color;
        const title = document.createElement("span");
        title.textContent = item.title;
        link.append(dot, title);
        list.append(link);
      }
    } catch {
      list.textContent = "Taccuini non disponibili.";
    }
  }
  document.addEventListener("DOMContentLoaded", loadFavorites);
  window.addEventListener("pageshow", loadFavorites);
  window.addEventListener("focus", loadFavorites);
})();
