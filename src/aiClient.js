const GEMINI_MODEL = "gemini-3.5-flash-lite";

export function validateMcqPayload(items) {
  if (!Array.isArray(items)) return [];
  return items.filter(
    (q) =>
      q &&
      typeof q.question === "string" &&
      Array.isArray(q.options) &&
      q.options.length === 4 &&
      ["A", "B", "C", "D"].includes(q.answer) &&
      typeof q.sourcePage === "string"
  );
}

function buildPdfContext(pdfs) {
  const parts = [];
  for (const pdf of pdfs || []) {
    if (!Array.isArray(pdf.extractedPages) || !pdf.extractedPages.length) continue;
    for (const p of pdf.extractedPages.slice(0, 12)) {
      parts.push(`[${pdf.sourceLabel} • ${pdf.name} • p.${p.page}] ${p.text.slice(0, 1200)}`);
    }
  }
  return parts.join("\n\n").slice(0, 24000);
}

export async function generateMockQuestions({ exam, mode, count, pdfs, apiKey }) {
  const key = (apiKey || "").trim();
  if (!key) {
    return { ok: false, reason: "no_key", message: "पहले API Key डालें और Save करें।" };
  }

  const context = buildPdfContext(pdfs);
  if (!context) {
    return {
      ok: false,
      reason: "no_pdf_text",
      message: "PDF से टेक्स्ट नहीं निकल पाया (स्कैन/इमेज PDF हो सकती है या दोबारा अपलोड करें)।"
    };
  }

  const qCount = Math.max(5, Math.min(Number(count) || 15, 25));
  const prompt = `
Generate ${qCount} MCQs strictly from the PDF CONTEXT below for ${exam} (${mode} mode).
Use the same language as the PDF CONTEXT.
Return ONLY a valid JSON array:
[
  {
    "question": "...",
    "options": [
      {"key": "A", "text": "..."},
      {"key": "B", "text": "..."},
      {"key": "C", "text": "..."},
      {"key": "D", "text": "..."}
    ],
    "answer": "A",
    "sourcePage": "PDF A p.1",
    "snippet": "short quote from context"
  }
]

PDF CONTEXT:
${context}
`.trim();

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${encodeURIComponent(
    key
  )}`;

  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.2, responseMimeType: "application/json" }
    })
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    return { ok: false, reason: "api_error", message: `API Error (${res.status}): ${errText.slice(0, 180)}` };
  }

  const data = await res.json();
  const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text || "[]";

  let parsed = [];
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, reason: "parse_error", message: "AI का रिस्पॉन्स JSON में नहीं आया।" };
  }

  const questions = validateMcqPayload(parsed).map((q, i) => ({
    id: `q_${Date.now()}_${i}`,
    number: `Q.${i + 1}/${count}`,
    marking: "+1 / -0.25",
    question: q.question,
    options: q.options,
    answer: q.answer,
    sourcePage: q.sourcePage,
    snippet: q.snippet || ""
  }));

  if (!questions.length) {
    return { ok: false, reason: "empty", message: "PDF टेक्स्ट से वैध सवाल नहीं बन पाए।" };
  }

  return { ok: true, questions };
}
