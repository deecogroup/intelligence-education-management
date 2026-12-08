// Portal absence form (issue #97): input schemas, the stored reason, and how the database's
// outcome maps to what the form shows. Pure, so the rules are unit-tested here.
//
// The reason is one quick choice (sick, family, travel, other) plus optional free text; "other"
// needs the text. What is stored is one line of text, as staff reports (#96) store theirs:
// the choice's Vietnamese label, then the text ("Ốm: sốt cao (mẫu)"). Staff read it on the
// student's absences page; the same choice and text give the same reason, so a repeated submit is
// recognised by the database (already_recorded).
import { z } from "zod";
import { MAX_ABSENCE_DAYS, daysBetween } from "@/features/absences/schema";
import { optionalDate } from "@/features/students/schemas";

export const REASON_CHOICES = ["sick", "family", "travel", "other"] as const;
export type ReasonChoice = (typeof REASON_CHOICES)[number];

/** Longest free text; with the longest label and ": " the reason stays within 500 characters. */
export const REASON_NOTE_MAX = 400;
/** The database's limit of absence_report.reason. */
export const REASON_MAX = 500;

/** Tenant setting: how many days ahead a portal report may start (defaults row 99). */
export const PORTAL_MAX_DAYS_AHEAD_SETTING = "absence.portal_max_days_ahead";
export const DEFAULT_PORTAL_MAX_DAYS_AHEAD = 365;
const MAX_DAYS_AHEAD_LIMIT = 3650;

/** The setting's JSON value: a whole number 0 to 3650, else the default.
 * @deprecated Read settings with getTenantSettings() from "@/lib/settings" (ADR 0013); kept for its tests.
 */
export function readPortalMaxDaysAhead(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= MAX_DAYS_AHEAD_LIMIT ? value : DEFAULT_PORTAL_MAX_DAYS_AHEAD;
}

/** The start day is further ahead than the center allows (the later end is bounded by the range limit). */
export function horizonError(fromDate: string, today: string, maxDaysAhead: number): Record<string, "absences.too_far_ahead"> | null {
  return daysBetween(today, fromDate) > maxDaysAhead ? { fromDate: "absences.too_far_ahead" } : null;
}

const requiredDate = optionalDate.pipe(z.string("validation.required"));

/** As recordAbsenceSchema (#96): NFC, trimmed, runs of white space as one space. */
const normalise = (s: string) => s.normalize("NFC").trim().replace(/\s+/g, " ");

/** Nothing but white space, control and invisible format characters (zero-width, bidi marks, BOM). */
export function isBlank(s: string): boolean {
  return s.replace(/[\s\p{Cc}\p{Cf}\p{Z}]/gu, "").length === 0;
}

const dates = {
  studentId: z.uuid(),
  fromDate: requiredDate,
  /** Empty = one day (the from date). */
  toDate: optionalDate.optional(),
};

type Range = { fromDate: string; toDate: string };

/** The date rules of the form, as field errors (the database checks them again). */
export function rangeError(r: Range): Record<string, "absences.invalid_range" | "absences.range_too_long"> | null {
  if (r.toDate < r.fromDate) return { toDate: "absences.invalid_range" };
  if (daysBetween(r.fromDate, r.toDate) + 1 > MAX_ABSENCE_DAYS) return { toDate: "absences.range_too_long" };
  return null;
}

/** "Xem buổi học": the child and the dates. */
export const previewAbsenceSchema = z
  .strictObject(dates)
  .transform((v) => ({ ...v, toDate: v.toDate ?? v.fromDate }));
export type PreviewAbsenceInput = z.input<typeof previewAbsenceSchema>;

/** "Gửi báo vắng": the child, the dates and the reason. */
export const submitAbsenceSchema = z
  .strictObject({
    ...dates,
    reasonChoice: z.enum(REASON_CHOICES, "validation.required"),
    reasonNote: z
      .string()
      .optional()
      .transform((s) => normalise(s ?? ""))
      .pipe(z.string().max(REASON_NOTE_MAX, "validation.too_long")),
  })
  .transform((v) => ({ ...v, toDate: v.toDate ?? v.fromDate, reasonNote: isBlank(v.reasonNote) ? "" : v.reasonNote }))
  .superRefine((v, c) => {
    // "Lý do khác" says nothing by itself: the parent writes the reason.
    if (v.reasonChoice === "other" && v.reasonNote === "") c.addIssue({ code: "custom", path: ["reasonNote"], message: "validation.required" });
  });
export type SubmitAbsenceInput = z.input<typeof submitAbsenceSchema>;

/** The Vietnamese labels of the choices and the "{reason}: {note}" pattern, from messages/vi.json. */
export type ReasonText = { label: (choice: ReasonChoice) => string; withNote: (reason: string, note: string) => string };

/** The reason as stored: the choice's label, followed by the parent's text when there is one. */
export function composeReason(choice: ReasonChoice, note: string, text: ReasonText): string {
  const label = text.label(choice);
  const reason = note === "" ? label : text.withNote(label, note);
  return Array.from(reason).slice(0, REASON_MAX).join("");
}

/** What app_portal_record_absence answers (migration 0037). */
export const RECORD_OUTCOMES = ["recorded", "already_recorded", "not_found", "invalid_range", "in_past", "session_marked", "session_started"] as const;
export type RecordOutcome = (typeof RECORD_OUTCOMES)[number];

/** Why the form refuses a report: the parent is asked to contact the center (AC4). */
export type Refusal = "in_past" | "session_marked" | "session_started";

export type OutcomeView =
  /** A new report: audit it and send its confirmation jobs. */
  | { kind: "recorded" }
  /** The same report again (double tap, retry): the same success, nothing written. */
  | { kind: "already_recorded" }
  | { kind: "refused"; refusal: Refusal }
  | { kind: "not_found" }
  | { kind: "invalid_range" };

export function mapOutcome(outcome: string): OutcomeView {
  switch (outcome) {
    case "recorded":
    case "already_recorded":
    case "not_found":
    case "invalid_range":
      return { kind: outcome };
    case "in_past":
    case "session_marked":
    case "session_started":
      return { kind: "refused", refusal: outcome };
    default:
      throw new Error(`app_portal_record_absence: unknown outcome ${outcome}`);
  }
}

/**
 * What the preview says before the parent confirms, in the order the database checks: a past
 * start day, then a session the teacher already marked, then one that has started.
 */
export function previewRefusal(
  range: Range,
  today: string,
  sessions: readonly { attendanceTaken: boolean; started: boolean }[],
): Refusal | null {
  if (range.fromDate < today) return "in_past";
  if (sessions.some((s) => s.attendanceTaken)) return "session_marked";
  if (sessions.some((s) => s.started)) return "session_started";
  return null;
}
