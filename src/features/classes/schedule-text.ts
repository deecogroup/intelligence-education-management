// Reads the weekly schedule text of a class file (issue #177, ADR 0022 section 4), e.g.
// "T2, T4 18:00-19:30" or "T2 18:00-19:30; T7 8:00-10:00". Pure, and strict: anything it cannot read
// with certainty is refused with a reason, never guessed. GUESS (no sample files yet): the formats
// below come from common Vietnamese spreadsheets; revisit with real samples.
//
// - Days: T2..T7, Thứ 2..Thứ 7, Thứ hai..Thứ bảy, CN, Chủ nhật (T2 = Monday = 1, CN = 7).
// - Days are listed with commas, "/", "+", "&", spaces or compactly: "T2,4,6", "T246", "T2, T4". A dash between two
//   days ("T2-T4", "T2 - T6", "T2-T4-T6") and "T2 đến T6" / "T2 -> T6" could mean a list or a range and we do not know
//   which (defaults row 421, still open): all are refused with `dayRange` so staff type the slots. Never guessed.
// - Times: 18:00, 18h, 18h30, 18.30; start and end are both required.
// - The two times stand together, joined by "-" or "đến"; days on one side of them only.
// - Groups separated by ";" or a new line, each with its own days and times.
import { MAX_SLOTS, slotProblems, sortSlots, type Slot } from "./pattern";

export type ScheduleTextProblem = "empty" | "noDay" | "noTime" | "noEndTime" | "dayRange" | "leftover" | "invalidSlots" | "tooMany";

export type ScheduleTextResult = { ok: true; slots: Slot[] } | { ok: false; reason: ScheduleTextProblem };

type Token = { kind: "day"; weekday: number } | { kind: "time"; value: string } | { kind: "range" } | { kind: "sep"; dash: boolean; anyDash: boolean };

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
      for (const digit of m[1]) tokens.push({ kind: "day", weekday: Number(digit) - 1 });
    } else if ((m = /^(?:chu\s*nhat|cn)(?![a-z])/.exec(rest))) {
      tokens.push({ kind: "day", weekday: 7 });
    } else if ((m = /^(?:->|den(?![a-z])|toi(?![a-z]))/.exec(rest))) {
      tokens.push({ kind: "range" });
    } else if ((m = /^(?:[,/&+\s]|-(?!>))+/.exec(rest))) {
      tokens.push({ kind: "sep", dash: m[0].trim() === "-", anyDash: m[0].includes("-") });
      // "18:00 - 19:30" joins the two times; a dash between two days is a day range (refused below).
    } else if (afterDay() && last() && (m = /^([2-7])(?![0-9:.]|h)/.exec(rest))) {
      tokens.push({ kind: "day", weekday: Number(m[1]) - 1 });
    } else {
      return null;
    }
    pos += m[0].length;
  }
  return tokens;
}

function parseGroup(group: string): { ok: true; slots: Slot[] } | { ok: false; reason: ScheduleTextProblem } {
  const tokens = tokenise(group);
  if (tokens === null) return { ok: false, reason: "leftover" };
  const real = tokens.filter((t) => t.kind !== "sep");
  // A dash directly between two days ("T2-T4"): list or range is unknown, so refused, not guessed.
  for (let i = 1; i < tokens.length - 1; i++) {
    const t = tokens[i];
    if (t.kind === "sep" && t.anyDash && tokens[i - 1].kind === "day" && tokens[i + 1].kind === "day") return { ok: false, reason: "dayRange" };
  }
  // A range word between two days is "Monday to Friday": refused, not guessed.
  for (let i = 0; i < real.length; i++) {
    if (real[i].kind !== "range") continue;
    const before = real[i - 1];
    const after = real[i + 1];
    if (before?.kind === "day" && after?.kind === "day") return { ok: false, reason: "dayRange" };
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
