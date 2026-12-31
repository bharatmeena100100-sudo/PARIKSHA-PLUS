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

export async function pullCloudSnapshot(uid) {
  const services = getFirebaseServices();
  if (!services || !uid) return null;
  const ref = doc(services.db, "pariksha_users", uid);
  const snap = await getDoc(ref);
  return snap.exists() ? snap.data() : null;
}

export async function pushCloudSnapshot(uid, payload) {
  const services = getFirebaseServices();
  if (!services || !uid) return false;
  const ref = doc(services.db, "pariksha_users", uid);
  await setDoc(
    ref,
    {
      ...JSON.parse(JSON.stringify(payload)),
      updatedAt: serverTimestamp()
    },
    { merge: true }
  );
  return true;
}

