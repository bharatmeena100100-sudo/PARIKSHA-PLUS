export function mergeExtractedPages(pdfs = []) {
  const seen = new Set();
  const merged = [];
  let totalChunks = 0;
  let duplicatesRemoved = 0;

  for (const pdf of pdfs) {
    const pages = Array.isArray(pdf?.extractedPages) ? pdf.extractedPages : [];
    for (const p of pages) {
      totalChunks += 1;
      const rawText = String(p?.text || "").replace(/\s+/g, " ").trim();
      const norm = rawText.toLowerCase();
      const key = norm.slice(0, 160);
      if (!key || seen.has(key)) {
        duplicatesRemoved += 1;
        continue;
      }
      seen.add(key);
      merged.push({
        sourceLabel: pdf.sourceLabel || "PDF",
        fileName: pdf.name || "document.pdf",
        page: p?.page || 1,
        text: rawText
      });
    }
  }

  return {
    merged,
    totalChunks,
    duplicatesRemoved,
    dedupeRatio: totalChunks ? Math.round((duplicatesRemoved / totalChunks) * 100) : 0
  };
}

export function detectConflicts(merged = []) {
  const byTopic = new Map();

  for (const item of merged) {
    const text = String(item?.text || "");
    const matches = [...text.matchAll(/\b(\d+(?:\.\d+)?\s?(?:mm|cm|m|°c|%|kn|mpa|days?))\b/gi)];
    if (!matches.length) continue;

    const topicKey = text
      .toLowerCase()
      .replace(/\d+(?:\.\d+)?\s?(?:mm|cm|m|°c|%|kn|mpa|days?)/gi, "<val>")
      .replace(/[^a-z\u0900-\u097f<> ]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 70);

    if (!topicKey) continue;
    const entry = byTopic.get(topicKey) || [];
    for (const m of matches) {
      entry.push({
        value: m[1].replace(/\s+/g, " ").trim(),
        source: `${item.sourceLabel} p.${item.page}`,
        text
      });
    }
    byTopic.set(topicKey, entry);
  }

  const conflicts = [];
  for (const [topic, entries] of byTopic.entries()) {
    const uniqueVals = [...new Map(entries.map((e) => [e.value.toLowerCase(), e])).values()];
    if (uniqueVals.length >= 2) {
      conflicts.push({
        topic,
        left: uniqueVals[0],
        right: uniqueVals[1]
      });
    }
  }
  return conflicts.slice(0, 5);
}
