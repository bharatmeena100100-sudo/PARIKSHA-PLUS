export const I18N = {
  hi: {
    appTitle: "Pariksha AI",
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
    navProgress: "Progress",
    submitExam: "Submit Exam",
    markReview: "Mark for Review & Next",
    clearResp: "Clear Response",
    prevQ: "Previous",
    saveNext: "Save & Next",
    paletteTitle: "Questions",
    slowFlag: "90s+ Slow Flag",
    weakestTopicCta: "Practice Weakest Topic",
    historyTitle: "Attempt History",
    mistakesTitle: "Mistake Notebook",
    noAttempts: "अभी कोई टेस्ट अटेम्प्ट नहीं हुआ है।",
    noMistakes: "कोई पेंडिंग मिस्टेक नहीं है।",
    submitDialogTitle: "परीक्षा सबमिट करें?",
    submitCounts: (done, left, marked) => `उत्तर दिए गए: ${done} • शेष: ${left} • रिव्यू के लिए चिह्नित: ${marked}`,
    submitCancel: "वापस जाएं",
    submitOk: "अभी सबमिट करें",
    ask: (done, left, marked) => `उत्तर दिए गए: ${done} • शेष: ${left} • रिव्यू: ${marked}`,
    back: "वापस जाएं",
    submit: "सबमिट करें",
    unverified: "अनौपचारिक पैटर्न — आधिकारिक नोटिफिकेशन से मिलान करें।",
    blank: "खाली छोड़ने पर दंड",
    notAttempted: "प्रयास नहीं किया (E)",
    notAttemptedToggle: "E विकल्प जोड़ें (प्रयास नहीं किया)"
  },
  en: {
    appTitle: "Pariksha AI",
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
    navProgress: "Progress",
    submitExam: "Submit Exam",
    markReview: "Mark for Review & Next",
    clearResp: "Clear Response",
    prevQ: "Previous",
    saveNext: "Save & Next",
    paletteTitle: "Questions",
    slowFlag: "90s+ Slow Flag",
    weakestTopicCta: "Practice Weakest Topic",
    historyTitle: "Attempt History",
    mistakesTitle: "Mistake Notebook",
    noAttempts: "No test attempts saved yet.",
    noMistakes: "No pending mistakes.",
    submitDialogTitle: "Submit Exam?",
    submitCounts: (done, left, marked) => `Answered: ${done} • Remaining: ${left} • Marked: ${marked}`,
    submitCancel: "Go Back",
    submitOk: "Submit Now",
    ask: (done, left, marked) => `Answered: ${done} • Remaining: ${left} • Marked: ${marked}`,
    back: "Go Back",
    submit: "Submit",
    unverified: "Unofficial pattern — verify against the official notification.",
    blank: "Blank penalty",
    notAttempted: "Not Attempted (E)",
    notAttemptedToggle: "Add E option (Not Attempted)"
  }
};

export function t(key, lang = "hi") {
  const dict = I18N[lang] || I18N.hi;
  return dict[key] ?? I18N.hi[key] ?? key;
}

const listeners = new Set();
let currentLang = "hi";
export const tr = (s, lang = currentLang) =>
  typeof s === "string" && s.includes(" / ") ? s.split(" / ")[lang === "en" ? 0 : 1] : s;
export function watchTranslations(cb) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}
export function setActiveTranslationLang(lang) {
  currentLang = lang === "en" ? "en" : "hi";
  listeners.forEach((cb) => cb(currentLang));
}
