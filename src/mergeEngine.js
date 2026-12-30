export const EMPTY_MERGED_NOTES = {
  pdfCount: 0,
  duplicatesRemovedPct: 0,
  conflicts: [],
  facts: []
};

export function filterFacts(facts, filterKey) {
  if (!Array.isArray(facts)) return [];
  if (filterKey === "b") return facts.filter((f) => f.origin === "b" || f.origin === "both");
  return facts;
}
