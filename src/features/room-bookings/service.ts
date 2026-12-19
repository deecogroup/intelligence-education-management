// Room bookings and the room calendar (issue #107, migration 0090; defaults rows 41, 217-221).
// Rules:
// - Owner, branch managers and sales book, move and cancel at their branches; HR and accountants
//   read their branches; a teacher reads only bookings they lead and their own sessions
//   (permission `room_bookings`, same as the room_booking policies).
// - A booking never overlaps a class session (not cancelled) or another booked booking in its room.
//   The refusal carries the clashing items, read back by `findRoomUse` before the write and again
//   after a 23P01 from a concurrent writer (the database raises no ids).
// - A booking is for 1 to 500 people, never more than the room holds (made, given another room or
//   a new count). A deactivated room takes no new booking. A teacher must be active and teach at
//   the branch; a teacher already busy is a warning, not a refusal (row 219).
// - Start (make, move) and end (any change, cancel) must be after now (row 220). A cancelled
//   booking stays and cannot be changed (row 218). Nothing is deleted.
// - Make, move/change and cancel are audit entries with ids, instants, codes and counts, never
//   the note text. Closed days are shown on the calendar and do not block (row 221).
import { and, asc, eq, gt, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
import { branch, classSession, holiday, room, roomBooking, schoolClass, teacher, teacherBranch, teacherBusySlot, tenant, type Tx } from "@/db";
import type { AuditRequest } from "@/lib/audit";
import { writeAudit } from "@/lib/audit";
import { fail, ok, type AppError, type Result } from "@/lib/errors";
import { authorize, can, type PermissionContext } from "@/lib/permissions/map";
import { z } from "zod";
import { addDays, mondayOf } from "@/features/classes/plan";
import { dayBounds } from "@/features/teachers/week";
import { roomBookingCancelSchema, roomBookingInputSchema, roomBookingUpdateSchema, roomCalendarInputSchema } from "./schema";
import {
  TEACHER_BUSY_WARNING,
  type RoomCalendar,
  type RoomCalendarItem,
  type RoomClashItem,
} from "./types";

const entity = (id?: string) => ({ entity: { type: "room_booking" as const, id } });

const fieldErrors = (error: z.ZodError) =>
  Object.fromEntries(error.issues.map((i) => [String(i.path[0] ?? "form"), "validation.invalid" as const]));

type PgCause = { code?: string; constraint_name?: string };
const pgError = (e: unknown): PgCause => {
  const err = e as PgCause & { cause?: PgCause };
  return err.cause ?? err;
};

export type RoomBookingDeps = { tx: Tx; request?: AuditRequest };
export type BookingSaved = { id: string; version: number; warnings: string[] };

/** The tenant's time zone (default Asia/Ho_Chi_Minh). */
async function tenantTimeZone(tx: Tx, tenantId: string): Promise<string> {
  const [row] = await tx.select({ tz: tenant.timeZone }).from(tenant).where(eq(tenant.id, tenantId));
  return row?.tz ?? "Asia/Ho_Chi_Minh";
}

// -------------------------------------------------------------------------------------------
// Reads

/** Sessions (not cancelled) and booked bookings in `roomId` overlapping [startsAt, endsAt), oldest first. */
export async function findRoomUse(
  tx: Tx,
  ctx: PermissionContext,
  input: { roomId: string; startsAt: Date; endsAt: Date; excludeBookingId?: string; excludeSessionId?: string },
): Promise<RoomClashItem[]> {
  const [sessions, bookings] = await Promise.all([
    tx
      .select({
        id: classSession.id,
        classId: classSession.classId,
        className: schoolClass.name,
        classCode: schoolClass.code,
        startsAt: classSession.startsAt,
        endsAt: classSession.endsAt,
      })
      .from(classSession)
      .innerJoin(schoolClass, and(eq(schoolClass.tenantId, classSession.tenantId), eq(schoolClass.id, classSession.classId)))
      .where(
        and(
          eq(classSession.tenantId, ctx.tenantId),
          eq(classSession.roomId, input.roomId),
          ne(classSession.status, "cancelled"),
          lt(classSession.startsAt, input.endsAt),
          gt(classSession.endsAt, input.startsAt),
          input.excludeSessionId ? ne(classSession.id, input.excludeSessionId) : undefined,
        ),
      ),
    tx
      .select({ id: roomBooking.id, purpose: roomBooking.purpose, startsAt: roomBooking.startsAt, endsAt: roomBooking.endsAt })
      .from(roomBooking)
      .where(
        and(
          eq(roomBooking.tenantId, ctx.tenantId),
          eq(roomBooking.roomId, input.roomId),
          eq(roomBooking.status, "booked"),
          lt(roomBooking.startsAt, input.endsAt),
          gt(roomBooking.endsAt, input.startsAt),
          input.excludeBookingId ? ne(roomBooking.id, input.excludeBookingId) : undefined,
        ),
      ),
  ]);
  const items: RoomClashItem[] = [
    ...sessions.map((s) => ({ kind: "session" as const, ...s, startsAt: s.startsAt.toISOString(), endsAt: s.endsAt.toISOString() })),
    ...bookings.map((b) => ({ kind: "booking" as const, ...b, startsAt: b.startsAt.toISOString(), endsAt: b.endsAt.toISOString() })),
  ];
  return items.sort((a, b) => a.startsAt.localeCompare(b.startsAt) || a.id.localeCompare(b.id));
}

/**
 * `findRoomUse` for many (room, time) pairs in one statement (issue #100): for each item's `key`,
 * the sessions (not cancelled) and booked bookings in its room overlapping its times, oldest
 * first, with the same rules. `exclude` drops a class's own sessions, given sessions or a booking.
 */
export async function findRoomUseMany(
  tx: Tx,
  ctx: PermissionContext,
  items: readonly { key: string; roomId: string; startsAt: Date; endsAt: Date }[],
  exclude: { classId?: string | null; sessionIds?: readonly string[]; bookingId?: string } = {},
): Promise<Map<string, RoomClashItem[]>> {
  const out = new Map<string, RoomClashItem[]>();
  if (items.length === 0) return out;
  const wanted = sql.join(
    items.map((i) => sql`(${i.key}::text, ${i.roomId}::uuid, ${i.startsAt.toISOString()}::timestamptz, ${i.endsAt.toISOString()}::timestamptz)`),
    sql`, `,
  );
  const dropSessions = exclude.sessionIds?.length
    ? sql` and s.id not in (${sql.join(exclude.sessionIds.map((id) => sql`${id}::uuid`), sql`, `)})`
    : sql``;
  const rows = (await tx.execute(sql`
    with p(key, room_id, starts_at, ends_at) as (values ${wanted})
    select p.key, 'session' as kind, s.id::text as id, s.class_id::text as class_id, c.name as class_name, c.code as class_code,
           null::text as purpose, s.starts_at, s.ends_at
      from p
      join class_session s on s.tenant_id = ${ctx.tenantId} and s.room_id = p.room_id and s.status <> 'cancelled'
                          and s.starts_at < p.ends_at and s.ends_at > p.starts_at
      join class c on c.tenant_id = s.tenant_id and c.id = s.class_id
     where true ${exclude.classId ? sql` and s.class_id <> ${exclude.classId}::uuid` : sql``}${dropSessions}
    union all
    select p.key, 'booking', b.id::text, null, null, null, b.purpose, b.starts_at, b.ends_at
      from p
      join room_booking b on b.tenant_id = ${ctx.tenantId} and b.room_id = p.room_id and b.status = 'booked'
                         and b.starts_at < p.ends_at and b.ends_at > p.starts_at
     where true ${exclude.bookingId ? sql` and b.id <> ${exclude.bookingId}::uuid` : sql``}
  `)) as unknown as {
    key: string;
    kind: "session" | "booking";
    id: string;
    class_id: string | null;
    class_name: string | null;
    class_code: string | null;
    purpose: RoomClashItem extends { purpose: infer P } ? P : never;
    starts_at: Date | string;
    ends_at: Date | string;
  }[];
  const iso = (v: Date | string) => new Date(v).toISOString();
  for (const r of rows) {
    const item: RoomClashItem =
      r.kind === "session"
        ? { kind: "session", id: r.id, classId: r.class_id!, className: r.class_name!, classCode: r.class_code!, startsAt: iso(r.starts_at), endsAt: iso(r.ends_at) }
        : { kind: "booking", id: r.id, purpose: r.purpose, startsAt: iso(r.starts_at), endsAt: iso(r.ends_at) };
    out.set(r.key, [...(out.get(r.key) ?? []), item]);
  }
  for (const list of out.values()) list.sort((a, b) => a.startsAt.localeCompare(b.startsAt) || a.id.localeCompare(b.id));
  return out;
}

/** Local dates in [start, end] covered by a closure of the center or of `branchId`. */
async function closedDaysOf(tx: Tx, ctx: PermissionContext, branchId: string, days: readonly string[]): Promise<string[]> {
  const rows = await tx
    .select({ startDate: holiday.startDate, endDate: holiday.endDate })
    .from(holiday)
    .where(
      and(
        eq(holiday.tenantId, ctx.tenantId),
        sql`${holiday.startDate} <= ${days[days.length - 1]}::date`,
        sql`${holiday.endDate} >= ${days[0]}::date`,
        or(isNull(holiday.branchId), eq(holiday.branchId, branchId)),
      ),
    );
  return days.filter((d) => rows.some((r) => r.startDate <= d && d <= r.endDate));
}

/**
 * The room calendar of a branch for the week of `weekStart` (any local date; its Monday is used):
 * rooms with their sessions and booked bookings. Inactive rooms only when they have items.
 */
export async function getRoomCalendar(tx: Tx, ctx: PermissionContext, raw: unknown): Promise<Result<RoomCalendar>> {
  authorize(ctx, "read", "room_bookings", null, { ...entity(), ownRows: true });
  const parsed = roomCalendarInputSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid", { fields: fieldErrors(parsed.error) });
  const { branchId } = parsed.data;
  authorize(ctx, "read", "room_bookings", branchId, { ...entity(), ownRows: true });
  const [b] = await tx.select({ id: branch.id }).from(branch).where(and(eq(branch.tenantId, ctx.tenantId), eq(branch.id, branchId)));
  if (!b) return fail("not_found");

  const timeZone = await tenantTimeZone(tx, ctx.tenantId);
  const weekStart = mondayOf(parsed.data.weekStart);
  const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  const from = dayBounds(weekStart, timeZone).from;
  const to = dayBounds(addDays(weekStart, 6), timeZone).to;
  const teacherOnly = ctx.role === "teacher";

  const roomRows = await tx
    .select({ id: room.id, name: room.name, capacity: room.capacity, isActive: room.isActive })
    .from(room)
    .where(and(eq(room.tenantId, ctx.tenantId), eq(room.branchId, branchId)))
    .orderBy(asc(sql`lower(${room.name})`), asc(room.id));
  const roomIds = roomRows.map((r) => r.id);

  const [sessions, bookings] =
    roomIds.length === 0
      ? [[], []]
      : await Promise.all([
          tx
            .select({
              id: classSession.id,
              roomId: classSession.roomId,
              classId: classSession.classId,
              className: schoolClass.name,
              classCode: schoolClass.code,
              startsAt: classSession.startsAt,
              endsAt: classSession.endsAt,
              status: classSession.status,
              teacherId: classSession.teacherId,
            })
            .from(classSession)
            .innerJoin(schoolClass, and(eq(schoolClass.tenantId, classSession.tenantId), eq(schoolClass.id, classSession.classId)))
            .where(
              and(
                eq(classSession.tenantId, ctx.tenantId),
                inArray(classSession.roomId, roomIds),
                ne(classSession.status, "cancelled"),
                lt(classSession.startsAt, to),
                gt(classSession.endsAt, from),
                // A teacher sees the sessions they teach or cover; RLS says the same.
                teacherOnly
                  ? or(
                      sql`${classSession.teacherId} = app_current_teacher_id()`,
                      sql`${classSession.substituteTeacherId} = app_current_teacher_id()`,
                    )
                  : undefined,
              ),
            ),
          tx
            .select({
              id: roomBooking.id,
              branchId: roomBooking.branchId,
              roomId: roomBooking.roomId,
              startsAt: roomBooking.startsAt,
              endsAt: roomBooking.endsAt,
              purpose: roomBooking.purpose,
              peopleCount: roomBooking.peopleCount,
              teacherId: roomBooking.teacherId,
              teacherName: teacher.fullName,
              note: roomBooking.note,
              status: roomBooking.status,
              version: roomBooking.version,
            })
            .from(roomBooking)
            .leftJoin(teacher, and(eq(teacher.tenantId, roomBooking.tenantId), eq(teacher.id, roomBooking.teacherId)))
            .where(
              and(
                eq(roomBooking.tenantId, ctx.tenantId),
                inArray(roomBooking.roomId, roomIds),
                eq(roomBooking.status, "booked"),
                lt(roomBooking.startsAt, to),
                gt(roomBooking.endsAt, from),
                teacherOnly ? sql`${roomBooking.teacherId} = app_current_teacher_id()` : undefined,
              ),
            ),
        ]);

  const now = Date.now();
  const canWrite = can(ctx, "write", "room_bookings", branchId);
  const byRoom = new Map<string, RoomCalendarItem[]>();
  const push = (roomId: string, item: RoomCalendarItem) => byRoom.set(roomId, [...(byRoom.get(roomId) ?? []), item]);
  for (const s of sessions) {
    if (!s.roomId) continue;
    push(s.roomId, {
      kind: "session",
      id: s.id,
      classId: s.classId,
      className: s.className,
      classCode: s.classCode,
      startsAt: s.startsAt.toISOString(),
      endsAt: s.endsAt.toISOString(),
      status: s.status === "moved" || s.status === "taught" ? s.status : "scheduled",
      teacherId: s.teacherId,
    });
  }
  for (const k of bookings) {
    push(k.roomId, {
      kind: "booking",
      id: k.id,
      branchId: k.branchId,
      roomId: k.roomId,
      startsAt: k.startsAt.toISOString(),
      endsAt: k.endsAt.toISOString(),
      purpose: k.purpose,
      peopleCount: k.peopleCount,
      teacherId: k.teacherId,
      teacherName: k.teacherName,
      note: k.note,
      status: k.status,
      version: k.version,
      canEdit: canWrite && k.status === "booked" && k.endsAt.getTime() > now,
    });
  }
  const rooms = roomRows
    .map((r) => ({ ...r, items: (byRoom.get(r.id) ?? []).sort((a, c) => a.startsAt.localeCompare(c.startsAt) || a.id.localeCompare(c.id)) }))
    .filter((r) => r.isActive || r.items.length > 0);
  return ok({ branchId, weekStart, closedDays: await closedDaysOf(tx, ctx, branchId, days), rooms });
}

/** A booking the user can see (RLS), locked for the change. */
async function loadBooking(tx: Tx, ctx: PermissionContext, id: string) {
  const [row] = await tx
    .select()
    .from(roomBooking)
    .where(and(eq(roomBooking.tenantId, ctx.tenantId), eq(roomBooking.id, id)))
    .for("update");
  return row ?? null;
}

// -------------------------------------------------------------------------------------------
// Writes

type Refs = { capacity: number; isActive: boolean };

async function loadRoom(tx: Tx, ctx: PermissionContext, roomId: string, branchId: string): Promise<Refs | null> {
  const [r] = await tx
    .select({ capacity: room.capacity, isActive: room.isActive })
    .from(room)
    .where(and(eq(room.tenantId, ctx.tenantId), eq(room.id, roomId), eq(room.branchId, branchId)));
  return r ?? null;
}

/** An active teacher who teaches at the branch. */
async function teacherUsable(tx: Tx, ctx: PermissionContext, teacherId: string, branchId: string): Promise<boolean> {
  const [t] = await tx
    .select({ id: teacher.id })
    .from(teacher)
    .innerJoin(teacherBranch, and(eq(teacherBranch.tenantId, teacher.tenantId), eq(teacherBranch.teacherId, teacher.id)))
    .where(and(eq(teacher.tenantId, ctx.tenantId), eq(teacher.id, teacherId), eq(teacher.isActive, true), eq(teacherBranch.branchId, branchId)));
  return Boolean(t);
}

/**
 * Whether the teacher is busy in [startsAt, endsAt) with something other than this booking: a
 * session, another booking or leave. Called after the write, when the booking's own slot is in
 * the projection (a trigger keeps it), so one slot is the booking itself.
 */
async function teacherBusyElsewhere(tx: Tx, ctx: PermissionContext, teacherId: string, startsAt: Date, endsAt: Date): Promise<boolean> {
  const [{ n }] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(teacherBusySlot)
    .where(
      and(
        eq(teacherBusySlot.tenantId, ctx.tenantId),
        eq(teacherBusySlot.teacherId, teacherId),
        lt(teacherBusySlot.startsAt, endsAt),
        gt(teacherBusySlot.endsAt, startsAt),
      ),
    );
  return n > 1;
}

const clash = (clashes: RoomClashItem[]) => fail("room_bookings.clash", { fields: { roomId: "room_bookings.clash" }, details: { clashes } });

/** The refusals the database can raise on a booking, as service errors (null: not one of them). */
export async function guardFailure(e: unknown, tx: Tx, ctx: PermissionContext, where: { roomId: string; startsAt: Date; endsAt: Date; excludeBookingId?: string }): Promise<Result<never> | null> {
  const c = pgError(e);
  if (c.code === "23P01" && c.constraint_name === "room_double_booking") {
    // A concurrent writer took the room: read what is there now (maybe nothing yet visible).
    return clash(await findRoomUse(tx, ctx, where));
  }
  if (c.code === "23514" && c.constraint_name === "room_booking_placement_result") return fail("placement_tests.has_result");
  if (c.code === "23514") {
    const hit: Record<string, AppError["code"]> = {
      room_booking_over_capacity: "room_bookings.over_capacity",
      room_booking_room_inactive: "room_bookings.room_inactive",
      room_booking_teacher_inactive: "room_bookings.teacher_unavailable",
    };
    const code = c.constraint_name ? hit[c.constraint_name] : undefined;
    if (code === "room_bookings.over_capacity") {
      // The room shrank between our check and the write. The savepoint is rolled back, so the
      // transaction is usable: read the capacity it has now.
      const [r] = await tx.select({ capacity: room.capacity }).from(room).where(and(eq(room.tenantId, ctx.tenantId), eq(room.id, where.roomId)));
      return r ? overCapacity(r.capacity) : fail("not_found");
    }
    if (code) return fail(code, { fields: { [code.endsWith("teacher_unavailable") ? "teacherId" : code.endsWith("over_capacity") ? "peopleCount" : "roomId"]: code } });
  }
  if (c.code === "23503" && c.constraint_name === "room_booking_teacher_branch_fk") {
    return fail("room_bookings.teacher_unavailable", { fields: { teacherId: "room_bookings.teacher_unavailable" } });
  }
  if (c.code === "23503" && c.constraint_name === "room_booking_room_fk") return fail("not_found");
  return null;
}

const iso = (d: Date) => d.toISOString();

/** Books a room (owner, branch manager or sales of the branch). */
export async function createRoomBooking(deps: RoomBookingDeps, ctx: PermissionContext, raw: unknown): Promise<Result<BookingSaved>> {
  authorize(ctx, "write", "room_bookings", null, entity());
  const parsed = roomBookingInputSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid", { fields: fieldErrors(parsed.error) });
  const input = parsed.data;
  authorize(ctx, "write", "room_bookings", input.branchId, entity());
  const { tx } = deps;

  const r = await loadRoom(tx, ctx, input.roomId, input.branchId);
  if (!r) return fail("not_found");
  if (!r.isActive) return fail("room_bookings.room_inactive", { fields: { roomId: "room_bookings.room_inactive" } });
  if (input.peopleCount > r.capacity) return overCapacity(r.capacity);
  if (input.startsAt.getTime() <= Date.now()) return fail("room_bookings.in_past", { fields: { startsAt: "room_bookings.in_past" } });
  if (input.teacherId && !(await teacherUsable(tx, ctx, input.teacherId, input.branchId))) {
    return fail("room_bookings.teacher_unavailable", { fields: { teacherId: "room_bookings.teacher_unavailable" } });
  }
  const use = await findRoomUse(tx, ctx, input);
  if (use.length > 0) return clash(use);

  let id: string;
  let version: number;
  try {
    // A savepoint, so a refusal of the database answers an error instead of failing the request.
    [id, version] = await tx.transaction(async (sp) => {
      const [row] = await sp
        .insert(roomBooking)
        .values({
          tenantId: ctx.tenantId,
          branchId: input.branchId,
          roomId: input.roomId,
          startsAt: input.startsAt,
          endsAt: input.endsAt,
          purpose: input.purpose,
          peopleCount: input.peopleCount,
          teacherId: input.teacherId,
          note: input.note,
        })
        .returning({ id: roomBooking.id, version: roomBooking.version });
      return [row.id, row.version] as const;
    });
  } catch (e) {
    const known = await guardFailure(e, tx, ctx, input);
    if (known) return known;
    throw e;
  }
  // Busy teacher: a warning (row 219). The booking's own slot exists now: any other counts.
  const warnings = input.teacherId && (await teacherBusyElsewhere(tx, ctx, input.teacherId, input.startsAt, input.endsAt)) ? [TEACHER_BUSY_WARNING] : [];
  await writeAudit(tx, {
    action: "room_booking.created",
    entityType: "room_booking",
    entityId: id,
    branchId: input.branchId,
    metadata: {
      roomId: input.roomId,
      startsAt: iso(input.startsAt),
      endsAt: iso(input.endsAt),
      purpose: input.purpose,
      peopleCount: input.peopleCount,
      teacherId: input.teacherId,
    },
    request: deps.request,
  });
  return ok({ id, version, warnings });
}

const overCapacity = (capacity: number) =>
  fail("room_bookings.over_capacity", { fields: { peopleCount: "room_bookings.over_capacity" }, meta: { capacity }, details: { capacity } });

type UpdateField = "roomId" | "startsAt" | "endsAt" | "purpose" | "peopleCount" | "teacherId" | "note";

/**
 * Changes or moves a booking (optimistic: `version` must match). A move is a new room or time:
 * it meets the same checks as a new booking. A cancelled or ended booking cannot be changed.
 */
export async function updateRoomBooking(deps: RoomBookingDeps, ctx: PermissionContext, raw: unknown): Promise<Result<BookingSaved>> {
  authorize(ctx, "write", "room_bookings", null, entity());
  const parsed = roomBookingUpdateSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid", { fields: fieldErrors(parsed.error) });
  const input = parsed.data;
  const { tx } = deps;

  const current = await loadBooking(tx, ctx, input.id);
  if (!current) return fail("not_found");
  authorize(ctx, "write", "room_bookings", current.branchId, entity(current.id));
  if (current.version !== input.version) return fail("conflict.stale");
  if (current.status === "cancelled") return fail("room_bookings.cancelled");
  const now = Date.now();
  if (current.endsAt.getTime() <= now) return fail("room_bookings.ended");

  const next = {
    roomId: input.roomId,
    startsAt: input.startsAt,
    endsAt: input.endsAt,
    purpose: input.purpose,
    peopleCount: input.peopleCount,
    teacherId: input.teacherId,
    note: input.note,
  };
  const changed: UpdateField[] = [];
  if (next.roomId !== current.roomId) changed.push("roomId");
  if (next.startsAt.getTime() !== current.startsAt.getTime()) changed.push("startsAt");
  if (next.endsAt.getTime() !== current.endsAt.getTime()) changed.push("endsAt");
  if (next.purpose !== current.purpose) changed.push("purpose");
  if (next.peopleCount !== current.peopleCount) changed.push("peopleCount");
  if (next.teacherId !== current.teacherId) changed.push("teacherId");
  if (next.note !== current.note) changed.push("note");
  if (changed.length === 0) return ok({ id: current.id, version: current.version, warnings: [] });

  const moved = changed.some((f) => f === "roomId" || f === "startsAt" || f === "endsAt");
  if (moved && next.startsAt.getTime() <= now) {
    // A booking in progress keeps its room and times (row 220); point at the field being changed.
    const field = changed.includes("startsAt") ? "startsAt" : changed.includes("endsAt") ? "endsAt" : "roomId";
    return fail("room_bookings.in_past", { fields: { [field]: "room_bookings.in_past" } });
  }

  // The room the booking will be in (same branch only).
  const r = await loadRoom(tx, ctx, next.roomId, current.branchId);
  if (!r) return fail("not_found");
  if (changed.includes("roomId") && !r.isActive) return fail("room_bookings.room_inactive", { fields: { roomId: "room_bookings.room_inactive" } });
  if ((changed.includes("roomId") || changed.includes("peopleCount")) && next.peopleCount > r.capacity) return overCapacity(r.capacity);
  if (next.teacherId && changed.includes("teacherId") && !(await teacherUsable(tx, ctx, next.teacherId, current.branchId))) {
    return fail("room_bookings.teacher_unavailable", { fields: { teacherId: "room_bookings.teacher_unavailable" } });
  }
  if (moved) {
    const use = await findRoomUse(tx, ctx, { ...next, excludeBookingId: current.id });
    if (use.length > 0) return clash(use);
  }

  let version: number;
  try {
    const updated = await tx.transaction((sp) =>
      sp
        .update(roomBooking)
        .set({ ...next, version: sql`${roomBooking.version} + 1` })
        .where(and(eq(roomBooking.tenantId, ctx.tenantId), eq(roomBooking.id, current.id), eq(roomBooking.version, input.version)))
        .returning({ version: roomBooking.version }),
    );
    // 0 rows: someone else saved first (the row is locked, so this is rare).
    if (updated.length !== 1) return fail("conflict.stale");
    version = updated[0].version;
  } catch (e) {
    const known = await guardFailure(e, tx, ctx, { ...next, excludeBookingId: current.id });
    if (known) return known;
    throw e;
  }
  const busy = next.teacherId && (moved || changed.includes("teacherId")) ? await teacherBusyElsewhere(tx, ctx, next.teacherId, next.startsAt, next.endsAt) : false;
  await writeAudit(tx, {
    action: "room_booking.updated",
    entityType: "room_booking",
    entityId: current.id,
    branchId: current.branchId,
    metadata: {
      fields: changed,
      moved,
      roomId: next.roomId,
      startsAt: iso(next.startsAt),
      endsAt: iso(next.endsAt),
      peopleCount: next.peopleCount,
      teacherId: next.teacherId,
      previousRoomId: current.roomId,
      previousStartsAt: iso(current.startsAt),
      previousEndsAt: iso(current.endsAt),
    },
    request: deps.request,
  });
  return ok({ id: current.id, version, warnings: busy ? [TEACHER_BUSY_WARNING] : [] });
}

/** Cancels a booking: it stays in the room's history (never deleted) and frees the room. */
export async function cancelRoomBooking(deps: RoomBookingDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ id: string; version: number }>> {
  authorize(ctx, "write", "room_bookings", null, entity());
  const parsed = roomBookingCancelSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid", { fields: fieldErrors(parsed.error) });
  const { tx } = deps;
  const current = await loadBooking(tx, ctx, parsed.data.id);
  if (!current) return fail("not_found");
  authorize(ctx, "write", "room_bookings", current.branchId, entity(current.id));
  if (current.version !== parsed.data.version) return fail("conflict.stale");
  if (current.status === "cancelled") return fail("room_bookings.cancelled");
  if (current.endsAt.getTime() <= Date.now()) return fail("room_bookings.ended");

  let updated: { version: number }[];
  try {
    updated = await tx.transaction((sp) =>
      sp
        .update(roomBooking)
        .set({ status: "cancelled", version: sql`${roomBooking.version} + 1` })
        .where(and(eq(roomBooking.tenantId, ctx.tenantId), eq(roomBooking.id, current.id), eq(roomBooking.version, parsed.data.version)))
        .returning({ version: roomBooking.version }),
    );
  } catch (e) {
    // A placement test's booking with a result cannot be cancelled (room_booking_placement_result).
    const known = await guardFailure(e, tx, ctx, current);
    if (known) return known;
    throw e;
  }
  if (updated.length !== 1) return fail("conflict.stale");
  await writeAudit(tx, {
    action: "room_booking.cancelled",
    entityType: "room_booking",
    entityId: current.id,
    branchId: current.branchId,
    metadata: { roomId: current.roomId, startsAt: iso(current.startsAt), endsAt: iso(current.endsAt), purpose: current.purpose },
    request: deps.request,
  });
  return ok({ id: current.id, version: updated[0].version });
}
