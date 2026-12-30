export const GEMINI_MODEL = "gemini-3.5-flash-lite";
const FALLBACK_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-2.5-flash",
  "gemini-2.5-flash-lite"
];

export function validateMcqPayload(items) {
  if (!Array.isArray(items)) return [];
  return items.filter(
    (q) =>
      q &&
      typeof q.question === "string" &&
      q.question.trim().length > 0 &&
      Array.isArray(q.options) &&
      q.options.length === 4 &&
      q.options.every(
        (opt) => opt && ["A", "B", "C", "D"].includes(opt.key) && typeof opt.text === "string"
      ) &&
      ["A", "B", "C", "D"].includes(q.answer) &&
      typeof q.sourcePage === "string"
  );
}

function cleanKey(rawKey) {
  return String(rawKey || "")
    .trim()
    .replace(/^['"]|['"]$/g, "")
    .replace(/\s+/g, "");
}

function buildPdfContext(pdfs) {
  const parts = [];
  for (const pdf of pdfs || []) {
    if (!Array.isArray(pdf?.extractedPages) || !pdf.extractedPages.length) continue;
    for (const p of pdf.extractedPages.slice(0, 6)) {
      const label = pdf.sourceLabel || "PDF";
      const name = pdf.name || "document.pdf";
      const pageNum = p?.page || 1;
      const text = String(p?.text || "").slice(0, 750);
      if (text) parts.push("[" + label + " • " + name + " • p." + pageNum + "] " + text);
    }
  }
  return parts.join("\n\n").slice(0, 9000);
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

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function generateMockQuestions({ exam, mode, count, pdfs, apiKey }) {
  const key = cleanKey(apiKey);
  if (!key || key.length < 15 || key.indexOf("http") === 0) {
    return {
      ok: false,
      reason: "no_key",
      message: "कृपया Progress → API Key (BYOK) में सही Gemini API Key पेस्ट करके Save करें।"
    };
  }

  const context = buildPdfContext(pdfs);
  if (!context) {
    return {
      ok: false,
      reason: "no_pdf_text",
      message: "PDF से टेक्स्ट नहीं निकल पाया (पेज रीलोड के बाद PDF दोबारा अपलोड करें या स्कैन/इमेज PDF न हो)।"
    };
  }

  const qCount = Math.max(5, Math.min(Number(count) || 10, 12));
  const prompt = [
    "Generate " + qCount + " MCQs strictly from the PDF CONTEXT below for " + exam + " (" + mode + " mode).",
    "Use the same language as the PDF CONTEXT.",
    "Return ONLY a valid JSON array:",
    "[",
    '  {"question":"...","options":[{"key":"A","text":"..."},{"key":"B","text":"..."},{"key":"C","text":"..."},{"key":"D","text":"..."}],"answer":"A","sourcePage":"PDF A p.1","snippet":"short quote from context"}',
    "]",
    "PDF CONTEXT:",
    context
  ].join("\n");

  const host = "https://" + "generativelanguage.googleapis.com";
  let lastError = "";
  let data = null;

  for (const rawModel of FALLBACK_MODELS) {
    const model = String(rawModel || "")
      .trim()
      .replace(/[^a-zA-Z0-9._-]/g, "");
    if (!model) continue;

    const endpoint =
      host +
      "/v1beta/models/" +
      model +
      ":generateContent?key=" +
      encodeURIComponent(key);

    const maxAttempts = 2;
    let modelOk = false;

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
            generationConfig: { temperature: 0.2, responseMimeType: "application/json" }
          })
        });
      } catch (err) {
        clearTimeout(timeoutId);
        const isAbort = err && err.name === "AbortError";
        lastError = isAbort
          ? "Timeout on " + model + " (45s). कम पेज या छोटा टेस्ट try करें।"
          : "Network error on " + model + ": " + String((err && err.message) || err).slice(0, 120);
        if (attempt < maxAttempts) {
          await sleep(1500 * attempt);
          continue;
        }
        break;
      }
      clearTimeout(timeoutId);

      if (res.ok) {
        data = await res.json();
        modelOk = true;
        break;
      }

      const errText = await res.text().catch(() => "");
      const cleanErr = errText.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
      lastError = "API Error (" + res.status + " on " + model + "): " + cleanErr.slice(0, 140);

      if (res.status === 401 || res.status === 403) {
        return { ok: false, reason: "auth_error", message: lastError };
      }

      if ((res.status === 503 || res.status === 429 || res.status >= 500) && attempt < maxAttempts) {
        await sleep(1500 * attempt);
        continue;
      }

      break;
    }

    if (modelOk) break;
  }

  if (!data) {
    return {
      ok: false,
      reason: "api_error",
      message: (lastError || "API request failed.") + " (थोड़ी देर बाद दोबारा कोशिश करें।)"
    };
  }

  const raw =
    (data &&
      data.candidates &&
      data.candidates[0] &&
      data.candidates[0].content &&
      data.candidates[0].content.parts &&
      data.candidates[0].content.parts[0] &&
      data.candidates[0].content.parts[0].text) ||
    "[]";

  let parsed = [];
  try {
    parsed = extractJsonArray(raw);
  } catch {
    return { ok: false, reason: "parse_error", message: "AI का रिस्पॉन्स JSON में नहीं आया।" };
  }

  const questions = validateMcqPayload(parsed).map((q, i) => ({
    id: "q_" + Date.now() + "_" + i,
    number: "Q." + (i + 1) + "/" + qCount,
    marking: "+1 / -0.25",
    question: q.question.trim(),
    options: q.options,
    answer: q.answer,
    sourcePage: q.sourcePage.trim(),
    snippet: (q.snippet || "").trim()
  }));

  if (!questions.length) {
    return { ok: false, reason: "empty", message: "PDF टेक्स्ट से वैध सवाल नहीं बन पाए।" };
  }

  return { ok: true, questions };
}
