/**
 * ggnHome hands its SMS to the Stashr server (utils/stashrRelay.js); the local phone queue is only the fallback.
 */
jest.mock("axios", () => ({ post: jest.fn() }));
jest.mock("../models/SmsSetting.model", () => ({ findOne: jest.fn(() => ({ lean: async () => null })) }));
jest.mock("../models/SmsQueue.model", () => ({ create: jest.fn(async (d) => ({ _id: "q1", ...d, toObject: () => ({ _id: "q1", ...d }) })) }));
jest.mock("../models/SmsLog.model", () => ({ create: jest.fn(async () => ({})) }));
jest.mock("../controllers/smsGateway.controller", () => ({ pickDevice: jest.fn(async () => null) }));

const axios = require("axios");
const SmsSetting = require("../models/SmsSetting.model");
const SmsQueue = require("../models/SmsQueue.model");
const SmsLog = require("../models/SmsLog.model");

// The relay reads its settings on every call, so one copy of the module serves every test.
const load = () => require("../utils/sendSms");

beforeEach(() => {
  jest.clearAllMocks();
  delete process.env.STASHR_SMS_URL;
  delete process.env.STASHR_SMS_KEY;
  delete process.env.SMS_GATEWAY_USER;
  delete process.env.SMS_GATEWAY_PASSWORD;
  SmsSetting.findOne.mockImplementation(() => ({ lean: async () => null }));
});

describe("with the Stashr relay set up", () => {
  beforeEach(() => {
    process.env.STASHR_SMS_URL = "https://stashr-a.example/,https://stashr-b.example";
    process.env.STASHR_SMS_KEY = "ggn-secret";
  });

  it("posts the SMS to Stashr with this website's key, and keeps nothing in the local queue", async () => {
    axios.post.mockResolvedValue({ data: { id: "r1", status: "queued" } });
    const { sendSms } = load();
    const out = await sendSms("9876543210", "Your code is 1234", "otp");
    expect(out).toMatchObject({ id: "r1", relayed: true, preview: false });
    const [url, body, opts] = axios.post.mock.calls[0];
    expect(url).toBe("https://stashr-a.example/api/sms-relay/send");
    expect(body).toMatchObject({ phoneNumber: "+919876543210", message: "Your code is 1234", mode: "sms", ttlSec: 240 });
    expect(opts.headers.Authorization).toBe("Bearer ggn-secret");
    expect(SmsQueue.create).not.toHaveBeenCalled();
    // The log never holds the text (it has the OTP).
    expect(SmsLog.create.mock.calls[0][0]).toEqual({ queueId: "stashr:r1", phoneNumber: "+919876543210", kind: "otp", status: "queued" });
  });

  it("asks the phone to only show the OTP when the admin chose app-preview mode", async () => {
    SmsSetting.findOne.mockImplementation(() => ({ lean: async () => ({ showOtpOnAndroid: true }) }));
    axios.post.mockResolvedValue({ data: { id: "r2" } });
    const { sendSms } = load();
    const out = await sendSms("9876543210", "Your code is 5555", "otp");
    expect(out.preview).toBe(true);
    expect(axios.post.mock.calls[0][1].mode).toBe("display");
    expect(SmsLog.create.mock.calls[0][0].status).toBe("preview");
  });

  it("tries the next Stashr server when the first is down", async () => {
    axios.post.mockRejectedValueOnce(Object.assign(new Error("timeout"), { code: "ECONNABORTED" })).mockResolvedValueOnce({ data: { id: "r3" } });
    const { sendSms } = load();
    expect((await sendSms("9876543210", "x")).id).toBe("r3");
    expect(axios.post.mock.calls[1][0]).toBe("https://stashr-b.example/api/sms-relay/send");
  });

  it("fails (and queues nothing locally) when no Stashr server answers: every SMS goes through Stashr only", async () => {
    axios.post.mockRejectedValue(Object.assign(new Error("down"), { code: "ECONNREFUSED" }));
    const { sendSms } = load();
    await expect(sendSms("9876543210", "Your code is 1111", "otp")).rejects.toThrow(/Stashr/);
    expect(SmsQueue.create).not.toHaveBeenCalled();
  });

  it("uses the old local queue as a fallback only when SMS_LOCAL_FALLBACK=true", async () => {
    process.env.SMS_LOCAL_FALLBACK = "true";
    try {
      axios.post.mockRejectedValue(Object.assign(new Error("down"), { code: "ECONNREFUSED" }));
      const { sendSms } = load();
      const out = await sendSms("9876543210", "Your code is 1111", "otp");
      expect(out._id).toBe("q1");
      expect(SmsQueue.create).toHaveBeenCalledWith(expect.objectContaining({ phoneNumber: "+919876543210", message: "Your code is 1111" }));
    } finally {
      delete process.env.SMS_LOCAL_FALLBACK;
    }
  });

  it("does not hammer the other server for a request Stashr rejected (bad key / bad number)", async () => {
    axios.post.mockRejectedValue(Object.assign(new Error("401"), { response: { status: 401 } }));
    const { sendSms } = load();
    await expect(sendSms("9876543210", "x")).rejects.toThrow();
    expect(axios.post).toHaveBeenCalledTimes(1);
    expect(SmsQueue.create).not.toHaveBeenCalled();
  });

  it("moves on to the next server on a 5xx or 404", async () => {
    axios.post.mockRejectedValueOnce(Object.assign(new Error("502"), { response: { status: 502 } })).mockResolvedValueOnce({ data: { id: "r4" } });
    const { sendSms } = load();
    expect((await sendSms("9876543210", "x")).id).toBe("r4");
  });
});

describe("without the Stashr relay", () => {
  it("keeps using the local phone queue exactly as before (nothing is configured yet)", async () => {
    const { sendSms } = load();
    await sendSms("9876543210", "Your code is 2222", "otp");
    expect(axios.post).not.toHaveBeenCalled();
    expect(SmsQueue.create).toHaveBeenCalledWith(expect.objectContaining({ phoneNumber: "+919876543210" }));
  });

  it("is not set up when only one of the two settings is present", () => {
    process.env.STASHR_SMS_URL = "https://stashr-a.example";
    const relay = require("../utils/stashrRelay");
    expect(relay.isConfigured()).toBe(false);
    process.env.STASHR_SMS_KEY = "k";
    expect(relay.isConfigured()).toBe(true);
  });
});
