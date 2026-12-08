// Pause flow (issue #123): the input schemas of the server actions and the pure rules the dialog and
// the service share. No I/O: imported by the client dialog and the service.
//
// The dialog keeps dates as typed (`dd/MM/yyyy`) and parses them with parsePauseDraft(); the server
// receives ISO calendar dates (ADR 0007) and checks them again. The database (pause_guard,
// migrations 0050 and 0054) is the real control.
import { z } from "zod";
import { parseDisplayDate } from "@/features/payment-schedules/form";
import { cleanNote, noteLength } from "@/features/payments/form";
import type { ErrorCode } from "@/lib/errors";
import { addDays, pauseLengthDays } from "@/modules/records/pause-model";

/** Longest reason after trimming (pause_reason_check). */
export const PAUSE_REASON_MAX = 500;
const FIRST_DAY = "2000-01-01";
const LAST_DAY = "2100-12-31";

const isoDate = z.iso.date("pause.invalid_date").refine((d) => d >= FIRST_DAY && d <= LAST_DAY, "pause.invalid_date");

export const pauseEnrolmentSchema = z.strictObject({
  enrolmentId: z.uuid(),
  startsOn: isoDate,
  endsOn: isoDate,
  reason: z.string().max(PAUSE_REASON_MAX * 4, "validation.too_long"),
});
export type PauseEnrolmentRequest = z.input<typeof pauseEnrolmentSchema>;

export const changePauseEndSchema = z.strictObject({
  pauseId: z.uuid(),
  endsOn: isoDate,
  version: z.int().min(0),
});

export const cancelPauseSchema = z.strictObject({
  pauseId: z.uuid(),
  version: z.int().min(0),
});

export const endPauseTodaySchema = cancelPauseSchema;

export const pauseReturnsSchema = z.strictObject({
  branchId: z.uuid().optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
});

/** The returns list looks from 7 days back to 14 days ahead (defaults row 139). */
export const RETURNS_DAYS_BACK = 7;
export const RETURNS_DAYS_AHEAD = 14;

/** The dialog's fields as typed. */
export type PauseDraft = {
  /** `dd/MM/yyyy`. */
  startsOn: string;
  /** `dd/MM/yyyy`. */
  endsOn: string;
  reason: string;
};

export type PauseField = "startsOn" | "endsOn" | "reason";
export type PauseFieldError = { code: ErrorCode; meta?: Record<string, string | number> };
export type PauseFieldErrors = Partial<Record<PauseField, PauseFieldError>>;

export type ParsedPauseDraft =
  | { ok: true; startsOn: string; endsOn: string; reason: string; days: number }
  | { ok: false; fields: PauseFieldErrors };

/** Whether a pause of `days` needs the owner: longer than the setting `pauses.max_days` and the user is not the owner. */
export function needsOwner(days: number, maxDays: number, isOwner: boolean): boolean {
  return !isOwner && days > maxDays;
}

/**
 * The dialog's fields as the save sends them, or what is wrong with each. Rules: both dates real,
 * the end not before the start, a reason of 1 to 500 characters, and a branch manager's pause no
 * longer than `maxDays` (the database refuses it again: pause_owner_required).
 */
export function parsePauseDraft(draft: PauseDraft, rules: { maxDays: number; isOwner: boolean }): ParsedPauseDraft {
  const fields: PauseFieldErrors = {};
  const dateField = (text: string, key: "startsOn" | "endsOn"): string => {
    if (text.trim() === "") {
      fields[key] = { code: "validation.required" };
      return "";
    }
    const d = parseDisplayDate(text);
    if (d === null || d < FIRST_DAY || d > LAST_DAY) fields[key] = { code: "pause.invalid_date" };
    return d ?? "";
  };
  const startsOn = dateField(draft.startsOn, "startsOn");
  const endsOn = dateField(draft.endsOn, "endsOn");
  if (startsOn && endsOn && !fields.startsOn && !fields.endsOn && endsOn < startsOn) fields.endsOn = { code: "pause.end_before_start" };
  const reason = cleanNote(draft.reason);
  if (reason === null) fields.reason = { code: "pause.reason_required" };
  else if (noteLength(reason) > PAUSE_REASON_MAX) fields.reason = { code: "validation.too_long" };
  let days = 0;
  if (startsOn && endsOn && !fields.startsOn && !fields.endsOn) {
    days = pauseLengthDays(startsOn, endsOn);
    if (needsOwner(days, rules.maxDays, rules.isOwner)) fields.endsOn = { code: "pause.owner_required", meta: { maxDays: rules.maxDays } };
  }
  if (Object.keys(fields).length > 0) return { ok: false, fields };
  return { ok: true, startsOn, endsOn, reason: reason ?? "", days };
}

export type PauseEffect =
  /** Sold by sessions: the sessions left stay as they are; `left` is the count today (null when the user cannot see it). */
  | { kind: "sessions"; left: number | null }
  /** Sold by months, setting on: the planned end moves from `from` to `to`. */
  | { kind: "months_moved"; from: string; to: string; days: number }
  /** Sold by months, setting off: the end stays and the paused days count as used. */
  | { kind: "months_fixed"; end: string | null }
  /** Sold by months with no end date known: nothing to move. */
  | { kind: "months_unknown" };

/** What a pause of `days` does to the course (AC2; defaults row 137), for the dialog's preview. */
export function pauseEffect(input: { billingUnit: "sessions" | "months"; extendMonthCourses: boolean; plannedEnd: string | null; days: number; sessionsLeft: number | null }): PauseEffect {
  if (input.billingUnit === "sessions") return { kind: "sessions", left: input.sessionsLeft };
  if (input.plannedEnd === null) return { kind: "months_unknown" };
  if (!input.extendMonthCourses) return { kind: "months_fixed", end: input.plannedEnd };
  return { kind: "months_moved", from: input.plannedEnd, to: addDays(input.plannedEnd, input.days), days: input.days };
}
