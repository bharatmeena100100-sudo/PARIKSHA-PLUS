import { formatMark } from "./testEngine.js";
import { formatQuestionText } from "./ui.js";
import { isLegacyHindi } from "./pdfEngine.js";
import { I18N, tr, watchTranslations } from "./i18n.js";
import * as storage from "./storage.js";
import { registerBlueprint, computeExamCountdown, resolveExamBlueprint, getBlueprint } from "./examBlueprint.js";
import { cache } from "./cache.js";
import { initRouter } from "./router.js";
import { MAX_PDFS, getChapterSkipInfo, createInitialPdfState, addPdfFile, removePdfById, updatePdfRange } from "./pdfEngine.js";
import { mergeExtractedPages, detectConflicts } from "./mergeEngine.js";
import { generateMockQuestions, askGemini, normalizeExamLanguage } from "./aiClient.js";
import { getExamProfile, createTestSession, goToQuestion, selectOption, clearResponse, toggleMarkForReview, tickSession, nextQuestion, getPaletteStatus, buildAttemptAnalytics, formatHms, formatSlowThreshold } from "./testEngine.js";
import { getOtpEndpoint, setOtpEndpoint, requestEmailOtp, verifyEmailOtp } from "./otpClient.js";

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatMultilineHtml(value) {
  return escapeHtml(value ?? "").replace(/\r?\n/g, "<br />");
}

function splitBilingual(value) {
  const text = String(value ?? "");
  const separator = /\s+\/\s+|(?<=[\u0900-\u097f)?।])\/(?=\s*[A-Z])/g;
  for (const match of text.matchAll(separator)) {
    const hi = text.slice(0, match.index).trim();
    const en = text.slice(match.index + match[0].length).trim();
    if (/[\u0900-\u097f]/.test(hi) && /[A-Za-z]/.test(en) && !/[\u0900-\u097f]/.test(en)) return [hi, en];
  }
  return null;
}

function formatBilingualHtml(value, format = (text) => text) {
  const block = ([hi, en]) => `<span style="display:block">${formatMultilineHtml(format(hi))}</span><span style="display:block;margin-top:4px;opacity:0.88">${formatMultilineHtml(format(en))}</span>`;
  const whole = splitBilingual(value);
  const lines = String(value ?? "").split(/\r?\n/);
  const pairs = lines.map(splitBilingual);
  if (pairs.filter(Boolean).length > 1) {
    return `<span style="display:block">${lines.map((line, i) => `<span style="display:block;margin-top:6px">${pairs[i] ? block(pairs[i]) : formatMultilineHtml(line)}</span>`).join("")}</span>`;
  }
  return whole ? `<span style="display:block">${block(whole)}</span>` : formatMultilineHtml(format(String(value ?? "")));
}

function cleanSnippet(value) {
  const s = String(value ?? "").trim();
  if (!s || isLegacyHindi(s)) return "";
  const roman = (s.match(/\b(hai|hain|ke|ka|ki|mein|se|aur|ko|kya)\b/gi) || []).length;
  return roman >= 3 && !/[\u0900-\u097f]/.test(s) ? "[रोमन लिपि / transliterated] " + s : s;
}

function sanitizeQuestions(questions) {
  if (!Array.isArray(questions)) return [];
  return questions.map((q) => {
    const cleanedSnippet = cleanSnippet(q?.snippet);
    const cleanedRefSnippet = cleanSnippet(q?.note_ref?.snippet);
    return {
      ...q,
      snippet: cleanedSnippet,
      note_ref: q?.note_ref
        ? { ...q.note_ref, snippet: cleanedRefSnippet || cleanedSnippet }
        : q?.note_ref
    };
  });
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

function formatAuthError(err) {
  const code = err?.code || "";
  if (code === "auth/email-already-in-use") {
    return "यह ईमेल पहले से रजिस्टर्ड है। कृपया Login टैब से लॉगिन करें।";
  }
  if (code === "auth/wrong-password" || code === "auth/invalid-credential") {
    return "ईमेल या पासवर्ड गलत है। Forgot Password का उपयोग करें।";
  }
  if (code === "auth/user-not-found") {
    return "इस ईमेल से कोई अकाउंट नहीं मिला। पहले Sign Up (OTP) करें।";
  }
  if (code === "auth/too-many-requests") {
    return "बहुत ज़्यादा प्रयास हो गए हैं। कृपया कुछ देर बाद कोशिश करें।";
  }
  return err?.message || "प्रमाणीकरण में समस्या आई है।";
}

async function loadFirebaseSafe() {
  try {
    const mod = await import("./firebaseSync.js");
    return {
      ...mod,
      watchAuthState: mod.watchAuthState || mod.watchAuth || null,
      loginEmail: mod.loginEmail || mod.signInEmail || null,
      signupEmail: mod.signupEmail || mod.signUpEmail || null,
      logoutUser: mod.logoutUser || null,
      resetPasswordEmail: mod.resetPasswordEmail || null,
      pushCloudSnapshot:
        mod.pushCloudSnapshot ||
        (typeof mod.saveUserAttempt === "function"
          ? async (uid, snapshot) => mod.saveUserAttempt(uid, "snapshot", snapshot)
          : null),
      pullCloudSnapshot:
        mod.pullCloudSnapshot ||
        (typeof mod.loadUserAttempt === "function"
          ? async (uid) => (await mod.loadUserAttempt(uid, "snapshot")) || {}
          : async () => ({}))
    };
  } catch {
    return null;
  }
}

function buildQuestionReview(session, thresholdSec = 90) {
  const skipKey = session?.skipKey || null;
  const safeTime = (value) => {
    const number = Number(value);
    return Number.isFinite(number) ? Math.max(0, number) : 0;
  };
  const safeMark = (value, fallback) => {
    if (value == null || value === "") return fallback;
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
  };
  return (session?.questions || []).map((q, idx) => {
    const rawPicked = session.answers?.[q.id] || null;
    const picked = rawPicked === skipKey ? null : rawPicked;
    const isMarked = Boolean(session.markedForReview?.[q.id]);
    const isSkipped = !picked;
    const isWrong = Boolean(picked && picked !== q.answer);
    const timeSpentSec = Math.max(
      safeTime(session.questionTimes?.[q.id]),
      session.questions[session.index]?.id === q.id ? safeTime(session.questionSec) : 0
    );
    const status = isWrong ? "wrong" : isSkipped ? "skipped" : "correct";
    const reasons = [];
    if (isWrong) reasons.push("wrong");
    if (isSkipped) reasons.push("skipped");
    if (isMarked) reasons.push("marked");
    if (timeSpentSec >= thresholdSec) reasons.push(`slow_${thresholdSec}s`);
    const snippet = cleanSnippet(q.snippet || q.note_ref?.snippet || "");
    return {
      id: q.id,
      qNo: idx + 1,
      topic: q.topic || q.section || "General",
      question: q.question,
      options: q.options || [],
      picked,
      answer: q.answer,
      status,
      isMarked,
      reasons,
      timeSpentSec,
      marks: {
        correct: (() => {
          const value = safeMark(q.marking?.correct, safeMark(session.marking?.correct, 1));
          return value > 0 && value <= 100 ? value : 1;
        })(),
        wrong: (() => {
          const value = safeMark(q.marking?.wrong, safeMark(session.marking?.wrong, -1 / 3));
          return value <= 0 && value >= -100 ? value : -1 / 3;
        })()
      },
      explanation: q.explanation || "",
      sourcePage: q.sourcePage || q.note_ref?.page_no || "",
      snippet
    };
  });
}

async function initApp() {
  const fb = await loadFirebaseSafe();
  const saved = cache.getState() || {};
  let pdfs = sanitizeRestoredPdfs(saved.pdfs);
  let pdfOperationInProgress = false;
  cache.saveState({ pdfs: sanitizePdfs(pdfs) });

  await storage.init();
  for (const nav of document.querySelectorAll("[data-views]")) {
    const tab = nav.closest("section");
    nav.addEventListener("click", (e) => {
      const view = e.target.closest("[data-view-btn]")?.dataset.viewBtn;
      if (view === "create") return document.querySelector('.nav-btn[data-tab="home"]')?.click();
      if (view) tab.dataset.view = view;
      nav.querySelectorAll("[data-view-btn]").forEach((b) => b.classList.toggle("active", b.dataset.viewBtn === tab.dataset.view));
    });
    nav.click();
  }
  let customTests = (storage.getTests() || []).map((t) => ({
    ...t,
    questions: sanitizeQuestions(t.questions)
  }));
  let lang = cache.getLang();
  let theme = cache.getTheme();
  let exam = cache.getExam();
  let mode = saved.mode || "strict";
  let packSize = saved.packSize || "chapter";
  let selectedChapterIds = Array.isArray(saved.selectedChapterIds) ? saved.selectedChapterIds.map(String) : [];
  let activeNotesFilter = "all";
  let selectedAttemptId = null;
  let activeReviewFilter = "mistakes";
  let activeMistakeFilter = "all";
  let session = null;
  let pendingLaunch = null;
  let timerId = null;
  let blueprint = getBlueprint(exam);
  let otpVerifiedEmail = "";
  let otpVerificationToken = "";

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
    if (tab === "progress") renderProgressTab();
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
  const clearKeyBtn = document.getElementById("clearKeyBtn");
  const authSheet = document.getElementById("authSheet");
  const entryGate = document.getElementById("entryGate");
  const gateStatusText = document.getElementById("gateStatusText");
  const preExamSheet = document.getElementById("preExamSheet");
  const authStatusText = document.getElementById("authStatusText");
  const cloudSyncBadge = document.getElementById("cloudSyncBadge");
  const segButtons = document.querySelectorAll("#tab-home .seg-btn");
  const genTestBtn = document.getElementById("genTestBtn");
  const examLang = document.getElementById("examLang");
  examLang.value = normalizeExamLanguage(cache.get("pariksha_exam_lang", "en"));
  cache.set("pariksha_exam_lang", examLang.value);
  document.getElementById("customExam").addEventListener("change", (e) => {
    const name = e.target.value.trim();
    if (name) applyExam(name);
  });
  examLang.addEventListener("change", () => {
    const value = normalizeExamLanguage(examLang.value);
    examLang.value = value;
    cache.set("pariksha_exam_lang", value);
    syncCloudNow();
  });

  function isGuestSession() {
    return !currentUser && cache.get("pariksha_guest_mode", false) === true;
  }

  function setGateStatus(msg) {
    if (gateStatusText) gateStatusText.textContent = msg || "";
  }

  function ensureAlreadyLoggedInBanner(container, user) {
    if (!container) return;
    let banner = container.querySelector("[data-already-loggedin-banner]");
    if (!user) {
      banner?.remove();
      return;
    }
    if (!banner) {
      banner = document.createElement("div");
      banner.dataset.alreadyLoggedInBanner = "1";
      banner.className = "mode-card";
      banner.style.cssText = "display:block;margin-bottom:12px;cursor:default";
      banner.innerHTML = `
        <p class="mode-title">आप पहले से लॉगिन हैं</p>
        <p class="mode-sub" data-loggedin-email style="margin-top:4px"></p>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">
          <button type="button" class="pill-btn" data-continue-session>Continue</button>
          <button type="button" class="pill-btn" data-logout-session>Logout</button>
        </div>
      `;
      banner.querySelector("[data-continue-session]")?.addEventListener("click", () => {
        authSheet?.classList.remove("open");
        syncGateVisibility();
      });
      banner.querySelector("[data-logout-session]")?.addEventListener("click", async () => {
        if (fb?.logoutUser) await fb.logoutUser();
        cache.set("pariksha_guest_mode", false);
        updateAuthUi(null);
        authSheet?.classList.remove("open");
      });
      container.prepend(banner);
    }
    const emailEl = banner.querySelector("[data-loggedin-email]");
    if (emailEl) emailEl.textContent = user.email || user.uid || "";
  }

  function switchToGateLogin(email = "", message = "") {
    const gateTabSignup = document.getElementById("gateTabSignup");
    const gateTabLogin = document.getElementById("gateTabLogin");
    const gateSignupBox = document.getElementById("gateSignupBox");
    const gateLoginBox = document.getElementById("gateLoginBox");
    gateTabLogin?.classList.add("active");
    gateTabSignup?.classList.remove("active");
    gateLoginBox?.classList.remove("hidden");
    gateSignupBox?.classList.add("hidden");
    const loginEmailInput = document.getElementById("gateLoginEmailInput");
    if (loginEmailInput && email) loginEmailInput.value = email;
    if (message) setGateStatus(message);
  }

  function syncGateVisibility() {
    if (!entryGate) return;
    const shouldShowGate = !currentUser && !isGuestSession();
    entryGate.classList.toggle("open", shouldShowGate);
    entryGate.classList.toggle("hidden", !shouldShowGate);
  }

  function updateAuthUi(user) {
    currentUser = user || null;
    if (currentUser) {
      cache.set("pariksha_guest_mode", false);
    }
    if (authStatusText) {
      authStatusText.textContent = currentUser
        ? `Signed in: ${currentUser.email || currentUser.uid}`
        : isGuestSession()
          ? "Guest mode (Cloud sync disabled)"
          : fb
            ? "Signed out (Local mode)"
            : "Firebase module not found (Local mode)";
    }
    if (cloudSyncBadge) {
      cloudSyncBadge.textContent = currentUser
        ? `Cloud Sync Active (Firestore users/${currentUser.uid}): ${currentUser.email || currentUser.uid}`
        : isGuestSession()
          ? "Guest Mode: डेटा क्लाउड पर स्टोर नहीं होगा (Account & Sync से लॉगिन/रजिस्टर करें)"
          : "Storage: IndexedDB (pariksha_v2) + Local only (Login to sync)";
    }
    const openAuthBtn = document.getElementById("openAuthBtn");
    if (openAuthBtn) {
      openAuthBtn.textContent = currentUser ? "Account Settings" : "Create Account / Login";
    }
    ensureAlreadyLoggedInBanner(entryGate?.querySelector(".sheet-card, .modal-card") || entryGate, currentUser);
    ensureAlreadyLoggedInBanner(authSheet?.querySelector(".sheet-card, .modal-card") || authSheet, currentUser);
    syncGateVisibility();
  }

  async function syncCloudNow() {
    if (!currentUser || isGuestSession() || !fb?.pushCloudSnapshot || storage.getScope() !== currentUser.uid) return;
    try {
      await fb.pushCloudSnapshot(currentUser.uid, {
        prefs: { id: "prefs", lang, theme, exam, mode, packSize, examLang: examLang.value },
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

  // Entry Gate tabs & actions
  const gateTabSignup = document.getElementById("gateTabSignup");
  const gateTabLogin = document.getElementById("gateTabLogin");
  const gateSignupBox = document.getElementById("gateSignupBox");
  const gateLoginBox = document.getElementById("gateLoginBox");

  gateTabSignup?.addEventListener("click", () => {
    gateTabSignup.classList.add("active");
    gateTabLogin?.classList.remove("active");
    gateSignupBox?.classList.remove("hidden");
    gateLoginBox?.classList.add("hidden");
    setGateStatus("");
  });

  gateTabLogin?.addEventListener("click", () => {
    switchToGateLogin("", "");
  });

  document.getElementById("guestEntryBtn")?.addEventListener("click", () => {
    cache.set("pariksha_guest_mode", true);
    updateAuthUi(null);
  });

  document.getElementById("sendOtpBtn")?.addEventListener("click", async () => {
    const email = document.getElementById("gateEmailInput")?.value?.trim() || "";
    try {
      setGateStatus("OTP भेजा जा रहा है...");
      await requestEmailOtp(email);
      otpVerifiedEmail = "";
      otpVerificationToken = "";
      setGateStatus(`OTP ${email} पर भेज दिया गया है।`);
    } catch (err) {
      setGateStatus(formatAuthError(err) || "OTP भेजने में समस्या आई।");
    }
  });

  document.getElementById("verifyOtpSignupBtn")?.addEventListener("click", async () => {
    if (!fb?.signupEmail) return setGateStatus("Firebase signup उपलब्ध नहीं है।");
    const email = document.getElementById("gateEmailInput")?.value?.trim() || "";
    const pass = document.getElementById("gatePassInput")?.value || "";
    const code = document.getElementById("gateOtpInput")?.value?.trim() || "";
    if (pass.length < 6) return setGateStatus("Password कम से कम 6 अक्षरों का होना चाहिए।");
    try {
      setGateStatus("OTP वेरिफ़ाई किया जा रहा है...");
      const verified = await verifyEmailOtp(email, code);
      if (!verified?.verified) return setGateStatus("OTP मान्य नहीं है।");
      otpVerifiedEmail = email.toLowerCase();
      otpVerificationToken = verified.token || "verified";
      if (!otpVerificationToken) return setGateStatus("OTP verification token नहीं मिला।");
      setGateStatus("अकाउंट बनाया जा रहा है...");
      const user = await fb.signupEmail(email, pass);
      cache.set("pariksha_guest_mode", false);
      updateAuthUi(user);
      await syncCloudNow();
      setGateStatus("");
    } catch (err) {
      if (err?.code === "auth/email-already-in-use") {
        switchToGateLogin(email, formatAuthError(err));
        return;
      }
      setGateStatus(formatAuthError(err));
    }
  });

  document.getElementById("gateLoginBtn")?.addEventListener("click", async () => {
    if (!fb?.loginEmail) return setGateStatus("Firebase login उपलब्ध नहीं है।");
    const email = document.getElementById("gateLoginEmailInput")?.value?.trim() || "";
    const pass = document.getElementById("gateLoginPassInput")?.value || "";
    try {
      setGateStatus("लॉगिन हो रहा है...");
      const user = await fb.loginEmail(email, pass);
      cache.set("pariksha_guest_mode", false);
      updateAuthUi(user);
      setGateStatus("");
    } catch (err) {
      setGateStatus(formatAuthError(err));
    }
  });

  async function triggerPasswordReset(email, onStatus) {
    const clean = String(email || "").trim();
    if (!clean) {
      onStatus("कृपया पहले अपना ईमेल दर्ज करें।");
      return;
    }
    if (!fb?.resetPasswordEmail) {
      onStatus("Password reset उपलब्ध नहीं है।");
      return;
    }
    try {
      onStatus("Password reset लिंक भेजा जा रहा है...");
      await fb.resetPasswordEmail(clean);
      onStatus(`पासवर्ड रीसेट लिंक ${clean} पर भेज दिया गया है (Spam फ़ोल्डर भी देखें)।`);
    } catch (err) {
      onStatus(formatAuthError(err));
    }
  }

  document.getElementById("gateForgotPasswordBtn")?.addEventListener("click", async () => {
    const email = document.getElementById("gateLoginEmailInput")?.value?.trim()
      || document.getElementById("gateEmailInput")?.value?.trim()
      || "";
    await triggerPasswordReset(email, setGateStatus);
  });

  function buildSessionForQuestions(questions, testId = null, testPackSize = packSize) {
    const profile = activeProfile();
    const safeQuestions = sanitizeQuestions(questions);
    const durationSec = computeDurationSec({
      exam,
      mode,
      packSize: testPackSize,
      questionCount: safeQuestions.length
    });
    let finalQuestions = safeQuestions;
    if (blueprint.notAttemptedOption) {
      const label = I18N[lang].notAttempted;
      finalQuestions = safeQuestions.map((q) => ({ ...q, options: [...(q.options || []).slice(0, 4), { key: "E", text: label }] }));
    }
    const created = createTestSession(finalQuestions, profile.marking, {
      exam,
      mode: mode === "strict" ? "exam" : "practice",
      durationSec,
      slowThresholdSec: profile.slowThresholdSec,
      skipKey: blueprint.notAttemptedOption ? "E" : null
    });
    created.activeTestId = testId;
    created.durationSec = durationSec;
    created.remainingSec = durationSec;
    created.visited = { [finalQuestions[0]?.id]: true };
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
        ${launchPayload.notice ? `<p class="badge-warn" style="margin-bottom:8px">${escapeHtml(launchPayload.notice)}</p>` : ""}
        <p class="mode-sub">• ऊपर ⋮ आइकॉन से Question Palette खुलेगा (डिफ़ॉल्ट में बंद)।</p>
        <p class="mode-sub" style="margin-top:6px">• Source Snippet सबमिट के बाद Analysis में दिखेगा।</p>
      `;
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
    const dict = I18N[lang] || I18N.hi;
    document.querySelectorAll("[data-i18n]").forEach((el) => {
      const k = el.dataset.i18n;
      if (dict[k]) el.textContent = dict[k];
    });
    const cancelBtn = document.getElementById("submitCancel");
    const okBtn = document.getElementById("submitOk");
    if (cancelBtn) cancelBtn.textContent = dict.submitCancel || dict.back;
    if (okBtn) okBtn.textContent = dict.submitOk || dict.submit;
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
            <p class="mode-title">${formatMultilineHtml(m.text.slice(0, 180))}${m.text.length > 180 ? "…" : ""}</p>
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
      ? `<div class="mode-card tests-history" style="cursor:default;margin-top:12px;display:block">
          <p class="mode-title">Recent Attempts (${history.length}) — क्लिक करके Analysis देखें</p>
          ${history
            .slice(0, 10)
            .map(
              (h) =>
                `<button type="button" class="pill-btn open-attempt-analysis" data-att-id="${escapeHtml(h.id)}" style="display:block;width:100%;text-align:left;margin-top:8px;border-radius:12px">
                  <strong>${escapeHtml(h.title)}</strong> • Score ${escapeHtml(h.score)} • Acc ${escapeHtml(h.accuracy)}% • Slow ${escapeHtml(h.slowFlagCount)}
                </button>`
            )
            .join("")}
        </div>`
      : "";

    if (!customTests.length) {
      list.innerHTML = `<p class="mode-sub">अभी कोई टेस्ट नहीं बना है। PDF अपलोड करके Generate Test दबाएँ।</p>${historyHtml}`;
    } else {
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
            questions: sanitizeQuestions(found.questions),
            testId: found.id,
            packSize: found.questions.length >= 80 ? "mock" : "chapter"
          });
        });
      });
    }

    list.querySelectorAll(".open-attempt-analysis").forEach((btn) => {
      btn.addEventListener("click", () => {
        selectedAttemptId = btn.dataset.attId;
        router.goTo("progress");
        renderProgressTab();
      });
    });
  }

  function renderAttemptAnalysis(attempts) {
    const box = document.getElementById("attemptAnalysisBox");
    if (!box) return;
    if (!attempts.length) {
      box.innerHTML = "";
      return;
    }
    const current = attempts.find((a) => a.id === selectedAttemptId) || attempts[0];
    selectedAttemptId = current.id;
    const rows = Array.isArray(current.questionReview) ? current.questionReview : [];
    const filtered = rows.filter((r) => {
      if (activeReviewFilter === "mistakes") return r.status === "wrong" || r.status === "skipped" || r.isMarked;
      if (activeReviewFilter === "slow") return (r.reasons || []).some((reason) => String(reason).startsWith("slow_"));
      return true;
    });

    const itemsHtml = filtered.length
      ? filtered
          .map((r) => {
            const snippet = cleanSnippet(r.snippet);
            const cls = r.status === "wrong" ? "is-wrong" : r.status === "skipped" ? "is-skipped" : r.isMarked ? "is-marked" : "";
            return `
              <article class="review-item ${cls}">
                <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap">
                  <strong>Q.${escapeHtml(r.qNo)} • ${escapeHtml(r.topic)}</strong>
                  <span class="badge-warn">${escapeHtml((r.reasons || [r.status]).join(", "))} • ${escapeHtml(r.timeSpentSec)}s</span>
                </div>
                <p class="mode-title" style="font-size:15px;margin-top:8px">${formatBilingualHtml(r.question, formatQuestionText)}</p>
                <p class="mode-sub" style="margin-top:6px">Your Answer: <strong>${escapeHtml(r.picked || "Not Attempted")}</strong> • Correct: <strong>${escapeHtml(r.answer)}</strong> • Marks: <strong>${escapeHtml(formatMark(r.marks?.correct ?? 1))} / ${escapeHtml(formatMark(r.marks?.wrong ?? -0.33))}</strong></p>
                ${r.explanation ? `<p class="mode-sub" style="margin-top:6px"><strong>Explanation:</strong> ${formatBilingualHtml(r.explanation)}</p>` : ""}
                <button type="button" class="pill-btn toggle-snippet-btn" style="margin-top:8px">Source Snippet</button>
                <div class="mode-card hidden analysis-snippet" style="margin-top:8px;cursor:default">
                  <div>
                    <span class="badge-teal" style="margin-top:0">${escapeHtml(r.sourcePage || "PDF")}</span>
                    <p class="mode-sub" style="margin-top:6px">${formatMultilineHtml(snippet || "साफ़ स्रोत अंश उपलब्ध नहीं है।")}</p>
                  </div>
                </div>
              </article>`;
          })
          .join("")
      : `<p class="mode-sub">इस फ़िल्टर में कोई सवाल नहीं है।</p>`;

    box.innerHTML = `
      <div class="mode-card" style="display:block;cursor:default">
        <p class="mode-title">Attempt Analysis: ${escapeHtml(current.title)}</p>
        <p class="mode-sub">Score ${escapeHtml(current.score)} • Correct ${escapeHtml(current.correct)} • Wrong ${escapeHtml(current.wrong)} • Skipped ${escapeHtml(current.unattempted)}</p>
        <div class="filter-row">
          <button type="button" class="filter-pill ${activeReviewFilter === "mistakes" ? "active" : ""}" data-rev-filter="mistakes">Mistakes & Review</button>
          <button type="button" class="filter-pill ${activeReviewFilter === "slow" ? "active" : ""}" data-rev-filter="slow">Slow (threshold)</button>
          <button type="button" class="filter-pill ${activeReviewFilter === "all" ? "active" : ""}" data-rev-filter="all">All (${rows.length})</button>
        </div>
        ${itemsHtml}
      </div>`;

    box.querySelectorAll("[data-rev-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        activeReviewFilter = btn.dataset.revFilter;
        renderAttemptAnalysis(attempts);
      });
    });
    box.querySelectorAll(".toggle-snippet-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const panel = btn.nextElementSibling;
        if (!panel) return;
        const hidden = panel.classList.toggle("hidden");
        btn.textContent = hidden ? "Source Snippet" : "Hide Source Snippet";
      });
    });
  }

  function renderMistakeNotebook() {
    const box = document.getElementById("mistakeNotebookBox");
    if (!box) return;
    const mistakes = storage.getMistakeNotebook();
    const filtered = mistakes.filter((m) =>
      activeMistakeFilter === "all" ? true : activeMistakeFilter === "slow" ? (m.reasons || []).some((reason) => String(reason).startsWith("slow_")) : (m.reasons || []).includes(activeMistakeFilter)
    );

    const cardsHtml = filtered.length
      ? filtered
          .map((m) => {
            const snippet = cleanSnippet(m.snippet || m.note_ref?.snippet || "");
            return `
              <article class="review-item is-wrong" data-mid="${escapeHtml(m.id)}">
                <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap">
                  <strong>[${escapeHtml(m.topic)}]</strong>
                  <span class="badge-warn">${escapeHtml((m.reasons || []).join(", "))} • ×${escapeHtml(m.repeatCount || 1)}</span>
                </div>
                <p class="mode-title" style="font-size:15px;margin-top:6px">${formatBilingualHtml(m.question, formatQuestionText)}</p>
                <p class="mode-sub" style="margin-top:6px">Picked: <strong>${escapeHtml(m.picked || "Skipped")}</strong> • Answer: <strong>${escapeHtml(m.answer)}</strong></p>
                ${m.explanation ? `<p class="mode-sub" style="margin-top:6px"><strong>Explanation:</strong> ${formatBilingualHtml(m.explanation)}</p>` : ""}
                <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
                  <button type="button" class="pill-btn toggle-snippet-btn">Source Snippet</button>
                  <button type="button" class="pill-btn resolve-mistake-btn">Resolved ✓</button>
                </div>
                <div class="mode-card hidden" style="margin-top:8px;cursor:default">
                  <div>
                    <span class="badge-teal" style="margin-top:0">${escapeHtml(m.sourcePage || m.note_ref?.page_no || "PDF")}</span>
                    <p class="mode-sub" style="margin-top:6px">${formatMultilineHtml(snippet || "साफ़ स्रोत अंश उपलब्ध नहीं है।")}</p>
                  </div>
                </div>
              </article>`;
          })
          .join("")
      : `<p class="mode-sub">${
          !mistakes.length
            ? (lang === "en" ? "No pending mistakes." : "कोई पेंडिंग मिस्टेक नहीं है।")
            : lang === "en"
              ? `0 ${({ wrong: "wrong", skipped: "skipped", marked: "marked-for-review", slow: "slow" })[activeMistakeFilter] || ""} questions in this filter. ${mistakes.length} pending in total.`
              : `इस फ़िल्टर (${({ wrong: "गलत", skipped: "छोड़े", marked: "रिव्यू", slow: "धीमे" })[activeMistakeFilter] || ""}) में 0 प्रश्न। कुल ${mistakes.length} पेंडिंग।`
        }</p>`;

    box.innerHTML = `
      <div class="mode-card" style="display:block;cursor:default">
        <p class="mode-title">Mistake Notebook (${mistakes.length})</p>
        <div class="filter-row">
          <button type="button" class="filter-pill ${activeMistakeFilter === "all" ? "active" : ""}" data-m-filter="all">All</button>
          <button type="button" class="filter-pill ${activeMistakeFilter === "wrong" ? "active" : ""}" data-m-filter="wrong">Wrong</button>
          <button type="button" class="filter-pill ${activeMistakeFilter === "skipped" ? "active" : ""}" data-m-filter="skipped">Skipped</button>
          <button type="button" class="filter-pill ${activeMistakeFilter === "slow" ? "active" : ""}" data-m-filter="slow">Slow</button>
        </div>
        ${cardsHtml}
      </div>`;

    box.querySelectorAll("[data-m-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        activeMistakeFilter = btn.dataset.mFilter;
        renderMistakeNotebook();
      });
    });
    box.querySelectorAll(".toggle-snippet-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const panel = btn.parentElement?.nextElementSibling;
        if (!panel) return;
        const hidden = panel.classList.toggle("hidden");
        btn.textContent = hidden ? "Source Snippet" : "Hide Source Snippet";
      });
    });
    box.querySelectorAll(".resolve-mistake-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.closest("[data-mid]")?.dataset.mid;
        if (!id) return;
        storage.resolveMistake(id);
        renderProgressTab();
        await syncCloudNow();
      });
    });
  }

  function renderProgressTab() {
    const box = document.getElementById("liveProgressBox");
    const attempts = storage.getAttemptsHistory();
    const mistakes = storage.getMistakeNotebook();

    if (box) {
      if (!attempts.length) {
        box.innerHTML = `
          <div class="kpi-grid">
            <div class="kpi-card"><div class="kpi-val">0</div><div class="mode-sub">Tests</div></div>
            <div class="kpi-card"><div class="kpi-val">0%</div><div class="mode-sub">Accuracy</div></div>
            <div class="kpi-card"><div class="kpi-val">${mistakes.length}</div><div class="mode-sub">Mistakes</div></div>
          </div>
          <div class="mode-card" style="display:block;cursor:default">
            <p class="mode-title">अभी कोई अटेम्प्ट सेव नहीं है</p>
            <p class="mode-sub">टेस्ट सबमिट करने पर यहाँ स्कोर, Analysis और Mistake Notebook दिखेगी।</p>
          </div>`;
      } else {
        const avgAcc = (attempts.reduce((sum, a) => sum + Number(a.accuracy || 0), 0) / attempts.length).toFixed(1);
        const latest = attempts.find((a) => a.id === selectedAttemptId) || attempts[0];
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
    }

    renderAttemptAnalysis(attempts);
    renderMistakeNotebook();
    const sum = (k) => attempts.reduce((n, a) => n + Number(a[k] || 0), 0);
    const correct = sum("correct"), tried = correct + sum("wrong"), all = tried + sum("unattempted");
    const pct = (d) => (d ? Math.round((correct / d) * 1000) / 10 : 0) + "%";
    box?.insertAdjacentHTML("afterbegin", `<p class="mode-sub">${lang === "en" ? "Attempted accuracy" : "प्रयास सटीकता"}: ${pct(tried)} • ${lang === "en" ? "Overall accuracy" : "कुल सटीकता"}: ${pct(all)}</p>`);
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

  function showBackupPanel(message, json = "", fileName = "") {
    document.getElementById("backupPanel")?.remove();
    const panel = document.createElement("div");
    panel.id = "backupPanel";
    panel.className = "conflict-card";
    panel.setAttribute("role", "dialog");
    const text = document.createElement("p");
    text.style.whiteSpace = "pre-line";
    text.textContent = message;
    const area = document.createElement("textarea");
    area.rows = 6;
    area.style.width = "100%";
    area.value = json;
    area.placeholder = "Backup JSON यहाँ पेस्ट करें";
    const button = (label, action) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "pill-btn";
      b.textContent = label;
      b.addEventListener("click", action);
      return b;
    };
    panel.append(text, area);
    if (json) {
      area.readOnly = true;
      panel.append(
        button("Download", () => {
          if (window.AndroidBridge?.saveFile) return window.AndroidBridge.saveFile(fileName, json);
          const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
          const a = document.createElement("a");
          a.href = url;
          a.download = fileName;
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 10000);
        }),
        button("Copy", async () => {
          try { await navigator.clipboard.writeText(json); text.textContent = message + "\n✓ Copied"; }
          catch { area.select(); document.execCommand("copy"); }
        })
      );
    } else {
      panel.append(button("Import pasted JSON", () => restoreBackup(area.value)));
    }
    panel.append(button("Close", () => panel.remove()));
    document.getElementById("exportBackupBtn").closest(".seg-row").after(panel);
    panel.scrollIntoView({ block: "nearest" });
  }

  function restoreBackup(raw) {
    try {
      const data = JSON.parse(raw);
      if (!data || !["tests", "attempts", "mistakes", "mergedNotes", "blueprints", "prefs"].some((k) => Array.isArray(data[k]))) throw new Error("Not a backup");
      storage.importBackup(data, { restore: true });
      const prefs = Array.isArray(data.prefs) ? data.prefs.find((p) => p?.id === "prefs") : null;
      if (prefs?.theme) applyTheme(prefs.theme);
      if (prefs?.lang) applyLang(prefs.lang);
      if (prefs?.exam) applyExam(prefs.exam);
      if (prefs?.mode) applyMode(prefs.mode);
      if (prefs?.packSize) applyPackSize(prefs.packSize);
      if (prefs?.examLang) {
        examLang.value = normalizeExamLanguage(prefs.examLang);
        cache.set("pariksha_exam_lang", examLang.value);
      }
      customTests = (storage.getTests() || []).map((t) => ({ ...t, questions: sanitizeQuestions(t.questions) }));
      renderCustomTests();
      renderProgressTab();
      showBackupPanel("✓ Import पूरा हुआ / Imported");
    } catch (err) {
      console.warn("Backup import failed:", err);
      showBackupPanel(tr("Backup file could not be read. / बैकअप फ़ाइल पढ़ी नहीं जा सकी।", lang));
    }
  }

  function showGenReport(text) {
    let box = document.getElementById("genReport");
    if (!box) {
      if (!genTestBtn) return;
      box = document.createElement("div");
      box.id = "genReport";
      box.className = "conflict-card";
      box.setAttribute("role", "alert");
      box.style.whiteSpace = "pre-line";
      genTestBtn.after(box);
    }
    box.textContent = text;
    box.classList.toggle("hidden", !text);
    if (text) box.scrollIntoView({ block: "nearest" });
  }

  function renderPdfList() {
    if (!pdfBox) return;
    pdfBox.setAttribute("aria-busy", String(pdfOperationInProgress));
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
              <span class="badge-teal pdf-range-btn" ${pdfOperationInProgress ? 'aria-disabled="true" style="pointer-events:none;opacity:.6"' : ""}>${escapeHtml(p.range)}</span>
              <small class="mode-sub" style="display:block;margin-top:4px">${escapeHtml(status)}</small>
              ${p.diagnostics?.ocrFailedPages?.length ? `<small class="mode-sub" style="display:block;margin-top:3px;color:#b7791f">OCR जाँच बाकी: पेज ${escapeHtml(p.diagnostics.ocrFailedPages.join(", "))}</small>` : ""}
              ${(p.chapters || []).length > 1 ? `<div class="chapter-picker" style="margin-top:8px"><small class="mode-sub">अध्याय चुनें (कुछ नहीं चुनेंगे तो पूरी PDF से प्रश्न बनेंगे)</small><div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px">${[["all","Select All"],["none","Clear"],["top","Top 5 (बड़े अध्याय)"]].map(([k,t]) => `<button type="button" class="pill-btn chapter-preset" data-preset="${k}" ${pdfOperationInProgress ? "disabled" : ""}>${t}</button>`).join("")}</div><div style="max-height:260px;overflow-y:auto">${p.chapters.map(ch => { const key = String(p.id) + ":" + String(ch.id); return `<label style="display:flex;gap:7px;align-items:flex-start;margin-top:6px;font-size:13px"><input type="checkbox" class="chapter-select" data-chapter-id="${escapeHtml(key)}" ${selectedChapterIds.includes(key) ? "checked" : ""} ${pdfOperationInProgress ? "disabled" : ""}><span>${escapeHtml(ch.title)} <small class="mode-sub">(पेज ${escapeHtml(ch.startPage)}–${escapeHtml(ch.endPage)})${(({ total, skipped, weak }) => (skipped ? ` • ⚠ ${skipped}/${total} पेज छोड़े जाएँगे` : "") + (weak ? ` • ${weak} कमज़ोर पेज` : ""))(getChapterSkipInfo(ch, p.extractedPages || [], p.pageQuality || []))}</small></span></label>`; }).join("")}</div></div>` : ""}
            </div>
            <span class="pdf-remove-btn" ${pdfOperationInProgress ? 'aria-disabled="true"' : ""} style="cursor:pointer;padding:4px 8px;${pdfOperationInProgress ? "pointer-events:none;opacity:.6" : ""}">✕</span>
          </div>`;
      })
      .join("");

    pdfBox.innerHTML = `
      <div class="pdf-head"><span>${escapeHtml(label)}</span><span>${pdfs.length} / ${MAX_PDFS}</span></div>
      ${itemsHtml || `<p class="mode-sub" style="margin-bottom:10px">रिफ्रेश के बाद PDF हट जाती है — कृपया PDF दोबारा अपलोड करें।</p>`}
      <button class="pill-btn" id="addPdfBtn" style="width:100%;border-radius:12px" type="button" ${
        pdfs.length >= MAX_PDFS || pdfOperationInProgress ? "disabled" : ""
      }>${pdfs.length >= MAX_PDFS ? "Limit Reached (3/3)" : escapeHtml(addLabel)}</button>
      <input id="pdfFileInput" type="file" accept=".pdf,.txt,.md,.csv,.json,.log,application/pdf,text/plain" class="hidden" />
      <small id="pdfProgressText" class="mode-sub" style="display:block;margin-top:8px" aria-live="polite"></small>
    `;

    pdfBox.querySelectorAll(".chapter-select").forEach((checkbox) => {
      checkbox.addEventListener("change", () => {
        const id = checkbox.dataset.chapterId;
        selectedChapterIds = checkbox.checked
          ? [...new Set([...selectedChapterIds, id])]
          : selectedChapterIds.filter((value) => value !== id);
        cache.saveState({ selectedChapterIds });
      });
    });

    pdfBox.querySelectorAll(".chapter-preset").forEach((button) => {
      button.addEventListener("click", () => {
        const id = String(button.closest(".pdf-item").dataset.id);
        const pdf = pdfs.find((p) => String(p.id) === id);
        if (!pdf) return;
        const size = (ch) => ch.endPage - ch.startPage;
        const chosen = button.dataset.preset === "all" ? pdf.chapters
          : button.dataset.preset === "top" ? [...pdf.chapters].sort((a, b) => size(b) - size(a)).slice(0, 5) : [];
        selectedChapterIds = [
          ...selectedChapterIds.filter((value) => !value.startsWith(id + ":")),
          ...chosen.map((ch) => id + ":" + ch.id)
        ];
        cache.saveState({ selectedChapterIds });
        renderPdfList();
      });
    });

    const input = document.getElementById("pdfFileInput");
    document.getElementById("addPdfBtn")?.addEventListener("click", () => input?.click());
    input?.addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if (!file || pdfOperationInProgress) return;
      pdfOperationInProgress = true;
      renderPdfList();
      const addButton = document.getElementById("addPdfBtn");
      const progressText = document.getElementById("pdfProgressText");
      if (addButton) addButton.disabled = true;
      if (progressText) progressText.textContent = "PDF पढ़ी जा रही है…";
      try {
        const res = await addPdfFile(pdfs, file, {
          onProgress: (progress) => {
            if (!progressText) return;
            progressText.textContent = progress.stage === "ocr"
              ? "OCR: पेज " + progress.current + "/" + progress.total + " पढ़े जा रहे हैं…"
              : "PDF: पेज " + progress.current + "/" + progress.total + " पढ़े जा रहे हैं…";
          }
        });
        if (res.ok) {
          pdfs = res.pdfs;
          cache.saveState({ pdfs: sanitizePdfs(pdfs) });
          renderPdfList();
          renderNotesSummary();
        } else {
          window.alert(res.reason === "limit" ? "अधिकतम 3 PDF जोड़ी जा सकती हैं।" : res.reason === "unsupported" ? "यह फ़ाइल फ़ॉर्मेट समर्थित नहीं है। PDF या टेक्स्ट फ़ाइल अपलोड करें।" : "PDF अपलोड नहीं हो सकी।");
        }
      } catch (error) {
        window.alert("PDF पढ़ने में समस्या आई: " + String(error?.message || error));
      } finally {
        if (addButton?.isConnected) addButton.disabled = false;
        if (progressText?.isConnected) progressText.textContent = "";
        input.value = "";
        pdfOperationInProgress = false;
        renderPdfList();
      }
    });

    pdfBox.querySelectorAll(".pdf-remove-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (pdfOperationInProgress) return;
        const id = btn.closest(".pdf-item")?.dataset.id;
        pdfs = removePdfById(pdfs, id);
        selectedChapterIds = selectedChapterIds.filter((value) => !value.startsWith(String(id) + ":"));
        cache.saveState({ pdfs: sanitizePdfs(pdfs), selectedChapterIds });
        renderPdfList();
        renderNotesSummary();
      });
    });

    pdfBox.querySelectorAll(".pdf-range-btn").forEach((badge) => {
      badge.addEventListener("click", async () => {
        if (pdfOperationInProgress) return;
        const id = badge.closest(".pdf-item")?.dataset.id;
        const cur = pdfs.find((p) => p.id === id);
        const nextRange = window.prompt("Page range (e.g. Pages 1–20):", cur?.range || "");
        if (!nextRange || pdfOperationInProgress) return;
        pdfOperationInProgress = true;
        renderPdfList();
        const progressText = document.getElementById("pdfProgressText");
        if (progressText) progressText.textContent = "PDF पेज दोबारा पढ़े जा रहे हैं…";
        try {
          pdfs = await updatePdfRange(pdfs, id, nextRange, {
            onProgress: (progress) => {
              if (!progressText) return;
              progressText.textContent = progress.stage === "ocr"
                ? "OCR: पेज " + progress.current + "/" + progress.total + " पढ़े जा रहे हैं…"
                : "PDF: पेज " + progress.current + "/" + progress.total + " पढ़े जा रहे हैं…";
            }
          });
          selectedChapterIds = selectedChapterIds.filter((value) => !value.startsWith(String(id) + ":"));
          cache.saveState({ pdfs: sanitizePdfs(pdfs), selectedChapterIds });
          renderPdfList();
          renderNotesSummary();
        } catch (error) {
          console.error("PDF range update failed:", error);
          window.alert("PDF पेज दोबारा पढ़ने में समस्या आई: " + String(error?.message || error));
        } finally {
          if (progressText?.isConnected) progressText.textContent = "";
          pdfOperationInProgress = false;
          renderPdfList();
        }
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
    const thresholdLabel = formatSlowThreshold(session.slowThresholdSec);
    const flagSuffix = qSec >= (session.slowThresholdSec || 90) ? ` (${thresholdLabel})` : "";
    const qSmall = document.getElementById("questionTimerText");
    if (qSmall) qSmall.textContent = `This Q: ${mm}:${ss}${flagSuffix}`;
  }

  function renderPlayerQuestion() {
    const player = document.getElementById("playerView");
    if (!player || !session?.questions?.length) return;
    const q = session.questions[session.index] || session.questions[0];
    const opts = Array.isArray(q.options) ? [...q.options].sort((a, b) => String(a.key).localeCompare(String(b.key))) : [];

    const profile = getExamProfile(exam);
    const baseCorrect = Number(session.marking?.correct ?? profile.marking?.correct ?? 1);
    const baseWrong = Number(session.marking?.wrong ?? profile.marking?.wrong ?? -0.25);
    const questionCorrect = Number(q.marking?.correct);
    const questionWrong = Number(q.marking?.wrong);
    const shownCorrect = Number.isFinite(questionCorrect) && questionCorrect > 0 && questionCorrect <= 100 ? questionCorrect : baseCorrect;
    const shownWrong = Number.isFinite(questionWrong) && questionWrong <= 0 && questionWrong >= -100 ? questionWrong : baseWrong;
    const markingBadge = document.getElementById("markingBadge");
    if (markingBadge) {
      markingBadge.textContent = formatMark(shownCorrect) + " / " + formatMark(shownWrong);
    }

    const slowBadge = Number(session.questionSec || 0) >= Number(session.slowThresholdSec || 90) ? " • " + formatSlowThreshold(session.slowThresholdSec) : "";
    const isMarked = Boolean(session.markedForReview?.[q.id]);
    const topStrong = player.querySelector(".topbar strong");
    if (topStrong) {
      topStrong.textContent = (q.number || `Q.${session.index + 1}/${session.questions.length}`) + (isMarked ? " • Rev" : "") + slowBadge;
    }

    const qTitle = player.querySelector(".mode-card .mode-title");
    if (qTitle) {
      qTitle.innerHTML = formatBilingualHtml(q.question, formatQuestionText);
    }

    const picked = session.answers?.[q.id];
    const cards = [...player.querySelectorAll(".opt-card")];
    while (cards.length && opts.length && cards.length < opts.length) {
      const extra = cards[cards.length - 1].cloneNode(true);
      cards[cards.length - 1].after(extra);
      cards.push(extra);
    }
    cards.forEach((card, i) => {
      const opt = opts[i];
      card.classList.toggle("hidden", !opt);
      if (!opt) return;
      card.classList.toggle("selected", picked === opt.key);
      card.innerHTML = `<span class="opt-letter">${escapeHtml(opt.key)}</span> ${formatBilingualHtml(opt.text)}`;
    });

    const markBtn = document.getElementById("markReviewBtn");
    if (markBtn) {
      markBtn.classList.toggle("is-active", isMarked);
      markBtn.textContent = isMarked ? "Marked ✓" : "Mark for Review & Next";
    }

    const prevBtn = document.getElementById("prevQuestionBtn");
    if (prevBtn) prevBtn.disabled = session.index <= 0;

    const saveNextBtn = document.getElementById("saveNextBtn");
    if (saveNextBtn) {
      saveNextBtn.textContent = session.index >= session.questions.length - 1 ? "Submit Exam" : "Save & Next";
    }

    player.scrollTop = 0;
    updateTimerUi();
    renderPalette();
  }

  async function finalizeAndSubmitSession(reason = "manual") {
    if (!session || isSubmitting) return;
    isSubmitting = true;
    document.getElementById("submitDialog")?.classList.add("hidden");
    stopPlayerTimer();
    const analytics = buildAttemptAnalytics(session);
    const questionReview = buildQuestionReview(session, session.slowThresholdSec || 90);
    const testObj = customTests.find((t) => t.id === session.activeTestId);
    const title = testObj?.title || `${exam} Practice`;
    const attemptId = `att_${Date.now()}`;

    storage.saveAttemptRecord({
      id: attemptId,
      testId: session.activeTestId || "",
      title,
      exam,
      mode: session.mode,
      submitReason: reason,
      ...analytics,
      questionReview
    });
    storage.upsertMistakesFromSession(session, analytics, { exam });

    selectedAttemptId = attemptId;
    activeReviewFilter = "mistakes";

    customTests = customTests.map((t) =>
      t.id === session.activeTestId ? { ...t, status: lang === "en"
          ? `Score: ${analytics.score}/${analytics.maxScore ?? analytics.totalQuestions} · Accuracy: ${analytics.accuracy}%`
          : `स्कोर: ${analytics.score}/${analytics.maxScore ?? analytics.totalQuestions} · सटीकता: ${analytics.accuracy}%` } : t
    );
    storage.saveTests(customTests);
    renderCustomTests();
    renderProgressTab();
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
    const t = I18N[lang] || I18N.hi;
    const formatCounts = t.submitCounts || t.ask;
    document.getElementById("submitCounts").textContent = formatCounts(done, total - done, marked);
    document.getElementById("submitCancel").textContent = t.submitCancel || t.back;
    document.getElementById("submitOk").textContent = t.submitOk || t.submit;
    document.getElementById("submitCancel").onclick = () => dialog.classList.add("hidden");
    document.getElementById("submitOk").onclick = () => finalizeAndSubmitSession("manual");
    dialog.classList.remove("hidden");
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

  let generating = false;
  async function startTestFlow() {
    if (generating) return;
    generating = true;
    const mockBtn = document.getElementById("createMockBtn");
    if (mockBtn) mockBtn.disabled = true;
    try {
      await runTestFlow();
    } catch (error) {
      console.error("Test flow failed:", error);
      showGenReport("सवाल जनरेट नहीं हो सके: " + String(error?.message || error));
    } finally {
      generating = false;
      if (mockBtn) mockBtn.disabled = false;
      if (genTestBtn) {
        genTestBtn.disabled = false;
        genTestBtn.textContent = I18N[lang]?.genTest || "Generate Test";
      }
    }
  }

  async function runTestFlow() {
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
    let res;
    try {
      res = await generateMockQuestions({
        exam, mode, count: targetCount, pdfs, apiKey,
        examLang: document.getElementById("examLang")?.value,
        selectedChapterIds,
        onProgress: (progress) => {
          if (!genTestBtn) return;
          genTestBtn.textContent = progress.stage === "quality-review"
            ? "Reviewing " + progress.current + "/" + progress.total
            : "AI Batch " + progress.current + "/" + progress.total;
        }
      });
    } catch (error) {
      console.error("Mock generation failed:", error);
      window.alert(tr("सवाल जनरेट नहीं हो सके। कृपया दोबारा प्रयास करें।", lang));
      return;
    } finally {
      if (genTestBtn) {
        genTestBtn.disabled = false;
        genTestBtn.textContent = I18N[lang]?.genTest || "Generate Test";
      }
    }
    if (!res.ok) {
      showGenReport(res.message || "सवाल जनरेट नहीं हो सके।");
      return;
    }
    showGenReport("");

    const cleanedQuestions = sanitizeQuestions(res.questions);
    const newTest = {
      id: `test_${Date.now()}`,
      title: `${exam} ${packSize === "mock" ? "full mock" : "chapter test"}`,
      totalLabel: `${cleanedQuestions.length} Q`,
      status: res.mockCapped ? `Capped at ${cleanedQuestions.length} Q` : "Generated from PDF",
      questions: cleanedQuestions
    };
    customTests = [newTest, ...customTests].slice(0, 8);
    storage.saveTests(customTests);
    renderCustomTests();
    syncCloudNow();

    openPreExamInstructions({
      questions: cleanedQuestions,
      testId: newTest.id,
      packSize,
      notice: res.notice || ""
    });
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

  document.getElementById("smartMergeBtn")?.addEventListener("click", () => {
    renderNotesSummary();
    router.goTo("notes");
  });
  genTestBtn?.addEventListener("click", startTestFlow);
  document.getElementById("createMockBtn")?.addEventListener("click", startTestFlow);

  document.getElementById("importBackupInput").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (file) restoreBackup(await file.text().catch(() => ""));
    e.target.value = "";
  });
  document.getElementById("exportBackupBtn")?.addEventListener("click", async () => {
    const data = await storage.exportBackup({
      prefs: { lang, theme, exam, mode, packSize, examLang: examLang.value },
      mergedNotes: mergeExtractedPages(pdfs).merged
    });
    const summary = Object.entries(data.counts).map(([k, n]) => `${k}: ${n}`).join("\n");
    const empty = ["tests", "attempts", "mistakes", "mergedNotes"].filter((k) => !data.counts[k]);
    const warning = empty.length ? `\n⚠ खाली / Empty: ${empty.join(", ")}` : "";
    showBackupPanel(`Backup\n${summary}${warning}`, JSON.stringify(data, null, 2), `pariksha-backup-${Date.now()}.json`);
  });

  document.getElementById("resetDataBtn")?.addEventListener("click", () => {
    if (!window.confirm(tr("Delete attempts, mistakes and custom tests here and in the synced cloud copy? This cannot be undone without a backup.", lang))) return;
    localStorage.removeItem("pariksha_attempts_v1");
    localStorage.removeItem("pariksha_mistakes_v1");
    localStorage.removeItem("pariksha_app_state_v1");
    customTests = [];
    selectedAttemptId = null;
    storage.clearAll().then(syncCloudNow);
    pdfs = createInitialPdfState();
    renderPdfList();
    renderNotesSummary();
    renderCustomTests();
    renderProgressTab();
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
  clearKeyBtn?.addEventListener("click", () => {
    try { cache.setByokKey(""); } catch {}
    try {
      localStorage.removeItem("pariksha_byok_key_v1");
      localStorage.removeItem("pariksha_gemini_key_v1");
    } catch {}
    if (apiKeyInput) apiKeyInput.value = "";
    if (saveKeyBtn) saveKeyBtn.textContent = "Save Key";
  });
  if (apiKeyInput && cache.getByokKey()) apiKeyInput.value = cache.getByokKey();

  const cfgInput = document.getElementById("firebaseConfigInput");
  if (cfgInput && fb?.getFirebaseConfig?.()) {
    cfgInput.value = JSON.stringify(fb.getFirebaseConfig(), null, 2);
  }
  document.getElementById("openAuthBtn")?.addEventListener("click", () => {
    updateAuthUi(currentUser);
    authSheet?.classList.add("open");
  });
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
      window.alert(tr("Firebase config saved. The app will now reload to activate Firebase. Log in / sign up after reload. / Firebase config सेव हो गया। Firebase सक्रिय करने के लिए ऐप रीफ़्रेश होगा। रीफ़्रेश के बाद Login / Sign Up करें।", lang));
      window.location.reload();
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
      authSheet?.classList.remove("open");
    } catch (err) {
      window.alert(tr(formatAuthError(err), lang));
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
      window.alert(tr(formatAuthError(err), lang));
    }
  });

  document.getElementById("forgotPasswordBtn")?.addEventListener("click", async () => {
    const email = document.getElementById("authEmailInput")?.value?.trim() || "";
    await triggerPasswordReset(email, (msg) => {
      if (authStatusText) authStatusText.textContent = msg;
      else window.alert(msg);
    });
  });

  document.getElementById("googleLoginBtn")?.addEventListener("click", async () => {
    if (!fb?.loginWithGoogle) return window.alert(tr("Google login अभी सक्षम नहीं है। Email/Password इस्तेमाल करें।", lang));
    try {
      const user = await fb.loginWithGoogle();
      updateAuthUi(user);
      authSheet?.classList.remove("open");
    } catch (err) {
      window.alert(tr(formatAuthError(err), lang));
    }
  });

  document.getElementById("logoutBtn")?.addEventListener("click", async () => {
    if (fb?.logoutUser) await fb.logoutUser();
    cache.set("pariksha_guest_mode", false);
    updateAuthUi(null);
    authSheet?.classList.remove("open");
  });

  if (fb?.watchAuthState) {
    fb.watchAuthState(async (user) => {
      updateAuthUi(user);
      const target = user?.uid || "guest";
      if (target !== storage.getScope()) {
        if (session) return;
        const adoptGuest = Boolean(user) && storage.getScope() === "guest" && storage.hasRecords() &&
          window.confirm(lang === "en"
            ? "Move the tests and history saved on this device into this account?"
            : "इस डिवाइस के टेस्ट और हिस्ट्री इस खाते में डालें?");
        await storage.switchScope(target, { adoptGuest });
        window.location.reload();
        return;
      }
      if (!user || isGuestSession()) return;
      try {
        const cloud = await fb.pullCloudSnapshot(user.uid);
        storage.importBackup(cloud);
        customTests = (storage.getTests() || []).map((t) => ({
          ...t,
          questions: sanitizeQuestions(t.questions)
        }));
        const prefs = cloud?.prefs;
        if (prefs?.exam) applyExam(prefs.exam);
        if (prefs?.examLang) {
          examLang.value = normalizeExamLanguage(prefs.examLang);
          cache.set("pariksha_exam_lang", examLang.value);
        }
        renderCustomTests();
        renderProgressTab();
        await syncCloudNow();
      } catch (err) {
        console.warn("Cloud pull failed:", err);
      }
    });
  } else {
    updateAuthUi(null);
  }

  if (!getOtpEndpoint() && typeof window.__PARIKSHA_OTP_ENDPOINT__ === "string") {
    setOtpEndpoint(window.__PARIKSHA_OTP_ENDPOINT__);
  }

  applyTheme(theme);
  applyLang(lang);
  applyExam(exam);
  applyMode(mode);
  applyPackSize(packSize);
  updateAuthUi(currentUser);
  renderPdfList();
  renderNotesSummary();
  renderCustomTests();
  renderProgressTab();
  router.goTo(saved.activeTab || "home");
}

document.addEventListener("DOMContentLoaded", () => {
  initApp().catch((err) => {
    console.error("App init failed:", err);
  });
});
