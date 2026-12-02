const axios = require("axios");

// Hands an SMS to the Stashr server, whose phones (the SMS Service app) send it. ggnHome keeps no phone queue of its own
// while this is set up: STASHR_SMS_URL is the Stashr server (a comma-separated list is tried in order, because a free server
// can be asleep or down) and STASHR_SMS_KEY is the key Stashr gave this website (its entry in SMS_RELAY_KEYS: "ggnhome=<key>").
// Docs: docs/SMS_RELAY.md in the Stashr repo.

function servers() {
  return String(process.env.STASHR_SMS_URL || "")
    .split(",")
    .map((s) => s.trim().replace(/\/+$/, ""))
    .filter(Boolean);
}

function isConfigured() {
  return servers().length > 0 && Boolean(process.env.STASHR_SMS_KEY);
}

/**
 * Sends one message. Resolves { id, status, expiresAt, server } or throws. A 4xx from Stashr (bad number, bad key) is thrown
 * at once with `.permanent = true`: trying another server would not help. A down/asleep server moves on to the next one.
 */
async function send({ phoneNumber, message, mode = "sms", ttlSec, ref }) {
  const list = servers();
  const key = process.env.STASHR_SMS_KEY;
  if (!list.length || !key) throw new Error("Stashr SMS relay is not configured");
  const timeout = Number(process.env.STASHR_SMS_TIMEOUT_MS) || 8000;
  let lastError;
  for (const base of list) {
    try {
      const res = await axios.post(
        `${base}/api/sms-relay/send`,
        { phoneNumber, message, mode, ttlSec, ref },
        { headers: { Authorization: `Bearer ${key}` }, timeout }
      );
      return { ...res.data, server: base };
    } catch (e) {
      lastError = e;
      const status = e.response && e.response.status;
      // 400/401 are about this request, not the server; 429 means slow down. None of them improve on another server.
      if (status && status < 500 && status !== 404 && status !== 408) {
        e.permanent = true;
        throw e;
      }
    }
  }
  throw lastError;
}

module.exports = { isConfigured, send, servers };
