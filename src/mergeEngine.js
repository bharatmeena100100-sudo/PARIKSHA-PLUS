function normalizeText(text) {
  return String(text || "")
    .replace(/\s+/g, " ")
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .trim();
}

function fingerprintChunk(text) {
  return normalizeText(text)
    .normalize("NFC")
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function mergeExtractedPages(pdfs = []) {
  const seenBySource = new Map();
  const merged = [];
  let totalChunks = 0;
  let duplicatesRemoved = 0;

  const sourcePdfs = Array.isArray(pdfs) ? pdfs : [];
  for (let pdfIndex = 0; pdfIndex < sourcePdfs.length; pdfIndex += 1) {
    const pdf = sourcePdfs[pdfIndex];
    const pages = Array.isArray(pdf?.extractedPages) ? pdf.extractedPages : [];
    const sourceLabel = pdf?.sourceLabel || "PDF";
    const fileName = pdf?.name || "document.pdf";
    // Use a stable ID when available; otherwise keep each uploaded entry isolated.
    const sourceKey = pdf?.id != null ? String(pdf.id) : "pdf-index-" + pdfIndex;
    if (!seenBySource.has(sourceKey)) seenBySource.set(sourceKey, new Set());
    const seen = seenBySource.get(sourceKey);

    for (const p of pages) {
      // Preserve line boundaries until chunking; collapsing all whitespace first
      // made the newline branch unreachable and merged unrelated PDF rows.
      const rawText = String(p?.text || "")
        .replace(/[“”]/g, '"')
        .replace(/[‘’]/g, "'")
        .trim();
      if (!rawText) continue;

      const pieces = rawText
        .split(/(?<=[।.!?])\s+|\n+/)
        .map(normalizeText)
        .filter((s) => s.length >= 25);

      const chunks = pieces.length ? pieces : [rawText];
      for (const chunk of chunks) {
        totalChunks += 1;
        const fp = fingerprintChunk(chunk);
        if (!fp || seen.has(fp)) {
          duplicatesRemoved += 1;
          continue;
        }
        seen.add(fp);
        merged.push({
          id: `${pdf?.id || "pdf"}_p${p?.page || 1}_${merged.length}`,
          sourceLabel,
          fileName,
          page: p?.page || 1,
          text: chunk
        });
      }
    }
  }

  const dedupeRatio = totalChunks ? Math.round((duplicatesRemoved / totalChunks) * 100) : 0;
  return { merged, totalChunks, duplicatesRemoved, dedupeRatio };
}

export function detectConflicts(mergedChunks = []) {
  const byTopic = new Map();

  for (const item of Array.isArray(mergedChunks) ? mergedChunks : []) {
    const text = String(item?.text || "");
    const match = text.match(
      /([A-Za-z\u0900-\u097f][A-Za-z0-9\u0900-\u097f\s-]{2,40}?)\s*(?:is|=|:|का मान|है)\s*([0-9]+(?:\.[0-9]+)?\s*(?:%|mm|cm|m|km|kg|s|sec|min|mpa|kn)?)/i
    );
    if (!match) continue;

    const topic = match[1].trim().toLowerCase();
    const value = match[2].trim();
    const entry = {
      value,
      source: `${item.sourceLabel || "PDF"} p.${item.page || 1}`
    };

    if (!byTopic.has(topic)) {
      byTopic.set(topic, [entry]);
    } else {
      const list = byTopic.get(topic);
      if (!list.some((x) => x.value === value && x.source === entry.source)) {
        list.push(entry);
      }
    }
  }

  const conflicts = [];
  for (const [topic, list] of byTopic.entries()) {
    const distinctValues = [...new Set(list.map((x) => x.value))];
    if (distinctValues.length >= 2) {
      conflicts.push({
        topic,
        left: list[0],
        right: list[1]
      });
    }
  }
  return conflicts.slice(0, 10);
}
