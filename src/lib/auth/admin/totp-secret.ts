// Encryption of an admin's TOTP secret at rest (ADR 0027 §3): AES-256-GCM in the format of ADR
// 0020 §3, with its own key (ADMIN_TOTP_KEY, and ADMIN_TOTP_KEY_PREVIOUS during a key change) and
// the admin id as authenticated data, so a value copied to another account does not decrypt.
// The caller reads the keys from the environment (src/features/support-access/admin/keys.ts).
import { createCredentialCipher } from "@/lib/messaging/credentials/cipher";
import { base32Decode, base32Encode } from "./totp";

export interface TotpSecretCipher {
  encrypt(secret: Uint8Array, adminId: string): string;
  /** Throws CredentialDecryptError. */
  decrypt(stored: string, adminId: string): Buffer;
  /** True when the value was made with another key than the current one. */
  needsReencrypt(stored: string): boolean;
}

/** Throws CredentialKeyError, which names the variable and never the value. */
export function createTotpSecretCipher(keyBase64: string, previousKeyBase64?: string): TotpSecretCipher {
  const cipher = createCredentialCipher(keyBase64, previousKeyBase64, "ADMIN_TOTP_KEY");
  return {
    encrypt: (secret, adminId) => cipher.encrypt(base32Encode(secret), adminId),
    decrypt: (stored, adminId) => base32Decode(cipher.decrypt(stored, adminId)),
    needsReencrypt: (stored) => cipher.needsReencrypt(stored),
  };
}
