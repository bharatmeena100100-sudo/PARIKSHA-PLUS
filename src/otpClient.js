const STORAGE_KEY = "pariksha_otp_endpoint_v1";
const DEFAULT_OTP_ENDPOINT = "https://script.google.com/macros/s/AKfycbx06HD5_mxKS7idApoN-0Mx70ykIdKN-nLnroWtMQUYLgNU6eLNEo7kTFKZFPQRJoEBxQ/exec";

export function getOtpEndpoint() {
  if (typeof window !== "undefined" && window.__PARIKSHA_OTP_ENDPOINT__) {
    return String(window.__PARIKSHA_OTP_ENDPOINT__).trim();
  }
  try {
    const saved = String(localStorage.getItem(STORAGE_KEY) || "").trim();
    if (saved) return saved;
  } catch (_) {}
  return DEFAULT_OTP_ENDPOINT;
}

export function setOtpEndpoint(url) {
  const clean = String(url || "").trim();
  try {
    localStorage.setItem(STORAGE_KEY, clean);
  } catch (_) {}
  if (typeof window !== "undefined") {
    window.__PARIKSHA_OTP_ENDPOINT__ = clean;
  }
}

async function postOtp(payload) {
  const endpoint = getOtpEndpoint();
  if (!endpoint) {
    throw new Error("OTP endpoint configured nahi hai.");
  }

  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "text/plain;charset=utf-8"
    },
    body: JSON.stringify(payload || {})
  });

  const rawText = await res.text();
  let data = null;
  try {
    data = JSON.parse(rawText);
  } catch (_) {
    throw new Error(rawText || "Invalid OTP server response");
  }

  if (!res.ok || !data || data.ok === false) {
    throw new Error((data && data.error) || "OTP request failed");
  }

  return data;
}

export async function sendOtp(email) {
  return postOtp({
    action: "send_otp",
    email: String(email || "").trim().toLowerCase()
  });
}

export async function requestEmailOtp(email) {
  return sendOtp(email);
}

export async function verifyOtp(email, code) {
  return postOtp({
    action: "verify_otp",
    email: String(email || "").trim().toLowerCase(),
    code: String(code || "").trim()
  });
}

export async function verifyEmailOtp(email, code) {
  return verifyOtp(email, code);
}

if (typeof window !== "undefined") {
  window.ParikshaOtpClient = {
    getOtpEndpoint,
    setOtpEndpoint,
    sendOtp,
    requestEmailOtp,
    verifyOtp,
    verifyEmailOtp
  };
}
