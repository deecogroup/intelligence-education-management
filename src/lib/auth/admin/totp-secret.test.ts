import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { CredentialDecryptError, CredentialKeyError } from "@/lib/messaging/credentials/cipher";
import { generateTotpSecret } from "./totp";
import { createTotpSecretCipher } from "./totp-secret";

const newKey = () => randomBytes(32).toString("base64");
const ADMIN_1 = "00000000-0000-4000-8000-0000000000e1";
const ADMIN_2 = "00000000-0000-4000-8000-0000000000e2";

describe("TOTP secret encryption (ADR 0027 §3)", () => {
  it("round-trips, with a new IV each time and no plain secret in the value", () => {
    const c = createTotpSecretCipher(newKey());
    const secret = generateTotpSecret();
    const stored = c.encrypt(secret, ADMIN_1);
    expect(stored).toMatch(/^v1\./);
    expect(stored).not.toBe(c.encrypt(secret, ADMIN_1));
    expect(c.decrypt(stored, ADMIN_1)).toEqual(secret);
  });

  it("does not decrypt for another admin id, another key or a damaged value", () => {
    const c = createTotpSecretCipher(newKey());
    const stored = c.encrypt(generateTotpSecret(), ADMIN_1);
    expect(() => c.decrypt(stored, ADMIN_2)).toThrow(CredentialDecryptError);
    expect(() => createTotpSecretCipher(newKey()).decrypt(stored, ADMIN_1)).toThrow(CredentialDecryptError);
    expect(() => c.decrypt(`${stored}.x`, ADMIN_1)).toThrow(CredentialDecryptError);
  });

  it("reads old values during a key change and flags them", () => {
    const oldKey = newKey();
    const secret = generateTotpSecret();
    const old = createTotpSecretCipher(oldKey).encrypt(secret, ADMIN_1);
    const changing = createTotpSecretCipher(newKey(), oldKey);
    expect(changing.decrypt(old, ADMIN_1)).toEqual(secret);
    expect(changing.needsReencrypt(old)).toBe(true);
    expect(changing.needsReencrypt(changing.encrypt(secret, ADMIN_1))).toBe(false);
  });

  it("names its own variable, never the value, for a bad key", () => {
    const short = randomBytes(16).toString("base64");
    for (const [make, name] of [
      [() => createTotpSecretCipher(short), "ADMIN_TOTP_KEY"],
      [() => createTotpSecretCipher(newKey(), short), "ADMIN_TOTP_KEY_PREVIOUS"],
    ] as const) {
      expect(make).toThrow(CredentialKeyError);
      expect(make).toThrow(`${name} must be`);
      expect(make).not.toThrow(short);
    }
  });
});
