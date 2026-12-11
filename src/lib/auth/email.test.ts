import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { emailHmac, normalizeEmail } from "./email";

const KEY = "k".repeat(32);

describe("email HMAC for rate limiting (0004 §4)", () => {
  it("normalises before hashing, so case and spaces do not split the count", () => {
    expect(normalizeEmail("  Owner@Mau-A.Example ")).toBe("owner@mau-a.example");
    expect(emailHmac(" OWNER@mau-a.example", KEY).equals(emailHmac("owner@mau-a.example", KEY))).toBe(true);
  });

  it("is HMAC-SHA256 with the key: 32 bytes, no plain email, different per key", () => {
    const d = emailHmac("owner@mau-a.example", KEY);
    expect(d).toHaveLength(32);
    expect(d.equals(createHmac("sha256", KEY).update("owner@mau-a.example").digest())).toBe(true);
    expect(d.toString("latin1")).not.toContain("owner");
    expect(d.equals(emailHmac("owner@mau-a.example", "x".repeat(32)))).toBe(false);
  });
});
