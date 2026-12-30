import { cache } from "./cache.js";
import { initRouter } from "./router.js";
import { MAX_PDFS, createInitialPdfState, addPdfFile, removePdfById, updatePdfRange } from "./pdfEngine.js";
import { mergeExtractedPages, detectConflicts } from "./mergeEngine.js";
import { generateMockQuestions } from "./aiClient.js";
import {
  getExamProfile,
  createTestSession,
  goToQuestion,
  selectOption,
  clearResponse,
  toggleMarkForReview,
  tickSession,
  nextQuestion,
  getPaletteStatus,
  buildAttemptAnalytics,
  formatHms
} from "./testEngine.js";

const I18N = {
  en: {
    modeStrict: "Strict PDF MCQs",
    modeStrictSub: "1 min/question countdown from your pages.",
    modePyq: "Exam-Vibe / PYQ-Style",
    modePyqSub: "Timed by exam blueprint & mock length.",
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
    modeStrictSub: "हर प्रश्न के लिए ~1 मिनट का काउंटडाउन।",
    modePyq: "परीक्षा पैटर्न / PYQ शैली",
    modePyqSub: "एग्ज़ाम ब्लूप्रिंट और मॉक लंबाई के हिसाब से समय।",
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

function computeDurationSec({ exam, mode, packSize, questionCount }) {
  const count = Math.max(1, Number(questionCount || 1));
  if (mode === "strict") return count * 60;
  const profile = getExamProfile(exam);
  if (packSize === "mock") return Number(profile.durationSec || 7200);
  const perQ = Math.max(60, Math.round(Number(profile.durationSec || 7200) / 120));
  return Math.min(3600, count * perQ);
}

async function loadFirebaseSafe() {
  try {
    return await import("./firebaseSync.js");
  } catch {
    return null;
  }
}

async function initApp() {
  const fb = await loadFirebaseSafe();
  const saved = cache.getState() || {};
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
  let pendingLaunch = null;
  let timerId = null;
  let currentUser = null;

  const router = initRouter((tab) => {
    cache.saveState({ activeTab: tab });
    if (tab === "progress") renderProgressSummary();
    if (tab === "tests") renderCustomTests();
    if (tab === "notes") renderNotesSummary();
  });

  const themeBtn = document.getElementById("themeToggle");
  const langBtn = document.getElementById("langToggle");
  const examBtn = document.getElementById("examDropdownBtn");
  const examMenu = document.getElementById("examDropdown");
  const pdfBox = document.querySelector(".pdf-box");
  const byokSheet = document.getElementById("byokSheet");
  const apiKeyInput = document.getElementById("apiKeyInput");
  const saveKeyBtn = document.getElementById("saveKeyBtn");
  const authSheet = document.getElementById("authSheet");
  const preExamSheet = document.getElementById("preExamSheet");
  const authStatusText = document.getElementById("authStatusText");
  const cloudSyncBadge = document.getElementById("cloudSyncBadge");
  const segButtons = document.querySelectorAll("#tab-home .seg-btn");
  const genTestBtn = document.getElementById("genTestBtn");

  function updateAuthUi(user) {
    currentUser = user || null;
    if (authStatusText) {
      authStatusText.textContent = currentUser
        ? `Signed in: ${currentUser.email || currentUser.uid}`
        : fb
          ? "Signed out (Local mode)"
          : "Firebase module not found (Local mode)";
    }
    if (cloudSyncBadge) {
      cloudSyncBadge.textContent = currentUser
        ? `Cloud Sync Active: ${currentUser.email || currentUser.uid}`
        : "Cloud: Local only (Login to sync)";
    }
  }

  async function syncCloudNow() {
    if (!currentUser || !fb?.pushCloudSnapshot) return;
    try {
      await fb.pushCloudSnapshot(currentUser.uid, {
        prefs: { lang, theme, exam, mode, packSize },
        customTests,
        attempts: cache.getAttemptsHistory(),
        mistakes: cache.getMistakeNotebook()
      });
    } catch (err) {
      console.warn("Cloud sync failed:", err);
    }
  }

  function buildSessionForQuestions(questions, testId = null, testPackSize = packSize) {
    const profile = getExamProfile(exam);
    const durationSec = computeDurationSec({
      exam,
      mode,
      packSize: testPackSize,
      questionCount: questions.length
    });
    const created = createTestSession(questions, profile.marking, {
      exam,
      mode: mode === "strict" ? "exam" : "practice",
      durationSec,
      slowThresholdSec: profile.slowThresholdSec
    });
    created.activeTestId = testId;
    created.durationSec = durationSec;
    created.remainingSec = durationSec;
    created.visited = { [questions[0]?.id]: true };
    return created;
  }

  function openPreExamInstructions(launchPayload) {
    pendingLaunch = launchPayload;
    const profile = getExamProfile(exam);
    const durationSec = computeDurationSec({
      exam,
      mode,
      packSize: launchPayload.packSize,
      questionCount: launchPayload.questions.length
    });
    const pos = profile.marking?.correct ?? 1;
    const neg = profile.marking?.wrong ?? -0.25;

    const titleEl = document.getElementById("preExamTitle");
    const detailsEl = document.getElementById("preExamDetails");
    const agreeCheck = document.getElementById("preExamAgreeCheck");
    if (titleEl) titleEl.textContent = `${exam} — Instructions`;
    if (detailsEl) {
      detailsEl.innerHTML = `
        <div class="kpi-grid">
          <div class="kpi-card"><div class="kpi-val">${launchPayload.questions.length}</div><div class="mode-sub">Questions</div></div>
          <div class="kpi-card"><div class="kpi-val">${Math.ceil(durationSec / 60)}m</div><div class="mode-sub">Duration</div></div>
          <div class="kpi-card"><div class="kpi-val">+${pos}/${neg}</div><div class="mode-sub">Marking</div></div>
        </div>
        <p class="mode-sub">• ऊपर <strong>⋮</strong> आइकॉन से Question Palette खुलेगा (डिफ़ॉल्ट में बंद)।</p>
        <p class="mode-sub" style="margin-top:6px">• समय समाप्त होने पर परीक्षा अपने-आप सबमिट होगी।</p>
      `;
    }
    if (agreeCheck) agreeCheck.checked = false;
    preExamSheet?.classList.add("open");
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
    const barEl = document.getElementById("mergeProgressBar");
    const conflictCard = document.getElementById("notes-conflict");
    const dynamicBox = document.getElementById("liveMergedBox");

    const { merged, totalChunks, duplicatesRemoved, dedupeRatio } = mergeExtractedPages(pdfs);
    const conflicts = detectConflicts(merged);

    if (summaryEl) {
      summaryEl.textContent = totalChunks
        ? `${pdfs.length} files • ${merged.length} unique chunks • ${dedupeRatio}% duplicates removed (${duplicatesRemoved}) • ${conflicts.length} conflicts`
        : "अभी कोई PDF डेटा मर्ज नहीं है।";
    }
    if (barEl) barEl.style.width = totalChunks ? `${Math.max(5, 100 - dedupeRatio)}%` : "0%";

    if (conflictCard) {
      const showConflict = (activeNotesFilter === "all" || activeNotesFilter === "conflict") && conflicts.length > 0;
      conflictCard.classList.toggle("hidden", !showConflict);
      conflictCard.innerHTML = showConflict
        ? conflicts
            .map(
              (c) => `
              <strong>⚠ ${escapeHtml(c.topic)}</strong>
              <div class="conflict-grid">
                <div class="conflict-box"><strong>${escapeHtml(c.left.value)}</strong><br /><small>${escapeHtml(c.left.source)}</small></div>
                <div class="conflict-box alt"><strong>${escapeHtml(c.right.value)}</strong><br /><small>${escapeHtml(c.right.source)}</small></div>
              </div>`
            )
            .join("")
        : "";
    }

    if (!dynamicBox) return;
    if (activeNotesFilter === "conflict") {
      dynamicBox.innerHTML = "";
      return;
    }
    if (!merged.length) {
      dynamicBox.innerHTML = `<div class="mode-card" style="cursor:default"><div><p class="mode-title">No merged notes yet</p><p class="mode-sub">Home टैब से PDF/Text अपलोड करें।</p></div></div>`;
      return;
    }
    const filtered = merged.filter((m) => (activeNotesFilter === "b" ? m.sourceLabel === "PDF B" : true));
    dynamicBox.innerHTML = filtered
      .slice(0, 12)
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

  function renderCustomTests() {
    const list = document.getElementById("generatedTestsList");
    if (!list) return;
    const history = cache.getAttemptsHistory();
    const historyHtml = history.length
      ? `<div class="mode-card" style="cursor:default;margin-top:12px"><div>
          <p class="mode-title">Recent Attempts (${history.length})</p>
          ${history
            .slice(0, 10)
            .map(
              (h) =>
                `<small class="mode-sub" style="display:block">${escapeHtml(h.title)} • Score ${escapeHtml(h.score)} • Acc ${escapeHtml(h.accuracy)}% • 90s+ ${escapeHtml(h.slowFlagCount)}</small>`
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
        if (!found || !Array.isArray(found.questions) || !found.questions.length) return;
        openPreExamInstructions({
          questions: found.questions,
          testId: found.id,
          packSize: found.questions.length >= 80 ? "mock" : "chapter"
        });
      });
    });
  }

  function renderProgressSummary() {
    const box = document.getElementById("liveProgressBox");
    if (!box) return;
    const attempts = cache.getAttemptsHistory();
    const mistakes = cache.getMistakeNotebook();

    if (!attempts.length) {
      box.innerHTML = `
        <div class="kpi-grid">
          <div class="kpi-card"><div class="kpi-val">0</div><div class="mode-sub">Tests</div></div>
          <div class="kpi-card"><div class="kpi-val">0%</div><div class="mode-sub">Accuracy</div></div>
          <div class="kpi-card"><div class="kpi-val">${mistakes.length}</div><div class="mode-sub">Mistakes</div></div>
        </div>
        <div class="mode-card" style="display:block;cursor:default">
          <p class="mode-title">अभी कोई अटेम्प्ट सेव नहीं है</p>
          <p class="mode-sub">टेस्ट सबमिट करने पर यहाँ लाइव स्कोर बार और टॉपिक एक्यूरेसी दिखेगी।</p>
        </div>`;
      return;
    }

    const avgAcc = (attempts.reduce((sum, a) => sum + Number(a.accuracy || 0), 0) / attempts.length).toFixed(1);
    const latest = attempts[0];
    const recentBars = attempts.slice(0, 6).reverse();
    const maxScore = Math.max(1, ...recentBars.map((a) => Math.max(0, Number(a.score || 0))));
    const barsHtml = recentBars
      .map((a) => {
        const s = Number(a.score || 0);
        const pct = Math.max(8, Math.min(100, Math.round((Math.max(0, s) / maxScore) * 100)));
        return `<div class="bar-col"><small>${escapeHtml(s)}</small><div class="bar-fill" style="height:${pct}%"></div></div>`;
      })
      .join("");

    const topWeak = (latest.topicBreakdown || []).slice(0, 3);
    const topicsHtml = topWeak.length
      ? topWeak
          .map(
            (t) => `
            <div style="margin-bottom:10px">
              <div style="display:flex;justify-content:space-between"><span>${escapeHtml(t.topic)}</span><strong>${escapeHtml(t.accuracy)}%</strong></div>
              <div class="topic-bar"><div class="topic-fill" style="width:${Math.min(100, Math.max(0, Number(t.accuracy || 0)))}%"></div></div>
            </div>`
          )
          .join("")
      : `<small class="mode-sub">टॉपिक डेटा उपलब्ध नहीं है।</small>`;

    box.innerHTML = `
      <div class="kpi-grid">
        <div class="kpi-card"><div class="kpi-val">${attempts.length}</div><div class="mode-sub">Tests</div></div>
        <div class="kpi-card"><div class="kpi-val">${avgAcc}%</div><div class="mode-sub">Accuracy</div></div>
        <div class="kpi-card"><div class="kpi-val">${mistakes.length}</div><div class="mode-sub">Mistakes</div></div>
      </div>
      <div class="mode-card" style="display:block;cursor:default">
        <p class="mode-title">Score trend (last ${recentBars.length})</p>
        <div class="bars-wrap">${barsHtml}</div>
      </div>
      <div class="mode-card" style="display:block;cursor:default">
        <p class="mode-title" style="margin-bottom:10px">Latest: ${escapeHtml(latest.title)} (Score ${escapeHtml(latest.score)})</p>
        <span class="badge-teal" style="margin-bottom:12px">Weakest Topic: ${escapeHtml(latest.weakestTopic || "General")}</span>
        ${topicsHtml}
      </div>`;
  }

  function renderPalette() {
    const paletteEl = document.getElementById("questionPalette");
    const titleEl = document.getElementById("paletteTitle");
    if (!paletteEl || !session?.questions?.length) return;
    if (titleEl) titleEl.textContent = `Questions (${session.questions.length})`;
    paletteEl.innerHTML = session.questions
      .map((q, idx) => {
        const status = getPaletteStatus(session, q.id);
        const currentClass = idx === session.index ? " is-current" : "";
        return `<button type="button" class="q-chip st-${status}${currentClass}" data-q-idx="${idx}">${idx + 1}</button>`;
      })
      .join("");

    paletteEl.querySelectorAll("button[data-q-idx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const targetIdx = Number(btn.dataset.qIdx);
        session = goToQuestion(session, targetIdx);
        if (session?.questions?.[session.index]) {
          session.visited = { ...(session.visited || {}), [session.questions[session.index].id]: true };
        }
        document.getElementById("paletteDrawer")?.classList.add("hidden");
        renderPlayerQuestion();
      });
    });
  }

  function renderProgressSummary() {
    const box = document.getElementById("liveProgressBox");
    const sub = document.querySelector("#tab-progress .mode-sub");
    if (!box) return;
    const completed = customTests.filter((t) => typeof t.status === "string" && t.status.startsWith("Score "));
    if (sub) {
      sub.textContent = completed.length ? `${completed.length} completed tests` : "No attempts recorded yet";
    }
    if (!completed.length) {
      box.innerHTML = `
        <div class="kpi-grid">
          <div class="kpi-card"><div class="kpi-val">0</div><div class="mode-sub">Tests</div></div>
          <div class="kpi-card"><div class="kpi-val">0%</div><div class="mode-sub">Accuracy</div></div>
          <div class="kpi-card"><div class="kpi-val">0</div><div class="mode-sub">Questions</div></div>
        </div>
        <div class="mode-card" style="display:block;cursor:default">
          <p class="mode-title">अभी कोई अटेम्प्ट नहीं है</p>
          <p class="mode-sub">टेस्ट पूरा करने पर यहाँ स्कोर दिखेगा।</p>
        </div>`;
      return;
    }
    const totalQ = completed.reduce((sum, t) => sum + (Array.isArray(t.questions) ? t.questions.length : 0), 0);
    const scores = completed.map((t) => Number(String(t.status).replace("Score ", "")) || 0);
    const avg = (scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(1);
    box.innerHTML = `
      <div class="kpi-grid">
        <div class="kpi-card"><div class="kpi-val">${completed.length}</div><div class="mode-sub">Tests</div></div>
        <div class="kpi-card"><div class="kpi-val">${avg}</div><div class="mode-sub">Avg Score</div></div>
        <div class="kpi-card"><div class="kpi-val">${totalQ}</div><div class="mode-sub">Questions</div></div>
      </div>`;
  }

  function renderPdfList() {
    if (!pdfBox) return;
    const label = I18N[lang]?.yourPdfs || "Your PDFs";
    const addLabel = I18N[lang]?.addPdf || "+ Add PDF";
    const itemsHtml = pdfs
      .map((p) => {
        const count = Array.isArray(p.extractedPages) ? p.extractedPages.length : 0;
        const status = p.statusText ? p.statusText : p.file ? `${count}p text ready` : "Re-upload PDF to extract text";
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

  function updateTimerUi() {
    if (!session) return;
    const rem = Math.max(0, Number(session.remainingSec ?? session.durationSec ?? 0));
    const countdownPill = document.getElementById("countdownPill");
    if (countdownPill) {
      countdownPill.textContent = `⏳ ${formatHms(rem)}`;
      countdownPill.classList.toggle("timer-warn", rem > 0 && rem <= 120);
    }
    const qSec = Math.max(0, Number(session.questionSec || 0));
    const mm = String(Math.floor(qSec / 60)).padStart(2, "0");
    const ss = String(qSec % 60).padStart(2, "0");
    const flagSuffix = qSec >= (session.slowThresholdSec || 90) ? " (90s+)" : "";
    const qSmall = document.getElementById("questionTimerText");
    if (qSmall) qSmall.textContent = `This Q: ${mm}:${ss}${flagSuffix}`;
  }

  function renderPlayerQuestion() {
    const player = document.getElementById("playerView");
    if (!player || !session?.questions?.length) return;
    const q = session.questions[session.index] || session.questions[0];

    const profile = getExamProfile(exam);
    const markingBadge = document.getElementById("markingBadge");
    if (markingBadge) {
      markingBadge.textContent = `+${profile.marking?.correct ?? 1} / ${profile.marking?.wrong ?? -0.25}`;
    }

    const slowBadge = Number(session.questionSec || 0) >= Number(session.slowThresholdSec || 90) ? " • 90s+" : "";
    const isMarked = Boolean(session.markedForReview?.[q.id]);
    const topStrong = player.querySelector(".topbar strong");
    if (topStrong) {
      topStrong.textContent = (q.number || `Q.${session.index + 1}/${session.questions.length}`) + (isMarked ? " • Rev" : "") + slowBadge;
    }

    const qTitle = player.querySelector(".mode-card .mode-title");
    if (qTitle) qTitle.textContent = q.question;

    const picked = session.answers[q.id];
    player.querySelectorAll(".opt-card").forEach((card, i) => {
      const opt = q.options[i];
      if (!opt) return;
      card.classList.toggle("selected", picked === opt.key);
      card.innerHTML = `<span class="opt-letter">${escapeHtml(opt.key)}</span> ${escapeHtml(opt.text)}`;
    });

    const markBtn = document.getElementById("markReviewBtn");
    if (markBtn) {
      markBtn.classList.toggle("is-active", isMarked);
      markBtn.textContent = isMarked ? "Marked ✓" : "Mark for Review & Next";
    }

    const snippetBox = document.getElementById("snippetBox");
    if (snippetBox) {
      const expText = q.explanation
        ? `<p class="mode-sub" style="margin-top:6px"><strong>Explanation:</strong> ${escapeHtml(q.explanation)}</p>`
        : "";
      snippetBox.innerHTML = `<span class="badge-teal" style="margin-top:0">${escapeHtml(q.sourcePage || "")}</span><p class="mode-sub" style="margin-top:8px">${escapeHtml(q.snippet || "")}</p>${expText}`;
    }

    const prevBtn = document.getElementById("prevQuestionBtn");
    if (prevBtn) prevBtn.disabled = session.index <= 0;

    const saveNextBtn = document.getElementById("saveNextBtn");
    if (saveNextBtn) {
      saveNextBtn.textContent = session.index >= session.questions.length - 1 ? "Submit Exam" : "Save & Next";
    }

    updateTimerUi();
    renderPalette();
  }

  async function finalizeAndSubmitSession(reason = "manual") {
    if (!session) return;
    stopPlayerTimer();
    const analytics = buildAttemptAnalytics(session);
    const testObj = customTests.find((t) => t.id === session.activeTestId);
    const title = testObj?.title || `${exam} Practice`;

    cache.saveAttemptRecord({
      testId: session.activeTestId || "",
      title,
      exam,
      mode: session.mode,
      submitReason: reason,
      ...analytics
    });
    cache.upsertMistakesFromSession(session, analytics, { exam });

    customTests = customTests.map((t) =>
      t.id === session.activeTestId ? { ...t, status: `Score ${analytics.score} (${analytics.accuracy}%)` } : t
    );
    cache.saveState({ customTests });
    renderCustomTests();
    renderProgressSummary();
    await syncCloudNow();
    session = null;
    document.getElementById("paletteDrawer")?.classList.add("hidden");
    router.closePlayer();
    router.goTo("progress");
  }

  function stopPlayerTimer() {
    if (timerId) {
      clearInterval(timerId);
      timerId = null;
    }
  }

  function startPlayerTimer() {
    stopPlayerTimer();
    updateTimerUi();
    timerId = setInterval(async () => {
      if (!session) return;
      session = tickSession(session, 1);
      const currentRem = Math.max(0, Number(session.remainingSec ?? session.durationSec ?? 0) - 1);
      session.remainingSec = currentRem;

      const player = document.getElementById("playerView");
      if (!player || player.classList.contains("hidden")) return;
      updateTimerUi();

      if (currentRem <= 0) {
        window.alert("समय समाप्त हो गया — परीक्षा अपने-आप सबमिट हो रही है।");
        await finalizeAndSubmitSession("timeout");
      }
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
      window.alert("कृपया पहले PDF/Text फ़ाइल अपलोड करें।");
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
    await syncCloudNow();

    openPreExamInstructions({ questions: res.questions, testId: newTest.id, packSize });
  }

  document.getElementById("closePreExamBtn")?.addEventListener("click", () => {
    pendingLaunch = null;
    preExamSheet?.classList.remove("open");
  });

  document.getElementById("beginExamBtn")?.addEventListener("click", () => {
    const agree = document.getElementById("preExamAgreeCheck")?.checked;
    if (!agree) {
      window.alert("कृपया पहले निर्देशों पर टिक करें।");
      return;
    }
    if (!pendingLaunch) return;
    session = buildSessionForQuestions(pendingLaunch.questions, pendingLaunch.testId, pendingLaunch.packSize);
    pendingLaunch = null;
    preExamSheet?.classList.remove("open");
    document.getElementById("paletteDrawer")?.classList.add("hidden");
    renderPlayerQuestion();
    startPlayerTimer();
    router.openPlayer();
  });

  document.getElementById("paletteToggleBtn")?.addEventListener("click", () => {
    document.getElementById("paletteDrawer")?.classList.toggle("hidden");
  });
  document.getElementById("closePaletteBtn")?.addEventListener("click", () => {
    document.getElementById("paletteDrawer")?.classList.add("hidden");
  });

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
    if (session.index < session.questions.length - 1) {
      session = nextQuestion(session);
      session.visited = { ...(session.visited || {}), [session.questions[session.index].id]: true };
    }
    renderPlayerQuestion();
  });

  document.getElementById("clearRespBtn")?.addEventListener("click", () => {
    if (!session) return;
    const q = session.questions[session.index];
    if (!q) return;
    session = clearResponse(session, q.id);
    renderPlayerQuestion();
  });

  document.getElementById("prevQuestionBtn")?.addEventListener("click", () => {
    if (!session || session.index <= 0) return;
    session = goToQuestion(session, session.index - 1);
    renderPlayerQuestion();
  });

  const snippetBtn = document.getElementById("snippetBtn");
  const snippetBox = document.getElementById("snippetBox");
  snippetBtn?.addEventListener("click", () => {
    if (!snippetBox) return;
    snippetBox.style.display = "";
    const hidden = snippetBox.classList.toggle("hidden");
    snippetBtn.textContent = hidden ? "Source Snippet" : "Hide Source Snippet";
  });

  document.getElementById("smartMergeBtn")?.addEventListener("click", () => {
    renderNotesSummary();
    router.goTo("notes");
  });
  genTestBtn?.addEventListener("click", startTestFlow);
  document.getElementById("createMockBtn")?.addEventListener("click", startTestFlow);

  document.getElementById("exportBackupBtn")?.addEventListener("click", () => {
    const blob = new Blob([JSON.stringify(cache.exportAppBackup(), null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `pariksha-backup-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  });

  document.getElementById("resetDataBtn")?.addEventListener("click", () => {
    if (!window.confirm("क्या आप local attempts, mistakes और custom tests हटाना चाहते हैं?")) return;
    localStorage.removeItem("pariksha_attempts_v1");
    localStorage.removeItem("pariksha_mistakes_v1");
    localStorage.removeItem("pariksha_app_state_v1");
    customTests = [];
    pdfs = createInitialPdfState();
    renderPdfList();
    renderNotesSummary();
    renderCustomTests();
    renderProgressSummary();
  });

  document.getElementById("exitPlayerBtn")?.addEventListener("click", () => {
    stopPlayerTimer();
    document.getElementById("paletteDrawer")?.classList.add("hidden");
    router.closePlayer();
  });

  document.getElementById("saveNextBtn")?.addEventListener("click", async () => {
    if (!session) return;
    if (session.index >= session.questions.length - 1) {
      await finalizeAndSubmitSession("manual");
      return;
    }
    session = nextQuestion(session);
    if (session?.questions?.[session.index]) {
      session.visited = { ...(session.visited || {}), [session.questions[session.index].id]: true };
    }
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

  const cfgInput = document.getElementById("firebaseConfigInput");
  if (cfgInput && fb?.getFirebaseConfig?.()) {
    cfgInput.value = JSON.stringify(fb.getFirebaseConfig(), null, 2);
  }
  document.getElementById("openAuthBtn")?.addEventListener("click", () => authSheet?.classList.add("open"));
  document.getElementById("closeAuthBtn")?.addEventListener("click", () => authSheet?.classList.remove("open"));

  document.getElementById("saveFirebaseCfgBtn")?.addEventListener("click", () => {
    if (!fb?.saveFirebaseConfig) {
      window.alert("src/firebaseSync.js फ़ाइल मौजूद नहीं है।");
      return;
    }
    try {
      const parsed = JSON.parse(cfgInput?.value || "");
      if (!parsed.apiKey || !parsed.projectId) {
        window.alert("Config में apiKey और projectId होना ज़रूरी है।");
        return;
      }
      fb.saveFirebaseConfig(parsed);
      window.alert("Firebase config सेव हो गया। अब Login/Sign Up करें।");
    } catch {
      window.alert("Valid JSON पेस्ट करें।");
    }
  });

  document.getElementById("loginBtn")?.addEventListener("click", async () => {
    if (!fb?.loginEmail) return window.alert("src/firebaseSync.js मौजूद नहीं है।");
    const email = document.getElementById("authEmailInput")?.value?.trim();
    const pass = document.getElementById("authPassInput")?.value || "";
    try {
      const user = await fb.loginEmail(email, pass);
      updateAuthUi(user);
      const snap = await fb.pullCloudSnapshot(user.uid);
      if (snap?.customTests) { customTests = snap.customTests; cache.saveState({ customTests }); }
      if (Array.isArray(snap?.attempts)) localStorage.setItem("pariksha_attempts_v1", JSON.stringify(snap.attempts));
      if (Array.isArray(snap?.mistakes)) localStorage.setItem("pariksha_mistakes_v1", JSON.stringify(snap.mistakes));
      renderCustomTests();
      renderProgressSummary();
      authSheet?.classList.remove("open");
    } catch (err) {
      window.alert(err.message || "Login failed");
    }
  });

  document.getElementById("signupBtn")?.addEventListener("click", async () => {
    if (!fb?.signupEmail) return window.alert("src/firebaseSync.js मौजूद नहीं है।");
    const email = document.getElementById("authEmailInput")?.value?.trim();
    const pass = document.getElementById("authPassInput")?.value || "";
    try {
      const user = await fb.signupEmail(email, pass);
      updateAuthUi(user);
      await syncCloudNow();
      authSheet?.classList.remove("open");
    } catch (err) {
      window.alert(err.message || "Sign up failed");
    }
  });

  document.getElementById("googleLoginBtn")?.addEventListener("click", async () => {
    if (!fb?.loginWithGoogle) return window.alert("src/firebaseSync.js मौजूद नहीं है।");
    try {
      const user = await fb.loginWithGoogle();
      updateAuthUi(user);
      const snap = await fb.pullCloudSnapshot(user.uid);
      if (snap?.customTests) { customTests = snap.customTests; cache.saveState({ customTests }); }
      if (Array.isArray(snap?.attempts)) localStorage.setItem("pariksha_attempts_v1", JSON.stringify(snap.attempts));
      if (Array.isArray(snap?.mistakes)) localStorage.setItem("pariksha_mistakes_v1", JSON.stringify(snap.mistakes));
      renderCustomTests();
      renderProgressSummary();
      authSheet?.classList.remove("open");
    } catch (err) {
      window.alert(err.message || "Google login failed");
    }
  });

  document.getElementById("logoutBtn")?.addEventListener("click", async () => {
    if (fb?.logoutUser) await fb.logoutUser();
    updateAuthUi(null);
  });

  if (fb?.watchAuthState) {
    fb.watchAuthState((user) => updateAuthUi(user));
  } else {
    updateAuthUi(null);
  }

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

document.addEventListener("DOMContentLoaded", () => {
  initApp().catch((err) => {
    console.error("App init failed:", err);
  });
});
