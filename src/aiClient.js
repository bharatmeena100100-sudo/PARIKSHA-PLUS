export const GEMINI_MODEL = "gemini-2.5-flash";
const FALLBACK_MODELS = [GEMINI_MODEL, "gemini-2.5-flash-lite", "gemini-3.5-flash-lite"];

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

function sanitizeApiKey(rawKey) {
  const cleaned = String(rawKey || "")
    .trim()
    .replace(/^['"]|['"]$/g, "");
  const match = cleaned.match(/AIza[0-9A-Za-z_-]{20,}/);
  if (match) return match[0];
  if (/^https?:\/\//i.test(cleaned) || /[[\]\s]/.test(cleaned)) return "";
  return cleaned;
}

function buildPdfContext(pdfs) {
  const parts = [];
  for (const pdf of pdfs || []) {
    if (!Array.isArray(pdf?.extractedPages) || !pdf.extractedPages.length) continue;
    for (const p of pdf.extractedPages.slice(0, 8)) {
      const label = pdf.sourceLabel || "PDF";
      const name = pdf.name || "document.pdf";
      const pageNum = p?.page || 1;
      const text = String(p?.text || "").slice(0, 900);
      if (text) parts.push("[" + label + " • " + name + " • p." + pageNum + "] " + text);
    }
  }
  return parts.join("\n\n").slice(0, 12000);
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

export async function generateMockQuestions({ exam, mode, count, pdfs, apiKey }) {
  const key = sanitizeApiKey(apiKey);
  if (!key) {
    return {
      ok: false,
      reason: "no_key",
      message: "सही Gemini API Key डालें (AIza... वाली key, URL या टोकन नहीं)।"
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

  const qCount = Math.max(5, Math.min(Number(count) || 15, 15));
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

  let lastError = "";
  let data = null;

  for (const rawModel of FALLBACK_MODELS) {
    const model = String(rawModel || "")
      .trim()
      .replace(/[^a-zA-Z0-9._-]/g, "");
    if (!model) continue;

    const url =
      "[https://generativelanguage.googleapis.com/v1beta/models/](https://generativelanguage.googleapis.com/v1beta/models/)" +
      model +
      ":generateContent?key=" +
      encodeURIComponent(key);

    if (!url.startsWith("[https://generativelanguage.googleapis.com/](https://generativelanguage.googleapis.com/)")) {
      return { ok: false, reason: "bad_url", message: "गलत API URL बना है।" };
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 45000);

    let res;
    try {
      res = await fetch(url, {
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
      const isAbort = err?.name === "AbortError";
      lastError = isAbort
        ? "Timeout on " + model + " (45s). कम पेज या छोटा टेस्ट try करें।"
        : "Network error on " + model + ": " + String(err?.message || err).slice(0, 120);
      continue;
    }
    clearTimeout(timeoutId);

    if (res.ok) {
      data = await res.json();
      break;
    }

    const errText = await res.text().catch(() => "");
    const cleanErr = errText.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    lastError = "API Error (" + res.status + " on " + model + "): " + cleanErr.slice(0, 140);
    if (res.status === 401 || res.status === 403) break;
  }

  if (!data) {
    return { ok: false, reason: "api_error", message: lastError || "API request failed." };
  }

  const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text || "[]";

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
