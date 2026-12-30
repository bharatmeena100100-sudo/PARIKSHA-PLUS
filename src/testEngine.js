export function createTestSession(questions, marking = { correct: 1, wrong: -0.25 }) {
  return {
    questions,
    index: 0,
    answers: {},
    elapsedSec: 0,
    questionSec: 0,
    marking
  };
}

export function selectOption(session, questionId, optionKey) {
  return {
    ...session,
    answers: { ...session.answers, [questionId]: optionKey }
  };
}

export function nextQuestion(session) {
  const nextIdx = Math.min(session.index + 1, Math.max(0, session.questions.length - 1));
  return { ...session, index: nextIdx, questionSec: 0 };
}

export function calculateScore(session) {
  let score = 0;
  let attempted = 0;
  let correct = 0;
  let wrong = 0;

  for (const q of session.questions) {
    const picked = session.answers[q.id];
    if (!picked) continue;
    attempted += 1;
    if (picked === q.answer) {
      correct += 1;
      score += session.marking.correct;
    } else {
      wrong += 1;
      score += session.marking.wrong;
    }
  }

  return { score, attempted, correct, wrong };
}

export function formatHms(totalSec) {
  const safeSec = Math.max(0, Math.floor(Number(totalSec) || 0));
  const h = String(Math.floor(safeSec / 3600)).padStart(2, "0");
  const m = String(Math.floor((safeSec % 3600) / 60)).padStart(2, "0");
  const s = String(safeSec % 60).padStart(2, "0");
  return `${h}:${m}:${s}`;
}
