import { getBlueprint } from "./examBlueprint.js";

export function formatMark(val) {
  const num = Number(val ?? 0);
  if (!Number.isFinite(num)) return "0";
  const rounded = Math.round(num * 100) / 100;
  return rounded > 0 ? `+${rounded}` : `${rounded}`;
}

export function formatHms(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return [h, m, r].map((n) => String(n).padStart(2, "0")).join(":");
}

export function getExamProfile(examName) {
  return getBlueprint(examName);
}

export function createTestSession(questions, marking = {}, meta = {}) {
  const list = Array.isArray(questions) ? questions : [];
  return {
    exam: meta.exam || "RRB JE CBT-2",
    mode: meta.mode || "exam",
    durationSec: Math.max(60, Number(meta.durationSec) || 900),
    remainingSec: Math.max(60, Number(meta.durationSec) || 900),
    slowThresholdSec: Math.max(30, Number(meta.slowThresholdSec) || 90),
    skipKey: meta.skipKey || null,
    marking: {
      correct: Number(marking.correct ?? 1),
      wrong: Number(marking.wrong ?? -1 / 3),
      unattempted: Number(marking.unattempted ?? 0),
      skipped: Number(marking.skipped ?? 0)
    },
    questions: list,
    index: 0,
    questionSec: 0,
    questionTimes: {},
    answers: {},
    markedForReview: {},
    visited: list[0]?.id ? { [list[0].id]: true } : {}
  };
}

function flushCurrentQuestionTime(session) {
  const cur = session.questions?.[session.index];
  if (!cur?.id) return session.questionTimes || {};
  const prev = Number(session.questionTimes?.[cur.id] || 0);
  const spent = Math.max(prev, Number(session.questionSec || 0));
  return { ...(session.questionTimes || {}), [cur.id]: spent };
}

export function goToQuestion(session, targetIndex) {
  const total = session?.questions?.length || 0;
  if (!total) return session;
  const clamped = Math.max(0, Math.min(total - 1, Number(targetIndex) || 0));
  const questionTimes = flushCurrentQuestionTime(session);
  const targetQ = session.questions[clamped];
  return {
    ...session,
    index: clamped,
    questionTimes,
    questionSec: Number(questionTimes[targetQ?.id] || 0),
    visited: { ...(session.visited || {}), ...(targetQ?.id ? { [targetQ.id]: true } : {}) }
  };
}

export function nextQuestion(session) {
  return goToQuestion(session, (session?.index || 0) + 1);
}

export function selectOption(session, qId, optionKey) {
  return {
    ...session,
    answers: { ...(session.answers || {}), [qId]: optionKey }
  };
}

export function clearResponse(session, qId) {
  const nextAnswers = { ...(session.answers || {}) };
  delete nextAnswers[qId];
  return { ...session, answers: nextAnswers };
}

export function toggleMarkForReview(session, qId) {
  const nextMarked = { ...(session.markedForReview || {}) };
  if (nextMarked[qId]) delete nextMarked[qId];
  else nextMarked[qId] = true;
  return { ...session, markedForReview: nextMarked };
}

export function tickSession(session, deltaSec = 1) {
  const add = Math.max(0, Number(deltaSec) || 0);
  const cur = session?.questions?.[session.index];
  const nextQSec = Number(session?.questionSec || 0) + add;
  const questionTimes = cur?.id
    ? { ...(session.questionTimes || {}), [cur.id]: Math.max(Number(session.questionTimes?.[cur.id] || 0), nextQSec) }
    : session.questionTimes || {};
  return {
    ...session,
    questionSec: nextQSec,
    questionTimes
  };
}

export function getPaletteStatus(session, qId) {
  const raw = session?.answers?.[qId];
  const answered = Boolean(raw && raw !== session?.skipKey);
  const marked = Boolean(session?.markedForReview?.[qId]);
  if (answered && marked) return "answered_marked";
  if (marked) return "marked";
  if (answered) return "answered";
  if (session?.visited?.[qId]) return "not_answered";
  return "unvisited";
}

export function buildAttemptAnalytics(session) {
  const questions = Array.isArray(session?.questions) ? session.questions : [];
  const skipKey = session?.skipKey || null;
  const marking = session?.marking || { correct: 1, wrong: -1 / 3, unattempted: 0, skipped: 0 };
  const threshold = Number(session?.slowThresholdSec || 90);

  let correct = 0;
  let wrong = 0;
  let unattempted = 0;
  let score = 0;
  let penaltyApplied = 0;
  const mistakeIds = [];
  const flaggedQuestions = [];
  const topicMap = new Map();

  for (const q of questions) {
    const rawPicked = session?.answers?.[q.id] || null;
    const isSkippedOpt = rawPicked === skipKey && skipKey !== null;
    const picked = isSkippedOpt ? null : rawPicked;
    const isMarked = Boolean(session?.markedForReview?.[q.id]);
    const topic = q.topic || q.section || "General";
    const timeSpentSec = Math.max(
      Number(session?.questionTimes?.[q.id] || 0),
      questions[session?.index]?.id === q.id ? Number(session?.questionSec || 0) : 0
    );

    if (!topicMap.has(topic)) {
      topicMap.set(topic, { topic, total: 0, attempted: 0, correct: 0, timeSec: 0 });
    }
    const tStats = topicMap.get(topic);
    tStats.total += 1;
    tStats.timeSec += timeSpentSec;

    if (!picked) {
      unattempted += 1;
      const pen = isSkippedOpt ? Number(marking.skipped || 0) : Number(marking.unattempted || 0);
      score += pen;
      if (pen < 0) penaltyApplied += Math.abs(pen);
      mistakeIds.push(q.id);
    } else if (picked === q.answer) {
      correct += 1;
      tStats.attempted += 1;
      tStats.correct += 1;
      score += Number(marking.correct ?? 1);
      if (isMarked) mistakeIds.push(q.id);
    } else {
      wrong += 1;
      tStats.attempted += 1;
      const wMark = Number(marking.wrong ?? -1 / 3);
      score += wMark;
      if (wMark < 0) penaltyApplied += Math.abs(wMark);
      mistakeIds.push(q.id);
    }

    if (timeSpentSec >= threshold) {
      flaggedQuestions.push({ id: q.id, timeSpentSec });
    }
  }

  const totalQuestions = questions.length;
  const attempted = correct + wrong;
  const accuracy = attempted ? Math.round((correct / attempted) * 1000) / 10 : 0;
  const topicBreakdown = [...topicMap.values()]
    .map((t) => ({
      ...t,
      accuracy: t.attempted ? Math.round((t.correct / t.attempted) * 1000) / 10 : 0
    }))
    .sort((a, b) => a.accuracy - b.accuracy);

  return {
    totalQuestions,
    score: Math.round(score * 100) / 100,
    accuracy,
    correct,
    wrong,
    unattempted,
    penaltyApplied: Math.round(penaltyApplied * 100) / 100,
    slowFlagCount: flaggedQuestions.length,
    flaggedQuestions,
    mistakeIds,
    weakestTopic: topicBreakdown[0]?.topic || "General",
    topicBreakdown
  };
}
