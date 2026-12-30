import { cache } from "./cache.js";
import { initRouter } from "./router.js";
import { MAX_PDFS, createInitialPdfState, addPdfFile, removePdfById, updatePdfRange } from "./pdfEngine.js";
import { mergeExtractedPages, detectConflicts } from "./mergeEngine.js";
import { generateMockQuestions } from "./aiClient.js";
import {
  getExamProfile,
  createTestSession,
  selectOption,
  clearResponse,
  toggleMarkForReview,
  tickSession,
  nextQuestion,
  buildAttemptAnalytics,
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

const SAMPLE_QUESTIONS = [
  {
    id: "sample_1",
    number: "Q.14/120",
    marking: "+1 / -0.25",
    topic: "Steel Structures",
    question:
      "As per IS 800:2007, the maximum effective slenderness ratio of a compression member carrying dead and imposed loads is:",
    options: [
      { key: "A", text: "180" },
      { key: "B", text: "250" },
      { key: "C", text: "350" },
      { key: "D", text: "400" }
    ],
    answer: "A",
    explanation: "IS 800:2007 Table 3 specifies 180 for compression members under dead and imposed loads.",
    sourcePage: "PDF A p.52",
    snippet: "IS 800 Table 3: compression member under dead and imposed loads, KL/r limit 180."
  }
];

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function sanitizePdfs(pdfs) {
  return pdfs.map(({ file, extractedPages, ...rest }) => ({
    ...rest,
    extractedCount: Array.isArray(extractedPages) ? extractedPages.length : 0
  }));
}

function initApp() {
  const saved = cache.getState();
  let pdfs = Array.isArray(saved.pdfs)
    ? saved.pdfs.map((p) => ({
        ...p,
        file: null,
        extractedPages: [],
        statusText: p.kind === "pdf" || p.kind === "text" ? "Re-upload file to extract text" : p.statusText
      }))
    : createInitialPdfState();
  let customTests = Array.isArray(saved.customTests) ? saved.customTests : [];
  let lang = cache.getLang();
  let theme = cache.getTheme();
  let exam = cache.getExam();
  let mode = saved.mode || "strict";
  let packSize = saved.packSize || "chapter";
  let activeNotesFilter = "all";
  let session = null;
  let timerId = null;

  const router = initRouter((tab) => {
    cache.saveState({ activeTab: tab });
    if (tab === "progress") renderProgressSummary();
    if (tab === "tests") renderCustomTests();
  });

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

  function buildSessionForQuestions(questions, testId = null) {
    const profile = getExamProfile(exam);
    const created = createTestSession(questions, profile.marking, {
      exam,
      mode: mode === "strict" ? "exam" : "practice",
      durationSec: profile.durationSec,
      slowThresholdSec: profile.slowThresholdSec
    });
    created.activeTestId = testId;
    return created;
  }

  function applyTheme(next) {
    theme = next === "dark" ? "dark" : "light";
    document.documentElement.dataset.theme = theme;
    cache.setTheme(theme);
    if (themeBtn) themeBtn.textContent = theme === "dark" ? "☀ Light" : "☾ Dark";
  }

  function applyLang(next) {
    lang = next === "en" ? "en" : "hi";
    cache.setLang(lang);
    if (langBtn) langBtn.textContent = lang === "en" ? "हिं" : "EN";
    document.querySelectorAll("[data-i18n]").forEach((el) => {
      const k = el.dataset.i18n;
      if (I18N[lang]?.[k]) el.textContent = I18N[lang][k];
    });
  }

  function applyExam(next) {
    exam = next || "RRB JE CBT-2";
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

  function renderNotesSummary() {
    const notesTab = document.getElementById("tab-notes");
    if (!notesTab) return;
    const summaryEl = notesTab.querySelector(".mode-sub");
    const { merged, totalChunks, duplicatesRemoved, dedupeRatio } = mergeExtractedPages(pdfs);
    const conflicts = detectConflicts(merged);

    if (summaryEl) {
      summaryEl.textContent = totalChunks
        ? `${pdfs.length} files • ${merged.length} unique chunks • ${dedupeRatio}% duplicates removed (${duplicatesRemoved}) • ${conflicts.length} conflicts`
        : "2 PDFs • 38% Duplicates Removed (upload files to compute live merge)";
    }

    let dynamicBox = document.getElementById("liveMergedBox");
    if (!dynamicBox) {
      dynamicBox = document.createElement("div");
      dynamicBox.id = "liveMergedBox";
      const segRow = notesTab.querySelector(".seg-row");
      segRow?.insertAdjacentElement("beforebegin", dynamicBox);
    }

    if (!merged.length) {
      dynamicBox.innerHTML = "";
    } else {
      const filtered = merged.filter((m) => (activeNotesFilter === "b" ? m.sourceLabel === "PDF B" : true));
      dynamicBox.innerHTML = filtered
        .slice(0, 8)
        .map(
          (m) => `
          <div class="mode-card" style="cursor:default">
            <div>
              <p class="mode-title">${escapeHtml(m.text.slice(0, 180))}${m.text.length > 180 ? "…" : ""}</p>
              <span class="badge-teal">Source: ${escapeHtml(m.sourceLabel)} (${escapeHtml(m.fileName)}) p.${escapeHtml(m.page)}</span>
            </div>
          </div>`
        )
        .join("");
    }

    const conflictCard = document.getElementById("notes-conflict");
    const staticAll = notesTab.querySelectorAll(".notes-all");
    const staticB = notesTab.querySelectorAll(".notes-b");

    const showConflict = activeNotesFilter === "all" || activeNotesFilter === "conflict";
    if (conflictCard) conflictCard.classList.toggle("hidden", !showConflict);

    staticAll.forEach((el) => el.classList.toggle("hidden", activeNotesFilter === "conflict"));
    staticB.forEach((el) => el.classList.toggle("hidden", activeNotesFilter === "conflict"));
    if (activeNotesFilter === "b") {
      staticAll.forEach((el) => {
        if (!el.classList.contains("notes-b")) el.classList.add("hidden");
      });
    }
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

    const history = cache.getAttemptsHistory();
    const historyHtml = history.length
      ? `<div class="mode-card" style="cursor:default;margin-top:12px"><div>
          <p class="mode-title">Recent Attempts (${history.length})</p>
          ${history
            .slice(0, 5)
            .map(
              (h) =>
                `<small class="mode-sub" style="display:block">${escapeHtml(h.title)} • Score ${h.score} • Acc ${h.accuracy}% • 90s+ ${h.slowFlagCount}</small>`
            )
            .join("")}
        </div></div>`
      : "";

    if (!customTests.length) {
      list.innerHTML = `<p class="mode-sub">अभी कोई टेस्ट नहीं बना है। PDF अपलोड करके Generate Test दबाएँ।</p>${historyHtml}`;
      return;
    }

    list.innerHTML =
      customTests
        .map(
          (t) => `
        <div class="test-card" data-test-id="${escapeHtml(t.id)}">
          <div><strong>${escapeHtml(t.title)}</strong><br /><span class="mode-sub">${escapeHtml(t.totalLabel)} • ${escapeHtml(t.status)}</span></div>
          <button class="test-cta start-custom-test" type="button">Start</button>
        </div>`
        )
        .join("") + historyHtml;

    list.querySelectorAll(".start-custom-test").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.closest(".test-card")?.dataset.testId;
        const found = customTests.find((t) => t.id === id);
        if (!found) return;
        session = buildSessionForQuestions(found.questions, found.id);
        renderPlayerQuestion();
        startPlayerTimer();
        router.openPlayer();
      });
    });
  }

  function renderProgressSummary() {
    const progressTab = document.getElementById("tab-progress");
    if (!progressTab) return;
    let box = document.getElementById("liveProgressBox");
    if (!box) {
      box = document.createElement("div");
      box.id = "liveProgressBox";
      progressTab.appendChild(box);
    }

    const attempts = cache.getAttemptsHistory();
    const mistakes = cache.getMistakeNotebook();
    const latest = attempts[0];

    const topicsHtml = (latest?.topicBreakdown || [])
      .map(
        (t) =>
          `<small class="mode-sub" style="display:block">${escapeHtml(t.topic)}: ${t.accuracy}% (${t.correct}/${t.attempted} • ${t.timeSec}s)</small>`
      )
      .join("");

    box.innerHTML = `
      <div class="mode-card" style="cursor:default;margin-top:12px">
        <div>
          <p class="mode-title">Attempts: ${attempts.length} • Mistakes Logged: ${mistakes.length}</p>
          <span class="badge-teal">Weakest Topic: ${escapeHtml(latest?.weakestTopic || "General")}</span>
          ${topicsHtml || `<small class="mode-sub" style="display:block;margin-top:6px">टेस्ट सबमिट करने पर टॉपिक-वाइज़ एनालिटिक्स यहाँ दिखेगा।</small>`}
        </div>
      </div>`;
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
            : "Re-upload PDF to extract text";
        return `
          <div class="pdf-item" data-id="${escapeHtml(p.id)}">
            <div>
              <strong>${escapeHtml(p.name)} (${escapeHtml(p.pages)}p)</strong><br />
              <span class="badge-teal pdf-range-btn">${escapeHtml(p.range)}</span>
              <small class="mode-sub" style="display:block;margin-top:4px">${escapeHtml(status)}</small>
            </div>
            <span class="pdf-remove-btn" style="cursor:pointer;padding:4px 8px">✕</span>
          </div>`;
      })
      .join("");

    pdfBox.innerHTML = `
      <div class="pdf-head"><span>${escapeHtml(label)}</span><span>${pdfs.length} / ${MAX_PDFS}</span></div>
      ${itemsHtml}
      <button class="pill-btn" id="addPdfBtn" style="width:100%;border-radius:12px" type="button" ${
        pdfs.length >= MAX_PDFS ? "disabled" : ""
      }>${pdfs.length >= MAX_PDFS ? "Limit Reached (3/3)" : escapeHtml(addLabel)}</button>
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
        renderNotesSummary();
      }
    });

    pdfBox.querySelectorAll(".pdf-remove-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.closest(".pdf-item")?.dataset.id;
        pdfs = removePdfById(pdfs, id);
        cache.saveState({ pdfs: sanitizePdfs(pdfs) });
        renderPdfList();
        renderNotesSummary();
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
        renderNotesSummary();
      });
    });
  }

  function renderPlayerQuestion() {
    const player = document.getElementById("playerView");
    if (!player || !session?.questions?.length) return;
    const q = session.questions[session.index] || session.questions[0];

    const slowBadge = Number(session.questionSec || 0) >= Number(session.slowThresholdSec || 90) ? " • 90s+ SLOW" : "";
    const reviewBadge = session.markedForReview?.[q.id] ? " • REVIEW" : "";

    player.querySelector(".topbar strong").textContent =
      (q.number || `Q.${session.index + 1}/${session.questions.length}`) + reviewBadge + slowBadge;
    player.querySelector(".mode-card .mode-title").textContent = q.question;

    const picked = session.answers[q.id];
    player.querySelectorAll(".opt-card").forEach((card, i) => {
      const opt = q.options[i];
      if (!opt) return;
      card.classList.toggle("selected", picked === opt.key);
      card.innerHTML = `<span class="opt-letter">${escapeHtml(opt.key)}</span> ${escapeHtml(opt.text)}`;
    });

    const snippetBox = document.getElementById("snippetBox");
    if (snippetBox) {
      const expText = q.explanation ? `<p class="mode-sub" style="margin-top:6px"><strong>Explanation:</strong> ${escapeHtml(q.explanation)}</p>` : "";
      snippetBox.innerHTML = `<span class="badge-teal" style="margin-top:0">${escapeHtml(q.sourcePage || "")}</span><p class="mode-sub" style="margin-top:8px">${escapeHtml(q.snippet || "")}</p>${expText}`;
    }

    const saveNextBtn = document.getElementById("saveNextBtn");
    if (saveNextBtn) {
      saveNextBtn.textContent = session.index >= session.questions.length - 1 ? "Submit Test" : "Save & Next";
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
      session = tickSession(session, 1);
      const player = document.getElementById("playerView");
      if (!player || player.classList.contains("hidden")) return;
      player.querySelector(".topbar .pill-btn").textContent = `⏱ ${formatHms(session.elapsedSec)}`;
      const mm = String(Math.floor(session.questionSec / 60)).padStart(2, "0");
      const ss = String(session.questionSec % 60).padStart(2, "0");
      const flagSuffix = session.questionSec >= (session.slowThresholdSec || 90) ? " (90s+)" : "";
      player.querySelector(".topbar small").textContent = `This question: ${mm}:${ss}${flagSuffix}`;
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
      window.alert("कृपया पहले PDF/Text फ़ाइल अपलोड करें (पेज रीलोड के बाद PDF दोबारा चुननी होती है)।");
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

    session = buildSessionForQuestions(res.questions, newTest.id);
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

  document.querySelectorAll("#tab-notes .filter-pill[data-filter]").forEach((pill) => {
    pill.addEventListener("click", () => {
      activeNotesFilter = pill.dataset.filter || "all";
      document.querySelectorAll("#tab-notes .filter-pill[data-filter]").forEach((p) => {
        p.classList.toggle("active", p === pill);
      });
      renderNotesSummary();
    });
  });

  document.querySelectorAll(".open-player").forEach((btn) => {
    btn.addEventListener("click", () => {
      const pool = customTests[0]?.questions?.length ? customTests[0].questions : SAMPLE_QUESTIONS;
      session = buildSessionForQuestions(pool, customTests[0]?.id || null);
      renderPlayerQuestion();
      startPlayerTimer();
      router.openPlayer();
    });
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

  document.getElementById("markReviewBtn")?.addEventListener("click", () => {
    if (!session) return;
    const q = session.questions[session.index];
    if (!q) return;
    session = toggleMarkForReview(session, q.id);
    renderPlayerQuestion();
  });

  document.getElementById("clearRespBtn")?.addEventListener("click", () => {
    if (!session) return;
    const q = session.questions[session.index];
    if (!q) return;
    session = clearResponse(session, q.id);
    renderPlayerQuestion();
  });

  const snippetBtn = document.getElementById("snippetBtn");
  const snippetBox = document.getElementById("snippetBox");
  snippetBtn?.addEventListener("click", () => {
    if (!snippetBox) return;
    snippetBox.style.display = "";
    const hidden = snippetBox.classList.toggle("hidden");
    snippetBtn.textContent = hidden ? "View Source Snippet ▾" : "View Source Snippet ▲";
  });

  document.getElementById("smartMergeBtn")?.addEventListener("click", () => {
    renderNotesSummary();
    router.goTo("notes");
  });
  genTestBtn?.addEventListener("click", startTestFlow);
  document.getElementById("createMockBtn")?.addEventListener("click", startTestFlow);

  document.getElementById("exitPlayerBtn")?.addEventListener("click", () => {
    stopPlayerTimer();
    router.closePlayer();
  });

  document.getElementById("saveNextBtn")?.addEventListener("click", () => {
    if (!session) return;
    if (session.index >= session.questions.length - 1) {
      const analytics = buildAttemptAnalytics(session);
      const testObj = customTests.find((t) => t.id === session.activeTestId);
      const title = testObj?.title || `${exam} Practice`;

      cache.saveAttemptRecord({
        testId: session.activeTestId || "",
        title,
        exam,
        mode: session.mode,
        ...analytics
      });
      cache.upsertMistakesFromSession(session, analytics, { exam });

      customTests = customTests.map((t) =>
        t.id === session.activeTestId
          ? { ...t, status: `Score ${analytics.score} (${analytics.accuracy}%)` }
          : t
      );
      cache.saveState({ customTests });
      renderCustomTests();
      renderProgressSummary();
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
  renderNotesSummary();
  renderCustomTests();
  renderProgressSummary();
  router.goTo(saved.activeTab || "home");
}

document.addEventListener("DOMContentLoaded", initApp);
