// Room bookings (issue #107, migration 0090; defaults rows 41 and 217-221): the head count and the
// room's capacity, cancel instead of delete, who books and who reads, the clashing item a planner
// can read back, the room_booking.* audit actions and the rollback. Runs as the APP role (attacks
// included); the rollback cases run as the owner role. 0086's rules (no double booking, active
// room and teacher, busy slots) are in staff-time-rooms.test.ts.
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import type { RequestContext, UserContext } from "@/db/context";
import { writeAudit } from "@/lib/audit";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { dropAuditRowsOutside } from "./audit-rollback";
import { REAPPLY_0086, ROLLBACK_0086 } from "./rollback-0086";
import { CLEAR_0087, DOWN_0087, REAPPLY_0087, ROLLBACK_0087, UP_0087 } from "./rollback-0087";
import { CLEAR_0089, DOWN_0089, REAPPLY_0089, ROLLBACK_0089, UP_0089 } from "./rollback-0089";
import { CLEAR_0090, DOWN_0090, REAPPLY_0090, ROLLBACK_0090, UP_0090 } from "./rollback-0090";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const user = (role: StaffRole, t = A) => t.users.find((u) => u.role === role)!;
function ctx(role: StaffRole, branchIds?: string[], t = A): UserContext {
  const u = user(role, t);
  return {
    tenantId: t.id,
    userId: u.id,
    role,
    branchIds: branchIds ?? (role === "owner" ? t.branches.map((b) => b.id) : u.branchIds),
  };
}
const owner = () => ctx("owner");

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

async function rows<T>(db: Db | Tx, query: ReturnType<typeof sql>): Promise<T[]> {
  return (await db.execute(query)) as unknown as T[];
}
type PgErr = { code?: string; constraint?: string; message: string };
async function pgError(p: Promise<unknown>): Promise<PgErr> {
  try {
    await p;
  } catch (e) {
    const err = e as { message: string; cause?: { message?: string; code?: string; constraint_name?: string } };
    return { code: err.cause?.code, constraint: err.cause?.constraint_name, message: err.cause?.message ?? err.message };
  }
  throw new Error("expected the query to fail");
}
class Rollback extends Error {}
/** Run `fn` inside withTenant and roll back, so tests leave the seed intact. */
async function inRolledBack<T>(c: RequestContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  let result: T | undefined;
  try {
    await withTenant(
      c,
      async (tx) => {
        result = await fn(tx);
        throw new Rollback();
      },
      app.db,
    );
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  return result as T;
}
/** Runs `q` in a savepoint and reports the error, so the transaction can go on. */
const failsTx = (tx: Tx, q: ReturnType<typeof sql>) => pgError(tx.transaction((sp) => sp.execute(q)));
const switchTo = (tx: Tx, c: RequestContext) => setRequestContext(tx, c);

const sc = A.records.schedule;
const [T1, , T3] = sc.teachers;
const [R101, R102, R201] = sc.rooms; // capacities 12, 16, 12
const C1 = sc.classes.find((c) => c.code === "TN1-A")!; // branch 1, Phòng 101
const S1 = sc.sessions.find((s) => s.classId === C1.id && s.status === "scheduled")!;
// A Sunday: no class meets then (the seed's own bookings are on 29 November 2026).
const SUN = { starts: "2027-02-07T02:00:00Z", ends: "2027-02-07T03:00:00Z" };

const book = (
  roomId: string,
  branchId: string,
  people: number | null,
  at: { starts: string; ends: string } = SUN,
  teacherId: string | null = null,
  t = A,
) =>
  people === null
    ? sql`insert into room_booking (tenant_id, branch_id, room_id, starts_at, ends_at, purpose, teacher_id)
          values (${t.id}, ${branchId}, ${roomId}, ${at.starts}::timestamptz, ${at.ends}::timestamptz, 'meeting', ${teacherId})
          returning id::text`
    : sql`insert into room_booking (tenant_id, branch_id, room_id, starts_at, ends_at, purpose, teacher_id, people_count)
          values (${t.id}, ${branchId}, ${roomId}, ${at.starts}::timestamptz, ${at.ends}::timestamptz, 'meeting', ${teacherId}, ${people})
          returning id::text`;
const bookOk = async (tx: Tx, ...args: Parameters<typeof book>) => (await rows<{ id: string }>(tx, book(...args)))[0].id;

describe("head count and room capacity (#107 AC3)", () => {
  it("a booking says how many people, 1 to 500", async () => {
    const r = await inRolledBack(owner(), async (tx) => ({
      missing: (await failsTx(tx, book(R101.id, B1, null))).code,
      zero: (await failsTx(tx, book(R101.id, B1, 0))).constraint,
      tooMany: (await failsTx(tx, book(R101.id, B1, 501))).constraint,
      seeded: await rows<{ n: number }>(tx, sql`select people_count as n from room_booking order by starts_at, room_id`),
    }));
    expect(r.missing).toBe("23502");
    expect(r.zero).toBe("room_booking_people_count_check");
    expect(r.tooMany).toBe("room_booking_people_count_check");
    expect(r.seeded.map((x) => x.n)).toEqual(expect.arrayContaining([6, 2]));
  });

  it("refuses more people than the room holds when booked, moved to another room, given a new count or booked again", async () => {
    const r = await inRolledBack(owner(), async (tx) => {
      const full = await bookOk(tx, R101.id, B1, 12); // exactly the capacity: fine
      const over = await failsTx(tx, book(R101.id, B1, 13, { starts: "2027-02-07T04:00:00Z", ends: "2027-02-07T05:00:00Z" }));
      const raise = await failsTx(tx, sql`update room_booking set people_count = 13 where id = ${full}`);
      const big = await bookOk(tx, R102.id, B1, 14, { starts: "2027-02-07T06:00:00Z", ends: "2027-02-07T07:00:00Z" });
      const move = await failsTx(tx, sql`update room_booking set room_id = ${R101.id} where id = ${big}`);
      // The room gets smaller later: the booking stays, can be cancelled, cannot be booked again.
      await tx.execute(sql`update room set capacity = 10 where id = ${R102.id}`);
      const kept = (await rows<{ n: number }>(tx, sql`select people_count as n from room_booking where id = ${big}`))[0].n;
      const timeOnly = (
        await rows(tx, sql`update room_booking set note = 'Ghi chú (mẫu)', version = version + 1 where id = ${big} returning 1`)
      ).length;
      const cancel = (await rows(tx, sql`update room_booking set status = 'cancelled' where id = ${big} returning 1`)).length;
      const rebook = await failsTx(tx, sql`update room_booking set status = 'booked' where id = ${big}`);
      const lower = (await rows(tx, sql`update room_booking set people_count = 8 where id = ${full} returning 1`)).length;
      return { over, raise, move, kept, timeOnly, cancel, rebook, lower };
    });
    for (const k of ["over", "raise", "move", "rebook"] as const) {
      expect(r[k], k).toMatchObject({ code: "23514", constraint: "room_booking_over_capacity" });
    }
    expect(r).toMatchObject({ kept: 14, timeOnly: 1, cancel: 1, lower: 1 });
  });
});

describe("who books and who reads (#107 AC5, defaults row 41)", () => {
  it("the app never deletes a booking (cancel instead), whatever the role", async () => {
    for (const c of [owner(), ctx("branch_manager"), ctx("sales")]) {
      const e = await inRolledBack(c, (tx) => failsTx(tx, sql`delete from room_booking`));
      expect(e.code, c.role).toBe("42501");
    }
    const policies = await inRolledBack(owner(), (tx) =>
      rows<{ n: number }>(tx, sql`select count(*)::int as n from pg_policies where tablename = 'room_booking' and cmd = 'DELETE'`),
    );
    expect(policies[0].n).toBe(0);
  });

  it("owner, branch managers and sales book, move and cancel at their branches only", async () => {
    const r = await inRolledBack(owner(), async (tx) => {
      await switchTo(tx, ctx("sales", [B2]));
      const salesB2 = await bookOk(tx, R201.id, B2, 3);
      const moved = (
        await rows(tx, sql`update room_booking set starts_at = starts_at + interval '1 hour', ends_at = ends_at + interval '1 hour',
                             people_count = 4, version = version + 1 where id = ${salesB2} returning 1`)
      ).length;
      const cancelled = (await rows(tx, sql`update room_booking set status = 'cancelled' where id = ${salesB2} returning 1`)).length;
      const salesB1 = await failsTx(tx, book(R101.id, B1, 3));
      await switchTo(tx, ctx("branch_manager", [B1]));
      const bmB1 = await bookOk(tx, R101.id, B1, 3);
      const bmB2 = await failsTx(tx, book(R201.id, B2, 3, { starts: "2027-02-07T08:00:00Z", ends: "2027-02-07T09:00:00Z" }));
      // The branch is fixed (column grants): a booking cannot be carried to another branch.
      const branchMove = await failsTx(tx, sql`update room_booking set branch_id = ${B2} where id = ${bmB1}`);
      const stamp = await failsTx(tx, sql`update room_booking set created_by = null where id = ${bmB1}`);
      return { moved, cancelled, salesB1, bmB2, branchMove: branchMove.code, stamp: stamp.code };
    });
    expect(r.moved).toBe(1);
    expect(r.cancelled).toBe(1);
    expect(r.salesB1.message).toMatch(/row-level security/);
    expect(r.bmB2.message).toMatch(/row-level security/);
    expect(r.branchMove).toBe("42501");
    expect(r.stamp).toBe("42501");
  });

  it("HR, accountants and teachers only read: inserts are refused and updates touch nothing", async () => {
    const r = await inRolledBack(owner(), async (tx) => {
      const mine = await bookOk(tx, R101.id, B1, 2, SUN, T1.id);
      const out: Record<string, unknown> = {};
      for (const role of ["hr", "accountant", "teacher"] as const) {
        await switchTo(tx, ctx(role, [B1, B2]));
        out[`${role}Insert`] = (await failsTx(tx, book(R101.id, B1, 2, { starts: "2027-02-07T08:00:00Z", ends: "2027-02-07T09:00:00Z" })))
          .message;
        out[`${role}Update`] = (await rows(tx, sql`update room_booking set status = 'cancelled' where id = ${mine} returning 1`)).length;
      }
      await switchTo(tx, owner());
      out.still = (await rows<{ s: string }>(tx, sql`select status as s from room_booking where id = ${mine}`))[0].s;
      return out;
    });
    for (const role of ["hr", "accountant", "teacher"]) {
      expect(r[`${role}Insert`], role).toMatch(/row-level security/);
      expect(r[`${role}Update`], role).toBe(0);
    }
    expect(r.still).toBe("booked");
  });

  it("HR and accountants read their branches' bookings; a teacher only bookings they lead; another center none", async () => {
    const r = await inRolledBack(owner(), async (tx) => {
      const led = await bookOk(tx, R101.id, B1, 2, SUN, T1.id);
      const other = await bookOk(tx, R201.id, B2, 2, SUN, T3.id);
      const ids = async (c: RequestContext) => {
        await switchTo(tx, c);
        return (await rows<{ id: string }>(tx, sql`select id::text from room_booking where id in (${led}, ${other})`)).map((x) => x.id).sort();
      };
      const res = {
        hrB1: await ids(ctx("hr", [B1])),
        accountantB2: await ids(ctx("accountant", [B2])),
        teacher: await ids(ctx("teacher", [B1, B2])),
        led,
        other,
      };
      await switchTo(tx, owner());
      return res;
    });
    expect(r.hrB1).toEqual([r.led]);
    expect(r.accountantB2).toEqual([r.other]);
    expect(r.teacher).toEqual([r.led]);
    const seenByB = await withTenant(ctx("owner", undefined, B), (tx) =>
      rows<{ n: number }>(tx, sql`select count(*)::int as n from room_booking where tenant_id = ${A.id}`),
      app.db,
    );
    expect(seenByB[0].n).toBe(0);
  });
});

describe("a clash names the clashing item (#107 AC2)", () => {
  it("a planner refused for a session in the room reads that session and its class back (same branch)", async () => {
    const r = await inRolledBack(ctx("branch_manager", [B1]), async (tx) => {
      const refused = await failsTx(tx, book(S1.roomId!, B1, 2, { starts: S1.startsAt, ends: S1.endsAt }));
      const found = await rows<{ kind: string; id: string; class_id: string; class_name: string }>(
        tx,
        sql`select 'session' as kind, s.id::text, c.id::text as class_id, c.name as class_name
              from class_session s join class c on c.tenant_id = s.tenant_id and c.id = s.class_id
             where s.room_id = ${S1.roomId} and s.status <> 'cancelled'
               and s.starts_at < ${S1.endsAt}::timestamptz and s.ends_at > ${S1.startsAt}::timestamptz`,
      );
      return { refused, found };
    });
    expect(r.refused).toMatchObject({ code: "23P01", constraint: "room_double_booking" });
    expect(r.found).toEqual([expect.objectContaining({ kind: "session", id: S1.id, class_id: C1.id })]);
  });
});

describe("audit actions (#107 AC4)", () => {
  it("room_booking.created|updated|cancelled are stored as general entries (no restricted family)", async () => {
    const r = await inRolledBack(owner(), async (tx) => {
      const id = await bookOk(tx, R101.id, B1, 2);
      const base = { entityType: "room_booking" as const, entityId: id, branchId: B1 };
      await writeAudit(tx, {
        ...base,
        action: "room_booking.created",
        metadata: { roomId: R101.id, startsAt: "2027-02-07T02:00:00.000Z", endsAt: "2027-02-07T03:00:00.000Z", purpose: "meeting", peopleCount: 2, teacherId: null },
      });
      await writeAudit(tx, {
        ...base,
        action: "room_booking.updated",
        metadata: {
          fields: ["startsAt", "endsAt", "note"],
          moved: true,
          roomId: R101.id,
          startsAt: "2027-02-07T04:00:00.000Z",
          endsAt: "2027-02-07T05:00:00.000Z",
          peopleCount: 2,
          teacherId: null,
          previousRoomId: R101.id,
          previousStartsAt: "2027-02-07T02:00:00.000Z",
          previousEndsAt: "2027-02-07T03:00:00.000Z",
        },
      });
      await writeAudit(tx, {
        ...base,
        action: "room_booking.cancelled",
        metadata: { roomId: R101.id, startsAt: "2027-02-07T04:00:00.000Z", endsAt: "2027-02-07T05:00:00.000Z", purpose: "meeting" },
      });
      return rows<{ action: string; data: Record<string, unknown>; category: string | null }>(
        tx,
        sql`select action, data, app_audit_action_category(action) as category from audit_log
             where entity_type = 'room_booking' and entity_id = ${id} order by occurred_at, action`,
      );
    });
    expect(r.map((x) => x.action).sort()).toEqual(["room_booking.cancelled", "room_booking.created", "room_booking.updated"]);
    expect(r.every((x) => x.category === null)).toBe(true);
    const created = r.find((x) => x.action === "room_booking.created")!;
    expect(created.data).toMatchObject({ purpose: "meeting", peopleCount: 2, startsAt: "2027-02-07T02:00:00.000Z" });
    expect(created.data).not.toHaveProperty("note");
    expect(created.data).not.toHaveProperty("droppedCount");
    expect(r.find((x) => x.action === "room_booking.updated")!.data).toMatchObject({ moved: true, previousStartsAt: "2027-02-07T02:00:00.000Z" });
  });
});

// ===== Rollback ====================================================================================

describe("rollback of 0090 (drizzle/down/0090_room_bookings.sql)", () => {
  async function ownerRolledBack<T>(fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T | Error> {
    const s = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    let out: T | Error = new Error("not run");
    try {
      await s.begin(async (tx) => {
        try {
          out = await fn(tx);
        } catch (e) {
          out = e as Error;
        }
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    } finally {
      await s.end({ timeout: 5 });
    }
    return out;
  }
  const state = async (tx: postgres.TransactionSql) =>
    (
      await tx<{ col: number; del: boolean; delPolicy: number; guard: boolean; action: boolean; payAction: boolean }[]>`
        select (select count(*)::int from information_schema.columns where table_name = 'room_booking' and column_name = 'people_count') as col,
               has_table_privilege('iem_app', 'room_booking', 'DELETE') as del,
               (select count(*)::int from pg_policies where tablename = 'room_booking' and policyname = 'room_booking_plan_delete') as "delPolicy",
               (select prosrc like '%room_booking_over_capacity%' from pg_proc where proname = 'room_booking_guard') as guard,
               (select pg_get_constraintdef(oid) like '%room_booking.created%' from pg_constraint where conname = 'audit_log_action_check') as action,
               (select pg_get_constraintdef(oid) like '%pay_rate.created%' from pg_constraint where conname = 'audit_log_action_check') as "payAction"`
    )[0];
  const entry = (tx: postgres.TransactionSql) => tx`
    insert into audit_log (tenant_id, branch_id, actor_type, action, entity_type, entity_id)
    values (${A.id}, ${B1}, 'system', 'room_booking.cancelled', 'room_booking', ${crypto.randomUUID()})`;

  it("refuses while a room booking audit entry exists", async () => {
    const err = await ownerRolledBack(async (tx) => {
      await tx`alter table audit_log no force row level security`;
      await entry(tx);
      await tx`alter table audit_log force row level security`;
      await tx.unsafe(DOWN_0090);
      return "ran";
    });
    expect((err as Error).message).toMatch(/remove them by hand before rolling back 0090/);
  });

  it("restores 0086's guard, the app's DELETE and its policy, drops the head count and the actions; the up file restores them", async () => {
    const out = await ownerRolledBack(async (tx) => {
      const before = await state(tx);
      await tx.unsafe(CLEAR_0090);
      await dropAuditRowsOutside(tx, DOWN_0090); // rows other files committed with newer actions would fail the restored CHECK
      await tx.unsafe(DOWN_0090);
      const down = await state(tx);
      // FORCE RLS applies to the owner role too: lifted to count (same rolled-back transaction).
      await tx`alter table room_booking no force row level security`;
      const [{ n }] = await tx<{ n: number }[]>`select count(*)::int as n from room_booking`;
      await tx.unsafe(UP_0090);
      const up = await state(tx);
      const [{ n: after }] = await tx<{ n: number }[]>`select count(*)::int as n from room_booking where people_count = 1`;
      await tx`alter table room_booking force row level security`;
      return { before, down, up, n, after };
    });
    if (out instanceof Error) throw out;
    expect(out.before).toEqual({ col: 1, del: false, delPolicy: 0, guard: true, action: true, payAction: true });
    // The down file restores 0089's audit list verbatim (pay_rate.* stay; 0090 lands after 0089).
    expect(out.down).toEqual({ col: 0, del: true, delPolicy: 1, guard: false, action: false, payAction: true });
    expect(out.up).toEqual(out.before);
    expect(out.n).toBeGreaterThan(0); // bookings stay
    expect(out.after).toBe(out.n); // and get 1 person again
  });

  it("ROLLBACK_0090 clears and rolls back; ROLLBACK_0089 / ROLLBACK_0087 / ROLLBACK_0086 roll 0090 back first and REAPPLY_0089 / REAPPLY_0087 / REAPPLY_0086 re-apply it last", async () => {
    const out = await ownerRolledBack(async (tx) => {
      await tx`alter table audit_log no force row level security`;
      await entry(tx);
      await tx`alter table audit_log force row level security`;
      const before = await state(tx);
      await tx.unsafe(ROLLBACK_0090);
      const at0089 = await state(tx);
      await tx.unsafe(REAPPLY_0090);
      const again = await state(tx);
      await tx.unsafe(ROLLBACK_0089);
      const at0087 = await state(tx);
      await tx.unsafe(REAPPLY_0089);
      const again0 = await state(tx);
      await tx.unsafe(ROLLBACK_0087);
      const at0086 = await state(tx);
      await tx.unsafe(REAPPLY_0087);
      const again1 = await state(tx);
      await tx.unsafe(ROLLBACK_0086);
      const [{ n }] = await tx<{ n: number }[]>`select count(*)::int as n from pg_class where relname = 'room_booking'`;
      await tx.unsafe(REAPPLY_0086);
      return { before, at0089, again, at0087, again0, at0086, again1, n, up: await state(tx) };
    });
    if (out instanceof Error) throw out;
    expect(out.at0089).toEqual({ col: 0, del: true, delPolicy: 1, guard: false, action: false, payAction: true });
    expect(out.again).toEqual(out.before);
    expect(out.at0087).toEqual({ col: 0, del: true, delPolicy: 1, guard: false, action: false, payAction: false });
    expect(out.again0).toEqual(out.before);
    expect(out.at0086).toMatchObject({ col: 0, del: true, delPolicy: 1, guard: false, action: false });
    expect(out.again1).toEqual(out.before);
    expect(out.n).toBe(0); // 0086's table: 0086 is rolled back too
    expect(out.up).toEqual(out.before);
  });

  it("is chained newest first: ROLLBACK_0087 starts with ROLLBACK_0090 and REAPPLY_0087 ends with REAPPLY_0090", () => {
    expect(ROLLBACK_0087.startsWith(`${ROLLBACK_0090}\n`)).toBe(true);
    expect(REAPPLY_0087.endsWith(`\n${REAPPLY_0090}`)).toBe(true);
    expect(ROLLBACK_0089).toBe(`${ROLLBACK_0090}\n${CLEAR_0089}\n${DOWN_0089}`);
    expect(REAPPLY_0089).toBe(`${UP_0089}\n${REAPPLY_0090}`);
    expect(ROLLBACK_0087).toBe(`${ROLLBACK_0089}\n${CLEAR_0087}\n${DOWN_0087}`);
    expect(REAPPLY_0087).toBe(`${UP_0087}\n${REAPPLY_0089}`);
    expect(ROLLBACK_0086.startsWith(`${ROLLBACK_0090}\n`)).toBe(true);
    expect(REAPPLY_0086.endsWith(`\n${REAPPLY_0090}`)).toBe(true);
  });
});
