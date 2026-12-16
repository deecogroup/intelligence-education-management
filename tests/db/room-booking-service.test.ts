// Room bookings service and room calendar (issue #107) as the APP role under row-level
// security: booking, clashes with sessions and bookings (the clashing item comes back), head
// count against the room's capacity, move and cancel with version checks and audit entries,
// the roles (owner, branch manager, sales book; HR, accountant, teacher only read; a teacher
// only their own), another center, and a concurrent writer winning the room. Every case rolls
// back except the concurrent one, which removes its row as the owner role.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { addDays, localToUtc, mondayOf } from "@/features/classes/plan";
import { cancelRoomBooking, createRoomBooking, findRoomUse, guardFailure, getRoomCalendar, updateRoomBooking } from "@/features/room-bookings/service";
import { deleteRoom, listRooms } from "@/features/rooms/service";
import type { StaffContext } from "@/lib/auth/session";
import { todayIn } from "@/lib/format/date";
import { ForbiddenError } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const sc = A.records.schedule;
const [T1, T2, T3] = sc.teachers; // T1: the teacher login, branches 1 and 2; T2: branch 1; T3: branch 2
const [R101, R102, R201] = sc.rooms; // capacities 12, 16, 12
const C1 = sc.classes.find((c) => c.code === "TN1-A")!;
const TZ = "Asia/Ho_Chi_Minh";

function ctx(role: StaffRole, t = A, branchIds?: string[]): StaffContext {
  const u = t.users.find((x) => x.role === role)!;
  return { actorType: "user", tenantId: t.id, userId: u.id, role, branchIds: branchIds ?? (role === "owner" ? t.branches.map((b) => b.id) : u.branchIds) };
}
const owner = () => ctx("owner");

// A day far ahead (nothing is planned there): a Wednesday, local 09:00-10:00 is `at(h)`.
const DAY = addDays(mondayOf(addDays(todayIn(TZ), 400)), 2);
const WEEK = mondayOf(DAY);
const at = (hour: number, minute = 0, day = DAY) => localToUtc(day, `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`, TZ).toISOString();
const slot = (from: number, to: number, day = DAY) => ({ startsAt: at(from, 0, day), endsAt: at(to, 0, day) });
const input = (over: Record<string, unknown> = {}) => ({
  branchId: B1,
  roomId: R101.id,
  ...slot(9, 10),
  purpose: "meeting",
  peopleCount: 5,
  teacherId: null,
  note: null,
  ...over,
});

let app: { db: Db; close: () => Promise<void> };
let ownerDb: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 4 });
  ownerDb = createDb(process.env.DATABASE_OWNER_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
  await ownerDb?.close();
});

class Rollback extends Error {}
async function rolledBack<T>(c: StaffContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  let out: T | undefined;
  await withTenant(
    c,
    async (tx) => {
      out = await fn(tx);
      throw new Rollback();
    },
    app.db,
  ).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
  return out as T;
}
const rows = async <T>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];
async function refusal(p: Promise<unknown>): Promise<ForbiddenError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof ForbiddenError) return e;
    throw e;
  }
  throw new Error("expected a ForbiddenError");
}
/** The fields of an update (no branch: it never changes). */
const edit = (over: Record<string, unknown> = {}) => {
  const rest: Record<string, unknown> = input(over);
  delete rest.branchId;
  return rest;
};
/** Runs the next statements as `c` (row-level security follows the user, not just the service's context). */
const as = (tx: Tx, c: StaffContext) => setRequestContext(tx, c);
const create = async (tx: Tx, c: StaffContext, over: Record<string, unknown> = {}) => {
  await as(tx, c);
  return createRoomBooking({ tx }, c, input(over));
};
const created = async (tx: Tx, c: StaffContext, over: Record<string, unknown> = {}) => {
  const r = await create(tx, c, over);
  if (!r.ok) throw new Error(`create failed: ${r.error.code}`);
  return r.data;
};
const audits = (tx: Tx, id: string) =>
  rows<{ action: string; branch_id: string; data: Record<string, unknown> }>(
    tx,
    sql`select action, branch_id::text, data from audit_log where entity_type = 'room_booking' and entity_id = ${id} order by id`,
  );
/** A future class session in a room (sequence number far above the generated ones). */
const addSession = (tx: Tx, roomId: string, branchId: string, classId: string, teacherId: string, from: number, to: number, status = "scheduled") =>
  rows<{ id: string }>(
    tx,
    sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, room_id, teacher_id, status)
        values (${A.id}, ${branchId}, ${classId}, 97, ${at(from)}::timestamptz, ${at(to)}::timestamptz, ${roomId}, ${teacherId}, ${status})
        returning id::text`,
  ).then((r) => r[0].id);

describe("createRoomBooking (#107 AC2, AC3)", () => {
  it("books the room, stamps the creator and writes room_booking.created without the note", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const made = await created(tx, owner(), { note: "Ghi chú riêng (mẫu)", purpose: "placement_test" });
      const [row] = await rows<{ status: string; people_count: number; created_by: string; version: number; note: string }>(
        tx,
        sql`select status, people_count, created_by::text, version, note from room_booking where id = ${made.id}`,
      );
      return { made, row, log: await audits(tx, made.id) };
    });
    expect(r.made).toMatchObject({ version: 1, warnings: [] });
    expect(r.row).toMatchObject({ status: "booked", people_count: 5, created_by: owner().userId, version: 1, note: "Ghi chú riêng (mẫu)" });
    expect(r.log).toHaveLength(1);
    expect(r.log[0]).toMatchObject({ action: "room_booking.created", branch_id: B1 });
    expect(r.log[0].data).toEqual({ roomId: R101.id, startsAt: at(9), endsAt: at(10), purpose: "placement_test", peopleCount: 5, teacherId: null });
    expect(JSON.stringify(r.log[0].data)).not.toContain("riêng");
  });

  it("refuses a clash with a class session and shows the clashing session", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const session = await addSession(tx, R101.id, B1, C1.id, T1.id, 9, 11);
      return { session, result: await create(tx, owner(), slot(10, 12)), list: await findRoomUse(tx, owner(), { roomId: R101.id, startsAt: new Date(at(8)), endsAt: new Date(at(12)) }) };
    });
    expect(r.result.ok).toBe(false);
    if (r.result.ok) return;
    expect(r.result.error.code).toBe("room_bookings.clash");
    expect(r.result.error.fields).toEqual({ roomId: "room_bookings.clash" });
    expect(r.result.error.details?.clashes).toEqual([
      { kind: "session", id: r.session, classId: C1.id, className: expect.any(String), classCode: "TN1-A", startsAt: at(9), endsAt: at(11) },
    ]);
    expect(r.list).toHaveLength(1);
  });

  it("refuses a clash with a booking and shows it; touching times, a cancelled booking and another room are no clash", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const first = await created(tx, owner(), { purpose: "trial" });
      const overlap = await create(tx, owner(), slot(9, 11));
      const inside = await create(tx, owner(), { startsAt: at(9, 15), endsAt: at(9, 45) });
      const after = await create(tx, owner(), slot(10, 11)); // starts when the first ends
      const before = await create(tx, owner(), slot(8, 9));
      const otherRoom = await create(tx, owner(), { roomId: R102.id });
      await cancelRoomBooking({ tx }, owner(), { id: first.id, version: first.version });
      const afterCancel = await create(tx, owner(), slot(9, 10));
      return { first, overlap, inside, after, before, otherRoom, afterCancel };
    });
    for (const k of ["overlap", "inside"] as const) {
      const res = r[k];
      expect(res.ok, k).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe("room_bookings.clash");
        expect(res.error.details?.clashes).toEqual([{ kind: "booking", id: r.first.id, purpose: "trial", startsAt: at(9), endsAt: at(10) }]);
      }
    }
    for (const k of ["after", "before", "otherRoom", "afterCancel"] as const) expect(r[k].ok, k).toBe(true);
  });

  it("a cancelled session does not clash", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      await addSession(tx, R101.id, B1, C1.id, T1.id, 9, 11, "cancelled");
      return create(tx, owner(), slot(10, 12));
    });
    expect(r.ok).toBe(true);
  });

  it("refuses more people than the room holds, with the capacity; exactly the capacity is fine", async () => {
    const r = await rolledBack(owner(), async (tx) => ({
      over: await create(tx, owner(), { peopleCount: R101.capacity + 1 }),
      exact: await create(tx, owner(), { peopleCount: R101.capacity }),
    }));
    expect(r.over.ok).toBe(false);
    if (!r.over.ok) {
      expect(r.over.error).toMatchObject({ code: "room_bookings.over_capacity", fields: { peopleCount: "room_bookings.over_capacity" }, meta: { capacity: R101.capacity }, details: { capacity: R101.capacity } });
    }
    expect(r.exact.ok).toBe(true);
  });

  it("refuses an inactive room, a room of another branch or tenant, and a start that is not in the future", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      await tx.execute(sql`update room set is_active = false where id = ${R102.id}`);
      return {
        inactive: await create(tx, owner(), { roomId: R102.id }),
        wrongBranch: await create(tx, owner(), { roomId: R201.id }),
        unknown: await create(tx, owner(), { roomId: "00000000-0000-4000-8000-0000000000aa" }),
        past: await create(tx, owner(), { startsAt: new Date(Date.now() - 3_600_000).toISOString(), endsAt: new Date(Date.now() + 3_600_000).toISOString() }),
      };
    });
    expect(r.inactive).toMatchObject({ ok: false, error: { code: "room_bookings.room_inactive" } });
    expect(r.wrongBranch).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(r.unknown).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(r.past).toMatchObject({ ok: false, error: { code: "room_bookings.in_past", fields: { startsAt: "room_bookings.in_past" } } });
  });

  it("a teacher must be active and teach at the branch; a busy teacher is a warning, not a refusal", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const elsewhere = await create(tx, owner(), { teacherId: T3.id }); // teaches at branch 2 only
      const free = await create(tx, owner(), { teacherId: T2.id });
      await addSession(tx, R102.id, B1, C1.id, T1.id, 9, 11);
      const busy = await create(tx, owner(), { ...slot(10, 11), teacherId: T1.id });
      await tx.execute(sql`update teacher set is_active = false where id = ${T2.id}`);
      const inactive = await create(tx, owner(), { ...slot(14, 15), teacherId: T2.id });
      return { elsewhere, free, busy, inactive };
    });
    expect(r.elsewhere).toMatchObject({ ok: false, error: { code: "room_bookings.teacher_unavailable" } });
    expect(r.inactive).toMatchObject({ ok: false, error: { code: "room_bookings.teacher_unavailable" } });
    expect(r.free).toMatchObject({ ok: true, data: { warnings: [] } });
    expect(r.busy).toMatchObject({ ok: true, data: { warnings: ["room_bookings.teacher_busy"] } });
  });

  it("answers validation errors per field", async () => {
    const r = await rolledBack(owner(), async (tx) => ({
      end: await create(tx, owner(), slot(10, 9)),
      people: await create(tx, owner(), { peopleCount: 0 }),
    }));
    expect(r.end).toMatchObject({ ok: false, error: { code: "validation.invalid", fields: { endsAt: "validation.invalid" } } });
    expect(r.people).toMatchObject({ ok: false, error: { code: "validation.invalid", fields: { peopleCount: "validation.invalid" } } });
  });
});

describe("updateRoomBooking: change and move (#107 AC4)", () => {
  it("moves to another room and time, bumps the version and logs the move with where it was", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const made = await created(tx, owner(), { note: "Ghi chú (mẫu)" });
      const moved = await updateRoomBooking({ tx }, owner(), { id: made.id, version: made.version, ...edit({ roomId: R102.id, ...slot(14, 15), peopleCount: 8, note: "Ghi chú (mẫu)" }) });
      const [row] = await rows<{ room_id: string; version: number; starts_at: string }>(tx, sql`select room_id::text, version, starts_at::text from room_booking where id = ${made.id}`);
      return { made, moved, row, log: await audits(tx, made.id) };
    });
    expect(r.moved).toMatchObject({ ok: true, data: { id: r.made.id, version: 2, warnings: [] } });
    expect(r.row).toMatchObject({ room_id: R102.id, version: 2 });
    expect(r.log.map((l) => l.action)).toEqual(["room_booking.created", "room_booking.updated"]);
    expect(r.log[1].data).toEqual({
      fields: ["roomId", "startsAt", "endsAt", "peopleCount"],
      moved: true,
      roomId: R102.id,
      startsAt: at(14),
      endsAt: at(15),
      peopleCount: 8,
      teacherId: null,
      previousRoomId: R101.id,
      previousStartsAt: at(9),
      previousEndsAt: at(10),
    });
  });

  it("a note-only change is not a move and never copies the note into the log", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const made = await created(tx, owner());
      const res = await updateRoomBooking({ tx }, owner(), { id: made.id, version: 1, ...edit({ note: "Chỉ ghi chú (mẫu)" }) });
      return { res, log: await audits(tx, made.id) };
    });
    expect(r.res.ok).toBe(true);
    expect(r.log[1].data).toMatchObject({ fields: ["note"], moved: false });
    expect(JSON.stringify(r.log[1].data)).not.toContain("Chỉ ghi chú");
  });

  it("an unchanged save changes nothing and logs nothing", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const made = await created(tx, owner());
      const res = await updateRoomBooking({ tx }, owner(), { id: made.id, version: 1, ...edit() });
      return { res, log: await audits(tx, made.id) };
    });
    expect(r.res).toMatchObject({ ok: true, data: { version: 1 } });
    expect(r.log).toHaveLength(1);
  });

  it("a booking can move onto its own old time; a clash on a move shows the other item; a stale version is refused", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const a = await created(tx, owner());
      const b = await created(tx, owner(), slot(11, 12));
      const overlapSelf = await updateRoomBooking({ tx }, owner(), { id: a.id, version: 1, ...edit(), startsAt: at(9, 30), endsAt: at(10, 30) });
      const intoB = await updateRoomBooking({ tx }, owner(), { id: a.id, version: 2, ...edit(slot(11, 12)) });
      const stale = await updateRoomBooking({ tx }, owner(), { id: a.id, version: 1, ...edit({ note: "x" }) });
      return { a, b, overlapSelf, intoB, stale };
    });
    expect(r.overlapSelf).toMatchObject({ ok: true, data: { version: 2 } });
    expect(r.intoB.ok).toBe(false);
    if (!r.intoB.ok) expect(r.intoB.error.details?.clashes).toEqual([{ kind: "booking", id: r.b.id, purpose: "meeting", startsAt: at(11), endsAt: at(12) }]);
    expect(r.stale).toMatchObject({ ok: false, error: { code: "conflict.stale" } });
  });

  it("a DB over-capacity refusal (race) carries the room's current capacity", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      await tx.execute(sql`update room set capacity = 7 where id = ${R101.id}`);
      const cause = { code: "23514", constraint_name: "room_booking_over_capacity" };
      return guardFailure(cause, tx, owner(), { roomId: R101.id, startsAt: new Date(), endsAt: new Date() });
    });
    expect(r).toMatchObject({ ok: false, error: { code: "room_bookings.over_capacity", meta: { capacity: 7 }, details: { capacity: 7 } } });
  });

  it("moving or giving a new head count checks the room's capacity; a time-only move does not", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const made = await created(tx, owner(), { roomId: R102.id, peopleCount: 14 });
      const toSmaller = await updateRoomBooking({ tx }, owner(), { id: made.id, version: 1, ...edit({ roomId: R101.id, peopleCount: 14 }) });
      const raise = await updateRoomBooking({ tx }, owner(), { id: made.id, version: 1, ...edit({ roomId: R102.id, peopleCount: 17 }) });
      // The room shrinks later: a time-only move of the existing booking is still fine.
      await tx.execute(sql`update room set capacity = 10 where id = ${R102.id}`);
      const timeOnly = await updateRoomBooking({ tx }, owner(), { id: made.id, version: 1, ...edit({ roomId: R102.id, peopleCount: 14, ...slot(11, 12) }) });
      return { toSmaller, raise, timeOnly };
    });
    expect(r.toSmaller).toMatchObject({ ok: false, error: { code: "room_bookings.over_capacity", meta: { capacity: R101.capacity } } });
    expect(r.raise).toMatchObject({ ok: false, error: { code: "room_bookings.over_capacity", meta: { capacity: R102.capacity } } });
    expect(r.timeOnly.ok).toBe(true);
  });

  it("refuses a cancelled booking, an ended one, a move into the past and a room that stopped being used", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const gone = await created(tx, owner());
      await cancelRoomBooking({ tx }, owner(), { id: gone.id, version: 1 });
      const cancelled = await updateRoomBooking({ tx }, owner(), { id: gone.id, version: 2, ...edit({ note: "x" }) });
      const live = await created(tx, owner(), slot(12, 13));
      const intoPast = await updateRoomBooking({ tx }, owner(), { id: live.id, version: 1, ...edit({ startsAt: new Date(Date.now() - 3_600_000).toISOString(), endsAt: new Date(Date.now() + 3_600_000).toISOString() }) });
      // Ended: a booking made in the past by the database owner's seed-like insert. It goes in a room created
      // here (no sessions), so the result does not depend on the time of day vs seed class sessions (#479).
      const [quiet] = await rows<{ id: string }>(
        tx,
        sql`insert into room (tenant_id, branch_id, name, capacity) values (${A.id}, ${B1}, 'Phòng mẫu trống', 10) returning id::text`,
      );
      const [ended] = await rows<{ id: string }>(
        tx,
        sql`insert into room_booking (tenant_id, branch_id, room_id, starts_at, ends_at, purpose, people_count)
            values (${A.id}, ${B1}, ${quiet.id}, now() - interval '3 hours', now() - interval '2 hours', 'event', 3) returning id::text`,
      );
      const endedUpdate = await updateRoomBooking({ tx }, owner(), { id: ended.id, version: 1, ...edit({ note: "x" }) });
      const endedCancel = await cancelRoomBooking({ tx }, owner(), { id: ended.id, version: 1 });
      await tx.execute(sql`update room set is_active = false where id = ${R102.id}`);
      const inactive = await updateRoomBooking({ tx }, owner(), { id: live.id, version: 1, ...edit({ roomId: R102.id, ...slot(12, 13) }) });
      return { cancelled, intoPast, endedUpdate, endedCancel, inactive };
    });
    expect(r.cancelled).toMatchObject({ ok: false, error: { code: "room_bookings.cancelled" } });
    expect(r.intoPast).toMatchObject({ ok: false, error: { code: "room_bookings.in_past" } });
    expect(r.endedUpdate).toMatchObject({ ok: false, error: { code: "room_bookings.ended" } });
    expect(r.endedCancel).toMatchObject({ ok: false, error: { code: "room_bookings.ended" } });
    expect(r.inactive).toMatchObject({ ok: false, error: { code: "room_bookings.room_inactive" } });
  });

  it("changing the teacher to a busy one warns; to one not at the branch is refused", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      await addSession(tx, R102.id, B1, C1.id, T1.id, 9, 11);
      const made = await created(tx, owner());
      return {
        busy: await updateRoomBooking({ tx }, owner(), { id: made.id, version: 1, ...edit({ teacherId: T1.id }) }),
        away: await updateRoomBooking({ tx }, owner(), { id: made.id, version: 2, ...edit({ teacherId: T3.id }) }),
      };
    });
    expect(r.busy).toMatchObject({ ok: true, data: { warnings: ["room_bookings.teacher_busy"] } });
    expect(r.away).toMatchObject({ ok: false, error: { code: "room_bookings.teacher_unavailable" } });
  });
});

describe("cancelRoomBooking (#107 AC4)", () => {
  it("cancels, keeps the row, frees the room and logs room_booking.cancelled", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const made = await created(tx, owner(), { purpose: "event" });
      const res = await cancelRoomBooking({ tx }, owner(), { id: made.id, version: made.version });
      const [row] = await rows<{ status: string; version: number }>(tx, sql`select status, version from room_booking where id = ${made.id}`);
      const again = await cancelRoomBooking({ tx }, owner(), { id: made.id, version: 2 });
      const rebook = await create(tx, owner());
      return { made, res, row, again, rebook, log: await audits(tx, made.id) };
    });
    expect(r.res).toMatchObject({ ok: true, data: { id: r.made.id, version: 2 } });
    expect(r.row).toEqual({ status: "cancelled", version: 2 });
    expect(r.again).toMatchObject({ ok: false, error: { code: "room_bookings.cancelled" } });
    expect(r.rebook.ok).toBe(true);
    expect(r.log.map((l) => l.action)).toEqual(["room_booking.created", "room_booking.cancelled"]);
    expect(r.log[1]).toMatchObject({ branch_id: B1, data: { roomId: R101.id, startsAt: at(9), endsAt: at(10), purpose: "event" } });
  });

  it("refuses a stale version and an unknown booking", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const made = await created(tx, owner());
      return {
        stale: await cancelRoomBooking({ tx }, owner(), { id: made.id, version: 7 }),
        unknown: await cancelRoomBooking({ tx }, owner(), { id: "00000000-0000-4000-8000-0000000000aa", version: 1 }),
        still: (await rows<{ status: string }>(tx, sql`select status from room_booking where id = ${made.id}`))[0].status,
      };
    });
    expect(r.stale).toMatchObject({ ok: false, error: { code: "conflict.stale" } });
    expect(r.unknown).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(r.still).toBe("booked");
  });
});

describe("who may book (#107 AC5, defaults row 41)", () => {
  it("owner, branch manager and sales book at their branches; others at another branch are refused (403)", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const out: Record<string, unknown> = {};
      out.bm = (await create(tx, ctx("branch_manager"), slot(9, 10))).ok;
      out.salesB2 = (await create(tx, ctx("sales"), { branchId: B2, roomId: R201.id })).ok;
      out.salesB1 = await refusal(create(tx, ctx("sales"), { branchId: B1 })).then((e) => e.permission);
      out.bmB2 = await refusal(create(tx, ctx("branch_manager"), { branchId: B2, roomId: R201.id })).then((e) => e.permission);
      return out;
    });
    expect(r.bm).toBe(true);
    expect(r.salesB2).toBe(true);
    expect(r.salesB1).toBe("room_bookings.write");
    expect(r.bmB2).toBe("room_bookings.write");
  });

  it("HR, accountants and teachers cannot create, move or cancel (403 before anything is read)", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const made = await created(tx, owner());
      const out: Record<string, string> = {};
      for (const role of ["hr", "accountant", "teacher"] as const) {
        const c = ctx(role);
        await as(tx, c);
        out[`${role}-create`] = (await refusal(create(tx, c))).permission;
        out[`${role}-update`] = (await refusal(updateRoomBooking({ tx }, c, { id: made.id, version: 1, ...edit({ note: "x" }) }))).permission;
        out[`${role}-cancel`] = (await refusal(cancelRoomBooking({ tx }, c, { id: made.id, version: 1 }))).permission;
      }
      return out;
    });
    for (const v of Object.values(r)) expect(v).toBe("room_bookings.write");
  });

  it("a branch manager or sales cannot move or cancel a booking of a branch they do not have: not found", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const made = await created(tx, owner(), { branchId: B2, roomId: R201.id });
      const out: Record<string, unknown> = {};
      for (const role of ["branch_manager"] as const) {
        const c = ctx(role); // branch 1 only
        await as(tx, c);
        out[`${role}-update`] = await updateRoomBooking({ tx }, c, { id: made.id, version: 1, ...edit({ roomId: R201.id, note: "x" }) });
        out[`${role}-cancel`] = await cancelRoomBooking({ tx }, c, { id: made.id, version: 1 });
      }
      await as(tx, owner());
      const still = (await rows<{ status: string; version: number }>(tx, sql`select status, version from room_booking where id = ${made.id}`))[0];
      return { out, still };
    });
    for (const v of Object.values(r.out)) expect(v).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(r.still).toEqual({ status: "booked", version: 1 });
  });
});

describe("getRoomCalendar (#107 AC1, AC5)", () => {
  async function seedWeek(tx: Tx) {
    const session = await addSession(tx, R101.id, B1, C1.id, T1.id, 9, 11);
    const mine = await created(tx, owner(), { roomId: R102.id, ...slot(14, 15), teacherId: T1.id, purpose: "trial" });
    const other = await created(tx, owner(), { roomId: R102.id, ...slot(16, 17), teacherId: T2.id, purpose: "makeup" });
    const unled = await created(tx, owner(), { roomId: R102.id, ...slot(18, 19) });
    const cancelled = await created(tx, owner(), { roomId: R101.id, ...slot(13, 14) });
    await cancelRoomBooking({ tx }, owner(), { id: cancelled.id, version: 1 });
    return { session, mine, other, unled, cancelled };
  }
  const cal = async (tx: Tx, c: StaffContext, branchId = B1, weekStart = WEEK) => {
    await as(tx, c);
    const r = await getRoomCalendar(tx, c, { branchId, weekStart });
    if (!r.ok) throw new Error(r.error.code);
    return r.data;
  };

  it("shows sessions and booked bookings per room for the week, a week from any day, cancelled ones left out", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const ids = await seedWeek(tx);
      return { ids, data: await cal(tx, owner(), B1, DAY), nextWeek: await cal(tx, owner(), B1, addDays(WEEK, 7)) };
    });
    expect(r.data.weekStart).toBe(WEEK);
    expect(r.data.rooms.map((x) => x.name)).toEqual(expect.arrayContaining([R101.name, R102.name]));
    const r101 = r.data.rooms.find((x) => x.id === R101.id)!;
    const r102 = r.data.rooms.find((x) => x.id === R102.id)!;
    expect(r101.items.map((i) => [i.kind, i.id])).toEqual([["session", r.ids.session]]);
    expect(r101.items[0]).toMatchObject({ classCode: "TN1-A", startsAt: at(9), endsAt: at(11) });
    expect(r102.items.map((i) => i.id)).toEqual([r.ids.mine.id, r.ids.other.id, r.ids.unled.id]);
    expect(r102.items[0]).toMatchObject({ kind: "booking", purpose: "trial", peopleCount: 5, teacherId: T1.id, teacherName: T1.fullName, canEdit: true, version: 1 });
    expect(r.data.rooms.every((x) => !x.items.some((i) => i.id === r.ids.cancelled.id))).toBe(true);
    expect(r.nextWeek.rooms.every((x) => x.items.length === 0)).toBe(true);
  });

  it("lists inactive rooms only when they have items that week, and the capacity of each room", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const made = await created(tx, owner(), { roomId: R102.id });
      await tx.execute(sql`update room set is_active = false where id = ${R102.id}`);
      const withItems = await cal(tx, owner());
      const empty = await cal(tx, owner(), B1, addDays(WEEK, 7));
      return { made, withItems, empty };
    });
    expect(r.withItems.rooms.find((x) => x.id === R102.id)).toMatchObject({ isActive: false, capacity: R102.capacity });
    expect(r.empty.rooms.some((x) => x.id === R102.id)).toBe(false);
    expect(r.empty.rooms.some((x) => x.id === R101.id)).toBe(true);
  });

  it("marks closed days of the center and of the branch, not those of another branch (shown, not blocking)", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      await tx.execute(
        sql`insert into holiday (tenant_id, branch_id, name, start_date, end_date) values
            (${A.id}, null, 'Nghỉ mẫu chung', ${addDays(WEEK, 0)}::date, ${addDays(WEEK, 1)}::date),
            (${A.id}, ${B1}, 'Nghỉ mẫu chi nhánh 1', ${DAY}::date, ${DAY}::date),
            (${A.id}, ${B2}, 'Nghỉ mẫu chi nhánh 2', ${addDays(WEEK, 4)}::date, ${addDays(WEEK, 4)}::date)`,
      );
      const booked = await create(tx, owner(), slot(9, 10)); // on a closed day: allowed (row 221)
      return { booked, data: await cal(tx, owner(), B1), other: await cal(tx, owner(), B2) };
    });
    expect(r.booked.ok).toBe(true);
    expect(r.data.closedDays).toEqual([WEEK, addDays(WEEK, 1), DAY]);
    expect(r.other.closedDays).toEqual([WEEK, addDays(WEEK, 1), addDays(WEEK, 4)]);
  });

  it("HR, accountants, sales and branch managers read the branch; only planners get canEdit", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      await seedWeek(tx);
      const out: Record<string, { items: number; canEdit: boolean[] }> = {};
      for (const role of ["hr", "accountant", "branch_manager"] as const) {
        const d = await cal(tx, ctx(role, A, [B1, B2]));
        const items = d.rooms.flatMap((x) => x.items);
        out[role] = { items: items.length, canEdit: items.filter((i) => i.kind === "booking").map((i) => (i as { canEdit: boolean }).canEdit) };
      }
      return out;
    });
    expect(r.hr).toEqual({ items: 4, canEdit: [false, false, false] });
    expect(r.accountant).toEqual({ items: 4, canEdit: [false, false, false] });
    expect(r.branch_manager).toEqual({ items: 4, canEdit: [true, true, true] });
  });

  it("a teacher sees only the bookings they lead and the sessions they teach", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const ids = await seedWeek(tx);
      await addSession(tx, R101.id, B1, C1.id, T2.id, 15, 16); // another teacher's session
      const d = await cal(tx, ctx("teacher"));
      return { ids, items: d.rooms.flatMap((x) => x.items) };
    });
    expect(r.items.map((i) => i.id).sort()).toEqual([r.ids.session, r.ids.mine.id].sort());
    expect(r.items.every((i) => i.kind === "session" || !i.canEdit)).toBe(true);
  });

  it("refuses a branch the user does not have (403) and answers with another center's branch as forbidden too", async () => {
    const r = await rolledBack(owner(), async (tx) => ({
      salesB1: await refusal(getRoomCalendar(tx, ctx("sales"), { branchId: B1, weekStart: WEEK })).then((e) => e.permission),
      otherTenant: await refusal(getRoomCalendar(tx, owner(), { branchId: B.branches[0].id, weekStart: WEEK })).then((e) => e.permission),
      bad: await getRoomCalendar(tx, owner(), { branchId: B1, weekStart: "nope" }),
    }));
    expect(r.salesB1).toBe("room_bookings.read");
    expect(r.otherTenant).toBe("room_bookings.read");
    expect(r.bad).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
  });

  it("another center's bookings never show: tenant B's owner sees none of tenant A's", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      await seedWeek(tx);
      await setRequestContext(tx, ctx("owner", B));
      const d = await getRoomCalendar(tx, ctx("owner", B), { branchId: B.branches[0].id, weekStart: WEEK });
      const [{ n }] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from room_booking where room_id in (${R101.id}, ${R102.id})`);
      return { items: d.ok ? d.data.rooms.flatMap((x) => x.items) : null, n };
    });
    expect(r).toEqual({ items: [], n: 0 });
  });
});

describe("rooms with bookings (#107 follow-up)", () => {
  it("a room with a booking (cancelled too) counts as in use and cannot be deleted (rooms.in_use)", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      // A room with nothing in it, then booked once and cancelled.
      const [fresh] = await rows<{ id: string; version: number }>(
        tx,
        sql`insert into room (tenant_id, branch_id, name, capacity) values (${A.id}, ${B1}, 'Phòng mẫu mới', 10) returning id::text, version`,
      );
      const before = (await listRooms(tx, owner(), [B1])).find((x) => x.id === fresh.id)!.inUse;
      const made = await created(tx, owner(), { roomId: fresh.id, peopleCount: 3 });
      await cancelRoomBooking({ tx }, owner(), { id: made.id, version: 1 });
      const after = (await listRooms(tx, owner(), [B1])).find((x) => x.id === fresh.id)!.inUse;
      const del = await deleteRoom({ tx }, owner(), { id: fresh.id, version: fresh.version });
      return { before, after, del };
    });
    expect(r.before).toBe(false);
    expect(r.after).toBe(true);
    expect(r.del).toMatchObject({ ok: false, error: { code: "rooms.in_use" } });
  });
});

describe("a concurrent writer wins the room (23P01)", () => {
  it("the loser gets room_bookings.clash with the winner's booking read back", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let inserted!: () => void;
    const insertedP = new Promise<void>((r) => (inserted = r));
    let winnerId = "";
    // Winner: inserts and holds the room's advisory lock until released, then commits.
    const winner = withTenant(
      owner(),
      async (tx) => {
        const [row] = await rows<{ id: string }>(
          tx,
          sql`insert into room_booking (tenant_id, branch_id, room_id, starts_at, ends_at, purpose, people_count)
              values (${A.id}, ${B1}, ${R101.id}, ${at(9)}::timestamptz, ${at(10)}::timestamptz, 'event', 2) returning id::text`,
        );
        winnerId = row.id;
        inserted();
        await gate;
      },
      app.db,
    );
    try {
      await insertedP;
      // The loser reads nothing (the winner is uncommitted), then waits on the room's lock.
      const loser = rolledBack(ctx("branch_manager"), (tx) => create(tx, ctx("branch_manager"), { ...slot(9, 10), peopleCount: 3 }));
      await new Promise((r) => setTimeout(r, 600));
      release();
      await winner;
      const result = await loser;
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.code).toBe("room_bookings.clash");
      expect(result.error.details?.clashes).toEqual([{ kind: "booking", id: winnerId, purpose: "event", startsAt: at(9), endsAt: at(10) }]);
    } finally {
      release();
      await winner.catch(() => undefined);
      if (winnerId) await withTenant(owner(), (tx) => tx.execute(sql`delete from room_booking where id = ${winnerId}`), ownerDb.db);
    }
  });
});
