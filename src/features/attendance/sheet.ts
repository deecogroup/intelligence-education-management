// Attendance sheet state (issue #41): pure functions shared by the phone sheet (client) and the
// save service (server), so both agree on what "every student marked" and "a correction" mean.
// No I/O, no Next.js.
import { ATTENDANCE_STATUSES, type AttendanceStatus } from "@/db/schema";
import type { OverrideReasonCode } from "@/lib/audit/actions";

export { ATTENDANCE_STATUSES, type AttendanceStatus };

/** Longest note on one student's mark (characters, after trimming). */
export const MAX_ATTENDANCE_NOTE = 500;
/** Most students one save may carry (a class is at most 500, MAX_CLASS_SIZE; sessions are far smaller). */
export const MAX_ATTENDANCE_MARKS = 500;

/** Reasons offered for correcting a saved mark after the teacher's window (codes of OVERRIDE_REASON_CODES). */
export const CORRECTION_REASONS = ["entry_error", "late_report", "family_request", "manager_decision", "other"] as const satisfies readonly OverrideReasonCode[];

/** One student's mark on the screen: status null = not marked yet. */
export type SheetMark = { status: AttendanceStatus | null; note: string };

/** A mark as stored (or null when the student has none yet). */
export type StoredMark = { status: AttendanceStatus; note: string | null; version: number };

/** A note as stored: trimmed, Unicode NFC, inner whitespace kept; empty becomes null. */
export function normalizeNote(note: string | null | undefined): string | null {
  const v = (note ?? "").normalize("NFC").trim();
  return v === "" ? null : v;
}

/** Ids of students without a status, in the given order (AC2). */
export function unmarkedIds(order: readonly string[], marks: ReadonlyMap<string, SheetMark>): string[] {
  return order.filter((id) => !marks.get(id)?.status);
}

/** Every student on the sheet has a status (AC2). An empty roster counts as marked. */
export function allMarked(order: readonly string[], marks: ReadonlyMap<string, SheetMark>): boolean {
  return unmarkedIds(order, marks).length === 0;
}

/** "Mark all present" (AC3): unmarked students become present; marked ones keep their status. */
export function markAllPresent(order: readonly string[], marks: ReadonlyMap<string, SheetMark>): Map<string, SheetMark> {
  const next = new Map(marks);
  for (const id of order) {
    const m = next.get(id);
    if (!m?.status) next.set(id, { status: "present", note: m?.note ?? "" });
  }
  return next;
}

/** How many of each status (the `attendance.recorded` audit counts). */
export function statusCounts(statuses: Iterable<AttendanceStatus>): Record<AttendanceStatus, number> {
  const counts: Record<AttendanceStatus, number> = { present: 0, absent: 0, late: 0, excused: 0 };
  for (const s of statuses) counts[s] += 1;
  return counts;
}

/** One student's mark as sent to the server: the version the screen loaded (null: none stored). */
export type MarkInput = { studentId: string; status: AttendanceStatus; note: string | null; version: number | null };

export type MarkChange = {
  studentId: string;
  status: AttendanceStatus;
  note: string | null;
};

export type Correction = MarkChange & {
  previous: StoredMark;
  /** What changed, for `attendance.corrected` (the note's text is never logged). */
  fields: ("status" | "note")[];
};

export type SavePlan = {
  /** Students without a stored mark: rows to insert. */
  inserts: MarkChange[];
  /** Stored marks that change (AC5: one `attendance.corrected` each). */
  corrections: Correction[];
  /** Students whose stored mark equals the request (a repeated save is a no-op, AC8). */
  unchanged: string[];
  /**
   * Students whose stored mark changed since the screen loaded it (another save in between):
   * the whole save is refused (conflict.stale), nothing is written.
   */
  stale: string[];
};

/**
 * What a save does, given the stored marks and the request. A mark equal to the stored one is
 * unchanged whatever version the screen had, so retrying a save whose answer was lost writes
 * nothing twice (AC8). A different mark needs the screen to have loaded the stored version
 * (null when none was stored); otherwise someone else saved in between and the save is stale.
 * A stored row that disappeared (deleted by a manager) is inserted again.
 */
export function planSave(stored: ReadonlyMap<string, StoredMark>, marks: readonly MarkInput[]): SavePlan {
  const plan: SavePlan = { inserts: [], corrections: [], unchanged: [], stale: [] };
  for (const m of marks) {
    const note = normalizeNote(m.note);
    const prev = stored.get(m.studentId);
    if (!prev) {
      plan.inserts.push({ studentId: m.studentId, status: m.status, note });
      continue;
    }
    const fields: Correction["fields"] = [];
    if (prev.status !== m.status) fields.push("status");
    if ((prev.note ?? null) !== note) fields.push("note");
    if (fields.length === 0) {
      plan.unchanged.push(m.studentId);
    } else if (m.version !== prev.version) {
      plan.stale.push(m.studentId);
    } else {
      plan.corrections.push({ studentId: m.studentId, status: m.status, note, previous: prev, fields });
    }
  }
  return plan;
}

/**
 * Students whose mark on the screen differs from the stored one (the screen's "changed" set:
 * corrections of stored marks need a reason after the teacher's window, defaults row 22).
 */
export function changedStoredIds(
  order: readonly string[],
  marks: ReadonlyMap<string, SheetMark>,
  stored: ReadonlyMap<string, Pick<StoredMark, "status" | "note">>,
): string[] {
  return order.filter((id) => {
    const prev = stored.get(id);
    const m = marks.get(id);
    if (!prev || !m?.status) return false;
    return prev.status !== m.status || (prev.note ?? null) !== normalizeNote(m.note);
  });
}

/**
 * The excused pre-mark of announced absences (#96 AC2, #438): a student with no saved mark whose
 * absence report is `recorded` starts as "excused" (version null: nothing is stored until the
 * teacher saves); a saved mark always wins. `announced` flags the student for the hint.
 */
export function withAnnouncedAbsences<R extends { studentId: string; status: AttendanceStatus | null; version: number | null }>(
  rows: readonly R[],
  announcedIds: ReadonlySet<string>,
): (R & { announced: boolean })[] {
  return rows.map((r) => {
    const announced = announcedIds.has(r.studentId);
    return { ...r, announced, status: announced && r.status === null ? "excused" : r.status };
  });
}

/** A sheet row as the server returns it (the stored mark, or nulls when none is saved). */
export type SheetRowSnapshot = { studentId: string; status: AttendanceStatus | null; note: string | null; version: number | null };

/** The stored marks of a sheet's rows, by student (the screen's baseline). */
export function storedFromRows(rows: readonly SheetRowSnapshot[]): Map<string, StoredMark> {
  return new Map(rows.flatMap((r) => (r.status && r.version ? [[r.studentId, { status: r.status, note: r.note, version: r.version }] as const] : [])));
}

/**
 * The marks as loaded on the screen, pre-marks included (the merge baseline of mergeReloaded):
 * an untouched pre-mark is not the user's edit, so a mark someone else saved meanwhile wins.
 */
export function loadedFromRows(rows: readonly SheetRowSnapshot[]): Map<string, Pick<StoredMark, "status" | "note">> {
  return new Map(rows.flatMap((r) => (r.status ? [[r.studentId, { status: r.status, note: r.note }] as const] : [])));
}

/**
 * The merge baseline: the marks loaded on the screen (pre-marks included) with the stored marks
 * laid over them, so it stays current after a successful save (which updates `stored`, not the
 * loaded rows) and after a reload. Unsaved pre-marks stay in; stored marks win.
 */
export function mergeBaseline(
  rows: readonly SheetRowSnapshot[],
  stored: ReadonlyMap<string, Pick<StoredMark, "status" | "note">>,
): Map<string, Pick<StoredMark, "status" | "note">> {
  return new Map([...loadedFromRows(rows), ...stored].map(([id, m]) => [id, { status: m.status, note: m.note }] as const));
}

/**
 * The screen's marks after a refused save made it re-read the sheet (conflict.stale,
 * attendance.roster_changed): what the user changed on screen (differs from the baseline it
 * loaded) is kept; a student the user did not touch shows the mark as stored now (so a save
 * does not undo someone else's change unseen); a student new on the roster arrives with their
 * stored mark or unmarked; a student no longer on the roster is dropped.
 */
export function mergeReloaded(
  marks: ReadonlyMap<string, SheetMark>,
  baseline: ReadonlyMap<string, Pick<StoredMark, "status" | "note">>,
  fresh: readonly SheetRowSnapshot[],
): Map<string, SheetMark> {
  const next = new Map<string, SheetMark>();
  for (const r of fresh) {
    const m = marks.get(r.studentId);
    const before = baseline.get(r.studentId);
    const edited = m !== undefined && ((m.status ?? null) !== (before?.status ?? null) || normalizeNote(m.note) !== (before?.note ?? null));
    next.set(r.studentId, edited ? m : { status: r.status, note: r.note ?? "" });
  }
  return next;
}
