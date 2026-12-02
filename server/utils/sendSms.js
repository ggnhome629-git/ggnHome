const axios = require("axios");
require("dotenv").config();

// Two ways to send, picked from env vars:
//
// 0. Stashr relay (when STASHR_SMS_URL and STASHR_SMS_KEY are set): see utils/stashrRelay.js. Every SMS goes through Stashr and
//    nowhere else; the local queue below is then used only if you also set SMS_LOCAL_FALLBACK=true.
// 1. Own gateway (default): device key is SMS_DEVICE_KEY (testing default: test123). The OTP is put in the SmsQueue
//    collection and our Android app (sms-gateway-app/) polls /sms-gateway/next,
//    sending the SMS from the phone's SIM.
// 2. Third-party gateway (sms-gate.app): set SMS_GATEWAY_USER + SMS_GATEWAY_PASSWORD
//    (optionally SMS_GATEWAY_URL).

const DEFAULT_COUNTRY_CODE = process.env.SMS_DEFAULT_COUNTRY_CODE || "+91";

function useThirdParty() {
  return Boolean(process.env.SMS_GATEWAY_USER && process.env.SMS_GATEWAY_PASSWORD);
}

function isSmsConfigured() {
  // The own-gateway queue is always on (device key defaults to a test value).
  return true;
}

// "9876543210" -> "+919876543210"; leaves numbers that already have + untouched
function toE164(mobileNumber) {
  const raw = String(mobileNumber || "").trim().replace(/[\s-]/g, "");
  if (raw.startsWith("+")) return raw;
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 10) return `${DEFAULT_COUNTRY_CODE}${digits}`;
  return `+${digits}`;
}

async function sendSms(mobileNumber, message, kind = "otp") {
  if (!isSmsConfigured()) throw new Error("SMS gateway is not configured");

  // The admin can temporarily switch GGN Home OTPs to app-only preview mode.
  // Otherwise preserve the existing SMS delivery path (Android SIM or third-party gateway).
  const SmsSetting = require("../models/SmsSetting.model");
  const setting = await SmsSetting.findOne({ key: "ggnhome" }).lean();

  // Hand the message to the Stashr server (STASHR_SMS_URL + STASHR_SMS_KEY). Its phones send it, or just show the OTP when the
  // admin chose app-preview mode.
  const relay = require("./stashrRelay");
  if (relay.isConfigured() && !useThirdParty()) {
    const SmsLog = require("../models/SmsLog.model");
    const phoneNumber = toE164(mobileNumber);
    const preview = kind === "otp" && Boolean(setting && setting.showOtpOnAndroid === true);
    try {
      const out = await relay.send({ phoneNumber, message, mode: preview ? "display" : "sms", ttlSec: kind === "otp" ? 240 : 600, ref: kind });
      await SmsLog.create({ queueId: `stashr:${out.id}`, phoneNumber, kind, status: preview ? "preview" : "queued" }).catch(() => {});
      return { id: out.id, relayed: true, preview };
    } catch (e) {
      const why = (e.response && e.response.status) || e.code || e.message;
      // Every SMS goes through Stashr and nowhere else. The old local phone queue is used only if SMS_LOCAL_FALLBACK=true.
      if (process.env.SMS_LOCAL_FALLBACK !== "true") {
        console.error("Stashr SMS relay failed:", why);
        throw new Error("SMS could not be sent: the Stashr SMS server did not accept it");
      }
      console.error("Stashr SMS relay failed, using the local queue:", why);
    }
  }
  if (kind === "otp" && setting && setting.showOtpOnAndroid === true) {
    const SmsQueue = require("../models/SmsQueue.model");
    const SmsLog = require("../models/SmsLog.model");
    const phoneNumber = toE164(mobileNumber);
    const queued = await SmsQueue.create({ phoneNumber, message, kind, status: "preview", assignedDevice: null });
    await SmsLog.create({ queueId: String(queued._id), phoneNumber, kind, status: "preview" }).catch(() => {});
    return { ...queued.toObject(), preview: true };
  }

  if (!useThirdParty()) {
    const SmsQueue = require("../models/SmsQueue.model");
    const { pickDevice } = require("../controllers/smsGateway.controller");
    // Existing behaviour: randomly assign an online phone when possible; otherwise leave it open.
    const assignedDevice = await pickDevice();
    const SmsLog = require("../models/SmsLog.model");
    const phoneNumber = toE164(mobileNumber);
    const queued = await SmsQueue.create({ phoneNumber, message, assignedDevice });
    await SmsLog.create({ queueId: String(queued._id), phoneNumber, kind, assignedDevice }).catch(() => {});
    return queued;
  }

  const baseUrl = (process.env.SMS_GATEWAY_URL || "https://api.sms-gate.app/3rdparty/v1").replace(/\/+$/, "");
  const res = await axios.post(
    `${baseUrl}/messages`,
    { message, phoneNumbers: [toE164(mobileNumber)] },
    {
      auth: { username: process.env.SMS_GATEWAY_USER, password: process.env.SMS_GATEWAY_PASSWORD },
      timeout: 10000,
    }
  );
  return res.data;
}

const SUPPORT_MOBILE = "9654131789";
const SUPPORT_EMAIL = "support@ggnhome.com";

// The SMS people receive:
// "Hi, the code for ggnhome.com is ABCF. For help call 9654131789 or email support@ggnhome.com"
function otpSmsText(otp) {
  return `Hi, the code for ggnhome.com is ${otp}. For help call ${SUPPORT_MOBILE} or email ${SUPPORT_EMAIL}`;
}

function sendOtpSms(mobileNumber, otp) {
  return sendSms(mobileNumber, otpSmsText(otp), "otp");
}

module.exports = { sendSms, sendOtpSms, otpSmsText, isSmsConfigured, toE164 };
