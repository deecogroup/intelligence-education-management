import { describe, expect, it } from "vitest";
import { CODE_TTL_MS, codeMatches, generateCode, hashCode, unusableCodeHash } from "./code";
import { isOverCheckLimit, isOverSendLimit } from "./limits";

const KEY = "test-only-otp-hmac-key-0123456789abcdef";
const T = "00000000-0000-4000-8000-00000000000a";

describe("one-time code hashing (ADR 0010)", () => {
  it("generates six digits", () => {
    for (let i = 0; i < 200; i++) expect(generateCode()).toMatch(/^[0-9]{6}$/);
  });

  it("hashes tenant, phone and code with the key into 64 lowercase hex characters", () => {
    const h = hashCode(KEY, { tenantId: T, phone: "0100000001", code: "123456" });
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(codeMatches(h, hashCode(KEY, { tenantId: T, phone: "0100000001", code: "123456" }))).toBe(true);
  });

  it.each([
    ["another code", { code: "123457" }],
    ["another phone", { phone: "0100000002" }],
    ["another center", { tenantId: "00000000-0000-4000-8000-00000000000b" }],
  ])("does not match %s", (_label, change) => {
    const base = { tenantId: T, phone: "0100000001", code: "123456" };
    expect(codeMatches(hashCode(KEY, base), hashCode(KEY, { ...base, ...change }))).toBe(false);
  });

  it("does not match with another key", () => {
    const input = { tenantId: T, phone: "0100000001", code: "123456" };
    expect(codeMatches(hashCode(KEY, input), hashCode(`${KEY}x`, input))).toBe(false);
  });

  it("makes unusable hashes that fit the column and match nothing", () => {
    const h = unusableCodeHash();
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(codeMatches(h, hashCode(KEY, { tenantId: T, phone: "0100000001", code: "000000" }))).toBe(false);
    expect(codeMatches("abc", "abc")).toBe(false);
  });
});

it("keeps the code lifetime in step with what the page and the SMS say (5 phút)", () => {
  expect(CODE_TTL_MS).toBe(5 * 60 * 1000);
});

describe("send limits", () => {
  const limits = {
    maxPerPhone: 3,
    maxPerIp: 10,
    windowMs: 15 * 60_000,
    maxPerPhonePerDay: 10,
    maxCheckFailuresPerIp: 20,
  };
  it.each([
    [{ phone: 2, phoneDay: 9, ip: 9 }, false],
    [{ phone: 3, phoneDay: 3, ip: 0 }, true],
    [{ phone: 0, phoneDay: 10, ip: 0 }, true],
    [{ phone: 0, phoneDay: 0, ip: 10 }, true],
    [{ phone: 0, phoneDay: 0, ip: null }, false],
  ])("%j → limited %s", (counts, limited) => expect(isOverSendLimit(counts, limits)).toBe(limited));

  it("refuses checks once the failures from an IP reach the limit", () => {
    expect(isOverCheckLimit(19, limits)).toBe(false);
    expect(isOverCheckLimit(20, limits)).toBe(true);
  });
});
