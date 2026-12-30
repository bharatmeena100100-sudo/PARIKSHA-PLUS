export function mergeExtractedPages(pdfs = []) {
  const seen = new Set();
  const merged = [];
  let totalChunks = 0;
  let duplicatesRemoved = 0;

  for (const pdf of pdfs) {
    const pages = Array.isArray(pdf?.extractedPages) ? pdf.extractedPages : [];
    for (const p of pages) {
      totalChunks += 1;
      const norm = String(p.text || "").toLowerCase().replace(/\s+/g, " ").trim();
      const key = norm.slice(0, 160);
      if (!key || seen.has(key)) {
        duplicatesRemoved += 1;
        continue;
      }
      seen.add(key);
      merged.push({
        sourceLabel: pdf.sourceLabel || "PDF",
        fileName: pdf.name || "document.pdf",
        page: p.page || 1,
        text: p.text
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
