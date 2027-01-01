import { isLegacyHindi, isSkippedPage } from "./pdfEngine.js";
import { buildBlueprintPromptContext, getBlueprint } from "./examBlueprint.js";

export const GEMINI_MODEL = "gemini-3.5-flash-lite";
export const DEFAULT_MODELS = ["gemini-3.5-flash-lite", "gemini-3.5-flash"];
const BLOCKED_MODEL = /^gemini-2\.5-flash/;
export const MODELS_STORAGE_KEY = "pariksha_gemini_models_v1";
const MAX_OUTPUT_TOKENS = 32768;

// Override without a code change: localStorage[MODELS_STORAGE_KEY] = "model-a,model-b"
export function getModelList() {
  let raw = "";
  try { raw = localStorage.getItem(MODELS_STORAGE_KEY) || ""; } catch {}
  const stored = raw.split(",").map(m => m.trim()).filter(Boolean);
  const list = [...new Set(stored.filter(m => /^gemini-[a-z0-9.-]+$/.test(m) && !BLOCKED_MODEL.test(m)))];
  if (stored.some(m => BLOCKED_MODEL.test(m))) {
    try {
      if (list.length) localStorage.setItem(MODELS_STORAGE_KEY, list.join(","));
      else localStorage.removeItem(MODELS_STORAGE_KEY);
    } catch {}
  }
  return list.length ? list.slice(0, 4) : DEFAULT_MODELS;
}
const META_QUESTION = /which page|page (no\.?|number)|table of contents|uploaded file|किस (पेज|पृष्ठ)/i;
const FRONT_MATTER_QUESTION = /\bsyllabus\b|\bcurricul\w*|\bbook index\b|\bwhich chapter\b|\bin the book\b|पाठ्यक्रम|अनुक्रमणिका|किस अध्याय/i;

function cleanKey(value) { return String(value || "").trim().replace(/^['"]|['"]$/g, "").replace(/\s+/g, ""); }
function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

function extractJsonArray(raw, { salvage = true } = {}) {
  const s = String(raw || "").replace(/^\uFEFF/, "").replace(/^\s*```(?:json)?\s*/i, "").replace(/\s*```\s*$/, "").trim();
  try { const v = JSON.parse(s); if (Array.isArray(v)) return v; if (Array.isArray(v.questions)) return v.questions; } catch {}
  const start = s.indexOf("[");
  if (start >= 0) {
    let depth = 0, quoted = false, escaped = false;
    for (let i = start; i < s.length; i++) {
      const c = s[i];
      if (quoted) { if (escaped) escaped = false; else if (c === "\\") escaped = true; else if (c === '"') quoted = false; continue; }
      if (c === '"') quoted = true;
      else if (c === "[") depth++;
      else if (c === "]" && --depth === 0) return JSON.parse(s.slice(start, i + 1));
    }
  }
  // Truncated response: keep every complete question object.
  const found = [];
  let depth = 0, quoted = false, escaped = false, from = -1;
  for (let i = start + 1; salvage && start >= 0 && i < s.length; i++) {
    const c = s[i];
    if (quoted) { if (escaped) escaped = false; else if (c === "\\") escaped = true; else if (c === '"') quoted = false; continue; }
    if (c === '"') quoted = true;
    else if (c === "{") { if (depth++ === 0) from = i; }
    else if (c === "}" && depth > 0 && --depth === 0) {
      try { found.push(JSON.parse(s.slice(from, i + 1))); } catch {}
    }
  }
  if (found.length) return found;
  throw new Error("Invalid JSON array");
}

function normalizeOptions(raw) {
  const keys = ["A", "B", "C", "D", "E"];
  if (!Array.isArray(raw) || (raw.length !== 4 && raw.length !== 5)) return null;
  const hasExplicitKeys = raw.every(item => item && typeof item === "object" && !Array.isArray(item) && item.key != null);
  // If the model supplies keys, preserve them: remapping shuffled keyed choices
  // by array position can silently mark the wrong answer as correct.
  if (!hasExplicitKeys && raw.some(item => item && typeof item === "object" && item.key != null)) return null;
  const options = raw.map((item, i) => ({
    key: hasExplicitKeys ? String(item.key).trim().toUpperCase() : keys[i],
    text: String(typeof item === "string" ? item : item?.text ?? item?.label ?? "").trim()
  }));
  if (!options.every(x => x.text)) return null;
  const expectedKeys = keys.slice(0, options.length);
  if (options.some(option => !expectedKeys.includes(option.key)) ||
      new Set(options.map(option => option.key)).size !== options.length ||
      expectedKeys.some(key => !options.some(option => option.key === key))) return null;
  // Repeated choices make a single-answer MCQ ambiguous even when its answer key is valid.
  const distinctTexts = new Set(options.map(option =>
    option.text.normalize("NFC").toLocaleLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "")
  ));
  return distinctTexts.size === options.length ? options : null;
}

function normalizeAnswer(raw, options, isIndex = false) {
  if (isIndex || typeof raw === "number") {
    // answer_index is explicitly zero-based and follows the supplied option
    // array, including when its visible letter keys are shuffled.
    if (raw == null || (typeof raw === "string" && !raw.trim())) return "";
    const index = Number(raw);
    if (!Number.isInteger(index) || index < 0 || index >= options.length) return "";
    return options[index]?.key || "";
  }
  const value = String(raw ?? "").trim().toUpperCase();
  if (["A", "B", "C", "D", "E"].includes(value) && options.some(o => o.key === value)) return value;
  const answerText = String(raw ?? "").trim().normalize("NFC").toLocaleLowerCase();
  const matches = options.filter(option =>
    option.text.normalize("NFC").trim().toLocaleLowerCase() === answerText
  );
  return matches.length === 1 ? matches[0].key : "";
}

function questionKey(value) {
  return String(value || "").toLocaleLowerCase().normalize("NFC")
    .replace(/[०-९]/g, digit => String("०१२३४५६७८९".indexOf(digit)))
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim().replace(/\s+/g, " ");
}

function isDuplicateQuestion(question, existing) {
  const key = questionKey(question);
  if (!key) return true;
  const tokens = new Set(key.split(" ").filter(token => token.length > 1));
  for (const item of existing) {
    const otherKey = questionKey(item.question);
    if (key === otherKey) return true;
    const otherTokens = new Set(otherKey.split(" ").filter(token => token.length > 1));
    if (!tokens.size || !otherTokens.size) continue;
    let common = 0;
    for (const token of tokens) if (otherTokens.has(token)) common += 1;
    const similarity = common / (tokens.size + otherTokens.size - common);
    if (similarity >= 0.92) return true;
  }
  return false;
}

function hasUnsupportedQuestionScript(value) {
  // Only Latin and Devanagari are supported in every output mode.
  for (const character of String(value || "")) {
    if (/\p{L}/u.test(character) &&
        !/[\p{Script=Latin}\p{Script=Devanagari}]/u.test(character)) return true;
  }
  return false;
}

function followsQuestionLanguage(value, examLang, allowLanguageNeutral = false) {
  const text = String(value || "");
  const hasLatin = /\p{Script=Latin}/u.test(text);
  const hasDevanagari = /\p{Script=Devanagari}/u.test(text);
  if (examLang === "en") return !hasDevanagari;
  if (examLang === "hi") return !hasLatin;
  if (examLang === "bi") {
    const mathematicalExpression = allowLanguageNeutral &&
      /[0-9०-९²³⁴⁵⁶⁷⁸⁹+−×÷=<>≤≥√∑∫^_]/u.test(text) &&
      !/[^\p{L}\p{N}\s.,%+\-−×÷=<>≤≥()[\]{}_√∑∫]/u.test(text);
    return (hasLatin && hasDevanagari) ||
      (allowLanguageNeutral && !hasLatin && !hasDevanagari) ||
      mathematicalExpression;
  }
  return true;
}

function normalizeQuestion(q, fallback = {}) {
  if (!q || typeof q.question !== "string" || !q.question.trim()) return null;
  if (META_QUESTION.test(q.question) || FRONT_MATTER_QUESTION.test(q.question)) return null;
  const options = normalizeOptions(q.options);
  if (!options) return null;
  const noteRef = q.note_ref && typeof q.note_ref === "object" ? q.note_ref : {};
  const rawSnippet = String(q.snippet || noteRef.snippet || "").trim().normalize("NFC");
  const snippet = isLegacyHindi(rawSnippet) ? "" : rawSnippet;
  const explanation = String(q.explanation || (
    normalizeExamLanguage(fallback.examLang) === "hi" ? "दिए गए अध्ययन स्रोत के आधार पर स्पष्टीकरण।" :
    normalizeExamLanguage(fallback.examLang) === "bi" ? "दिए गए अध्ययन स्रोत के आधार पर स्पष्टीकरण। Explanation based on the supplied study material." :
    "Explanation based on the supplied study material."
  )).trim();
  const generatedText = [
    q.question, explanation, q.section, q.topic,
    ...options.map(option => option.text)
  ].join(" ");
  const hasLanguagePreference = fallback.examLang != null && String(fallback.examLang).trim() !== "";
  if (hasLanguagePreference) {
    const examLang = normalizeExamLanguage(fallback.examLang);
    if (hasUnsupportedQuestionScript(generatedText)) return null;
    // Enforce the selected language on each visible learning field, not just
    // on the question stem. Bilingual mode requires both scripts in every
    // question, option and explanation, including generated fallbacks.
    if (!followsQuestionLanguage(q.question, examLang) ||
        !followsQuestionLanguage(explanation, examLang) ||
        !options.every(option => followsQuestionLanguage(option.text, examLang, true))) return null;
  }
  const answer = q.answer != null
    ? normalizeAnswer(q.answer, options)
    : normalizeAnswer(q.answer_index, options, true);
  if (!answer) return null;
  const sourcePage = String(q.sourcePage || noteRef.page_no || fallback.defaultPage || "").trim();
  const rawMarking = q.marking && typeof q.marking === "object" ? q.marking : null;
  const correctMark = Number(rawMarking?.correct);
  const wrongMark = Number(rawMarking?.wrong);
  const questionMarking = rawMarking &&
    rawMarking.correct != null && rawMarking.correct !== "" &&
    rawMarking.wrong != null && rawMarking.wrong !== "" &&
    Number.isFinite(correctMark) && correctMark > 0 && correctMark <= 100 &&
    Number.isFinite(wrongMark) && wrongMark <= 0 && wrongMark >= -100
    ? { correct: correctMark, wrong: wrongMark }
    : null;
  return {
    question: q.question.trim(), section: String(q.section || "General").trim(),
    topic: String(q.topic || fallback.exam || "General").trim(),
    difficulty: ["easy", "moderate", "tricky"].includes(String(q.difficulty || "").toLowerCase()) ? String(q.difficulty).toLowerCase() : "moderate",
    options, answer, explanation,
    ...(questionMarking ? { marking: questionMarking } : {}),
    sourcePage, snippet, note_ref: { pdf_id: String(noteRef.pdf_id || fallback.pdfId || "pdf_a"), page_no: sourcePage, snippet }
  };
}

export function validateMcqPayload(items, fallbackMeta = {}) {
  if (!Array.isArray(items)) return [];
  const result = [];
  for (const raw of items) {
    const q = normalizeQuestion(raw, fallbackMeta);
    if (!q || isDuplicateQuestion(q.question, result)) continue;
    result.push(q);
  }
  return result;
}

function normalizeSourceEvidence(value) {
  return String(value || "")
    .normalize("NFC")
    .replace(/[\u200b-\u200d\ufeff]/g, "")
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[‐‑‒–—]/g, "-")
    .replace(/\s*([|।:;,()])\s*/g, "$1")
    .replace(/\s+/g, " ")
    .trim()
    .toLocaleLowerCase();
}

export function parseSourcePageNumber(value) {
  const source = String(value ?? "").trim().replace(/[०-९]/g, digit =>
    String("०१२३४५६७८९".indexOf(digit))
  );
  if (!source) return null;
  // A citation must identify one physical PDF page, not a range or a list.
  const numbers = source.match(/[0-9]+/g) || [];
  if (numbers.length !== 1) return null;
  const page = Number(numbers[0]);
  return Number.isSafeInteger(page) && page > 0 ? page : null;
}

function validateBatchPayload(items, batch, examName, examLang) {
  if (!Array.isArray(items)) return [];
  const candidates = batch.pages.map(page => ({
    pdfId: page.pdfId,
    page: Number(page.page),
    text: normalizeSourceEvidence(page.text)
  }));
  const result = [];
  for (const raw of items) {
    const question = normalizeQuestion(raw, { exam: examName, examLang });
    if (!question) continue;
    const pageNumber = parseSourcePageNumber(question.sourcePage);
    if (pageNumber == null) continue;
    const snippet = normalizeSourceEvidence(question.snippet);
    if (snippet.length < 12) continue;
    // Page numbers can repeat across uploaded PDFs. Never attach a citation to
    // an arbitrary file when the same page/snippet exists in more than one.
    const sources = candidates.filter(page => page.page === pageNumber && page.text.includes(snippet));
    // Require one concrete source record, not merely one distinct ID. This
    // rejects duplicate page records and matches whose PDF identity is absent.
    if (sources.length !== 1 || !sources[0].pdfId) continue;
    if (isDuplicateQuestion(question.question, result)) continue;
    question.note_ref = { pdf_id: sources[0].pdfId, page_no: question.sourcePage, snippet: question.snippet };
    result.push(question);
  }
  return result;
}


export function retainOriginalReviewedQuestions(originalQuestions, reviewedQuestions) {
  if (!Array.isArray(originalQuestions) || !Array.isArray(reviewedQuestions)) return [];
  return originalQuestions.filter(original =>
    reviewedQuestions.some(reviewed => preservesAnswerMapping(original, reviewed))
  );
}

export function preservesAnswerMapping(original, reviewed) {
  if (!original || !reviewed) return false;
  if (questionKey(original.question) !== questionKey(reviewed.question)) return false;
  if (String(original.answer || "").toUpperCase() !== String(reviewed.answer || "").toUpperCase()) return false;
  const originalOptions = Array.isArray(original.options) ? original.options : [];
  const reviewedOptions = Array.isArray(reviewed.options) ? reviewed.options : [];
  if (originalOptions.length !== reviewedOptions.length) return false;
  return originalOptions.every(option => {
    const match = reviewedOptions.find(item => item.key === option.key);
    return Boolean(match) &&
      String(match.text || "").normalize("NFC").trim() === String(option.text || "").normalize("NFC").trim();
  });
}

export function validateReviewedPayload(items, sourcePages, examName, examLang) {
  if (!Array.isArray(items)) return [];
  const candidates = sourcePages.map(page => ({
    pdfId: String(page.pdfId || ""),
    page: Number(page.page),
    text: normalizeSourceEvidence(page.text)
  }));
  const result = [];
  for (const raw of items) {
    const question = normalizeQuestion(raw, { exam: examName, examLang });
    if (!question) continue;
    const pageNumber = parseSourcePageNumber(question.sourcePage);
    // QA models may omit note_ref even though they preserve sourcePage/snippet.
    // Only constrain by PDF ID when the model explicitly returned one.
    const explicitPdfId = String(raw?.note_ref?.pdf_id || "").trim();
    const snippet = normalizeSourceEvidence(question.snippet);
    if (pageNumber == null || snippet.length < 12) continue;
    const matches = candidates.filter(page =>
      page.page === pageNumber && page.text.includes(snippet) &&
      (!explicitPdfId || page.pdfId === explicitPdfId)
    );
    if (matches.length !== 1) continue;
    const source = matches[0];
    if (isDuplicateQuestion(question.question, result)) continue;
    question.note_ref = { pdf_id: source.pdfId, page_no: question.sourcePage, snippet: question.snippet };
    result.push(question);
  }
  return result;
}

const REASON_TEXT = {
  quota: "API कोटा / rate limit", api: "API / नेटवर्क त्रुटि", timeout: "समय सीमा (timeout)",
  json: "JSON पढ़ा नहीं गया", empty: "AI ने खाली जवाब दिया",
  language: "भाषा जाँच विफल (द्विभाषी में हर प्रश्न, विकल्प में हिंदी + English चाहिए)",
  model: "मॉडल उपलब्ध नहीं या रिक्वेस्ट अस्वीकार (404/400)", budget: "अधिकतम API रिक्वेस्ट सीमा पूरी",
  source: "स्रोत जाँच विफल (snippet/पेज PDF से मेल नहीं खाया)", format: "प्रश्न का ढाँचा गलत"
};

function explainRejection(items, batch, examName, examLang) {
  const tally = { language: 0, source: 0, format: 0 };
  for (const raw of items) {
    if (validateBatchPayload([raw], batch, examName, examLang).length) continue;
    if (!normalizeQuestion(raw, { exam: examName })) tally.format++;
    else if (!normalizeQuestion(raw, { exam: examName, examLang })) tally.language++;
    else tally.source++;
  }
  return Object.entries(tally).sort((a, b) => b[1] - a[1])[0][0];
}

async function runBatch({ key, examName, mode, examLang, batch, count, budget }) {
  const prompt = questionPrompt({ examName, mode, examLang, count, context: batch.context });
  const response = await callGeminiWithFallback({ key, prompt, temperature: 0.22, budget });
  if (!response.ok) {
    return { questions: [], code: response.code, authError: response.authError, message: response.message };
  }
  let items;
  try { items = extractJsonArray(response.text); } catch { return { questions: [], code: "json", model: response.model }; }
  if (!items.length) return { questions: [], code: "empty", model: response.model };
  const questions = validateBatchPayload(items, batch, examName, examLang);
  return { questions, model: response.model, code: questions.length ? "" : explainRejection(items, batch, examName, examLang) };
}

export function getAllPages(pdfs, selectedChapterIds = []) {
  const pages = [];
  for (const pdf of (pdfs || []).slice(0, 3)) {
    const pdfId = String(pdf.id || "pdf_a");
    const selectedForPdf = selectedChapterIds.filter(id => id.startsWith(pdfId + ":"));
    const selected = (pdf?.chapters || []).filter(ch => selectedForPdf.includes(pdfId + ":" + String(ch.id)));
    // Ignore stale chapter IDs rather than accidentally excluding every page in a PDF.
    const hasValidSelection = selected.length > 0;
    // Selecting chapters in one PDF must not silently exclude other uploaded PDFs.
    const pageAllowed = (pageNo) => !hasValidSelection || selected.some(ch => pageNo >= Number(ch.startPage || 1) && pageNo <= Number(ch.endPage || Number.MAX_SAFE_INTEGER));
    for (const page of (pdf?.extractedPages || [])) {
      const pageNo = Number(page?.page) || 1;
      if (!pageAllowed(pageNo)) continue;
      const text = String(page?.text || page?.rawText || "").replace(/\s+/g, " ").trim();
      if (text.length < 25) continue;
      pages.push({ pdfId: pdf.id || "pdf_a", label: pdf.sourceLabel || pdf.name || "PDF", page: pageNo, text });
    }
  }
  return pages.sort((a, b) => a.pdfId.localeCompare(b.pdfId) || a.page - b.page);
}

export function buildCoverageBatches(pages, requestedCount) {
  // Keep batches in document order, but balance them by useful text volume
  // rather than page count: a dense chapter should not crowd out short pages.
  const desiredBatches = Math.max(
    1,
    Math.ceil(requestedCount / 10),
    Math.ceil(pages.length / 48)
  );
  // Never create more batches than source pages: empty partitions silently
  // discarded question allocations for short PDFs (for example, one page
  // with a 120-question request).
  const batchCount = Math.min(pages.length, requestedCount, desiredBatches);
  const weights = pages.map(page => Math.min(12000, Math.max(1, String(page.text || "").length)));
  const prefix = [0];
  for (const weight of weights) prefix.push(prefix[prefix.length - 1] + weight);
  const totalWeight = prefix[prefix.length - 1];

  const ranges = [];
  let start = 0;
  for (let i = 0; i < batchCount; i += 1) {
    let end = pages.length;
    if (i < batchCount - 1) {
      const target = totalWeight * (i + 1) / batchCount;
      const minEnd = start + 1;
      const maxEnd = pages.length - (batchCount - i - 1);
      let bestDistance = Infinity;
      end = minEnd;
      for (let candidate = minEnd; candidate <= maxEnd; candidate += 1) {
        const distance = Math.abs(prefix[candidate] - target);
        if (distance < bestDistance) {
          bestDistance = distance;
          end = candidate;
        }
      }
    }
    ranges.push([start, end]);
    start = end;
  }

  const batches = [];
  for (let i = 0; i < ranges.length; i += 1) {
    const [startIndex, endIndex] = ranges[i];
    const selected = pages.slice(startIndex, endIndex);
    const count = Math.floor((i + 1) * requestedCount / batchCount) -
      Math.floor(i * requestedCount / batchCount);
    if (!selected.length || count <= 0) continue;

    // Keep the complete labelled context within a hard character budget.
    // The old 100-character minimum per page could exceed the budget badly
    // when one question was requested from a very large PDF.
    const labels = selected.map(p => "[" + p.label + " | PDF page " + p.page + "] ");
    const separatorBudget = Math.max(0, (selected.length - 1) * 2);
    const labelBudget = labels.reduce((sum, label) => sum + label.length, 0);
    const textBudget = Math.max(0, 56000 - separatorBudget - labelBudget);
    const perPageBudget = Math.floor(textBudget / selected.length);
    const context = selected.map((p, index) => {
      const excerpt = String(p.text || "");
      let boundedExcerpt = excerpt;
      if (excerpt.length > perPageBudget) {
        if (perPageBudget < 40) {
          boundedExcerpt = excerpt.slice(0, perPageBudget);
        } else {
          const marker = " … ";
          const contentBudget = Math.max(0, perPageBudget - marker.length * 2);
          const firstSize = Math.ceil(contentBudget * 0.6);
          const lastSize = contentBudget - firstSize;
          boundedExcerpt = excerpt.slice(0, firstSize) + marker + excerpt.slice(-lastSize);
        }
      }
      return labels[index] + boundedExcerpt;
    }).join("\n\n");
    batches.push({ context, count, pages: selected });
  }
  return batches;
}

async function callGeminiWithFallback({ key, prompt, temperature = 0.2, budget = { left: 12, used: 0 } }) {
  const host = "https://generativelanguage.googleapis.com";
  const errors = [];
  const codes = new Set();
  budget.missing ||= new Set(); // models that returned 404 during this run
  for (const model of getModelList()) {
    if (budget.missing.has(model)) { codes.add("model"); continue; }
    const endpoint = host + "/v1beta/models/" + model + ":generateContent?key=" + encodeURIComponent(key);
    for (let attempt = 1; attempt <= 2; attempt++) {
      if (budget.left <= 0) return { ok: false, code: "budget", message: errors.join(" | ") || "Request limit reached." };
      budget.left--;
      budget.used++;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 60000);
      let retrySameModel = true;
      try {
        const response = await fetch(endpoint, {
          method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal,
          body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: prompt }] }], generationConfig: { temperature, responseMimeType: "application/json", maxOutputTokens: MAX_OUTPUT_TOKENS } })
        });
        if (response.ok) {
          const data = await response.json();
          return { ok: true, model, text: data?.candidates?.[0]?.content?.parts?.map(p => p.text || "").join("\n") || "[]" };
        }
        const status = response.status;
        const body = (await response.text().catch(() => "")).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
        const detail = "Gemini API " + status + " (" + model + "): " + body.slice(0, 160);
        errors.push(detail);
        if (status === 404) budget.missing.add(model);
        if (status === 401 || status === 403 || (status === 400 && /api.?key/i.test(body))) return { ok: false, code: "auth", authError: true, message: detail };
        codes.add(status === 429 ? "quota" : status === 404 || status === 400 ? "model" : "api");
        // 429/400/404 on one model: never hammer it again, try the next one.
        retrySameModel = [500, 502, 503, 504].includes(status);
      } catch (error) {
        codes.add(error?.name === "AbortError" ? "timeout" : "api");
        errors.push(error?.name === "AbortError" ? "Gemini request timed out (" + model + ")." : "Network error: " + String(error?.message || error).slice(0, 150));
      } finally {
        // Keep the deadline active until the response body has also been read.
        clearTimeout(timer);
      }
      if (!retrySameModel) break;
      if (attempt < 2) await sleep(1200 * attempt);
    }
  }
  const code = ["quota", "timeout", "api", "model"].find(c => codes.has(c)) || "api";
  return { ok: false, code, authError: false, message: errors.join(" | ") };
}

export function normalizeExamLanguage(examLang) {
  const value = String(examLang || "").trim().toLowerCase();
  return ["en", "hi", "bi"].includes(value) ? value : "en";
}

export function getQuestionLanguageInstruction(examLang) {
  return ({ en: "English", hi: "Hindi in Unicode Devanagari", bi: "both Hindi and English for every question, option and explanation" })[normalizeExamLanguage(examLang)];
}

export function getQuestionLanguagePolicy(examLang) {
  return ({
    en: "Output English only in Latin script. Do not use Hindi or any other language or script.",
    hi: "Output Hindi only in Unicode Devanagari. Do not use English or any other Indian language or script.",
    bi: "Output only Hindi in Unicode Devanagari and English in Latin script. Every question and explanation must include both languages. Write options in both languages where they contain words; language-neutral numbers, mathematical expressions and symbols may remain unchanged. Do not use any other language or script."
  })[normalizeExamLanguage(examLang)];
}

export function questionReviewPrompt(examLang, questions) {
  return [
    "Review these exam MCQs. Remove ambiguous, duplicated, unsupported or incorrectly keyed questions. Do not add facts. Preserve sourcePage and snippet. Preserve the requested language exactly: " + getQuestionLanguageInstruction(examLang) + ". " + getQuestionLanguagePolicy(examLang) + " Do not translate Hindi to another Indian language or switch to an unrelated script. Return only a JSON array in the same schema.",
    JSON.stringify(questions)
  ].join("\n\n");
}

export function questionPrompt({ examName, mode, examLang, count, context }) {
  const language = getQuestionLanguageInstruction(examLang);
  const bilingual = normalizeExamLanguage(examLang) === "bi"
    ? 'Format every question, explanation and worded option as "<Hindi> / <English>" (for multi-line questions, pair each line separately), including proper nouns (e.g. "अरावली / Aravalli"). The snippet stays verbatim from the source, never translated.'
    : "Copy the snippet verbatim from the source, never translated.";
  const hindiOnly = normalizeExamLanguage(examLang) === "hi";
  const examGrade = /RRB\s*JE/i.test(examName) ? [
    "DIFFICULTY FORMAT (RRB JE CBT-2): at least " + Math.ceil(count * 0.6) + " of the " + count + " questions must be exam-grade; direct 'What is X?' recall is at most the remainder.",
    "Exam-grade formats, mixed: (1) two statements, Statement-I / Statement-II; (2) Assertion-Reason; (3) 'Which of the following is NOT correct / EXCEPT'; (4) comparison or case-based application, e.g. building planning, bye-laws, IS 962 drawing practice, projections, margins, ratios, ONLY where the source context covers them.",
    "These are still single-answer MCQs with options in A, B, C, D order. Put each statement, assertion and reason on its own line inside the question string. Every claim needed to decide the answer must be supported by the one cited sourcePage, and snippet must be copied from it. If the source cannot support a format, use a simpler question and never invent facts.",
    hindiOnly ? "Hindi output: write कथन-1, कथन-2, अभिकथन (क), कारण (ख); use no Latin letters." : ""
  ].filter(Boolean).join(" ") : "";
  return [
    "You are an expert competitive-exam question setter for " + examName + ".",
    mode === "pyq"
      ? "Mode: PYQ-pattern / exam-standard practice. Create " + count + " original questions that match the requested exam\u2019s typical style, structure, difficulty and reasoning demand, using the exam blueprint below. These are NOT actual previous-year questions."
      : "Mode: Strict PDF-based practice. Create " + count + " original questions directly testing the concepts, facts and explanations in the supplied PDF pages; prioritize precise source-grounded coverage over imitation of an exam pattern.",
    buildBlueprintPromptContext(examName),
    examGrade,
    "Write in " + language + ".",
    getQuestionLanguagePolicy(examLang),
    bilingual,
    "Use only facts and concepts supported by the supplied source context. Do not invent facts, dates, values, standards, formulas or answer keys.",
    "Test subject knowledge, not the PDF, its page numbers, institute, syllabus, index, headings or promotional material.",
    mode === "pyq"
      ? "Use exam-like formats such as conceptual, application, statement-based, match/sequence or analytical questions when appropriate for the blueprint and supported by the PDF. Do not introduce outside facts just to imitate an exam."
      : "Use clear direct, conceptual and application questions appropriate to the source material. Use numerical questions only when source context supports the required data/formula.",
    "This version supports single-answer MCQs only: each question must have 4 options unless the exam blueprint explicitly requires 5, and exactly one correct option. Do not output MSQ, NAT, multi-select answers, or numeric-answer questions until the test interface explicitly supports them. Distractors must be plausible and unambiguous.",
    "Set sourcePage to the exact PDF page number shown beside the evidence used. Include a short verbatim snippet from that same page. If evidence is insufficient, do not create that question.",
    "Do not claim these are actual previous-year questions. They are new exam-standard practice questions in the requested pattern.",
    "Return ONLY a JSON array with fields: section, topic, difficulty (easy|moderate|tricky), question, options ([{key,text}]), answer (A/B/C/D/E), explanation, sourcePage, snippet, and optional marking ({correct, wrong}) only when exact question-level marks are explicitly supplied by a verified exam blueprint. Never guess or invent marks; otherwise omit marking.",
    "SOURCE CONTEXT:\n" + context
  ].filter(Boolean).join("\n\n");
}

export async function generateMockQuestions({ exam, mode, count, pdfs, apiKey, examLang = "en", enableQaPass = true, selectedChapterIds = [], onProgress }) {
  const key = cleanKey(apiKey);
  if (!key || key.length < 15 || key.startsWith("http")) return { ok: false, reason: "no_key", message: "कृपया BYOK में सही Gemini API Key पेस्ट करके Save करें।" };
  const selectedPages = getAllPages(pdfs, selectedChapterIds);
  const qualityOf = new Map((pdfs || []).flatMap(pdf => (pdf.pageQuality || []).map(q => [String(pdf.id || "pdf_a") + ":" + q.page, q])));
  const pages = selectedPages.filter(page => !isSkippedPage(page.text, qualityOf.get(String(page.pdfId) + ":" + page.page)));
  const skippedPages = selectedPages.length - pages.length;
  if (skippedPages && !pages.length) return { ok: false, reason: "legacy_text", message: "इस PDF का टेक्स्ट KrutiDev/पुराने फ़ॉन्ट या खराब OCR में है, इसलिए स्रोत-आधारित प्रश्न नहीं बन सकते। विकल्प: Unicode या साफ़ स्कैन वाली PDF अपलोड करें।" };
  if (!pages.length) return { ok: false, reason: "no_pdf_text", message: "चुनी गई PDF या अध्यायों से उपयोगी टेक्स्ट नहीं मिला। PDF स्कैन, खराब फ़ॉन्ट या बहुत कम टेक्स्ट वाली हो सकती है।" };

  const examName = exam || "RRB JE CBT-2";
  const requestedCount = Math.max(1, Math.min(120, Number(count) || 15));
  const batches = buildCoverageBatches(pages, requestedCount);
  if (!batches.length) return { ok: false, reason: "no_pdf_text", message: "चुने गए पेजों में प्रश्न बनाने योग्य टेक्स्ट नहीं मिला।" };

  const allQuestions = [];
  const models = [];
  const failures = [];
  // Hard ceiling on HTTP requests for this whole generation, QA included.
  const budget = { left: batches.length * 2 + 6, used: 0 };
  const FATAL = ["quota", "model", "budget"];
  let stopped = "";
  for (let batchIndex = 0; batchIndex < batches.length; batchIndex += 1) {
    const batch = batches[batchIndex];
    if (typeof onProgress === "function") onProgress({ stage: "generation", current: batchIndex + 1, total: batches.length });
    let result = await runBatch({ key, examName, mode, examLang, batch, count: batch.count, budget });
    // One retry on smaller halves for content problems (not for quota/API errors).
    if (["json", "empty", "language", "source", "format", "timeout"].includes(result.code)) {
      const half = Math.ceil(batch.pages.length / 2);
      const parts = [batch.pages.slice(0, half), batch.pages.slice(half)].filter(p => p.length);
      const need = Math.max(1, Math.ceil(batch.count / parts.length));
      for (const part of parts) {
        const retry = await runBatch({ key, examName, mode, examLang, batch: buildCoverageBatches(part, 1)[0], count: need, budget });
        if (retry.model) models.push(retry.model);
        result = { ...retry, questions: [...result.questions, ...retry.questions] };
        if (result.questions.length >= batch.count || FATAL.includes(retry.code) || retry.authError) break;
      }
    }
    if (result.authError) return { ok: false, reason: "auth_error", message: result.message };
    if (result.model) models.push(result.model);
    allQuestions.push(...result.questions);
    if (!result.questions.length) failures.push({ batch: batchIndex + 1, code: result.code, message: (REASON_TEXT[result.code] || result.code) + (result.message ? " — " + result.message.slice(0, 200) : "") });
    if (FATAL.includes(result.code)) {
      stopped = result.code;
      for (let n = batchIndex + 2; n <= batches.length; n++) failures.push({ batch: n, code: "not_run", message: "नहीं चलाया गया (" + REASON_TEXT[stopped] + ")" });
      break;
    }
    if (batches.length > 1) await sleep(250);
  }
  const failedBatches = failures.length;
  const report = failures.map(f => `Batch ${f.batch}/${batches.length}: ${f.message}`).join("\n");

  let unique = validateMcqPayload(allQuestions, { exam: examName, examLang });
  if (!unique.length) {
    const lowText = pages.reduce((sum, p) => sum + p.text.length, 0) < 1500 ? "\nPDF में टेक्स्ट बहुत कम है।" : "";
    return { ok: false, reason: "empty", failures, requests: budget.used, message: "स्रोत-आधारित प्रश्न नहीं बन पाए।\n" + report + lowText + "\nविकल्प: कम अध्याय चुनें, भाषा Hindi या English करें, या साफ़ टेक्स्ट वाली PDF लें।" };
  }

  if (enableQaPass && !stopped && unique.length >= 5) {
    const reviewedAll = [];
    let qaCompleted = true;
    for (let offset = 0; offset < unique.length; offset += 35) {
      if (typeof onProgress === "function") onProgress({ stage: "quality-review", current: Math.floor(offset / 35) + 1, total: Math.ceil(unique.length / 35) });
      const slice = unique.slice(offset, offset + 35);
      const qaPrompt = questionReviewPrompt(examLang, slice);
      const qa = await callGeminiWithFallback({ key, prompt: qaPrompt, temperature: 0.05, budget });
      if (!qa.ok) { qaCompleted = false; break; }
      try {
        const reviewed = validateMcqPayload(extractJsonArray(qa.text, { salvage: false }), { exam: examName, examLang });
        if (reviewed.length < Math.max(1, Math.floor(slice.length * 0.65))) { qaCompleted = false; break; }
        reviewedAll.push(...reviewed);
      } catch { qaCompleted = false; break; }
    }
    if (qaCompleted && reviewedAll.length) {
      const sourceVerifiedReview = validateReviewedPayload(reviewedAll, pages, examName, examLang);
      // QA may improve explanations, but it must never silently re-key or rewrite
      // the options of a question: doing so can change the correct answer.
      const answerSafeReview = retainOriginalReviewedQuestions(unique, sourceVerifiedReview);
      // QA is a filter, not an editor: retain original wording, options, answer,
      // explanation and evidence so review cannot introduce a new inconsistency.
      if (answerSafeReview.length >= Math.max(1, Math.floor(unique.length * 0.65))) {
        unique = answerSafeReview;
      }
    }
  }

  const finalItems = unique.slice(0, requestedCount);
  const questions = finalItems.map((q, index) => ({
    id: "q_" + Date.now() + "_" + index, number: "Q." + (index + 1) + "/" + finalItems.length,
    section: q.section, topic: q.topic, difficulty: q.difficulty, question: q.question,
    options: q.options, answer: q.answer, explanation: q.explanation,
    ...(q.marking ? { marking: q.marking } : {}),
    sourcePage: q.sourcePage, snippet: q.snippet, note_ref: q.note_ref
  }));
  const shortfall = requestedCount - questions.length;
  return {
    ok: true, questions, failures, requests: budget.used, modelUsed: [...new Set(models)].join(", "),
    mockCapped: shortfall > 0,
    notice: shortfall > 0
      ? "PDF में उपलब्ध टेक्स्ट और गुणवत्ता के आधार पर " + questions.length + " अच्छे प्रश्न बने; " + shortfall + " प्रश्न जबरन नहीं बनाए गए।" + (failedBatches ? "\n" + report : "") + (skippedPages ? "\n" + skippedPages + " खराब-फ़ॉन्ट पेज छोड़े गए।" : "")
      : "प्रश्न पूरे PDF के अलग-अलग हिस्सों से तैयार किए गए हैं।"
  };
}

export async function askGemini(prompt, apiKey) {
  const response = await callGeminiWithFallback({ key: cleanKey(apiKey), prompt, temperature: 0 });
  if (!response.ok) throw new Error(response.message);
  return response.text;
}
