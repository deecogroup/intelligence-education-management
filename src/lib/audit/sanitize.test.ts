import { describe, expect, it } from "vitest";
import {
  containsPersonalData,
  isForbiddenMetadataKey,
  isForbiddenMetadataString,
  MAX_STRING,
  sanitizeAuditMetadata,
} from "./sanitize";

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

  // Review of PR #52: each of these passed the exact-match rule.
  it.each([
    "passcode", "smsCode", "authCode", "resetCode", "loginCode", "verifyCode", "pincode", "PIN_CODE",
    "sms_code", "SMS-CODE", "otpValue", "userPin", "pinNumber", "passPhrase", "accessToken", "clientSecretRef",
    "sessionId", "apiKeyRef", "passwordHash", "salt",
  ])("drops secret-looking key %s (any case or separator)", (key) => {
    expect(isForbiddenMetadataKey(key)).toBe(true);
  });

  it.each([
    "student", "students", "guardian", "parent", "teacher", "child", "contact", "customer", "person",
    "hoTen", "ho_ten", "ten", "studentInfo", "parentPhone", "url", "callbackUrl", "redirectLink", "uri",
  ])("drops person, name or link key %s", (key) => {
    expect(isForbiddenMetadataKey(key)).toBe(true);
  });

  it.each(["studentId", "studentIds", "parentId", "guardian_id", "teacherIds", "userId", "leadId"])(
    "keeps person id key %s",
    (key) => {
      expect(isForbiddenMetadataKey(key)).toBe(false);
    },
  );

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

  it.each([
    "reason", "reasonCode", "reason_code", "errorCode", "ERROR_CODE", "method", "permission", "role", "branchId",
    "count", "droppedCount", "statusCode", "status_code", "importJobId", "contextId",
  ])(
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

  // Review of PR #52: disguised numbers and addresses (fake 0100 range and example.com).
  it.each([
    ["fullwidth digits", "０１００１２３４５６"],
    ["zero-width space inside", "0100\u200b123\u200b456"],
    ["zero-width joiner and bidi mark", "01\u200d00\u200e123456"],
    ["spaced dashes", "0100 - 123 - 456"],
    ["slashes", "0100/123/456"],
    ["underscores", "0100_123_456"],
    ["0084 prefix", "0084 100 123 456"],
    ["(+84) prefix", "(+84) 100 123 456"],
    ["glued to other digits after separators", "id 12 0100123456"],
    ["glued to a code", "ref-77-0100123456-x"],
    ["fullwidth at sign", "a＠example.com"],
    ["fullwidth letters in email", "ａ@ｅｘａｍｐｌｅ.com"],
    ["zero-width inside email", "a\u200b@example.com"],
    ["tabs and newlines", "0100\t123\n456"],
  ])("flags %s", (_label, v) => {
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
    "3f2a1c4e-0000-4000-8000-000000000001/12345678-1234-4123-8123-123456789012",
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
      nested: { deeper: { password_hash: "$argon2id$...", reason: "ok", items: [FAKE_PHONE, "ok"] } },
    });
    expect(data).toEqual({ nested: { deeper: { reason: "ok", items: ["ok"] } } });
    expect(dropped.sort()).toEqual(
      [
        "password", "otp", "code", "token", "email", "phone", "fullName", "contact", "callback",
        "nested.deeper.password_hash", "nested.deeper.items[0]",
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

describe("sanitizeAuditMetadata: review bypasses (PR #52)", () => {
  it.each([
    "passcode", "smsCode", "authCode", "resetCode", "loginCode", "verifyCode", "pincode",
  ])("drops a one-time code under %s", (key) => {
    const { data, dropped } = sanitizeAuditMetadata({ [key]: "123456", reason: "ok" });
    expect(data).toEqual({ reason: "ok" });
    expect(dropped).toEqual([key]);
  });

  it("drops a name under student, guardian or hoTen, and names under any key", () => {
    const { data, dropped } = sanitizeAuditMetadata({
      student: "Nguyễn Văn An",
      guardian: "Trần Thị Bình",
      hoTen: "Lê Văn Cường",
      who: "Nguyễn Văn An",
      plain: "Nguyen Van An",
      reason: "ok",
    });
    expect(data).toEqual({ reason: "ok" });
    expect(dropped.sort()).toEqual(["guardian", "hoTen", "plain", "student", "who"]);
    expect(JSON.stringify(data)).not.toMatch(/Nguy|Trần|Lê|An"/);
  });

  it.each([
    "https://mau-a.example.com/reset?token=abc123",
    "http://example.com/x#access_token=abc",
    "/auth/callback?code=abc",
    "www.example.com/a?b=c",
    "zalo://open?uid=42",
  ])("drops a URL with a query string or fragment: %j", (url) => {
    expect(isForbiddenMetadataString(url)).toBe(true);
    expect(sanitizeAuditMetadata({ target: url }).data).toEqual({});
  });

  it.each(["import.upload", "wrong_password", "2026-12-07T02:30:00.000Z", "A-12", "/imports/new"])(
    "keeps the code-like string %j",
    (v) => {
      expect(isForbiddenMetadataString(v)).toBe(false);
    },
  );

  it("drops a phone number cut in half by the length limit", () => {
    const value = "x".repeat(MAX_STRING - 4) + "0100123456";
    expect(sanitizeAuditMetadata({ reason: value }).data).toEqual({});
  });

  it("drops disguised phone numbers and emails in values", () => {
    const { data } = sanitizeAuditMetadata({
      a: "０１００１２３４５６",
      b: "0100\u200b123456",
      c: "0100/123/456",
      d: "0100_123_456",
      e: "a＠example.com",
      reason: "ok",
    });
    expect(data).toEqual({ reason: "ok" });
  });
});

describe("bounded time on hostile input", () => {
  const hostile = [
    "a".repeat(50_000) + "@" + "a".repeat(50_000),
    "a@".repeat(50_000),
    "a.".repeat(50_000) + "@",
    "a".repeat(30_000) + "@" + "a.".repeat(35_000),
    "0 ".repeat(50_000),
    "1".repeat(100_000),
    "1-".repeat(50_000),
    "http://" + "a".repeat(100_000),
    "\u200b".repeat(100_000),
  ];

  it.each(hostile.map((v, i) => [i, v] as const))("input %i (100k chars) is sanitised well under 100 ms", (_i, v) => {
    const start = performance.now();
    sanitizeAuditMetadata({ a: v, b: [v], c: { d: v } });
    expect(performance.now() - start).toBeLessThan(100);
  });

  it.each(hostile.map((v, i) => [i, v] as const))("containsPersonalData on input %i (100k chars) is linear", (_i, v) => {
    const start = performance.now();
    containsPersonalData(v);
    expect(performance.now() - start).toBeLessThan(100);
  });
});

describe("secret-shaped values are dropped whatever their key (issue #187)", () => {
  const j = (...p: string[]) => p.join("");
  it.each([
    j("postgres", "://u:pw@host/db"),
    j("-----BEGIN RSA PRIV", "ATE KEY-----"),
    j("ey", "JhbGciOiJIUzI1NiJ9.", "ey", "JzdWIiOiIxMjM0In0.sig"),
    j("Bearer_", "a".repeat(30)),
    j("gh", "p_", "a".repeat(30)),
  ])("drops %s", (v) => {
    expect(isForbiddenMetadataString(v)).toBe(true);
    expect(sanitizeAuditMetadata({ outcome: v }).data).toEqual({});
  });
  it("keeps plain codes and plain URLs without credentials", () => {
    expect(isForbiddenMetadataString("late_arrival")).toBe(false);
    expect(isForbiddenMetadataString("https://app.example/path")).toBe(false);
  });
});
