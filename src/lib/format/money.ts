// Money in VND (glossary "Numbers and money"): whole đồng, never floats.

const VND = new Intl.NumberFormat("vi-VN", { style: "currency", currency: "VND", maximumFractionDigits: 0 });

/** `1.500.000 ₫`; missing amounts show `—`. */
export function formatVnd(amount: number | null | undefined): string {
  return amount === null || amount === undefined ? "—" : VND.format(amount);
}

/** Largest amount accepted from a form or a file (well above any course price). */
export const MAX_VND = 100_000_000_000;

/**
 * Reads an amount typed by staff or written in a spreadsheet: `1500000`, `1.500.000`,
 * `1,500,000`, `1 500 000`, with or without `đ`, `₫`, `VND` or `vnđ`. Returns null when the
 * text is not a whole, non-negative amount (decimals such as `1.500.000,50` are refused).
 */
export function parseVnd(input: string | number): number | null {
  if (typeof input === "number") return Number.isSafeInteger(input) && input >= 0 && input <= MAX_VND ? input : null;
  const text = input
    .normalize("NFC")
    .trim()
    .replace(/(vnđ|vnd|đồng|đ|₫)$/iu, "")
    .trim();
  if (!/^\d{1,3}([.,\s ]\d{3})*$|^\d+$/u.test(text)) return null;
  // One kind of separator only, between groups of three digits.
  const separators = new Set(text.replace(/\d/g, ""));
  if (separators.size > 1) return null;
  const n = Number(text.replace(/[.,\s ]/g, ""));
  return Number.isSafeInteger(n) && n <= MAX_VND ? n : null;
}
