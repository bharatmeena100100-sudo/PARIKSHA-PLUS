(function () {
  const STORAGE_KEY = "pariksha_otp_endpoint_v1";

  function getEndpoint() {
    if (typeof window !== "undefined" && window.__PARIKSHA_OTP_ENDPOINT__) {
      return String(window.__PARIKSHA_OTP_ENDPOINT__).trim();
    }
    try {
      return String(localStorage.getItem(STORAGE_KEY) || "").trim();
    } catch (_) {
      return "";
    }
  }

  function setEndpoint(url) {
    const clean = String(url || "").trim();
    try {
      localStorage.setItem(STORAGE_KEY, clean);
    } catch (_) {}
    if (typeof window !== "undefined") {
      window.__PARIKSHA_OTP_ENDPOINT__ = clean;
    }
  }

  async function postOtp(payload) {
    const endpoint = getEndpoint();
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

  async function sendOtp(email) {
    return postOtp({
      action: "send_otp",
      email: String(email || "").trim().toLowerCase()
    });
  }

  async function verifyOtp(email, code) {
    return postOtp({
      action: "verify_otp",
      email: String(email || "").trim().toLowerCase(),
      code: String(code || "").trim()
    });
  }

  window.ParikshaOtpClient = {
    getEndpoint,
    setEndpoint,
    sendOtp,
    verifyOtp
  };
})();
