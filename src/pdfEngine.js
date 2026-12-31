export const MAX_PDFS = 3;

const LABELS = ["PDF A", "PDF B", "PDF C"];

export function createInitialPdfState() {
  return [];
}

export function isLegacyHindi(text) {
  const s = String(text || "");
  if (!s.trim()) return false;
  const krutiMarkers = (s.match(/[fर््]|d|a|s|g|h|j|k|l|;/g) || []).length;
  const hasDevanagari = /[\u0900-\u097f]/.test(s);
  return !hasDevanagari && krutiMarkers > 35 && /\b(rk|ds|fd|esa|gS|dk|dh)\b/.test(s);
}

function splitPagesFromText(rawText) {
  const clean = String(rawText || "").replace(/\r\n/g, "\n").trim();
  if (!clean) return [];
  const byFormFeed = clean.split(/\f+/).map((t) => t.trim()).filter(Boolean);
  if (byFormFeed.length > 1) {
    return byFormFeed.map((text, idx) => ({ page: idx + 1, text }));
  }
  const chunkSize = 1800;
  const pages = [];
  for (let i = 0; i < clean.length; i += chunkSize) {
    pages.push({ page: pages.length + 1, text: clean.slice(i, i + chunkSize) });
  }
  return pages;
}

function detectPdfPageCount(latinText) {
  if (!latinText) return 0;
  const pageMatches = latinText.match(/\/Type\s*\/Page\b(?!\s*s)/g);
  if (pageMatches && pageMatches.length > 0) {
    return pageMatches.length;
  }
  const countMatches = [...latinText.matchAll(/\/Count\s+(\d+)/g)]
    .map((m) => Number(m[1]))
    .filter((n) => Number.isFinite(n) && n > 0 && n < 5000);
  if (countMatches.length) {
    return Math.max(...countMatches);
  }
  return 0;
}

async function extractFromFile(file) {
  if (!file) return { pages: [], detectedPageCount: 0 };
  const name = String(file.name || "").toLowerCase();
  const isTextLike =
    file.type?.startsWith("text/") ||
    name.endsWith(".txt") ||
    name.endsWith(".md") ||
    name.endsWith(".html") ||
    name.endsWith(".htm");

  if (isTextLike && typeof file.text === "function") {
    const raw = await file.text();
    const pages = splitPagesFromText(raw);
    return { pages, detectedPageCount: pages.length };
  }

  if (typeof file.arrayBuffer === "function") {
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    const latin = new TextDecoder("latin1").decode(bytes);
    const detectedPageCount = detectPdfPageCount(latin);

    const matches = [...latin.matchAll(/\(([^()\\]{4,240})\)/g)]
      .map((m) => m[1].replace(/\\[nrt()\\]/g, " ").trim())
      .filter((t) => /[A-Za-z0-9\u0900-\u097f]{3,}/.test(t));
    const joined = matches.join(" ").trim();
    const readableChars = (joined.match(/[A-Za-z\u0900-\u097f]/g) || []).length;

    if (readableChars >= 120) {
      const pages = splitPagesFromText(joined);
      return {
        pages,
        detectedPageCount: detectedPageCount || pages.length
      };
    }
    return { pages: [], detectedPageCount };
  }
  return { pages: [], detectedPageCount: 0 };
}

export async function addPdfFile(pdfs = [], file) {
  const current = Array.isArray(pdfs) ? pdfs : [];
  if (current.length >= MAX_PDFS) {
    return { ok: false, pdfs: current, message: "Maximum 3 PDFs allowed." };
  }
  const { pages: extractedPages, detectedPageCount } = await extractFromFile(file);
  const pageCount = detectedPageCount || extractedPages.length || 1;
  const sourceLabel = LABELS[current.length] || `PDF ${current.length + 1}`;
  const entry = {
    id: `pdf_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    name: file.name || "uploaded.pdf",
    pages: pageCount,
    range: `Pages 1–${pageCount}`,
    sourceLabel,
    file,
    extractedPages,
    statusText: extractedPages.length
      ? `${extractedPages.length} chunks text ready`
      : "Scanned/image PDF — .txt या छोटा text PDF दें"
  };
  return { ok: true, pdfs: [...current, entry] };
}

export function removePdfById(pdfs = [], id) {
  const filtered = (Array.isArray(pdfs) ? pdfs : []).filter((p) => p.id !== id);
  return filtered.map((p, idx) => ({ ...p, sourceLabel: LABELS[idx] || `PDF ${idx + 1}` }));
}

export async function updatePdfRange(pdfs = [], id, nextRange) {
  const range = String(nextRange || "").trim();
  return (Array.isArray(pdfs) ? pdfs : []).map((p) => (p.id === id ? { ...p, range } : p));
}
