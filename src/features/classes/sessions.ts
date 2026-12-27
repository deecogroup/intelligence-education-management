// What a class save does to the class's sessions (issue #37), and the hook for session
// generation (issue #38). The class service calls `deps.sessions ?? classSessionHooks`:
//
// - `regenerate` runs after a class is created, and after its start date or weekly pattern
//   changed while no session is taught (#38 AC1-AC3, AC7: generate, or replace the untaught
//   sessions, and set planned_end_date). It locks the class's sessions (SELECT ... FOR UPDATE)
//   and never deletes a taught session or one with attendance (attendance_session_fk does not
//   cascade, and attendance_guard accepts attendance on scheduled and moved sessions). A teacher
//   can mark a session taught (or take attendance) between updateClass's check and this call:
//   then a schedule change is refused with ScheduleLockedError, which updateClass answers as
//   `classes.schedule_locked` after rolling its savepoint back.
// - `carryTeacherAndRoom` runs after the class teacher or room changed (#37 AC5): future
//   scheduled sessions that still had the class's old teacher (or room) take the new one.
//   Taught, cancelled and moved sessions keep theirs (a moved session may have its own room).
//
// Both run inside the class save's transaction, after the class row is locked and updated, so
// #38 can rely on `class` and `class_pattern` being final. Same writers as the class
// (app_can_plan_schedule(); taught sessions are never touched here, so sales may run it).
//
// Regeneration (#38, defaults rows 20, 28 and 87): the class row and all its sessions are locked
// (FOR UPDATE), so two runs for one class wait for each other and never double the sessions (the
// unique key on class and start instant is the backstop). Taught sessions stay exactly as they
// are, and so do sessions with attendance; every other session (scheduled, moved or cancelled)
// belongs to the old plan and is deleted; the sessions still missing are planned after the last
// kept one (./plan.ts), numbered with the numbers 1 .. N the kept ones leave free, with the
// class's teacher and room.
// planned_end_date becomes the local date of the last session.
import { and, asc, eq, inArray, isNull, ne, or, gte, sql } from "drizzle-orm";
import { attendance, classPattern, classSession, course, holiday, schoolClass, tenant, type Tx } from "@/db";
import { writeAudit, type AuditRequest } from "@/lib/audit";
import { authorize, type PermissionContext } from "@/lib/permissions/map";
import type { ProposedSession } from "@/features/clashes/types";
import { relinkClassLessons } from "./lessons";
import { sortSlots, type Slot } from "./pattern";
import { planSessions, toLocal, type CourseLength, type KeptSessions, type PlanSlot, type SessionPlan } from "./plan";

export type RegenerateReason = "created" | "schedule_changed";

export type ClassSessionHooks = {
  /** Generates (or regenerates) the class's untaught sessions and its planned end date (#38). */
  regenerate(tx: Tx, ctx: PermissionContext, input: { classId: string; reason: RegenerateReason; request?: AuditRequest }): Promise<RegenerateResult>;
  /** Moves future scheduled sessions from the old class teacher / room to the new one. */
  carryTeacherAndRoom(
    tx: Tx,
    ctx: PermissionContext,
    input: {
      classId: string;
      teacher?: { from: string | null; to: string | null };
      room?: { from: string | null; to: string | null };
      /** Sessions starting at or after this instant change (now). */
      from: Date;
    },
  ): Promise<{ changed: number }>;
};

/** Taught sessions of a class (as far as the caller can read them: planners read the whole branch). */
export async function taughtSessionCount(tx: Tx, ctx: PermissionContext, classId: string): Promise<number> {
  const [row] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(classSession)
    .where(and(eq(classSession.tenantId, ctx.tenantId), eq(classSession.classId, classId), eq(classSession.status, "taught")));
  return row?.n ?? 0;
}

/**
 * Sessions that lock the class's start date and pattern (#38 AC7, defaults row 87): taught ones
 * and those with any attendance. Planners read every attendance row of their branch (row 42).
 */
export async function scheduleLockingSessionCount(tx: Tx, ctx: PermissionContext, classId: string): Promise<number> {
  const [row] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(classSession)
    .where(
      and(
        eq(classSession.tenantId, ctx.tenantId),
        eq(classSession.classId, classId),
        or(
          eq(classSession.status, "taught"),
          sql`exists (select 1 from ${attendance} a where a.tenant_id = ${classSession.tenantId} and a.class_session_id = ${classSession.id})`,
        ),
      ),
    );
  return row?.n ?? 0;
}

/** A schedule change found taught sessions or attendance after all (a concurrent write). */
export class ScheduleLockedError extends Error {
  constructor(readonly classId: string) {
    super("regenerate: the class has taught sessions or attendance; its schedule is locked");
    this.name = "ScheduleLockedError";
  }
}

export type RegenerateResult = {
  created: number;
  removed: number;
  kept: number;
  closedDaysSkipped: number;
  plannedEndDate: string | null;
};

/**
 * The plan of a class's sessions, as `regenerate` writes it and `planClassSessions` previews it
 * (one function, so a preview never differs from the save): the course's length, the closed days
 * of the center and the branch, the pattern, and the sessions that stay (`kept`).
 */
async function buildPlan(
  tx: Tx,
  ctx: PermissionContext,
  input: {
    branchId: string;
    courseId: string;
    startDate: string;
    slots: PlanSlot[];
    kept: KeptSessions | null;
    /** Lessons held before the class was imported (#177): sessions 1..n are taken as held. */
    priorSessionCount?: number;
    /** First day planned for such a class; the walk starts at max(start date, this). */
    sessionsFrom?: string | null;
  },
): Promise<SessionPlan> {
  const [crs] = await tx
    .select({ billingUnit: course.billingUnit, sessionCount: course.sessionCount, monthCount: course.monthCount })
    .from(course)
    .where(and(eq(course.tenantId, ctx.tenantId), eq(course.id, input.courseId)));
  if (!crs) throw new Error("regenerate: course not found");
  const length: CourseLength =
    crs.billingUnit === "months" ? { unit: "months", months: crs.monthCount ?? 0 } : { unit: "sessions", count: crs.sessionCount ?? 0 };
  const closures = await tx
    .select({ branchId: holiday.branchId, startDate: holiday.startDate, endDate: holiday.endDate })
    .from(holiday)
    .where(
      and(
        eq(holiday.tenantId, ctx.tenantId),
        or(isNull(holiday.branchId), eq(holiday.branchId, input.branchId)),
        gte(holiday.endDate, input.startDate),
      ),
    );
  // Prior lessons count as kept sessions 1..n (taught before the import), so numbering and the number
  // of sessions still missing continue after them; real kept sessions follow in their own numbers.
  const prior = input.priorSessionCount ?? 0;
  const kept: KeptSessions | null =
    prior > 0
      ? {
          count: prior + (input.kept?.count ?? 0),
          lastStartsAt: input.kept?.lastStartsAt ?? new Date(0),
          sequenceNos: [...Array.from({ length: prior }, (_, i) => i + 1), ...(input.kept ? (input.kept.sequenceNos ?? Array.from({ length: input.kept.count }, (_, i) => i + 1)) : [])],
        }
      : input.kept;
  return planSessions({ startDate: input.startDate, slots: input.slots, length, branchId: input.branchId, closures, kept, from: input.sessionsFrom ?? null });
}

/**
 * The sessions a class would get, without writing anything (issue #100): what `regenerate` creates
 * for the same class, start date and pattern, as proposed sessions for the clash check, keyed by
 * sequence number, with the class's teacher and room. An existing class (`classId`) keeps its
 * taught sessions and those with attendance, as regeneration does.
 */
export async function planClassSessions(
  tx: Tx,
  ctx: PermissionContext,
  input: {
    classId?: string;
    branchId: string;
    courseId: string;
    startDate: string;
    slots: Slot[];
    teacherId: string | null;
    roomId: string | null;
    /** A class being imported while running (#177); an existing class keeps its own values. */
    priorSessionCount?: number;
    sessionsFrom?: string | null;
  },
): Promise<{ sessions: ProposedSession[]; plannedEndDate: string | null }> {
  const [t] = await tx.select({ tz: tenant.timeZone }).from(tenant).where(eq(tenant.id, ctx.tenantId));
  const timeZone = t?.tz ?? "Asia/Ho_Chi_Minh";
  let kept: KeptSessions | null = null;
  let lastKeptStartsAt: Date | null = null;
  let priorSessionCount = input.priorSessionCount ?? 0;
  let sessionsFrom = input.sessionsFrom ?? null;
  if (input.classId) {
    const [own] = await tx
      .select({ prior: schoolClass.priorSessionCount, from: schoolClass.sessionsFrom })
      .from(schoolClass)
      .where(and(eq(schoolClass.tenantId, ctx.tenantId), eq(schoolClass.id, input.classId)));
    if (own) {
      priorSessionCount = own.prior;
      sessionsFrom = own.from;
    }
    const existing = await tx
      .select({
        id: classSession.id,
        status: classSession.status,
        sequenceNo: classSession.sequenceNo,
        startsAt: classSession.startsAt,
        withAttendance: sql<boolean>`exists (select 1 from ${attendance} a where a.tenant_id = ${classSession.tenantId} and a.class_session_id = ${classSession.id})`,
      })
      .from(classSession)
      .where(and(eq(classSession.tenantId, ctx.tenantId), eq(classSession.classId, input.classId)))
      .orderBy(asc(classSession.startsAt));
    const keptRows = existing.filter((s) => s.status === "taught" || s.withAttendance);
    const last = keptRows.at(-1);
    if (last) {
      kept = { count: keptRows.length, lastStartsAt: last.startsAt, sequenceNos: keptRows.map((s) => s.sequenceNo) };
      lastKeptStartsAt = last.startsAt;
    }
  }
  const plan = await buildPlan(tx, ctx, {
    branchId: input.branchId,
    courseId: input.courseId,
    startDate: input.startDate,
    slots: sortSlots(input.slots).map((s) => ({ ...s, timeZone })),
    kept,
    priorSessionCount,
    sessionsFrom,
  });
  const lastPlanned = plan.sessions.at(-1)?.date ?? null;
  return {
    sessions: plan.sessions.map((s) => ({ key: String(s.sequenceNo), startsAt: s.startsAt, endsAt: s.endsAt, teacherId: input.teacherId, roomId: input.roomId })),
    plannedEndDate: lastPlanned ?? (lastKeptStartsAt ? toLocal(lastKeptStartsAt, timeZone).date : null),
  };
}

export const classSessionHooks: ClassSessionHooks = {
  async regenerate(tx, ctx, { classId, reason, request }) {
    authorize(ctx, "write", "classes", null, { entity: { type: "class", id: classId } });
    // Locked again here (the caller holds it already), so a direct call is safe too.
    const [c] = await tx
      .select({
        id: schoolClass.id,
        branchId: schoolClass.branchId,
        courseId: schoolClass.courseId,
        teacherId: schoolClass.teacherId,
        roomId: schoolClass.roomId,
        startDate: schoolClass.startDate,
        priorSessionCount: schoolClass.priorSessionCount,
        sessionsFrom: schoolClass.sessionsFrom,
      })
      .from(schoolClass)
      .where(and(eq(schoolClass.tenantId, ctx.tenantId), eq(schoolClass.id, classId)))
      .for("update");
    // FOR UPDATE reads only rows the user may change (RLS): planners of the class's branch.
    if (!c) throw new Error("regenerate: class not found");
    authorize(ctx, "write", "classes", c.branchId, { entity: { type: "class", id: c.id } });

    // A course without its length (course_check requires it) makes planSessions throw.
    const slots = await tx
      .select({ weekday: classPattern.weekday, startTime: classPattern.startTime, endTime: classPattern.endTime, timeZone: classPattern.timeZone })
      .from(classPattern)
      .where(and(eq(classPattern.tenantId, ctx.tenantId), eq(classPattern.classId, c.id)));
    if (slots.length === 0) throw new Error("regenerate: the class has no weekly pattern");
    const timeZone = slots[0].timeZone;

    const existing = await tx
      .select({ id: classSession.id, status: classSession.status, sequenceNo: classSession.sequenceNo, startsAt: classSession.startsAt })
      .from(classSession)
      .where(and(eq(classSession.tenantId, ctx.tenantId), eq(classSession.classId, c.id)))
      .orderBy(asc(classSession.startsAt))
      .for("update");
    // Read after the sessions are locked: a new attendance row needs a key-share lock on its
    // session (attendance_session_fk), so none can appear until this transaction ends.
    const withAttendance = new Set(
      existing.length === 0
        ? []
        : (
            await tx
              .selectDistinct({ id: attendance.classSessionId })
              .from(attendance)
              .where(and(eq(attendance.tenantId, ctx.tenantId), eq(attendance.classId, c.id)))
          ).map((r) => r.id),
    );
    const keep = (s: (typeof existing)[number]) => s.status === "taught" || withAttendance.has(s.id);
    const kept = existing.filter(keep);
    const replaced = existing.filter((s) => !keep(s)).map((s) => s.id);
    // updateClass refused already when it saw any; finding some now means a concurrent write,
    // and the new plan could not be numbered around them: refuse (classes.schedule_locked).
    if (reason === "schedule_changed" && kept.length > 0) throw new ScheduleLockedError(c.id);
    const lastKept = kept.at(-1);

    const plan = await buildPlan(tx, ctx, {
      branchId: c.branchId,
      courseId: c.courseId,
      startDate: c.startDate,
      slots,
      kept: lastKept ? { count: kept.length, lastStartsAt: lastKept.startsAt, sequenceNos: kept.map((s) => s.sequenceNo) } : null,
      priorSessionCount: c.priorSessionCount,
      sessionsFrom: c.sessionsFrom,
    });

    let removed = 0;
    if (replaced.length > 0) {
      // Locked above; `status <> 'taught'` again so a taught session can never be deleted here
      // (attendance rows cannot appear meanwhile, see above).
      const rows = await tx
        .delete(classSession)
        .where(and(eq(classSession.tenantId, ctx.tenantId), inArray(classSession.id, replaced), ne(classSession.status, "taught")))
        .returning({ id: classSession.id });
      removed = rows.length;
    }
    if (plan.sessions.length > 0) {
      await tx.insert(classSession).values(
        plan.sessions.map((s) => ({
          tenantId: ctx.tenantId,
          branchId: c.branchId,
          classId: c.id,
          sequenceNo: s.sequenceNo,
          startsAt: s.startsAt,
          endsAt: s.endsAt,
          teacherId: c.teacherId,
          roomId: c.roomId,
        })),
      );
    }
    // #99 AC1: the new sessions take the course's syllabus lessons in date order.
    await relinkClassLessons(tx, c.id);
    const lastPlanned = plan.sessions.at(-1)?.date ?? null;
    const plannedEndDate = lastPlanned ?? (lastKept ? toLocal(lastKept.startsAt, timeZone).date : null);
    // A derived date, not an edit: the class version stays, so an open form is not made stale.
    await tx
      .update(schoolClass)
      .set({ plannedEndDate })
      .where(and(eq(schoolClass.tenantId, ctx.tenantId), eq(schoolClass.id, c.id)));

    const result: RegenerateResult = {
      created: plan.sessions.length,
      removed,
      kept: kept.length,
      closedDaysSkipped: plan.closedDaysSkipped,
      plannedEndDate,
    };
    await writeAudit(tx, {
      action: "class.sessions_generated",
      entityType: "class",
      entityId: c.id,
      branchId: c.branchId,
      metadata: {
        created: result.created,
        removed: result.removed,
        kept: result.kept,
        closedDaysSkipped: result.closedDaysSkipped,
        ...(plan.sessions[0] ? { firstDate: plan.sessions[0].date } : {}),
        ...(plannedEndDate ? { plannedEndDate } : {}),
      },
      request,
    });
    return result;
  },

  async carryTeacherAndRoom(tx, ctx, { classId, teacher, room, from }) {
    let changed = 0;
    if (teacher && teacher.from !== teacher.to) {
      const rows = await tx
        .update(classSession)
        .set({
          teacherId: teacher.to,
          // The new class teacher no longer needs a substitute for a session they now teach.
          substituteTeacherId: teacher.to
            ? sql`case when ${classSession.substituteTeacherId} = ${teacher.to}::uuid then null else ${classSession.substituteTeacherId} end`
            : classSession.substituteTeacherId,
          version: sql`${classSession.version} + 1`,
        })
        .where(
          and(
            eq(classSession.tenantId, ctx.tenantId),
            eq(classSession.classId, classId),
            eq(classSession.status, "scheduled"),
            gte(classSession.startsAt, from),
            teacher.from === null ? sql`${classSession.teacherId} is null` : eq(classSession.teacherId, teacher.from),
          ),
        )
        .returning({ id: classSession.id });
      changed += rows.length;
    }
    if (room && room.from !== room.to) {
      const rows = await tx
        .update(classSession)
        .set({ roomId: room.to, version: sql`${classSession.version} + 1` })
        .where(
          and(
            eq(classSession.tenantId, ctx.tenantId),
            eq(classSession.classId, classId),
            eq(classSession.status, "scheduled"),
            gte(classSession.startsAt, from),
            room.from === null ? sql`${classSession.roomId} is null` : eq(classSession.roomId, room.from),
          ),
        )
        .returning({ id: classSession.id });
      changed += rows.length;
    }
    return { changed };
  },
};
