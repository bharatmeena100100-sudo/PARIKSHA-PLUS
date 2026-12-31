const TABS = ["home", "notes", "tests", "progress"];

export function initRouter(onTabChange) {
  let activeTab = "home";
  let prevOverflow = "";

  const navButtons = Array.from(document.querySelectorAll(".bottom-nav .nav-btn"));
  const sections = {
    home: document.getElementById("tab-home"),
    notes: document.getElementById("tab-notes"),
    tests: document.getElementById("tab-tests"),
    progress: document.getElementById("tab-progress")
  };
  const playerView = document.getElementById("playerView");

  function closePlayer() {
    if (playerView) {
      playerView.classList.add("hidden");
    }
    document.body.style.overflow = prevOverflow;
  }

  function goTo(tabName) {
    const next = TABS.includes(tabName) ? tabName : "home";
    activeTab = next;
    closePlayer();

    TABS.forEach((key) => {
      const sec = sections[key];
      if (sec) sec.classList.toggle("hidden", key !== next);
    });

    navButtons.forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.tab === next);
    });

    window.scrollTo({ top: 0, behavior: "instant" });
    if (typeof onTabChange === "function") {
      onTabChange(next);
    }
  }

  function openPlayer() {
    prevOverflow = document.body.style.overflow || "";
    TABS.forEach((key) => {
      const sec = sections[key];
      if (sec) sec.classList.add("hidden");
    });
    if (playerView) {
      playerView.classList.remove("hidden");
      playerView.scrollTop = 0;
    }
    document.body.style.overflow = "hidden";
  }

  navButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.dataset.tab;
      if (target) goTo(target);
    });
  });

  return {
    goTo,
    openPlayer,
    closePlayer,
    getActiveTab: () => activeTab
  };
}
