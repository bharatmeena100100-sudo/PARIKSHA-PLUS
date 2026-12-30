export const MAX_PDFS = 3;

export function createInitialPdfState() {
  return [
    { id: "pdf_a", name: "Coaching_A_Notes.pdf", pages: 120, range: "Pages 1–40", sourceLabel: "PDF A" },
    { id: "pdf_b", name: "Coaching_B_Notes.pdf", pages: 95, range: "Pages 12–48", sourceLabel: "PDF B" }
  ];
}

export function addPdfFile(pdfs, file) {
  if (!file || pdfs.length >= MAX_PDFS) {
    return { ok: false, reason: "limit", pdfs };
  }
  const cleanName = file.name.replace(/\s+/g, "_");
  const nextIndex = pdfs.length + 1;
  const newItem = {
    id: `pdf_${Date.now()}`,
    name: cleanName,
    pages: 60,
    range: "Pages 1–30",
    sourceLabel: `PDF ${String.fromCharCode(64 + nextIndex)}`
  };
  return { ok: true, pdfs: [...pdfs, newItem] };
}

export function removePdfById(pdfs, id) {
  return pdfs.filter((item) => item.id !== id);
}

export function updatePdfRange(pdfs, id, rangeText) {
  const trimmed = (rangeText || "").trim();
  if (!trimmed) return pdfs;
  return pdfs.map((item) => (item.id === id ? { ...item, range: trimmed } : item));
}

