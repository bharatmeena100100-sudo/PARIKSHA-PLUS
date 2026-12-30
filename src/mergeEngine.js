export const SAMPLE_MERGED_NOTES = {
  pdfCount: 2,
  duplicatesRemovedPct: 38,
  conflicts: [
    {
      id: "c_cover",
      title: "Values differ: minimum column cover",
      left: { value: "40 mm", source: "PDF A p.18" },
      right: { value: "25 mm", source: "PDF B p.12" },
      note: "IS 456 cl. 26.4.2.1 gives 40 mm as the general rule; 25 mm is allowed only for small columns (≤200 mm, bars ≤12 mm)."
    }
  ],
  facts: [
    {
      id: "f_m20",
      origin: "all",
      text: "IS 456:2000: minimum grade for reinforced concrete is M20.",
      source: "Source: PDF A p.14 + PDF B p.9"
    },
    {
      id: "f_steel",
      origin: "both",
      text: "IS 800:2007: γm0 for resistance governed by yielding is 1.10.",
      source: "Source: PDF B p.22"
    },
    {
      id: "f_bod",
      origin: "b",
      text: "BOD₅ is measured over 5 days at 20 °C.",
      source: "Source: PDF B p.44"
    }
  ]
};

export function filterFacts(facts, filterKey) {
  if (filterKey === "b") {
    return facts.filter((f) => f.origin === "b" || f.origin === "both");
  }
  return facts;
}

