// Fake Vietnamese phone numbers that cannot reach a real person.
//
// All fake numbers are 10 digits starting with 0100 (see src/lib/phone.ts). They keep the
// usual 10-digit shape, so import and display code see realistic input.
import { FAKE_PHONE_PREFIX } from "../phone";

export { FAKE_PHONE_PREFIX, isFakePhone } from "../phone";

/** The fake number for index n (0 to 999,999): 0100 + six digits. */
export function fakePhone(n: number): string {
  if (!Number.isInteger(n) || n < 0 || n > 999_999) throw new Error(`fake phone index out of range: ${n}`);
  return FAKE_PHONE_PREFIX + String(n).padStart(6, "0");
}

/** The same number written the ways people type it in spreadsheets. */
export const PHONE_STYLES = ["plain", "spaced", "dotted", "dashed", "intl", "intlSpaced", "noZero"] as const;
export type PhoneStyle = (typeof PHONE_STYLES)[number];

export function formatPhone(phone: string, style: PhoneStyle): string {
  const p = phone;
  switch (style) {
    case "plain":
      return p;
    case "spaced":
      return `${p.slice(0, 4)} ${p.slice(4, 7)} ${p.slice(7)}`;
    case "dotted":
      return `${p.slice(0, 4)}.${p.slice(4, 7)}.${p.slice(7)}`;
    case "dashed":
      return `${p.slice(0, 4)}-${p.slice(4, 7)}-${p.slice(7)}`;
    case "intl":
      return `+84${p.slice(1)}`;
    case "intlSpaced":
      return `+84 ${p.slice(1, 4)} ${p.slice(4, 7)} ${p.slice(7)}`;
    case "noZero":
      // What Excel shows when the column is a number: the leading 0 is gone.
      return p.slice(1);
  }
}
