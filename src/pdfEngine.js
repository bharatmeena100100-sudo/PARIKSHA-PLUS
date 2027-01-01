export const MAX_PDFS = 3;
export const PDF_ENGINE_VERSION = "2.1.0";
export const DEFAULT_PAGE_BATCH_SIZE = 12;

export function createInitialPdfState() {
  return [];
}

export function detectFileKind(file) {
  const name = (file?.name || "").toLowerCase();
  const mime = (file?.type || "").toLowerCase();

  if (mime.startsWith("image/") || /\.(png|jpe?g|webp|gif|bmp|tiff?)$/.test(name)) {
    return { kind: "image", label: "Image file", status: "Image file — OCR required" };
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

// Supports "All pages", "Pages 1-20", "1-20", Hindi labels,
// Devanagari numerals, and single-page ranges. Invalid input is never
// silently interpreted as "all pages".
export function parsePageRange(rangeStr, totalPages) {
  const total = Math.max(1, Number(totalPages) || 1);
  const value = String(rangeStr || "").trim().toLowerCase();

  if (!value || /^(?:all|all\s+pages?|सभी(?:\s+पेज)?)$/.test(value)) {
    return { start: 1, end: total, valid: true };
  }

  const normalizedValue = value
    .replace(/[०-९]/g, digit => String("०१२३४५६७८९".indexOf(digit)))
    .replace(/[‐‑‒–—]/g, "-")
    .trim();
  const match = normalizedValue.match(/^(?:(?:pages?|पेज)\s*)?(\d+)(?:\s*-\s*(\d+))?$/u);

  if (!match) {
    return { start: 1, end: total, valid: false };
  }

  const firstValue = Number(match[1]);
  const secondValue = Number(match[2] ?? match[1]);
  if (!Number.isSafeInteger(firstValue) || !Number.isSafeInteger(secondValue) ||
      firstValue < 1 || secondValue < 1) {
    return { start: 1, end: total, valid: false };
  }

  const first = Math.max(1, Math.min(total, firstValue));
  const second = Math.max(1, Math.min(total, secondValue));
  return { start: Math.min(first, second), end: Math.max(first, second), valid: true };
}

const PHONE = /(\+91[\s-]?)?\b[6-9]\d{4}[\s-]?\d{5}\b/;
const CONTACT = /(https?:\/\/|www\.)\S+|\S+@\S+\.\w+/gi;
const STREET = /\b(vihar|chauraha|bypass|colony|floor|plot no|shop no|opp\.)/i;
const PLACE = /\b(vihar|chauraha|bypass|colony|floor|nagar|road|marg|circle|near|jaipur|jodhpur|kota|sikar)\b|\b3\d{5}\b/gi;
const BANNER = /\b(classes|coaching|academy)\b/i;

// Avoid \\b after Devanagari: JavaScript word boundaries are ASCII-oriented
// and can fail to recognize Hindi contents headings at the start of a page.
const FRONT_HEADING =
  /^(?:syllabus|index|contents|table of contents|विषय[\s-]*सूची|अनुक्रमणिका|पाठ्यक्रम)(?=$|[\s:：.\-–—])/i;

export function isNoiseLine(line) {
  if (line.length > 160) return false;
  if (PHONE.test(line)) return true;
  if (STREET.test(line) && (line.match(PLACE) || []).length >= 2) return true;
  return line.length < 80 && BANNER.test(line);
}

export function isLegacyHindi(text) {
  const value = String(text || "");
  const hits =
    value.match(/(?:^|[^A-Za-z])(?:ikB~?;?Øe|izeq\[k|Hkw&|foHkkx|jktLFkku|tyok;q|izns'k|vkSj|gSa?|dks|esa|ds|dk|dh|FkkA?)(?=$|[^A-Za-z])/gi) || [];

  return hits.length >= 2;
}

// Same rule the question generator uses to drop a page.
export function isSkippedPage(text, quality) {
  const value = String(text || "").replace(/\s+/g, " ").trim();
  return value.length < 25 || Boolean(quality?.legacyHindiFont) || isLegacyHindi(value);
}

export function getChapterSkipInfo(chapter, pages = [], pageQuality = []) {
  const textOf = new Map(pages.map(p => [p.page, p.text]));
  const qualityOf = new Map(pageQuality.map(q => [q.page, q]));
  let total = 0, skipped = 0, weak = 0;
  for (let n = Number(chapter.startPage); n <= Number(chapter.endPage); n++) {
    total++;
    const quality = qualityOf.get(n);
    if (isSkippedPage(textOf.get(n), quality)) skipped++;
    else if (quality && !quality.usable) weak++;
  }
  return { total, skipped, weak };
}

export function isLegacyHindiFont(fontName) {
  const value = String(fontName || "");
  return /(?:kruti\s*dev|krutidev|dev\s*lys|devlys|chanakya|shusha|walkman|akruti)/i.test(value);
}

function isFrontMatter({ page, lines }) {
  if (page > 10) return false;

  if (lines.slice(0, 5).some((line) => FRONT_HEADING.test(line))) {
    return true;
  }

  // Do not infer a contents page merely because many factual/data lines
  // end in numbers. Require repeated dotted leaders, a strong TOC signal.
  const tocRows = lines.filter((line) =>
    /(?:\.{2,}|…{2,}|\s\|\s*)[०-९\d]{1,4}\s*$/.test(line)
  ).length;

  return lines.length >= 8 && tocRows >= 3 && tocRows / lines.length >= 0.3;
}

export function getExcludedFrontMatterPageNumbers(rawPages) {
  const pages = Array.isArray(rawPages) ? rawPages : [];
  const hasBodyPages = pages.some(page => !isFrontMatter(page));
  return new Set(
    hasBodyPages
      ? pages.filter(page => isFrontMatter(page)).map(page => page.page)
      : []
  );
}

export function cleanPages(raw) {
  const normalize = (line) =>
    line.toLowerCase().replace(/\d+/g, "#").trim();

  // Repeated text is only treated as a running header/footer when it
  // repeatedly appears at a page edge. Repeated facts or labels in the body
  // must remain available to question generation.
  const edgeSeen = new Map();
  for (const { lines } of raw) {
    const edgeLines = new Set([
      ...lines.slice(0, 3),
      ...lines.slice(-2)
    ].map(normalize));
    for (const key of edgeLines) {
      if (!key) continue;
      edgeSeen.set(key, (edgeSeen.get(key) || 0) + 1);
    }
  }

  const limit = Math.max(3, Math.ceil(raw.length * 0.5));
  const body = raw.filter((page) => !isFrontMatter(page));
  const source = body.length ? body : raw;

  return source
    .map(({ page, lines }) => ({
      page,
      text: lines
        .filter((line, index) => {
          const key = normalize(line);
          const isPageEdge = index < 3 || index >= Math.max(0, lines.length - 2);
          return !(isPageEdge && line.length < 100 && edgeSeen.get(key) >= limit);
        })
        .filter((line) => !isNoiseLine(line))
        .filter(
          (line) =>
            !/^(page\s*)?\d+(\s*(of|\/)\s*\d+)?$/i.test(line) &&
            !/(?:\.{4,}|…{2,}|\s\|\s*)\s*[०-९\d]{1,4}$/.test(line)
        )
        .join(" ")
        .replace(CONTACT, "")
        .normalize("NFC")
        .replace(/\s+/g, " ")
        .trim()
    }))
    .filter((page) => page.text);
}

// Detect likely chapter/unit headings from extracted text.
function looksLikeChapterHeading(line) {
  const value = String(line || "").trim();

  if (value.length < 3 || value.length > 110) return false;

  // TOC rows often resemble numbered headings; dotted leaders followed by a
  // printed page number are navigation entries, not chapter starts.
  if (/(?:\.{2,}|…{2,})\s*[०-९\d]{1,4}\s*$/.test(value)) return false;

  const patterns = [
    /^(chapter|unit|lesson|module)\s*[-.:]?\s*\d+/i,
    /^(अध्याय|इकाई|पाठ|खंड)\s*[-.:]?\s*[\d०-९]+/,
    /^[०-९\d]+\s*[.)-]\s*.{3,90}$/,
    /^(भाग|प्रकरण)\s*[-.:]?\s*[\d०-९]+/
  ];

  return patterns.some((pattern) => pattern.test(value));
}

function cleanHeading(line) {
  return String(line || "")
    .replace(/\s+/g, " ")
    .replace(/^[\d०-९]+[.)-]\s*/, "")
    .trim()
    .slice(0, 100);
}

// Prefer PDF bookmarks/outline when available.
export async function detectOutlineChapters(doc, signal) {
  const cancelled = () => signal?.aborted;
  try {
    if (cancelled()) throw new Error("PDF extraction cancelled");
    const outline = await doc.getOutline();
    if (cancelled()) throw new Error("PDF extraction cancelled");
    if (!Array.isArray(outline) || !outline.length) return [];

    // Only top-level bookmarks define chapters. Nested bookmarks are usually
    // subtopics/sections and would otherwise fragment one chapter into many.
    const found = [];
    for (const item of outline) {
      if (cancelled()) throw new Error("PDF extraction cancelled");
      if (!item?.title || !item.dest) continue;
      try {
        const destination =
          typeof item.dest === "string"
            ? await doc.getDestination(item.dest)
            : item.dest;
        if (cancelled()) throw new Error("PDF extraction cancelled");

        if (!destination?.[0]) continue;
        const pageIndex = await doc.getPageIndex(destination[0]);
        if (cancelled()) throw new Error("PDF extraction cancelled");
        const title = cleanHeading(item.title);
        if (title && pageIndex >= 0 && pageIndex < doc.numPages) {
          found.push({ title, startPage: pageIndex + 1 });
        }
      } catch (error) {
        if (cancelled()) throw new Error("PDF extraction cancelled");
        // Ignore invalid bookmark destinations.
      }
    }

    return found.sort((a, b) => a.startPage - b.startPage);
  } catch (error) {
    if (cancelled()) throw new Error("PDF extraction cancelled");
    return [];
  }
}

// Read a table of contents only when its chapter titles can be matched
// back to real page text. Printed page numbers are intentionally not trusted:
// PDFs often contain covers/prefaces that shift physical page numbering.
function normalizeChapterMatch(value) {
  return String(value || "")
    .toLocaleLowerCase()
    .normalize("NFC")
    .replace(/[०-९]/g, digit => String("०१२३४५६७८९".indexOf(digit)))
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim();
}

export function detectTocChapters(rawPages, totalPages) {
  const tocEntries = [];
  const tocPageNumbers = new Set();
  const tocPageLimit = Math.min(30, Math.max(8, Math.ceil(totalPages * 0.15)));

  for (const page of rawPages) {
    if (page.page > tocPageLimit) continue;
    for (const rawLine of page.lines) {
      // Keep alignment whitespace: collapsing it before matching made the
      // two-column TOC separator branch impossible to reach.
      const line = String(rawLine || "").trim();
      const match = line.match(/^(.{3,100}?)\s*(?:\.{2,}|…{2,})\s*([०-९\d]{1,4})\s*$/);
      // PDF text reconstruction may collapse visual alignment whitespace.
      // A pipe is inserted for repeated aligned cells, so accept it as a
      // conservative TOC title/page separator as well.
      const alignedCellMatch = line.match(/^(.{3,90}?)\s*\|\s*([०-९\d]{1,4})\s*$/);
      // Without dotted leaders or a reconstructed cell separator, require
      // an actual aligned gap before the page number.
      const simpleMatch = match || alignedCellMatch || line.match(/^(.{3,90}?)\s{2,}([०-९\d]{1,4})\s*$/);
      if (!simpleMatch) continue;

      const title = simpleMatch[1]
        .replace(/^[•▪◦\-–—\s]+/, "")
        .replace(/^(contents|विषय[- ]?सूची|अनुक्रमणिका)\s*/i, "")
        .trim();
      const printedPage = Number(simpleMatch[2].replace(/[०-९]/g, digit => String("०१२३४५६७८९".indexOf(digit))));
      const key = normalizeChapterMatch(title);
      // Printed pagination can exceed or differ from physical PDF pages (front matter, reprints).
      // It is only a syntax check; matched physical page text determines the chapter start.
      if (title.length < 3 || !key || printedPage < 1) continue;
      if (/^(contents|index|syllabus|विषय सूची|अनुक्रमणिका)$/.test(key)) continue;
      tocEntries.push({ title: cleanHeading(title), key });
      tocPageNumbers.add(page.page);
    }
  }

  const uniqueEntries = [];
  const seen = new Set();
  for (const entry of tocEntries) {
    if (seen.has(entry.key)) continue;
    seen.add(entry.key);
    uniqueEntries.push(entry);
  }
  if (uniqueEntries.length < 3) return [];

  // Never match a TOC title against the TOC page itself: otherwise the
  // contents page can win with a perfect title match and become the chapter
  // start. Search only after the final page containing TOC entries.
  const lastTocPage = Math.max(...tocPageNumbers);
  const searchablePages = rawPages
    .filter(page => page.page > lastTocPage)
    .map(page => ({
      page: page.page,
      // Match against short heading-like lines, not the whole page text.
      // A chapter title mentioned in an introductory paragraph is not a
      // reliable chapter boundary.
      headings: page.lines.slice(0, 20)
        .map(line => normalizeChapterMatch(line))
        .filter(line => line && line.length <= 120)
    }));
  const matched = [];

  for (const entry of uniqueEntries) {
    const tokens = entry.key.split(" ").filter(token => token.length > 1);
    if (tokens.length < 2) continue;
    const previousStart = matched.length
      ? matched[matched.length - 1].startPage
      : lastTocPage;
    let best = null;

    // Keep the TOC's reading order. If an earlier page mentions a later
    // chapter title, it must not win and then cause that chapter to be lost.
    for (const page of searchablePages) {
      if (page.page <= previousStart) continue;
      const scores = page.headings.map(heading => {
        // Chapter titles should lead a heading line. Do not accept a title
        // that appears only later inside an explanatory sentence.
        const startsWithTitle = heading === entry.key || heading.startsWith(entry.key + " ");
        const hasChapterPrefix = ["chapter", "unit", "lesson", "module", "अध्याय", "इकाई", "पाठ", "खंड", "भाग", "प्रकरण"]
          .some(prefix => heading.startsWith(normalizeChapterMatch(prefix) + " "));
        // OCR or editorial numbering may add a chapter prefix before the
        // TOC title. Allow token overlap only on an explicit heading line.
        return startsWithTitle || (hasChapterPrefix && heading.includes(entry.key)) ? 1 : 0;
      });
      const score = Math.max(0, ...scores);
      if (score >= 0.6 && (!best || score > best.score)) {
        best = { page: page.page, score };
      }
    }

    if (best) matched.push({ title: entry.title, startPage: best.page });
  }

  // Require several real heading matches to avoid treating ordinary index
  // entries as chapters. The source page text, not printed TOC numbers,
  // determines the actual PDF page boundaries.
  return matched.length >= 3 ? matched : [];
}

const asciiDigits = value => String(value || "").replace(/[०-९]/g, d => String("०१२३४५६७८९".indexOf(d)));

// TOC rows with page ranges ("1. राजस्थान की स्थिति 1-18") are the strongest chapter map.
export function detectTocRangeChapters(rawPages, totalPages) {
  const limit = Math.min(30, Math.max(8, Math.ceil(totalPages * 0.15)));
  const rows = [];
  let lastTocPage = 0;
  for (const page of rawPages) {
    if (page.page > limit) continue;
    for (const line of page.lines) {
      const m = asciiDigits(line).trim().match(
        /^(?:\d{1,2}\s*[.)|]\s*(?:\|\s*)?)?(.*?\D)[\s.…|:]+(\d{1,4})\s*(?:-|–|—|से|to)\s*(\d{1,4})$/);
      if (!m) continue;
      const start = Number(m[2]);
      const title = m[1].replace(/[\s.…|:(\[]+$/, "").trim();
      const previous = rows[rows.length - 1];
      if (title.length < 2 || start < 1 || Number(m[3]) < start || (previous && start <= previous.start)) continue;
      rows.push({ title, start });
      lastTocPage = page.page;
    }
  }
  if (rows.length < 3) return [];

  // Printed page numbers differ from PDF pages: vote for the offset using real headings.
  const votes = new Map();
  const body = rawPages.filter(page => page.page > lastTocPage);
  for (const row of rows) {
    const key = normalizeChapterMatch(row.title);
    const hit = key && body.find(page => page.lines.slice(0, 6).some(l => normalizeChapterMatch(l).includes(key)));
    if (hit) votes.set(hit.page - row.start, (votes.get(hit.page - row.start) || 0) + 1);
  }
  const best = [...votes].sort((a, b) => b[1] - a[1])[0];
  const offset = best && best[1] >= 2 ? best[0] : rows[0].start > lastTocPage ? 0 : lastTocPage;
  return rows.map((row, i) => ({
    title: isLegacyHindi(row.title) ? "अध्याय " + (i + 1) : cleanHeading(row.title),
    startPage: row.start + offset
  })).filter(row => row.startPage >= 1 && row.startPage <= totalPages);
}

export const MAX_DETECTED_CHAPTERS = 40;

// Used when detection is clearly fragmented: honest page groups, not fake chapters.
export function groupPagesIntoBlocks(totalPages, size = Math.max(15, Math.ceil(totalPages / 18))) {
  const blocks = [];
  for (let start = 1; start <= totalPages; start += size) {
    blocks.push({ title: `पेज समूह ${blocks.length + 1} (अध्याय पहचान नहीं हुई)`, startPage: start });
  }
  return blocks;
}

// Fallback chapter detection when PDF bookmarks are missing.
export function detectHeadingChapters(rawPages) {
  const explicitFound = [];
  const numberedFound = [];
  const seenTitles = new Set();
  let explicitCount = 0;
  let numberedCount = 0;

  for (const page of rawPages) {
    // Running headers can push a chapter title below the first few lines.
    for (const line of page.lines.slice(0, 20)) {
      const value = String(line || "").replace(/\s+/g, " ").trim();
      if (!looksLikeChapterHeading(value)) continue;

      const isExplicit = /^(chapter|unit|lesson|module|अध्याय|इकाई|पाठ|खंड|भाग|प्रकरण)/i.test(value);
      const isNumbered = /^[०-९\d]+\s*[.)-]/.test(value);
      const title = cleanHeading(value);
      const key = title.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
      if (!key || seenTitles.has(key)) continue;

      seenTitles.add(key);
      const chapter = { title, startPage: page.page };
      if (isExplicit) {
        explicitCount += 1;
        explicitFound.push(chapter);
      } else if (isNumbered) {
        numberedCount += 1;
        numberedFound.push(chapter);
      }
      break;
    }
  }

  // A lone explicit chapter heading is useful as a reviewable boundary,
  // but it must not make unrelated numbered list items look like chapters.
  // Numbered headings are accepted only when at least two corroborate them.
  if (numberedCount < 2) return explicitFound;
  return [...explicitFound, ...numberedFound].sort((a, b) => a.startPage - b.startPage);
}

export function finalizeChapters(chapters, totalPages) {
  const pageLimit = Math.max(1, Math.floor(Number(totalPages) || 1));
  const sorted = (Array.isArray(chapters) ? chapters : [])
    .map(item => ({
      ...item,
      title: String(item?.title || "").replace(/\s+/g, " ").trim(),
      startPage: Number(item?.startPage)
    }))
    .filter(item =>
      item.title &&
      Number.isSafeInteger(item.startPage) &&
      item.startPage >= 1 &&
      item.startPage <= pageLimit
    )
    .sort((a, b) => a.startPage - b.startPage);

  const unique = [];

  for (const item of sorted) {
    const previous = unique[unique.length - 1];

    // Two bookmark/TOC entries can resolve to the same physical PDF page.
    // Keep one stable boundary rather than creating a zero-page chapter.
    if (previous && previous.startPage === item.startPage) continue;

    unique.push(item);
  }

  if (!unique.length) {
    return [
      {
        id: "chapter_1",
        title: "Full Document",
        startPage: 1,
        endPage: totalPages
      }
    ];
  }

  return unique.map((item, index) => ({
    id: `chapter_${index + 1}`,
    title: item.title,
    startPage: item.startPage,
    endPage: unique[index + 1]
      ? unique[index + 1].startPage - 1
      : totalPages
  }));
}

// Keep detected chapter boundaries inside the page range actually extracted.
// This prevents a partial PDF selection from exposing chapter pages that are
// not available to the question generator.
export function limitChaptersToRange(chapters, rangeStart, rangeEnd) {
  const start = Math.max(1, Number(rangeStart) || 1);
  const end = Math.max(start, Number(rangeEnd) || start);
  const limited = [];

  for (const chapter of chapters || []) {
    const chapterStart = Math.max(start, Number(chapter.startPage) || start);
    const chapterEnd = Math.min(end, Number(chapter.endPage) || end);
    if (chapterStart > chapterEnd) continue;
    limited.push({
      ...chapter,
      startPage: chapterStart,
      endPage: chapterEnd
    });
  }

  if (!limited.length) {
    return [{
      id: "chapter_1",
      title: "Selected Pages",
      startPage: start,
      endPage: end
    }];
  }

  return limited.map((chapter, index) => ({
    ...chapter,
    id: `chapter_${index + 1}`
  }));
}

export function reconcilePageQuality(rawPages, cleanedPages, rawQuality = []) {
  const cleanedByPage = new Map((cleanedPages || []).map(page => [page.page, page.text]));
  const rawByPage = new Map((rawQuality || []).map(page => [page.page, page]));
  return (rawPages || []).map(page => {
    const raw = rawByPage.get(page.page);
    const quality = calculatePageQuality(cleanedByPage.get(page.page) || "");
    const legacyHindiFont = Boolean(raw?.legacyHindiFont);
    return {
      page: page.page,
      ...quality,
      legacyHindi: quality.legacyHindi || legacyHindiFont,
      legacyHindiFont,
      fontNames: raw?.fontNames || [],
      usable: quality.usable && !legacyHindiFont,
      rawUsable: Boolean(raw?.usable)
    };
  });
}

export function calculatePageQuality(text) {
  const value = String(text || "");
  const chars = value.length;

  const hindiChars = (value.match(/[\u0900-\u097f]/g) || []).length;
  const replacementChars = (value.match(/\uFFFD/g) || []).length;
  // Count letters and numbers across Unicode scripts, not only Latin and Devanagari.
  // This keeps native-text PDFs in Gujarati, Bengali, Arabic, and other scripts
  // from being incorrectly classified as scanned or unreadable.
  const readableChars = (value.match(/[\p{L}\p{N}]/gu) || []).length;

  return {
    charCount: chars,
    hindiChars,
    readableChars,
    brokenGlyphCount: replacementChars,
    hindiRatio: chars ? Number((hindiChars / chars).toFixed(3)) : 0,
    brokenGlyphRatio: chars
      ? Number((replacementChars / chars).toFixed(3))
      : 0,
    legacyHindi: isLegacyHindi(value),
    usable: readableChars >= 40 && replacementChars / Math.max(chars, 1) < 0.08 && !isLegacyHindi(value)
  };
}

let ocrModulePromise = null;
async function createOcrWorker() {
  if (!ocrModulePromise) {
    // Do not permanently cache a transient CDN/network failure. A later PDF
    // upload should be able to retry loading the OCR engine without a refresh.
    ocrModulePromise = import("https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.esm.min.js")
      .catch((error) => {
        ocrModulePromise = null;
        throw error;
      });
  }
  const mod = await ocrModulePromise;
  const createWorker = mod.createWorker || mod.default?.createWorker;
  if (typeof createWorker !== "function") throw new Error("OCR library unavailable");
  return createWorker("eng+hin", 1, {
    logger: () => {},
    errorHandler: () => {}
  });
}

async function recognizeScannedPages(doc, pageNumbers, onProgress, signal) {
  if (!pageNumbers.length) return { pages: [], failed: [] };
  let worker;
  const pages = [];
  const failed = [];
  let workerTermination = null;
  const terminateWorker = () => {
    if (!workerTermination && worker) {
      workerTermination = worker.terminate().catch(() => {});
    }
    return workerTermination || Promise.resolve();
  };
  const abortWorker = () => {
    void terminateWorker();
  };
  try {
    worker = await createOcrWorker();
    if (signal?.aborted) throw new Error("PDF extraction cancelled");
    signal?.addEventListener("abort", abortWorker, { once: true });
    for (let index = 0; index < pageNumbers.length; index += 1) {
      if (signal?.aborted) throw new Error("PDF extraction cancelled");
      const pageNumber = pageNumbers[index];
      let page;
      let recovered = null;
      try {
        page = await doc.getPage(pageNumber);

        // Retry only weak OCR results at a higher render resolution. This
        // costs extra time only on difficult pages and can recover small print.
        for (const scale of [1.65, 2.2]) {
          if (signal?.aborted) throw new Error("PDF extraction cancelled");
          let canvas;
          let renderTask;
          const cancelRender = () => renderTask?.cancel?.();
          try {
            const viewport = page.getViewport({ scale });
            canvas = document.createElement("canvas");
            canvas.width = Math.ceil(viewport.width);
            canvas.height = Math.ceil(viewport.height);
            const context = canvas.getContext("2d", { alpha: false });
            if (!context) throw new Error("Canvas unavailable");
            if (signal?.aborted) throw new Error("PDF extraction cancelled");
            renderTask = page.render({ canvasContext: context, viewport });
            signal?.addEventListener("abort", cancelRender, { once: true });
            await renderTask.promise;
            if (signal?.aborted) throw new Error("PDF extraction cancelled");
            const result = await worker.recognize(canvas);
            if (signal?.aborted) throw new Error("PDF extraction cancelled");
            const lines = String(result?.data?.text || "")
              .split(/\r?\n/)
              .map((line) => line.replace(/\s+/g, " ").trim().normalize("NFC"))
              .filter(Boolean);
            const text = lines.join(" ");
            if (calculatePageQuality(text).usable) {
              recovered = { page: pageNumber, text, lines, ocr: true, ocrScale: scale };
              break;
            }
          } catch (error) {
            if (signal?.aborted) throw new Error("PDF extraction cancelled");
            // A failed first pass should still allow the higher-resolution retry.
          } finally {
            signal?.removeEventListener("abort", cancelRender);
            // Release each render buffer before retrying or moving to the next page.
            if (canvas) {
              canvas.width = 0;
              canvas.height = 0;
            }
          }
        }
        if (recovered) pages.push(recovered);
        else failed.push(pageNumber);
      } catch (error) {
        if (signal?.aborted) throw new Error("PDF extraction cancelled");
        failed.push(pageNumber);
      } finally {
        page?.cleanup?.();
      }
      if (typeof onProgress === "function") {
        onProgress({ stage: "ocr", current: index + 1, total: pageNumbers.length, page: pageNumber });
      }
    }
  } finally {
    signal?.removeEventListener("abort", abortWorker);
    await terminateWorker();
  }
  if (signal?.aborted) throw new Error("PDF extraction cancelled");
  return { pages, failed };
}

/**
 * Reconstruct PDF text reading order. A clear vertical gutter is treated as
 * two columns; otherwise items remain in normal top-to-bottom line order.
 * Kept pure so layout heuristics can be regression-tested without a browser.
 */
export function orderPdfTextItems(positionedItems, pageWidth) {
  let columnSplit = null;
  // A dense, row-aligned two-cell table can look like a two-column page
  // when its x-gutter is inspected globally. Detect repeated row pairs first
  // so the table remains row-major instead of being read column-by-column.
  let repeatedTableRows = false;
  if (pageWidth > 0 && positionedItems.length >= 6) {
    const rowTolerance = 6;
    const rowGroups = [];
    for (const item of [...positionedItems].sort((a, b) => b.y - a.y)) {
      let row = rowGroups.find(candidate => Math.abs(candidate.y - item.y) <= rowTolerance);
      if (!row) {
        row = { y: item.y, items: [] };
        rowGroups.push(row);
      }
      row.items.push(item);
    }
    const rows = rowGroups.map(row => row.items.sort((a, b) => a.x - b.x));
    const tolerance = Math.max(10, pageWidth * 0.02);
    const pairs = rows.filter(row => row.length === 2 &&
      row[1].x - (row[0].x + Math.max(0, Number(row[0].width) || 0)) >= Math.max(18, pageWidth * 0.03));
    const starts = pairs.map(row => row[1].x);
    const alignedSecondCell = starts.length
      ? starts.reduce((sum, x) => sum + x, 0) / starts.length
      : Infinity;
    // Multi-column tables need row-major order too. Require at least three
    // repeated rows with the same cell count and consistently aligned starts;
    // this avoids mistaking ordinary two-column prose for a table.
    const multiCellRows = rows.filter(row => row.length >= 3);
    const multiCellTable = multiCellRows.length >= 3 &&
      multiCellRows.every(row => row.length === multiCellRows[0].length) &&
      multiCellRows[0].every((_, column) =>
        multiCellRows.every(row => Math.abs(row[column].x - multiCellRows[0][column].x) <= tolerance)
      );
    // A right-hand text column in a conventional two-column article is
    // commonly beyond the page midpoint. Do not suppress the page gutter
    // there; this conservative two-cell table heuristic is limited to
    // inner-page second-cell starts.
    repeatedTableRows = multiCellTable || (
      pairs.length >= 3 &&
      alignedSecondCell < pageWidth * 0.5 &&
      starts.every(x => starts.filter(other => Math.abs(other - x) <= tolerance).length >= 3)
    );
  }
  if (!repeatedTableRows && pageWidth > 0 && positionedItems.length >= 12) {
    const xPositions = positionedItems.map(item => item.x).sort((a, b) => a - b);
    let largestGap = 0;
    for (let index = 1; index < xPositions.length; index += 1) {
      const gap = xPositions[index] - xPositions[index - 1];
      const leftCount = index;
      const rightCount = xPositions.length - index;
      if (
        gap > largestGap &&
        gap >= pageWidth * 0.085 &&
        leftCount >= positionedItems.length * 0.15 &&
        rightCount >= positionedItems.length * 0.15
      ) {
        largestGap = gap;
        columnSplit = (xPositions[index] + xPositions[index - 1]) / 2;
      }
    }
  }

  const lineBuckets = [];
  for (const item of positionedItems) {
    const tolerance = Math.max(2.5, Math.min(6, item.height * 0.45));
    const spansColumns = columnSplit !== null &&
      (item.x < columnSplit && item.x + Math.max(0, Number(item.width) || 0) > columnSplit);
    const column = columnSplit === null ? 0 : spansColumns ? -1 : item.x >= columnSplit ? 1 : 0;
    let line = lineBuckets.find(candidate =>
      candidate.column === column && Math.abs(candidate.y - item.y) <= tolerance
    );
    if (!line) {
      line = { y: item.y, column, items: [] };
      lineBuckets.push(line);
    }
    line.items.push(item);
  }

  const cellGap = Math.max(18, pageWidth * 0.03);
  const preparedLines = lineBuckets.map(line => {
    const items = line.items.sort((a, b) => a.x - b.x || a.streamOrder - b.streamOrder);
    const gaps = items.slice(1).map((item, index) => item.x - (
      items[index].x + Math.max(0, Number(items[index].width) || 0)
    ));
    return { ...line, items, gaps };
  });

  // Two-column table rows often contain only two text items. Detect those
  // conservatively by requiring the second-cell x position to align across
  // multiple separate rows; a single wide gap in prose is not enough.
  const alignedCellStarts = [];
  for (const line of preparedLines) {
    if (line.items.length !== 2) continue;
    if (line.gaps[0] < cellGap) continue;
    alignedCellStarts.push(line.items[1].x);
  }
  const alignmentTolerance = Math.max(10, pageWidth * 0.02);
  const repeatedCellStarts = alignedCellStarts.filter((x, index, values) =>
    values.some((other, otherIndex) =>
      otherIndex !== index && Math.abs(other - x) <= alignmentTolerance
    )
  );
  const alignedTableStart = repeatedCellStarts.length >= 2
    ? repeatedCellStarts.reduce((sum, x) => sum + x, 0) / repeatedCellStarts.length
    : null;

  const lines = preparedLines.map(line => {
    const { items, gaps } = line;
    const hasAlignedSecondCell = alignedTableStart !== null &&
      items.length === 2 &&
      gaps[0] >= cellGap &&
      Math.abs(items[1].x - alignedTableStart) <= alignmentTolerance;
    const tableLike = pageWidth > 0 && (
      (items.length >= 3 && gaps.some(gap => gap >= cellGap)) ||
      hasAlignedSecondCell
    );
    let text = "";
    items.forEach((item, index) => {
      if (index) text += tableLike && gaps[index - 1] >= cellGap ? " | " : " ";
      text += item.text;
    });
    return {
      ...line,
      text: text.replace(/\s+/g, " ").trim(),
      tableLike
    };
  }).filter(line => line.text);
  let orderedLines;

  if (columnSplit === null) {
    orderedLines = lines.sort((a, b) => b.y - a.y);
  } else {
    const spanning = lines.filter(line => line.column === -1).sort((a, b) => b.y - a.y);
    const columns = lines.filter(line => line.column !== -1);
    if (!spanning.length) {
      orderedLines = columns.sort((a, b) => a.column - b.column || b.y - a.y);
    } else {
      orderedLines = [];
      let upperBoundary = Infinity;
      for (const divider of spanning) {
        const segment = columns.filter(line => line.y < upperBoundary && line.y > divider.y);
        orderedLines.push(...segment.filter(line => line.column === 0).sort((a, b) => b.y - a.y));
        orderedLines.push(...segment.filter(line => line.column === 1).sort((a, b) => b.y - a.y));
        orderedLines.push(divider);
        upperBoundary = divider.y;
      }
      const tail = columns.filter(line => line.y < upperBoundary);
      orderedLines.push(...tail.filter(line => line.column === 0).sort((a, b) => b.y - a.y));
      orderedLines.push(...tail.filter(line => line.column === 1).sort((a, b) => b.y - a.y));
    }
  }

  return { lines: orderedLines.map(line => line.text), columnSplit };
}

export async function extractPdfPagesText(
  file,
  rangeText = "All pages",
  options = {}
) {
  // Load PDF.js only when a PDF is actually opened. This keeps pure
  // text/range utilities importable in Node-based regression tests.
  const pdfjsLib = await import("https://cdn.jsdelivr.net/npm/pdfjs-dist@4.6.82/build/pdf.min.mjs");
  pdfjsLib.GlobalWorkerOptions.workerSrc =
    "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.6.82/build/pdf.worker.min.mjs";

  const buffer = await file.arrayBuffer();
  if (options.signal?.aborted) throw new Error("PDF extraction cancelled");

  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(buffer),
    useSystemFonts: true,
    isEvalSupported: false
  });

  let doc;

  try {
    doc = await loadingTask.promise;
    if (options.signal?.aborted) throw new Error("PDF extraction cancelled");

    const totalPages = doc.numPages || 1;
    const parsedRange = parsePageRange(rangeText, totalPages);
    if (!parsedRange.valid) {
      throw new Error("Invalid page range. Enter All pages, a page number, or a range such as 1-20 / १-२०.");
    }
    const { start, end } = parsedRange;

    const raw = [];
    const pageQuality = [];

    for (let pageNumber = start; pageNumber <= end; pageNumber += 1) {
      if (options.signal?.aborted) {
        throw new Error("PDF extraction cancelled");
      }

      let page;
      let pageRecorded = false;
      try {
        page = await doc.getPage(pageNumber);
        if (options.signal?.aborted) throw new Error("PDF extraction cancelled");
        const content = await page.getTextContent({
          normalizeWhitespace: true,
          disableCombineTextItems: false
        });
        if (options.signal?.aborted) throw new Error("PDF extraction cancelled");

        const positionedItems = [];
        let streamOrder = 0;
        for (const item of content.items || []) {
          if (!("str" in item)) continue;
          const text = String(item.str || "").trim();
          if (!text) continue;
          const transform = Array.isArray(item.transform) ? item.transform : [];
          positionedItems.push({
            text,
            x: Number(transform[4] ?? 0),
            y: Number(transform[5] ?? 0),
            width: Math.abs(Number(item.width || 0)),
            height: Math.abs(Number(item.height || transform[3] || 0)),
            streamOrder: streamOrder++
          });
        }

        const pageWidth = Number(page.view?.[2] || 0) - Number(page.view?.[0] || 0);
        const normalizedLines = orderPdfTextItems(positionedItems, pageWidth);
        const joined = normalizedLines.lines.join(" ");
        const quality = calculatePageQuality(joined);
        const fontNames = [...new Set((content.items || [])
          .filter((item) => item && "str" in item && item.fontName)
          .map((item) => {
            const style = content.styles?.[item.fontName];
            return String(style?.fontFamily || item.fontName);
          }))];
        const legacyHindiFont = fontNames.some(isLegacyHindiFont);
        const pageQualityResult = legacyHindiFont
          ? { ...quality, legacyHindi: true, legacyHindiFont: true, fontNames, usable: false }
          : { ...quality, legacyHindiFont: false, fontNames };

        raw.push({
          page: pageNumber,
          lines: normalizedLines.lines
        });

        pageQuality.push({
          page: pageNumber,
          ...pageQualityResult
        });
        pageRecorded = true;

        if (typeof options.onProgress === "function") {
          options.onProgress({
            current: pageNumber - start + 1,
            total: end - start + 1,
            page: pageNumber
          });
        }
      } catch (error) {
        if (options.signal?.aborted) throw new Error("PDF extraction cancelled");
        // A single damaged page must not abort the entire PDF. Record it as
        // unreadable so the OCR pass can retry that physical page.
        if (!pageRecorded) {
          raw.push({ page: pageNumber, lines: [] });
          pageQuality.push({
            page: pageNumber,
            ...calculatePageQuality("")
          });
        }
      } finally {
        page?.cleanup?.();
      }
    }

    let cleanedPages = cleanPages(raw);
    // OCR decisions must reflect the exact cleaned text sent downstream.
    // A page whose native layer consisted only of repeated headers/noise must
    // not be marked usable merely because the pre-cleanup text was long.
    const reconciledQuality = reconcilePageQuality(raw, cleanedPages, pageQuality);
    // Pages deliberately excluded as front matter are not extraction failures.
    // Otherwise the OCR pass would read them again and reinsert their contents,
    // undoing the front-matter filter.
    const excludedFrontMatter = getExcludedFrontMatterPageNumbers(raw);
    pageQuality.splice(0, pageQuality.length, ...reconciledQuality.map(page => ({
      ...page,
      excluded: excludedFrontMatter.has(page.page)
    })));
    const ocrTargets = pageQuality
      .filter(page => !page.usable && !page.excluded)
      .map(page => page.page);
    let ocrPages = [];
    let ocrFailedPages = [...ocrTargets];
    if (ocrTargets.length) {
      try {
        const ocrResult = await recognizeScannedPages(doc, ocrTargets, options.onProgress, options.signal);
        ocrPages = ocrResult.pages;
        ocrFailedPages = ocrResult.failed;
        const nativeByPage = new Map(cleanedPages.map((page) => [page.page, page]));
        const qualityByPage = new Map(pageQuality.map((page) => [page.page, page]));
        for (const ocrPage of ocrPages) {
          const native = nativeByPage.get(ocrPage.page);
          const nativeQuality = qualityByPage.get(ocrPage.page);
          if (!native || !nativeQuality?.usable || String(native.text || "").length < 60) {
            nativeByPage.set(ocrPage.page, ocrPage);
          }
          // Keep quality diagnostics in sync with the text that is actually
          // returned to the question generator, not the failed native layer.
          qualityByPage.set(ocrPage.page, {
            page: ocrPage.page,
            ...calculatePageQuality(ocrPage.text),
            ocr: true,
            ocrScale: ocrPage.ocrScale
          });
        }
        pageQuality.splice(0, pageQuality.length, ...[...qualityByPage.values()].sort((a, b) => a.page - b.page));
        cleanedPages = [...nativeByPage.values()].sort((a, b) => a.page - b.page);
      } catch (error) {
        if (options.signal?.aborted) {
          throw new Error("PDF extraction cancelled");
        }
        // Keep native PDF text; OCR failure is exposed in diagnostics below.
      }
    }
    if (options.signal?.aborted) throw new Error("PDF extraction cancelled");
    const outlineChapters = await detectOutlineChapters(doc, options.signal);
    if (options.signal?.aborted) throw new Error("PDF extraction cancelled");
    // One canonical text representation per physical page. OCR replaces
    // weak native text instead of creating duplicate page records that can
    // distort TOC and heading detection.
    const structureByPage = new Map(raw.map(page => [page.page, page]));
    for (const page of ocrPages) {
      structureByPage.set(page.page, {
        page: page.page,
        lines: Array.isArray(page.lines) ? page.lines : [page.text]
      });
    }
    const structurePages = [...structureByPage.values()].sort((a, b) => a.page - b.page);
    // A single top-level bookmark is often just a document/root label,
    // not a useful chapter map. Prefer matched TOC/headings in that case.
    const distinctOutlineStarts = new Set(outlineChapters.map(item => item.startPage));
    const hasChapterOutline = distinctOutlineStarts.size >= 2;
    const rangeChapters = detectTocRangeChapters(structurePages, totalPages);
    const tocChapters = hasChapterOutline ? [] : detectTocChapters(structurePages, totalPages);
    const headingChapters = detectHeadingChapters(structurePages);
    const picked = rangeChapters.length >= 3
      ? rangeChapters
      : hasChapterOutline
        ? outlineChapters
        : tocChapters.length
          ? tocChapters
          : headingChapters.length
            ? headingChapters
            : outlineChapters;

    const detectedChapters = finalizeChapters(
      picked.length > MAX_DETECTED_CHAPTERS ? groupPagesIntoBlocks(totalPages) : picked,
      totalPages
    );
    const chapters = limitChaptersToRange(detectedChapters, start, end);
    if (options.signal?.aborted) throw new Error("PDF extraction cancelled");

    // A page is usable when native extraction succeeded or OCR recovered it.
    const failedPages = [...new Set(ocrFailedPages)].sort((a, b) => a - b);
    const usablePages = pageQuality.filter(page => page.usable).length;
    const lowQualityPages = pageQuality.filter(page => !page.usable && !page.excluded).map(page => page.page);

    return {
      totalPages,
      pages: cleanedPages,
      chapters,
      pageQuality,
      usablePages,
      failedPages,
      extractedRange: { start, end },
      extractionMethod: ocrPages.length ? "pdfjs-text+ocr" : "pdfjs-text",
      engineVersion: PDF_ENGINE_VERSION,
      diagnostics: {
        pagesProcessed: pageQuality.length,
        pagesNeedingOcr: ocrTargets,
        ocrFailedPages: failedPages,
        ocrPagesProcessed: ocrPages.length,
        lowQualityPages,
        extractedCharacters: cleanedPages.reduce((sum, page) => sum + String(page.text || "").length, 0),
        scannedOrImageHeavy: usablePages === 0 || failedPages.length > Math.max(1, (pageQuality.length - excludedFrontMatter.size) * 0.25)
      },
      structure: {
        status: chapters.length >= 2 ? "detected" : chapters.length ? "review_required" : "not_detected",
        chapters,
        needsReview: chapters.length < 2
      }
    };
  } finally {
    if (doc) {
      await doc.destroy().catch(() => {});
    } else {
      await loadingTask.destroy().catch(() => {});
    }
  }
}

export async function addPdfFile(pdfs, file, options = {}) {
  if (!file) {
    return { ok: false, reason: "no_file", pdfs };
  }

  if (pdfs.length >= MAX_PDFS) {
    return { ok: false, reason: "limit", pdfs };
  }

  const cleanName = file.name.replace(/\s+/g, "_");
  const nextIndex = pdfs.length + 1;
  const info = detectFileKind(file);
  if (info.kind !== "pdf" && info.kind !== "text") {
    return { ok: false, reason: "unsupported", pdfs };
  }

  let totalPages = 1;
  let range = "N/A";
  let extractedPages = [];
  let chapters = [];
  let pageQuality = [];
  let diagnostics = null;
  let statusText = info.status;

  if (info.kind === "pdf") {
    range = "All pages";

    try {
      const parsed = await extractPdfPagesText(file, range, options);

      totalPages = parsed.totalPages;
      extractedPages = parsed.pages;
      chapters = parsed.chapters;
      pageQuality = parsed.pageQuality;
      diagnostics = parsed.diagnostics || null;

      statusText = extractedPages.length
        ? `${extractedPages.length}/${totalPages} pages extracted • ${chapters.length} chapters detected${diagnostics?.ocrPagesProcessed ? " • OCR " + diagnostics.ocrPagesProcessed + " pages" : ""}${diagnostics?.ocrFailedPages?.length ? " • " + diagnostics.ocrFailedPages.length + " pages need review" : ""}`
        : "No readable text — scanned PDF or OCR unavailable";
    } catch (error) {
      if (options.signal?.aborted || error?.message === "PDF extraction cancelled") {
        throw new Error("PDF extraction cancelled");
      }
      statusText = "PDF unreadable — text not available";
      extractedPages = [];
    }
  } else if (info.kind === "text") {
    try {
      // Preserve paragraph, heading, CSV-row and JSON line boundaries.
      // Only normalize whitespace within each line so downstream prompts retain
      // the document's original structure instead of receiving one giant line.
      const raw = (await file.text())
        .replace(/^\uFEFF/, "")
        .replace(/\r\n?/g, "\n")
        .split("\n")
        .map(line => line.replace(/[\t\f\v ]+/g, " ").trimEnd())
        .join("\n")
        .trim();

      if (raw) {
        extractedPages = [{ page: 1, text: raw }];
        chapters = [
          {
            id: "chapter_1",
            title: "Full Document",
            startPage: 1,
            endPage: 1
          }
        ];
        statusText = "Text ready";
      } else {
        statusText = "Empty text file";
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
    sourceLabel: info.kind === "pdf" ? `PDF ${String.fromCharCode(64 + nextIndex)}` : cleanName,
    file,
    extractedPages,
    chapters,
    pageQuality,
    diagnostics
  };

  return {
    ok: true,
    pdfs: [...pdfs, item]
  };
}

export function removePdfById(pdfs, id) {
  return pdfs.filter((item) => item.id !== id);
}

export async function updatePdfRange(pdfs, id, rangeText, options = {}) {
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

    const rangeValidation = parsePageRange(trimmed, item.pages);
    if (!rangeValidation.valid) {
      throw new Error("Invalid page range. Enter All pages, a page number, or a range such as 1-20 / १-२०.");
    }

    try {
      const parsed = await extractPdfPagesText(item.file, trimmed, options);

      out.push({
        ...item,
        range: trimmed,
        pages: parsed.totalPages,
        extractedPages: parsed.pages,
        chapters: parsed.chapters,
        pageQuality: parsed.pageQuality,
        diagnostics: parsed.diagnostics || null,
        statusText: parsed.pages.length
          ? `${parsed.pages.length}/${parsed.totalPages} pages extracted • ${parsed.chapters.length} chapters detected${parsed.diagnostics?.ocrPagesProcessed ? " • OCR " + parsed.diagnostics.ocrPagesProcessed + " pages" : ""}${parsed.diagnostics?.ocrFailedPages?.length ? " • " + parsed.diagnostics.ocrFailedPages.length + " pages need review" : ""}`
          : "No readable text — scanned PDF or OCR unavailable"
      });
    } catch (error) {
      if (options.signal?.aborted || error?.message === "PDF extraction cancelled") {
        throw new Error("PDF extraction cancelled");
      }
      out.push({
        ...item,
        range: trimmed,
        extractedPages: [],
        chapters: [],
        pageQuality: [],
        diagnostics: null,
        statusText: "PDF unreadable — text not available"
      });
    }
  }

  return out;
}
