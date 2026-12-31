// verified:false means "not yet checked against the official notification".
const BASE = { verified: false, slowThresholdSec: 90, optionCount: 4, unattemptedPenalty: 0, notAttemptedOption: false, skipPenalty: 0, packDurations: { chapter: 1200 } };
const make = (p) => ({ ...BASE, ...p, packDurations: { ...BASE.packDurations, mock: p.durationSec } });

export const PRESETS = {
  "RRB JE CBT-2": make({ durationSec: 7200, questionCount: 150, marking: { correct: 1, wrong: -1 / 3, unattempted: 0 },
    sections: ["General Awareness", "Physics & Chemistry", "Computers", "Environment", "Technical"],
    questionStyle: "conceptual clarity, standard formulas, direct numericals, code/IS references", difficultyMix: { easy: 30, moderate: 50, tricky: 20 } }),
  "RSSB JE": make({ durationSec: 7200, questionCount: 120, marking: { correct: 1, wrong: -1 / 3, unattempted: 0 },
    sections: ["Rajasthan GK", "Technical"],
    questionStyle: "IS code clauses, assertion-reason MCQs, site and estimation numericals", difficultyMix: { easy: 25, moderate: 50, tricky: 25 } }),
  "SSC JE": make({ durationSec: 7200, questionCount: 200, marking: { correct: 1, wrong: -0.25, unattempted: 0 },
    sections: ["Reasoning", "General Awareness", "Technical"],
    questionStyle: "standard JE objective questions, unit conversions, short derivations", difficultyMix: { easy: 30, moderate: 50, tricky: 20 } }),
  "GATE": make({ durationSec: 10800, questionCount: 65, marking: { correct: 1, wrong: -1 / 3, unattempted: 0 },
    sections: ["General Aptitude", "Subject"],
    questionStyle: "analytical multi-step numericals, linked concepts, edge-case traps", difficultyMix: { easy: 15, moderate: 40, tricky: 45 } })
};

export function validateBlueprint(b) {
  const errors = [];
  const positive = (v) => Number.isFinite(v) && v > 0;
  if (!b || typeof b !== "object") return { ok: false, errors: ["not an object"] };
  for (const k of ["durationSec", "questionCount", "slowThresholdSec"]) if (!positive(b[k])) errors.push(k);
  const m = b.marking || {};
  if (!positive(m.correct)) errors.push("marking.correct");
  if (!(Number.isFinite(m.wrong) && m.wrong <= 0)) errors.push("marking.wrong");
  if (!(Number.isFinite(m.unattempted) && m.unattempted <= 0)) errors.push("marking.unattempted");
  if (!(Number.isFinite(b.unattemptedPenalty) && b.unattemptedPenalty <= 0)) errors.push("unattemptedPenalty");
  if (![4, 5].includes(b.optionCount)) errors.push("optionCount");
  if (!Array.isArray(b.sections) || !b.sections.length) errors.push("sections");
  const mix = Object.values(b.difficultyMix || {});
  if (mix.length !== 3 || mix.reduce((a, v) => a + v, 0) !== 100) errors.push("difficultyMix");
  if (typeof b.questionStyle !== "string" || !b.questionStyle) errors.push("questionStyle");
  if (!positive(b.packDurations?.chapter) || !positive(b.packDurations?.mock)) errors.push("packDurations");
  return { ok: !errors.length, errors };
}

const CUSTOM = {};
export function registerBlueprint(name, b) {
  if (!PRESETS[name] && validateBlueprint(b).ok) CUSTOM[name] = b;
}

export function getBlueprint(exam) {
  return PRESETS[exam] || CUSTOM[exam] || PRESETS["RRB JE CBT-2"];
}

// Order: manual override, preset or cache, AI draft, default. askAi(prompt) returns JSON text.
export async function resolveExamBlueprint(exam, { override, cached, askAi } = {}) {
  const base = PRESETS[exam] || cached?.[exam];
  if (override) {
    const merged = { ...getBlueprint(exam), ...base, ...override };
    if (validateBlueprint(merged).ok) return { blueprint: merged, source: "manual" };
  }
  if (base && validateBlueprint(base).ok) return { blueprint: base, source: PRESETS[exam] ? "preset" : "cache" };
  if (askAi) {
    try {
      const prompt = "Return only JSON for the exam " + JSON.stringify(exam) + " with exactly the keys of this example: " + JSON.stringify(getBlueprint(exam));
      const draft = { ...JSON.parse(await askAi(prompt)), verified: false };
      if (validateBlueprint(draft).ok) return { blueprint: draft, source: "ai-draft" };
    } catch {
      // fall through to the default
    }
  }
  return { blueprint: getBlueprint(exam), source: "fallback" };
}

export function computeExamCountdown({ exam, packSize = "chapter", questionCount = 1 }) {
  const b = getBlueprint(exam);
  const count = Math.max(1, Number(questionCount) || 1);
  if (packSize === "mock") return b.packDurations.mock;
  return Math.round((b.durationSec / b.questionCount) * count);
}

export function buildBlueprintPromptContext(exam) {
  const b = getBlueprint(exam);
  const mix = Object.entries(b.difficultyMix).map(([k, v]) => v + "% " + k).join(", ");
  return "Difficulty mix: " + mix + ". Style: " + b.questionStyle + ". Options per question: " + b.optionCount + ".";
}
```[cite: 2, 12, 14]

