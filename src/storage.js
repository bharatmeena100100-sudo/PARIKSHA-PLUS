// IndexedDB with localStorage fallback. Invalid records are refused, never thrown.
export const STORES = ["tests", "attempts", "mistakes", "mergedNotes", "blueprints", "prefs"];
const SCHEMAS = {
  tests: { id: "string" }, attempts: { id: "string", score: "number" },
  mistakes: { id: "string", question: "string" }, mergedNotes: { id: "string", text: "string" },
  blueprints: { id: "string", durationSec: "number" }, prefs: { id: "string" }
};
export const isValid = (store, r) =>
  Boolean(SCHEMAS[store] && r && Object.entries(SCHEMAS[store]).every(([k, t]) => typeof r[k] === t));

let dbPromise;
function openDb() {
  dbPromise ||= new Promise((resolve) => {
    try {
      const req = indexedDB.open("pariksha_v2", 1);
      req.onupgradeneeded = () => STORES.forEach((s) => req.result.createObjectStore(s, { keyPath: "id" }));
      req.onsuccess = () => resolve(req.result);
      req.onerror = req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}
const lsKey = (s) => "pariksha_v2_" + s;
function lsRead(s) {
  try { return JSON.parse(localStorage.getItem(lsKey(s))) || {}; } catch { return {}; }
}
const run = (db, store, mode, fn) => new Promise((resolve, reject) => {
  const tx = db.transaction(store, mode);
  const req = fn(tx.objectStore(store));
  tx.oncomplete = () => resolve(req.result);
  tx.onerror = tx.onabort = () => reject(tx.error);
});

export async function put(store, record) {
  if (!isValid(store, record)) return false;
  try {
    const db = await openDb();
    if (db) await run(db, store, "readwrite", (o) => o.put(record));
    else localStorage.setItem(lsKey(store), JSON.stringify({ ...lsRead(store), [record.id]: record }));
    return true;
  } catch {
    return false;
  }
}
export async function getAll(store) {
  try {
    const db = await openDb();
    const list = db ? await run(db, store, "readonly", (o) => o.getAll()) : Object.values(lsRead(store));
    return list.filter((r) => isValid(store, r));
  } catch {
    return [];
  }
}
export async function exportBackup() {
  const out = { exportedAt: new Date().toISOString() };
  for (const s of STORES) out[s] = await getAll(s);
  return out;
}

const STORAGE_KEYS = { attempts: "attempts", mistakes: "mistakes", tests: "tests" };
const mem = { attempts: [], mistakes: [], tests: [] };
const safeReadJson = (k, fallback) => mem[k] || fallback;
let queue = Promise.resolve();
function safeWriteJson(k, list) {
  mem[k] = list;
  queue = queue.then(async () => {
    const db = await openDb();
    if (db) await run(db, k, "readwrite", (o) => o.clear());
    else localStorage.removeItem(lsKey(k));
    for (const r of list) await put(k, r);
  }).catch(() => {});
}
function legacy(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) || fallback; } catch { return fallback; }
}
const byId = (a, b) => [...new Map([...a, ...b].filter((r) => r && r.id).map((r) => [r.id, r])).values()];
const newestFirst = (l) => l.sort((a, b) => String(b.submittedAt).localeCompare(String(a.submittedAt)));

export async function init() {
  for (const k of Object.keys(mem)) mem[k] = await getAll(k);
  if (!legacy("pariksha_v2_migrated", false)) {
    importBackup({
      attempts: legacy("pariksha_attempts_v1", []),
      mistakes: legacy("pariksha_mistakes_v1", []),
      tests: legacy("pariksha_app_state_v1", {}).customTests || []
    });
    await queue;
    try { localStorage.setItem("pariksha_v2_migrated", "true"); } catch {}
  }
  newestFirst(mem.attempts);
}
const DELETED = "pariksha_v2_deleted";
export const getTombstone = () => legacy(DELETED, { clearedAt: "", ids: [] });
function setTombstone(t) {
  try { localStorage.setItem(DELETED, JSON.stringify(t)); } catch {}
}
export function importBackup(data, { restore = false } = {}) {
  const local = getTombstone(), remote = data?.deleted || {};
  const dead = restore ? { clearedAt: "", ids: [] } : {
    clearedAt: [local.clearedAt, remote.clearedAt || ""].sort()[1],
    ids: [...new Set([...local.ids, ...(remote.ids || [])])]
  };
  setTombstone(dead);
  const ids = new Set(dead.ids);
  const alive = (r) => {
    const at = r?.submittedAt || r?.updatedAt;
    return r && !ids.has(r.id) && !(at && at <= dead.clearedAt);
  };
  for (const k of Object.keys(mem)) {
    if (Array.isArray(data?.[k])) safeWriteJson(k, byId(data[k], mem[k]).filter(alive));
    else if (!restore) safeWriteJson(k, mem[k].filter(alive));
  }
  newestFirst(mem.attempts);
  for (const b of data?.blueprints || []) put("blueprints", b);
}
export const getTests = () => mem.tests;
export const saveTests = (list) => safeWriteJson("tests", list);
export async function clearAll() {
  const ids = Object.values(mem).flat().map((r) => r.id);
  setTombstone({ clearedAt: new Date().toISOString(), ids: [...getTombstone().ids, ...ids].slice(-2000) });
  for (const k of Object.keys(mem)) safeWriteJson(k, []);
  await queue;
}

export function getAttemptsHistory() {
  const list = safeReadJson(STORAGE_KEYS.attempts, []);
  return Array.isArray(list) ? list : [];
}

export function saveAttemptRecord(record) {
  if (!record || typeof record !== "object") return getAttemptsHistory();
  const current = getAttemptsHistory();
  const entry = {
    id: record.id || "att_" + Date.now(),
    testId: record.testId || "",
    title: record.title || "Mock Test",
    exam: record.exam || "RRB JE CBT-2",
    mode: record.mode || "exam",
    submitReason: record.submitReason || "manual",
    score: Number(record.score ?? 0),
    accuracy: Number(record.accuracy ?? 0),
    correct: Number(record.correct ?? 0),
    wrong: Number(record.wrong ?? 0),
    unattempted: Number(record.unattempted ?? 0),
    penaltyApplied: Number(record.penaltyApplied ?? 0),
    slowFlagCount: Number(record.slowFlagCount ?? 0),
    weakestTopic: record.weakestTopic || "General",
    topicBreakdown: Array.isArray(record.topicBreakdown) ? record.topicBreakdown : [],
    questionReview: Array.isArray(record.questionReview) ? record.questionReview : [],
    submittedAt: record.submittedAt || new Date().toISOString()
  };

  const next = [entry, ...current].slice(0, 100);
  safeWriteJson(STORAGE_KEYS.attempts, next);
  return next;
}

export function getMistakeNotebook() {
  const list = safeReadJson(STORAGE_KEYS.mistakes, []);
  return Array.isArray(list) ? list : [];
}

export function resolveMistake(id) {
  const next = getMistakeNotebook().filter((m) => m.id !== id);
  safeWriteJson(STORAGE_KEYS.mistakes, next);
  return next;
}

export function upsertMistakesFromSession(session, analytics, testMeta = {}) {
  const existing = getMistakeNotebook();
  const byIdMap = new Map(existing.map((item) => [item.id, item]));
  const mistakeSet = new Set(analytics?.mistakeIds || []);
  const flaggedMap = new Map(
    (analytics?.flaggedQuestions || []).map((f) => [f.id, f.timeSpentSec])
  );
  const skipKey = session?.skipKey || null;

  for (const q of session?.questions || []) {
    if (!q || !q.id) continue;
    const rawPicked = session.answers?.[q.id] || null;
    const picked = rawPicked === skipKey ? null : rawPicked;
    const isMarked = Boolean(session.markedForReview?.[q.id]);
    const isWrong = Boolean(picked && picked !== q.answer);
    const isSkipped = !picked;

    if (!mistakeSet.has(q.id) && !isWrong && !isSkipped && !isMarked) continue;

    const reasons = [];
    if (isWrong) reasons.push("wrong");
    if (isSkipped) reasons.push("skipped");
    if (isMarked) reasons.push("marked");
    if (flaggedMap.has(q.id)) reasons.push("slow_90s");

    const prev = byIdMap.get(q.id);
    byIdMap.set(q.id, {
      id: q.id,
      exam: session.exam || testMeta.exam || "RRB JE CBT-2",
      topic: q.topic || q.section || "General",
      difficulty: q.difficulty || "moderate",
      question: q.question,
      options: q.options,
      answer: q.answer,
      picked,
      explanation: q.explanation || "",
      sourcePage: q.sourcePage || "",
      snippet: q.snippet || "",
      note_ref: q.note_ref || { page_no: q.sourcePage || "", snippet: q.snippet || "" },
      reasons,
      timeSpentSec: Number(flaggedMap.get(q.id) ?? session.questionTimes?.[q.id] ?? 0),
      repeatCount: Number(prev?.repeatCount || 0) + 1,
      updatedAt: new Date().toISOString()
    });
  }

  const next = Array.from(byIdMap.values()).slice(0, 500);
  safeWriteJson(STORAGE_KEYS.mistakes, next);
  return next;
}
