// Lesson report of a session (issue #92, slice B; architecture.md §4 "lesson report save"). Rules:
// - Who (AC2, AC6, permission map `lesson_reports`): the effective teacher of the session (the
//   substitute if set, else the teacher) writes inside the attendance window (defaults rows 22,
//   40); the owner and branch managers of the session's branch correct at any time, with a
//   reason code after the teacher's window. The class teacher of a covered session reads it
//   only. Sales and accountants read their branches' reports; HR reads none (403). A session the
//   caller cannot see (another teacher's, branch's or center's) is `not_found`.
// - Pre-fill (AC1, AC3, AC5): a new report starts from the session's syllabus lesson
//   (app_lesson_report_prefill); when the previous session left part of this same lesson, from
//   the parts left. Without a lesson it starts empty and the topic is required.
// - Attendance first (AC1): a report needs the session taught (attendance saved after the start,
//   #41); the screen says so and links to attendance (lesson_report_guard refuses it too).
// - Save: lock the stored report (FOR UPDATE, also the version check), then INSERT or UPDATE,
//   never an upsert, and never write the session in the same transaction (lock order of 0027,
//   architecture.md §4). The database re-links the next sessions when the coverage changes
//   (trigger lesson_report_relink, AC3). A save that changes nothing writes nothing.
// - Audit (AC4): `lesson_report.saved` for the teacher's or substitute's save,
//   `lesson_report.corrected` for the owner's or a branch manager's (with afterWindow and the
//   reason code); field names only, never texts. The parent message (#94) follows these events.
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import {
  exercise,
  lessonReport,
  syllabusLesson,
  type ClassSessionStatus,
  type Tx,
} from "@/db";
import type { LessonCoverage } from "@/db/schema";
import { toLocal } from "@/features/classes/plan";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { writeAudit, type AuditRequest } from "@/lib/audit";
import { enqueueMessage } from "@/lib/messaging/queue/enqueue";
import type { JobSender } from "@/lib/messaging/queue/jobs";
import { getTenantSettings } from "@/lib/settings";
import { fail, ok, type ErrorCode, type Result } from "@/lib/errors";
import { formatDate as formatDay, formatDateTime } from "@/lib/format/date";
import {
  authorize,
  can,
  ForbiddenError,
  type PermissionContext,
} from "@/lib/permissions/map";
import {
  carryOverMissing,
  changedFields,
  exerciseDrafts,
  exercisesChanged,
  firstDueBefore,
  planExercises,
  fromStored,
  prefillForm,
  readCarryOver,
  saveLessonReportSchema,
  storedFromRow,
  toStored,
  type CarryOver,
  type ExerciseDraft,
  type LessonReportForm,
  type StoredExercise,
} from "./form";

export type LocalMoment = { date: string; time: string };

function localMoment(ms: number, timeZone: string): LocalMoment {
  const [date = "", time = ""] = formatDateTime(new Date(ms), timeZone).split(
    " ",
  );
  return { date, time };
}

/** Why the report is read-only for this user, or null when they may save. */
export type LessonReportReadOnlyReason =
  | "role"
  | "replaced"
  | "cancelled"
  | "not_taught"
  | "closed";

export type LessonReportView = {
  session: {
    id: string;
    classId: string;
    classCode: string;
    className: string;
    branchId: string;
    date: string;
    weekday: number;
    startTime: string;
    endTime: string;
    status: ClassSessionStatus;
    kind: "teacher" | "substitute" | "replaced" | "staff";
  };
  /** The report's lesson (a saved report's, else the session's); null without one (AC5). */
  lesson: { id: string; sequenceNo: number; title: string } | null;
  form: LessonReportForm;
  /** Exercises (#93): stored ones ticked, the lesson's planned ones ticked on a new report. */
  exercises: ExerciseDraft[];
  /** The session's local day (`yyyy-mm-dd`): no exercise is due before it (#93 AC3). */
  sessionDay: string;
  /** The next session's local day (#93 AC2 default), or null when there is none. */
  defaultDueDate: string | null;
  /** The stored report's version; null when none is saved yet. */
  version: number | null;
  savedAt: LocalMoment | null;
  /** What the previous session left of this lesson or another (new reports only). */
  carriedOver: (CarryOver & { sameLesson: boolean }) | null;
  window: { closed: boolean; lastEditAt: LocalMoment | null };
  canSave: boolean;
  readOnlyReason: LessonReportReadOnlyReason | null;
  /** The owner or a branch manager after the teacher's window: a save needs a reason code. */
  correctionNeedsReason: boolean;
  /**
   * The "Viết tóm tắt" button may be shown (#138, ADR 0031 §2): feature flag on, the center's setting on, a provider
   * exists, the caller may save, and is the session's teacher or substitute. False unless the caller says the flag and
   * a provider are there; the route checks everything again.
   */
  canSummarize: boolean;
};

/** What the caller knows about the AI lesson summary outside the database (env flag, provider). */
export type LessonSummaryAvailability = { featureOn: boolean; providerAvailable: boolean };

export type SessionRow = {
  id: string;
  class_id: string;
  branch_id: string;
  starts_ms: number;
  ends_ms: number;
  status: ClassSessionStatus;
  teacher_id: string | null;
  substitute_teacher_id: string | null;
  syllabus_lesson_id: string | null;
  class_code: string;
  class_name: string;
  closes_ms: number | null;
  closed: boolean | null;
  may_write: boolean;
  me: string | null;
};

const entity = (id?: string) => ({
  entity: { type: "class_session" as const, id },
});

export async function loadSession(
  tx: Tx,
  ctx: PermissionContext,
  sessionId: string,
): Promise<SessionRow | null> {
  const [row] = (await tx.execute(sql`
    select s.id, s.class_id, s.branch_id, s.status, s.teacher_id, s.substitute_teacher_id, s.syllabus_lesson_id,
           (extract(epoch from s.starts_at) * 1000)::float8 as starts_ms,
           (extract(epoch from s.ends_at) * 1000)::float8 as ends_ms,
           c.code as class_code, c.name as class_name,
           (extract(epoch from w.closes_at) * 1000)::float8 as closes_ms,
           now() >= w.closes_at as closed,
           coalesce(app_can_write_lesson_report(s.id), false) as may_write,
           app_current_teacher_id() as me
      from class_session s
      join class c on c.tenant_id = s.tenant_id and c.id = s.class_id
      left join lateral app_attendance_window(s.starts_at) w on true
     where s.tenant_id = ${ctx.tenantId} and s.id = ${sessionId}::uuid`)) as unknown as SessionRow[];
  if (!row || !ctx.branchIds.includes(row.branch_id)) return null;
  return row;
}

export function kindFor(
  ctx: PermissionContext,
  s: SessionRow,
): LessonReportView["session"]["kind"] | null {
  if (ctx.role !== "teacher") return "staff";
  if (!s.me) return null;
  if (s.substitute_teacher_id === s.me) return "substitute";
  if (s.teacher_id === s.me)
    return s.substitute_teacher_id ? "replaced" : "teacher";
  return null;
}

const isManager = (ctx: PermissionContext) =>
  ctx.role === "owner" || ctx.role === "branch_manager";

type ReportRow = {
  id: string;
  syllabusLessonId: string | null;
  coverage: LessonCoverage;
  topic: string;
  coveredContent: unknown;
  carryOver: unknown;
  materials: unknown;
  teacherNote: string | null;
  aiAssisted: boolean;
  version: number;
  savedAt: Date;
};

const reportColumns = {
  id: lessonReport.id,
  syllabusLessonId: lessonReport.syllabusLessonId,
  coverage: lessonReport.coverage,
  topic: lessonReport.topic,
  coveredContent: lessonReport.coveredContent,
  carryOver: lessonReport.carryOver,
  materials: lessonReport.materials,
  teacherNote: lessonReport.teacherNote,
  aiAssisted: lessonReport.aiAssisted,
  version: lessonReport.version,
  savedAt: lessonReport.savedAt,
};

async function storedReport(
  tx: Tx,
  ctx: PermissionContext,
  sessionId: string,
  lock = false,
): Promise<ReportRow | null> {
  const q = tx
    .select(reportColumns)
    .from(lessonReport)
    .where(
      and(
        eq(lessonReport.tenantId, ctx.tenantId),
        eq(lessonReport.classSessionId, sessionId),
      ),
    );
  const [row] = lock ? await q.for("update") : await q;
  return row ?? null;
}

type PrefillRow = {
  syllabus_lesson_id: string | null;
  sequence_no: number | null;
  title: string | null;
  vocabulary: string | null;
  grammar: string | null;
  skills: string | null;
  materials: unknown;
  planned_exercises: unknown;
  carry_over_syllabus_lesson_id: string | null;
  carry_over: unknown;
};

async function prefill(tx: Tx, sessionId: string): Promise<PrefillRow | null> {
  const [row] = (await tx.execute(sql`
    select syllabus_lesson_id, sequence_no, title, vocabulary, grammar, skills, materials, planned_exercises,
           carry_over_syllabus_lesson_id, carry_over
      from app_lesson_report_prefill(${sessionId}::uuid)`)) as unknown as PrefillRow[];
  return row ?? null;
}

async function storedExercises(
  tx: Tx,
  ctx: PermissionContext,
  sessionId: string,
  lock = false,
): Promise<(StoredExercise & { sortOrder: number })[]> {
  const q = tx
    .select({
      id: exercise.id,
      title: exercise.title,
      instructions: exercise.instructions,
      link: exercise.link,
      dueDate: exercise.dueDate,
      sortOrder: exercise.sortOrder,
    })
    .from(exercise)
    .where(
      and(
        eq(exercise.tenantId, ctx.tenantId),
        eq(exercise.classSessionId, sessionId),
      ),
    )
    .orderBy(asc(exercise.sortOrder), asc(exercise.id));
  return lock ? await q.for("update") : await q;
}

/** The next session's local day (app_next_session_day, 0029), or null. */
async function nextSessionDay(
  tx: Tx,
  sessionId: string,
): Promise<string | null> {
  const [row] = (await tx.execute(
    sql`select app_next_session_day(${sessionId}::uuid)::text as day`,
  )) as unknown as { day: string | null }[];
  return row?.day ?? null;
}

/**
 * The lesson report of a session (AC1, AC3, AC5, AC6), or null when the caller may not see the
 * session (404). HR is refused (403, ForbiddenError).
 */
export async function getLessonReport(
  tx: Tx,
  ctx: PermissionContext,
  sessionId: string,
  summary: LessonSummaryAvailability = { featureOn: false, providerAvailable: false },
): Promise<LessonReportView | null> {
  authorize(ctx, "read", "lesson_reports", null, { ...entity(sessionId), ownRows: true });
  const s = await loadSession(tx, ctx, sessionId);
  if (!s) return null;
  const kind = kindFor(ctx, s);
  if (!kind) return null;
  authorize(ctx, "read", "lesson_reports", s.branch_id, { ...entity(s.id), ownRows: true });
  const timeZone = await tenantTimeZone(tx, ctx.tenantId);
  const stored = await storedReport(tx, ctx, s.id);

  let form: LessonReportForm;
  let lesson: LessonReportView["lesson"] = null;
  let carriedOver: LessonReportView["carriedOver"] = null;
  let planned: unknown = [];
  if (stored) {
    form = fromStored(stored);
    if (stored.syllabusLessonId) {
      const [l] = await tx
        .select({
          id: syllabusLesson.id,
          sequenceNo: syllabusLesson.sequenceNo,
          title: syllabusLesson.title,
          plannedExercises: syllabusLesson.plannedExercises,
        })
        .from(syllabusLesson)
        .where(
          and(
            eq(syllabusLesson.tenantId, ctx.tenantId),
            eq(syllabusLesson.id, stored.syllabusLessonId),
          ),
        );
      lesson = l
        ? { id: l.id, sequenceNo: l.sequenceNo, title: l.title }
        : null;
      planned = l?.plannedExercises ?? [];
    }
  } else {
    const p = await prefill(tx, s.id);
    const l = p?.syllabus_lesson_id
      ? {
          id: p.syllabus_lesson_id,
          title: p.title ?? "",
          vocabulary: p.vocabulary,
          grammar: p.grammar,
          skills: p.skills,
          materials: p.materials,
        }
      : null;
    const carry = readCarryOver(p?.carry_over);
    form = prefillForm(
      l,
      carry
        ? { lessonId: p?.carry_over_syllabus_lesson_id ?? null, value: carry }
        : null,
    );
    lesson =
      l && p
        ? { id: l.id, sequenceNo: Number(p.sequence_no), title: l.title }
        : null;
    carriedOver = carry
      ? {
          ...carry,
          sameLesson: !!l && p?.carry_over_syllabus_lesson_id === l.id,
        }
      : null;
    planned = l ? p?.planned_exercises : [];
  }
  const defaultDueDate = await nextSessionDay(tx, s.id);
  const exercises = exerciseDrafts(
    stored ? await storedExercises(tx, ctx, s.id) : null,
    planned,
    defaultDueDate,
  );

  const closed = s.closed !== false;
  const writer = can(ctx, "write", "lesson_reports", s.branch_id);
  const readOnlyReason: LessonReportReadOnlyReason | null =
    s.status === "cancelled"
      ? "cancelled"
      : !writer
        ? "role"
        : kind === "replaced"
          ? "replaced"
          : !stored && s.status !== "taught"
            ? "not_taught"
            : !s.may_write
              ? "closed"
              : null;
  const canSummarize =
    summary.featureOn &&
    summary.providerAvailable &&
    readOnlyReason === null &&
    (kind === "teacher" || kind === "substitute") &&
    can(ctx, "write", "lesson_summary", s.branch_id) &&
    (await getTenantSettings(tx, ["lesson_summary.ai_enabled"]))["lesson_summary.ai_enabled"];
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
    },
    lesson,
    form,
    exercises: exercises.map(
      ({ id, title, instructions, link, dueDate, ticked }) => ({
        id,
        title,
        instructions,
        link,
        dueDate,
        ticked,
      }),
    ),
    sessionDay: start.date,
    defaultDueDate,
    version: stored?.version ?? null,
    savedAt: stored ? localMoment(stored.savedAt.getTime(), timeZone) : null,
    carriedOver,
    window: {
      closed,
      lastEditAt:
        s.closes_ms === null
          ? null
          : localMoment(s.closes_ms - 60_000, timeZone),
    },
    canSave: readOnlyReason === null,
    readOnlyReason,
    correctionNeedsReason: readOnlyReason === null && isManager(ctx) && closed,
    canSummarize,
  };
}

export type LessonReportSaved = {
  version: number;
  created: boolean;
  /** False for a save that changed nothing (nothing written). */
  changed: boolean;
};

export type LessonReportDeps = {
  tx: Tx;
  request?: AuditRequest;
  /** FEATURE_LESSON_SUMMARY (the save action passes it): a new AI mark needs it on (ADR 0031 §9). */
  lessonSummaryOn?: boolean;
  /** Tests only: where delivery jobs of the report messages go (defaults to pg-boss). */
  jobs?: JobSender;
};

type PgError = { code?: string; message?: string };
const pgError = (e: unknown): PgError => {
  const err = e as PgError & { cause?: PgError };
  return err.cause ?? err;
};

function fieldErrors(
  issues: { path: PropertyKey[]; message: string }[],
): Record<string, ErrorCode> {
  const out: Record<string, ErrorCode> = {};
  for (const issue of issues) {
    const key = issue.path.length ? issue.path.map(String).join(".") : "form";
    if (out[key]) continue;
    out[key] = (
      /^[a-z_]+\.[a-z_]+$/.test(issue.message)
        ? issue.message
        : "validation.invalid"
    ) as ErrorCode;
  }
  return out;
}

/**
 * What the AI mark of a save is (ADR 0031 §9, first match wins): an empty note is never marked; a stored mark stays
 * whatever the form sends; otherwise the form's claim. `isNew` is a claim that needs the permission and flag check.
 */
export function markFor(
  stored: boolean,
  note: string | null,
  claimed: boolean,
): { value: boolean; isNew: boolean } {
  if (!note || note.trim() === "") return { value: false, isNew: false };
  if (stored) return { value: true, isNew: false };
  return { value: claimed, isNew: claimed };
}

/** Saves a session's lesson report (AC2-AC5) with its audit entry, in one savepoint. */
export async function saveLessonReport(
  deps: LessonReportDeps,
  ctx: PermissionContext,
  raw: unknown,
): Promise<Result<LessonReportSaved>> {
  authorize(ctx, "write", "lesson_reports", null, { ...entity(), ownRows: true });
  const parsed = saveLessonReportSchema.safeParse(raw);
  if (!parsed.success)
    return fail("validation.invalid", {
      fields: fieldErrors(parsed.error.issues),
    });
  const input = parsed.data;
  const sessionId = input.sessionId.toLowerCase();
  const { tx } = deps;

  const s = await loadSession(tx, ctx, sessionId);
  if (!s) return fail("not_found");
  const kind = kindFor(ctx, s);
  if (!kind) return fail("not_found");
  authorize(ctx, "write", "lesson_reports", s.branch_id, { ...entity(s.id), ownRows: true });
  // The class teacher of a covered session reads its report but does not write it (row 40).
  if (kind === "replaced") {
    throw new ForbiddenError({
      ctx,
      action: "write",
      resource: "lesson_reports",
      branchId: s.branch_id,
      reason: "own",
      entity: entity(s.id).entity,
    });
  }
  if (s.status === "cancelled") return fail("lesson_report.session_cancelled");
  // The teacher's window (app_can_write_lesson_report, as the policies decide it).
  if (!s.may_write) return fail("lesson_report.closed");

  const next = toStored(input);
  if (carryOverMissing(next))
    return fail("lesson_report.carry_over_required", {
      fields: { notCovered: "validation.required" },
    });
  // #93 AC3: no exercise is due before the session's local day (exercise_guard checks the same).
  const sessionDay = toLocal(
    new Date(s.starts_ms),
    await tenantTimeZone(tx, ctx.tenantId),
  ).date;
  const early = firstDueBefore(input.exercises, sessionDay);
  if (early >= 0) {
    return fail("lesson_report.due_before_session", {
      fields: {
        [`exercises.${early}.dueDate`]: "lesson_report.due_before_session",
      },
      meta: { date: formatDay(sessionDay) },
    });
  }

  // Lock the stored report first (lock order, 0027), which also serves the version check.
  const before = await storedReport(tx, ctx, s.id, true);
  if ((before?.version ?? null) !== input.version)
    return fail("conflict.stale");
  if (!before && s.status !== "taught")
    return fail("lesson_report.attendance_first");
  // A new report covers the session's lesson; the form must have shown that one.
  const lessonId = before ? before.syllabusLessonId : s.syllabus_lesson_id;
  if (!before && (input.syllabusLessonId?.toLowerCase() ?? null) !== lessonId)
    return fail("conflict.stale");

  // The AI mark (ADR 0031 §9), decided from the locked report before the changes are compared: accepting a
  // draft equal to the stored note is still a change.
  const marked = markFor(before?.aiAssisted ?? false, next.teacherNote, input.aiAssisted);
  if (marked.isNew) {
    authorize(ctx, "write", "lesson_summary", s.branch_id, { ...entity(s.id), ownRows: true });
    if (kind !== "teacher" && kind !== "substitute")
      throw new ForbiddenError({
        ctx,
        action: "write",
        resource: "lesson_summary",
        branchId: s.branch_id,
        reason: "own",
        entity: entity(s.id).entity,
      });
    if (!deps.lessonSummaryOn) return fail("lesson_summary.off");
  }
  next.aiAssisted = marked.value;

  const afterWindow = s.closed !== false;
  const manager = isManager(ctx);
  const reasonCode = input.reasonCode ?? null;
  // Exercises are the report's children: locked after it (lock order), compared with the form's.
  const exPlan = planExercises(
    before ? await storedExercises(tx, ctx, s.id, true) : [],
    input.exercises,
  );
  if (exPlan.unknownIds) return fail("conflict.stale");
  const fields = changedFields(
    before
      ? { ...storedFromRow(before), syllabusLessonId: before.syllabusLessonId }
      : null,
    { ...next, syllabusLessonId: lessonId },
  );
  if (exercisesChanged(exPlan)) fields.push("exercises");
  if (before && fields.length === 0)
    return ok({ version: before.version, created: false, changed: false });
  if (manager && afterWindow && !reasonCode)
    return fail("lesson_report.reason_required");

  let saved: { id: string; version: number };
  try {
    saved = await tx.transaction(async (sp) => {
      const values = {
        coverage: next.coverage,
        topic: next.topic,
        coveredContent: next.coveredContent,
        carryOver: next.carryOver,
        materials: next.materials,
        teacherNote: next.teacherNote,
        aiAssisted: next.aiAssisted,
      };
      let row: { id: string; version: number } | undefined;
      if (before) {
        [row] = await sp
          .update(lessonReport)
          .set({ ...values, version: sql`${lessonReport.version} + 1` })
          .where(
            and(
              eq(lessonReport.tenantId, ctx.tenantId),
              eq(lessonReport.id, before.id),
              eq(lessonReport.version, before.version),
            ),
          )
          .returning({ id: lessonReport.id, version: lessonReport.version });
        if (!row) throw new StaleWrite();
      } else {
        [row] = await sp
          .insert(lessonReport)
          .values({
            tenantId: ctx.tenantId,
            branchId: s.branch_id,
            classSessionId: s.id,
            classId: s.class_id,
            syllabusLessonId: lessonId,
            ...values,
          })
          .returning({ id: lessonReport.id, version: lessonReport.version });
      }
      const reportId = row!.id;
      if (exPlan.deletes.length > 0) {
        const gone = await sp
          .delete(exercise)
          .where(
            and(
              eq(exercise.tenantId, ctx.tenantId),
              eq(exercise.lessonReportId, reportId),
              inArray(exercise.id, exPlan.deletes),
            ),
          )
          .returning({ id: exercise.id });
        if (gone.length !== exPlan.deletes.length) throw new StaleWrite();
      }
      for (const e of exPlan.updates) {
        const done = await sp
          .update(exercise)
          .set({
            sortOrder: e.sortOrder,
            title: e.title,
            instructions: e.instructions,
            link: e.link,
            dueDate: e.dueDate,
            version: sql`${exercise.version} + 1`,
          })
          .where(
            and(
              eq(exercise.tenantId, ctx.tenantId),
              eq(exercise.lessonReportId, reportId),
              eq(exercise.id, e.id),
            ),
          )
          .returning({ id: exercise.id });
        if (done.length !== 1) throw new StaleWrite();
      }
      if (exPlan.inserts.length > 0) {
        await sp.insert(exercise).values(
          exPlan.inserts.map((e) => ({
            tenantId: ctx.tenantId,
            branchId: s.branch_id,
            lessonReportId: reportId,
            classSessionId: s.id,
            sortOrder: e.sortOrder,
            title: e.title,
            instructions: e.instructions,
            link: e.link,
            dueDate: e.dueDate,
          })),
        );
      }
      const common = {
        classId: s.class_id,
        syllabusLessonId: lessonId,
        coverage: next.coverage,
        created: !before,
        fields,
      };
      await writeAudit(sp, {
        ...(manager
          ? {
              action: "lesson_report.corrected" as const,
              metadata: {
                ...common,
                previousCoverage: before?.coverage ?? null,
                afterWindow,
                ...(reasonCode ? { reasonCode } : {}),
              },
            }
          : { action: "lesson_report.saved" as const, metadata: common }),
        entityType: "lesson_report",
        entityId: row!.id,
        branchId: s.branch_id,
        request: deps.request,
      });
      // Lesson report message (#94, ADR 0011 §3d): one request per student of the session's
      // roster (absent students included; trial places left out, defaults row 420), on every save. The unique key (report, student, type,
      // recipient) makes a repeat or a correction a no-op; a message already cancelled or sent
      // stays as it is. The worker re-checks the roster, consent and quiet hours.
      const roster = (await sp.execute(
        sql`select student_id from app_session_roster(${s.id}::uuid) where tag <> 'trial'`,
      )) as unknown as { student_id: string }[];
      for (const { student_id: studentId } of roster) {
        try {
          await enqueueMessage(
            sp,
            { ...ctx, branchIds: [...ctx.branchIds] },
            {
              type: "lesson_report_ready",
              branchId: s.branch_id,
              studentId,
              recipient: { kind: "student" },
              relatedId: reportId,
            },
            deps.jobs,
          );
        } catch (err) {
          // Not a lesson report refusal: keep the queue's own error out of the mapping below
          // (42501 there would read "window closed").
          throw new EnqueueFailure(err);
        }
      }
      return row!;
    });
  } catch (e) {
    if (e instanceof EnqueueFailure) throw e.cause;
    if (e instanceof StaleWrite) {
      // Row security hides the row from a teacher whose window closed meanwhile.
      const [w] = (await tx.execute(
        sql`select coalesce(app_can_write_lesson_report(${s.id}::uuid), false) as may_write`,
      )) as unknown as { may_write: boolean }[];
      return fail(w?.may_write ? "conflict.stale" : "lesson_report.closed");
    }
    const c = pgError(e);
    // The teacher's window closed between the check and the write (policies).
    if (c.code === "42501") return fail("lesson_report.closed");
    // Another save created the report meanwhile.
    if (c.code === "23505") return fail("conflict.stale");
    if (c.code === "23514") {
      // exercise_guard: the session moved later meanwhile.
      if (/cannot be due before its session/.test(c.message ?? ""))
        return fail("lesson_report.due_before_session", {
          meta: { date: formatDay(sessionDay) },
        });
      // lesson_report_guard: the session is not taught (or was cancelled) meanwhile.
      if (/attendance first|cancelled session/.test(c.message ?? ""))
        return fail("lesson_report.attendance_first");
    }
    throw e;
  }
  return ok({ version: saved.version, created: !before, changed: true });
}

class StaleWrite extends Error {
  constructor() {
    super("lesson report: the stored report changed during the save");
    this.name = "StaleWrite";
  }
}

/** An error of the message enqueue, carried past the refusal mapping so it is rethrown unmapped. */
class EnqueueFailure extends Error {
  constructor(readonly cause: unknown) {
    super("lesson report: the report message could not be filed");
    this.name = "EnqueueFailure";
  }
}
