const OTP_ENDPOINT_KEY = "pariksha_otp_endpoint_v1";

export function getOtpEndpoint() {
  try {
    return localStorage.getItem(OTP_ENDPOINT_KEY) || "";
  } catch {
    return "";
  }
}

export function setOtpEndpoint(url) {
  try {
    const clean = String(url || "").trim();
    if (clean) localStorage.setItem(OTP_ENDPOINT_KEY, clean);
    else localStorage.removeItem(OTP_ENDPOINT_KEY);
  } catch {
    // ignore storage errors
  }
}

async function postJson(endpoint, payload) {
  const cleanEndpoint = String(endpoint || "").trim();
  if (!cleanEndpoint) {
    throw new Error("OTP endpoint configured नहीं है। पहले Backend/Apps Script URL सेट करें।");
  }

  const res = await fetch(cleanEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });

  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }

  if (!res.ok || data?.ok === false) {
    throw new Error(data?.message || data?.error || `OTP request failed (${res.status})`);
  }

  return data || { ok: true };
}

export async function requestEmailOtp(email, endpoint = getOtpEndpoint()) {
  const normalizedEmail = String(email || "").trim().toLowerCase();
  if (!normalizedEmail || !normalizedEmail.includes("@")) {
    throw new Error("कृपया सही ईमेल पता दर्ज करें।");
  }

  return postJson(endpoint, {
    action: "send_otp",
    email: normalizedEmail,
    app: "pariksha-ai"
  });
}

export async function verifyEmailOtp(email, code, endpoint = getOtpEndpoint()) {
  const normalizedEmail = String(email || "").trim().toLowerCase();
  const normalizedCode = String(code || "").trim();

  if (!normalizedEmail || !normalizedEmail.includes("@")) {
    throw new Error("कृपया सही ईमेल पता दर्ज करें।");
  }
  if (!/^\d{6}$/.test(normalizedCode)) {
    throw new Error("कृपया 6 अंकों का सही OTP दर्ज करें।");
  }

  const data = await postJson(endpoint, {
    action: "verify_otp",
    email: normalizedEmail,
    code: normalizedCode,
    app: "pariksha-ai"
  });

  return {
    verified: data?.verified !== false,
    token: data?.verificationToken || data?.token || ""
  };
}
