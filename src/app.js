import { cache } from "./cache.js";
import { initRouter } from "./router.js";
import {
  MAX_PDFS,
  createInitialPdfState,
  addPdfFile,
  removePdfById,
  updatePdfRange
} from "./pdfEngine.js";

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

  const router = initRouter((tab) => cache.saveState({ activeTab: tab }));

  const themeBtn = document.getElementById("themeToggle");
  const langBtn = document.getElementById("langToggle");
  const examBtn = document.getElementById("examDropdownBtn");
  const examMenu = document.getElementById("examDropdown");
  const pdfBox = document.querySelector(".pdf-box");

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

  themeBtn?.addEventListener("click", () => applyTheme(theme === "dark" ? "light" : "dark"));
  langBtn?.addEventListener("click", () => applyLang(lang === "en" ? "hi" : "en"));
  examBtn?.addEventListener("click", () => examMenu?.classList.toggle("open"));
  examMenu?.querySelectorAll("button").forEach((item) => {
    item.addEventListener("click", () => {
      applyExam(item.dataset.exam);
      examMenu.classList.remove("open");
    });
  });

  document.getElementById("smartMergeBtn")?.addEventListener("click", () => router.goTo("notes"));
  document.getElementById("genTestBtn")?.addEventListener("click", () => router.openPlayer());
  document.getElementById("createMockBtn")?.addEventListener("click", () => router.openPlayer());
  document.querySelectorAll(".open-player").forEach((b) => b.addEventListener("click", () => router.openPlayer()));
  document.getElementById("exitPlayerBtn")?.addEventListener("click", () => router.closePlayer());

  applyTheme(theme);
  applyLang(lang);
  applyExam(exam);
  renderPdfList();
  router.goTo(saved.activeTab || "home");
}

document.addEventListener("DOMContentLoaded", initApp);

