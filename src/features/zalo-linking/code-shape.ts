// The code in the address of /zalo (`#LK-…`), read in the browser. lib/messaging/zalo-link/code.ts needs
// node:crypto, so the page cannot import its parser; code-shape.test.ts holds the two together.

const WHOLE_CODE = /^LK([2-9A-HJ-NP-Z]{12})$/;

/** `LK-7K3M-9QWT-4HXP` when `hash` (with or without `#`) is, as a whole, a code; else null. */
export function codeFromHash(hash: string): string | null {
  const m = WHOLE_CODE.exec(hash.replace(/^#/, "").replace(/[\s-]+/g, "").toUpperCase());
  return m ? `LK-${m[1].slice(0, 4)}-${m[1].slice(4, 8)}-${m[1].slice(8, 12)}` : null;
}

/** The address that opens the center's Official Account (ADR 0029 §2, unverified §10). */
export const zaloOaUrl = (accountId: string) => `https://zalo.me/${encodeURIComponent(accountId)}`;
