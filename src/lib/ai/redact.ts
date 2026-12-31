// What is taken out of a parent's words before they are sent to an AI provider (ADR 0030 §3): email addresses,
// web addresses and phone numbers. A filter, not a guarantee: names and illnesses stay.

const EMAIL = /[^\s<>()]+@[^\s<>()]+\.[^\s<>()]+/g;
const WEB = /(?:https?:\/\/|www\.)\S+|(?<![\p{L}\p{N}@.])(?:[a-z0-9-]+\.)+(?:com|vn|net|org|info|io|me|ly|gl|link|app)(?![\p{L}\p{N}])(?:\/\S*)?/giu;
/** Digits with the separators people put in phone numbers, optionally a + first. */
const NUMBER_RUN = /\+?\(?\d(?:[\d\s.,*:;|\-‐-―/()_·~'’]*\d)?/g;
/** A phone number has at least this many digits. */
const PHONE_DIGITS = 8;

const DATE = String.raw`(?:0?[1-9]|[12]\d|3[01])[./-](?:0?[1-9]|1[0-2])(?:[./-]20\d\d)?`;
/** A time of day with a colon (`17:30`). */
const TIME = String.raw`(?:[01]?\d|2[0-3]):[0-5]\d`;
const DATE_OR_TIME = String.raw`(?:${DATE}|${TIME})`;
/** Only dates and times (`04/01 - 06/01`, `17:30 4/1`): long enough in digits, but not a phone number. */
const DATES_ONLY = new RegExp(String.raw`^${DATE_OR_TIME}(?:(?:\s*[‐-―~-]\s*|\s+)${DATE_OR_TIME})*$`);

/** A day of the month on its own (`12`, `13-15`). No leading zero: a phone number written in pairs starts with one. */
const DAY = String.raw`(?:[1-9]|[12]\d|3[01])`;
const DAYS_ONLY = new RegExp(String.raw`^(${DAY})(?:\s*[‐-―~-]\s*(${DAY}))?$`);

/** Between the items of a list. A colon only with a space after it (`Lớp 3: 12/1`), so `0000:123:456` stays one item. */
const LIST_SEPARATOR = /[,;|·]|:(?=\s)/;

/** The words that say the numbers after them are days (`nghỉ ngày …`, `mùng …`), with or without accents. */
const DAY_WORD = /(?<!\p{L})(?:ngày|ngay|hôm|hom|mùng|mồng|mung)[\s:]*$/iu;

/**
 * A list of days, dates and times (`12, 13, 14, 15/01`). Days without a month go up, at most once starting over at
 * the end of a month (`30, 31, 1, 2`), so a number read out in another order is not a list of days. Many single
 * digits with no date and no day word (`1, 2, 3, …, 9`) are read as a number too.
 */
function datesOnly(run: string, before: string): boolean {
  let previous = 0;
  let turns = 0;
  let singles = 0;
  let dated = false;
  for (const part of run.replace(/[()]/g, " ").split(LIST_SEPARATOR).map((p) => p.trim())) {
    const days = DAYS_ONLY.exec(part);
    if (!days) {
      if (!DATES_ONLY.test(part)) return false;
      dated = true;
      previous = 0;
      continue;
    }
    const first = Number(days[1]);
    if (first <= previous) {
      if (previous < 28 || first > 7 || ++turns > 1) return false;
    }
    previous = Number(days[2] ?? first);
    if (part.length === 1) singles++;
  }
  return singles < PHONE_DIGITS - 1 || dated || DAY_WORD.test(before);
}

export function redactForAi(text: string): string {
  return text
    .normalize("NFKC")
    .replace(EMAIL, " ")
    .replace(WEB, " ")
    .replace(NUMBER_RUN, (run, at: number, all: string) => (run.replace(/\D/g, "").length < PHONE_DIGITS || datesOnly(run, all.slice(0, at)) ? run : " "))
    .replace(/[^\S\n]+/g, " ")
    .trim();
}
