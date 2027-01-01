const DEFAULT_BLUEPRINTS = {
  "RRB JE CBT-2": {
    id: "RRB JE CBT-2",
    exam: "RRB JE CBT-2",
    verified: true,
    durationSec: 120 * 60,
    marking: { correct: 1, wrong: -1 / 3 },
    unattemptedPenalty: 0,
    skipPenalty: 0,
    notAttemptedOption: false,
    slowThresholdSec: 90,
    difficultyMix: { easy: 25, moderate: 50, tricky: 25 },
    sections: ["Technical", "General Awareness", "Physics & Chemistry"]
  },
  "RSSB JE": {
    id: "RSSB JE",
    exam: "RSSB JE",
    verified: true,
    durationSec: 120 * 60,
    marking: { correct: 1, wrong: -1 / 3 },
    unattemptedPenalty: 0,
    skipPenalty: 0,
    notAttemptedOption: false,
    slowThresholdSec: 90,
    difficultyMix: { easy: 25, moderate: 50, tricky: 25 },
    sections: ["Civil Engineering", "Rajasthan GK"]
  },
  "SSC JE": {
    id: "SSC JE",
    exam: "SSC JE",
    verified: true,
    durationSec: 120 * 60,
    marking: { correct: 1, wrong: -0.25 },
    unattemptedPenalty: 0,
    skipPenalty: 0,
    notAttemptedOption: false,
    slowThresholdSec: 90,
    difficultyMix: { easy: 30, moderate: 50, tricky: 20 },
    sections: ["General Intelligence", "General Awareness", "Civil Engineering"]
  },
  "GATE": {
    id: "GATE",
    exam: "GATE",
    // Full GATE 1/2-mark, MSQ and NAT rules are not represented by this MCQ engine.
    verified: false,
    durationSec: 180 * 60,
    marking: { correct: 1, wrong: -1 / 3 },
    unattemptedPenalty: 0,
    skipPenalty: 0,
    notAttemptedOption: false,
    slowThresholdSec: 120,
    difficultyMix: { easy: 20, moderate: 45, tricky: 35 },
    sections: ["General Aptitude", "Engineering Mathematics", "Core Subject"]
  }
};

const registry = new Map(Object.entries(DEFAULT_BLUEPRINTS));

function finiteNumber(value, fallback) {
  if (value == null || value === "") return fallback;
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function nonNegativePenalty(value, fallback) {
  return Math.min(0, finiteNumber(value, fallback));
}

function normalizeBlueprint(examName, raw = {}) {
  const name = String(examName || raw.exam || "RRB JE CBT-2").trim() || "RRB JE CBT-2";
  const base = DEFAULT_BLUEPRINTS[name] || DEFAULT_BLUEPRINTS["RRB JE CBT-2"];
  const correct = finiteNumber(raw.marking?.correct, base.marking.correct);
  const wrong = finiteNumber(raw.marking?.wrong, base.marking.wrong);
  const marking = {
    correct: correct > 0 ? Math.min(100, correct) : base.marking.correct,
    wrong: wrong <= 0 ? Math.max(-100, wrong) : base.marking.wrong
  };
  const mixRaw = raw.difficultyMix || base.difficultyMix;
  const mixValue = (key, fallback) => Math.max(0, Math.min(100, finiteNumber(mixRaw?.[key], fallback)));
  return {
    id: name,
    exam: name,
    verified: Boolean(raw.verified ?? DEFAULT_BLUEPRINTS[name]?.verified ?? false),
    durationSec: Math.max(15 * 60, Math.min(12 * 60 * 60, finiteNumber(raw.durationSec, base.durationSec))),
    marking,
    unattemptedPenalty: nonNegativePenalty(raw.unattemptedPenalty, base.unattemptedPenalty ?? 0),
    skipPenalty: nonNegativePenalty(raw.skipPenalty, base.skipPenalty ?? 0),
    notAttemptedOption: Boolean(raw.notAttemptedOption ?? base.notAttemptedOption ?? false),
    slowThresholdSec: Math.max(30, Math.min(3600, finiteNumber(raw.slowThresholdSec, base.slowThresholdSec || 90))),
    difficultyMix: {
      easy: mixValue("easy", 25),
      moderate: mixValue("moderate", 50),
      tricky: mixValue("tricky", 25)
    },
    sections: Array.isArray(raw.sections) && raw.sections.length ? raw.sections : base.sections
  };
}

export function getBlueprint(examName) {
  const name = String(examName || "RRB JE CBT-2").trim() || "RRB JE CBT-2";
  return registry.get(name) || normalizeBlueprint(name, {});
}

export function registerBlueprint(examName, bp) {
  const normalized = normalizeBlueprint(examName, bp);
  registry.set(normalized.exam, normalized);
  return normalized;
}

export async function resolveExamBlueprint(examName, { cached = {}, askAi } = {}) {
  const name = String(examName || "RRB JE CBT-2").trim() || "RRB JE CBT-2";
  if (DEFAULT_BLUEPRINTS[name]) {
    return { blueprint: normalizeBlueprint(name, DEFAULT_BLUEPRINTS[name]), source: "builtin" };
  }
  if (cached && cached[name]) {
    return { blueprint: normalizeBlueprint(name, cached[name]), source: "cache" };
  }
  if (typeof askAi === "function") {
    try {
      const prompt = [
        `Return ONLY a compact JSON object for Indian competitive exam blueprint "${name}".`,
        `Fields: durationSec (number), marking: {correct, wrong}, slowThresholdSec (number), sections (string[]).`
      ].join(" ");
      const rawText = await askAi(prompt);
      const match = String(rawText || "").match(/\{[\s\S]*\}/);
      if (match) {
        const parsed = JSON.parse(match[0]);
        return { blueprint: normalizeBlueprint(name, { ...parsed, verified: false }), source: "ai" };
      }
    } catch {
      // fall through to fallback
    }
  }
  return { blueprint: normalizeBlueprint(name, { verified: false }), source: "fallback" };
}

export function computeExamCountdown({ exam, packSize, questionCount }) {
  const bp = getBlueprint(exam);
  const qCount = Math.max(1, Number(questionCount) || 15);
  if (packSize === "mock" || qCount >= 80) {
    return bp.durationSec;
  }
  return Math.max(10 * 60, qCount * 90);
}

export function buildBlueprintPromptContext(examName) {
  const bp = getBlueprint(examName);
  return [
    `Exam: ${bp.exam}`,
    `Sections: ${(bp.sections || []).join(", ")}`,
    `Difficulty mix: Easy ${bp.difficultyMix.easy}%, Moderate ${bp.difficultyMix.moderate}%, Tricky ${bp.difficultyMix.tricky}%`,
    `Marking: +${bp.marking.correct} / ${bp.marking.wrong}${bp.verified ? "" : " (provisional default; verify official paper instructions)"}`
  ].join(" | ");
}
