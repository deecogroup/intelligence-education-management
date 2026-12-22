// Schema v3 part 5 (issue #76, migration 0086): teacher availability, leave requests and their
// per-branch parts, the substitution log, room bookings with the no-double-booking rule, the
// busy-slot projection that never says "leave" (defaults row 35), and make-up and trial roster
// places. Runs as the APP role (attacks included); the rollback case runs as the owner role. The
// generic checks (forced RLS, tenant-led indexes, rows in both tenants and none of the other,
// branch isolation of reads and writes) run in tenancy.test.ts and branch-isolation.test.ts.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { anonymousContext, type RequestContext, type UserContext } from "@/db/context";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { DOWN_0085, UP_0085 } from "./rollback-0085";
import { DOWN_0086, REAPPLY_0086, ROLLBACK_0086 } from "./rollback-0086";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const user = (role: StaffRole, t = A) => t.users.find((u) => u.role === role)!;

/** Context of a seed user: owners get every branch, others their user_branch rows. */
function ctx(role: StaffRole, overrides: Partial<UserContext> = {}, t = A): UserContext {
  const u = user(role, t);
  return {
    tenantId: t.id,
    userId: u.id,
    role,
    branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds,
    ...overrides,
  };
}
const owner = () => ctx("owner");
/** The seed teacher login (branches 1 and 2); its profile is teacher 1 (home branch 1). */
const teacherCtx = () => ctx("teacher");
/** The seed branch manager holds branch 1 only; the same login placed at branch 2 only. */
const bmB1 = () => ctx("branch_manager");
const bmB2 = () => ctx("branch_manager", { branchIds: [B2] });
const hrB1 = () => ctx("hr", { branchIds: [B1] });
const hrB2 = () => ctx("hr", { branchIds: [B2] });

let app: { db: Db; close: () => Promise<void> };
let ownerDb: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 3 });
  ownerDb = createDb(process.env.DATABASE_OWNER_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
  await ownerDb?.close();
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
async function inRolledBack<T>(c: RequestContext, fn: (tx: Tx) => Promise<T>, db?: Db): Promise<T> {
  let result: T | undefined;
  try {
    await withTenant(
      c,
      async (tx) => {
        result = await fn(tx);
        throw new Rollback();
      },
      db ?? app.db,
    );
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  return result as T;
}
/** Runs `q` in a savepoint and reports the error, so the transaction can go on. */
const failsTx = (tx: Tx, q: ReturnType<typeof sql>) => pgError(tx.transaction((sp) => sp.execute(q)));
const failsIn = (c: RequestContext, q: ReturnType<typeof sql>) => pgError(inRolledBack(c, (tx) => tx.execute(q)));
const n = async (tx: Tx, q: ReturnType<typeof sql>) => (await rows<{ n: number }>(tx, q))[0].n;
const switchTo = (tx: Tx, c: RequestContext) => setRequestContext(tx, c);

const sc = A.records.schedule;
const [T1, T2, T3] = sc.teachers;
const cls = (code: string) => sc.classes.find((c) => c.code === code)!;
const C1 = cls("TN1-A"); // branch 1, teacher 1, Phòng 101, Monday and Wednesday 18:00
const S1 = sc.sessions.find((s) => s.classId === C1.id && s.status === "scheduled")!;
const [R101, R102, R201] = sc.rooms;
const localDay = (iso: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh" }).format(new Date(iso));
const plus = (iso: string, minutes: number) => new Date(new Date(iso).getTime() + minutes * 60_000).toISOString();

const insertAvailability = (teacherId: string, branchId: string, weekday = 3, t = A) =>
  sql`insert into teacher_availability (tenant_id, teacher_id, branch_id, weekday, kind, start_time, end_time, valid_from)
      values (${t.id}, ${teacherId}, ${branchId}, ${weekday}, 'available', '13:00', '17:00', '2027-01-01') returning id`;
const book = (roomId: string, branchId: string, startsAt: string, endsAt: string, teacherId: string | null = null) =>
  sql`insert into room_booking (tenant_id, branch_id, room_id, starts_at, ends_at, purpose, teacher_id, people_count)
      values (${A.id}, ${branchId}, ${roomId}, ${startsAt}::timestamptz, ${endsAt}::timestamptz, 'placement_test', ${teacherId}, 1)
      returning id::text`;
const submit = (teacherId: string, from: string, to: string, reason: string | null = "Khám sức khoẻ (mẫu)") =>
  sql`select leave_request_id::text, leave_request_part_id::text, branch_id::text
      from app_leave_request_submit(${teacherId}::uuid, ${from}::date, ${to}::date, null::time, null::time, ${reason})`;
type Part = { leave_request_id: string; leave_request_part_id: string; branch_id: string };
const system = (): RequestContext => ({ actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] });
/** Runs `fn` in a committed transaction at another isolation level, in the context `c`. */
const atIsolation = <T>(c: RequestContext, level: "repeatable read" | "serializable", fn: (tx: Tx) => Promise<T>) =>
  app.db.transaction(
    async (tx) => {
      await setRequestContext(tx, c);
      return fn(tx);
    },
    { isolationLevel: level },
  );
/** A promise and the function that resolves it (two-connection tests). */
const gate = () => {
  let open!: () => void;
  const opened = new Promise<void>((res) => (open = res));
  return { open, opened };
};
const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));
/** The seeded leave of teacher 1 (11-15 January 2027): one pending part at each branch. */
const seededLeave = () =>
  withTenant(
    owner(),
    (tx) =>
      rows<{ id: string; part_b1: string; part_b2: string }>(
        tx,
        sql`select r.id::text,
                   (select p.id::text from leave_request_part p where p.leave_request_id = r.id and p.branch_id = ${B1}) as part_b1,
                   (select p.id::text from leave_request_part p where p.leave_request_id = r.id and p.branch_id = ${B2}) as part_b2
            from leave_request r where r.teacher_id = ${T1.id}`,
      ),
    app.db,
  ).then((r) => r[0]);

// ---------------------------------------------------------------------------------------------
describe("teacher availability (#76 AC1)", () => {
  it("a teacher writes, changes and removes their own rows and reads only their own", async () => {
    const r = await inRolledBack(teacherCtx(), async (tx) => {
      const [row] = await rows<{ id: string }>(tx, insertAvailability(T1.id, B1));
      const upd = await rows(tx, sql`update teacher_availability set end_time = '18:00', version = version + 1 where id = ${row.id} returning 1`);
      const seen = await rows<{ teacher_id: string }>(tx, sql`select teacher_id::text from teacher_availability`);
      const del = await rows(tx, sql`delete from teacher_availability where id = ${row.id} returning 1`);
      return { upd: upd.length, teachers: [...new Set(seen.map((x) => x.teacher_id))], del: del.length };
    });
    expect(r).toEqual({ upd: 1, teachers: [T1.id], del: 1 });
  });

  it("attack: a teacher cannot write another teacher's availability (insert refused, others' rows untouchable)", async () => {
    expect((await failsIn(teacherCtx(), insertAvailability(T2.id, B1))).message).toMatch(/row-level security/);
    const r = await inRolledBack(teacherCtx(), async (tx) => ({
      upd: (await rows(tx, sql`update teacher_availability set end_time = '23:00' where teacher_id = ${T3.id} returning 1`)).length,
      del: (await rows(tx, sql`delete from teacher_availability where teacher_id = ${T2.id} returning 1`)).length,
    }));
    expect(r).toEqual({ upd: 0, del: 0 });
    const still = await withTenant(owner(), (tx) => n(tx, sql`select count(*)::int as n from teacher_availability where teacher_id in (${T2.id}, ${T3.id})`), app.db);
    expect(still).toBeGreaterThan(0);
  });

  it("the owner, HR and branch managers write for teachers of their branches; sales and accountants do not", async () => {
    for (const c of [owner(), ctx("hr"), bmB1()]) {
      const r = await inRolledBack(c, (tx) => rows(tx, insertAvailability(T2.id, B1)));
      expect(r, c.role).toHaveLength(1);
    }
    // The branch manager of branch 1 cannot write at branch 2 (teacher 3 teaches there only).
    expect((await failsIn(bmB1(), insertAvailability(T3.id, B2))).message).toMatch(/row-level security/);
    for (const role of ["sales", "accountant"] as const) {
      expect((await failsIn(ctx(role, { branchIds: [B1, B2] }), insertAvailability(T2.id, B1))).message, role).toMatch(/row-level security/);
    }
  });

  it("only at a branch the teacher teaches at; times fit the kind; teacher and branch are fixed", async () => {
    expect((await failsIn(owner(), insertAvailability(T2.id, B2))).constraint).toBe("teacher_availability_teacher_branch_fk");
    const r = await inRolledBack(owner(), async (tx) => ({
      dayOff: (await rows(tx, sql`insert into teacher_availability (tenant_id, teacher_id, branch_id, weekday, kind, valid_from)
          values (${A.id}, ${T1.id}, ${B2}, 7, 'day_off', '2027-01-01') returning 1`)).length,
      noTimes: (await failsTx(tx, sql`insert into teacher_availability (tenant_id, teacher_id, branch_id, weekday, kind, valid_from)
          values (${A.id}, ${T1.id}, ${B2}, 1, 'available', '2027-01-01')`)).constraint,
      backwards: (await failsTx(tx, sql`insert into teacher_availability (tenant_id, teacher_id, branch_id, weekday, kind, start_time, end_time, valid_from)
          values (${A.id}, ${T1.id}, ${B2}, 1, 'available', '12:00', '08:00', '2027-01-01')`)).constraint,
      move: (await failsTx(tx, sql`update teacher_availability set branch_id = ${B2} where teacher_id = ${T1.id}`)).message,
      reassign: (await failsTx(tx, sql`update teacher_availability set teacher_id = ${T2.id} where teacher_id = ${T1.id}`)).message,
    }));
    expect(r).toEqual({
      dayOff: 1,
      noTimes: "teacher_availability_times_check",
      backwards: "teacher_availability_times_check",
      move: expect.stringMatching(/permission denied for table teacher_availability/),
      reassign: expect.stringMatching(/permission denied for table teacher_availability/),
    });
  });

  it("removing a teacher from a branch removes their availability there", async () => {
    const r = await inRolledBack(owner(), async (tx) => {
      await tx.execute(sql`insert into teacher_branch (tenant_id, teacher_id, branch_id) values (${A.id}, ${T2.id}, ${B2})`);
      await tx.execute(insertAvailability(T2.id, B2));
      await tx.execute(sql`delete from teacher_branch where teacher_id = ${T2.id} and branch_id = ${B2}`);
      return n(tx, sql`select count(*)::int as n from teacher_availability where teacher_id = ${T2.id} and branch_id = ${B2}`);
    });
    expect(r).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------
describe("leave requests and their parts (#76 AC2, AC3; defaults rows 35 and 54)", () => {
  it("a request gets one pending part per branch with sessions that week, else one at the home branch (row 54)", async () => {
    const r = await inRolledBack(teacherCtx(), async (tx) => {
      // Teacher 1: Monday/Wednesday at branch 1 (TN1-A), Friday at branch 2 (TN1-B).
      const week = await rows<Part>(tx, submit(T1.id, "2027-01-18", "2027-01-22"));
      const sunday = await rows<Part>(tx, submit(T1.id, "2027-01-24", "2027-01-24", "  "));
      const [req] = await rows<{ reason: string | null; created_by: string; home: string; status: string }>(
        tx,
        sql`select reason, created_by::text, home_branch_id::text as home, status from leave_request where id = ${sunday[0].leave_request_id}`,
      );
      const parts = await rows<{ status: string; decided_at: string | null }>(
        tx,
        sql`select status, decided_at from leave_request_part where leave_request_id = ${week[0].leave_request_id}`,
      );
      return { week: week.map((p) => p.branch_id).sort(), sunday: sunday.map((p) => p.branch_id), req, parts };
    });
    expect(r.week).toEqual([B1, B2].sort());
    expect(r.sunday).toEqual([B1]);
    expect(r.req).toEqual({ reason: null, created_by: user("teacher").id, home: B1, status: "active" });
    expect(r.parts).toEqual([
      { status: "pending", decided_at: null },
      { status: "pending", decided_at: null },
    ]);
  });

  it("who may submit: the teacher, the owner, HR and the home-branch manager; not another teacher, sales or a manager elsewhere", async () => {
    for (const c of [owner(), hrB1(), bmB1()]) {
      expect(await inRolledBack(c, (tx) => rows(tx, submit(T1.id, "2027-01-24", "2027-01-24"))), c.role).toHaveLength(1);
    }
    for (const c of [teacherCtx(), ctx("sales", { branchIds: [B1, B2] }), bmB2(), ctx("accountant")]) {
      // The teacher login is teacher 1; teacher 2 is someone else.
      expect((await failsIn(c, submit(T2.id, "2027-01-24", "2027-01-24"))).constraint, c.role).toBe("leave_submit_role");
    }
    expect((await failsIn(teacherCtx(), submit(T1.id, "2027-01-24", "2027-01-20"))).constraint).toBe("leave_submit_dates");
  });

  it("the app writes no request or part itself and cannot change dates or reason", async () => {
    const leave = await seededLeave();
    for (const q of [
      sql`insert into leave_request (tenant_id, teacher_id, home_branch_id, starts_on, ends_on) values (${A.id}, ${T1.id}, ${B1}, '2027-02-01', '2027-02-01')`,
      sql`insert into leave_request_part (tenant_id, leave_request_id, teacher_id, home_branch_id, branch_id) values (${A.id}, ${leave.id}, ${T1.id}, ${B1}, ${B1})`,
      sql`update leave_request set reason = 'khác' where id = ${leave.id}`,
      sql`update leave_request set ends_on = '2027-02-01' where id = ${leave.id}`,
      sql`update leave_request_part set decided_by = ${user("owner").id} where id = ${leave.part_b1}`,
      sql`delete from leave_request_part where id = ${leave.part_b1}`,
      sql`delete from leave_request where id = ${leave.id}`,
    ]) {
      expect((await failsIn(owner(), q)).message).toMatch(/permission denied for table leave_request/);
    }
  });

  it("attack (row 35): staff of another branch, sales and accountants never read the request or its reason", async () => {
    const r = await inRolledBack(teacherCtx(), async (tx) => {
      const [sunday] = await rows<Part>(tx, submit(T1.id, "2027-01-24", "2027-01-24")); // part at branch 1 only
      const seen = async (c: RequestContext) => {
        await switchTo(tx, c);
        return {
          requests: await n(tx, sql`select count(*)::int as n from leave_request where id = ${sunday.leave_request_id}`),
          reasons: await n(tx, sql`select count(*)::int as n from leave_request where reason = 'Khám sức khoẻ (mẫu)'`),
          parts: await n(tx, sql`select count(*)::int as n from leave_request_part where leave_request_id = ${sunday.leave_request_id}`),
          viaFunction: await n(tx, sql`select count(*)::int as n from app_leave_request_parts(${sunday.leave_request_id}::uuid)`),
        };
      };
      return {
        bmB2: await seen(bmB2()),
        hrB2: await seen(hrB2()),
        sales: await seen(ctx("sales", { branchIds: [B1, B2] })),
        accountant: await seen(ctx("accountant")),
        bmB1: await seen(bmB1()),
      };
    });
    const nothing = { requests: 0, reasons: 0, parts: 0, viaFunction: 0 };
    expect(r.bmB2).toEqual(nothing);
    expect(r.hrB2).toEqual(nothing);
    expect(r.sales).toEqual(nothing);
    expect(r.accountant).toEqual(nothing);
    // The manager of the affected branch reads the request with its reason, and their part.
    expect(r.bmB1).toEqual({ requests: 1, reasons: 1, parts: 1, viaFunction: 1 });
  });

  it("each part is read by managers of its branch; HR of the home branch, the owner and the teacher get every part", async () => {
    const leave = await seededLeave();
    const parts = (c: RequestContext) =>
      withTenant(
        c,
        async (tx) => ({
          table: (await rows<{ b: string }>(tx, sql`select branch_id::text as b from leave_request_part where leave_request_id = ${leave.id} order by 1`)).map((x) => x.b),
          fn: (await rows<{ b: string }>(tx, sql`select branch_id::text as b from app_leave_request_parts(${leave.id}::uuid) order by 1`)).map((x) => x.b),
          request: await n(tx, sql`select count(*)::int as n from leave_request where id = ${leave.id}`),
        }),
        app.db,
      );
    const both = [B1, B2].sort();
    expect(await parts(bmB1())).toEqual({ table: [B1], fn: [B1], request: 1 });
    expect(await parts(bmB2())).toEqual({ table: [B2], fn: [B2], request: 1 });
    expect(await parts(hrB1())).toEqual({ table: [B1], fn: both, request: 1 }); // home branch: the whole request
    expect(await parts(hrB2())).toEqual({ table: [B2], fn: [B2], request: 1 }); // an affected branch only
    expect(await parts(owner())).toEqual({ table: both, fn: both, request: 1 });
    expect(await parts(teacherCtx())).toEqual({ table: both, fn: both, request: 1 });
    expect(await parts({ ...teacherCtx(), branchIds: [B1] })).toEqual({ table: [B1], fn: both, request: 1 });
  });

  it("attack: a branch manager cannot decide another branch's part; HR and the teacher decide none", async () => {
    const leave = await seededLeave();
    const decide = (id: string) => sql`update leave_request_part set status = 'approved' where id = ${id} returning 1`;
    const attempts: [UserContext, string][] = [
      [bmB1(), leave.part_b2],
      [{ ...bmB1(), branchIds: [B1] }, leave.part_b2],
      [ctx("hr"), leave.part_b1],
      [teacherCtx(), leave.part_b1],
      [ctx("sales", { branchIds: [B1, B2] }), leave.part_b2],
    ];
    for (const [c, id] of attempts) {
      expect(await inRolledBack(c, (tx) => rows(tx, decide(id))), `${c.role} ${c.branchIds}`).toEqual([]);
    }
    expect(await inRolledBack(bmB2(), (tx) => rows(tx, decide(leave.part_b2)))).toHaveLength(1);
  });

  it("a decision is stamped by the database, never goes back to pending, and stops when the request is withdrawn", async () => {
    const leave = await seededLeave();
    const r = await inRolledBack(bmB1(), async (tx) => {
      const [d] = await rows<{ by: string; at: string | null }>(
        tx,
        sql`update leave_request_part set status = 'declined', note = 'Thiếu người dạy thay (mẫu)', version = version + 1
            where id = ${leave.part_b1} returning decided_by::text as by, decided_at::text as at`,
      );
      const noteOnly = await rows<{ by: string }>(tx, sql`update leave_request_part set note = 'Đã báo (mẫu)' where id = ${leave.part_b1} returning decided_by::text as by`);
      const back = await failsTx(tx, sql`update leave_request_part set status = 'pending' where id = ${leave.part_b1}`);
      await switchTo(tx, teacherCtx());
      const withdrawn = await rows<{ at: string | null }>(tx, sql`update leave_request set status = 'withdrawn' where id = ${leave.id} returning withdrawn_at::text as at`);
      const again = await failsTx(tx, sql`update leave_request set status = 'active' where id = ${leave.id}`);
      await switchTo(tx, bmB1());
      const frozen = await failsTx(tx, sql`update leave_request_part set status = 'approved' where id = ${leave.part_b1}`);
      return { d, noteOnly: noteOnly[0].by, back: back.constraint, withdrawn: withdrawn[0].at !== null, again: again.constraint, frozen: frozen.constraint };
    });
    expect(r).toEqual({
      d: { by: user("branch_manager").id, at: expect.any(String) },
      noteOnly: user("branch_manager").id,
      back: "leave_request_part_decided",
      withdrawn: true,
      again: "leave_request_withdraw_only",
      frozen: "leave_request_part_withdrawn",
    });
  });

  it("who withdraws: the teacher, the owner and HR of the home branch; not a branch manager", async () => {
    const leave = await seededLeave();
    const withdraw = sql`update leave_request set status = 'withdrawn' where id = ${leave.id} returning 1`;
    for (const c of [teacherCtx(), owner(), hrB1()]) expect(await inRolledBack(c, (tx) => rows(tx, withdraw)), c.role).toHaveLength(1);
    for (const c of [bmB1(), bmB2(), hrB2()]) expect(await inRolledBack(c, (tx) => rows(tx, withdraw)), `${c.role} ${c.branchIds}`).toEqual([]);
  });

  it("attack (row 35): an approved part makes the teacher busy for whole days; other branches see 'busy' only", async () => {
    const r = await inRolledBack(teacherCtx(), async (tx) => {
      const [sunday] = await rows<Part>(tx, submit(T1.id, "2027-01-24", "2027-01-24", "Ốm (mẫu)"));
      const slots = () =>
        rows<{ branch_id: string; starts_at: string; ends_at: string }>(
          tx,
          sql`select branch_id::text, to_char(starts_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI') as starts_at,
                     to_char(ends_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI') as ends_at
              from teacher_busy_slot where teacher_id = ${T1.id} and starts_at >= '2027-01-23T17:00Z' and ends_at <= '2027-01-24T17:00Z'`,
        );
      const pending = await slots();
      await switchTo(tx, bmB1());
      await tx.execute(sql`update leave_request_part set status = 'approved' where id = ${sunday.leave_request_part_id}`);
      await switchTo(tx, bmB2());
      const otherBranch = await slots();
      const sourceType = await failsTx(tx, sql`select source_type from teacher_busy_slot limit 1`);
      const sourceId = await failsTx(tx, sql`select source_id from teacher_busy_slot limit 1`);
      const timetable = await rows<{ kind: string; branch_id: string; class_session_id: string | null }>(
        tx,
        sql`select kind, branch_id::text, class_session_id from app_teacher_timetable(${T1.id}::uuid, '2027-01-23T17:00Z', '2027-01-24T17:00Z')`,
      );
      const reason = await n(tx, sql`select count(*)::int as n from leave_request where id = ${sunday.leave_request_id}`);
      await switchTo(tx, bmB1());
      await tx.execute(sql`update leave_request_part set status = 'declined' where id = ${sunday.leave_request_part_id}`);
      const declined = await slots();
      await tx.execute(sql`update leave_request_part set status = 'approved' where id = ${sunday.leave_request_part_id}`);
      await switchTo(tx, teacherCtx());
      await tx.execute(sql`update leave_request set status = 'withdrawn' where id = ${sunday.leave_request_id}`);
      const withdrawn = await slots();
      return { pending, otherBranch, sourceType: sourceType.message, sourceId: sourceId.message, timetable, reason, declined, withdrawn };
    });
    expect(r.pending).toEqual([]);
    // Sunday 24 January 2027, 00:00-24:00 in Ho Chi Minh City (UTC+7).
    expect(r.otherBranch).toEqual([{ branch_id: B1, starts_at: "2027-01-23T17:00", ends_at: "2027-01-24T17:00" }]);
    expect(r.sourceType).toMatch(/permission denied for table teacher_busy_slot/);
    expect(r.sourceId).toMatch(/permission denied for table teacher_busy_slot/);
    expect(r.timetable).toEqual([{ kind: "busy", branch_id: B1, class_session_id: null }]);
    expect(r.reason).toBe(0);
    expect(r.declined).toEqual([]);
    expect(r.withdrawn).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
describe("definers answer signed-in staff only (PR #298 review B1)", () => {
  // class_session_portal_read (0015) is TO iem_owner for the anonymous actor, so a definer that
  // reads class_session without an actor check would hand portal pages every session.
  const wide = sql`select count(*)::int as n from app_teacher_timetable(${T1.id}::uuid, '2026-01-01T00:00Z', '2028-01-01T00:00Z')`;
  const sessionRows = sql`select count(*)::int as n from app_teacher_timetable(${T1.id}::uuid, '2026-01-01T00:00Z', '2028-01-01T00:00Z')
                          where class_session_id is not null`;

  it("attack: the anonymous (portal) actor and the system actor get no timetable rows; staff still do", async () => {
    const leave = await seededLeave();
    const probe = (c: RequestContext) =>
      inRolledBack(c, async (tx) => ({
        timetable: await n(tx, wide),
        sessions: await n(tx, sessionRows),
        parts: await n(tx, sql`select count(*)::int as n from app_leave_request_parts(${leave.id}::uuid)`),
      }));
    for (const c of [anonymousContext(A.id), system()]) {
      expect(await probe(c), c.actorType).toEqual({ timetable: 0, sessions: 0, parts: 0 });
      expect((await failsIn(c, submit(T1.id, "2027-01-24", "2027-01-24"))).constraint, c.actorType).toBe("leave_submit_role");
    }
    const staff = await probe(owner());
    expect(staff.sessions).toBeGreaterThan(0);
    expect(staff.parts).toBe(2);
  });

  it("the anonymous actor cannot widen it with the reader marker either", async () => {
    const leave = await seededLeave();
    const r = await inRolledBack(anonymousContext(A.id), async (tx) => {
      await tx.execute(sql`select set_config('app.leave_request_reader', 'on', true)`);
      return {
        timetable: await n(tx, wide),
        parts: await n(tx, sql`select count(*)::int as n from app_leave_request_parts(${leave.id}::uuid)`),
      };
    });
    expect(r).toEqual({ timetable: 0, parts: 0 });
  });
});

describe("leave: the reader marker and concurrency (PR #298 review N1, B2)", () => {
  it("attack (N1): a branch-2 manager who sets app.leave_request_reader = 'on' still reads only branch 2's part", async () => {
    const leave = await seededLeave();
    const r = await inRolledBack(bmB2(), async (tx) => {
      await tx.execute(sql`select set_config('app.leave_request_reader', 'on', true)`);
      const fn = (await rows<{ b: string }>(tx, sql`select branch_id::text as b from app_leave_request_parts(${leave.id}::uuid)`)).map((x) => x.b);
      const table = (await rows<{ b: string }>(tx, sql`select branch_id::text as b from leave_request_part where leave_request_id = ${leave.id}`)).map((x) => x.b);
      const after = (await rows<{ v: string }>(tx, sql`select current_setting('app.leave_request_reader', true) as v`))[0].v;
      return { fn, table, after };
    });
    expect(r).toEqual({ fn: [B2], table: [B2], after: "on" }); // the caller's own value is put back
  });

  it("refused outside READ COMMITTED: a decision or a withdrawal at REPEATABLE READ or SERIALIZABLE", async () => {
    const leave = await seededLeave();
    for (const level of ["repeatable read", "serializable"] as const) {
      const decide = await pgError(atIsolation(bmB1(), level, (tx) => tx.execute(sql`update leave_request_part set status = 'approved' where id = ${leave.part_b1}`)));
      const withdraw = await pgError(atIsolation(teacherCtx(), level, (tx) => tx.execute(sql`update leave_request set status = 'withdrawn' where id = ${leave.id}`)));
      expect([decide.code, decide.constraint, withdraw.code, withdraw.constraint], level).toEqual(["55000", "leave_request_isolation", "55000", "leave_request_isolation"]);
    }
  });

  it("concurrency (B2): a decision and a withdrawal of one request wait for each other, in both orders; no slot outlives the request", async () => {
    // Sundays with no session of teacher 1: one part, at the home branch (defaults row 54).
    const rounds = [
      { first: "decide", day: "2027-03-07", utcStart: "2027-03-06T17:00Z" },
      { first: "withdraw", day: "2027-03-14", utcStart: "2027-03-13T17:00Z" },
    ] as const;
    const made: string[] = [];
    const approve = (id: string) => sql`update leave_request_part set status = 'approved', version = version + 1 where id = ${id}`;
    const withdraw = (id: string) => sql`update leave_request set status = 'withdrawn', version = version + 1 where id = ${id}`;
    const settle = (p: Promise<unknown>) =>
      p.then(
        () => ({ ok: true as const, at: Date.now(), code: undefined as string | undefined, constraint: undefined as string | undefined }),
        (e: unknown) => {
          const c = (e as { cause?: { code?: string; constraint_name?: string } }).cause;
          return { ok: false as const, at: Date.now(), code: c?.code, constraint: c?.constraint_name };
        },
      );
    try {
      for (const round of rounds) {
        const [part] = await withTenant(teacherCtx(), (tx) => rows<Part>(tx, submit(T1.id, round.day, round.day, null)), app.db);
        made.push(part.leave_request_id);
        expect(part.branch_id, round.day).toBe(B1);
        const g = gate();
        let firstDone = 0;
        const firstTx = withTenant(
          round.first === "decide" ? bmB1() : teacherCtx(),
          async (tx) => {
            await tx.execute(round.first === "decide" ? approve(part.leave_request_part_id) : withdraw(part.leave_request_id));
            g.open();
            await sleep(400);
            firstDone = Date.now();
          },
          app.db,
        );
        await g.opened;
        const second = settle(
          withTenant(
            round.first === "decide" ? teacherCtx() : bmB1(),
            (tx) => tx.execute(round.first === "decide" ? withdraw(part.leave_request_id) : approve(part.leave_request_part_id)),
            app.db,
          ),
        );
        await firstTx;
        const res = await second;
        expect(res.at, round.first).toBeGreaterThanOrEqual(firstDone); // it waited for the first to commit
        const state = await withTenant(
          owner(),
          async (tx) => ({
            request: (await rows<{ s: string }>(tx, sql`select status as s from leave_request where id = ${part.leave_request_id}`))[0].s,
            part: (await rows<{ s: string }>(tx, sql`select status as s from leave_request_part where id = ${part.leave_request_part_id}`))[0].s,
            slots: await n(
              tx,
              sql`select count(*)::int as n from teacher_busy_slot where teacher_id = ${T1.id}
                   and starts_at = ${round.utcStart}::timestamptz and ends_at = ${round.utcStart}::timestamptz + interval '24 hours'`,
            ),
          }),
          app.db,
        );
        if (round.first === "decide") {
          // Approved, then withdrawn: the withdrawal saw the committed approval and freed the day.
          expect(res).toMatchObject({ ok: true });
          expect(state).toEqual({ request: "withdrawn", part: "approved", slots: 0 });
        } else {
          // Withdrawn first: the decision re-read the request after the lock and was refused.
          expect(res).toMatchObject({ ok: false, code: "23514", constraint: "leave_request_part_withdrawn" });
          expect(state).toEqual({ request: "withdrawn", part: "pending", slots: 0 });
        }
      }

      // Multi-part round: a week with sessions at both branches gives one part per branch. Branch 1's
      // manager approves first and holds the request's lock; the teacher's withdrawal and branch 2's
      // approval both wait for it. Whatever order the waiters get the lock in, the withdrawal succeeds,
      // branch 2's decision either lands before it (approved, slot then removed) or is refused
      // (leave_request_part_withdrawn), and no slot of either part outlives the request.
      const parts = await withTenant(teacherCtx(), (tx) => rows<Part>(tx, submit(T1.id, "2027-01-18", "2027-01-22", null)), app.db);
      made.push(parts[0].leave_request_id);
      const partAt = (b: string) => parts.find((p) => p.branch_id === b)!.leave_request_part_id;
      expect(parts.map((p) => p.branch_id).sort()).toEqual([B1, B2].sort());
      const g = gate();
      let firstDone = 0;
      const firstTx = withTenant(
        bmB1(),
        async (tx) => {
          await tx.execute(approve(partAt(B1)));
          g.open();
          await sleep(400);
          firstDone = Date.now();
        },
        app.db,
      );
      await g.opened;
      const withdrawal = settle(withTenant(teacherCtx(), (tx) => tx.execute(withdraw(parts[0].leave_request_id)), app.db));
      await sleep(50);
      const decisionB2 = settle(withTenant(bmB2(), (tx) => tx.execute(approve(partAt(B2))), app.db));
      await firstTx;
      const [w, d2] = await Promise.all([withdrawal, decisionB2]);
      expect(w).toMatchObject({ ok: true });
      expect(w.at).toBeGreaterThanOrEqual(firstDone);
      expect(d2.at).toBeGreaterThanOrEqual(firstDone);
      if (!d2.ok) expect(d2).toMatchObject({ code: "23514", constraint: "leave_request_part_withdrawn" });
      const multi = await withTenant(
        owner(),
        async (tx) => ({
          request: (await rows<{ s: string }>(tx, sql`select status as s from leave_request where id = ${parts[0].leave_request_id}`))[0].s,
          b1: (await rows<{ s: string }>(tx, sql`select status as s from leave_request_part where id = ${partAt(B1)}`))[0].s,
          b2: (await rows<{ s: string }>(tx, sql`select status as s from leave_request_part where id = ${partAt(B2)}`))[0].s,
          slots: await n(
            tx,
            sql`select count(*)::int as n from teacher_busy_slot where teacher_id = ${T1.id}
                 and starts_at = '2027-01-17T17:00Z'::timestamptz and ends_at = '2027-01-22T17:00Z'::timestamptz`,
          ),
        }),
        app.db,
      );
      expect(multi).toEqual({ request: "withdrawn", b1: "approved", b2: d2.ok ? "approved" : "pending", slots: 0 });
    } finally {
      // The app cannot delete leave; the owner role removes the requests (parts and slots follow).
      await withTenant(
        owner(),
        async (tx) => {
          for (const id of made) {
            // The notifications about the parts (entity_id is a part id, no foreign key) are not removed with the request.
            await tx.execute(
              sql`delete from notification where entity_type = 'leave_request_part'
                   and entity_id in (select id from leave_request_part where leave_request_id = ${id})`,
            );
            await tx.execute(sql`delete from leave_request where id = ${id}`);
          }
        },
        ownerDb.db,
      );
    }
  });
});

// ---------------------------------------------------------------------------------------------
describe("substitutions (#76 AC4)", () => {
  const S = S1;
  it("every set, change and removal of a session's substitute is logged; the session column stays the source", async () => {
    const r = await inRolledBack(bmB1(), async (tx) => {
      await tx.execute(sql`update class_session set substitute_teacher_id = ${T2.id} where id = ${S.id}`);
      await tx.execute(sql`update class_session set room_id = room_id where id = ${S.id}`); // no substitute change
      await tx.execute(sql`update class_session set substitute_teacher_id = null where id = ${S.id}`);
      const log = await rows<{ teacher_id: string; substitute_teacher_id: string | null; assigned_by: string }>(
        tx,
        sql`select teacher_id::text, substitute_teacher_id::text, assigned_by::text from substitution
            where class_session_id = ${S.id} order by assigned_at, substitute_teacher_id nulls last`,
      );
      const [cs] = await rows<{ sub: string | null }>(tx, sql`select substitute_teacher_id::text as sub from class_session where id = ${S.id}`);
      return { log, sub: cs.sub };
    });
    const bm = user("branch_manager").id;
    expect(r.log).toEqual([
      { teacher_id: T1.id, substitute_teacher_id: T2.id, assigned_by: bm },
      { teacher_id: T1.id, substitute_teacher_id: null, assigned_by: bm },
    ]);
    expect(r.sub).toBeNull();
  });

  it("the app cannot write the log; a teacher reads only rows about sessions they teach or cover", async () => {
    for (const q of [
      sql`insert into substitution (tenant_id, branch_id, class_session_id) values (${A.id}, ${B1}, ${S.id})`,
      sql`update substitution set assigned_by = null`,
      sql`delete from substitution`,
    ]) {
      expect((await failsIn(owner(), q)).message).toMatch(/permission denied for table substitution/);
    }
    const r = await inRolledBack(owner(), async (tx) => {
      // Teacher 3's session at branch 2 covered by teacher 2 (who needs branch 2 for it).
      const s3 = sc.sessions.find((s) => s.teacherId === T3.id && s.status === "scheduled")!;
      await tx.execute(sql`insert into teacher_branch (tenant_id, teacher_id, branch_id) values (${A.id}, ${T2.id}, ${B2})`);
      await tx.execute(sql`update class_session set substitute_teacher_id = ${T2.id} where id = ${s3.id}`);
      await switchTo(tx, teacherCtx());
      const mine = await rows<{ teacher_id: string | null; substitute_teacher_id: string | null }>(
        tx,
        sql`select teacher_id::text, substitute_teacher_id::text from substitution`,
      );
      return mine.every((x) => x.teacher_id === T1.id || x.substitute_teacher_id === T1.id) && mine.length > 0;
    });
    expect(r).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
describe("room bookings and double bookings (#76 AC5)", () => {
  const room = S1.roomId!;
  it("a booking may not overlap a class session or another booking in the same room", async () => {
    const r = await inRolledBack(owner(), async (tx) => ({
      overSession: await failsTx(tx, book(room, B1, plus(S1.startsAt, 30), plus(S1.endsAt, 30))),
      inside: await failsTx(tx, book(room, B1, plus(S1.startsAt, 10), plus(S1.startsAt, 20))),
      // Seed booking: Phòng 101, 29 November 2026 02:00-03:00 UTC.
      overBooking: await failsTx(tx, book(R101.id, B1, "2026-11-29T02:30Z", "2026-11-29T03:30Z")),
      backToBack: (await rows(tx, book(room, B1, S1.endsAt, plus(S1.endsAt, 60)))).length,
      before: (await rows(tx, book(room, B1, plus(S1.startsAt, -60), S1.startsAt))).length,
      otherRoom: (await rows(tx, book(R102.id, B1, S1.startsAt, S1.endsAt))).length,
    }));
    expect(r.overSession).toMatchObject({ code: "23P01", constraint: "room_double_booking" });
    expect(r.inside).toMatchObject({ code: "23P01", constraint: "room_double_booking" });
    expect(r.overBooking).toMatchObject({ code: "23P01", constraint: "room_double_booking" });
    expect(r).toMatchObject({ backToBack: 1, before: 1, otherRoom: 1 });
  });

  it("sessions are checked too: a new or moved session, a room change and an un-cancelled one; cancelled ones free the room", async () => {
    const r = await inRolledBack(owner(), async (tx) => {
      const [b] = await rows<{ id: string }>(tx, book(R102.id, B1, S1.startsAt, S1.endsAt));
      const roomChange = await failsTx(tx, sql`update class_session set room_id = ${R102.id} where id = ${S1.id}`);
      const newSession = await failsTx(
        tx,
        sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, room_id, teacher_id)
            values (${A.id}, ${B1}, ${C1.id}, 99, ${plus(S1.startsAt, 15)}::timestamptz, ${plus(S1.endsAt, 15)}::timestamptz, ${room}, ${T1.id})`,
      );
      await tx.execute(sql`update room_booking set status = 'cancelled' where id = ${b.id}`);
      const afterCancel = (await rows(tx, sql`update class_session set room_id = ${R102.id} where id = ${S1.id} returning 1`)).length;
      const rebook = await failsTx(tx, sql`update room_booking set status = 'booked' where id = ${b.id}`);
      await tx.execute(sql`update class_session set status = 'cancelled' where id = ${S1.id}`);
      const overCancelled = (await rows(tx, sql`update room_booking set status = 'booked' where id = ${b.id} returning 1`)).length;
      const uncancel = await failsTx(tx, sql`update class_session set status = 'scheduled' where id = ${S1.id}`);
      return { roomChange, newSession, afterCancel, rebook, overCancelled, uncancel };
    });
    expect(r).toMatchObject({
      roomChange: { code: "23P01", constraint: "room_double_booking" },
      newSession: { code: "23P01", constraint: "room_double_booking" },
      afterCancel: 1,
      rebook: { code: "23P01", constraint: "room_double_booking" },
      overCancelled: 1,
      uncancel: { code: "23P01", constraint: "room_double_booking" },
    });
    const moved = await inRolledBack(owner(), async (tx) => {
      const [b] = await rows<{ id: string }>(tx, book(R102.id, B1, S1.startsAt, S1.endsAt));
      return failsTx(tx, sql`update room_booking set room_id = ${room} where id = ${b.id}`);
    });
    expect(moved).toMatchObject({ code: "23P01", constraint: "room_double_booking" });
  });

  it("concurrent writers of one room wait for each other: the second booking or session is refused, never both saved", async () => {
    const gate = () => {
      let open!: () => void;
      const opened = new Promise<void>((res) => (open = res));
      return { open, opened };
    };
    const at = { starts: "2026-12-06T02:00Z", ends: "2026-12-06T03:00Z" }; // a Sunday: Phòng 201 is free
    const made: string[] = [];
    const sessions: string[] = [];
    try {
      for (const second of ["booking", "session"] as const) {
        const g = gate();
        let firstDone = 0;
        const first = withTenant(
          owner(),
          async (tx) => {
            const [b] = await rows<{ id: string }>(tx, book(R201.id, B2, at.starts, at.ends));
            made.push(b.id);
            g.open();
            await new Promise((res) => setTimeout(res, 400));
            firstDone = Date.now();
          },
          app.db,
        );
        await g.opened;
        const ltt = cls("LT-T");
        const other = withTenant(
          owner(),
          async (tx) => {
            if (second === "booking") {
              const [b] = await rows<{ id: string }>(tx, book(R201.id, B2, plus(at.starts, 30), plus(at.ends, 30)));
              made.push(b.id);
            } else {
              const [s] = await rows<{ id: string }>(
                tx,
                sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, room_id, teacher_id)
                    values (${A.id}, ${B2}, ${ltt.id}, 98, ${plus(at.starts, 30)}::timestamptz, ${plus(at.ends, 30)}::timestamptz, ${R201.id}, ${T3.id})
                    returning id::text`,
              );
              sessions.push(s.id);
            }
          },
          app.db,
        ).then(
          () => ({ ok: true, at: Date.now() }) as const,
          (e: unknown) => ({ ok: false, at: Date.now(), err: (e as { cause?: { code?: string; constraint_name?: string } }).cause }) as const,
        );
        await first;
        const res = await other;
        expect(res.ok, second).toBe(false);
        expect(res.at, second).toBeGreaterThanOrEqual(firstDone);
        if (!res.ok) expect(res.err, second).toMatchObject({ code: "23P01", constraint_name: "room_double_booking" });
        // Clear the committed booking before the next round (owner role: the app may not delete
        // bookings since 0090, it cancels them).
        await withTenant(owner(), (tx) => tx.execute(sql`delete from room_booking where id = ${made.at(-1)!}`), ownerDb.db);
      }
    } finally {
      await withTenant(
        owner(),
        async (tx) => {
          for (const id of made) await tx.execute(sql`delete from room_booking where id = ${id}`);
          for (const id of sessions) await tx.execute(sql`delete from class_session where id = ${id}`);
        },
        ownerDb.db,
      );
    }
    expect(sessions).toEqual([]);
  });

  it("app_room_clash_check stays executable by the app (its invoker triggers need it) but reads only what the caller's policies show", async () => {
    // The triggers run as the writer, so the nested call needs EXECUTE (revoking it breaks every
    // room write: checked by hand, see the 0086 comment). Called directly it answers no more than a
    // SELECT would: another center's busy room looks free, the caller's own busy room clashes.
    const sB = B.records.schedule.sessions.find((x) => x.status !== "cancelled" && x.roomId)!;
    const sA = sc.sessions.find((x) => x.status !== "cancelled" && x.roomId)!;
    const call = (t: string, room: string, from: string, to: string) =>
      sql`select app_room_clash_check(${t}::uuid, ${room}::uuid, ${from}::timestamptz, ${to}::timestamptz, null, null)`;
    const r = await inRolledBack(owner(), async (tx) => ({
      other: await tx.execute(call(B.id, sB.roomId, sB.startsAt, sB.endsAt)).then(() => "free"),
      own: await failsTx(tx, call(A.id, sA.roomId, sA.startsAt, sA.endsAt)),
    }));
    expect(r.other).toBe("free");
    expect(r.own).toMatchObject({ code: "23P01", constraint: "room_double_booking" });
  });

  it("refused outside READ COMMITTED (N2): a booking or a session at REPEATABLE READ or SERIALIZABLE", async () => {
    for (const level of ["repeatable read", "serializable"] as const) {
      const booking = await pgError(atIsolation(owner(), level, (tx) => tx.execute(book(R201.id, B2, "2026-12-13T02:00Z", "2026-12-13T03:00Z"))));
      const moved = await pgError(atIsolation(owner(), level, (tx) => tx.execute(sql`update class_session set starts_at = starts_at + interval '5 minutes', ends_at = ends_at + interval '5 minutes' where id = ${S1.id}`)));
      expect([booking.code, booking.constraint, moved.code, moved.constraint], level).toEqual(["55000", "room_clash_isolation", "55000", "room_clash_isolation"]);
    }
  });

  it("planners book (owner, branch managers, sales) in their branches; HR, accountants and teachers do not", async () => {
    const free = (b: string, r: string) => book(r, b, "2026-12-13T02:00Z", "2026-12-13T03:00Z");
    expect(await inRolledBack(ctx("sales"), (tx) => rows(tx, free(B2, R201.id)))).toHaveLength(1);
    expect((await failsIn(ctx("sales"), free(B1, R101.id))).message).toMatch(/row-level security/);
    expect((await failsIn(bmB1(), free(B2, R201.id))).message).toMatch(/row-level security/);
    for (const role of ["hr", "accountant", "teacher"] as const) {
      expect((await failsIn(ctx(role), free(B1, R101.id))).message, role).toMatch(/row-level security/);
    }
    // A booking's room belongs to its branch.
    expect((await failsIn(owner(), free(B1, R201.id))).constraint).toBe("room_booking_room_fk");
  });

  it("a booking's teacher is busy for it and reads it; other teachers' bookings stay hidden from teachers", async () => {
    const r = await inRolledBack(owner(), async (tx) => {
      const [b] = await rows<{ id: string }>(tx, book(R101.id, B1, "2026-12-13T02:00Z", "2026-12-13T03:00Z", T1.id));
      const busy = await n(tx, sql`select count(*)::int as n from teacher_busy_slot where teacher_id = ${T1.id} and starts_at = '2026-12-13T02:00Z'`);
      const notActive = await failsTx(tx, book(R102.id, B1, "2026-12-13T02:00Z", "2026-12-13T03:00Z", T3.id));
      await switchTo(tx, teacherCtx());
      const seen = await rows<{ id: string }>(tx, sql`select id::text from room_booking`);
      await switchTo(tx, owner());
      await tx.execute(sql`update room_booking set status = 'cancelled' where id = ${b.id}`);
      const afterCancel = await n(tx, sql`select count(*)::int as n from teacher_busy_slot where teacher_id = ${T1.id} and starts_at = '2026-12-13T02:00Z'`);
      return { busy, notActive: notActive.constraint, seen: seen.map((x) => x.id), id: b.id, afterCancel };
    });
    expect(r.busy).toBe(1);
    expect(r.notActive).toBe("room_booking_teacher_branch_fk"); // teacher 3 does not teach at branch 1
    expect(r.seen).toEqual([r.id]);
    expect(r.afterCancel).toBe(0);
  });

  it("an inactive room cannot be booked", async () => {
    const r = await inRolledBack(owner(), async (tx) => {
      await tx.execute(sql`update room set is_active = false where id = ${R102.id}`);
      return failsTx(tx, book(R102.id, B1, "2026-12-13T02:00Z", "2026-12-13T03:00Z"));
    });
    expect(r.constraint).toBe("room_booking_room_inactive");
  });
});

// ---------------------------------------------------------------------------------------------
describe("make-up and trial roster places (#76 AC6)", () => {
  const day = localDay(S1.startsAt);
  const lead = A.records.students.find((s) => s.status === "lead" && s.branchId === B1)!;
  const leadB2 = A.records.students.find((s) => s.status === "lead" && s.branchId === B2)!;
  const regular = sc.classEnrolments.find((ce) => ce.classId === C1.id && ce.leftOn === null)!;
  const trial = (studentId: string, from = day, to: string | null = day, enrolmentId: string | null = null) =>
    sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on, left_on, tag)
        values (${A.id}, ${B1}, ${C1.id}, ${enrolmentId}, ${studentId}, ${from}, ${to}, 'trial') returning id::text`;

  it("a trial place: a lead of the branch, no enrolment, one day; on the session roster with its tag; attendance can be taken", async () => {
    const r = await inRolledBack(owner(), async (tx) => {
      const [place] = await rows<{ id: string }>(tx, trial(lead.id));
      const roster = await rows<{ student_id: string; tag: string }>(tx, sql`select student_id::text, tag from app_session_roster(${S1.id}::uuid)`);
      await tx.execute(sql`insert into attendance (tenant_id, branch_id, class_session_id, class_id, class_enrolment_id, student_id, status)
          values (${A.id}, ${B1}, ${S1.id}, ${C1.id}, ${place.id}, ${lead.id}, 'present')`);
      await switchTo(tx, teacherCtx());
      const teacherSees = await rows<{ tag: string }>(tx, sql`select tag from app_session_roster(${S1.id}::uuid) where student_id = ${lead.id}`);
      return { lead: roster.find((x) => x.student_id === lead.id), teacherSees };
    });
    expect(r.lead).toEqual({ student_id: lead.id, tag: "trial" });
    expect(r.teacherSees).toEqual([{ tag: "trial" }]);
  });

  it("refused: a trial with an enrolment, over several days, or for a student of another branch; a tag never changes", async () => {
    const r = await inRolledBack(owner(), async (tx) => ({
      withEnrolment: await failsTx(tx, trial(regular.studentId, day, day, regular.enrolmentId)),
      twoDays: await failsTx(tx, trial(lead.id, day, null)),
      otherBranch: await failsTx(tx, trial(leadB2.id)),
      regularWithout: await failsTx(
        tx,
        sql`insert into class_enrolment (tenant_id, branch_id, class_id, student_id, joined_on) values (${A.id}, ${B1}, ${C1.id}, ${lead.id}, ${day})`,
      ),
      retag: await failsTx(tx, sql`update class_enrolment set tag = 'makeup', left_on = joined_on where id = ${regular.id}`),
    }));
    expect(r.withEnrolment.constraint).toBe("class_enrolment_trial_check");
    expect(r.twoDays.constraint).toBe("class_enrolment_one_day_check");
    expect(r.otherBranch.constraint).toBe("class_enrolment_trial_student");
    expect(r.regularWithout.constraint).toBe("class_enrolment_trial_check");
    expect(r.retag.constraint).toBe("class_enrolment_tag_fixed");
  });

  it("a make-up place: an active enrolment, one day in another class of its course, beside its own open place", async () => {
    const r = await inRolledBack(owner(), async (tx) => {
      const [c] = await rows<{ id: string }>(
        tx,
        sql`insert into class (tenant_id, branch_id, course_id, code, name, teacher_id, start_date, max_students)
            values (${A.id}, ${B1}, ${C1.courseId}, 'MU-01', 'Lớp học bù (mẫu)', ${T1.id}, '2026-11-01', 10) returning id::text`,
      );
      const place = (d: string, left: string | null = d) =>
        sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on, left_on, tag)
            values (${A.id}, ${B1}, ${c.id}, ${regular.enrolmentId}, ${regular.studentId}, ${d}, ${left}, 'makeup') returning id::text`;
      const first = (await rows(tx, place(day))).length;
      const second = (await rows(tx, place("2027-02-01"))).length; // a second make-up in the same class
      const sameDay = await failsTx(tx, place(day));
      const open = await failsTx(tx, place("2027-02-03", null));
      // A regular place in the other class still may not overlap the enrolment's own (0015 rule).
      const regularOverlap = await failsTx(
        tx,
        sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on, left_on)
            values (${A.id}, ${B1}, ${c.id}, ${regular.enrolmentId}, ${regular.studentId}, '2027-03-01', '2027-03-05')`,
      );
      return { first, second, sameDay: sameDay.constraint, open: open.constraint, regularOverlap: regularOverlap.code };
    });
    expect(r).toEqual({
      first: 1,
      second: 1,
      sameDay: "class_enrolment_tenant_class_student_day_key",
      open: "class_enrolment_one_day_check",
      regularOverlap: "23P01",
    });
  });

  it("an excused mark on a make-up place earns no make-up credit (N3): `not_eligible`, no credit", async () => {
    const r = await inRolledBack(owner(), async (tx) => {
      const [c] = await rows<{ id: string }>(
        tx,
        sql`insert into class (tenant_id, branch_id, course_id, code, name, teacher_id, start_date, max_students)
            values (${A.id}, ${B1}, ${C1.courseId}, 'MU-02', 'Lớp học bù (mẫu)', ${T1.id}, '2026-11-01', 10) returning id::text`,
      );
      // A Sunday afternoon, so the session clashes with nothing of teacher 1 or the room-less class.
      const [s] = await rows<{ id: string; day: string }>(
        tx,
        sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, teacher_id)
            values (${A.id}, ${B1}, ${c.id}, 1, '2026-11-29T08:00Z', '2026-11-29T09:30Z', ${T1.id})
            returning id::text, ((starts_at at time zone 'Asia/Ho_Chi_Minh')::date)::text as day`,
      );
      const [place] = await rows<{ id: string }>(
        tx,
        sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on, left_on, tag)
            values (${A.id}, ${B1}, ${c.id}, ${regular.enrolmentId}, ${regular.studentId}, ${s.day}, ${s.day}, 'makeup') returning id::text`,
      );
      await tx.execute(sql`insert into attendance (tenant_id, branch_id, class_session_id, class_id, class_enrolment_id, student_id, status)
          values (${A.id}, ${B1}, ${s.id}, ${c.id}, ${place.id}, ${regular.studentId}, 'excused')`);
      const out = await rows<{ outcome: string; credit_id: string | null; enrolment_id: string | null }>(
        tx,
        sql`select outcome, credit_id::text, enrolment_id::text from app_makeup_credit_sync_marks(${s.id}::uuid, ${`{${regular.studentId}}`}::uuid[])`,
      );
      const credits = await n(tx, sql`select count(*)::int as n from makeup_credit where missed_class_session_id = ${s.id}`);
      return { out, credits };
    });
    expect(r.out).toEqual([{ outcome: "not_eligible", credit_id: null, enrolment_id: regular.enrolmentId }]);
    expect(r.credits).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------
describe("tenant isolation of the new tables (ADR 0006 §6.3)", () => {
  it("attack: tenant B cannot read tenant A's rows or point its rows at tenant A's", async () => {
    const bOwner = ctx("owner", {}, B);
    const [bB1] = B.branches.map((b) => b.id);
    const leave = await seededLeave();
    const r = await inRolledBack(bOwner, async (tx) => ({
      read: await n(
        tx,
        sql`select ((select count(*) from leave_request where id = ${leave.id})
                  + (select count(*) from leave_request_part where tenant_id = ${A.id})
                  + (select count(*) from teacher_availability where tenant_id = ${A.id})
                  + (select count(*) from room_booking where tenant_id = ${A.id})
                  + (select count(*) from substitution where tenant_id = ${A.id})
                  + (select count(*) from app_leave_request_parts(${leave.id}::uuid)))::int as n`,
      ),
      decide: (await rows(tx, sql`update leave_request_part set status = 'approved' where id = ${leave.part_b1} returning 1`)).length,
      submitForA: (await failsTx(tx, submit(T1.id, "2027-01-24", "2027-01-24"))).constraint,
      availabilityForA: (await failsTx(tx, insertAvailability(T1.id, bB1, 3, B))).constraint,
      bookAsA: (await failsTx(tx, sql`insert into room_booking (tenant_id, branch_id, room_id, starts_at, ends_at, purpose, people_count)
          values (${A.id}, ${B1}, ${R101.id}, '2026-12-13T02:00Z', '2026-12-13T03:00Z', 'meeting', 1)`)).message,
      bookARoom: (await failsTx(tx, sql`insert into room_booking (tenant_id, branch_id, room_id, starts_at, ends_at, purpose, people_count)
          values (${B.id}, ${bB1}, ${R101.id}, '2026-12-13T02:00Z', '2026-12-13T03:00Z', 'meeting', 1)`)).constraint,
    }));
    expect(r).toEqual({
      read: 0,
      decide: 0,
      submitForA: "leave_submit_teacher",
      availabilityForA: "teacher_availability_teacher_branch_fk",
      bookAsA: expect.stringMatching(/row-level security/),
      bookARoom: "room_booking_room_fk",
    });
  });
});

// ---------------------------------------------------------------------------------------------
describe("rollback of 0086 (drizzle/down/0086_availability_leave_rooms.sql)", () => {
  const ownerCtx = owner;
  it("refuses while a make-up or trial place exists; after clearing them it restores the 0085 state and the up file re-applies", async () => {
    const lead = A.records.students.find((s) => s.status === "lead" && s.branchId === B1)!;
    const r = await inRolledBack(
      ownerCtx(),
      async (tx) => {
        await tx.execute(sql`insert into class_enrolment (tenant_id, branch_id, class_id, student_id, joined_on, left_on, tag)
            values (${A.id}, ${B1}, ${C1.id}, ${lead.id}, ${localDay(S1.startsAt)}, ${localDay(S1.startsAt)}, 'trial')`);
        const refused = await failsTx(tx, sql.raw(DOWN_0086));
        const portalFns = async () =>
          (
            await rows<{ md5: string }>(
              tx,
              sql`select md5(string_agg(pg_get_functiondef(p.oid) || coalesce(p.proacl::text, ''), '|' order by p.proname)) as md5
                    from pg_proc p where p.pronamespace = 'public'::regnamespace
                     and p.proname in ('app_portal_student_attendance', 'app_portal_student_sessions')`,
            )
          )[0].md5;
        const portalBefore = await portalFns();
        await tx.execute(sql.raw(ROLLBACK_0086));
        // 0086's down restores 0085's portal functions verbatim: running 0085's own down and up
        // files again gives the same definitions and grants.
        const portalDown = await portalFns();
        await tx.execute(sql.raw(DOWN_0085));
        await tx.execute(sql.raw(UP_0085));
        const portal0085 = await portalFns();
        const down = await rows<{ tables: number; nullable: string; definer: boolean; grants: string }>(
          tx,
          sql`select (select count(*)::int from pg_class where relname in ('teacher_availability', 'leave_request', 'leave_request_part', 'substitution', 'room_booking')) as tables,
                     (select is_nullable from information_schema.columns where table_name = 'class_enrolment' and column_name = 'enrolment_id') as nullable,
                     (select prosecdef from pg_proc where proname = 'app_teacher_timetable') as definer,
                     (select string_agg(privilege_type, ',') from information_schema.role_table_grants where grantee = 'iem_app' and table_name = 'teacher_busy_slot') as grants`,
        );
        await tx.execute(sql.raw(REAPPLY_0086));
        const up = await rows<{ tables: number; definer: boolean }>(
          tx,
          sql`select (select count(*)::int from pg_class where relname in ('teacher_availability', 'leave_request', 'leave_request_part', 'substitution', 'room_booking')) as tables,
                     (select prosecdef from pg_proc where proname = 'app_teacher_timetable') as definer`,
        );
        const portalUp = await portalFns();
        return { refused: refused.message, down: down[0], up: up[0], portal: { portalBefore, portalDown, portal0085, portalUp } };
      },
      ownerDb.db,
    );
    expect(r.refused).toMatch(/make-up or trial roster places exist/);
    expect(r.down).toEqual({ tables: 0, nullable: "NO", definer: false, grants: "SELECT" });
    expect(r.up).toEqual({ tables: 5, definer: true });
    expect(r.portal.portalDown).toBe(r.portal.portal0085);
    expect(r.portal.portalDown).not.toBe(r.portal.portalBefore);
    expect(r.portal.portalUp).toBe(r.portal.portalBefore);
  });
});
