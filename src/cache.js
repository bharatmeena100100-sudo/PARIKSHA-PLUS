const STORAGE_KEYS = {
  state: "pariksha_app_state_v1",
  attempts: "pariksha_attempts_v1",
  mistakes: "pariksha_mistakes_v1",
  tests: "pariksha_tests_v1",
  lang: "pariksha_lang_v1",
  theme: "pariksha_theme_v1",
  exam: "pariksha_exam_v1",
  byokKey: "pariksha_gemini_api_key_v1",
  oldByokKey: "pariksha_byok_key_v1"
};

const UID_KEY = "pariksha_v2_uid";

function currentScope() {
  try {
    return localStorage.getItem(UID_KEY) || "guest";
  } catch {
    return "guest";
  }
}

function scopedByokKey(base = STORAGE_KEYS.byokKey) {
  const scope = currentScope();
  return scope === "guest" ? base : `${base}__${scope}`;
}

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
  const saved = safeReadString(scopedByokKey(), "");
  if (saved) return saved;
  // One-time move from the old name; the old entry is removed only after the new one is written.
  const oldName = scopedByokKey(STORAGE_KEYS.oldByokKey);
  const old = safeReadString(oldName, "");
  if (old && safeWriteString(scopedByokKey(), old)) {
    try { localStorage.removeItem(oldName); } catch {}
  }
  return old;
}

export function setByokKey(key) {
  const clean = String(key || "").trim();
  const targetKey = scopedByokKey();
  if (!clean) {
    try {
      localStorage.removeItem(targetKey);
      localStorage.removeItem(scopedByokKey(STORAGE_KEYS.oldByokKey));
    } catch {
      // ignore
    }
    return "";
  }
  safeWriteString(targetKey, clean);
  return clean;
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
  setByokKey
};
