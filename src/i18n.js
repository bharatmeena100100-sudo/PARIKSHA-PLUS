const base = {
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
},
  shared = {
  en: {
    brand: "TestAI",
    tabs: { home: "Home", notes: "Notes", tests: "Tests", progress: "Progress" },
    markReview: "Mark for Review",
    clearResponse: "Clear Response",
    saveNext: "Save & Next",
    submitTest: "Submit Test",
    slowFlag: "90s+ Slow Flag",
    weakestTopicCta: "Practise Weakest Topic",
    historyTitle: "Attempt History",
    mistakesTitle: "Mistake Notebook",
    byokSaved: "API Key Saved (Masked)"
  },
  hi: {
    brand: "TestAI",
    tabs: { home: "होम", notes: "नोट्स", tests: "टेस्ट", progress: "प्रोग्रेस" },
    markReview: "रिव्यू के लिए मार्क करें",
    clearResponse: "उत्तर हटाएँ",
    saveNext: "सेव और आगे",
    submitTest: "टेस्ट सबमिट करें",
    slowFlag: "90s+ धीमा फ़्लैग",
    weakestTopicCta: "कमज़ोर टॉपिक का अभ्यास करें",
    historyTitle: "अटेम्प्ट हिस्ट्री",
    mistakesTitle: "मिस्टेक नोटबुक",
    byokSaved: "API Key सेव है (मास्क्ड)"
  }
},
  extra = {
    en: { noAttempts: "No attempts saved yet.", noMistakes: "No pending mistakes.", back: "Go back", submit: "Submit test", ask: (d, l, m) => `Answered ${d}, unanswered ${l}, marked ${m}. Submit the test?`, unverified: "Unverified pattern: check the official notification.", blank: "Penalty per blank answer", notAttempted: "Not attempted", notAttemptedToggle: "Add a 5th \"Not attempted\" option" },
    hi: { noAttempts: "अभी कोई अटेम्प्ट सेव नहीं है।", noMistakes: "कोई पेंडिंग मिस्टेक नहीं है।", back: "वापस", submit: "सबमिट करें", ask: (d, l, m) => `उत्तर दिए ${d}, बाकी ${l}, मार्क ${m}. टेस्ट सबमिट करें?`, unverified: "पैटर्न सत्यापित नहीं है: आधिकारिक नोटिफिकेशन देखें।", blank: "हर खाली उत्तर पर कटौती", notAttempted: "प्रश्न का प्रयास नहीं", notAttemptedToggle: "5वाँ \"प्रयास नहीं\" विकल्प जोड़ें" }
  };

export const I18N = Object.fromEntries(["en", "hi"].map((l) => [l, { ...base[l], ...shared[l], ...extra[l] }]));

// Fixed strings: [English, Hindi, ...other spellings found in the page]
const PAIRS = [
  ["☾ Dark","☾ डार्क"],["Strict PDF MCQs","केवल PDF से MCQ"],["1 min/question countdown from your pages.","हर प्रश्न के लिए ~1 मिनट का काउंटडाउन।"],["Exam-Vibe / PYQ-Style","परीक्षा पैटर्न / PYQ शैली"],["Timed by exam blueprint & mock length.","एग्ज़ाम ब्लूप्रिंट और मॉक लंबाई के हिसाब से समय।"],["Source page on every question","हर प्रश्न पर स्रोत पेज"],["10–15 chapter","10–15 अध्याय"],["100–120 full mock","100–120 पूरा मॉक"],
  ["English","अंग्रेज़ी"],["Bilingual","द्विभाषी","Bilingual / द्विभाषी"],["Generate Test","टेस्ट बनाएँ"],["Generating...","बन रहा है..."],["Smart Merge (No Duplicates)","स्मार्ट मर्ज (बिना दोहराव)"],["Merged Notes","मर्ज किए गए नोट्स"],["Upload PDFs and run Smart Merge.","PDF अपलोड करें और Smart Merge चलाएँ।"],["All Facts","सभी तथ्य"],["Added from PDF B","PDF B से जोड़ा गया"],["⚠ Conflict Check","⚠ टकराव जाँच"],
  ["Import backup","बैकअप लाएँ","Import backup / बैकअप लाएँ"],["Export Backup","बैकअप निर्यात करें"],["Create 120-Q Mock","120 प्रश्नों का मॉक बनाएँ"],["Tests","टेस्ट"],["Tests you created and submitted","आपके बनाए और सबमिट किए गए टेस्ट"],["Progress","प्रगति"],["Home","होम"],["Notes","नोट्स"],["Cloud: Local only (Login to sync)","क्लाउड: केवल लोकल (सिंक के लिए लॉगिन करें)"],["Cloud Account / Login","क्लाउड खाता / लॉगिन"],["API Key (BYOK)","API कुंजी (BYOK)"],["Clear Local History","लोकल हिस्ट्री हटाएँ"],
  ["Question Palette","प्रश्न पैलेट"],["Questions","प्रश्न"],["Close","बंद करें"],["Mark for Review & Next","रिव्यू मार्क करें और आगे"],["Marked ✓","मार्क किया ✓"],["Clear Response","उत्तर हटाएँ"],["Source Snippet","स्रोत अंश"],["Hide Source Snippet","स्रोत अंश छिपाएँ"],["Previous","पिछला"],["Save & Next","सेव और आगे"],["Submit Exam","परीक्षा सबमिट करें"],["Exit Exam","परीक्षा छोड़ें"],["Exam Instructions","परीक्षा निर्देश"],["Begin Exam","परीक्षा शुरू करें"],
  ["I have read all instructions. The countdown runs once the exam starts.","मैंने सभी निर्देश पढ़ लिए हैं। समय शुरू होने के बाद काउंटडाउन अपने-आप चलेगा।"],["Paste your Gemini API key. It is saved only in your browser.","Gemini API key पेस्ट करें। यह सिर्फ़ आपके ब्राउज़र में सेव रहती है।"],["🔒 Saved locally in your browser only","🔒 केवल आपके ब्राउज़र में सेव"],["Save Key","Key सेव करें"],["Key saved ✓","Key सेव हुई ✓"],["Firebase Cloud Login","Firebase क्लाउड लॉगिन"],["Signed out (Local mode)","साइन आउट (लोकल मोड)"],["Firebase module not found (Local mode)","Firebase मॉड्यूल नहीं मिला (लोकल मोड)"],["Login","लॉगिन"],["Sign Up","साइन अप"],["Continue with Google","Google से जारी रखें"],["Logout","लॉगआउट"],["Save Firebase Config","Firebase कॉन्फ़िग सेव करें"],
  ["Custom exam","अपनी परीक्षा","Custom exam / अपनी परीक्षा"],["Exam language","परीक्षा की भाषा"],["Paste Gemini API key","Gemini API key पेस्ट करें"],["Email","ईमेल"],["Password (min 6 chars)","पासवर्ड (कम से कम 6 अक्षर)"],["Firebase Web Config JSON (apiKey, authDomain, projectId...)","Firebase वेब कॉन्फ़िग JSON (apiKey, authDomain, projectId...)"],
  ["Duration","अवधि"],["Marking","अंकन"],["• Open the Question Palette with the ⋮ icon above (closed by default).","• ऊपर ⋮ आइकॉन से प्रश्न पैलेट खुलेगा (डिफ़ॉल्ट में बंद)।"],["• The exam submits automatically when time ends.","• समय समाप्त होने पर परीक्षा अपने-आप सबमिट होगी।"],
  ["No PDF data merged yet.","अभी कोई PDF डेटा मर्ज नहीं है।"],["No merged notes yet","अभी कोई मर्ज नोट्स नहीं"],["Upload PDF/Text from the Home tab.","Home टैब से PDF/Text अपलोड करें।"],["No tests yet. Upload a PDF and tap Generate Test.","अभी कोई टेस्ट नहीं बना है। PDF अपलोड करके Generate Test दबाएँ।"],["Start","शुरू करें"],["Accuracy","सटीकता"],["Mistakes","गलतियाँ"],["No attempts saved yet","अभी कोई अटेम्प्ट सेव नहीं है"],["Submit a test to see score bars and topic accuracy here.","टेस्ट सबमिट करने पर यहाँ लाइव स्कोर बार और टॉपिक एक्यूरेसी दिखेगी।"],["No topic data available.","टॉपिक डेटा उपलब्ध नहीं है।"],["Explanation:","व्याख्या:"],["Generated from PDF","PDF से बना"],
  ["Upload a PDF or text file first.","कृपया पहले PDF/Text फ़ाइल अपलोड करें।"],["Questions could not be generated.","सवाल जनरेट नहीं हो सके।"],["Please tick the instructions first.","कृपया पहले निर्देशों पर टिक करें।"],["Backup file could not be read.","बैकअप फ़ाइल पढ़ी नहीं जा सकी।","Backup file could not be read. / बैकअप फ़ाइल पढ़ी नहीं जा सकी।"],["Delete attempts, mistakes and custom tests here and in the synced cloud copy? This cannot be undone without a backup.","अटेम्प्ट, गलतियाँ और टेस्ट यहाँ और सिंक की गई क्लाउड कॉपी से हटाएँ? बैकअप के बिना वापसी नहीं होगी।"],
  ["Firebase file is missing.","Firebase फ़ाइल मौजूद नहीं है।","src/firebaseSync.js फ़ाइल मौजूद नहीं है।","src/firebaseSync.js मौजूद नहीं है।"],["The config needs apiKey and projectId.","Config में apiKey और projectId होना ज़रूरी है।"],["Firebase config saved. Now log in or sign up.","Firebase config सेव हो गया। अब Login/Sign Up करें।"],["Paste valid JSON.","Valid JSON पेस्ट करें।"],["Login failed","लॉगिन विफल"],["Sign up failed","साइन अप विफल"],["Google login failed","Google लॉगिन विफल"]
];
// Strings with a value inside
const RULES = [
  [/^(This Q|इस प्रश्न पर): /, "This Q: ", "इस प्रश्न पर: "], [/^(Recent Attempts|हाल के अटेम्प्ट) /, "Recent Attempts ", "हाल के अटेम्प्ट "],
  [/^(Score trend \(last|स्कोर रुझान \(पिछले) /, "Score trend (last ", "स्कोर रुझान (पिछले "], [/^(Latest|नवीनतम): /, "Latest: ", "नवीनतम: "],
  [/^(Weakest Topic|कमज़ोर टॉपिक): /, "Weakest Topic: ", "कमज़ोर टॉपिक: "], [/^(Source|स्रोत): /, "Source: ", "स्रोत: "],
  [/^(Score|स्कोर) (?=-?\d)/, "Score ", "स्कोर "], [/^(Questions|प्रश्न) (?=\()/, "Questions ", "प्रश्न "],
  [/^(Signed in|साइन इन): /, "Signed in: ", "साइन इन: "], [/^(Cloud Sync Active|क्लाउड सिंक चालू): /, "Cloud Sync Active: ", "क्लाउड सिंक चालू: "]
];
const LOOKUP = new Map(PAIRS.flatMap((p) => p.map((s) => [s, p])));
export function tr(text, lang) {
  const s = String(text);
  const core = s.replace(/\s+/g, " ").trim();
  const hit = LOOKUP.get(core);
  if (hit) return s.replace(s.trim(), () => hit[lang === "hi" ? 1 : 0]);
  const rule = RULES.find((r) => r[0].test(core));
  return rule ? core.replace(rule[0], rule[lang === "hi" ? 2 : 1]) : s;
}
export function watchTranslations(getLang) {
  const apply = () => {
    const lang = getLang();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const next = tr(n.nodeValue, lang);
      if (next !== n.nodeValue) n.nodeValue = next;
    }
    for (const el of document.querySelectorAll("[placeholder],[aria-label],[title]")) {
      for (const a of ["placeholder", "aria-label", "title"]) {
        const v = el.getAttribute(a);
        if (v && tr(v, lang) !== v) el.setAttribute(a, tr(v, lang));
      }
    }
  };
  new MutationObserver(apply).observe(document.body, { childList: true, subtree: true, characterData: true });
  apply();
}

