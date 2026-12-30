export const EXAM_PROFILES = {
  "RRB JE CBT-2": {
    durationSec: 120 * 60,
    marking: { correct: 1, wrong: -0.25, unattempted: 0 },
    slowThresholdSec: 90
  },
  "RSSB JE": {
    durationSec: 120 * 60,
    marking: { correct: 1, wrong: -0.33, unattempted: 0 },
    slowThresholdSec: 90
  },
  "SSC JE": {
    durationSec: 120 * 60,
    marking: { correct: 1, wrong: -0.25, unattempted: 0 },
    slowThresholdSec: 90
  },
  "GATE": {
    durationSec: 180 * 60,
    marking: { correct: 1, wrong: -0.33, unattempted: 0 },
    slowThresholdSec: 90
  }
};

export function getExamProfile(examName = "RRB JE CBT-2") {
  return EXAM_PROFILES[examName] || EXAM_PROFILES["RRB JE CBT-2"];
}

export function createTestSession(
  questions = [],
  marking = { correct: 1, wrong: -0.25, unattempted: 0 },
  options = {}
) {
  const safeQuestions = Array.isArray(questions) ? questions : [];
  const profile = getExamProfile(options.exam || "RRB JE CBT-2");
  const normalizedMarking = {
    correct: Number(marking?.correct ?? profile.marking.correct),
    wrong: Number(marking?.wrong ?? profile.marking.wrong),
    unattempted: Number(marking?.unattempted ?? profile.marking.unattempted ?? 0)
  };

  const visited = {};
  const questionTimes = {};
  for (const q of safeQuestions) {
    if (!q || !q.id) continue;
    questionTimes[q.id] = 0;
  }
  if (safeQuestions[0]?.id) {
    visited[safeQuestions[0].id] = true;
  }

  return {
    exam: options.exam || "RRB JE CBT-2",
    mode: options.mode || "exam", // "exam" | "practice"
    questions: safeQuestions,
    index: 0,
    answers: {},
    markedForReview: {},
    visited,
    questionTimes,
    elapsedSec: 0,
    questionSec: 0,
    durationSec: Number(options.durationSec ?? profile.durationSec),
    slowThresholdSec: Number(options.slowThresholdSec ?? profile.slowThresholdSec ?? 90),
    marking: normalizedMarking,
    submitted: false,
    submittedAt: null
  };
}

export function goToQuestion(session, targetIndex) {
  const total = session.questions.length;
  if (!total) return session;
  const clampedIdx = Math.max(0, Math.min(Number(targetIndex) || 0, total - 1));
  const currentQ = session.questions[session.index];
  const nextQ = session.questions[clampedIdx];

  const questionTimes = { ...session.questionTimes };
  if (currentQ?.id) {
    questionTimes[currentQ.id] = Math.max(
      0,
      Number(questionTimes[currentQ.id] || 0) + Number(session.questionSec || 0)
    );
  }

  const visited = { ...session.visited };
  if (nextQ?.id) visited[nextQ.id] = true;

  return {
    ...session,
    index: clampedIdx,
    questionSec: 0,
    visited,
    questionTimes
  };
}

export function selectOption(session, questionId, optionKey) {
  return {
    ...session,
    answers: { ...session.answers, [questionId]: optionKey },
    visited: { ...session.visited, [questionId]: true }
  };
}

export function clearResponse(session, questionId) {
  const nextAnswers = { ...session.answers };
  delete nextAnswers[questionId];
  return {
    ...session,
    answers: nextAnswers
  };
}

export function toggleMarkForReview(session, questionId) {
  const nextMarked = { ...session.markedForReview };
  if (nextMarked[questionId]) {
    delete nextMarked[questionId];
  } else {
    nextMarked[questionId] = true;
  }
  return {
    ...session,
    markedForReview: nextMarked
  };
}

export function tickSession(session, deltaSec = 1) {
  const step = Math.max(0, Number(deltaSec) || 0);
  const currentQ = session.questions[session.index];
  const nextQuestionSec = Number(session.questionSec || 0) + step;
  const questionTimes = { ...session.questionTimes };

  if (currentQ?.id) {
    questionTimes[currentQ.id] = Math.max(0, Number(questionTimes[currentQ.id] || 0) + step);
  }

  return {
    ...session,
    elapsedSec: Number(session.elapsedSec || 0) + step,
    questionSec: nextQuestionSec,
    questionTimes
  };
}

export function nextQuestion(session) {
  const nextIdx = Math.min(session.index + 1, Math.max(0, session.questions.length - 1));
  return goToQuestion(session, nextIdx);
}

export function getPaletteStatus(session, questionId) {
  const hasAnswer = Boolean(session.answers?.[questionId]);
  const isMarked = Boolean(session.markedForReview?.[questionId]);
  const isVisited = Boolean(session.visited?.[questionId]);

  if (hasAnswer && isMarked) return "answered_marked";
  if (isMarked) return "marked";
  if (hasAnswer) return "answered";
  if (isVisited) return "not_answered";
  return "not_visited";
}

export function calculateScore(session) {
  const questions = Array.isArray(session.questions) ? session.questions : [];
  const marking = session.marking || { correct: 1, wrong: -0.25, unattempted: 0 };

  let rawScore = 0;
  let attempted = 0;
  let correct = 0;
  let wrong = 0;
  let unattempted = 0;
  let penaltyApplied = 0;

  for (const q of questions) {
    const picked = session.answers?.[q.id];
    if (!picked) {
      unattempted += 1;
      const pen = Number(marking.unattempted || 0);
      rawScore += pen;
      penaltyApplied += Math.abs(pen);
      continue;
    }

    attempted += 1;
    if (picked === q.answer) {
      correct += 1;
      rawScore += Number(marking.correct ?? 1);
    } else {
      wrong += 1;
      const wrongDelta = Number(marking.wrong ?? -0.25);
      rawScore += wrongDelta;
      penaltyApplied += Math.abs(wrongDelta);
    }
  }

  const score = Number(rawScore.toFixed(2));
  const accuracy = attempted > 0 ? Number(((correct / attempted) * 100).toFixed(1)) : 0;

  return {
    score,
    attempted,
    correct,
    wrong,
    unattempted,
    penaltyApplied: Number(penaltyApplied.toFixed(2)),
    accuracy
  };
}

export function buildAttemptAnalytics(session) {
  const summary = calculateScore(session);
  const threshold = Number(session.slowThresholdSec || 90);
  const topicMap = new Map();
  const flaggedQuestions = [];
  const mistakeIds = [];
  let totalTimeSpentSec = 0;

  for (const q of session.questions || []) {
    const timeSpent = Math.max(
      Number(session.questionTimes?.[q.id] || 0),
      session.questions[session.index]?.id === q.id ? Number(session.questionSec || 0) : 0
    );
    totalTimeSpentSec += timeSpent;

    const isSlow = timeSpent >= threshold;
    const picked = session.answers?.[q.id];
    const isMarked = Boolean(session.markedForReview?.[q.id]);
    const isCorrect = Boolean(picked && picked === q.answer);
    const isWrong = Boolean(picked && picked !== q.answer);
    const isSkipped = !picked;

    if (isSlow) {
      flaggedQuestions.push({ id: q.id, timeSpentSec: timeSpent });
    }
    if (isWrong || isSkipped || isMarked) {
      mistakeIds.push(q.id);
    }

    const topicName = (q.topic || q.section || "General").trim();
    if (!topicMap.has(topicName)) {
      topicMap.set(topicName, {
        topic: topicName,
        total: 0,
        attempted: 0,
        correct: 0,
        wrong: 0,
        skipped: 0,
        timeSec: 0
      });
    }
    const bucket = topicMap.get(topicName);
    bucket.total += 1;
    bucket.timeSec += timeSpent;
    if (isSkipped) {
      bucket.skipped += 1;
    } else {
      bucket.attempted += 1;
      if (isCorrect) bucket.correct += 1;
      if (isWrong) bucket.wrong += 1;
    }
  }

  const topicBreakdown = Array.from(topicMap.values())
    .map((t) => ({
      ...t,
      accuracy: t.attempted > 0 ? Number(((t.correct / t.attempted) * 100).toFixed(1)) : 0
    }))
    .sort((a, b) => a.accuracy - b.accuracy);

  const weakestTopic = topicBreakdown.find((t) => t.attempted > 0)?.topic || topicBreakdown[0]?.topic || "General";
  const remainingSec = Math.max(0, Number(session.durationSec || 0) - Number(session.elapsedSec || 0));

  return {
    ...summary,
    exam: session.exam,
    mode: session.mode,
    totalQuestions: session.questions.length,
    elapsedSec: Number(session.elapsedSec || 0),
    remainingSec,
    totalTimeSpentSec,
    slowFlagCount: flaggedQuestions.length,
    flaggedQuestions,
    mistakeIds,
    weakestTopic,
    topicBreakdown,
    submittedAt: new Date().toISOString()
  };
}

export function formatHms(totalSec) {
  const safeSec = Math.max(0, Math.floor(Number(totalSec) || 0));
  const h = String(Math.floor(safeSec / 3600)).padStart(2, "0");
  const m = String(Math.floor((safeSec % 3600) / 60)).padStart(2, "0");
  const s = String(safeSec % 60).padStart(2, "0");
  return `${h}:${m}:${s}`;
}
