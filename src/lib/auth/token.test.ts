import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { generateSessionToken, hashSessionToken, isWellFormedToken } from "./token";

describe("session tokens (0004 §1)", () => {
  it("are 32 random bytes in base64url (43 characters), different every time", () => {
    const tokens = new Set(Array.from({ length: 100 }, generateSessionToken));
    expect(tokens.size).toBe(100);
    for (const t of tokens) {
      expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(Buffer.from(t, "base64url")).toHaveLength(32);
      expect(isWellFormedToken(t)).toBe(true);
    }
  });

  it("are stored as sha256 only", () => {
    const t = generateSessionToken();
    const h = hashSessionToken(t);
    expect(h).toHaveLength(32);
    expect(h.equals(createHash("sha256").update(t).digest())).toBe(true);
    expect(h.toString("base64url")).not.toBe(t);
  });

  it.each([null, undefined, "", "abc", "a".repeat(44), `${"a".repeat(42)}=`, `${"a".repeat(42)}+`, `${"a".repeat(42)} `])(
    "rejects malformed cookie value %j",
    (v) => expect(isWellFormedToken(v)).toBe(false),
  );
});
