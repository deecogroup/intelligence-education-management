// Placement tests of leads (issue #165, slice D; migration 0147; architecture.md §4 "Migrated:
// placement tests (#165)"). Sales put a lead into a room at a time for a placement test; the room
// booking is slice C's (src/features/room-bookings/service.ts: clash, capacity and teacher checks);
// the result is slice B's (src/features/assessments/placement.ts, the only writer). This service owns
// the checks around them, the lead's stage and the audit entries. Rules:
// - Who (AC3): owner, branch managers and sales of the lead's branch book and cancel (permission map
//   `placement_tests` write). HR, accountants and teachers: 403, audited by the entry point. A lead,
//   test or room the caller cannot see is `not_found`.
// - A lead that is `enrolled` or `lost` cannot be booked (reopen it first, `placement_tests.lead_closed`).
// - Booking (AC1): a room booking with purpose placement_test for one person, clash-checked by C; an
//   enquiry lead moves to `placement_test` through app_lead_move when the center uses that stage
//   (`leads.placement_test_stage`, defaults rows 6, 357). Booking and test are one unit: a refusal
//   after the booking exists undoes it.
// - Cancel: refused while a result exists (`placement_tests.has_result`: remove the result first);
//   otherwise the booking is cancelled (the test stays as history). The stage does not change.
// - Result (AC2, AC3): see ../assessments/placement.ts. The audit entries are written here.
// - Audit entries carry ids, instants and field names only; never a score, level, comment or name.
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { SCHEDULE_NOTE_MAX } from "@/db/schema";
import { lead, placementTest, room, roomBooking, teacher, teacherBranch, type Tx } from "@/db";
import { removePlacementResult, savePlacementResult } from "@/features/assessments/placement";
import { canonicalDecimal } from "@/features/assessments/score";
import { createRoomBooking, cancelRoomBooking } from "@/features/room-bookings/service";
import { leadClosed } from "@/features/trials/rules";
import { writeAudit, type AuditRequest } from "@/lib/audit";
import { fail, ok, type Result } from "@/lib/errors";
import { authorize, can, ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { getTenantSetting } from "@/lib/settings/read";
import type { LeadStage } from "@/db/schema";
import type { LeadPlacementTest, MyPlacementTest, PlacementFormOptions, PlacementResultView, PlacementTestBooked, PlacementTestState } from "./types";

export type PlacementDeps = { tx: Tx; request?: AuditRequest; now?: () => Date };

export const bookPlacementTestSchema = z.strictObject({
  studentId: z.uuid(),
  roomId: z.uuid(),
  startsAt: z.iso.datetime({ offset: true }),
  endsAt: z.iso.datetime({ offset: true }),
  teacherId: z.uuid().nullish(),
  // Same bound as slice C's room booking note (trimmed first), so a long note fails here, on the note field, not inside the booking.
  note: z
    .string()
    .transform((v) => v.normalize("NFC").trim())
    .pipe(z.string().max(SCHEDULE_NOTE_MAX))
    .nullish(),
});
export type BookPlacementTestInput = z.input<typeof bookPlacementTestSchema>;

export const cancelPlacementTestSchema = z.strictObject({ placementTestId: z.uuid(), version: z.coerce.number().int().min(1) });

const leadEntity = (studentId?: string) => ({ entity: { type: "student" as const, id: studentId } });

type PgError = { code?: string; constraint_name?: string };
const pgError = (e: unknown): PgError => {
  const err = e as PgError & { cause?: PgError };
  return err.cause ?? err;
};

/** Thrown inside a savepoint to undo it and answer with `result`. */
class Undo extends Error {
  constructor(readonly result: { ok: false; error: import("@/lib/errors").AppError }) {
    super("placement_tests: undo");
    this.name = "Undo";
  }
}

/** Runs `fn` in a savepoint; a failed Result rolls the whole savepoint back (a booking made inside included). */
async function atomic<T>(tx: Tx, fn: (sp: Tx) => Promise<Result<T>>): Promise<Result<T>> {
  try {
    return await tx.transaction(async (sp) => {
      const r = await fn(sp);
      if (!r.ok) throw new Undo(r);
      return r;
    });
  } catch (e) {
    if (e instanceof Undo) return e.result;
    throw e;
  }
}

/** AC1: books a lead into a room for a placement test and moves an enquiry lead to the placement test stage. */
export async function bookPlacementTest(deps: PlacementDeps, ctx: PermissionContext, raw: unknown): Promise<Result<PlacementTestBooked>> {
  authorize(ctx, "write", "placement_tests", null, leadEntity());
  const parsed = bookPlacementTestSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid", { fields: Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0] ?? "form"), "validation.invalid" as const])) });
  const input = parsed.data;
  const { tx } = deps;
  const studentId = input.studentId.toLowerCase();
  const roomId = input.roomId.toLowerCase();

  const [row] = await tx
    .select({ stage: lead.stage, branchId: lead.branchId })
    .from(lead)
    .where(and(eq(lead.tenantId, ctx.tenantId), eq(lead.studentId, studentId)));
  if (!row) return fail("not_found");
  authorize(ctx, "write", "placement_tests", row.branchId, leadEntity(studentId));
  if (leadClosed(row.stage)) return fail("placement_tests.lead_closed");

  // The room as the caller sees it: a room of another branch is not a place for this lead's test.
  const [r] = await tx.select({ branchId: room.branchId }).from(room).where(and(eq(room.tenantId, ctx.tenantId), eq(room.id, roomId)));
  if (!r) return fail("not_found");
  if (r.branchId !== row.branchId) return fail("placement_tests.other_branch", { fields: { roomId: "placement_tests.other_branch" } });

  return atomic(tx, async (sp) => {
    const booked = await createRoomBooking(
      { tx: sp, request: deps.request },
      ctx,
      {
        branchId: row.branchId,
        roomId,
        startsAt: input.startsAt,
        endsAt: input.endsAt,
        purpose: "placement_test",
        peopleCount: 1,
        teacherId: input.teacherId ?? null,
        note: input.note || null,
      },
    );
    if (!booked.ok) return booked;

    let placementTestId: string;
    try {
      const [inserted] = await sp
        .insert(placementTest)
        .values({ tenantId: ctx.tenantId, branchId: row.branchId, studentId, roomBookingId: booked.data.id, createdBy: ctx.userId })
        .returning({ id: placementTest.id });
      placementTestId = inserted.id;
    } catch (e) {
      const c = pgError(e);
      if (c.code === "23514" && c.constraint_name === "placement_test_lead_branch") return fail("placement_tests.other_branch");
      if (c.code === "42501") throw new ForbiddenError({ ctx, action: "write", resource: "placement_tests", branchId: row.branchId, reason: "role", entity: { type: "student", id: studentId } });
      throw e;
    }

    // The lead, locked after the booking. Read again: the stage may have moved meanwhile.
    const [current] = await sp
      .select({ stage: lead.stage })
      .from(lead)
      .where(and(eq(lead.tenantId, ctx.tenantId), eq(lead.studentId, studentId)))
      .for("update");
    // Re-checked under the lock: a lead enrolled or lost meanwhile gets no new test (the savepoint undoes the booking).
    if (current && leadClosed(current.stage)) return fail("placement_tests.lead_closed");
    const fromStage: LeadStage = current?.stage ?? row.stage;
    let stage: LeadStage = fromStage;
    let stageMoved = false;
    if (fromStage === "enquiry" && (await getTenantSetting(sp, "leads.placement_test_stage"))) {
      const [moved] = (await sp.execute(
        sql`select app_lead_move(${studentId}::uuid, 'placement_test'::text, null::text, null::text) as id`,
      )) as unknown as { id: string }[];
      stage = "placement_test";
      stageMoved = true;
      await writeAudit(sp, {
        action: "lead.moved",
        entityType: "student",
        entityId: studentId,
        branchId: row.branchId,
        metadata: {
          eventId: moved.id,
          fromStage,
          toStage: "placement_test",
          lostReason: null,
          automatic: true,
          memoSet: false,
          followUpChanged: false,
          placementTestId,
        },
        request: deps.request,
      });
    }

    await writeAudit(sp, {
      action: "placement_test.booked",
      entityType: "placement_test",
      entityId: placementTestId,
      branchId: row.branchId,
      metadata: {
        studentId,
        roomBookingId: booked.data.id,
        roomId,
        teacherId: input.teacherId ?? null,
        startsAt: new Date(input.startsAt).toISOString(),
        endsAt: new Date(input.endsAt).toISOString(),
        fromStage,
        stageMoved,
      },
      request: deps.request,
    });
    return ok({ placementTestId, roomBookingId: booked.data.id, stage, stageMoved, warnings: booked.data.warnings });
  });
}

/** Cancels a placement test that has no result: its booking is cancelled, the test stays as history. The stage stays. */
export async function cancelPlacementTest(deps: PlacementDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ placementTestId: string }>> {
  authorize(ctx, "write", "placement_tests", null, leadEntity());
  const parsed = cancelPlacementTestSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const { tx } = deps;
  const id = parsed.data.placementTestId.toLowerCase();
  const [test] = await tx
    .select({
      studentId: placementTest.studentId,
      branchId: placementTest.branchId,
      roomBookingId: placementTest.roomBookingId,
      status: roomBooking.status,
      startsAt: roomBooking.startsAt,
      resultId: sql<string | null>`(select a.id::text from assessment a where a.tenant_id = ${placementTest.tenantId} and a.placement_test_id = ${placementTest.id})`,
    })
    .from(placementTest)
    .innerJoin(roomBooking, and(eq(roomBooking.tenantId, placementTest.tenantId), eq(roomBooking.id, placementTest.roomBookingId)))
    .where(and(eq(placementTest.tenantId, ctx.tenantId), eq(placementTest.id, id)));
  if (!test) return fail("not_found");
  authorize(ctx, "write", "placement_tests", test.branchId, leadEntity(test.studentId));
  if (test.status === "cancelled") return fail("placement_tests.cancelled");
  if (test.resultId) return fail("placement_tests.has_result");

  const result = await atomic(tx, async (sp) => {
    try {
      const cancelled = await cancelRoomBooking({ tx: sp, request: deps.request }, ctx, { id: test.roomBookingId, version: parsed.data.version });
      if (!cancelled.ok) return cancelled;
      return ok(null);
    } catch (e) {
      // A result was entered between the check above and the cancel (room_booking_placement_result).
      const c = pgError(e);
      if (c.code === "23514" && c.constraint_name === "room_booking_placement_result") return fail("placement_tests.has_result");
      throw e;
    }
  });
  if (!result.ok) return result;
  await writeAudit(tx, {
    action: "placement_test.cancelled",
    entityType: "placement_test",
    entityId: id,
    branchId: test.branchId,
    metadata: { studentId: test.studentId, roomBookingId: test.roomBookingId, startsAt: test.startsAt.toISOString() },
    request: deps.request,
  });
  return ok({ placementTestId: id });
}

/** AC2, AC3: enters or changes a result (slice B stores it) and writes the audit entry. */
export async function recordPlacementResult(deps: PlacementDeps, ctx: PermissionContext, raw: unknown) {
  const saved = await savePlacementResult({ tx: deps.tx }, ctx, raw);
  if (!saved.ok) return saved;
  const s = saved.data;
  // A repeated save that changed nothing writes nothing.
  if (s.created || s.fields.length > 0) {
    await writeAudit(deps.tx, {
      action: "placement_test.result_saved",
      entityType: "placement_test",
      entityId: s.placementTestId,
      branchId: s.branchId,
      metadata: { studentId: s.studentId, assessmentId: s.assessmentId, created: s.created, fields: s.fields },
      request: deps.request,
    });
  }
  return saved;
}

/** Removes a result (slice B) and writes the audit entry. */
export async function deletePlacementResult(deps: PlacementDeps, ctx: PermissionContext, raw: unknown) {
  const removed = await removePlacementResult({ tx: deps.tx }, ctx, raw);
  if (!removed.ok) return removed;
  const r = removed.data;
  await writeAudit(deps.tx, {
    action: "placement_test.result_removed",
    entityType: "placement_test",
    entityId: r.placementTestId,
    branchId: r.branchId,
    metadata: { studentId: r.studentId, assessmentId: r.assessmentId },
    request: deps.request,
  });
  return removed;
}

type ResultColumns = {
  assessmentId: string | null;
  resultVersion: number | null;
  assessedOn: string | null;
  score: string | null;
  maxScore: string | null;
  scale: string | null;
  level: string | null;
  comment: string | null;
  enteredBy: string | null;
};

function toResult(ctx: PermissionContext, r: ResultColumns): PlacementResultView | null {
  if (!r.assessmentId || r.resultVersion === null || !r.assessedOn) return null;
  return {
    assessmentId: r.assessmentId,
    version: r.resultVersion,
    assessedOn: r.assessedOn,
    score: canonicalDecimal(r.score),
    maxScore: canonicalDecimal(r.maxScore),
    scale: r.scale,
    level: r.level,
    comment: r.comment,
    mine: r.enteredBy === ctx.userId,
  };
}

const manager = (ctx: PermissionContext) => ctx.role === "owner" || ctx.role === "branch_manager";

/** Whether this user may enter or change the result of a test of `branchId` (the database decides the same). */
function mayEditResult(ctx: PermissionContext, branchId: string, result: PlacementResultView | null): boolean {
  if (!can(ctx, "write", "placement_results", branchId, { ownRows: true })) return false;
  return manager(ctx) || result === null || result.mine;
}

type TestRow = ResultColumns & {
  placementTestId: string;
  roomBookingId: string;
  bookingVersion: number;
  branchId: string;
  roomName: string | null;
  teacherName: string | null;
  startsMs: number;
  endsMs: number;
  status: "booked" | "cancelled";
};

/**
 * The lead profile's list: the student's placement tests, newest first, with the room, the teacher
 * and the result, in one statement. `[]` for roles that read no placement tests.
 */
export async function listLeadPlacementTests(tx: Tx, ctx: PermissionContext, studentId: string, now: Date = new Date()): Promise<LeadPlacementTest[]> {
  if (!can(ctx, "read", "placement_tests")) return [];
  const rows = (await tx.execute(sql`
    select pt.id::text as "placementTestId", b.id::text as "roomBookingId", b.version as "bookingVersion", pt.branch_id::text as "branchId",
           r.name as "roomName", t.full_name as "teacherName",
           (extract(epoch from b.starts_at) * 1000)::float8 as "startsMs", (extract(epoch from b.ends_at) * 1000)::float8 as "endsMs", b.status,
           a.id::text as "assessmentId", a.version as "resultVersion", a.assessed_on::text as "assessedOn", a.score::text as score,
           a.max_score::text as "maxScore", a.scale, a.level, a.teacher_comment as comment, a.entered_by::text as "enteredBy"
      from placement_test pt
      join room_booking b on b.tenant_id = pt.tenant_id and b.id = pt.room_booking_id
      left join room r on r.tenant_id = b.tenant_id and r.id = b.room_id
      left join teacher t on t.tenant_id = b.tenant_id and t.id = b.teacher_id
      left join assessment a on a.tenant_id = pt.tenant_id and a.placement_test_id = pt.id
     where pt.tenant_id = ${ctx.tenantId} and pt.student_id = ${studentId}::uuid
     order by b.starts_at desc, pt.id`)) as unknown as TestRow[];
  return rows.map((x) => {
    const result = toResult(ctx, x);
    const state: PlacementTestState = x.status === "cancelled" ? "cancelled" : result ? "done" : "booked";
    return {
      placementTestId: x.placementTestId,
      roomBookingId: x.roomBookingId,
      bookingVersion: x.bookingVersion,
      branchId: x.branchId,
      roomName: x.roomName,
      teacherName: x.teacherName,
      startsAt: new Date(x.startsMs).toISOString(),
      endsAt: new Date(x.endsMs).toISOString(),
      state,
      result,
      canCancel: state === "booked" && x.endsMs > now.getTime() && can(ctx, "write", "placement_tests", x.branchId),
      canEditResult: state !== "cancelled" && mayEditResult(ctx, x.branchId, result),
    };
  });
}

type MyRow = {
  placement_test_id: string;
  room_id: string;
  branch_id: string;
  starts_at: string | Date;
  ends_at: string | Date;
  status: "booked" | "cancelled";
  student_code: string;
  full_name: string;
  assessment_id: string | null;
};

/**
 * The signed-in teacher's own placement tests that start in [from, to) (at most 62 days), oldest first,
 * through app_teacher_placement_tests: the lead's code and name only. Any other role: 403.
 */
export async function listMyPlacementTests(tx: Tx, ctx: PermissionContext, input: { from: Date; to: Date }): Promise<MyPlacementTest[]> {
  authorize(ctx, "read", "placement_tests", null, { ...leadEntity(), ownRows: true });
  if (ctx.role !== "teacher") throw new ForbiddenError({ ctx, action: "read", resource: "placement_tests", branchId: null, reason: "role", entity: { type: "student" } });
  const rows = (await tx.execute(
    sql`select placement_test_id::text, room_id::text, branch_id::text, starts_at, ends_at, status, student_code, full_name, assessment_id::text
          from app_teacher_placement_tests(${input.from.toISOString()}::timestamptz, ${input.to.toISOString()}::timestamptz)`,
  )) as unknown as MyRow[];
  if (rows.length === 0) return [];
  const roomIds = [...new Set(rows.map((r) => r.room_id))];
  const names = new Map(
    (await tx.select({ id: room.id, name: room.name }).from(room).where(and(eq(room.tenantId, ctx.tenantId), inArray(room.id, roomIds)))).map((r) => [r.id, r.name]),
  );
  const resultIds = rows.map((r) => r.assessment_id).filter((x): x is string => x !== null);
  const results = new Map<string, PlacementResultView>();
  if (resultIds.length > 0) {
    const stored = (await tx.execute(sql`
      select a.id::text as "assessmentId", a.version as "resultVersion", a.assessed_on::text as "assessedOn", a.score::text as score,
             a.max_score::text as "maxScore", a.scale, a.level, a.teacher_comment as comment, a.entered_by::text as "enteredBy"
        from assessment a
       where a.tenant_id = ${ctx.tenantId} and a.id in (${sql.join(resultIds.map((id) => sql`${id}::uuid`), sql`, `)})`)) as unknown as ResultColumns[];
    for (const s of stored) {
      const v = toResult(ctx, s);
      if (v) results.set(v.assessmentId, v);
    }
  }
  return rows.map((r) => {
    const result = r.assessment_id ? (results.get(r.assessment_id) ?? null) : null;
    const state: PlacementTestState = r.status === "cancelled" ? "cancelled" : r.assessment_id ? "done" : "booked";
    return {
      placementTestId: r.placement_test_id,
      roomName: names.get(r.room_id) ?? null,
      startsAt: new Date(r.starts_at).toISOString(),
      endsAt: new Date(r.ends_at).toISOString(),
      state,
      studentCode: r.student_code,
      studentName: r.full_name,
      result,
      // The database lets the assigned teacher change only a result they entered themselves.
      canEditResult: state !== "cancelled" && mayEditResult(ctx, r.branch_id, result),
    };
  });
}

/** The booking dialog's choices for a lead's branch: active rooms and active teachers of the branch. */
export async function listPlacementFormOptions(tx: Tx, ctx: PermissionContext, branchId: string): Promise<PlacementFormOptions> {
  authorize(ctx, "write", "placement_tests", branchId, leadEntity());
  const rooms = await tx
    .select({ id: room.id, name: room.name, capacity: room.capacity })
    .from(room)
    .where(and(eq(room.tenantId, ctx.tenantId), eq(room.branchId, branchId), eq(room.isActive, true)))
    .orderBy(asc(room.name), asc(room.id));
  const teachers = await tx
    .select({ id: teacher.id, fullName: teacher.fullName })
    .from(teacher)
    .innerJoin(teacherBranch, and(eq(teacherBranch.tenantId, teacher.tenantId), eq(teacherBranch.teacherId, teacher.id)))
    .where(and(eq(teacher.tenantId, ctx.tenantId), eq(teacher.isActive, true), eq(teacherBranch.branchId, branchId)))
    .orderBy(asc(sql`lower(${teacher.fullName})`), asc(teacher.id));
  return { branchId, rooms, teachers };
}

