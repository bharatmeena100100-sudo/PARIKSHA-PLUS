import * as pdfjsLib from "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.6.82/build/pdf.min.mjs";

pdfjsLib.GlobalWorkerOptions.workerSrc =
  "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.6.82/build/pdf.worker.min.mjs";

export const MAX_PDFS = 3;

export function createInitialPdfState() {
  return [];
}

export function parsePageRange(rangeStr, totalPages) {
  const matches = String(rangeStr || "").match(/\d+/g);
  if (!matches || matches.length === 0) {
    return { start: 1, end: Math.min(totalPages, 20) };
  }
  const start = Math.max(1, Math.min(totalPages, Number(matches[0]) || 1));
  const end = Math.max(start, Math.min(totalPages, Number(matches[1] ?? matches[0]) || start));
  return { start, end };
}

export async function extractPdfPagesText(file, rangeText = "Pages 1–20") {
  const buffer = await file.arrayBuffer();
  const doc = await pdfjsLib.getDocument({ data: buffer }).promise;
  const totalPages = doc.numPages || 1;
  const { start, end } = parsePageRange(rangeText, totalPages);

  const pages = [];
  for (let p = start; p <= end; p += 1) {
    const page = await doc.getPage(p);
    const content = await page.getTextContent();
    const text = content.items
      .map((item) => ("str" in item ? item.str : ""))
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    if (text) pages.push({ page: p, text });
  }

  return { totalPages, pages };
}

export async function addPdfFile(pdfs, file) {
  if (!file) return { ok: false, reason: "no_file", pdfs };
  if (pdfs.length >= MAX_PDFS) return { ok: false, reason: "limit", pdfs };

  const cleanName = file.name.replace(/\s+/g, "_");
  const nextIndex = pdfs.length + 1;
  const defaultRange = "Pages 1–20";

  let totalPages = 1;
  let extractedPages = [];
  try {
    const parsed = await extractPdfPagesText(file, defaultRange);
    totalPages = parsed.totalPages;
    extractedPages = parsed.pages;
  } catch {
    extractedPages = [];
  }

  const item = {
    id: `pdf_${Date.now()}_${nextIndex}`,
    name: cleanName,
    pages: totalPages,
    range: `Pages 1–${Math.min(totalPages, 20)}`,
    sourceLabel: `PDF ${String.fromCharCode(64 + nextIndex)}`,
    file,
    extractedPages
  };

  return { ok: true, pdfs: [...pdfs, item] };
}

export function removePdfById(pdfs, id) {
  return pdfs.filter((item) => item.id !== id);
}

export async function updatePdfRange(pdfs, id, rangeText) {
  const trimmed = (rangeText || "").trim();
  if (!trimmed) return pdfs;

  const out = [];
  for (const item of pdfs) {
    if (item.id !== id) {
      out.push(item);
      continue;
    }
    let pages = item.pages || 1;
    let extractedPages = item.extractedPages || [];
    if (item.file) {
      try {
        const parsed = await extractPdfPagesText(item.file, trimmed);
        pages = parsed.totalPages;
        extractedPages = parsed.pages;
      } catch {
        // keep existing extractedPages
      }
    }
    out.push({ ...item, range: trimmed, pages, extractedPages });
  }
  return out;
}
