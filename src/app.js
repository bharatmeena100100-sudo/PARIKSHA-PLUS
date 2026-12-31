import { formatMark } from "./testEngine.js";
import { formatQuestionText } from "./ui.js";
import { isLegacyHindi } from "./pdfEngine.js";
import { I18N, tr, watchTranslations } from "./i18n.js";
import * as storage from "./storage.js";
import { registerBlueprint, computeExamCountdown, resolveExamBlueprint, getBlueprint } from "./examBlueprint.js";
import { cache } from "./cache.js";
import { initRouter } from "./router.js";
import { MAX_PDFS, createInitialPdfState, addPdfFile, removePdfById, updatePdfRange } from "./pdfEngine.js";
import { mergeExtractedPages, detectConflicts } from "./mergeEngine.js";
import { generateMockQuestions, askGemini } from "./aiClient.js";
import { getExamProfile, createTestSession, goToQuestion, selectOption, clearResponse, toggleMarkForReview, tickSession, nextQuestion, getPaletteStatus, buildAttemptAnalytics, formatHms } from "./testEngine.js";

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

function sanitizeRestoredPdfs(list) {
  if (!Array.isArray(list)) return createInitialPdfState();
  return list.filter(
    (p) =>
      p &&
      typeof p === "object" &&
      ((p.file && typeof p.file.arrayBuffer === "function") ||
        (Array.isArray(p.extractedPages) && p.extractedPages.length > 0))
  );
}

function computeDurationSec({ exam, mode, packSize, questionCount }) {
  if (mode === "strict") return Math.max(1, Number(questionCount) || 1) * 60;
  return computeExamCountdown({ exam, packSize, questionCount });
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
  let pdfs = sanitizeRestoredPdfs(saved.pdfs);
  cache.saveState({ pdfs: sanitizePdfs(pdfs) });

  await storage.init();
  let customTests = storage.getTests();
  let lang = cache.getLang();
  let theme = cache.getTheme();
  let exam = cache.getExam();
  let mode = saved.mode || "strict";
  let packSize = saved.packSize || "chapter";
  let activeNotesFilter = "all";
  let session = null;
  let pendingLaunch = null;
  let timerId = null;
  let blueprint = getBlueprint(exam);

  let blueprintReady;
  function loadBlueprint() {
    const name = exam;
    blueprintReady = (async () => {
      const cached = Object.fromEntries((await storage.getAll("blueprints")).map((b) => [b.id, b]));
      const key = cache.getByokKey();
      const { blueprint: found, source } = await resolveExamBlueprint(name, {
        cached,
        askAi: key ? (prompt) => askGemini(prompt, key) : undefined
      });
      if (name !== exam) return;
      blueprint = { ...found, ...cache.get("bp_override_" + name, {}) };
      registerBlueprint(name, blueprint);
      if (source !== "fallback") await storage.put("blueprints", { ...blueprint, id: name });
    })().catch(() => {});
  }
  loadBlueprint();
  watchTranslations(() => lang);

  function activeProfile() {
    return { ...blueprint, marking: { ...blueprint.marking, unattempted: blueprint.unattemptedPenalty, skipped: blueprint.skipPenalty } };
  }
  let lastTick = 0;
  let isSubmitting = false;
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
  const examLang = document.getElementById("examLang");
  examLang.value = cache.get("pariksha_exam_lang", "en");
  document.getElementById("customExam").addEventListener("change", (e) => {
    const name = e.target.value.trim();
    if (name) applyExam(name);
  });
  examLang.addEventListener("change", () => cache.set("pariksha_exam_lang", examLang.value));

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
        prefs: { lang, theme, exam, mode, packSize, examLang: examLang.value },
        tests: customTests,
        deleted: storage.getTombstone(),
        blueprints: await storage.getAll("blueprints"),
        attempts: storage.getAttemptsHistory(),
        mistakes: storage.getMistakeNotebook()
      });
    } catch (err) {
      console.warn("Cloud sync failed:", err);
    }
  }

  function buildSessionForQuestions(questions, testId = null, testPackSize = packSize) {
    const profile = activeProfile();
    const durationSec = computeDurationSec({
      exam,
      mode,
      packSize: testPackSize,
      questionCount: questions.length
    });
    if (blueprint.notAttemptedOption) {
      const label = I18N[lang].notAttempted;
      questions = questions.map((q) => ({ ...q, options: [...q.options.slice(0, 4), { key: "E", text: label }] }));
    }
    const created = createTestSession(questions, profile.marking, {
      exam,
      mode: mode === "strict" ? "exam" : "practice",
      durationSec,
      slowThresholdSec: profile.slowThresholdSec,
      skipKey: blueprint.notAttemptedOption ? "E" : null
    });
    created.activeTestId = testId;
    created.durationSec = durationSec;
    created.remainingSec = durationSec;
    created.visited = { [questions[0]?.id]: true };
    return created;
  }

  function openPreExamInstructions(launchPayload) {
    pendingLaunch = launchPayload;
    const profile = activeProfile();
    const durationSec = computeDurationSec({
      exam,
      mode,
      packSize: launchPayload.packSize,
      questionCount: launchPayload.questions.length
    });
    const pos = profile.marking?.correct ?? 1;
    const neg = formatMark(profile.marking?.wrong ?? -0.25);

    const titleEl = document.getElementById("preExamTitle");
    const detailsEl = document.getElementById("preExamDetails");
    const agreeCheck = document.getElementById("preExamAgreeCheck");
    if (titleEl) titleEl.textContent = `${exam} — Instructions`;
    if (detailsEl) {
      detailsEl.innerHTML = `
        <div class="kpi-grid">
          <div class="kpi-card"><div class="kpi-val">${launchPayload.questions.length}</div><div class="mode-sub">Questions</div></div>
          <div class="kpi-card"><div class="kpi-val">${Math.ceil(durationSec / 60)}m</div><div class="mode-sub">Duration</div></div>
          <div class="kpi-card"><div class="kpi-val">+${pos} / ${neg}</div><div class="mode-sub">Marking</div></div>
        </div>
        <p class="mode-sub">• ऊपर ⋮ आइकॉन से Question Palette खुलेगा (डिफ़ॉल्ट में बंद)।</p>
        <p class="mode-sub" style="margin-top:6px">• समय समाप्त होने पर परीक्षा अपने-आप सबमिट होगी।</p>
      `;
    }
    if (detailsEl) {
      detailsEl.insertAdjacentHTML("beforeend", `<p class="mode-sub">${blueprint.verified ? "" : I18N[lang].unverified}</p>
        <label class="mode-sub">${I18N[lang].blank} <input id="blankPenalty" type="number" min="0" step="0.01" style="width:6em"></label>`);
      const input = detailsEl.querySelector("#blankPenalty");
      detailsEl.insertAdjacentHTML("beforeend", `<label class="mode-sub"><input id="skipOpt" type="checkbox"> ${I18N[lang].notAttemptedToggle}</label>`);
      const skip = detailsEl.querySelector("#skipOpt");
      skip.checked = blueprint.notAttemptedOption;
      skip.onchange = () => {
        blueprint = { ...blueprint, notAttemptedOption: skip.checked };
        cache.set("bp_override_" + exam, { ...cache.get("bp_override_" + exam, {}), notAttemptedOption: skip.checked });
      };
      input.value = Number(Math.abs(blueprint.unattemptedPenalty).toFixed(2));
      input.onchange = () => {
        const unattemptedPenalty = -Math.abs(Number(input.value) || 0);
        blueprint = { ...blueprint, unattemptedPenalty };
        cache.set("bp_override_" + exam, { ...cache.get("bp_override_" + exam, {}), unattemptedPenalty });
      };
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
    blueprint = getBlueprint(exam);
    loadBlueprint();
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
    const history = storage.getAttemptsHistory();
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
    const attempts = storage.getAttemptsHistory();
    const mistakes = storage.getMistakeNotebook();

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
      ${itemsHtml || `<p class="mode-sub" style="margin-bottom:10px">रिफ्रेश के बाद PDF हट जाती है — कृपया PDF दोबारा अपलोड करें।</p>`}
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
      markingBadge.textContent = `${formatMark(profile.marking?.correct ?? 1)} / ${formatMark(profile.marking?.wrong ?? -0.25)}`;
    }

    const slowBadge = Number(session.questionSec || 0) >= Number(session.slowThresholdSec || 90) ? " • 90s+" : "";
    const isMarked = Boolean(session.markedForReview?.[q.id]);
    const topStrong = player.querySelector(".topbar strong");
    if (topStrong) {
      topStrong.textContent = (q.number || `Q.${session.index + 1}/${session.questions.length}`) + (isMarked ? " • Rev" : "") + slowBadge;
    }

    const qTitle = player.querySelector(".mode-card .mode-title");
    if (qTitle) qTitle.textContent = formatQuestionText(q.question);

    const picked = session.answers[q.id];
    const cards = [...player.querySelectorAll(".opt-card")];
    while (cards.length && cards.length < q.options.length) {
      const extra = cards[cards.length - 1].cloneNode(true);
      cards[cards.length - 1].after(extra);
      cards.push(extra);
    }
    cards.forEach((card, i) => {
      const opt = q.options[i];
      card.classList.toggle("hidden", !opt);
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
      snippetBox.innerHTML = `<span class="badge-teal" style="margin-top:0">${escapeHtml(q.sourcePage || "")}</span><p class="mode-sub" style="margin-top:8px">${escapeHtml((isLegacyHindi(q.snippet) ? "" : q.snippet) || "")}</p>${expText}`;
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
    if (!session || isSubmitting) return;
    isSubmitting = true;
    document.getElementById("submitDialog")?.close("cancel");
    stopPlayerTimer();
    const analytics = buildAttemptAnalytics(session);
    const testObj = customTests.find((t) => t.id === session.activeTestId);
    const title = testObj?.title || `${exam} Practice`;

    storage.saveAttemptRecord({
      testId: session.activeTestId || "",
      title,
      exam,
      mode: session.mode,
      submitReason: reason,
      ...analytics
    });
    storage.upsertMistakesFromSession(session, analytics, { exam });

    customTests = customTests.map((t) =>
      t.id === session.activeTestId ? { ...t, status: lang === "en"
          ? `Score: ${analytics.score}/${analytics.totalQuestions} · Accuracy: ${analytics.accuracy}%`
          : `स्कोर: ${analytics.score}/${analytics.totalQuestions} · सटीकता: ${analytics.accuracy}%` } : t
    );
    storage.saveTests(customTests);
    renderCustomTests();
    renderProgressSummary();
    await syncCloudNow();
    session = null;
    isSubmitting = false;
    document.getElementById("paletteDrawer")?.classList.add("hidden");
    router.closePlayer();
    router.goTo("progress");
  }

  function confirmSubmit() {
    const dialog = document.getElementById("submitDialog");
    const total = session.questions.length;
    const done = Object.values(session.answers).filter((a) => a !== session.skipKey).length;
    const marked = Object.keys(session.markedForReview).length;
    const t = I18N[lang];
    document.getElementById("submitCounts").textContent = t.ask(done, total - done, marked);
    document.getElementById("submitCancel").textContent = t.back;
    document.getElementById("submitOk").textContent = t.submit;
    dialog.returnValue = "cancel";
    dialog.onclose = () => {
      if (dialog.returnValue === "ok") finalizeAndSubmitSession("manual");
    };
    dialog.showModal();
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
    lastTick = Date.now();
    timerId = setInterval(syncTimer, 500);
  }

  async function syncTimer() {
    if (!session || !timerId) return;
    const delta = Math.floor((Date.now() - lastTick) / 1000);
    if (delta < 1) return;
    lastTick += delta * 1000;
    const left = Math.max(0, Number(session.remainingSec ?? session.durationSec ?? 0));
    const used = Math.min(delta, left);
    session = tickSession(session, used);
    session.remainingSec = left - used;
    updateTimerUi();
    if (session.remainingSec <= 0) await finalizeAndSubmitSession("timeout");
  }

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) syncTimer();
  });
  window.addEventListener("beforeunload", (e) => {
    if (!session) return;
    e.preventDefault();
    e.returnValue = "";
  });

  async function startTestFlow() {
    await blueprintReady;
    const apiKey = cache.getByokKey();
    if (!apiKey) {
      byokSheet?.classList.add("open");
      return;
    }
    pdfs = sanitizeRestoredPdfs(pdfs);
    const hasText = pdfs.some((p) => Array.isArray(p.extractedPages) && p.extractedPages.length > 0);
    if (!hasText) {
      renderPdfList();
      window.alert(tr("रिफ्रेश के बाद PDF हट जाती है — कृपया PDF दोबारा अपलोड करें।", lang));
      return;
    }

    if (genTestBtn) {
      genTestBtn.disabled = true;
      genTestBtn.textContent = "Generating...";
    }
    const targetCount = packSize === "mock" ? 120 : 15;
    const res = await generateMockQuestions({ exam, mode, count: targetCount, pdfs, apiKey, examLang: document.getElementById("examLang")?.value });
    if (genTestBtn) {
      genTestBtn.disabled = false;
      genTestBtn.textContent = I18N[lang]?.genTest || "Generate Test";
    }
    if (!res.ok) {
      window.alert(tr(res.message || "सवाल जनरेट नहीं हो सके।", lang));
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
    storage.saveTests(customTests);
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
      window.alert(tr("कृपया पहले निर्देशों पर टिक करें।", lang));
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

  document.getElementById("playerView")?.addEventListener("click", (e) => {
    const card = e.target.closest(".opt-card");
    if (!card || !session) return;
    const q = session.questions[session.index];
    const letter = card.querySelector(".opt-letter")?.textContent?.trim();
    if (q && letter) {
      session = selectOption(session, q.id, letter);
      renderPlayerQuestion();
    }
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

  document.getElementById("importBackupInput").addEventListener("change", async (e) => {
    try {
      storage.importBackup(JSON.parse(await e.target.files[0].text()), { restore: true });
      customTests = storage.getTests();
      renderCustomTests();
      renderProgressSummary();
    } catch (err) {
      console.warn("Backup import failed:", err);
      window.alert(tr("Backup file could not be read. / बैकअप फ़ाइल पढ़ी नहीं जा सकी।", lang));
    }
    e.target.value = "";
  });
  document.getElementById("exportBackupBtn")?.addEventListener("click", async () => {
    const blob = new Blob([JSON.stringify(await storage.exportBackup(), null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `pariksha-backup-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  });

  document.getElementById("resetDataBtn")?.addEventListener("click", () => {
    if (!window.confirm(tr("Delete attempts, mistakes and custom tests here and in the synced cloud copy? This cannot be undone without a backup.", lang))) return;
    localStorage.removeItem("pariksha_attempts_v1");
    localStorage.removeItem("pariksha_mistakes_v1");
    localStorage.removeItem("pariksha_app_state_v1");
    customTests = [];
    storage.clearAll().then(syncCloudNow);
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
      confirmSubmit();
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
      window.alert(tr("src/firebaseSync.js फ़ाइल मौजूद नहीं है।", lang));
      return;
    }
    try {
      const parsed = JSON.parse(cfgInput?.value || "");
      if (!parsed.apiKey || !parsed.projectId) {
        window.alert(tr("Config में apiKey और projectId होना ज़रूरी है।", lang));
        return;
      }
      fb.saveFirebaseConfig(parsed);
      window.alert(tr("Firebase config सेव हो गया। अब Login/Sign Up करें।", lang));
    } catch {
      window.alert(tr("Valid JSON पेस्ट करें।", lang));
    }
  });

  document.getElementById("loginBtn")?.addEventListener("click", async () => {
    if (!fb?.loginEmail) return window.alert(tr("src/firebaseSync.js मौजूद नहीं है।", lang));
    const email = document.getElementById("authEmailInput")?.value?.trim();
    const pass = document.getElementById("authPassInput")?.value || "";
    try {
      const user = await fb.loginEmail(email, pass);
      updateAuthUi(user);
      const snap = await fb.pullCloudSnapshot(user.uid);
      if (snap?.customTests) { customTests = snap.customTests; storage.saveTests(customTests); }
      if (Array.isArray(snap?.attempts)) localStorage.setItem("pariksha_attempts_v1", JSON.stringify(snap.attempts));
      if (Array.isArray(snap?.mistakes)) localStorage.setItem("pariksha_mistakes_v1", JSON.stringify(snap.mistakes));
      renderCustomTests();
      renderProgressSummary();
      authSheet?.classList.remove("open");
    } catch (err) {
      window.alert(tr(err.message || "Login failed", lang));
    }
  });

  document.getElementById("signupBtn")?.addEventListener("click", async () => {
    if (!fb?.signupEmail) return window.alert(tr("src/firebaseSync.js मौजूद नहीं है।", lang));
    const email = document.getElementById("authEmailInput")?.value?.trim();
    const pass = document.getElementById("authPassInput")?.value || "";
    try {
      const user = await fb.signupEmail(email, pass);
      updateAuthUi(user);
      await syncCloudNow();
      authSheet?.classList.remove("open");
    } catch (err) {
      window.alert(tr(err.message || "Sign up failed", lang));
    }
  });

  document.getElementById("googleLoginBtn")?.addEventListener("click", async () => {
    if (!fb?.loginWithGoogle) return window.alert(tr("src/firebaseSync.js मौजूद नहीं है।", lang));
    try {
      const user = await fb.loginWithGoogle();
      updateAuthUi(user);
      const snap = await fb.pullCloudSnapshot(user.uid);
      if (snap?.customTests) { customTests = snap.customTests; storage.saveTests(customTests); }
      if (Array.isArray(snap?.attempts)) localStorage.setItem("pariksha_attempts_v1", JSON.stringify(snap.attempts));
      if (Array.isArray(snap?.mistakes)) localStorage.setItem("pariksha_mistakes_v1", JSON.stringify(snap.mistakes));
      renderCustomTests();
      renderProgressSummary();
      authSheet?.classList.remove("open");
    } catch (err) {
      window.alert(tr(err.message || "Google login failed", lang));
    }
  });

  document.getElementById("logoutBtn")?.addEventListener("click", async () => {
    if (fb?.logoutUser) await fb.logoutUser();
    updateAuthUi(null);
  });

  if (fb?.watchAuthState) {
    fb.watchAuthState(async (user) => {
      updateAuthUi(user);
      if (!user) return;
      try {
        const cloud = await fb.pullCloudSnapshot(user.uid);
        storage.importBackup(cloud);
        customTests = storage.getTests();
        const prefs = cloud?.prefs;
        if (prefs?.exam) applyExam(prefs.exam);
        if (prefs?.examLang) examLang.value = prefs.examLang;
        renderCustomTests();
        renderProgressSummary();
        await syncCloudNow();
      } catch (err) {
        console.warn("Cloud pull failed:", err);
      }
    });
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
```[cite: 4, 5]

### 2. `src/storage.js` (पूरा कोड)

```js
// IndexedDB with localStorage fallback. Invalid records are refused, never thrown.
export const STORES = ["tests", "attempts", "mistakes", "mergedNotes", "blueprints", "prefs"];
const SCHEMAS = {
  tests: { id: "string" }, attempts: { id: "string", score: "number" },
  mistakes: { id: "string", question: "string" }, mergedNotes: { id: "string", text: "string" },
  blueprints: { id: "string", durationSec: "number" }, prefs: { id: "string" }
};
export const isValid = (store, r) =>
  Boolean(SCHEMAS[store] && r && Object.entries(SCHEMAS[store]).every(([k, t]) => typeof r[k] === t));

let dbPromise;
function openDb() {
  dbPromise ||= new Promise((resolve) => {
    try {
      const req = indexedDB.open("pariksha_v2", 1);
      req.onupgradeneeded = () => STORES.forEach((s) => req.result.createObjectStore(s, { keyPath: "id" }));
      req.onsuccess = () => resolve(req.result);
      req.onerror = req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}
const lsKey = (s) => "pariksha_v2_" + s;
function lsRead(s) {
  try { return JSON.parse(localStorage.getItem(lsKey(s))) || {}; } catch { return {}; }
}
const run = (db, store, mode, fn) => new Promise((resolve, reject) => {
  const tx = db.transaction(store, mode);
  const req = fn(tx.objectStore(store));
  tx.oncomplete = () => resolve(req.result);
  tx.onerror = tx.onabort = () => reject(tx.error);
});

export async function put(store, record) {
  if (!isValid(store, record)) return false;
  try {
    const db = await openDb();
    if (db) await run(db, store, "readwrite", (o) => o.put(record));
    else localStorage.setItem(lsKey(store), JSON.stringify({ ...lsRead(store), [record.id]: record }));
    return true;
  } catch {
    return false;
  }
}
export async function getAll(store) {
  try {
    const db = await openDb();
    const list = db ? await run(db, store, "readonly", (o) => o.getAll()) : Object.values(lsRead(store));
    return list.filter((r) => isValid(store, r));
  } catch {
    return [];
  }
}
export async function exportBackup() {
  const out = { exportedAt: new Date().toISOString() };
  for (const s of STORES) out[s] = await getAll(s);
  return out;
}

// ---- app data: in-memory mirror, persisted through the stores above ----
const STORAGE_KEYS = { attempts: "attempts", mistakes: "mistakes", tests: "tests" };
const mem = { attempts: [], mistakes: [], tests: [] };
const safeReadJson = (k, fallback) => mem[k] || fallback;
let queue = Promise.resolve();
function safeWriteJson(k, list) {
  mem[k] = list;
  queue = queue.then(async () => {
    const db = await openDb();
    if (db) await run(db, k, "readwrite", (o) => o.clear());
    else localStorage.removeItem(lsKey(k));
    for (const r of list) await put(k, r);
  }).catch(() => {});
}
function legacy(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) || fallback; } catch { return fallback; }
}
const byId = (a, b) => [...new Map([...a, ...b].filter((r) => r && r.id).map((r) => [r.id, r])).values()];
const newestFirst = (l) => l.sort((a, b) => String(b.submittedAt).localeCompare(String(a.submittedAt)));

export async function init() {
  for (const k of Object.keys(mem)) mem[k] = await getAll(k);
  if (!legacy("pariksha_v2_migrated", false)) {
    importBackup({
      attempts: legacy("pariksha_attempts_v1", []),
      mistakes: legacy("pariksha_mistakes_v1", []),
      tests: legacy("pariksha_app_state_v1", {}).customTests || []
    });
    await queue;
    try { localStorage.setItem("pariksha_v2_migrated", "true"); } catch {}
  }
  newestFirst(mem.attempts);
}
const DELETED = "pariksha_v2_deleted";
export const getTombstone = () => legacy(DELETED, { clearedAt: "", ids: [] });
function setTombstone(t) {
  try { localStorage.setItem(DELETED, JSON.stringify(t)); } catch {}
}
export function importBackup(data, { restore = false } = {}) {
  const local = getTombstone(), remote = data?.deleted || {};
  const dead = restore ? { clearedAt: "", ids: [] } : {
    clearedAt: [local.clearedAt, remote.clearedAt || ""].sort()[1],
    ids: [...new Set([...local.ids, ...(remote.ids || [])])]
  };
  setTombstone(dead);
  const ids = new Set(dead.ids);
  const alive = (r) => {
    const at = r?.submittedAt || r?.updatedAt;
    return r && !ids.has(r.id) && !(at && at <= dead.clearedAt);
  };
  for (const k of Object.keys(mem)) {
    if (Array.isArray(data?.[k])) safeWriteJson(k, byId(data[k], mem[k]).filter(alive));
    else if (!restore) safeWriteJson(k, mem[k].filter(alive));
  }
  newestFirst(mem.attempts);
  for (const b of data?.blueprints || []) put("blueprints", b);
}
export const getTests = () => mem.tests;
export const saveTests = (list) => safeWriteJson("tests", list);
export async function clearAll() {
  const ids = Object.values(mem).flat().map((r) => r.id);
  setTombstone({ clearedAt: new Date().toISOString(), ids: [...getTombstone().ids, ...ids].slice(-2000) });
  for (const k of Object.keys(mem)) safeWriteJson(k, []);
  await queue;
}

export function getAttemptsHistory() {
  const list = safeReadJson(STORAGE_KEYS.attempts, []);
  return Array.isArray(list) ? list : [];
}

export function saveAttemptRecord(record) {
  if (!record || typeof record !== "object") return getAttemptsHistory();
  const current = getAttemptsHistory();
  const entry = {
    id: record.id || "att_" + Date.now(),
    testId: record.testId || "",
    title: record.title || "Mock Test",
    exam: record.exam || "RRB JE CBT-2",
    mode: record.mode || "exam",
    score: Number(record.score ?? 0),
    accuracy: Number(record.accuracy ?? 0),
    correct: Number(record.correct ?? 0),
    wrong: Number(record.wrong ?? 0),
    unattempted: Number(record.unattempted ?? 0),
    penaltyApplied: Number(record.penaltyApplied ?? 0),
    slowFlagCount: Number(record.slowFlagCount ?? 0),
    weakestTopic: record.weakestTopic || "General",
    topicBreakdown: Array.isArray(record.topicBreakdown) ? record.topicBreakdown : [],
    submittedAt: record.submittedAt || new Date().toISOString()
  };

  const next = [entry, ...current].slice(0, 100);
  safeWriteJson(STORAGE_KEYS.attempts, next);
  return next;
}

export function getMistakeNotebook() {
  const list = safeReadJson(STORAGE_KEYS.mistakes, []);
  return Array.isArray(list) ? list : [];
}

export function upsertMistakesFromSession(session, analytics, testMeta = {}) {
  const existing = getMistakeNotebook();
  const byId = new Map(existing.map((item) => [item.id, item]));
  const mistakeSet = new Set(analytics?.mistakeIds || []);
  const flaggedMap = new Map(
    (analytics?.flaggedQuestions || []).map((f) => [f.id, f.timeSpentSec])
  );

  for (const q of session?.questions || []) {
    if (!q || !q.id) continue;
    const picked = session.answers?.[q.id] || null;
    const isMarked = Boolean(session.markedForReview?.[q.id]);
    const isWrong = Boolean(picked && picked !== q.answer);
    const isSkipped = !picked;

    if (!mistakeSet.has(q.id) && !isWrong && !isSkipped && !isMarked) continue;

    const reasons = [];
    if (isWrong) reasons.push("wrong");
    if (isSkipped) reasons.push("skipped");
    if (isMarked) reasons.push("marked");
    if (flaggedMap.has(q.id)) reasons.push("slow_90s");

    const prev = byId.get(q.id);
    byId.set(q.id, {
      id: q.id,
      exam: session.exam || testMeta.exam || "RRB JE CBT-2",
      topic: q.topic || q.section || "General",
      difficulty: q.difficulty || "moderate",
      question: q.question,
      options: q.options,
      answer: q.answer,
      picked,
      explanation: q.explanation || "",
      note_ref: q.note_ref || { page_no: q.sourcePage || "", snippet: q.snippet || "" },
      reasons,
      timeSpentSec: Number(flaggedMap.get(q.id) ?? session.questionTimes?.[q.id] ?? 0),
      repeatCount: Number(prev?.repeatCount || 0) + 1,
      updatedAt: new Date().toISOString()
    });
  }

  const next = Array.from(byId.values()).slice(0, 500);
  safeWriteJson(STORAGE_KEYS.mistakes, next);
  return next;
}
```[cite: 5]

### अपलोड के बाद
* `Ctrl + Shift + R` से हार्ड रिफ्रेश करें और DevTools Console में देख लें कि `SyntaxError` हट गया हो[cite: 8]।
* रिफ्रेश के बाद **Ghost PDF** हट जाना चाहिए और नया PDF अपलोड करके टेस्ट जनरेट होना चाहिए[cite: 4]।
