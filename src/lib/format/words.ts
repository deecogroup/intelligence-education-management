// Vietnamese amount in words for receipts (ADR 0012, "Vietnamese amount in words").

/** Largest amount accepted for a payment (999.999.999.999 VND). */
export const MAX_WORDS_VND = 999_999_999_999;

const DIGITS = ["không", "một", "hai", "ba", "bốn", "năm", "sáu", "bảy", "tám", "chín"];
const SCALES = ["", "nghìn", "triệu", "tỷ"];

/** One group of 0..999; `full` keeps "không trăm" / "linh" for inner groups. */
function group(n: number, full: boolean): string {
  const h = Math.floor(n / 100);
  const t = Math.floor((n % 100) / 10);
  const u = n % 10;
  const parts: string[] = [];
  if (h > 0 || full) parts.push(`${DIGITS[h]} trăm`);
  if (t === 0) {
    if (u > 0) parts.push(h > 0 || full ? `linh ${DIGITS[u]}` : DIGITS[u]);
  } else if (t === 1) {
    parts.push(u === 0 ? "mười" : u === 5 ? "mười lăm" : `mười ${DIGITS[u]}`);
  } else {
    parts.push(`${DIGITS[t]} mươi`);
    if (u === 1) parts.push("mốt");
    else if (u === 5) parts.push("lăm");
    else if (u > 0) parts.push(DIGITS[u]);
  }
  return parts.join(" ");
}

/**
 * An amount of VND in Vietnamese words, lowercase, ending in "đồng":
 * 1_500_000 -> "một triệu năm trăm nghìn đồng". Throws RangeError for a negative, fractional or
 * unsafe number, or above 999_999_999_999 (MAX_PAYMENT_VND).
 */
export function vndInWords(amount: number): string {
  if (!Number.isSafeInteger(amount) || amount < 0 || amount > MAX_WORDS_VND) {
    throw new RangeError("vndInWords: amount must be a whole number from 0 to 999999999999");
  }
  if (amount === 0) return "không đồng";
  const groups: number[] = [];
  for (let n = amount; n > 0; n = Math.floor(n / 1000)) groups.push(n % 1000);
  const parts: string[] = [];
  for (let i = groups.length - 1; i >= 0; i--) {
    if (groups[i] === 0) continue;
    const text = group(groups[i], i !== groups.length - 1);
    parts.push(SCALES[i] ? `${text} ${SCALES[i]}` : text);
  }
  return `${parts.join(" ")} đồng`;
}
