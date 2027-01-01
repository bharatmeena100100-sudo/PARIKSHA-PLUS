// IndexedDB with localStorage fallback. Invalid records are refused, never thrown.
export const STORES = ["tests", "attempts", "mistakes", "mergedNotes", "blueprints", "prefs"];
const SCHEMAS = {
  tests: { id: "string" },
  attempts: { id: "string", score: "number" },
  mistakes: { id: "string", question: "string" },
  mergedNotes: { id: "string", text: "string" },
  blueprints: { id: "string", durationSec: "number" },
  prefs: { id: "string" }
};
export const isValid = (store, r) =>
  Boolean(SCHEMAS[store] && r && Object.entries(SCHEMAS[store]).every(([k, t]) => typeof r[k] === t));
export const filterValidRecords = (store, records) =>
  Array.isArray(records) ? records.filter((record) => isValid(store, record)) : [];

const UID_KEY = "pariksha_v2_uid";
let scope = "guest";
try { scope = localStorage.getItem(UID_KEY) || "guest"; } catch {}
const suffix = () => (scope === "guest" ? "" : "__" + scope);
export const getScope = () => scope;

let dbPromise;
function openDb() {
  dbPromise ||= new Promise((resolve) => {
    try {
      const req = indexedDB.open("pariksha_v2" + suffix(), 1);
      req.onupgradeneeded = () => STORES.forEach((s) => req.result.createObjectStore(s, { keyPath: "id" }));
      req.onsuccess = () => resolve(req.result);
      req.onerror = req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

const lsKey = (s) => "pariksha_v2_" + s + suffix();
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
  // Keep the in-memory copy current, or a later import would rewrite the store without it.
  if (store === "blueprints") mem.blueprints = [...mem.blueprints.filter((r) => r.id !== record.id), record];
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

export async function exportBackup({ prefs, mergedNotes = [] } = {}) {
  await queue; // never read a store while it is being rewritten
  const out = { exportedAt: new Date().toISOString() };
  for (const s of STORES) {
    const map = new Map([...(await getAll(s)), ...(mem[s] || [])].map((r) => [r.id, r]));
    if (s === "mergedNotes") filterValidRecords(s, mergedNotes).forEach((r) => map.set(r.id, r));
    if (s === "prefs" && prefs) map.set("prefs", { ...prefs, id: "prefs" });
    out[s] = [...map.values()];
  }
  out.counts = Object.fromEntries(STORES.map((s) => [s, out[s].length]));
  return out;
}

const STORAGE_KEYS = { attempts: "attempts", mistakes: "mistakes", tests: "tests" };
const mem = { attempts: [], mistakes: [], tests: [], mergedNotes: [], blueprints: [] };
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

const stamp = (r) => String(r?.updatedAt || r?.submittedAt || "");
export const isRecordAlive = (record, tombstone = {}) => {
  if (!record || typeof record !== "object" || !record.id) return false;
  const at = stamp(record);
  return !(tombstone.ids?.[record.id] && tombstone.ids[record.id] >= at) &&
    !(tombstone.clearedAt && tombstone.clearedAt >= at);
};
const byId = (a, b) => {
  const map = new Map();
  for (const r of [...a, ...b]) if (r?.id && (!map.has(r.id) || stamp(r) >= stamp(map.get(r.id)))) map.set(r.id, r);
  return [...map.values()];
};
const newestFirst = (l) => l.sort((a, b) => String(b.submittedAt).localeCompare(String(a.submittedAt)));

export async function init() {
  for (const k of Object.keys(mem)) mem[k] = await getAll(k);
  if (scope === "guest" && !legacy("pariksha_v2_migrated", false)) {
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

const asMap = (ids) => (Array.isArray(ids) ? Object.fromEntries(ids.map((i) => [i, new Date().toISOString()])) : ids || {});
export function getTombstone() {
  const t = legacy("pariksha_v2_deleted" + suffix(), {});
  return { clearedAt: t.clearedAt || "", ids: asMap(t.ids) };
}
function setTombstone(t) {
  const ids = Object.fromEntries(Object.entries(t.ids).slice(-2000));
  try { localStorage.setItem("pariksha_v2_deleted" + suffix(), JSON.stringify({ clearedAt: t.clearedAt, ids })); } catch {}
}

export function importBackup(data, { restore = false } = {}) {
  const local = getTombstone();
  const remote = data?.deleted || {};
  const dead = { clearedAt: [local.clearedAt, remote.clearedAt || ""].sort()[1], ids: { ...local.ids } };
  for (const [id, at] of Object.entries(asMap(remote.ids))) if (!dead.ids[id] || at > dead.ids[id]) dead.ids[id] = at;
  const now = new Date().toISOString();
  const incoming = (k) => (restore ? (data[k] || []).map((r) => ({ ...r, updatedAt: now })) : data[k]);
  setTombstone(dead);
  for (const k of Object.keys(mem)) {
    const existing = filterValidRecords(k, mem[k]);
    const restored = Array.isArray(data?.[k]) ? filterValidRecords(k, incoming(k)) : [];
    const list = Array.isArray(data?.[k]) ? byId(existing, restored) : existing;
    safeWriteJson(k, list.filter((record) => isRecordAlive(record, dead)));
  }
  newestFirst(mem.attempts);
}

export const getTests = () => mem.tests;
export function saveTests(list) {
  const old = new Map(mem.tests.map((t) => [t.id, JSON.stringify(t)]));
  const now = new Date().toISOString();
  safeWriteJson("tests", list.map((t) => (old.get(t.id) === JSON.stringify(t) ? t : { ...t, updatedAt: now })));
}
export function deleteTest(id) {
  const next = getTests().filter((t) => t.id !== id);
  const t = getTombstone();
  t.ids[id] = new Date().toISOString();
  setTombstone(t);
  safeWriteJson("tests", next);
  return next;
}

export async function clearAll() {
  const now = new Date().toISOString();
  const ids = { ...getTombstone().ids };
  for (const r of Object.values(mem).flat()) ids[r.id] = now;
  setTombstone({ clearedAt: now, ids });
  for (const k of Object.keys(mem)) safeWriteJson(k, []);
  await queue;
}

export async function switchScope(uid, { adoptGuest = false } = {}) {
  await queue;
  const moving = adoptGuest
    ? { tests: mem.tests, attempts: mem.attempts, mistakes: mem.mistakes, blueprints: mem.blueprints }
    : null;
  if (moving) { for (const k of Object.keys(mem)) safeWriteJson(k, []); await queue; }
  scope = uid || "guest";
  dbPromise = undefined;
  try {
    localStorage.setItem(UID_KEY, scope);
    localStorage.removeItem("pariksha_app_state_v1");
  } catch {}
  for (const k of Object.keys(mem)) mem[k] = await getAll(k);
  if (moving) { importBackup(moving, { restore: true }); await queue; }
}
export const hasRecords = () => Object.values(mem).some((l) => l.length);

export function getAttemptsHistory() {
  const list = safeReadJson(STORAGE_KEYS.attempts, []);
  return Array.isArray(list) ? list : [];
}

function finiteRecordNumber(value, fallback = 0) {
  if (value == null || value === "") return fallback;
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

export function normalizeAttemptRecord(record = {}) {
  const totalQuestions = Math.max(0, Math.floor(finiteRecordNumber(record.totalQuestions, 0)));
  return {
    id: record.id || "att_" + Date.now(),
    testId: record.testId || "",
    title: record.title || "Mock Test",
    exam: record.exam || "RRB JE CBT-2",
    mode: record.mode || "exam",
    submitReason: record.submitReason || "manual",
    totalQuestions,
    maxScore: finiteRecordNumber(record.maxScore, totalQuestions),
    score: finiteRecordNumber(record.score, 0),
    accuracy: Math.max(0, Math.min(100, finiteRecordNumber(record.accuracy, 0))),
    correct: Math.max(0, Math.floor(finiteRecordNumber(record.correct, 0))),
    wrong: Math.max(0, Math.floor(finiteRecordNumber(record.wrong, 0))),
    unattempted: Math.max(0, Math.floor(finiteRecordNumber(record.unattempted, 0))),
    penaltyApplied: Math.max(0, finiteRecordNumber(record.penaltyApplied, 0)),
    slowFlagCount: Math.max(0, Math.floor(finiteRecordNumber(record.slowFlagCount, 0))),
    weakestTopic: record.weakestTopic || "General",
    topicBreakdown: Array.isArray(record.topicBreakdown)
      ? record.topicBreakdown.filter((item) => item && typeof item === "object" && !Array.isArray(item))
      : [],
    questionReview: Array.isArray(record.questionReview)
      ? record.questionReview.filter((item) => item && typeof item === "object" && !Array.isArray(item))
      : [],
    submittedAt: record.submittedAt || new Date().toISOString()
  };
}

export function saveAttemptRecord(record) {
  if (!record || typeof record !== "object") return getAttemptsHistory();
  const current = getAttemptsHistory();
  const entry = normalizeAttemptRecord(record);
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
  const t = getTombstone();
  t.ids[id] = new Date().toISOString();
  setTombstone(t);
  safeWriteJson(STORAGE_KEYS.mistakes, next);
  return next;
}

export function upsertMistakesFromSession(session, analytics, testMeta = {}) {
  const existing = getMistakeNotebook();
  const byIdMap = new Map(existing.map((item) => [item.id, item]));
  const mistakeSet = new Set(analytics?.mistakeIds || []);
  const flaggedMap = new Map((analytics?.flaggedQuestions || []).map((f) => [f.id, f.timeSpentSec]));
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
    if (flaggedMap.has(q.id)) reasons.push(`slow_${Math.max(30, Math.min(3600, finiteRecordNumber(session?.slowThresholdSec, 90)))}s`);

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
      timeSpentSec: Math.max(0, finiteRecordNumber(flaggedMap.get(q.id) ?? session.questionTimes?.[q.id], 0)),
      repeatCount: Number(prev?.repeatCount || 0) + 1,
      updatedAt: new Date().toISOString()
    });
  }

  const next = Array.from(byIdMap.values()).slice(0, 500);
  safeWriteJson(STORAGE_KEYS.mistakes, next);
  return next;
}
