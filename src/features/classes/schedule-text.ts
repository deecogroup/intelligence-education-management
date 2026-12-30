// Reads the weekly schedule text of a class file (issue #177, ADR 0022 section 4), e.g.
// "T2, T4 18:00-19:30" or "T2 18:00-19:30; T7 8:00-10:00". Pure, and strict: anything it cannot read
// with certainty is refused with a reason, never guessed. GUESS (no sample files yet): the formats
// below come from common Vietnamese spreadsheets; revisit with real samples.
//
// - Days: T2..T7, Thứ 2..Thứ 7, Thứ hai..Thứ bảy, CN, Chủ nhật (T2 = Monday = 1, CN = 7).
// - Days are listed with commas, "/", "+", "&", spaces or compactly: "T2,4,6", "T246", "T2, T4".
// - A dash (or "đến", "->") between two days is a RANGE, first to last inclusive (owner decision 2026-12-30, defaults
//   row 421): "T2-T6" = Monday..Friday, "T2-T4" = Mon, Tue, Wed, "T2-4" = Mon..Wed, "T2-T4, T7" = Mon..Wed and Sat.
//   Ranges run forward within T2..CN only. Refused with `dayRange` (unclear, never guessed): descending or wrapping
//   ("T6-T2", "T7-T2"), chained ("T2-T4-T6"), and a compact list at an end ("T246-T7").
// - Times: 18:00, 18h, 18h30, 18.30; start and end are both required.
// - The two times stand together, joined by "-" or "đến"; days on one side of them only.
// - Groups separated by ";" or a new line, each with its own days and times.
import { MAX_SLOTS, slotProblems, sortSlots, type Slot } from "./pattern";

export type ScheduleTextProblem = "empty" | "noDay" | "noTime" | "noEndTime" | "dayRange" | "leftover" | "invalidSlots" | "tooMany";

export type ScheduleTextResult = { ok: true; slots: Slot[] } | { ok: false; reason: ScheduleTextProblem };

type Token = { kind: "day"; weekday: number; compact?: boolean } | { kind: "time"; value: string } | { kind: "range" } | { kind: "sep"; dash: boolean; anyDash: boolean };

const WORD_DAYS: Record<string, number> = { hai: 2, ba: 3, tu: 4, nam: 5, sau: 6, bay: 7 };

function normalise(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[đĐ]/g, "d")
    .toLowerCase()
    .replace(/[–—−]/g, "-")
    .replace(/→/g, "->");
}

function time(hour: string, minute: string | undefined): string | null {
  const h = Number(hour);
  const m = minute === undefined ? 0 : Number(minute);
  if (h > 23 || m > 59) return null;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/** Tokens of one group, or null when something is left over. */
function tokenise(group: string): Token[] | null {
  const tokens: Token[] = [];
  let pos = 0;
  const last = () => tokens[tokens.length - 1];
  const afterDay = () => {
    // The last non-separator token is a day: a bare digit then continues the list.
    for (let i = tokens.length - 1; i >= 0; i--) if (tokens[i].kind !== "sep") return tokens[i].kind === "day";
    return false;
  };
  while (pos < group.length) {
    const rest = group.slice(pos);
    let m: RegExpExecArray | null;
    if ((m = /^(\d{1,2})(?::(\d{2})|h(\d{2})?|\.(\d{2}))(?![0-9])/.exec(rest))) {
      const t = time(m[1], m[2] ?? m[3] ?? m[4]);
      if (t === null) return null;
      tokens.push({ kind: "time", value: t });
    } else if ((m = /^thu\s*(hai|ba|tu|nam|sau|bay)(?![a-z])/.exec(rest))) {
      tokens.push({ kind: "day", weekday: WORD_DAYS[m[1]] - 1 });
    } else if ((m = /^(?:thu|t)\s*([2-7]+)(?![0-9:.]|h)/.exec(rest))) {
      for (const digit of m[1]) tokens.push({ kind: "day", weekday: Number(digit) - 1, compact: m[1].length > 1 });
    } else if ((m = /^(?:chu\s*nhat|cn)(?![a-z])/.exec(rest))) {
      tokens.push({ kind: "day", weekday: 7 });
    } else if ((m = /^(?:->|den(?![a-z])|toi(?![a-z]))/.exec(rest))) {
      tokens.push({ kind: "range" });
    } else if ((m = /^(?:[,/&+\s]|-(?!>))+/.exec(rest))) {
      tokens.push({ kind: "sep", dash: m[0].trim() === "-", anyDash: m[0].includes("-") });
      // "18:00 - 19:30" joins the two times; a dash between two days is a day range (expanded in parseGroup).
    } else if (afterDay() && last() && (m = /^([2-7])(?![0-9:.]|h)/.exec(rest))) {
      tokens.push({ kind: "day", weekday: Number(m[1]) - 1 });
    } else {
      return null;
    }
    pos += m[0].length;
  }
  return tokens;
}

/** Replaces "day - day" and "day đến day" by the days in between; null when the range is unclear. */
function expandRanges(tokens: Token[]): Token[] | null {
  const out: Token[] = [];
  const isLink = (t: Token | undefined) => t !== undefined && (t.kind === "range" || (t.kind === "sep" && t.anyDash));
  // Neighbours that are not plain separators (", " or spaces).
  const skip = (i: number, step: number): number => {
    let j = i + step;
    while (tokens[j]?.kind === "sep" && !isLink(tokens[j])) j += step;
    return j;
  };
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    const from = tokens[skip(i, -1)];
    const toIndex = skip(i, 1);
    const to = tokens[toIndex];
    if (!isLink(t) || from?.kind !== "day" || to?.kind !== "day") {
      out.push(t);
      continue;
    }
    // Only a plain "-" (spaces allowed) or a range word counts; "T2, - T4" and the like are unclear.
    if (t.kind === "sep" && !t.dash) return null;
    if (from.compact || to.compact || from.weekday >= to.weekday || isLink(tokens[skip(toIndex, 1)])) return null;
    for (let w = from.weekday + 1; w < to.weekday; w++) out.push({ kind: "day", weekday: w });
    out.push({ kind: "sep", dash: false, anyDash: false });
  }
  return out;
}

function parseGroup(group: string): { ok: true; slots: Slot[] } | { ok: false; reason: ScheduleTextProblem } {
  const raw = tokenise(group);
  if (raw === null) return { ok: false, reason: "leftover" };
  // A chain "T2-T4-T6" has a link after the range's end day, so it is caught as unclear inside expandRanges.
  const tokens = expandRanges(raw);
  if (tokens === null) return { ok: false, reason: "dayRange" };
  const real = tokens.filter((t) => t.kind !== "sep");
  for (let i = 0; i < real.length; i++) {
    if (real[i].kind !== "range") continue;
    const before = real[i - 1];
    const after = real[i + 1];
    if (!(before?.kind === "time" && after?.kind === "time")) return { ok: false, reason: "leftover" };
  }
  const days = [...new Set(real.flatMap((t) => (t.kind === "day" ? [t.weekday] : [])))];
  const times = real.flatMap((t) => (t.kind === "time" ? [t.value] : []));
  if (days.length === 0) return { ok: false, reason: "noDay" };
  if (times.length === 0) return { ok: false, reason: "noTime" };
  if (times.length === 1) return { ok: false, reason: "noEndTime" };
  if (times.length > 2) return { ok: false, reason: "leftover" };
  // One run of days, then (or after) one start and end time joined by "-" or a range word. "T2 18:00, T4 19:30" is two
  // start times, not one lesson from 18:00 to 19:30 on both days: refused, not guessed.
  const first = tokens.findIndex((t) => t.kind === "time");
  const second = tokens.findIndex((t, i) => i > first && t.kind === "time");
  const between = tokens.slice(first + 1, second);
  const joined = between.every((t) => t.kind !== "day") && between.some((t) => t.kind === "range" || (t.kind === "sep" && t.dash));
  const split = tokens.slice(0, first).some((t) => t.kind === "day") && tokens.slice(second + 1).some((t) => t.kind === "day");
  if (!joined || split) return { ok: false, reason: "leftover" };
  return { ok: true, slots: days.map((weekday) => ({ weekday, startTime: times[0], endTime: times[1] })) };
}

export function parseScheduleText(text: string): ScheduleTextResult {
  const groups = normalise(text)
    .split(/[;\n\r]+/)
    .map((g) => g.trim())
    .filter((g) => g !== "");
  if (groups.length === 0) return { ok: false, reason: "empty" };
  const slots: Slot[] = [];
  for (const group of groups) {
    const parsed = parseGroup(group);
    if (!parsed.ok) return parsed;
    slots.push(...parsed.slots);
  }
  if (slots.length > MAX_SLOTS) return { ok: false, reason: "tooMany" };
  if (slotProblems(slots).length > 0) return { ok: false, reason: "invalidSlots" };
  return { ok: true, slots: sortSlots(slots) };
}
