import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import {
  getAuth,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  GoogleAuthProvider,
  signInWithPopup,
  signOut
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  getFirestore,
  doc,
  getDoc,
  setDoc,
  collection,
  getDocs,
  writeBatch,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";

const CONFIG_STORAGE_KEY = "pariksha_firebase_config_v1";

export function getFirebaseConfig() {
  try {
    const raw = localStorage.getItem(CONFIG_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.apiKey && parsed.projectId) return parsed;
    return null;
  } catch {
    return null;
  }
}

export function saveFirebaseConfig(configObj) {
  localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(configObj));
}

export function clearFirebaseConfig() {
  localStorage.removeItem(CONFIG_STORAGE_KEY);
}

let cachedServices = null;

export function getFirebaseServices() {
  const cfg = getFirebaseConfig();
  if (!cfg) return null;
  if (cachedServices) return cachedServices;

  const app = getApps().length ? getApps()[0] : initializeApp(cfg);
  const auth = getAuth(app);
  const db = getFirestore(app);
  cachedServices = { app, auth, db };
  return cachedServices;
}

export function watchAuthState(cb) {
  const services = getFirebaseServices();
  if (!services) {
    cb(null);
    return () => {};
  }
  return onAuthStateChanged(services.auth, cb);
}

export async function loginEmail(email, password) {
  const services = getFirebaseServices();
  if (!services) throw new Error("Firebase config सेव नहीं है।");
  const cred = await signInWithEmailAndPassword(services.auth, email, password);
  return cred.user;
}

export async function signupEmail(email, password) {
  const services = getFirebaseServices();
  if (!services) throw new Error("Firebase config सेव नहीं है।");
  const cred = await createUserWithEmailAndPassword(services.auth, email, password);
  return cred.user;
}

export async function loginWithGoogle() {
  const services = getFirebaseServices();
  if (!services) throw new Error("Firebase config सेव नहीं है।");
  const provider = new GoogleAuthProvider();
  const cred = await signInWithPopup(services.auth, provider);
  return cred.user;
}

export async function logoutUser() {
  const services = getFirebaseServices();
  if (!services) return;
  await signOut(services.auth);
}

const LISTS = ["tests", "attempts", "mistakes", "blueprints"];

export async function pullCloudSnapshot(uid) {
  const services = getFirebaseServices();
  if (!services || !uid) return null;
  const { db } = services;
  const out = {};
  for (const name of LISTS) {
    out[name] = (await getDocs(collection(db, "users", uid, name))).docs.map((d) => d.data());
  }
  const meta = async (id) => (await getDoc(doc(db, "users", uid, "meta", id))).data();
  out.prefs = await meta("prefs");
  out.deleted = await meta("tombstones");
  if (!out.deleted && !LISTS.some((n) => out[n].length)) {
    const old = await getDoc(doc(db, "pariksha_users", uid));
    if (old.exists()) return old.data();
  }
  return out;
}

export async function pushCloudSnapshot(uid, payload) {
  const services = getFirebaseServices();
  if (!services || !uid) return false;
  const { db } = services;
  const clean = JSON.parse(JSON.stringify(payload));
  const ops = [];
  for (const name of LISTS) {
    const live = new Set();
    for (const r of clean[name] || []) {
      live.add(r.id);
      ops.push((b) => b.set(doc(db, "users", uid, name, encodeURIComponent(r.id)), r));
    }
    for (const id of Object.keys(clean.deleted?.ids || {})) {
      if (!live.has(id)) ops.push((b) => b.delete(doc(db, "users", uid, name, encodeURIComponent(id))));
    }
  }
  for (let i = 0; i < ops.length; i += 450) {
    const batch = writeBatch(db);
    ops.slice(i, i + 450).forEach((op) => op(batch));
    await batch.commit();
  }
  const meta = (id, data) => setDoc(doc(db, "users", uid, "meta", id), { ...data, updatedAt: serverTimestamp() });
  await meta("prefs", clean.prefs || {});
  const { clearedAt = "", ids = {} } = clean.deleted || {};
  await meta("tombstones", { clearedAt, ids });
  return true;
}
