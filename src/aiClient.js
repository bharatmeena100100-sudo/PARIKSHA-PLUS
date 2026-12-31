import { isLegacyHindi } from "./pdfEngine.js";
import { buildBlueprintPromptContext, getBlueprint } from "./examBlueprint.js";

export const GEMINI_MODEL = "gemini-2.5-flash";
const FALLBACK_MODELS = [
  "gemini-2.5-flash",
  "gemini-2.5-flash-lite",
  "gemini-2.0-flash",
  "gemini-3.5-flash-lite"
];

function cleanKey(rawKey) {
  return String(rawKey || "")
    .trim()
    .replace(/^['"]|['"]$/g, "")
    .replace(/\s+/g, "");
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractJsonArray(rawText) {
  const cleaned = String(rawText || "")
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf("[");
    const end = cleaned.lastIndexOf("]");
    if (start !== -1 && end !== -1 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1));
    }
    throw new Error("Invalid JSON");
  }
}

function normalizeOptions(rawOptions) {
  const keys = ["A", "B", "C", "D", "E"];
  if (!Array.isArray(rawOptions) || (rawOptions.length !== 4 && rawOptions.length !== 5)) return null;

  return rawOptions.map((opt, idx) => {
    if (typeof opt === "string") {
      return { key: keys[idx], text: opt.trim() };
    }
    const key = keys.includes(String(opt?.key || "").toUpperCase())
      ? String(opt.key).toUpperCase()
      : keys[idx];
    return { key, text: String(opt?.text ?? opt?.label ?? "").trim() };
  });
}

function normalizeAnswer(rawAnswer, options) {
  const keys = ["A", "B", "C", "D", "E"];
  if (typeof rawAnswer === "number" && rawAnswer >= 0 && rawAnswer <= 4) {
    return keys[rawAnswer];
  }
  const upper = String(rawAnswer || "").trim().toUpperCase();
  if (keys.includes(upper)) return upper;
  if (Array.isArray(options)) {
    const matched = options.find((o) => o.text.toLowerCase() === upper.toLowerCase());
    if (matched) return matched.key;
  }
  return "A";
}

const META_QUESTION = /\b(in|from|according to|as per) (the |this )?(given |uploaded |provided )?(pdf|document|file|passage)\b|which page|page (no\.?|number)|table of contents|uploaded file|(पीडीएफ|PDF) (में|के अनुसार)|किस (पेज|पृष्ठ)/i;

const FRONT_MATTER_QUESTION = /\bsyllabus\b|\bcurricul\w*|\bgeographical outline\b|\bspecified (for|in) (the )?(study|exam)|\bbook index\b|\bwhich chapter\b|\bin the book\b|\btopics? (is|are) (included|listed|covered)\b|पुस्तक में|पाठ्यक्रम|अनुक्रमणिका|किस अध्याय/i;

function groupByTopic(items) {
  const sections = new Map();
  for (const q of items) {
    if (!sections.has(q.section)) sections.set(q.section, new Map());
    const topics = sections.get(q.section);
    if (!topics.has(q.topic)) topics.set(q.topic, []);
    topics.get(q.topic).push(q);
  }
  return [...sections.values()].flatMap((t) => [...t.values()].flat());
}

export function validateMcqPayload(items, fallbackMeta = {}) {
  if (!Array.isArray(items)) return [];
  const valid = [];

  for (const q of items) {
    if (!q || typeof q.question !== "string" || !q.question.trim()) continue;
    if (META_QUESTION.test(q.question) || FRONT_MATTER_QUESTION.test(q.question)) continue;
    if (FRONT_MATTER_QUESTION.test(String(q.explanation || ""))) continue;
    const options = normalizeOptions(q.options);
    if (!options || options.some((o) => !o.text)) continue;

    const answer = normalizeAnswer(q.answer ?? q.answer_index, options);
    const noteRef = q.note_ref && typeof q.note_ref === "object" ? q.note_ref : {};
    const sourcePage = String(
      q.sourcePage || noteRef.page_no || fallbackMeta.defaultPage || "PDF p.1"
    ).trim();
    const rawSnippet = String(q.snippet || noteRef.snippet || "").trim().normalize("NFC");
    const snippet = isLegacyHindi(rawSnippet) ? "" : rawSnippet;

    valid.push({
      question: q.question.trim().replace(/([a-z]ic)ai\b/g, "$1al"),
      section: String(q.section || "Technical").trim(),
      topic: String(q.topic || fallbackMeta.exam || "General").trim(),
      difficulty: ["easy", "moderate", "tricky"].includes(String(q.difficulty || "").toLowerCase())
        ? String(q.difficulty).toLowerCase()
        : "moderate",
      options,
      answer,
      explanation: String(q.explanation || snippet || "Grounded in uploaded PDF context.").trim(),
      sourcePage,
      snippet,
      note_ref: {
        pdf_id: String(noteRef.pdf_id || "pdf_a"),
        page_no: sourcePage,
        snippet
      }
    });
  }

  return valid;
}

function buildPdfContext(pdfs) {
  const parts = [];
  const pages = (pdfs || []).slice(0, 3).flatMap((pdf) =>
    (pdf?.extractedPages || []).map((p) => ({ pdf, p }))
  );
  const count = Math.min(14, pages.length);
  for (let i = 0; i < count; i++) {
    const { pdf, p } = pages[Math.floor((i * pages.length) / count)];
    const text = String(p?.text || "").slice(0, 900);
    if (text) parts.push("[" + (pdf.sourceLabel || "PDF") + " • p." + (p.page || 1) + "] " + text);
  }
  return parts.join("\n\n").slice(0, 12000);
}

async function callGeminiWithFallback({ key, prompt, temperature = 0.25 }) {
  const host = "https://" + "generativelanguage.googleapis.com";
  let lastError = "";

  for (const rawModel of FALLBACK_MODELS) {
    const model = String(rawModel || "")
      .trim()
      .replace(/[^a-zA-Z0-9._-]/g, "");
    if (!model) continue;

    const endpoint =
      host + "/v1beta/models/" + model + ":generateContent?key=" + encodeURIComponent(key);

    const maxAttempts = 2;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 45000);

      let res;
      try {
        res = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            contents: [{ role: "user", parts: [{ text: prompt }] }],
            generationConfig: { temperature, responseMimeType: "application/json" }
          })
        });
      } catch (err) {
        clearTimeout(timeoutId);
        const isAbort = err && err.name === "AbortError";
        lastError = isAbort
          ? "Timeout on " + model + " (45s)."
          : "Network error on " + model + ": " + String((err && err.message) || err).slice(0, 120);
        if (attempt < maxAttempts) {
          await sleep(1500 * attempt);
          continue;
        }
        break;
      }
      clearTimeout(timeoutId);

      if (res.ok) {
        const data = await res.json();
        const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || "[]";
        return { ok: true, model, text };
      }

      const errText = await res.text().catch(() => "");
      const cleanErr = errText.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
      lastError = "API Error (" + res.status + " on " + model + "): " + cleanErr.slice(0, 140);

      if (res.status === 401 || res.status === 403) {
        return { ok: false, authError: true, message: lastError };
      }
      if ((res.status === 503 || res.status === 429 || res.status >= 500) && attempt < maxAttempts) {
        await sleep(1500 * attempt);
        continue;
      }
      break;
    }
  }

  return { ok: false, authError: false, message: lastError || "API request failed." };
}

export async function generateMockQuestions({ exam, mode, count, pdfs, apiKey, examLang = "en", enableQaPass = true }) {
  const key = cleanKey(apiKey);
  if (!key || key.length < 15 || key.indexOf("http") === 0) {
    return {
      ok: false,
      reason: "no_key",
      message: "कृपया BYOK में सही Gemini API Key पेस्ट करके Save करें।"
    };
  }

  const context = buildPdfContext(pdfs);
  if (!context) {
    return {
      ok: false,
      reason: "no_pdf_text",
      message: "PDF से टेक्स्ट नहीं निकल पाया (स्कैन/इमेज PDF न हो या दोबारा अपलोड करें)।"
    };
  }

  const examName = exam || "RRB JE CBT-2";
  const requestedCount = Math.max(5, Number(count) || 12);
  const qCount = Math.min(requestedCount, 15);
  const mockCapped = requestedCount > qCount;

  const easyMax = Math.round((qCount * getBlueprint(examName).difficultyMix.easy) / 100);
  const rules = [
    "Test subject knowledge only. Never ask about the syllabus, index, chapter list, book, coaching institute or addresses.",
    "At most " + easyMax + " easy questions. Mix statement-based, assertion-reason and matching questions; add numerical or IS-code questions only where the context supports them.",
    "Some context may be Hindi in a legacy KrutiDev font. Decode it and write all output, including snippet, in Unicode Devanagari or English. Never romanise Hindi.",
    "Use one section and topic name consistently for related questions.",
    "In exam or PYQ mode, ask applied technical and specific factual questions at the real exam level, not what a chapter or outline includes.",
    "Write Assertion (A) and Reason (R) on separate lines.",
    "For match-the-following questions, use identical labels across Hindi, English, and options: List-I must use 1, 2, 3, 4 and List-II must use a, b, c, d (never mix अ/ब/स/द or क/ख/ग/घ with numbers/letters)."
  ].join("\n");

  const pass1Prompt = [
    rules,
    "You are Pass 1 (Exam Question Setter) for " + examName + " (" + (mode || "exam") + " mode).",
    buildBlueprintPromptContext(examName),
    "Generate " + qCount + " MCQs strictly grounded in the PDF CONTEXT below. " + ({ en: "Write in English.", hi: "Write in Hindi.", bi: "Write every question, option and explanation in both Hindi and English." }[examLang] || "Write in English."),
    "Never ask about the document itself (page numbers, file, headings, contents, headers or footers). Ask only about the subject.",
    "Return ONLY a valid JSON array of objects with fields:",
    "section, topic, difficulty (easy|moderate|tricky), question, options ([{key,text}], as many as the blueprint says), answer (option key), explanation, sourcePage, snippet.",
    "PDF CONTEXT:",
    context
  ].join("\n");

  const pass1 = await callGeminiWithFallback({ key, prompt: pass1Prompt, temperature: 0.25 });
  if (!pass1.ok) {
    return {
      ok: false,
      reason: pass1.authError ? "auth_error" : "api_error",
      message: pass1.message
    };
  }

  let draftItems = [];
  try {
    draftItems = extractJsonArray(pass1.text);
  } catch {
    return { ok: false, reason: "parse_error", message: "AI का रिस्पॉन्स JSON में नहीं आया।" };
  }

  let verifiedItems = validateMcqPayload(draftItems, { exam: examName });
  if (!verifiedItems.length) {
    return { ok: false, reason: "empty", message: "PDF टेक्स्ट से वैध सवाल नहीं बन पाए।" };
  }

  if (enableQaPass && verifiedItems.length >= 5) {
    const qaPrompt = [
      "You are Pass 2 (Exam QA Reviewer) for " + examName + ".",
      "Review these MCQs: remove weak/duplicate options, fix units/calculations, keep only PDF-grounded items, and ensure topic & explanation are crisp.",
      rules,
      "Return ONLY a valid JSON array in the same schema.",
      JSON.stringify(verifiedItems.slice(0, qCount))
    ].join("\n");

    const pass2 = await callGeminiWithFallback({ key, prompt: qaPrompt, temperature: 0.1 });
    if (pass2.ok) {
      try {
        const reviewed = validateMcqPayload(extractJsonArray(pass2.text), { exam: examName });
        if (reviewed.length >= Math.max(5, Math.floor(verifiedItems.length * 0.7))) {
          verifiedItems = reviewed;
        }
      } catch {
        // Keep Pass 1 validated items if Pass 2 JSON is malformed
      }
    }
  }

  const finalItems = groupByTopic(verifiedItems.slice(0, qCount));
  const questions = finalItems.map((q, i) => ({
    id: "q_" + Date.now() + "_" + i,
    number: "Q." + (i + 1) + "/" + finalItems.length,
    marking: examName === "SSC JE" ? "+1 / -0.25" : "+1 / -1/3",
    section: q.section,
    topic: q.topic,
    difficulty: q.difficulty,
    question: q.question,
    options: q.options,
    answer: q.answer,
    explanation: q.explanation,
    sourcePage: q.sourcePage,
    snippet: q.snippet,
    note_ref: q.note_ref
  }));

  return {
    ok: true,
    questions,
    modelUsed: pass1.model,
    mockCapped,
    notice: mockCapped ? `फिलहाल एक बार में अधिकतम ${qCount} प्रश्न ही जनरेट किए जाते हैं।` : ""
  };
}

export async function askGemini(prompt, apiKey) {
  const res = await callGeminiWithFallback({ key: cleanKey(apiKey), prompt, temperature: 0 });
  if (!res.ok) throw new Error(res.message);
  return res.text;
}
