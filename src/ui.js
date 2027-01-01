import { I18N } from "./i18n.js";
import { watchAuth } from "./firebaseSync.js";

let currentFirebaseUser = null;

export function getCurrentFirebaseUser() {
  return currentFirebaseUser;
}

export function initAuthWatcher(onUserChange) {
  try {
    return watchAuth((user) => {
      currentFirebaseUser = user || null;
      if (typeof onUserChange === "function") {
        onUserChange(currentFirebaseUser);
      }
    });
  } catch (err) {
    console.warn("Auth watcher failed:", err);
    return () => {};
  }
}

export function formatQuestionText(text) {
  return String(text || "")
    .replace(/\s+\/\s+(?=[\u0900-\u097f])/g, "\n\n")
    .replace(/\s*(?=(Assertion|अभिकथन|कथन)\s*\(A\))/g, "\n")
    .replace(/\s*(?=(Reason|कारण)\s*\(R\))/g, "\n")
    .trim();
}

export function applyTheme(theme = "light") {
  const mode = theme === "dark" ? "dark" : "light";
  document.documentElement.setAttribute("data-theme", mode);
  try {
    localStorage.setItem("pariksha_theme_v1", mode);
  } catch {}
}

export function maskApiKey(key = "") {
  const clean = String(key || "").trim();
  if (clean.length <= 8) return clean ? "••••••••" : "";
  return clean.slice(0, 4) + "••••••••" + clean.slice(-4);
}

export function paletteBadgeMeta(status) {
  switch (status) {
    case "answered_marked":
      return { label: "Ans + Review", className: "pal-ans-review" };
    case "marked":
      return { label: "Review", className: "pal-review" };
    case "answered":
      return { label: "Answered", className: "pal-ans" };
    case "not_answered":
      return { label: "Skipped", className: "pal-skip" };
    default:
      return { label: "Unvisited", className: "pal-idle" };
  }
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function renderAnalyticsHtml(analytics, lang = "hi") {
  const dict = I18N[lang] || I18N.hi;
  const rows = (analytics?.topicBreakdown || [])
    .map(
      (t) => `
      <div class="topic-row">
        <div class="topic-meta">
          <strong>${escapeHtml(t.topic)}</strong>
          <span>${t.accuracy}% (${t.correct}/${t.attempted} • ${t.timeSec}s)</span>
        </div>
        <div class="bar-track"><div class="bar-fill" style="width:${Math.min(100, Math.max(0, t.accuracy))}%"></div></div>
      </div>`
    )
    .join("");

  return `
    <section class="analytics-card">
      <h3>${escapeHtml(analytics?.exam || "Exam")} — Result Summary</h3>
      <div class="kpi-grid">
        <div><strong>Score</strong><span>${analytics?.score ?? 0}</span></div>
        <div><strong>Accuracy</strong><span>${analytics?.accuracy ?? 0}%</span></div>
        <div><strong>Correct / Wrong</strong><span>${analytics?.correct ?? 0} / ${analytics?.wrong ?? 0}</span></div>
        <div><strong>Unattempted</strong><span>${analytics?.unattempted ?? 0}</span></div>
        <div><strong>Penalty</strong><span>-${analytics?.penaltyApplied ?? 0}</span></div>
        <div><strong>${dict.slowFlag}</strong><span>${analytics?.slowFlagCount ?? 0}</span></div>
      </div>
      <div class="topic-list">${rows || "<p>No topic data yet.</p>"}</div>
      <button type="button" data-action="practice-weakest" data-topic="${escapeHtml(analytics?.weakestTopic || "General")}">
        ${dict.weakestTopicCta}: ${escapeHtml(analytics?.weakestTopic || "General")}
      </button>
    </section>
  `;
}

export function renderHistoryListHtml(attempts = [], lang = "hi") {
  const dict = I18N[lang] || I18N.hi;
  if (!attempts.length) {
    return `<section class="history-card"><h3>${dict.historyTitle}</h3><p>${dict.noAttempts}</p></section>`;
  }
  const items = attempts
    .map(
      (a) => `
      <article class="history-item">
        <div><strong>${escapeHtml(a.title)}</strong> (${escapeHtml(a.exam)})</div>
        <div>Score: <strong>${a.score}</strong> • Accuracy: <strong>${a.accuracy}%</strong> • Slow 90s+: ${a.slowFlagCount}</div>
        <small>Weakest: ${escapeHtml(a.weakestTopic)} • ${new Date(a.submittedAt).toLocaleString()}</small>
      </article>`
    )
    .join("");
  return `<section class="history-card"><h3>${dict.historyTitle}</h3>${items}</section>`;
}

export function renderMistakesListHtml(mistakes = [], lang = "hi") {
  const dict = I18N[lang] || I18N.hi;
  if (!mistakes.length) {
    return `<section class="mistakes-card"><h3>${dict.mistakesTitle}</h3><p>${dict.noMistakes}</p></section>`;
  }
  const items = mistakes
    .map(
      (m) => `
      <article class="mistake-item">
        <div><strong>[${escapeHtml(m.topic)}]</strong> ${escapeHtml(m.question)}</div>
        <div>Answer: <strong>${escapeHtml(m.answer)}</strong> • Reasons: ${escapeHtml((m.reasons || []).join(", "))}</div>
        <small>Source: ${escapeHtml(m.note_ref?.page_no || m.sourcePage || "")}</small>
      </article>`
    )
    .join("");
  return `<section class="mistakes-card"><h3>${dict.mistakesTitle}</h3>${items}</section>`;
}
