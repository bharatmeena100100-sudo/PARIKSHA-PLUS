import { cache } from "./cache.js";
import { initRouter } from "./router.js";
import { MAX_PDFS, createInitialPdfState, addPdfFile, removePdfById, updatePdfRange } from "./pdfEngine.js";
import { generateMockQuestions } from "./aiClient.js";
import { createTestSession, selectOption, nextQuestion, calculateScore, formatHms } from "./testEngine.js";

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

function sanitizePdfs(pdfs) {
  return pdfs.map(({ file, extractedPages, ...rest }) => ({
    ...rest,
    extractedCount: Array.isArray(extractedPages) ? extractedPages.length : 0
  }));
}

function initApp() {
  const saved = cache.getState();
  let pdfs = Array.isArray(saved.pdfs)
    ? saved.pdfs.map((p) => ({ ...p, file: null, extractedPages: [] }))
    : createInitialPdfState();
  let customTests = Array.isArray(saved.customTests) ? saved.customTests : [];
  let lang = cache.getLang();
  let theme = cache.getTheme();
  let exam = cache.getExam();
  let mode = saved.mode || "strict";
  let packSize = saved.packSize || "chapter";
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
  const genTestBtn = document.getElementById("genTestBtn");

  function applyTheme(next) {
    theme = next;
    document.documentElement.dataset.theme = theme;
    cache.setTheme(theme);
    if (themeBtn) themeBtn.textContent = theme === "dark" ? "☀ Light" : "☾ Dark";
  }

  function applyLang(next) {
    lang = next;
    cache.setLang(lang);
    if (langBtn) langBtn.textContent = lang === "en" ? "हिं" : "EN";
    document.querySelectorAll("[data-i18n]").forEach((el) => {
      const k = el.dataset.i18n;
      if (I18N[lang]?.[k]) el.textContent = I18N[lang][k];
    });
  }

  function applyExam(next) {
    exam = next;
    cache.setExam(exam);
    if (examBtn) examBtn.textContent = `${exam} ▾`;
    examMenu?.querySelectorAll("button").forEach((b) => {
      const name = b.dataset.exam;
      b.textContent = name === exam ? `${name} ✓` : name;
    });
  }

  function applyMode(next) {
    mode = next;
    cache.saveState({ mode });
    document.querySelectorAll(".mode-card[data-mode]").forEach((card) => {
      const active = card.dataset.mode === mode;
      card.classList.toggle("active", active);
      if (card.lastElementChild) card.lastElementChild.textContent = active ? "◉" : "○";
    });
  }

  function applyPackSize(next) {
    packSize = next;
    cache.saveState({ packSize });
    segButtons.forEach((btn, idx) => {
      const isMock = idx === 1;
      btn.classList.toggle("active", (isMock && packSize === "mock") || (!isMock && packSize === "chapter"));
    });
  }

  function renderCustomTests() {
    const testsTab = document.getElementById("tab-tests");
    if (!testsTab) return;
    let list = document.getElementById("generatedTestsList");
    if (!list) {
      list = document.createElement("div");
      list.id = "generatedTestsList";
      testsTab.querySelector(".mode-sub")?.insertAdjacentElement("afterend", list);
    }
    if (!customTests.length) {
      list.innerHTML = `<p class="mode-sub">अभी कोई टेस्ट नहीं बना है। PDF अपलोड करके Generate Test दबाएँ।</p>`;
      return;
    }
    list.innerHTML = customTests
      .map(
        (t) => `
        <div class="test-card" data-test-id="${t.id}">
          <div><strong>${t.title}</strong><br /><span class="mode-sub">${t.totalLabel} • ${t.status}</span></div>
          <button class="test-cta start-custom-test" type="button">Start</button>
        </div>`
      )
      .join("");

    list.querySelectorAll(".start-custom-test").forEach((btn) => {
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
      .map((p) => {
        const count = Array.isArray(p.extractedPages) ? p.extractedPages.length : 0;
        const status = p.statusText
          ? p.statusText
          : p.file
            ? `${count}p text ready`
            : "re-upload PDF to read text";
        return `
          <div class="pdf-item" data-id="${p.id}">
            <div>
              <strong>${p.name} (${p.pages}p)</strong><br />
              <span class="badge-teal pdf-range-btn">${p.range}</span>
              <small class="mode-sub" style="display:block;margin-top:4px">${status}</small>
            </div>
            <span class="pdf-remove-btn" style="cursor:pointer;padding:4px 8px">✕</span>
          </div>`;
      })
      .join("");

    pdfBox.innerHTML = `
      <div class="pdf-head"><span>${label}</span><span>${pdfs.length} / ${MAX_PDFS}</span></div>
      ${itemsHtml}
      <button class="pill-btn" id="addPdfBtn" style="width:100%;border-radius:12px" type="button" ${
        pdfs.length >= MAX_PDFS ? "disabled" : ""
      }>${pdfs.length >= MAX_PDFS ? "Limit Reached (3/3)" : addLabel}</button>
      <input id="pdfFileInput" type="file" accept=".pdf,.txt,.md,.html,.htm,image/*,application/pdf" class="hidden" />
    `;

    const input = document.getElementById("pdfFileInput");
    document.getElementById("addPdfBtn")?.addEventListener("click", () => input?.click());
    input?.addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const res = await addPdfFile(pdfs, file);
      if (res.ok) {
        pdfs = res.pdfs;
        cache.saveState({ pdfs: sanitizePdfs(pdfs) });
        renderPdfList();
      }
    });

    pdfBox.querySelectorAll(".pdf-remove-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.closest(".pdf-item")?.dataset.id;
        pdfs = removePdfById(pdfs, id);
        cache.saveState({ pdfs: sanitizePdfs(pdfs) });
        renderPdfList();
      });
    });

    pdfBox.querySelectorAll(".pdf-range-btn").forEach((badge) => {
      badge.addEventListener("click", async () => {
        const id = badge.closest(".pdf-item")?.dataset.id;
        const cur = pdfs.find((p) => p.id === id);
        const nextRange = window.prompt("Page range (e.g. Pages 1–20):", cur?.range || "");
        if (!nextRange) return;
        pdfs = await updatePdfRange(pdfs, id, nextRange);
        cache.saveState({ pdfs: sanitizePdfs(pdfs) });
        renderPdfList();
      });
    });
  }

  function renderPlayerQuestion() {
    const player = document.getElementById("playerView");
    if (!player || !session?.questions?.length) return;
    const q = session.questions[session.index] || session.questions[0];

    player.querySelector(".topbar strong").textContent = q.number || `Q.${session.index + 1}/${session.questions.length}`;
    player.querySelector(".mode-card .mode-title").textContent = q.question;

    const picked = session.answers[q.id];
    player.querySelectorAll(".opt-card").forEach((card, i) => {
      const opt = q.options[i];
      if (!opt) return;
      card.classList.toggle("selected", picked === opt.key);
      card.innerHTML = `<span class="opt-letter">${opt.key}</span> ${opt.text}`;
    });

    const snippetBox = document.getElementById("snippetBox");
    if (snippetBox) {
      snippetBox.innerHTML = `<span class="badge-teal" style="margin-top:0">${q.sourcePage}</span><p class="mode-sub" style="margin-top:8px">${q.snippet}</p>`;
    }

    const saveNextBtn = document.getElementById("saveNextBtn");
    if (saveNextBtn) {
      saveNextBtn.textContent = session.index >= session.questions.length - 1 ? "Finish Test" : "Save & Next";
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
      player.querySelector(".topbar .pill-btn").textContent = `⏱ ${formatHms(session.elapsedSec)}`;
      const mm = String(Math.floor(session.questionSec / 60)).padStart(2, "0");
      const ss = String(session.questionSec % 60).padStart(2, "0");
      player.querySelector(".topbar small").textContent = `This question: ${mm}:${ss}`;
    }, 1000);
  }

  async function startTestFlow() {
    const apiKey = cache.getByokKey();
    if (!apiKey) {
      byokSheet?.classList.add("open");
      return;
    }

    const hasText = pdfs.some((p) => Array.isArray(p.extractedPages) && p.extractedPages.length > 0);
    if (!hasText) {
      window.alert("कृपया पहले PDF अपलोड करें (जिसमें टेक्स्ट निकल सके)।");
      return;
    }

    if (genTestBtn) {
      genTestBtn.disabled = true;
      genTestBtn.textContent = "Generating...";
    }

    const targetCount = packSize === "mock" ? 120 : 15;
    const res = await generateMockQuestions({ exam, mode, count: targetCount, pdfs, apiKey });

    if (genTestBtn) {
      genTestBtn.disabled = false;
      genTestBtn.textContent = I18N[lang]?.genTest || "Generate Test";
    }

    if (!res.ok) {
      window.alert(res.message || "सवाल जनरेट नहीं हो सके।");
      return;
    }

    const newTest = {
      id: `test_${Date.now()}`,
      title: `${exam} ${packSize === "mock" ? "full mock" : "chapter test"}`,
      totalLabel: `${res.questions.length} Q`,
      status: "Generated from PDF",
      questions: res.questions
    };
    customTests = [newTest, ...customTests].slice(0, 8);
    cache.saveState({ customTests });
    renderCustomTests();

    session = createTestSession(res.questions);
    session.activeTestId = newTest.id;
    renderPlayerQuestion();
    startPlayerTimer();
    router.openPlayer();
  }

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
    if (examMenu?.classList.contains("open") && !examMenu.contains(e.target) && e.target !== examBtn) {
      examMenu.classList.remove("open");
    }
  });

  document.querySelectorAll(".mode-card[data-mode]").forEach((card) => {
    card.addEventListener("click", () => applyMode(card.dataset.mode));
  });
  segButtons.forEach((btn, idx) => {
    btn.addEventListener("click", () => applyPackSize(idx === 1 ? "mock" : "chapter"));
  });

  document.querySelectorAll(".opt-card").forEach((opt, idx) => {
    opt.addEventListener("click", () => {
      if (!session) return;
      const q = session.questions[session.index];
      const letter = opt.querySelector(".opt-letter")?.textContent?.trim() || ["A", "B", "C", "D"][idx];
      if (q && letter) {
        session = selectOption(session, q.id, letter);
        renderPlayerQuestion();
      }
    });
  });

  const snippetBtn = document.getElementById("snippetBtn");
  const snippetBox = document.getElementById("snippetBox");
  snippetBtn?.addEventListener("click", () => {
    if (!snippetBox) return;
    snippetBox.style.display = "";
    const hidden = snippetBox.classList.toggle("hidden");
    snippetBtn.textContent = hidden ? "View Source Snippet ▾" : "View Source Snippet ▲";
  });

  document.getElementById("smartMergeBtn")?.addEventListener("click", () => router.goTo("notes"));
  genTestBtn?.addEventListener("click", startTestFlow);
  document.getElementById("createMockBtn")?.addEventListener("click", startTestFlow);

  document.getElementById("exitPlayerBtn")?.addEventListener("click", () => {
    stopPlayerTimer();
    router.closePlayer();
  });

  document.getElementById("saveNextBtn")?.addEventListener("click", () => {
    if (!session) return;
    if (session.index >= session.questions.length - 1) {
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
  saveKeyBtn?.addEventListener("click", () => {
    const val = apiKeyInput?.value?.trim();
    if (!val) return;
    cache.setByokKey(val);
    saveKeyBtn.textContent = "Key saved ✓";
    setTimeout(() => byokSheet?.classList.remove("open"), 500);
  });
  if (apiKeyInput && cache.getByokKey()) apiKeyInput.value = cache.getByokKey();

  applyTheme(theme);
  applyLang(lang);
  applyExam(exam);
  applyMode(mode);
  applyPackSize(packSize);
  renderPdfList();
  renderCustomTests();
  router.goTo(saved.activeTab || "home");
}

document.addEventListener("DOMContentLoaded", initApp);
```[cite: 11, 12]
