// What a class save does to the class's sessions (issue #37), and the hook for session
// generation (issue #38). The class service calls `deps.sessions ?? classSessionHooks`:
//
// - `regenerate` runs after a class is created, and after its start date or weekly pattern
//   changed while no session is taught (#38 AC1-AC3, AC7: generate, or replace the future
//   untaught sessions, and set planned_end_date). It is a no-op until #38: the class then has
//   no sessions and its planned end date stays empty (#37 AC4).
//   #38's implementation must lock the class's sessions (SELECT ... FOR UPDATE) and change or
//   delete only rows with status <> 'taught': a teacher can mark a session taught between
//   updateClass's taught-session count and this call, and that session must survive.
// - `carryTeacherAndRoom` runs after the class teacher or room changed (#37 AC5): future
//   scheduled sessions that still had the class's old teacher (or room) take the new one.
//   Taught, cancelled and moved sessions keep theirs (a moved session may have its own room).
//
// Both run inside the class save's transaction, after the class row is locked and updated, so
// #38 can rely on `class` and `class_pattern` being final. Same writers as the class
// (app_can_plan_schedule(); taught sessions are never touched here, so sales may run it).
import { and, eq, gte, sql } from "drizzle-orm";
import { classSession, type Tx } from "@/db";
import type { PermissionContext } from "@/lib/permissions/map";

export type RegenerateReason = "created" | "schedule_changed";

export type ClassSessionHooks = {
  /** Generates (or regenerates) the class's untaught sessions. #38 implements it. */
  regenerate(tx: Tx, ctx: PermissionContext, input: { classId: string; reason: RegenerateReason }): Promise<void>;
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

export const classSessionHooks: ClassSessionHooks = {
  // #38: generate sessions here (lock taken by the caller; see architecture.md §4).
  async regenerate() {},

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
