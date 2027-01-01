import { initializeApp } from "https://www.gstatic.com/firebasejs/11.0.0/firebase-app.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/11.0.0/firebase-auth.js";
import { getFirestore } from "https://www.gstatic.com/firebasejs/11.0.0/firebase-firestore.js";

const firebaseConfig = {
  apiKey: "AIzaSyBThPWQ7v8DrAABbL_qeE01Bv_tvOU93KU",
  authDomain: "pariksha-ai-6e99f.firebaseapp.com",
  projectId: "pariksha-ai-6e99f",
  storageBucket: "pariksha-ai-6e99f.firebasestorage.app",
  messagingSenderId: "48426131160",
  appId: "1:48426131160:web:2a662cfc7ecfae78c981ad",
  measurementId: "G-F7TGQNVB4S"
};

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);
