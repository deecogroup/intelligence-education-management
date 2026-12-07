// Vietnamese phone numbers: one place to normalise them, and the guard that keeps fake
// numbers away from SMS and Zalo. Import code and the message queue use this module.

/** Fake numbers used in all generated data: 10 digits starting 0100 (see isFakePhone). */
export const FAKE_PHONE_PREFIX = "0100";

/**
 * Normalises how people write Vietnamese numbers to the national form "0xxxxxxxxx":
 * spaces, dots, dashes, brackets, +84, 0084, 84, a stray 0 after the country code
 * ("+84 0…") and a lost leading 0.
 * Returns null when the result is not 10 digits starting with 0. Does not check that the
 * prefix is in use.
 */
export function normalizeVnPhone(value: string): string | null {
  let d = value.trim().replace(/[\s.\-()]/g, "");
  if (d.startsWith("+")) {
    if (!d.startsWith("+84")) return null;
    d = d.slice(3);
  } else if (d.startsWith("0084")) d = d.slice(4);
  else if (d.startsWith("84") && (d.length === 11 || d.length === 12)) d = d.slice(2);
  if (!/^\d+$/.test(d)) return null;
  if (d.length === 9) d = "0" + d;
  return /^0\d{9}$/.test(d) ? d : null;
}

/**
 * True for numbers in the fake range 0100 xxx xxx, however written. Vietnamese mobiles
 * start 03, 05, 07, 08 or 09 and landlines 02, so 010x reaches nobody today. Vietnam has no
 * officially reserved fiction range, so senders should also allow only real mobile
 * prefixes (isVnMobile); this check is the extra guard for generated data.
 */
export function isFakePhone(value: string): boolean {
  return normalizeVnPhone(value)?.startsWith(FAKE_PHONE_PREFIX) ?? false;
}

/** True for a number on a Vietnamese mobile prefix (03, 05, 07, 08, 09). */
export function isVnMobile(value: string): boolean {
  return /^0[35789]\d{8}$/.test(normalizeVnPhone(value) ?? "");
}

/**
 * Masks a phone for logs and screens that must not show it: seven asterisks and the last three
 * digits of the normalised number ("*******678"). Returns null when the value is not a
 * Vietnamese number. message_send_log.recipient_masked accepts only this form (ADR 0009).
 */
export function maskPhone(value: string): string | null {
  const n = normalizeVnPhone(value);
  return n ? "*".repeat(7) + n.slice(-3) : null;
}

/** For display: a normalised number as "0xxx xxx xxx" (glossary); anything else unchanged. */
export function formatVnPhone(value: string): string {
  const n = normalizeVnPhone(value);
  return n ? `${n.slice(0, 4)} ${n.slice(4, 7)} ${n.slice(7)}` : value.trim();
}
