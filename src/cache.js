const STORAGE_KEYS = {
  state: "pariksha_app_state_v1",
  attempts: "pariksha_attempts_v1",
  mistakes: "pariksha_mistakes_v1",
  tests: "pariksha_tests_v1",
  lang: "pariksha_lang_v1",
  theme: "pariksha_theme_v1",
  exam: "pariksha_exam_v1",
  byokKey: "pariksha_byok_key_v1"
};

function safeReadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function safeWriteJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function safeReadString(key, fallback = "") {
  try {
    const raw = localStorage.getItem(key);
    return raw && String(raw).trim() ? String(raw).trim() : fallback;
  } catch {
    return fallback;
  }
}

function safeWriteString(key, value) {
  try {
    localStorage.setItem(key, String(value ?? ""));
    return true;
  } catch {
    return false;
  }
}

export function getState() {
  const s = safeReadJson(STORAGE_KEYS.state, null);
  return s && typeof s === "object" ? s : {};
}

export function saveState(partialOrFull) {
  const current = getState();
  const next =
    partialOrFull && typeof partialOrFull === "object"
      ? { ...current, ...partialOrFull }
      : current;
  safeWriteJson(STORAGE_KEYS.state, next);
  return next;
}

export function clearState() {
  try {
    localStorage.removeItem(STORAGE_KEYS.state);
    return true;
  } catch {
    return false;
  }
}

export function getLang() {
  const state = getState();
  const raw = safeReadString(STORAGE_KEYS.lang, state.lang || "hi").toLowerCase();
  return raw === "en" ? "en" : "hi";
}

export function setLang(lang) {
  const normalized = String(lang || "").toLowerCase() === "en" ? "en" : "hi";
  safeWriteString(STORAGE_KEYS.lang, normalized);
  saveState({ lang: normalized });
  return normalized;
}

export function getTheme() {
  const state = getState();
  const raw = safeReadString(STORAGE_KEYS.theme, state.theme || "light").toLowerCase();
  return raw === "dark" ? "dark" : "light";
}

export function setTheme(theme) {
  const normalized = String(theme || "").toLowerCase() === "dark" ? "dark" : "light";
  safeWriteString(STORAGE_KEYS.theme, normalized);
  saveState({ theme: normalized });
  return normalized;
}

export function getExam() {
  const state = getState();
  return safeReadString(STORAGE_KEYS.exam, state.exam || "RRB JE CBT-2");
}

export function setExam(exam) {
  const normalized = String(exam || "RRB JE CBT-2").trim() || "RRB JE CBT-2";
  safeWriteString(STORAGE_KEYS.exam, normalized);
  saveState({ exam: normalized });
  return normalized;
}

export function getByokKey() {
  return safeReadString(STORAGE_KEYS.byokKey, "");
}

export function setByokKey(key) {
  const clean = String(key || "").trim();
  if (!clean) {
    try {
      localStorage.removeItem(STORAGE_KEYS.byokKey);
    } catch {
      // ignore
    }
    return "";
  }
  safeWriteString(STORAGE_KEYS.byokKey, clean);
  return clean;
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

export function clearMistakeEntry(questionId) {
  const next = getMistakeNotebook().filter((item) => item.id !== questionId);
  safeWriteJson(STORAGE_KEYS.mistakes, next);
  return next;
}

export function exportAppBackup() {
  return {
    exportedAt: new Date().toISOString(),
    state: getState(),
    lang: getLang(),
    theme: getTheme(),
    exam: getExam(),
    attempts: getAttemptsHistory(),
    mistakes: getMistakeNotebook()
  };
}

export const cache = {
  get(key, fallback = null) {
    return safeReadJson(key, fallback);
  },
  set(key, value) {
    return safeWriteJson(key, value);
  },
  remove(key) {
    try {
      localStorage.removeItem(key);
      return true;
    } catch {
      return false;
    }
  },
  getState,
  saveState,
  clearState,
  getLang,
  setLang,
  getTheme,
  setTheme,
  getExam,
  setExam,
  getByokKey,
  setByokKey,
  getAttemptsHistory,
  saveAttemptRecord,
  getMistakeNotebook,
  upsertMistakesFromSession,
  clearMistakeEntry,
  exportAppBackup
};
