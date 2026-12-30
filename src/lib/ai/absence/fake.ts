// The fake AI (ADR 0030): a small set of fixed Vietnamese phrases, no network. It stands in for a provider in
// development, tests and staging; passing tests say nothing about how well a real provider reads.
import type { ReasonChoice } from "@/features/portal-absence/schema";
import type { AbsenceAiInput, AbsenceAiOutput, AbsenceAiProvider } from "./types";

const SURE = 0.95;
/** Below ABSENCE_AI_MIN_CONFIDENCE: the field counts as missing. */
const UNSURE = 0.3;

/** `phrase` as whole words: `\b` does not know Vietnamese letters. */
const words = (phrase: string, flags = "iu") => new RegExp(`(?<![\\p{L}\\p{N}])(?:${phrase})(?![\\p{L}\\p{N}])`, flags);

const ABSENT = words("nghỉ|vắng|không (?:đi|đến|tới) (?:học|lớp)|không học được");
const SEVERAL = words("(?:cả )?(?:hai|2) (?:bé|con|cháu|em)|cả hai");
/** "bé Nam": a child named in the text. */
const NAMED = /(?<![\p{L}])(?:[Bb]é|[Cc]on|[Cc]háu|[Ee]m)\s+(\p{Lu}\p{Ll}+)/gu;

const REASONS: readonly [ReasonChoice, RegExp][] = [
  ["sick", words("ốm|bị bệnh|bệnh|sốt|ho|cảm cúm|bị cảm|đau (?:bụng|đầu|họng|răng)|đi khám")],
  ["family", words("việc gia đình|việc nhà|nhà (?:có|bận) việc|về quê|đám (?:cưới|giỗ|tang)")],
  ["travel", words("du lịch|đi chơi|đi xa")],
  ["other", words("lý do khác|việc riêng|bận")],
];

const DAY = 86_400_000;
const toDate = (day: string) => Date.parse(`${day}T00:00:00Z`);
const addDays = (day: string, n: number) => new Date(toDate(day) + n * DAY).toISOString().slice(0, 10);
/** Monday = 0 … Sunday = 6. */
const weekday = (day: string) => (new Date(toDate(day)).getUTCDay() + 6) % 7;

const WEEKDAYS: Record<string, number> = { "2": 0, hai: 0, "3": 1, ba: 1, "4": 2, tư: 2, "5": 3, năm: 3, "6": 4, sáu: 4, "7": 5, bảy: 5 };

function calendarDay(d: string, m: string, y: string | undefined, today: string): string | null {
  const month = Number(m);
  const year = y ? Number(y) : Number(today.slice(0, 4)) + (month + 6 < Number(today.slice(5, 7)) ? 1 : 0);
  const day = `${year}-${String(month).padStart(2, "0")}-${d.padStart(2, "0")}`;
  const t = toDate(day);
  return Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== day ? null : day;
}

/** The days the text names, earliest first; `next` are the session dates "buổi tới" may mean. */
function daysIn(text: string, today: string, next: readonly string[]): string[] {
  const days: string[] = [];
  for (const m of text.matchAll(/(?<![\d/])(\d{1,2})\/(\d{1,2})(?:\/(20\d\d))?(?![\d/])/g)) {
    const day = calendarDay(m[1], m[2], m[3], today);
    if (day) days.push(day);
  }
  const nextWeek = words("tuần (?:sau|tới)").test(text);
  for (const m of text.matchAll(words("thứ\\s*([2-7]|hai|ba|tư|năm|sáu|bảy)|(chủ nhật)", "giu"))) {
    const wanted = m[2] ? 6 : WEEKDAYS[m[1].toLowerCase()];
    days.push(nextWeek ? addDays(today, 7 - weekday(today) + wanted) : addDays(today, (wanted - weekday(today) + 7) % 7));
  }
  if (words("hôm nay").test(text)) days.push(today);
  // "bé Mai" is a child, not tomorrow.
  if (words("(?<!(?:bé|con|cháu|em) )mai|ngày mai", "u").test(text) || /^Mai(?![\p{L}])/u.test(text)) days.push(addDays(today, 1));
  if (words("ngày kia|ngày mốt").test(text)) days.push(addDays(today, 2));
  if (days.length === 0 && words("buổi (?:học )?(?:tới|sau)").test(text)) {
    const first = next.find((d) => d > today);
    if (first) days.push(first);
  }
  return days.sort();
}

export function fakeExtract({ text, children, today, asked }: AbsenceAiInput): AbsenceAiOutput {
  const named = children.filter((c) => c.givenName !== "" && words(c.givenName, "u").test(text));
  const given = new Set(children.map((c) => c.givenName));
  const unknownName = [...text.matchAll(NAMED)].some((m) => !given.has(m[1]) && m[1] !== "Mai");
  const childRef =
    named.length === 1
      ? { value: named[0].ref, confidence: SURE }
      : // A name we do not know: not the only child either.
        unknownName && children.length > 0
        ? { value: children[0].ref, confidence: UNSURE }
        : null;

  const sessions = (named.length === 1 ? named : children).flatMap((c) => c.sessionDates).sort();
  const days = daysIn(text, today, sessions);
  const reason = REASONS.find(([, pattern]) => pattern.test(text))?.[0];

  // A question is not a report. An answer to our question need not say "nghỉ" again.
  const answer = asked.length > 0 && (days.length > 0 || !!reason || named.length > 0);
  const absent = !text.trim().endsWith("?") && (ABSENT.test(text) || answer);
  const several = absent && (named.length > 1 || SEVERAL.test(text));

  return {
    intent: several ? "several" : absent ? "absence" : "other",
    intentConfidence: SURE,
    childRef,
    dates: days.length > 0 ? { from: days[0], to: days[days.length - 1], confidence: SURE } : null,
    reason: reason ? { value: reason, confidence: SURE } : null,
  };
}

export function createFakeAbsenceAi(): AbsenceAiProvider {
  return {
    name: "fake",
    async extract(input) {
      return fakeExtract(input);
    },
  };
}
