import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { CredentialDecryptError, CredentialKeyError, createCredentialCipher, credentialAad, keyId, parseCredentialKey } from "./cipher";
import { ENCRYPTED_TOKEN_PATTERN } from "@/db/schema";

const newKey = () => randomBytes(32).toString("base64");
const T1 = "00000000-0000-4000-8000-0000000000a1";
const T2 = "00000000-0000-4000-8000-0000000000a2";

describe("credential cipher (ADR 0020 §3)", () => {
  it("round-trips and stores the shape the database check accepts", () => {
    const c = createCredentialCipher(newKey());
    const aad = credentialAad(T1, "zalo", "refresh");
    const stored = c.encrypt("fake-refresh-token", aad);
    expect(stored).toMatch(new RegExp(ENCRYPTED_TOKEN_PATTERN));
    expect(stored).not.toContain("fake-refresh-token");
    expect(c.decrypt(stored, aad)).toBe("fake-refresh-token");
  });

  it("uses a new IV every time", () => {
    const c = createCredentialCipher(newKey());
    const aad = credentialAad(T1, "zalo", "access");
    expect(c.encrypt("x", aad)).not.toBe(c.encrypt("x", aad));
  });

  it("does not decrypt a value copied to another center or column", () => {
    const c = createCredentialCipher(newKey());
    const stored = c.encrypt("t", credentialAad(T1, "zalo", "refresh"));
    expect(() => c.decrypt(stored, credentialAad(T2, "zalo", "refresh"))).toThrow(CredentialDecryptError);
    expect(() => c.decrypt(stored, credentialAad(T1, "zalo", "access"))).toThrow(CredentialDecryptError);
  });

  it("refuses damaged, plain and foreign-key values with an error that carries nothing", () => {
    const c = createCredentialCipher(newKey());
    const aad = credentialAad(T1, "zalo", "refresh");
    const stored = c.encrypt("secret-value", aad);
    const damaged = stored.slice(0, -2) + (stored.endsWith("AA") ? "BB" : "AA");
    for (const bad of [damaged, "plain-token", "", "v1.a.b.c.d", createCredentialCipher(newKey()).encrypt("t", aad)]) {
      try {
        c.decrypt(bad, aad);
        expect.unreachable();
      } catch (e) {
        expect(e).toBeInstanceOf(CredentialDecryptError);
        expect(String((e as Error).message)).not.toContain("secret-value");
      }
    }
  });

  it("decrypts with the previous key during a key change and flags the value for re-encryption", () => {
    const oldKey = newKey();
    const aad = credentialAad(T1, "zalo", "refresh");
    const old = createCredentialCipher(oldKey).encrypt("t", aad);
    const changing = createCredentialCipher(newKey(), oldKey);
    expect(changing.decrypt(old, aad)).toBe("t");
    expect(changing.needsReencrypt(old)).toBe(true);
    const fresh = changing.encrypt("t", aad);
    expect(changing.needsReencrypt(fresh)).toBe(false);
    // The previous key only decrypts: new values carry the new key id.
    expect(fresh.split(".")[1]).not.toBe(old.split(".")[1]);
    expect(() => createCredentialCipher(newKey()).decrypt(old, aad)).toThrow(CredentialDecryptError);
  });

  it("derives an 8 character key id and refuses a key of the wrong length, naming the variable only", () => {
    expect(keyId(Buffer.alloc(32, 1))).toHaveLength(8);
    const short = randomBytes(16).toString("base64");
    expect(() => parseCredentialKey(short)).toThrow(CredentialKeyError);
    try {
      createCredentialCipher(newKey(), short);
      expect.unreachable();
    } catch (e) {
      expect((e as Error).message).toContain("CHANNEL_CREDENTIAL_KEY_PREVIOUS");
      expect((e as Error).message).not.toContain(short);
    }
  });
});
