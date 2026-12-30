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
import {
  createTestSession,
  selectOption,
  nextQuestion,
  calculateScore,
  formatHms
} from "./testEngine.js";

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

function buildQuestionsFromPdfs(exam, mode, count, pdfs, baseQuestions) {
  const activePdfs = pdfs.length ? pdfs : createInitialPdfState();
  const total = Math.min(count, 15); // Fast browser preview count; full mock label stays intact
  const bank = [
    {
      question: "As per IS 800:2007, the maximum effective slenderness ratio of a compression member carrying dead and imposed loads is:",
      options: [
        { key: "A", text: "180" },
        { key: "B", text: "250" },
        { key: "C", text: "350" },
        { key: "D", text: "400" }
      ],
      answer: "A",
      snippet: "IS 800 Table 3: compression member under dead and imposed loads, KL/r limit 180."
    },
    {
      question: "As per IS 456:2000, minimum grade of concrete for reinforced concrete work is:",
      options: [
        { key: "A", text: "M15" },
        { key: "B", text: "M20" },
        { key: "C", text: "M25" },
        { key: "D", text: "M30" }
      ],
      answer: "B",
      snippet: "IS 456 Table 5: minimum grade for RCC is M20."
    },
    {
      question: "Standard 5-day BOD test is conducted at a temperature of:",
      options: [
        { key: "A", text: "15 °C" },
        { key: "B", text: "20 °C" },
        { key: "C", text: "27 °C" },
        { key: "D", text: "37 °C" }
      ],
      answer: "B",
      snippet: "Environmental Engg: BOD5 is measured for 5 days at 20 °C."
    }
  ];

  const sourcePool = baseQuestions?.length ? [...baseQuestions, ...bank] : bank;
  return Array.from({ length: total }, (_, idx) => {
    const pdf = activePdfs[idx % activePdfs.length];
    const tpl = sourcePool[idx % sourcePool.length];
    return {
      id: `q_${Date.now()}_${idx}`,
      number: `Q.${idx + 1}/${count}`,
      marking: "+1 / -0.25",
      question: `[${exam} • ${mode === "pyq" ? "PYQ" : "Strict PDF"}] ${tpl.question}`,
      options: tpl.options,
      answer: tpl.answer,
      sourcePage: `${pdf.sourceLabel || "PDF"} (${pdf.range})`,
      snippet: `${pdf.name} — ${tpl.snippet}`
    };
  });
}

function initApp() {
  const saved = cache.getState();
  let pdfs = Array.isArray(saved.pdfs) && saved.pdfs.length ? saved.pdfs : createInitialPdfState();
  let customTests = Array.isArray(saved.customTests) ? saved.customTests : [];
  let lang = cache.getLang();
  let theme = cache.getTheme();
  let exam = cache.getExam();
  let mode = saved.mode || "strict";
  let packSize = saved.packSize || "chapter"; // "chapter" | "mock"
  let activeFilter = "all";
  let session = null;
  let timerId = null;

  const router = initRouter((tab) => cache.saveState({ activeTab: tab }));

  const themeBtn = document.getElementById("themeToggle");
  const langBtn = document.getElementById("langToggle");
  const examBtn = document.getElementById("examDropdownBtn");
  const examMenu = document.getElementById("examDropdown");
  const pdfBox = document.querySelector(".pdf-box");
  const byokSheet = document.getElementById("byokSheet");
  const apiKeyInput = document.getElementById("apiKeyInput");
  const saveKeyBtn = document.getElementById("saveKeyBtn");
  const segButtons = document.querySelectorAll("#tab-home .seg-btn");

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
    examMenu?.querySelectorAll("button").forEach((b) => {
      const name = b.dataset.exam;
      b.textContent = name === exam ? `${name} ✓` : name;
    });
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

  function applyPackSize(nextPack) {
    packSize = nextPack;
    cache.saveState({ packSize });
    segButtons.forEach((btn, idx) => {
      const isMock = idx === 1;
      const active = (isMock && packSize === "mock") || (!isMock && packSize === "chapter");
      btn.classList.toggle("active", active);
    });
  }

  function renderCustomTests() {
    const testsTab = document.getElementById("tab-tests");
    if (!testsTab) return;
    let container = document.getElementById("generatedTestsList");
    if (!container) {
      container = document.createElement("div");
      container.id = "generatedTestsList";
      const sub = testsTab.querySelector(".mode-sub");
      sub?.insertAdjacentElement("afterend", container);
    }
    if (!customTests.length) {
      container.innerHTML = "";
      return;
    }
    container.innerHTML = customTests
      .map(
        (t) => `
        <div class="test-card" data-test-id="${t.id}">
          <div>
            <strong>${t.title}</strong><br />
            <span class="mode-sub">${t.totalLabel} • ${t.status}</span>
          </div>
          <button class="test-cta start-custom-test" type="button">Start</button>
        </div>`
      )
      .join("");

    container.querySelectorAll(".start-custom-test").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.closest(".test-card")?.dataset.testId;
        const found = customTests.find((t) => t.id === id);
        if (!found) return;
        session = createTestSession(found.questions);
        session.activeTestId = found.id;
        renderPlayerQuestion();
        startPlayerTimer();
        router.openPlayer();
      });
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

  function renderPlayerQuestion() {
    const player = document.getElementById("playerView");
    if (!player || !session?.questions?.length) return;
    const q = session.questions[session.index] || session.questions[0];

    const qNum = player.querySelector(".topbar strong");
    if (qNum) qNum.textContent = q.number || `Q.${session.index + 1}/${session.questions.length}`;

    const qText = player.querySelector(".mode-card .mode-title");
    if (qText) qText.textContent = q.question;

    const opts = player.querySelectorAll(".opt-card");
    const picked = session.answers[q.id];
    opts.forEach((card, i) => {
      const opt = q.options[i];
      if (!opt) return;
      card.classList.toggle("selected", picked === opt.key);
      card.innerHTML = `<span class="opt-letter">${opt.key}</span> ${opt.text}`;
    });

    const snippetBox = document.getElementById("snippetBox");
    if (snippetBox) {
      snippetBox.innerHTML = `
        <span class="badge-teal" style="margin-top:0">${q.sourcePage}</span>
        <p class="mode-sub" style="margin-top:8px">${q.snippet}</p>
      `;
    }

    const timerBadge = player.querySelector(".topbar .pill-btn");
    if (timerBadge) timerBadge.textContent = `⏱ ${formatHms(session.elapsedSec)}`;

    const qTimer = player.querySelector(".topbar small");
    if (qTimer) {
      const qs = String(session.questionSec || 0).padStart(2, "0");
      qTimer.textContent = `This question: 00:${qs}`;
    }

    const saveNextBtn = document.getElementById("saveNextBtn");
    if (saveNextBtn) {
      const isLast = session.index >= session.questions.length - 1;
      saveNextBtn.textContent = isLast ? "Finish Test" : "Save & Next";
    }
  }

  function stopPlayerTimer() {
    if (timerId) {
      clearInterval(timerId);
      timerId = null;
    }
  }

  function startPlayerTimer() {
    stopPlayerTimer();
    timerId = setInterval(() => {
      if (!session) return;
      session.elapsedSec += 1;
      session.questionSec += 1;
      const player = document.getElementById("playerView");
      if (!player || player.classList.contains("hidden")) return;
      const timerBadge = player.querySelector(".topbar .pill-btn");
      if (timerBadge) timerBadge.textContent = `⏱ ${formatHms(session.elapsedSec)}`;
      const qTimer = player.querySelector(".topbar small");
      if (qTimer) {
        const mm = String(Math.floor(session.questionSec / 60)).padStart(2, "0");
        const ss = String(session.questionSec % 60).padStart(2, "0");
        qTimer.textContent = `This question: ${mm}:${ss}`;
      }
    }, 1000);
  }

  async function startTestFlow() {
    const apiKey = cache.getByokKey();
    const targetCount = packSize === "mock" ? 120 : 15;
    const res = await generateMockQuestions({ exam, mode, pdfs, apiKey });
    const questions = buildQuestionsFromPdfs(exam, mode, targetCount, pdfs, res.questions);

    const newTest = {
      id: `test_${Date.now()}`,
      title: `${exam} ${packSize === "mock" ? "full mock" : "chapter test"}`,
      totalLabel: `${questions.length} Q (preview of ${targetCount})`,
      status: "Generated from PDFs",
      questions
    };
    customTests = [newTest, ...customTests].slice(0, 8);
    cache.saveState({ customTests });
    renderCustomTests();

    session = createTestSession(questions);
    session.elapsedSec = 0;
    session.questionSec = 0;
    session.activeTestId = newTest.id;
    renderPlayerQuestion();
    startPlayerTimer();
    router.openPlayer();

    if (!res.ok && res.reason === "no_key") {
      byokSheet?.classList.add("open");
    }
  }

  // Controls
  themeBtn?.addEventListener("click", () => applyTheme(theme === "dark" ? "light" : "dark"));
  langBtn?.addEventListener("click", () => applyLang(lang === "en" ? "hi" : "en"));

  examBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    examMenu?.classList.toggle("open");
  });
  examMenu?.querySelectorAll("button").forEach((item) => {
    item.addEventListener("click", () => {
      applyExam(item.dataset.exam);
      examMenu.classList.remove("open");
    });
  });
  document.addEventListener("click", (e) => {
    if (!examMenu?.classList.contains("open")) return;
    if (!examMenu.contains(e.target) && e.target !== examBtn) {
      examMenu.classList.remove("open");
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      examMenu?.classList.remove("open");
      byokSheet?.classList.remove("open");
    }
  });

  document.querySelectorAll(".mode-card[data-mode]").forEach((card) => {
    card.addEventListener("click", () => applyMode(card.dataset.mode));
  });

  segButtons.forEach((btn, idx) => {
    btn.addEventListener("click", () => applyPackSize(idx === 1 ? "mock" : "chapter"));
  });

  document.querySelectorAll(".filter-pill").forEach((pill) => {
    pill.addEventListener("click", () => applyNotesFilter(pill.dataset.filter));
  });

  document.querySelectorAll(".opt-card").forEach((opt, idx) => {
    opt.addEventListener("click", () => {
      const letters = ["A", "B", "C", "D"];
      const letter = opt.querySelector(".opt-letter")?.textContent?.trim() || letters[idx];
      if (!session) {
        session = createTestSession(buildQuestionsFromPdfs(exam, mode, 15, pdfs, []));
      }
      const q = session.questions[session.index];
      if (q && letter) {
        session = selectOption(session, q.id, letter);
        renderPlayerQuestion();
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

  document.querySelectorAll(".open-player").forEach((b) =>
    b.addEventListener("click", () => {
      if (!session) {
        session = createTestSession(buildQuestionsFromPdfs(exam, mode, 15, pdfs, []));
      }
      renderPlayerQuestion();
      startPlayerTimer();
      router.openPlayer();
    })
  );

  document.getElementById("exitPlayerBtn")?.addEventListener("click", () => {
    stopPlayerTimer();
    router.closePlayer();
  });

  document.getElementById("saveNextBtn")?.addEventListener("click", () => {
    if (!session) return;
    const isLast = session.index >= session.questions.length - 1;
    if (isLast) {
      const summary = calculateScore(session);
      customTests = customTests.map((t) =>
        t.id === session.activeTestId ? { ...t, status: `Score ${summary.score}` } : t
      );
      cache.saveState({ customTests });
      renderCustomTests();
      stopPlayerTimer();
      router.closePlayer();
      router.goTo("tests");
      return;
    }
    session = nextQuestion(session);
    renderPlayerQuestion();
  });

  document.getElementById("openByokBtn")?.addEventListener("click", () => byokSheet?.classList.add("open"));
  document.getElementById("closeByokBtn")?.addEventListener("click", () => byokSheet?.classList.remove("open"));
  byokSheet?.addEventListener("click", (e) => {
    if (e.target === byokSheet) byokSheet.classList.remove("open");
  });

  saveKeyBtn?.addEventListener("click", () => {
    const val = apiKeyInput?.value?.trim();
    if (!val) return;
    cache.setByokKey(val);
    if (saveKeyBtn) saveKeyBtn.textContent = "Key saved ✓";
    setTimeout(() => byokSheet?.classList.remove("open"), 500);
  });

  if (apiKeyInput && cache.getByokKey()) {
    apiKeyInput.value = cache.getByokKey();
  }

  applyTheme(theme);
  applyLang(lang);
  applyExam(exam);
  applyMode(mode);
  applyPackSize(packSize);
  renderPdfList();
  renderCustomTests();
  applyNotesFilter(activeFilter);
  router.goTo(saved.activeTab || "home");
}

document.addEventListener("DOMContentLoaded", initApp);
