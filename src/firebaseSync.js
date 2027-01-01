import { auth, db } from "./firebase-config.js";
import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/11.0.0/firebase-auth.js";
import {
  doc,
  setDoc,
  getDoc,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/11.0.0/firebase-firestore.js";

export function watchAuth(callback) {
  return onAuthStateChanged(auth, callback);
}

export async function signUpEmail(email, password) {
  const cred = await createUserWithEmailAndPassword(auth, email, password);
  return cred.user;
}

export async function signInEmail(email, password) {
  const cred = await signInWithEmailAndPassword(auth, email, password);
  return cred.user;
}

export async function logoutUser() {
  await signOut(auth);
}

export async function saveUserAttempt(uid, attemptId, data) {
  if (!uid || !attemptId) return;
  const ref = doc(db, "users", String(uid), "attempts", String(attemptId));
  await setDoc(ref, { ...data, updatedAt: serverTimestamp() }, { merge: true });
}

export async function loadUserAttempt(uid, attemptId = "snapshot") {
  if (!uid || !attemptId) return null;
  const ref = doc(db, "users", String(uid), "attempts", String(attemptId));
  const snap = await getDoc(ref);
  return snap.exists() ? snap.data() : null;
}
