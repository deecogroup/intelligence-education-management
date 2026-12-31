import { createHash, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { adminEmailHmac, adminIpKey, normalizeAdminEmail, openSetupSecret, sealSetupSecret, type AdminKeys } from "./keys";

const keys: AdminKeys = { hmacKey: "k".repeat(32), totpKey: randomBytes(32).toString("base64") };
const hash = (s: string) => createHash("sha256").update(s).digest("hex");

describe("support sign-in digests (ADR 0027 §9)", () => {
  it("gives every spelling of one email the same digest, in the form the database looks up", () => {
    for (const spelling of ["Ho.Tro@Example.com", "  ho.tro@example.com  ", "HO.TRO@EXAMPLE.COM\t"]) {
      expect(normalizeAdminEmail(spelling)).toBe("ho.tro@example.com");
      expect(adminEmailHmac(spelling, keys.hmacKey)).toEqual(adminEmailHmac("ho.tro@example.com", keys.hmacKey));
    }
    expect(adminEmailHmac("a@example.com", keys.hmacKey)).not.toEqual(adminEmailHmac("b@example.com", keys.hmacKey));
    expect(adminEmailHmac("a@example.com", "x".repeat(32))).not.toEqual(adminEmailHmac("a@example.com", keys.hmacKey));
  });

  it("is 32 bytes, buckets IPv6 by /64 and never mixes emails with addresses", () => {
    expect(adminIpKey("2001:db8:1:2::1", keys.hmacKey)).toEqual(adminIpKey("2001:db8:1:2:ffff::9", keys.hmacKey));
    expect(adminIpKey("203.0.113.1", keys.hmacKey)).not.toEqual(adminIpKey("203.0.113.2", keys.hmacKey));
    expect(adminIpKey(null, keys.hmacKey)).toHaveLength(32);
  });
});

describe("the sealed setup secret", () => {
  const later = new Date(Date.now() + 60_000);

  it("opens for its own link until the link expires", () => {
    const sealed = sealSetupSecret("JBSWY3DPEHPK3PXP", hash("a"), later, keys);
    expect(sealed).not.toContain("JBSWY3DPEHPK3PXP");
    expect(openSetupSecret(sealed, hash("a"), keys)).toBe("JBSWY3DPEHPK3PXP");
    expect(openSetupSecret(sealed, hash("b"), keys)).toBeNull();
    expect(openSetupSecret(sealed, hash("a"), keys, new Date(later.getTime() + 1))).toBeNull();
    const tampered = sealed.slice(0, -4) + (sealed.endsWith("AAAA") ? "BBBB" : "AAAA");
    expect(openSetupSecret(tampered, hash("a"), keys)).toBeNull();
    expect(openSetupSecret("", hash("a"), keys)).toBeNull();
    expect(openSetupSecret(sealed, hash("a"), { ...keys, totpKey: randomBytes(32).toString("base64") })).toBeNull();
  });
});
