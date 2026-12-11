// Scores of a class test (issue #173). A score is an exact decimal with at most 2 decimals
// (`numeric(6,2)`, 0 to 9999.99; not money, so not VND integers). Values travel as strings:
// the database returns "8.50", a form sends "8,5". Nothing here uses floating point: a value
// is read into whole hundredths (integers) for comparing and back into text.

/** `numeric(6,2)` allows 4 integer digits. */
export const MAX_DECIMAL_CENTS = 999_999;

export type DecimalProblem = "invalid" | "decimals" | "negative";

export type ParsedDecimal = { ok: true; cents: number; value: string } | { ok: false; reason: DecimalProblem };

/**
 * Reads a number typed by staff: digits with an optional `.` or `,` and 1 or 2 decimals
 * ("7", "7,5", "7.25"). Returns the canonical text with 2 decimals ("7.50") and the value in
 * hundredths. Refuses a sign, an exponent, thousands separators, more than 2 decimals and more
 * than 4 integer digits.
 */
export function parseDecimal(input: string): ParsedDecimal {
  const text = input.normalize("NFC").trim();
  if (text.startsWith("-")) return { ok: false, reason: "negative" };
  const m = /^(\d{1,4})(?:[.,](\d+))?$/u.exec(text);
  if (!m) return { ok: false, reason: /^\d+[.,]\d{3,}$/u.test(text) ? "decimals" : "invalid" };
  const fraction = m[2] ?? "";
  if (fraction.length > 2) return { ok: false, reason: "decimals" };
  const cents = Number(m[1]) * 100 + Number((fraction + "00").slice(0, 2));
  return { ok: true, cents, value: centsToText(cents) };
}

/** Hundredths as the database writes them: `750` -> "7.50". */
export function centsToText(cents: number): string {
  const whole = Math.floor(cents / 100);
  const part = (cents % 100).toString().padStart(2, "0");
  return `${whole}.${part}`;
}

/** The value of a stored numeric string ("8.50", "10", null) in hundredths; null when empty. */
export function storedCents(value: string | null | undefined): number | null {
  if (value === null || value === undefined || value === "") return null;
  const p = parseDecimal(value);
  if (!p.ok) throw new Error("assessment: not a decimal from the database");
  return p.cents;
}

/** Canonical text of a stored numeric ("8.5" -> "8.50"); null stays null. */
export function canonicalDecimal(value: string | null | undefined): string | null {
  const c = storedCents(value);
  return c === null ? null : centsToText(c);
}

/** Display text without trailing zeros and with the Vietnamese comma: "8.50" -> "8,5", "10.00" -> "10". */
export function formatDecimal(value: string | null | undefined): string {
  const c = storedCents(value);
  if (c === null) return "";
  const whole = Math.floor(c / 100).toString();
  const frac = (c % 100).toString().padStart(2, "0").replace(/0+$/, "");
  return frac ? `${whole},${frac}` : whole;
}

/** The value as shown in an input: same as formatDecimal (typed back through parseDecimal). */
export const decimalInputText = formatDecimal;

export type ScoreCheck = { ok: true; value: string | null } | { ok: false; reason: DecimalProblem | "above" };

/**
 * Checks one typed score against the sheet's maximum (0 <= score <= max). An empty text is "no
 * score" (`value: null`). The database refuses the same (`assessment_score_check`).
 */
export function checkScore(input: string, maxScore: string): ScoreCheck {
  if (input.trim() === "") return { ok: true, value: null };
  const p = parseDecimal(input);
  if (!p.ok) return p;
  const max = storedCents(maxScore);
  if (max === null || p.cents > max) return { ok: false, reason: "above" };
  return { ok: true, value: p.value };
}

/** A sheet's maximum as typed: more than 0 and at most 9999.99. */
export function checkMaxScore(input: string): { ok: true; value: string } | { ok: false; reason: DecimalProblem | "zero" } {
  const p = parseDecimal(input);
  if (!p.ok) return p;
  if (p.cents <= 0) return { ok: false, reason: "zero" };
  return { ok: true, value: p.value };
}
