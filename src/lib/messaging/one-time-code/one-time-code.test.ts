import { afterEach, describe, expect, it, vi } from "vitest";
import { getOneTimeCodeChannel, getOneTimeCodeRoute } from "./channels";
import { refuseUnsafeRecipient } from "./guard";
import { clearOutbox, OUTBOX_MAX_ENTRIES, OUTBOX_TTL_MS, readOutbox, addToOutbox } from "./outbox";
import { sendOneTimeCode, type SendLogEntry } from "./send";
import { renderOneTimeCodeText } from "./template";
import type { OneTimeCodeChannel } from "./types";

const TENANT_A = "00000000-0000-4000-8000-00000000000a";
const TENANT_B = "00000000-0000-4000-8000-00000000000b";
const FAKE = "0100 123 456";
const REAL_MOBILE = "0912345678";

afterEach(() => clearOutbox());

function input(overrides: Partial<Parameters<typeof sendOneTimeCode>[0]> = {}) {
  return {
    tenantId: TENANT_A,
    centerName: "Trung tâm Mẫu",
    phone: FAKE,
    code: "123456",
    purpose: "portal_sign_in" as const,
    locale: "vi" as const,
    ...overrides,
  };
}

function recorder() {
  const log: SendLogEntry[] = [];
  return { log, writeLog: async (e: SendLogEntry) => void log.push(e) };
}

describe("renderOneTimeCodeText", () => {
  it("contains the center's name and the code, from the Vietnamese template", () => {
    const text = renderOneTimeCodeText({ locale: "vi", centerName: " Trung tâm Mẫu ", code: "042917" });
    expect(text).toBe(
      "Mã xác nhận đăng nhập Trung tâm Mẫu: 042917. Mã có hiệu lực trong 5 phút. Vui lòng không chia sẻ mã này cho bất kỳ ai.",
    );
  });

  it("treats braces and quotes in a center's name as plain text", () => {
    expect(renderOneTimeCodeText({ locale: "vi", centerName: "A'{code}", code: "111111" })).toContain("A'{code}: 111111");
  });
});

describe("refuseUnsafeRecipient", () => {
  it("refuses fake numbers however written, before anything else", () => {
    for (const p of ["0100123456", "+84 100 123 456", "0100.123.456"]) expect(refuseUnsafeRecipient(p), p).toBe("fake_phone_refused");
  });

  it("refuses numbers that are not Vietnamese mobiles", () => {
    for (const p of ["0281234567", "0412345678", "abc", ""]) expect(refuseUnsafeRecipient(p), p).toBe("invalid_phone");
  });

  it("allows Vietnamese mobile numbers", () => {
    for (const p of ["0912345678", "+84 38 123 4567", "0701234567"]) expect(refuseUnsafeRecipient(p), p).toBeNull();
  });
});

describe("channel selection", () => {
  it("uses the fake channel, routed as SMS, when OTP_CHANNEL=fake", () => {
    const channel = getOneTimeCodeChannel({ OTP_CHANNEL: "fake", DEPLOY_ENV: "development" });
    expect(channel?.name).toBe("fake");
    expect(channel?.route).toBe("sms");
    expect(getOneTimeCodeRoute({ OTP_CHANNEL: "fake", DEPLOY_ENV: "staging" })).toBe("sms");
  });

  it("returns no channel and no route when one-time codes are disabled", () => {
    expect(getOneTimeCodeChannel({ OTP_CHANNEL: null, DEPLOY_ENV: "production" })).toBeNull();
    expect(getOneTimeCodeRoute({ OTP_CHANNEL: null, DEPLOY_ENV: "staging" })).toBeNull();
  });

  it.each(["sms", "zalo"] as const)("refuses %s until it is built", (OTP_CHANNEL) => {
    expect(() => getOneTimeCodeChannel({ OTP_CHANNEL, DEPLOY_ENV: "development" })).toThrow(/not implemented/);
  });
});

describe("fake channel", () => {
  it.each(["development", "test"] as const)("keeps messages in the outbox in %s, per center", async (DEPLOY_ENV) => {
    const channel = getOneTimeCodeChannel({ OTP_CHANNEL: "fake", DEPLOY_ENV });
    const { writeLog } = recorder();
    await sendOneTimeCode(input(), { channel, writeLog });
    await sendOneTimeCode(input({ tenantId: TENANT_B, code: "654321" }), { channel, writeLog });
    const a = readOutbox(TENANT_A);
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ phone: "0100123456", code: "123456" });
    expect(a[0].text).toContain("123456");
    expect(readOutbox(TENANT_B).map((e) => e.code)).toEqual(["654321"]);
  });

  it("sends to real-looking numbers without any network access, and keeps nothing on staging", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const channel = getOneTimeCodeChannel({ OTP_CHANNEL: "fake", DEPLOY_ENV: "staging" });
    const { log, writeLog } = recorder();
    expect(await sendOneTimeCode(input({ phone: REAL_MOBILE }), { channel, writeLog })).toEqual({ ok: true });
    expect(readOutbox(TENANT_A)).toEqual([]);
    expect(log).toHaveLength(1);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});

describe("outbox", () => {
  it("keeps the newest messages only, for one hour", () => {
    const start = new Date("2026-12-07T00:00:00Z");
    for (let i = 0; i < OUTBOX_MAX_ENTRIES + 5; i++) {
      addToOutbox({ tenantId: TENANT_A, phone: FAKE, code: String(i).padStart(6, "0"), text: "x" }, start);
    }
    const entries = readOutbox(TENANT_A, start);
    expect(entries).toHaveLength(OUTBOX_MAX_ENTRIES);
    expect(entries[0].code).toBe(String(OUTBOX_MAX_ENTRIES + 4).padStart(6, "0"));
    expect(readOutbox(TENANT_A, new Date(start.getTime() + OUTBOX_TTL_MS))).toEqual([]);
  });
});

describe("sendOneTimeCode", () => {
  const ok: OneTimeCodeChannel = { name: "sms", route: "sms", send: async () => ({ ok: true }) };

  it("logs a sent message with the channel, purpose and masked phone, never the code", async () => {
    const { log, writeLog } = recorder();
    expect(await sendOneTimeCode(input({ phone: "+84 91 234 5678", code: "987654" }), { channel: ok, writeLog })).toEqual({ ok: true });
    expect(log).toEqual([
      { tenantId: TENANT_A, channel: "sms", purpose: "portal_sign_in", recipientMasked: "*******678", status: "sent", errorCode: null },
    ]);
    expect(JSON.stringify(log)).not.toContain("987654");
    expect(JSON.stringify(log)).not.toContain("912345");
  });

  it("passes the normalised phone and rendered text to the channel", async () => {
    const send = vi.fn(async () => ({ ok: true }) as const);
    await sendOneTimeCode(input({ phone: "+84 91 234 5678" }), { channel: { ...ok, send }, writeLog: recorder().writeLog });
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: TENANT_A, phone: "0912345678", code: "123456", text: expect.stringContaining("123456") }),
    );
  });

  it("logs refusals and failures with their error codes", async () => {
    const { log, writeLog } = recorder();
    const refusing: OneTimeCodeChannel = { ...ok, send: async () => ({ ok: false, error: "fake_phone_refused" }) };
    const failing: OneTimeCodeChannel = { ...ok, send: async () => ({ ok: false, error: "send_failed" }) };
    expect(await sendOneTimeCode(input(), { channel: refusing, writeLog })).toEqual({ ok: false, error: "fake_phone_refused" });
    expect(await sendOneTimeCode(input(), { channel: failing, writeLog })).toEqual({ ok: false, error: "send_failed" });
    expect(log.map((e) => [e.status, e.errorCode])).toEqual([
      ["refused", "fake_phone_refused"],
      ["failed", "send_failed"],
    ]);
  });

  it("turns a channel that throws into send_failed without passing on its error", async () => {
    const { log, writeLog } = recorder();
    const throwing: OneTimeCodeChannel = {
      ...ok,
      send: async (m) => {
        throw new Error(`provider rejected: ${m.text}`);
      },
    };
    expect(await sendOneTimeCode(input(), { channel: throwing, writeLog })).toEqual({ ok: false, error: "send_failed" });
    expect(log[0]).toMatchObject({ status: "failed", errorCode: "send_failed" });
  });

  it("returns invalid_phone without sending or logging", async () => {
    const { log, writeLog } = recorder();
    const send = vi.fn();
    expect(await sendOneTimeCode(input({ phone: "12" }), { channel: { ...ok, send }, writeLog })).toEqual({ ok: false, error: "invalid_phone" });
    expect(send).not.toHaveBeenCalled();
    expect(log).toEqual([]);
  });

  it("returns channel_not_configured without logging when codes are disabled", async () => {
    const { log, writeLog } = recorder();
    expect(await sendOneTimeCode(input(), { channel: null, writeLog })).toEqual({ ok: false, error: "channel_not_configured" });
    expect(log).toEqual([]);
  });

  it("refuses a code that is not six digits, without echoing it", async () => {
    const { writeLog } = recorder();
    for (const code of ["12345", "1234567", "abcdef", " 123456"]) {
      const error = await sendOneTimeCode(input({ code }), { channel: ok, writeLog }).catch((e: Error) => e);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toMatch(/six digits/);
      expect((error as Error).message).not.toContain(code.trim());
    }
  });

  it("throws when the log cannot be written", async () => {
    const writeLog = async () => {
      throw new Error("db down");
    };
    await expect(sendOneTimeCode(input(), { channel: ok, writeLog })).rejects.toThrow("db down");
  });
});
