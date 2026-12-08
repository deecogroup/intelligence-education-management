// What a class save does to the class's sessions (issue #37), and the hook for session
// generation (issue #38). The class service calls `deps.sessions ?? classSessionHooks`:
//
// - `regenerate` runs after a class is created, and after its start date or weekly pattern
//   changed while no session is taught (#38 AC1-AC3, AC7: generate, or replace the untaught
//   sessions, and set planned_end_date). It locks the class's sessions (SELECT ... FOR UPDATE)
//   and deletes only rows with status <> 'taught': a teacher can mark a session taught between
//   updateClass's taught-session count and this call, and that session must survive.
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
// are; every other session (scheduled, moved or cancelled) belongs to the old plan and is
// deleted; the sessions still missing are planned after the last taught one (./plan.ts) with the
// class's teacher and room. planned_end_date becomes the local date of the last session.
import { and, asc, eq, inArray, isNull, ne, or, gte, sql } from "drizzle-orm";
import { classPattern, classSession, course, holiday, schoolClass, type Tx } from "@/db";
import { writeAudit, type AuditRequest } from "@/lib/audit";
import { authorize, type PermissionContext } from "@/lib/permissions/map";
import { planSessions, toLocal, type CourseLength } from "./plan";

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

export type RegenerateResult = {
  created: number;
  removed: number;
  kept: number;
  closedDaysSkipped: number;
  plannedEndDate: string | null;
};

export const classSessionHooks: ClassSessionHooks = {
  async regenerate(tx, ctx, { classId, request }) {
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
      })
      .from(schoolClass)
      .where(and(eq(schoolClass.tenantId, ctx.tenantId), eq(schoolClass.id, classId)))
      .for("update");
    // FOR UPDATE reads only rows the user may change (RLS): planners of the class's branch.
    if (!c) throw new Error("regenerate: class not found");
    authorize(ctx, "write", "classes", c.branchId, { entity: { type: "class", id: c.id } });

    const [crs] = await tx
      .select({ billingUnit: course.billingUnit, sessionCount: course.sessionCount, monthCount: course.monthCount })
      .from(course)
      .where(and(eq(course.tenantId, ctx.tenantId), eq(course.id, c.courseId)));
    if (!crs) throw new Error("regenerate: course not found");
    const length: CourseLength =
      crs.billingUnit === "months" ? { unit: "months", months: crs.monthCount ?? 0 } : { unit: "sessions", count: crs.sessionCount ?? 0 };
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
    const taught = existing.filter((s) => s.status === "taught");
    const replaced = existing.filter((s) => s.status !== "taught").map((s) => s.id);
    const lastTaught = taught.at(-1);

    const closures = await tx
      .select({ branchId: holiday.branchId, startDate: holiday.startDate, endDate: holiday.endDate })
      .from(holiday)
      .where(
        and(
          eq(holiday.tenantId, ctx.tenantId),
          or(isNull(holiday.branchId), eq(holiday.branchId, c.branchId)),
          gte(holiday.endDate, c.startDate),
        ),
      );
    const plan = planSessions({
      startDate: c.startDate,
      slots,
      length,
      branchId: c.branchId,
      closures,
      kept: lastTaught
        ? { count: taught.length, lastSequenceNo: Math.max(...taught.map((s) => s.sequenceNo)), lastStartsAt: lastTaught.startsAt }
        : null,
    });

    let removed = 0;
    if (replaced.length > 0) {
      // Locked above; `status <> 'taught'` again so a taught session can never be deleted here.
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
    const lastPlanned = plan.sessions.at(-1)?.date ?? null;
    const plannedEndDate = lastPlanned ?? (lastTaught ? toLocal(lastTaught.startsAt, timeZone).date : null);
    // A derived date, not an edit: the class version stays, so an open form is not made stale.
    await tx
      .update(schoolClass)
      .set({ plannedEndDate })
      .where(and(eq(schoolClass.tenantId, ctx.tenantId), eq(schoolClass.id, c.id)));

    const result: RegenerateResult = {
      created: plan.sessions.length,
      removed,
      kept: taught.length,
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
