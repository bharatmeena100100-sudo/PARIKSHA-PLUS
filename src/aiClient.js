export function validateMcqPayload(items) {
  if (!Array.isArray(items)) return [];
  return items.filter(
    (q) =>
      q &&
      typeof q.question === "string" &&
      Array.isArray(q.options) &&
      q.options.length === 4 &&
      typeof q.sourcePage === "string"
  );
}

export async function generateMockQuestions({ exam, mode, pdfs, apiKey }) {
  const fallback = [
    {
      id: "q_14",
      number: "Q.14/120",
      marking: "+1 / -0.25",
      question:
        "As per IS 800:2007, the maximum effective slenderness ratio of a compression member carrying dead and imposed loads is:",
      options: [
        { key: "A", text: "180" },
        { key: "B", text: "250" },
        { key: "C", text: "350" },
        { key: "D", text: "400" }
      ],
      answer: "A",
      sourcePage: "PDF A p.52",
      snippet: "IS 800 Table 3: compression member under dead and imposed loads, KL/r limit 180."
    }
  ];

  // Offline / no-BYOK preview mode returns grounded sample question safely
  if (!apiKey) {
    return { ok: false, reason: "no_key", exam, mode, count: pdfs?.length || 0, questions: fallback };
  }

  return { ok: true, reason: "ready_for_proxy", exam, mode, count: pdfs?.length || 0, questions: fallback };
}

