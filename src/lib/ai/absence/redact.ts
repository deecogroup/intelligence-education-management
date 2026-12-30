// What is taken out of a parent's words before they are sent to an AI provider (ADR 0030 §3): email addresses,
// web addresses and phone numbers. A filter, not a guarantee: names and illnesses stay.

const EMAIL = /[^\s<>()]+@[^\s<>()]+\.[^\s<>()]+/g;
const WEB = /(?:https?:\/\/|www\.)\S+|(?<![\p{L}\p{N}@.])(?:[a-z0-9-]+\.)+(?:com|vn|net|org|info|io|me|ly|gl|link|app)(?![\p{L}\p{N}])(?:\/\S*)?/giu;
/** Digits with the separators people put in phone numbers, optionally a + first. */
const NUMBER_RUN = /\+?\(?\d(?:[\d\s.\-‐-―/()_]*\d)?/g;
/** A phone number has at least this many digits. */
const PHONE_DIGITS = 8;

const DATE = String.raw`(?:0?[1-9]|[12]\d|3[01])[./-](?:0?[1-9]|1[0-2])(?:[./-]20\d\d)?`;
/** Only dates (`04/01 - 06/01`, `4-1-2027 5-1-2027`): long enough in digits, but not a phone number. */
const DATES_ONLY = new RegExp(String.raw`^${DATE}(?:(?:\s*[‐-―-]\s*|\s+)${DATE})*$`);

export function redactForAi(text: string): string {
  return text
    .normalize("NFKC")
    .replace(EMAIL, " ")
    .replace(WEB, " ")
    .replace(NUMBER_RUN, (run) => (run.replace(/\D/g, "").length < PHONE_DIGITS || DATES_ONLY.test(run.trim()) ? run : " "))
    .replace(/[^\S\n]+/g, " ")
    .trim();
}
