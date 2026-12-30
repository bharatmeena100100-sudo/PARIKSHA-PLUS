import { cache } from "./cache.js";
import { initRouter } from "./router.js";
import {
  MAX_PDFS,
  createInitialPdfState,
  addPdfFile,
  removePdfById,
  updatePdfRange
} from "./pdfEngine.js";
import { SAMPLE_MERGED_NOTES, filterFacts } from "./mergeEngine.js";
import { generateMockQuestions } from "./aiClient.js";
import { createTestSession, selectOption, nextQuestion, formatHms } from "./testEngine.js";

const I18N = {
  en: {
    modeStrict: "Strict PDF MCQs",
    modeStrictSub: "Every question comes from your pages.",
    modePyq: "Exam-Vibe / PYQ-Style",
    modePyqSub: "Matched to past-paper patterns.",
    sourceBadge: "Source page on every question",
    yourPdfs: "Your PDFs",
    addPdf: "+ Add PDF",
    genTest: "Generate Test",
    smartMerge: "Smart Merge (No Duplicates)",
    mergedNotes: "Merged Notes",
    navHome: "Home",
    navNotes: "Notes",
    navTests: "Tests",
    navProgress: "Progress"
  },
  hi: {
    modeStrict: "केवल PDF से MCQ",
    modeStrictSub: "हर प्रश्न आपके पेजों से।",
    modePyq: "परीक्षा पैटर्न / PYQ शैली",
    modePyqSub: "पिछले पेपरों के पैटर्न पर।",
    sourceBadge: "हर प्रश्न पर स्रोत पेज",
    yourPdfs: "आपकी PDF",
    addPdf: "+ PDF जोड़ें",
    genTest: "टेस्ट बनाएँ",
    smartMerge: "स्मार्ट मर्ज (बिना दोहराव)",
    mergedNotes: "मर्ज किए गए नोट्स",
    navHome: "होम",
    navNotes: "नोट्स",
    navTests: "टेस्ट",
    navProgress: "प्रगति"
  }
};

function initApp() {
  const saved = cache.getState();
  let pdfs = Array.isArray(saved.pdfs) && saved.pdfs.length ? saved.pdfs : createInitialPdfState();
  let lang = cache.getLang();
  let theme = cache.getTheme();
  let exam = cache.getExam();
  let mode = saved.mode || "strict";
  let activeFilter = "all";
  let session = null;

  const router = initRouter((tab) => cache.saveState({ activeTab: tab }));

  const themeBtn = document.getElementById("themeToggle");
  const langBtn = document.getElementById("langToggle");
  const examBtn = document.getElementById("examDropdownBtn");
  const examMenu = document.getElementById("examDropdown");
  const pdfBox = document.querySelector(".pdf-box");
  const byokSheet = document.getElementById("byokSheet");
  const apiKeyInput = document.getElementById("apiKeyInput");
  const saveKeyBtn = document.getElementById("saveKeyBtn");

  function applyTheme(nextTheme) {
    theme = nextTheme;
    document.documentElement.dataset.theme = theme;
    cache.setTheme(theme);
    if (themeBtn) themeBtn.textContent = theme === "dark" ? "☀ Light" : "☾ Dark";
  }

  function applyLang(nextLang) {
    lang = nextLang;
    cache.setLang(lang);
    if (langBtn) langBtn.textContent = lang === "en" ? "हिं" : "EN";
    document.querySelectorAll("[data-i18n]").forEach((el) => {
      const k = el.dataset.i18n;
      if (I18N[lang]?.[k]) el.textContent = I18N[lang][k];
    });
  }

  function applyExam(nextExam) {
    exam = nextExam;
    cache.setExam(exam);
    if (examBtn) examBtn.textContent = `${exam} ▾`;
  }

  function applyMode(nextMode) {
    mode = nextMode;
    cache.saveState({ mode });
    document.querySelectorAll(".mode-card[data-mode]").forEach((card) => {
      const active = card.dataset.mode === mode;
      card.classList.toggle("active", active);
      if (card.lastElementChild) card.lastElementChild.textContent = active ? "◉" : "○";
    });
  }

  function renderPdfList() {
    if (!pdfBox) return;
    const label = I18N[lang]?.yourPdfs || "Your PDFs";
    const addLabel = I18N[lang]?.addPdf || "+ Add PDF";
    const itemsHtml = pdfs
      .map(
        (p) => `
        <div class="pdf-item" data-id="${p.id}">
          <div>
            <strong>${p.name} (${p.pages}p)</strong><br />
            <span class="badge-teal pdf-range-btn" title="Click to edit range">${p.range}</span>
          </div>
          <span class="pdf-remove-btn" style="cursor:pointer;padding:4px 8px">✕</span>
        </div>`
      )
      .join("");

    pdfBox.innerHTML = `
      <div class="pdf-head"><span>${label}</span><span>${pdfs.length} / ${MAX_PDFS}</span></div>
      ${itemsHtml}
      <button class="pill-btn" id="addPdfBtn" style="width:100%;border-radius:12px" type="button" ${
        pdfs.length >= MAX_PDFS ? "disabled" : ""
      }>${pdfs.length >= MAX_PDFS ? "Limit Reached (3/3)" : addLabel}</button>
      <input id="pdfFileInput" type="file" accept="application/pdf,.pdf" class="hidden" />
    `;

    const fileInput = document.getElementById("pdfFileInput");
    document.getElementById("addPdfBtn")?.addEventListener("click", () => fileInput?.click());
    fileInput?.addEventListener("change", (e) => {
      const file = e.target.files?.[0];
      const res = addPdfFile(pdfs, file);
      if (res.ok) {
        pdfs = res.pdfs;
        cache.saveState({ pdfs });
        renderPdfList();
      }
    });

    pdfBox.querySelectorAll(".pdf-remove-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.closest(".pdf-item")?.dataset.id;
        pdfs = removePdfById(pdfs, id);
        cache.saveState({ pdfs });
        renderPdfList();
      });
    });

    pdfBox.querySelectorAll(".pdf-range-btn").forEach((badge) => {
      badge.addEventListener("click", () => {
        const id = badge.closest(".pdf-item")?.dataset.id;
        const current = pdfs.find((p) => p.id === id);
        const nextRange = window.prompt("Page range (e.g. Pages 1–50):", current?.range || "");
        if (nextRange) {
          pdfs = updatePdfRange(pdfs, id, nextRange);
          cache.saveState({ pdfs });
          renderPdfList();
        }
      });
    });
  }

  function applyNotesFilter(filterKey) {
    activeFilter = filterKey;
    document.querySelectorAll(".filter-pill").forEach((p) => {
      p.classList.toggle("active", p.dataset.filter === filterKey);
    });
    const conflictEl = document.getElementById("notes-conflict");
    if (conflictEl) {
      conflictEl.style.display = filterKey === "all" || filterKey === "conflict" ? "block" : "none";
    }
    const visibleFacts = filterFacts(SAMPLE_MERGED_NOTES.facts, filterKey);
    document.querySelectorAll(".notes-all").forEach((el) => {
      el.style.display = filterKey === "all" ? "flex" : "none";
    });
    document.querySelectorAll(".notes-b").forEach((el) => {
      const show = filterKey === "all" || (filterKey === "b" && visibleFacts.length > 0);
      el.style.display = show ? "flex" : "none";
    });
  }

  async function startTestFlow() {
    const apiKey = cache.getByokKey();
    const res = await generateMockQuestions({ exam, mode, pdfs, apiKey });
    session = createTestSession(res.questions);
    router.openPlayer();

    const timerBadge = document.querySelector("#playerView .topbar .pill-btn");
    if (timerBadge) timerBadge.textContent = `⏱ ${formatHms(session.elapsedSec)}`;

    if (!res.ok && res.reason === "no_key") {
      byokSheet?.classList.add("open");
    }
  }

  themeBtn?.addEventListener("click", () => applyTheme(theme === "dark" ? "light" : "dark"));
  langBtn?.addEventListener("click", () => applyLang(lang === "en" ? "hi" : "en"));
  examBtn?.addEventListener("click", () => examMenu?.classList.toggle("open"));
  examMenu?.querySelectorAll("button").forEach((item) => {
    item.addEventListener("click", () => {
      applyExam(item.dataset.exam);
      examMenu.classList.remove("open");
    });
  });

  document.querySelectorAll(".mode-card[data-mode]").forEach((card) => {
    card.addEventListener("click", () => applyMode(card.dataset.mode));
  });

  document.querySelectorAll(".filter-pill").forEach((pill) => {
    pill.addEventListener("click", () => applyNotesFilter(pill.dataset.filter));
  });

  document.querySelectorAll(".opt-card").forEach((opt) => {
    opt.addEventListener("click", () => {
      document.querySelectorAll(".opt-card").forEach((x) => x.classList.remove("selected"));
      opt.classList.add("selected");
      const letter = opt.querySelector(".opt-letter")?.textContent?.trim();
      if (session && letter) {
        const q = session.questions[session.index];
        if (q) session = selectOption(session, q.id, letter);
      }
    });
  });

  const snippetBtn = document.getElementById("snippetBtn");
  const snippetBox = document.getElementById("snippetBox");
  snippetBtn?.addEventListener("click", () => {
    const hidden = snippetBox?.classList.toggle("hidden");
    if (snippetBtn) {
      snippetBtn.textContent = hidden ? "View Source Snippet ▾" : "View Source Snippet ▲";
    }
  });

  document.getElementById("smartMergeBtn")?.addEventListener("click", () => router.goTo("notes"));
  document.getElementById("genTestBtn")?.addEventListener("click", startTestFlow);
  document.getElementById("createMockBtn")?.addEventListener("click", startTestFlow);
  document.querySelectorAll(".open-player").forEach((b) => b.addEventListener("click", () => router.openPlayer()));
  document.getElementById("exitPlayerBtn")?.addEventListener("click", () => router.closePlayer());

  document.getElementById("saveNextBtn")?.addEventListener("click", () => {
    if (session) session = nextQuestion(session);
    if (!cache.getByokKey()) {
      byokSheet?.classList.add("open");
    }
  });

  document.getElementById("openByokBtn")?.addEventListener("click", () => byokSheet?.classList.add("open"));
  document.getElementById("closeByokBtn")?.addEventListener("click", () => byokSheet?.classList.remove("open"));
  saveKeyBtn?.addEventListener("click", () => {
    const val = apiKeyInput?.value?.trim();
    if (!val) return;
    cache.setByokKey(val);
    if (saveKeyBtn) saveKeyBtn.textContent = "Key saved ✓";
  });

  if (apiKeyInput && cache.getByokKey()) {
    apiKeyInput.value = cache.getByokKey();
  }

  applyTheme(theme);
  applyLang(lang);
  applyExam(exam);
  applyMode(mode);
  renderPdfList();
  applyNotesFilter(activeFilter);
  router.goTo(saved.activeTab || "home");
}

document.addEventListener("DOMContentLoaded", initApp);
