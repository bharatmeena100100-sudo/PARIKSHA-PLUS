const TABS = ["home", "notes", "tests", "progress"];

export function initRouter(onRouteChange) {
  const navButtons = document.querySelectorAll(".nav-btn[data-tab]");
  const playerView = document.getElementById("playerView");

  function goTo(tab) {
    if (!TABS.includes(tab)) tab = "home";
    TABS.forEach((t) => {
      const section = document.getElementById("tab-" + t);
      if (section) section.classList.toggle("hidden", t !== tab);
    });
    navButtons.forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.tab === tab);
    });
    if (onRouteChange) onRouteChange(tab);
  }

  navButtons.forEach((btn) => {
    btn.addEventListener("click", () => goTo(btn.dataset.tab));
  });

  function openPlayer() {
    if (playerView) playerView.classList.remove("hidden");
  }

  function closePlayer() {
    if (playerView) playerView.classList.add("hidden");
  }

  return { goTo, openPlayer, closePlayer };
}

