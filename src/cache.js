const KEYS = {
  theme: "pariksha_theme",
  lang: "pariksha_lang",
  exam: "pariksha_exam",
  byok: "pariksha_byok_key",
  state: "pariksha_app_state"
};

export const cache = {
  getTheme: () => localStorage.getItem(KEYS.theme) || "light",
  setTheme: (theme) => localStorage.setItem(KEYS.theme, theme),

  getLang: () => localStorage.getItem(KEYS.lang) || "en",
  setLang: (lang) => localStorage.setItem(KEYS.lang, lang),

  getExam: () => localStorage.getItem(KEYS.exam) || "RRB JE CBT-2",
  setExam: (exam) => localStorage.setItem(KEYS.exam, exam),

  getByokKey: () => localStorage.getItem(KEYS.byok) || "",
  setByokKey: (key) => localStorage.setItem(KEYS.byok, key.trim()),

  getState: () => {
    try {
      return JSON.parse(localStorage.getItem(KEYS.state) || "{}");
    } catch {
      return {};
    }
  },
  saveState: (partial) => {
    const next = { ...cache.getState(), ...partial };
    localStorage.setItem(KEYS.state, JSON.stringify(next));
    return next;
  }
};

