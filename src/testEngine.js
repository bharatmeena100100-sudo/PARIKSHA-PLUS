import { getBlueprint } from "./examBlueprint.js";

function finiteNumber(value, fallback = 0) {
  if (value == null || value === "") return fallback;
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

export function formatMark(val) {
  const num = Number(val ?? 0);
  if (!Number.isFinite(num)) return "0";
  const rounded = Math.round(num * 100) / 100;
  return rounded > 0 ? `+${rounded}` : `${rounded}`;
}

export function formatSlowThreshold(value) {
  const threshold = Math.max(30, Math.min(3600, finiteNumber(value, 90)));
  return `${threshold}s+`;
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
  const durationSec = Math.max(60, Math.min(12 * 60 * 60, finiteNumber(meta.durationSec, 900)));
  const correct = finiteNumber(marking.correct, 1);
  const wrong = finiteNumber(marking.wrong, -1 / 3);
  return {
    exam: meta.exam || "RRB JE CBT-2",
    mode: meta.mode || "exam",
    durationSec,
    remainingSec: durationSec,
    slowThresholdSec: Math.max(30, Math.min(3600, finiteNumber(meta.slowThresholdSec, 90))),
    skipKey: meta.skipKey || null,
    marking: {
      correct: correct > 0 ? Math.min(100, correct) : 1,
      wrong: wrong <= 0 ? Math.max(-100, wrong) : -1 / 3,
      unattempted: Math.min(0, finiteNumber(marking.unattempted, 0)),
      skipped: Math.min(0, finiteNumber(marking.skipped, 0))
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
  const prev = Math.max(0, finiteNumber(session.questionTimes?.[cur.id], 0));
  const spent = Math.max(prev, Math.max(0, finiteNumber(session.questionSec, 0)));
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
    questionSec: Math.max(0, finiteNumber(questionTimes[targetQ?.id], 0)),
    visited: { ...(session.visited || {}), ...(targetQ?.id ? { [targetQ.id]: true } : {}) }
  };
}

export function nextQuestion(session) {
  return goToQuestion(session, (session?.index || 0) + 1);
}

export function selectOption(session, qId, optionKey) {
  const question = (session?.questions || []).find(item => item?.id === qId);
  if (!question) return session;
  const validKeys = (question.options || []).map(option =>
    typeof option === "string" ? "" : String(option?.key || "")
  );
  if (!validKeys.includes(String(optionKey))) return session;
  return {
    ...session,
    answers: { ...(session.answers || {}), [qId]: String(optionKey) }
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
  const add = Math.max(0, Math.min(3600, finiteNumber(deltaSec, 0)));
  const cur = session?.questions?.[session.index];
  const nextQSec = Math.max(0, finiteNumber(session?.questionSec, 0)) + add;
  const questionTimes = Object.fromEntries(
    Object.entries(session?.questionTimes || {}).map(([id, value]) => [
      id,
      Math.max(0, finiteNumber(value, 0))
    ])
  );
  if (cur?.id) {
    questionTimes[cur.id] = Math.max(questionTimes[cur.id] || 0, nextQSec);
  }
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
  const rawMarking = session?.marking || {};
  const rawCorrect = finiteNumber(rawMarking.correct, 1);
  const rawWrong = finiteNumber(rawMarking.wrong, -1 / 3);
  const marking = {
    correct: rawCorrect > 0 ? Math.min(100, rawCorrect) : 1,
    wrong: rawWrong <= 0 ? Math.max(-100, rawWrong) : -1 / 3,
    unattempted: Math.min(0, finiteNumber(rawMarking.unattempted, 0)),
    skipped: Math.min(0, finiteNumber(rawMarking.skipped, 0))
  };
  const threshold = Math.max(30, Math.min(3600, finiteNumber(session?.slowThresholdSec, 90)));

  let correct = 0;
  let wrong = 0;
  let unattempted = 0;
  let score = 0;
  let maxScore = 0;
  let penaltyApplied = 0;
  const mistakeIds = [];
  const flaggedQuestions = [];
  const topicMap = new Map();

  for (const q of questions) {
    const rawPicked = session?.answers?.[q.id] || null;
    const isSkippedOpt = rawPicked === skipKey && skipKey !== null;
    const picked = isSkippedOpt ? null : rawPicked;
    const isMarked = Boolean(session?.markedForReview?.[q.id]);
    const questionCorrect = finiteNumber(q?.marking?.correct, marking.correct);
    const questionWrong = finiteNumber(q?.marking?.wrong, marking.wrong);
    const qMarking = {
      correct: questionCorrect > 0 && questionCorrect <= 100 ? questionCorrect : marking.correct,
      wrong: questionWrong <= 0 && questionWrong >= -100 ? questionWrong : marking.wrong
    };
    maxScore += qMarking.correct;
    const topic = q.topic || q.section || "General";
    const timeSpentSec = Math.max(
      0,
      finiteNumber(session?.questionTimes?.[q.id], 0),
      questions[session?.index]?.id === q.id ? finiteNumber(session?.questionSec, 0) : 0
    );

    if (!topicMap.has(topic)) {
      topicMap.set(topic, { topic, total: 0, attempted: 0, correct: 0, timeSec: 0 });
    }
    const tStats = topicMap.get(topic);
    tStats.total += 1;
    tStats.timeSec += timeSpentSec;

    if (!picked) {
      unattempted += 1;
      const pen = finiteNumber(isSkippedOpt ? marking.skipped : marking.unattempted, 0);
      score += pen;
      if (pen < 0) penaltyApplied += Math.abs(pen);
      mistakeIds.push(q.id);
    } else if (picked === q.answer) {
      correct += 1;
      tStats.attempted += 1;
      tStats.correct += 1;
      score += qMarking.correct;
      if (isMarked) mistakeIds.push(q.id);
    } else {
      wrong += 1;
      tStats.attempted += 1;
      const wMark = qMarking.wrong;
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
    maxScore: Math.round(maxScore * 100) / 100,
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
