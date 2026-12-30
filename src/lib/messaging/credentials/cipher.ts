// Encryption of a center's provider tokens at rest (issue #81, ADR 0020 §3). AES-256-GCM with a
// random 12-byte IV per value. Stored as `v1.<key id>.<iv>.<tag>.<ciphertext>`, base64url without
// padding; the key id is the first 8 base64url characters of the key's SHA-256. The authenticated
// data names the owner (`<tenant id>:<channel>:<refresh|access>`), so a value copied to another
// center or column does not decrypt. Errors never carry the key, the value or the plain text.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

export type TokenKind = "refresh" | "access";

/** Thrown for a value that cannot be decrypted (wrong key, other owner, damaged). Carries no detail. */
export class CredentialDecryptError extends Error {
  constructor() {
    super("stored credential cannot be decrypted");
    this.name = "CredentialDecryptError";
  }
}

/** Thrown for a key of the wrong length or encoding. Never includes the value. */
export class CredentialKeyError extends Error {
  constructor(name: string) {
    super(`${name} must be 32 random bytes, base64 encoded`);
    this.name = "CredentialKeyError";
  }
}

const b64u = (b: Buffer) => b.toString("base64url");

/** 32 bytes from a base64 string, else a CredentialKeyError naming `name` only. */
export function parseCredentialKey(value: string, name = "CHANNEL_CREDENTIAL_KEY"): Buffer {
  const trimmed = value.trim();
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(trimmed)) throw new CredentialKeyError(name);
  const key = Buffer.from(trimmed, "base64");
  if (key.length !== 32) throw new CredentialKeyError(name);
  return key;
}

export function keyId(key: Buffer): string {
  return b64u(createHash("sha256").update(key).digest()).slice(0, 8);
}

export const credentialAad = (tenantId: string, channel: string, kind: TokenKind) => `${tenantId}:${channel}:${kind}`;

export interface CredentialCipher {
  encrypt(plain: string, aad: string): string;
  /** Throws CredentialDecryptError. */
  decrypt(stored: string, aad: string): string;
  /** True when the value was made with another key than the current one. */
  needsReencrypt(stored: string): boolean;
}

export function createCredentialCipher(
  keyBase64: string,
  previousKeyBase64?: string,
  /** The variable the key comes from, for the error on a bad key. */
  name = "CHANNEL_CREDENTIAL_KEY",
): CredentialCipher {
  const current = parseCredentialKey(keyBase64, name);
  const keys = new Map<string, Buffer>([[keyId(current), current]]);
  if (previousKeyBase64) {
    const previous = parseCredentialKey(previousKeyBase64, `${name}_PREVIOUS`);
    keys.set(keyId(previous), previous);
  }
  const currentId = keyId(current);
  return {
    encrypt(plain, aad) {
      const iv = randomBytes(12);
      const c = createCipheriv("aes-256-gcm", current, iv);
      c.setAAD(Buffer.from(aad, "utf8"));
      const body = Buffer.concat([c.update(plain, "utf8"), c.final()]);
      return ["v1", currentId, b64u(iv), b64u(c.getAuthTag()), b64u(body)].join(".");
    },
    decrypt(stored, aad) {
      try {
        const [version, id, iv, tag, body, extra] = stored.split(".");
        if (version !== "v1" || extra !== undefined || !id || !iv || !tag || !body) throw new CredentialDecryptError();
        const key = keys.get(id);
        if (!key) throw new CredentialDecryptError();
        const d = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"), { authTagLength: 16 });
        d.setAAD(Buffer.from(aad, "utf8"));
        d.setAuthTag(Buffer.from(tag, "base64url"));
        return Buffer.concat([d.update(Buffer.from(body, "base64url")), d.final()]).toString("utf8");
      } catch {
        throw new CredentialDecryptError();
      }
    },
    needsReencrypt(stored) {
      return stored.split(".")[1] !== currentId;
    },
  };
}
