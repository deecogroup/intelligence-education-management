// Attendance of a session (issue #41, slice B; architecture.md §4 "getAttendanceForSessions /
// saveAttendance"). Rules:
// - Who (AC7, permission map `attendance`): the effective teacher of the session (the
//   substitute if set, else the teacher) records and edits inside the attendance window; the
//   owner and branch managers of the session's branch correct at any time once it has opened,
//   with a reason code when they change a saved mark after the teacher's window (AC5, defaults
//   row 22). Sales, accountants and HR read the attendance of their branches and are refused
//   any write (403, audited by the entry point). The class teacher of a session covered by a
//   substitute reads it only (defaults row 40). A session the caller cannot see (another
//   teacher's, another branch's, another center's) is `not_found`, with no hint it exists.
// - Window (AC6, defaults row 22): app_attendance_window(starts_at) and the database's now(), so
//   the screen and the policies agree; before it opens nobody records (the message says when).
// - Save (AC2, AC4, AC8): every student on the session's roster that day must be marked; the
//   session row is locked (FOR UPDATE), then the rows are inserted or updated, the session is
//   marked taught and the audit entries are written in one savepoint of the request's
//   transaction: a refusal at any step leaves nothing written. A repeated save is a no-op
//   (marks equal to the stored ones are skipped whatever version the screen had); a mark that
//   changed since the screen loaded it refuses the whole save (conflict.stale).
// - Taught (defaults row 8, architecture.md "Marking taught"): a save marks a scheduled or moved
//   session taught once it has started (CHECK taught_at >= starts_at). Attendance saved in the
//   30 minutes before the start is kept and the session stays scheduled; the next save after
//   the start (the sheet says so) marks it taught.
// - Audit: `attendance.recorded` (entity class_session; status counts, markedTaught) when rows
//   were added or the session was marked taught; one `attendance.corrected` per changed saved
//   mark (entity attendance; previous and new status, changed fields, afterWindow, reasonCode).
//   Notes are never logged. No tuition anywhere (names and codes only, defaults row 23).
// - Notes (defaults row 92): free text about minors (it may name a health reason), so only the
//   owner, branch managers and the session's teachers (its teacher, or substitute) read them;
//   the sheet carries `note: null` for every other role (sales, accountant, HR).
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { attendance, classSession, type ClassEnrolmentTag, type ClassSessionStatus, type Tx } from "@/db";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { toLocal } from "@/features/classes/plan";
import { writeAudit, type AuditRequest } from "@/lib/audit";
import { fail, ok, type ErrorCode, type Result } from "@/lib/errors";
import { formatDateTime } from "@/lib/format/date";
import { syncMakeupMarks, syncMakeupPlaces } from "@/features/makeup-credits/sync";
import { syncTrialDone } from "@/features/trials/sync";
import { getTenantSetting } from "@/lib/settings/read";
import { absenceMessagesEnabled } from "@/lib/messaging/absence-messages-flag";
import { enqueueMessage } from "@/lib/messaging/queue/enqueue";
import type { JobSender } from "@/lib/messaging/queue/jobs";
import { authorize, can, ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import {
  ATTENDANCE_STATUSES,
  CORRECTION_REASONS,
  MAX_ATTENDANCE_MARKS,
  MAX_ATTENDANCE_NOTE,
  normalizeNote,
  planSave,
  statusCounts,
  withAnnouncedAbsences,
  type AttendanceStatus,
  type StoredMark,
} from "./sheet";

export type WindowState = "before" | "open" | "closed";

/** Why the sheet is read-only for this user, or null when they may save. */
export type ReadOnlyReason = "role" | "not_open" | "closed" | "replaced" | "cancelled";

/** A moment in the tenant's time zone: `dd/MM/yyyy` and `HH:mm`, shown as "lúc {time} ngày {date}". */
export type LocalMoment = { date: string; time: string };

function localMoment(ms: number, timeZone: string): LocalMoment {
  const [date = "", time = ""] = formatDateTime(new Date(ms), timeZone).split(" ");
  return { date, time };
}

export type AttendanceRow = {
  studentId: string;
  studentCode: string;
  fullName: string;
  /** `trial` marks a lead's trial place (#154): shown as a tag, no absent notice. */
  tag: ClassEnrolmentTag;
  /** Stored mark, or null when none is saved yet. */
  status: AttendanceStatus | null;
  note: string | null;
  version: number | null;
  /** The family announced an absence for this session (a `recorded` report). With no saved mark the row starts as excused. */
  announced: boolean;
  /** A parent's absence report that may concern this session still waits for staff (#134). Marks nothing. */
  unclearAbsence: boolean;
};

export type AttendanceSheet = {
  session: {
    id: string;
    classId: string;
    classCode: string;
    className: string;
    branchId: string;
    /** Local date, ISO weekday and `HH:mm` times in the tenant's time zone. */
    date: string;
    weekday: number;
    startTime: string;
    endTime: string;
    status: ClassSessionStatus;
    /** For a teacher: their part in the session; `staff` for every other role. */
    kind: "teacher" | "substitute" | "replaced" | "staff";
    /** Has started (a save marks it taught from then on). */
    started: boolean;
  };
  window: {
    state: WindowState;
    /** In the tenant's time zone; null without a window (no tenant context). */
    opensAt: LocalMoment | null;
    /** Last minute of the teacher's window (closes_at is exclusive). */
    lastEditAt: LocalMoment | null;
  };
  rows: AttendanceRow[];
  /** The rows carry notes (owner, branch managers, the session's teachers); else every note is null. */
  notesVisible: boolean;
  /** When a mark was last saved, or null when none is saved. */
  lastSavedAt: LocalMoment | null;
  canSave: boolean;
  readOnlyReason: ReadOnlyReason | null;
  /** The owner, branch managers and sales may open the review queue of the flagged reports (#134). */
  canReviewAbsences: boolean;
  /** The owner or a branch manager after the teacher's window: changing a saved mark needs a reason. */
  correctionNeedsReason: boolean;
};

type SessionRow = {
  id: string;
  class_id: string;
  branch_id: string;
  starts_ms: number;
  ends_ms: number;
  status: ClassSessionStatus;
  teacher_id: string | null;
  substitute_teacher_id: string | null;
  class_code: string;
  class_name: string;
  opens_ms: number | null;
  closes_ms: number | null;
  opened: boolean | null;
  closed: boolean | null;
  started: boolean;
  me: string | null;
};

const entity = (id?: string) => ({ entity: { type: "class_session" as const, id } });

/** The session as the caller may see it (RLS), with its window measured by the database's clock. */
async function loadSession(tx: Tx, ctx: PermissionContext, sessionId: string, lock = false): Promise<SessionRow | null> {
  if (lock) {
    // Saves of one session run one at a time (the effective teacher, owners and branch managers
    // may update the row; others never reach here).
    const locked = await tx
      .select({ id: classSession.id })
      .from(classSession)
      .where(and(eq(classSession.tenantId, ctx.tenantId), eq(classSession.id, sessionId)))
      .for("update");
    if (locked.length === 0) return null;
  }
  const [row] = (await tx.execute(sql`
    select s.id, s.class_id, s.branch_id, s.status, s.teacher_id, s.substitute_teacher_id,
           (extract(epoch from s.starts_at) * 1000)::float8 as starts_ms,
           (extract(epoch from s.ends_at) * 1000)::float8 as ends_ms,
           c.code as class_code, c.name as class_name,
           (extract(epoch from w.opens_at) * 1000)::float8 as opens_ms,
           (extract(epoch from w.closes_at) * 1000)::float8 as closes_ms,
           now() >= w.opens_at as opened, now() >= w.closes_at as closed, now() >= s.starts_at as started,
           app_current_teacher_id() as me
      from class_session s
      join class c on c.tenant_id = s.tenant_id and c.id = s.class_id
      left join lateral app_attendance_window(s.starts_at) w on true
     where s.tenant_id = ${ctx.tenantId} and s.id = ${sessionId}::uuid`)) as unknown as SessionRow[];
  if (!row || !ctx.branchIds.includes(row.branch_id)) return null;
  return row;
}

/** The caller's part in the session: null when they may not see it (404). */
function kindFor(ctx: PermissionContext, s: SessionRow): AttendanceSheet["session"]["kind"] | null {
  if (ctx.role !== "teacher") return "staff";
  if (!s.me) return null;
  if (s.substitute_teacher_id === s.me) return "substitute";
  if (s.teacher_id === s.me) return s.substitute_teacher_id ? "replaced" : "teacher";
  return null;
}

function windowState(s: SessionRow): WindowState {
  if (s.opened === null) return "closed";
  if (!s.opened) return "before";
  return s.closed ? "closed" : "open";
}

const isManager = (ctx: PermissionContext) => ctx.role === "owner" || ctx.role === "branch_manager";

/**
 * Who reads the free-text notes (defaults row 92): the owner, branch managers and the
 * session's teachers (the teacher, the substitute, and the class teacher of a covered session,
 * who teaches the class on other days). Sales, accountants and HR read the statuses only.
 */
export function notesVisibleTo(ctx: PermissionContext, kind: AttendanceSheet["session"]["kind"]): boolean {
  return isManager(ctx) || kind !== "staff";
}

async function storedMarks(tx: Tx, ctx: PermissionContext, sessionId: string) {
  return tx
    .select({
      id: attendance.id,
      studentId: attendance.studentId,
      status: attendance.status,
      note: attendance.note,
      version: attendance.version,
      updatedAt: attendance.updatedAt,
    })
    .from(attendance)
    .where(and(eq(attendance.tenantId, ctx.tenantId), eq(attendance.classSessionId, sessionId)));
}

type RosterRow = { class_enrolment_id: string; student_id: string; student_code: string; full_name: string; tag: ClassEnrolmentTag };

async function sessionRoster(tx: Tx, sessionId: string): Promise<RosterRow[]> {
  return (await tx.execute(
    sql`select class_enrolment_id, student_id, student_code, full_name, tag from app_session_roster(${sessionId}::uuid)`,
  )) as unknown as RosterRow[];
}

/**
 * Students of the session with an announced absence (`recorded` reports only; a `needs_review`
 * report is not an announcement yet). The reason is not read: it may name a health matter.
 * Call only after loadSession/kindFor have decided the caller may see the session:
 * app_session_absences() (SECURITY DEFINER) checks the tenant and role, not the session.
 */
async function announcedAbsentIds(tx: Tx, sessionId: string): Promise<Set<string>> {
  const rows = (await tx.execute(
    sql`select student_id from app_session_absences(${sessionId}::uuid) where status = 'recorded'`,
  )) as unknown as { student_id: string }[];
  return new Set(rows.map((r) => r.student_id));
}

/**
 * Students of the session with an unclear absence report (#134): ids only. As announcedAbsentIds, call only after
 * loadSession/kindFor; the function itself refuses roles without the right (no rows).
 */
async function unclearAbsenceIds(tx: Tx, sessionId: string): Promise<Set<string>> {
  if (!absenceMessagesEnabled()) return new Set();
  const rows = (await tx.execute(sql`select student_id from app_session_absence_flags(${sessionId}::uuid)`)) as unknown as { student_id: string }[];
  return new Set(rows.map((r) => r.student_id));
}

/**
 * The attendance sheet of a session (AC1, AC6, AC7), or null when the caller may not see the
 * session (404). Roles without attendance (none today) are refused (403).
 */
export async function getAttendanceSheet(tx: Tx, ctx: PermissionContext, sessionId: string): Promise<AttendanceSheet | null> {
  authorize(ctx, "read", "attendance", null, { ...entity(sessionId), ownRows: true });
  const s = await loadSession(tx, ctx, sessionId);
  if (!s) return null;
  const kind = kindFor(ctx, s);
  if (!kind) return null;
  authorize(ctx, "read", "attendance", s.branch_id, { ...entity(s.id), ownRows: true });
  const timeZone = await tenantTimeZone(tx, ctx.tenantId);
  const [roster, stored] = [await sessionRoster(tx, s.id), await storedMarks(tx, ctx, s.id)];
  const byStudent = new Map(stored.map((r) => [r.studentId, r]));
  const notesVisible = notesVisibleTo(ctx, kind);
  const base = roster.map((r) => {
    const m = byStudent.get(r.student_id);
    return {
      studentId: r.student_id,
      studentCode: r.student_code,
      fullName: r.full_name,
      tag: r.tag,
      status: m?.status ?? null,
      note: notesVisible ? (m?.note ?? null) : null,
      version: m?.version ?? null,
    };
  });
  const state = windowState(s);
  const writer = can(ctx, "write", "attendance", s.branch_id);
  const readOnlyReason: ReadOnlyReason | null =
    s.status === "cancelled"
      ? "cancelled"
      : !writer
        ? "role"
        : kind === "replaced"
          ? "replaced"
          : state === "before"
            ? "not_open"
            : state === "closed" && ctx.role === "teacher"
              ? "closed"
              : null;
  // Pre-mark only a sheet the caller can save: a read-only one shows what is stored.
  const announced = withAnnouncedAbsences(base, readOnlyReason === null ? await announcedAbsentIds(tx, s.id) : new Set());
  const unclear = await unclearAbsenceIds(tx, s.id);
  const rows: AttendanceRow[] = announced.map((r) => ({ ...r, unclearAbsence: unclear.has(r.studentId) }));
  const last = stored.reduce<Date | null>((acc, r) => (acc === null || r.updatedAt > acc ? r.updatedAt : acc), null);
  const start = toLocal(new Date(s.starts_ms), timeZone);
  return {
    session: {
      id: s.id,
      classId: s.class_id,
      classCode: s.class_code,
      className: s.class_name,
      branchId: s.branch_id,
      date: start.date,
      weekday: start.weekday,
      startTime: start.time,
      endTime: toLocal(new Date(s.ends_ms), timeZone).time,
      status: s.status,
      kind,
      started: s.started,
    },
    window: {
      state,
      opensAt: s.opens_ms === null ? null : localMoment(s.opens_ms, timeZone),
      lastEditAt: s.closes_ms === null ? null : localMoment(s.closes_ms - 60_000, timeZone),
    },
    rows,
    notesVisible,
    lastSavedAt: last ? localMoment(last.getTime(), timeZone) : null,
    canSave: readOnlyReason === null,
    readOnlyReason,
    canReviewAbsences: absenceMessagesEnabled() && can(ctx, "read", "absence_reviews", s.branch_id),
    correctionNeedsReason: readOnlyReason === null && isManager(ctx) && state === "closed",
  };
}

/**
 * When a teacher's session page offers attendance (#41 AC6): the window state and when it
 * opens, for a session the caller already read. Null without a window.
 */
export async function getAttendanceWindow(
  tx: Tx,
  ctx: PermissionContext,
  sessionId: string,
): Promise<{ state: WindowState; opensAt: LocalMoment | null; recorded: boolean } | null> {
  authorize(ctx, "read", "attendance", null, { ...entity(sessionId), ownRows: true });
  const s = await loadSession(tx, ctx, sessionId);
  if (!s || s.opens_ms === null) return null;
  authorize(ctx, "read", "attendance", s.branch_id, { ...entity(s.id), ownRows: true });
  const timeZone = await tenantTimeZone(tx, ctx.tenantId);
  const [n] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(attendance)
    .where(and(eq(attendance.tenantId, ctx.tenantId), eq(attendance.classSessionId, s.id)));
  return { state: windowState(s), opensAt: localMoment(s.opens_ms, timeZone), recorded: (n?.n ?? 0) > 0 };
}

export const saveAttendanceSchema = z.strictObject({
  sessionId: z.uuid(),
  marks: z
    .array(
      z.strictObject({
        studentId: z.uuid(),
        status: z.enum(ATTENDANCE_STATUSES),
        note: z.string().max(MAX_ATTENDANCE_NOTE * 2).nullable(),
        version: z.number().int().positive().nullable(),
      }),
    )
    .max(MAX_ATTENDANCE_MARKS),
  reasonCode: z.enum(CORRECTION_REASONS).nullish(),
});
export type SaveAttendanceInput = z.input<typeof saveAttendanceSchema>;

export type AttendanceSaved = {
  /** The stored marks after the save, with their new versions (the screen's new baseline). */
  rows: { studentId: string; status: AttendanceStatus; note: string | null; version: number }[];
  recorded: number;
  corrected: number;
  /** This save set the session to taught. */
  markedTaught: boolean;
  sessionStatus: ClassSessionStatus;
};

export type AttendanceDeps = {
  tx: Tx;
  request?: AuditRequest;
  /** Tests only: where delivery jobs of the absent notices go (defaults to pg-boss). */
  jobs?: JobSender;
};

type PgError = { code?: string; constraint_name?: string; message?: string };
const pgError = (e: unknown): PgError => {
  const err = e as PgError & { cause?: PgError };
  return err.cause ?? err;
};

/** The database's refusals of an attendance write, as this module's codes (others rethrow). */
function writeFailure(e: unknown): Result<never> | null {
  const c = pgError(e);
  // attendance_makeup_credit_guard (0082): a booked or used make-up stands on the mark. Before the
  // generic 23514 mapping below.
  if (c.code === "23514" && c.constraint_name === "attendance_makeup_credit") return fail("attendance.makeup_booked");
  // app_makeup_credit_sync_places (0132): the place's credit was booked elsewhere after an absent mark.
  if (c.code === "23514" && c.constraint_name === "makeup_place_credit_moved") return fail("attendance.makeup_moved");
  // A teacher's window closed between the check and the write (policy or class_session_guard).
  // Only a teacher can reach this: the owner's and branch managers' writes are not bound to the
  // window (policies), and other roles are refused before any write.
  if (c.code === "42501") return fail("attendance.closed");
  // Another save inserted the same student meanwhile.
  if (c.code === "23505") return fail("conflict.stale");
  // attendance_guard: the student left the roster, or the session was cancelled, meanwhile.
  if (c.code === "23514") return fail("attendance.roster_changed");
  return null;
}

/**
 * Saves a session's attendance (AC2-AC5, AC8): all marks or nothing, the session marked taught
 * once started, and the audit entries, in one savepoint of the caller's transaction.
 */
export async function saveAttendance(deps: AttendanceDeps, ctx: PermissionContext, raw: unknown): Promise<Result<AttendanceSaved>> {
  authorize(ctx, "write", "attendance", null, { ...entity(), ownRows: true });
  const parsed = saveAttendanceSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const input = parsed.data;
  const sessionId = input.sessionId.toLowerCase();
  const { tx } = deps;

  const seen = await loadSession(tx, ctx, sessionId);
  if (!seen) return fail("not_found");
  const kind = kindFor(ctx, seen);
  if (!kind) return fail("not_found");
  authorize(ctx, "write", "attendance", seen.branch_id, { ...entity(seen.id), ownRows: true });
  // The class teacher of a covered session sees it but does not take its attendance (row 40).
  if (kind === "replaced") {
    throw new ForbiddenError({ ctx, action: "write", resource: "attendance", branchId: seen.branch_id, reason: "own", entity: entity(seen.id).entity });
  }
  if (seen.status === "cancelled") return fail("attendance.session_cancelled");
  const state = windowState(seen);
  const timeZone = await tenantTimeZone(tx, ctx.tenantId);
  if (state === "before") {
    const opens = seen.opens_ms === null ? { date: "", time: "" } : localMoment(seen.opens_ms, timeZone);
    return fail("attendance.not_open", { meta: opens });
  }
  if (state === "closed" && ctx.role === "teacher") return fail("attendance.closed");

  // Locked, then read again: a concurrent save of this session waits here and sees our rows.
  const s = await loadSession(tx, ctx, sessionId, true);
  if (!s) return fail("not_found");
  const roster = await sessionRoster(tx, s.id);
  const onRoster = new Map(roster.map((r) => [r.student_id, r]));
  const marks = input.marks.map((m) => ({ ...m, studentId: m.studentId.toLowerCase() }));
  const ids = new Set(marks.map((m) => m.studentId));
  if (ids.size !== marks.length) return fail("validation.invalid");
  if (marks.some((m) => !onRoster.has(m.studentId))) return fail("attendance.roster_changed");
  const missing = roster.filter((r) => !ids.has(r.student_id)).map((r) => r.student_id);
  if (missing.length > 0) {
    return fail("attendance.incomplete", {
      fields: Object.fromEntries(missing.map((id) => [id, "validation.required" as ErrorCode])),
      meta: { count: missing.length },
    });
  }
  if (marks.some((m) => (normalizeNote(m.note) ?? "").length > MAX_ATTENDANCE_NOTE)) {
    return fail("validation.too_long", { meta: { max: MAX_ATTENDANCE_NOTE } });
  }

  const stored = await storedMarks(tx, ctx, s.id);
  const storedById = new Map<string, StoredMark & { id: string }>(
    stored.map((r) => [r.studentId, { id: r.id, status: r.status, note: r.note, version: r.version }]),
  );
  const plan = planSave(storedById, marks);
  if (plan.stale.length > 0) return fail("conflict.stale");
  const afterWindow = windowState(s) === "closed";
  const reasonCode = input.reasonCode ?? null;
  if (plan.corrections.length > 0 && afterWindow && !reasonCode) return fail("attendance.reason_required");
  const markTaught = (s.status === "scheduled" || s.status === "moved") && s.started;

  if (plan.inserts.length === 0 && plan.corrections.length === 0 && !markTaught) {
    // Nothing to write: a repeated save (AC8) or a save without changes.
    return ok({
      rows: stored.map((r) => ({ studentId: r.studentId, status: r.status, note: r.note, version: r.version })),
      recorded: 0,
      corrected: 0,
      markedTaught: false,
      sessionStatus: s.status,
    });
  }

  try {
    await tx.transaction(async (sp) => {
      if (plan.inserts.length > 0) {
        await sp.insert(attendance).values(
          plan.inserts.map((m) => ({
            tenantId: ctx.tenantId,
            branchId: s.branch_id,
            classSessionId: s.id,
            classId: s.class_id,
            classEnrolmentId: onRoster.get(m.studentId)!.class_enrolment_id,
            studentId: m.studentId,
            status: m.status,
            note: m.note,
          })),
        );
      }
      for (const c of plan.corrections) {
        const row = storedById.get(c.studentId)!;
        const updated = await sp
          .update(attendance)
          .set({ status: c.status, note: c.note, version: sql`${attendance.version} + 1` })
          .where(and(eq(attendance.tenantId, ctx.tenantId), eq(attendance.id, row.id), eq(attendance.version, row.version)))
          .returning({ id: attendance.id });
        // Policies hide the row (a teacher's window closed meanwhile) or it changed: nothing is kept.
        if (updated.length !== 1) throw new StaleWrite();
      }
      if (markTaught) {
        await sp
          .update(classSession)
          .set({ status: "taught", version: sql`${classSession.version} + 1` })
          .where(and(eq(classSession.tenantId, ctx.tenantId), eq(classSession.id, s.id)));
      }
      // Make-up credits (#125, architecture.md §4): decided when a mark becomes excused, so only
      // marks inserted or whose status changed go to the database (a note-only correction does
      // not), once per save, in this savepoint: a refused save leaves no credit. A corrected mark
      // cancels its unused credit; a booked or used one refuses the change (attendance_makeup_credit).
      const changed = [...plan.inserts.map((m) => m.studentId), ...plan.corrections.filter((c) => c.previous.status !== c.status).map((c) => c.studentId)];
      await syncMakeupMarks(
        sp,
        { sessionId: s.id, classId: s.class_id, branchId: s.branch_id, missedOn: toLocal(new Date(s.starts_ms), timeZone).date },
        changed,
        deps.request,
      );
      // Make-up places (#126 AC4): present or late on a make-up place uses its credit; absent or
      // excused returns it (also when a mark is corrected). Always on: no make-up place, no rows.
      // One student at a time, each in its own savepoint, so a refusal (`makeup_place_credit_moved`)
      // names the student whose credit was booked into another lesson (#422 item 6). The save stays
      // all or nothing: the whole savepoint rolls back.
      const placeSession = { sessionId: s.id, classId: s.class_id, branchId: s.branch_id, missedOn: toLocal(new Date(s.starts_ms), timeZone).date };
      for (const studentId of changed.filter((id) => onRoster.get(id)?.tag === "makeup")) {
        try {
          await sp.transaction((one) => syncMakeupPlaces(one, placeSession, [studentId], deps.request));
        } catch (e) {
          const c = pgError(e);
          if (c.code === "23514" && c.constraint_name === "makeup_place_credit_moved") throw new MakeupMoved(studentId);
          throw e;
        }
      }
      // Trial lessons (#154 AC4, defaults rows 229, 230): a lead marked present or late on its trial
      // place moves from `trial` to `trial_done` (a narrow definer: the saver is usually a teacher).
      // Only when a mark was inserted or changed status and the center uses the trial stages.
      if (changed.length > 0 && (await getTenantSetting(sp, "leads.trial_stages"))) {
        await syncTrialDone(sp, { sessionId: s.id, classId: s.class_id, branchId: s.branch_id }, deps.request);
      }
      // Absent notice (#98 AC1, AC2; defaults rows 51, 97): one request per student newly marked
      // absent, in this savepoint. The message's unique key (session, student, type, recipient)
      // makes a repeat a no-op, and a notice already cancelled or sent stays as it is. A change
      // from absent to present or excused needs nothing here: the worker re-checks the mark
      // when it picks the message up and cancels it (0037). The family is the student's choice
      // (student.message_recipient), applied by the worker; a teacher may only file this kind.
      // A trial place (#154, defaults row 232) gets no absent notice: the family has not enrolled.
      const newlyAbsent = [
        ...plan.inserts.filter((m) => m.status === "absent").map((m) => m.studentId),
        ...plan.corrections.filter((c) => c.status === "absent" && c.previous.status !== "absent").map((c) => c.studentId),
      ];
      for (const studentId of newlyAbsent.filter((id) => onRoster.get(id)?.tag !== "trial")) {
        try {
          await enqueueMessage(
            sp,
            { ...ctx, branchIds: [...ctx.branchIds] },
            { type: "absent_notice", branchId: s.branch_id, studentId, recipient: { kind: "student" }, relatedId: s.id },
            deps.jobs,
          );
        } catch (e) {
          // Not an attendance refusal: keep the queue's own error out of writeFailure's mapping
          // (42501 there would read "attendance closed").
          throw new EnqueueFailure(e);
        }
      }
      const finalStatuses = marks.map((m) => m.status);
      if (plan.inserts.length > 0 || markTaught) {
        await writeAudit(sp, {
          action: "attendance.recorded",
          entityType: "class_session",
          entityId: s.id,
          branchId: s.branch_id,
          metadata: { classId: s.class_id, ...statusCounts(finalStatuses), markedTaught: markTaught },
          request: deps.request,
        });
      }
      for (const c of plan.corrections) {
        await writeAudit(sp, {
          action: "attendance.corrected",
          entityType: "attendance",
          entityId: storedById.get(c.studentId)!.id,
          branchId: s.branch_id,
          metadata: {
            classId: s.class_id,
            studentId: c.studentId,
            fields: c.fields,
            previousStatus: c.previous.status,
            status: c.status,
            afterWindow,
            ...(reasonCode ? { reasonCode } : {}),
          },
          request: deps.request,
        });
      }
    });
  } catch (e) {
    if (e instanceof StaleWrite) return fail("conflict.stale");
    if (e instanceof EnqueueFailure) throw e.cause;
    if (e instanceof MakeupMoved) return fail("attendance.makeup_moved", { fields: { [e.studentId]: "attendance.makeup_moved" as ErrorCode } });
    const known = writeFailure(e);
    if (known) return known;
    throw e;
  }

  const after = await storedMarks(tx, ctx, s.id);
  const [status] = await tx
    .select({ status: classSession.status })
    .from(classSession)
    .where(and(eq(classSession.tenantId, ctx.tenantId), inArray(classSession.id, [s.id])));
  return ok({
    rows: after.map((r) => ({ studentId: r.studentId, status: r.status, note: r.note, version: r.version })),
    recorded: plan.inserts.length,
    corrected: plan.corrections.length,
    markedTaught: markTaught,
    sessionStatus: status?.status ?? s.status,
  });
}

/** An error of the notice enqueue, carried past `writeFailure` so it is rethrown unmapped. */
class EnqueueFailure extends Error {
  constructor(readonly cause: unknown) {
    super("attendance: the absent notice could not be filed");
    this.name = "EnqueueFailure";
  }
}

/** The make-up credit of this student's place was booked into another lesson (the save is refused). */
class MakeupMoved extends Error {
  constructor(readonly studentId: string) {
    super("attendance: the make-up credit moved to another lesson");
    this.name = "MakeupMoved";
  }
}

class StaleWrite extends Error {
  constructor() {
    super("attendance: a saved mark changed during the save");
    this.name = "StaleWrite";
  }
}
