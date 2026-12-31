import * as pdfjsLib from "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.6.82/build/pdf.min.mjs";

pdfjsLib.GlobalWorkerOptions.workerSrc =
  "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.6.82/build/pdf.worker.min.mjs";

export const MAX_PDFS = 3;

export function createInitialPdfState() {
  return [];
}

export function detectFileKind(file) {
  const name = (file?.name || "").toLowerCase();
  const mime = (file?.type || "").toLowerCase();

  if (mime.startsWith("image/") || /\.(png|jpe?g|webp|gif|bmp|tiff?)$/.test(name)) {
    return { kind: "image", label: "Image file", status: "Image file — text not available" };
  }
  if (mime.includes("html") || /\.(html?|xhtml)$/.test(name)) {
    return { kind: "html", label: "HTML file", status: "HTML file — text not available" };
  }
  if (mime.includes("pdf") || name.endsWith(".pdf")) {
    return { kind: "pdf", label: "PDF file", status: "PDF uploaded" };
  }
  if (mime.startsWith("text/") || /\.(txt|md|csv|json|log)$/.test(name)) {
    return { kind: "text", label: "Text file", status: "Text file ready" };
  }
  const ext = name.includes(".") ? name.split(".").pop().toUpperCase() : "Unknown";
  return {
    kind: "other",
    label: `${ext} file`,
    status: `${ext} file — text not available`
  };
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

const PHONE = /(\+91[\s-]?)?\b[6-9]\d{4}[\s-]?\d{5}\b/;
const CONTACT = /(https?:\/\/|www\.)\S+|\S+@\S+\.\w+/gi;
const STREET = /\b(vihar|chauraha|bypass|colony|floor|plot no|shop no|opp\.)/i;
const PLACE = /\b(vihar|chauraha|bypass|colony|floor|nagar|road|marg|circle|near|jaipur|jodhpur|kota|sikar)\b|\b3\d{5}\b/gi;
const BANNER = /\b(classes|coaching|academy)\b/i;
const FRONT_HEADING = /^(syllabus|index|contents|table of contents|विषय[\s-]*सूची|अनुक्रमणिका|पाठ्यक्रम|fo"k; lwph|vuqØef.kdk|ikBîØe)\b/i;

// Short lines only, so a long line of real content is never dropped whole.
export function isNoiseLine(line) {
  if (line.length > 160) return false;
  if (PHONE.test(line)) return true;
  if (STREET.test(line) && (line.match(PLACE) || []).length >= 2) return true;
  return line.length < 80 && BANNER.test(line);
}

// KrutiDev-style legacy Hindi fonts extract as Latin gibberish.
export function isLegacyHindi(text) {
  const hits = String(text || "").match(/(^|\s)(gS|gSa|dks|esa|vkSj|ds|dk|dh|Fkk|FkkA)(?=\s|$)/g) || [];
  return hits.length >= 2;
}

// Syllabus / index pages near the start of a book.
function isFrontMatter({ page, lines }) {
  if (page > 10) return false;
  if (lines.slice(0, 5).some((l) => FRONT_HEADING.test(l))) return true;
  const numbered = lines.filter((l) => /\D\s\d{1,3}(\s*[-–]\s*\d{1,3})?$/.test(l)).length;
  return lines.length >= 8 && numbered / lines.length >= 0.4;
}

// Drops running headers/footers, coaching banners, addresses, contact details and front matter.
export function cleanPages(raw) {
  const norm = (l) => l.toLowerCase().replace(/\d+/g, "#");
  const seen = new Map();
  for (const { lines } of raw) {
    for (const k of new Set(lines.map(norm))) seen.set(k, (seen.get(k) || 0) + 1);
  }
  const limit = Math.max(3, Math.ceil(raw.length * 0.5));
  const body = raw.filter((p) => !isFrontMatter(p));
  return (body.length ? body : raw)
    .map(({ page, lines }) => ({
      page,
      text: lines
        .filter((l) => !(l.length < 100 && seen.get(norm(l)) >= limit))
        .filter((l) => !isNoiseLine(l))
        .filter((l) => !/^(page\s*)?\d+(\s*(of|\/)\s*\d+)?$/i.test(l) && !/\.{4,}\s*\d+$/.test(l))
        .join(" ")
        .replace(CONTACT, "")
        .normalize("NFC")
        .trim()
    }))
    .filter((p) => p.text);
}

export async function extractPdfPagesText(file, rangeText = "Pages 1–20") {
  const buffer = await file.arrayBuffer();
  const doc = await pdfjsLib.getDocument({ data: buffer }).promise;
  const totalPages = doc.numPages || 1;
  const { start, end } = parsePageRange(rangeText, totalPages);

  const raw = [];
  for (let p = start; p <= end; p += 1) {
    const page = await doc.getPage(p);
    const content = await page.getTextContent();
    const lines = content.items
      .map((item) => ("str" in item ? item.str + (item.hasEOL ? "\n" : " ") : ""))
      .join("")
      .split("\n")
      .map((l) => l.replace(/\s+/g, " ").trim())
      .filter(Boolean);
    raw.push({ page: p, lines });
  }
  const pages = cleanPages(raw);

  return { totalPages, pages };
}

export async function addPdfFile(pdfs, file) {
  if (!file) return { ok: false, reason: "no_file", pdfs };
  if (pdfs.length >= MAX_PDFS) return { ok: false, reason: "limit", pdfs };

  const cleanName = file.name.replace(/\s+/g, "_");
  const nextIndex = pdfs.length + 1;
  const info = detectFileKind(file);

  let totalPages = 1;
  let range = "N/A";
  let extractedPages = [];
  let statusText = info.status;

  if (info.kind === "pdf") {
    range = "Pages 1–20";
    try {
      const parsed = await extractPdfPagesText(file, range);
      totalPages = parsed.totalPages;
      extractedPages = parsed.pages;
      range = `Pages 1–${Math.min(totalPages, 20)}`;
      statusText =
        extractedPages.length > 0
          ? `${extractedPages.length}p text ready`
          : "Scanned/image PDF — text not available";
    } catch {
      extractedPages = [];
      statusText = "PDF unreadable — text not available";
    }
  } else if (info.kind === "text") {
    try {
      const raw = (await file.text()).replace(/\s+/g, " ").trim();
      if (raw) {
        extractedPages = [{ page: 1, text: raw }];
        statusText = "text ready";
      } else {
        statusText = "Empty text file — text not available";
      }
    } catch {
      statusText = "Text file — text not available";
    }
  }

  const item = {
    id: `pdf_${Date.now()}_${nextIndex}`,
    name: cleanName,
    kind: info.kind,
    kindLabel: info.label,
    statusText,
    pages: totalPages,
    range,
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
    if (item.kind !== "pdf" || !item.file) {
      out.push({ ...item, range: trimmed });
      continue;
    }
    let pages = item.pages || 1;
    let extractedPages = item.extractedPages || [];
    let statusText = item.statusText;
    try {
      const parsed = await extractPdfPagesText(item.file, trimmed);
      pages = parsed.totalPages;
      extractedPages = parsed.pages;
      statusText =
        extractedPages.length > 0
          ? `${extractedPages.length}p text ready`
          : "Scanned/image PDF — text not available";
    } catch {
      statusText = "PDF unreadable — text not available";
    }
    out.push({ ...item, range: trimmed, pages, extractedPages, statusText });
  }
  return out;
}
