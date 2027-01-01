import { auth, db } from "./firebase-config.js";
import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
  sendPasswordResetEmail,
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

export async function resetPasswordEmail(email) {
  const cleanEmail = String(email || "").trim().toLowerCase();
  if (!cleanEmail) {
    throw new Error("कृपया पहले अपना ईमेल दर्ज करें।");
  }
  await sendPasswordResetEmail(auth, cleanEmail);
}

export async function saveUserAttempt(uid, attemptId, data) {
  if (typeof uid !== "string" || !uid.trim()) return;
  if (typeof attemptId !== "string" || !attemptId.trim()) return;
  const ref = doc(db, "users", uid.trim(), "attempts", attemptId.trim());
  await setDoc(ref, { ...data, updatedAt: serverTimestamp() }, { merge: true });
}

export async function loadUserAttempt(uid, attemptId = "snapshot") {
  if (typeof uid !== "string" || !uid.trim()) return null;
  if (typeof attemptId !== "string" || !attemptId.trim()) return null;
  const ref = doc(db, "users", uid.trim(), "attempts", attemptId.trim());
  const snap = await getDoc(ref);
  return snap.exists() ? snap.data() : null;
}
