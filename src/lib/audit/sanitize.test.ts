import { describe, expect, it } from "vitest";
import { containsPersonalData, isForbiddenMetadataKey, sanitizeAuditMetadata } from "./sanitize";

// All personal-looking values below are fake (0100 range, example.com).
const FAKE_PHONE = "0100 123 456";

describe("isForbiddenMetadataKey", () => {
  it.each([
    "password", "newPassword", "password_hash", "passwd", "pwd", "pass", "secret", "clientSecret",
    "token", "sessionToken", "refresh_token", "otp", "otpCode", "code", "pin", "oneTimeCode",
    "verification_code", "apiKey", "cookie", "authorization", "credentials", "signature",
  ])("drops secret key %s", (key) => {
    expect(isForbiddenMetadataKey(key)).toBe(true);
  });

  it.each([
    "name", "fullName", "full_name", "firstName", "lastName", "studentName", "fileName", "phone",
    "phoneNumber", "mobile", "email", "parentEmail", "zaloId", "address", "ipAddress", "ip",
    "dateOfBirth", "birthday", "dob", "passport", "nationalId", "cccd", "cmnd", "note", "notes",
    "comment", "message", "description", "text", "body", "content",
  ])("drops personal or free-text key %s", (key) => {
    expect(isForbiddenMetadataKey(key)).toBe(true);
  });

  it.each(["0912345678", "a b", "", "_x", "x".repeat(65), "Nguyễn"])("drops malformed key %j", (key) => {
    expect(isForbiddenMetadataKey(key)).toBe(true);
  });

  it.each(["reason", "reasonCode", "errorCode", "method", "permission", "role", "branchId", "requestedBranchId", "count", "statusCode", "importJobId"])(
    "keeps %s",
    (key) => {
      expect(isForbiddenMetadataKey(key)).toBe(false);
    },
  );
});

describe("containsPersonalData", () => {
  it.each([
    "0100123456", FAKE_PHONE, "0100.123.456", "0100-123-456", "+84 100 123 456", "84100123456",
    "gọi 0100123456 nhé", "SĐT:0100 123 456", "student@example.com", "Liên hệ: a.b+c@example.com.vn",
  ])("flags %j", (v) => {
    expect(containsPersonalData(v)).toBe(true);
  });

  it.each([
    "3f2a1c4e-0000-4000-8000-000000000001",
    "12345678-1234-4123-8123-123456789012",
    "2026-12-07T02:30:00.000Z",
    "2026-12-07",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.6099.109 Safari/537.36",
    "wrong_password",
    "import.upload",
    "12345678",
    "1234567890123",
  ])("keeps %j", (v) => {
    expect(containsPersonalData(v)).toBe(false);
  });
});

describe("sanitizeAuditMetadata", () => {
  it("keeps ids, codes, numbers and booleans", () => {
    const input = {
      reason: "wrong_password",
      method: "password",
      branchId: "3f2a1c4e-0000-4000-8000-000000000001",
      count: 3,
      amountVnd: 1_500_000,
      ok: false,
      nothing: null,
      nested: { importJobId: "3f2a1c4e-0000-4000-8000-000000000002", rows: [1, 2, 3] },
    };
    expect(sanitizeAuditMetadata(input)).toEqual({ data: input, dropped: [] });
  });

  it("never keeps passwords, one-time codes, tokens or personal data, at any depth", () => {
    const { data, dropped } = sanitizeAuditMetadata({
      password: "hunter2hunter2",
      otp: "123456",
      code: "654321",
      token: "abc",
      email: "parent@example.com",
      phone: FAKE_PHONE,
      fullName: "Nguyễn Văn Mẫu",
      contact: "parent@example.com",
      callback: `gọi ${FAKE_PHONE}`,
      nested: { deeper: { password_hash: "$argon2id$...", reason: "ok", guardians: [FAKE_PHONE, "ok"] } },
    });
    expect(data).toEqual({ nested: { deeper: { reason: "ok", guardians: ["ok"] } } });
    expect(dropped.sort()).toEqual(
      [
        "password", "otp", "code", "token", "email", "phone", "fullName", "contact", "callback",
        "nested.deeper.password_hash", "nested.deeper.guardians[0]",
      ].sort(),
    );
    const stored = JSON.stringify(data);
    for (const leak of ["hunter2", "123456", "654321", "example.com", "0100", "Nguyễn"]) {
      expect(stored).not.toContain(leak);
    }
  });

  it("does not echo malformed keys into the dropped list", () => {
    const { data, dropped } = sanitizeAuditMetadata({ "0100123456": true, "Nguyễn Văn Mẫu": 1 });
    expect(data).toEqual({});
    expect(dropped).toEqual(["<invalid key>", "<invalid key>"]);
  });

  it("converts dates and bigints, drops other non-JSON values", () => {
    const { data } = sanitizeAuditMetadata({
      at: new Date("2026-12-07T02:30:00Z"),
      big: BigInt(42),
      bigPhone: BigInt("84100123456"),
      fn: () => 1,
      nan: Number.NaN,
      map: new Map(),
      undef: undefined,
    });
    expect(data).toEqual({ at: "2026-12-07T02:30:00.000Z", big: "42" });
  });

  it("limits depth, keys, items and string length", () => {
    // Four nested levels below the root are kept; the fifth is dropped.
    const deep = { a: { b: { c: { d: { e: { f: 1 } } } } } };
    expect(sanitizeAuditMetadata(deep).data).toEqual({ a: { b: { c: { d: {} } } } });

    const many = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`k${i}`, i]));
    expect(Object.keys(sanitizeAuditMetadata(many).data)).toHaveLength(32);

    const items = sanitizeAuditMetadata({ ids: Array.from({ length: 30 }, (_, i) => i) }).data.ids;
    expect(items).toHaveLength(20);

    const long = sanitizeAuditMetadata({ reason: "x".repeat(500) }).data.reason as string;
    expect(long).toHaveLength(200);
  });

  it("returns an empty object for missing or non-object input", () => {
    expect(sanitizeAuditMetadata(undefined).data).toEqual({});
    expect(sanitizeAuditMetadata(null).data).toEqual({});
    expect(sanitizeAuditMetadata("0100123456")).toEqual({ data: {}, dropped: ["<root>"] });
    expect(sanitizeAuditMetadata([1, 2]).data).toEqual({});
  });
});
