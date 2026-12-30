import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { base32Decode, base32Encode, generateTotpSecret, otpauthUri, totpCode, totpStep, verifyTotp } from "./totp";

// The SHA-1 test key of RFC 6238 appendix B (a published value, not a secret).
const RFC_KEY = Buffer.from("12345678901234567890");

describe("TOTP (ADR 0027 §3)", () => {
  it("matches the RFC 6238 test vectors, cut to 6 digits", () => {
    const vectors: [number, string][] = [
      [59, "287082"],
      [1111111109, "081804"],
      [1111111111, "050471"],
      [1234567890, "005924"],
      [2000000000, "279037"],
      [20000000000, "353130"],
    ];
    for (const [seconds, code] of vectors) expect(totpCode(RFC_KEY, totpStep(new Date(seconds * 1000)))).toBe(code);
  });

  const now = new Date("2030-01-01T00:00:10Z");
  const step = totpStep(now);

  it("allows one step of clock drift either way and no more", () => {
    for (const drift of [-1, 0, 1]) expect(verifyTotp(RFC_KEY, totpCode(RFC_KEY, step + drift), { now })).toBe(step + drift);
    for (const drift of [-2, 2]) expect(verifyTotp(RFC_KEY, totpCode(RFC_KEY, step + drift), { now })).toBeNull();
  });

  it("accepts each time step once: never the last one used or an earlier one", () => {
    const code = totpCode(RFC_KEY, step);
    expect(verifyTotp(RFC_KEY, code, { now, lastStep: step - 1 })).toBe(step);
    expect(verifyTotp(RFC_KEY, code, { now, lastStep: step })).toBeNull();
    expect(verifyTotp(RFC_KEY, totpCode(RFC_KEY, step - 1), { now, lastStep: step })).toBeNull();
    expect(verifyTotp(RFC_KEY, totpCode(RFC_KEY, step + 1), { now, lastStep: step })).toBe(step + 1);
  });

  it("refuses a wrong code and anything that is not 6 digits", () => {
    const code = totpCode(RFC_KEY, step);
    const wrong = String((Number(code) + 500000) % 1000000).padStart(6, "0");
    for (const bad of [wrong, "", code.slice(1), `${code}0`, ` ${code}`, "abcdef", "１２３４５６"]) {
      expect(verifyTotp(RFC_KEY, bad, { now })).toBeNull();
    }
  });

  it("writes and reads base32 (RFC 4648 §10) and refuses other characters", () => {
    expect(base32Encode(Buffer.from("foobar"))).toBe("MZXW6YTBOI");
    expect(base32Decode("MZXW6YTBOI").toString()).toBe("foobar");
    for (const length of [1, 2, 3, 4, 5, 20, 33]) {
      const bytes = randomBytes(length);
      expect(base32Decode(base32Encode(bytes))).toEqual(bytes);
    }
    expect(() => base32Decode("mzxw6")).toThrow("not a base32 value");
  });

  it("makes a 160 bit secret and the link an authenticator app reads", () => {
    expect(generateTotpSecret()).toHaveLength(20);
    expect(generateTotpSecret()).not.toEqual(generateTotpSecret());
    expect(otpauthUri(RFC_KEY, "support@example.com", "IEM Admin")).toBe(
      `otpauth://totp/IEM%20Admin:support%40example.com?secret=${base32Encode(RFC_KEY)}&issuer=IEM%20Admin&algorithm=SHA1&digits=6&period=30`,
    );
  });
});
