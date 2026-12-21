// Placement tests (issue #165, drizzle/0147_placement_tests.sql; architecture.md §4 "Migrated:
// placement tests (#165)"). Runs as the APP role (iem_app) against the seed
// (scripts/db/seed-data.mts: tenant A, the branch manager works at branch 1, sales at branch 2,
// accountant, HR and the teacher at both; the teacher login is teacher 1; teacher 2 has no login).
// Every case rolls back. Covers: who books a test (owner, branch manager, sales of the branch; HR,
// accountant, teacher refused), the booking and lead checks, who reads tests (a teacher only those
// they lead), results (sales and office; the assigned teacher enters, changes and deletes their own;
// another teacher, a cancelled booking, a second result, a class kind refused), the booking keeps
// its purpose and is not cancelled under a result, app_teacher_placement_tests, the audit actions,
// tenant isolation, and the rollback of 0147 with its chain.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { cancelRoomBooking } from "@/features/room-bookings/service";
import { writeAudit } from "@/lib/audit";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { dropAuditRowsOutside } from "./audit-rollback";
import { DOWN_0146, REAPPLY_0146, ROLLBACK_0146, UP_0146 } from "./rollback-0146";
import { CLEAR_0147, DOWN_0147, REAPPLY_0147, ROLLBACK_0147, UP_0147 } from "./rollback-0147";
import { REAPPLY_0148, ROLLBACK_0148 } from "./rollback-0148";

const [A, TB] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const sc = A.records.schedule;
const user = (role: StaffRole, t = A) => t.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole, branchIds?: string[], t = A): RequestContext => ({
  actorType: "user",
  tenantId: t.id,
  userId: user(role, t).id,
  role,
  branchIds: branchIds ?? (role === "owner" ? t.branches.map((b) => b.id) : user(role, t).branchIds),
});
const T1 = sc.teachers.find((t) => t.appUserId === user("teacher").id)!; // the teacher login, both branches
const T2 = sc.teachers.find((t) => t.appUserId === null && t.branchIds.includes(B1))!; // branch 1, no login
const ROOM1 = sc.rooms.find((r) => r.branchId === B1)!;
const ROOM2 = sc.rooms.find((r) => r.branchId === B2)!;
const LEAD1 = A.records.students.find((s) => s.status === "lead" && s.branchId === B1)!;
const LEAD2 = A.records.students.find((s) => s.status === "lead" && s.branchId === B2)!;
const ENROLLED1 = A.records.students.find((s) => s.status === "enrolled" && s.branchId === B1)!;
// A Sunday in the future (the first one at least a week from now, 09:00 local): no class meets then. Computed from the
// clock, so the bookings stay in the future whatever the date of the run.
const SUN = (() => {
  const d = new Date(Date.now() + 7 * 86_400_000);
  d.setUTCHours(2, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + ((7 - d.getUTCDay()) % 7));
  const iso = (x: Date) => x.toISOString().replace(".000Z", "Z");
  return { starts: iso(d), ends: iso(new Date(d.getTime() + 3_600_000)) };
})();
const around = (days: number) => new Date(Date.parse(SUN.starts) + days * 86_400_000).toISOString();
const later = (h: number) => ({
  starts: new Date(Date.parse(SUN.starts) + h * 3_600_000).toISOString(),
  ends: new Date(Date.parse(SUN.ends) + h * 3_600_000).toISOString(),
});

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function inRollback<T>(c: RequestContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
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
const as = (tx: Tx, c: RequestContext) => setRequestContext(tx, c);
const rows = async <T>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];
const one = async <T>(tx: Tx, q: ReturnType<typeof sql>) => (await rows<T>(tx, q))[0];
/** "ok", or "<sqlstate>/<constraint or ->" from a savepoint. */
async function attempt(tx: Tx, q: ReturnType<typeof sql>): Promise<string> {
  try {
    await tx.transaction(async (sp) => {
      await sp.execute(q);
    });
    return "ok";
  } catch (e) {
    const c = (e as { cause?: { code?: string; constraint_name?: string } }).cause ?? {};
    return `${c.code ?? "?"}/${c.constraint_name ?? "-"}`;
  }
}

const bookingSql = (branchId: string, roomId: string, teacherId: string | null, at = SUN, purpose = "placement_test") =>
  sql`insert into room_booking (tenant_id, branch_id, room_id, starts_at, ends_at, purpose, teacher_id, people_count)
      values (${A.id}, ${branchId}, ${roomId}, ${at.starts}::timestamptz, ${at.ends}::timestamptz, ${purpose}, ${teacherId}, 1)
      returning id::text`;
const book = async (tx: Tx, ...args: Parameters<typeof bookingSql>) => (await one<{ id: string }>(tx, bookingSql(...args))).id;
const testSql = (branchId: string, studentId: string, bookingId: string) =>
  sql`insert into placement_test (tenant_id, branch_id, student_id, room_booking_id)
      values (${A.id}, ${branchId}, ${studentId}, ${bookingId}) returning id::text`;
const addTest = async (tx: Tx, ...args: Parameters<typeof testSql>) => (await one<{ id: string }>(tx, testSql(...args))).id;
const resultSql = (branchId: string, studentId: string, testId: string | null, kind = "placement") =>
  sql`insert into assessment (tenant_id, branch_id, student_id, kind, assessed_on, score, max_score, scale, level, teacher_comment, placement_test_id)
      values (${A.id}, ${branchId}, ${studentId}, ${kind}, '2027-02-07', 6.5, 9, 'Thang mẫu', 'Starters', 'Nhận xét mẫu', ${testId})
      returning id::text`;
const addResult = async (tx: Tx, ...args: Parameters<typeof resultSql>) => (await one<{ id: string }>(tx, resultSql(...args))).id;

/** As the owner: a booking at branch 1 led by `teacherId` with LEAD1's test on it. */
async function lead1Test(tx: Tx, teacherId: string | null = T1.id, at = SUN) {
  await as(tx, ctx("owner"));
  const bookingId = await book(tx, B1, ROOM1.id, teacherId, at);
  const testId = await addTest(tx, B1, LEAD1.id, bookingId);
  return { bookingId, testId };
}

describe("who books a placement test (#165 AC1, AC3)", () => {
  it("owner, branch manager and sales of the lead's branch insert the test; HR, accountant and teacher get 42501; sales not at another branch", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await as(tx, ctx("owner"));
      const b1 = [await book(tx, B1, ROOM1.id, null), await book(tx, B1, ROOM1.id, null, later(1)), await book(tx, B1, ROOM1.id, null, later(2))];
      const b2 = [await book(tx, B2, ROOM2.id, null), await book(tx, B2, ROOM2.id, null, later(1))];
      const out: Record<string, string> = {};
      const cases: [string, RequestContext, string, string, string][] = [
        ["hr", ctx("hr"), B1, LEAD1.id, b1[0]],
        ["accountant", ctx("accountant"), B1, LEAD1.id, b1[0]],
        ["teacher", ctx("teacher"), B1, LEAD1.id, b1[0]],
        ["salesOtherBranch", ctx("sales"), B1, LEAD1.id, b1[0]],
        ["branchManager", ctx("branch_manager"), B1, LEAD1.id, b1[1]],
        ["sales", ctx("sales"), B2, LEAD2.id, b2[0]],
        ["owner", ctx("owner"), B1, LEAD1.id, b1[2]],
      ];
      for (const [k, c, branch, student, booking] of cases) {
        await as(tx, c);
        out[k] = await attempt(tx, testSql(branch, student, booking));
      }
      await as(tx, ctx("owner"));
      const stamped = await rows<{ by: string }>(tx, sql`select created_by::text as by from placement_test where room_booking_id = ${b1[1]}`);
      return { out, stamped };
    });
    expect(r.out).toMatchObject({ hr: "42501/-", accountant: "42501/-", teacher: "42501/-", salesOtherBranch: "42501/-" });
    expect(r.out).toMatchObject({ branchManager: "ok", sales: "ok", owner: "ok" });
    expect(r.stamped).toEqual([{ by: user("branch_manager").id }]);
  });

  it("needs a booked placement_test booking at the lead's branch, a lead, and one lead per booking; the app never updates or deletes a test", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const meeting = await book(tx, B1, ROOM1.id, null, SUN, "meeting");
      const cancelled = await book(tx, B1, ROOM1.id, null, later(1));
      await tx.execute(sql`update room_booking set status = 'cancelled' where id = ${cancelled}`);
      const atB2 = await book(tx, B2, ROOM2.id, null, later(2));
      const ok = await book(tx, B1, ROOM1.id, null, later(3));
      const testId = await addTest(tx, B1, LEAD1.id, ok);
      return {
        meeting: await attempt(tx, testSql(B1, LEAD1.id, meeting)),
        cancelled: await attempt(tx, testSql(B1, LEAD1.id, cancelled)),
        otherBranchLead: await attempt(tx, testSql(B2, LEAD1.id, atB2)),
        branchMismatch: await attempt(tx, testSql(B1, LEAD1.id, atB2)),
        notALead: await attempt(tx, testSql(B1, ENROLLED1.id, await book(tx, B1, ROOM1.id, null, later(4)))),
        secondLead: await attempt(tx, testSql(B1, LEAD1.id, ok)),
        update: await attempt(tx, sql`update placement_test set student_id = ${LEAD1.id} where id = ${testId}`),
        delete: await attempt(tx, sql`delete from placement_test where id = ${testId}`),
      };
    });
    expect(r).toEqual({
      meeting: "23514/placement_test_booking",
      cancelled: "23514/placement_test_booking",
      otherBranchLead: "23514/placement_test_lead_branch",
      branchMismatch: "23503/placement_test_room_booking_fk",
      notALead: "23503/placement_test_lead_fk",
      secondLead: "23505/placement_test_tenant_booking_key",
      update: "42501/-",
      delete: "42501/-",
    });
  });
});

describe("who reads placement tests", () => {
  it("the student-records roles of the branch and the booking's teacher; HR none; a teacher not on another teacher's booking; another center none", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const mine = await lead1Test(tx, T1.id);
      const other = await lead1Test(tx, T2.id, later(1));
      const ids = async (c: RequestContext) => {
        await as(tx, c);
        return (await rows<{ id: string }>(tx, sql`select id::text from placement_test order by created_at, id`)).map((x) => x.id);
      };
      return {
        mine: mine.testId,
        other: other.testId,
        accountant: await ids(ctx("accountant")),
        sales: await ids(ctx("sales")), // branch 2 only
        hr: await ids(ctx("hr")),
        teacher: await ids(ctx("teacher")),
        otherTenant: await ids(ctx("owner", undefined, TB)),
      };
    });
    expect(r.accountant).toEqual(expect.arrayContaining([r.mine, r.other]));
    expect(r.sales.length).toBeGreaterThan(0); // the seed's branch 2 test
    expect(r.sales).not.toContain(r.mine);
    expect(r.sales).not.toContain(r.other);
    expect(r.hr).toEqual([]);
    expect(r.teacher).toEqual([r.mine]);
    expect(r.otherTenant).toHaveLength(2); // its own seed tests only
    expect(r.otherTenant).not.toContain(r.mine);
    expect(r.otherTenant).not.toContain(r.other);
  });
});

describe("the result (#165 AC2, AC3)", () => {
  it("sales and the office enter a placement result for a test; one per test; placements only; same student", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await as(tx, ctx("owner"));
      const bookingId = await book(tx, B2, ROOM2.id, null);
      const testId = await addTest(tx, B2, LEAD2.id, bookingId);
      await as(tx, ctx("sales"));
      const first = await attempt(tx, resultSql(B2, LEAD2.id, testId));
      const second = await attempt(tx, resultSql(B2, LEAD2.id, testId));
      await as(tx, ctx("owner"));
      const midCourse = await attempt(tx, resultSql(B2, LEAD2.id, testId, "mid_course"));
      const fresh = await addTest(tx, B2, LEAD2.id, await book(tx, B2, ROOM2.id, null, later(1)));
      const wrongStudent = await attempt(tx, resultSql(B2, ENROLLED1.id, fresh));
      const withoutTest = await attempt(tx, resultSql(B1, LEAD1.id, null));
      const enteredBy = await one<{ by: string }>(tx, sql`select entered_by::text as by from assessment where placement_test_id = ${testId}`);
      const setLater = await attempt(tx, sql`update assessment set placement_test_id = ${testId} where placement_test_id is null and student_id = ${LEAD1.id}`);
      return { first, second, midCourse, wrongStudent, withoutTest, enteredBy: enteredBy.by, setLater };
    });
    expect(r).toMatchObject({ first: "ok", second: "23505/assessment_tenant_placement_test_key", withoutTest: "ok", setLater: "42501/-" });
    expect(r.midCourse).toMatch(/^23514\/assessment_(placement_test|class)_check$/);
    expect(r.wrongStudent).toBe("23503/assessment_placement_test_fk");
    expect(r.enteredBy).toBe(user("sales").id);
  });

  it("the assigned teacher reads, enters, changes and deletes their own result; not another teacher's test, not without a test, not the office's result", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const mine = await lead1Test(tx, T1.id);
      const other = await lead1Test(tx, T2.id, later(1));
      const office = await lead1Test(tx, T1.id, later(2));
      const officeResult = await addResult(tx, B1, LEAD1.id, office.testId);
      await as(tx, ctx("teacher"));
      const enter = await attempt(tx, resultSql(B1, LEAD1.id, mine.testId));
      const notAssigned = await attempt(tx, resultSql(B1, LEAD1.id, other.testId));
      const noTest = await attempt(tx, resultSql(B1, LEAD1.id, null));
      const seen = (await rows<{ id: string; t: string }>(tx, sql`select id::text, placement_test_id::text as t from assessment where student_id = ${LEAD1.id} order by created_at`)).map((x) => x.t);
      const change = (await rows(tx, sql`update assessment set level = 'Movers', version = version + 1 where placement_test_id = ${mine.testId} returning 1`)).length;
      const changeOffice = (await rows(tx, sql`update assessment set level = 'Movers' where id = ${officeResult} returning 1`)).length;
      const deleteOffice = (await rows(tx, sql`delete from assessment where id = ${officeResult} returning 1`)).length;
      const del = (await rows(tx, sql`delete from assessment where placement_test_id = ${mine.testId} returning 1`)).length;
      return { enter, notAssigned, noTest, seen, change, changeOffice, deleteOffice, del, mine: mine.testId, office: office.testId };
    });
    expect(r).toMatchObject({ enter: "ok", notAssigned: "42501/-", noTest: "42501/-", change: 1, changeOffice: 0, deleteOffice: 0, del: 1 });
    // Reads exactly the results of the tests they lead (their own and the office's on their booking).
    expect(r.seen).toEqual([r.office, r.mine]);
  });

  it("a teacher taken off the booking, or a cancelled booking, loses the right; a result needs the booking booked", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const t = await lead1Test(tx, T1.id);
      await as(tx, ctx("teacher"));
      await addResult(tx, B1, LEAD1.id, t.testId);
      await as(tx, ctx("owner"));
      await tx.execute(sql`update room_booking set teacher_id = ${T2.id} where id = ${t.bookingId}`);
      await as(tx, ctx("teacher"));
      const seenAfterReassign = (await rows(tx, sql`select 1 from assessment where placement_test_id = ${t.testId}`)).length;
      const changeAfterReassign = (await rows(tx, sql`update assessment set level = 'Movers' where placement_test_id = ${t.testId} returning 1`)).length;
      const c = await lead1Test(tx, T1.id, later(1));
      await tx.execute(sql`update room_booking set status = 'cancelled' where id = ${c.bookingId}`);
      const officeOnCancelled = await attempt(tx, resultSql(B1, LEAD1.id, c.testId));
      await as(tx, ctx("teacher"));
      const teacherOnCancelled = await attempt(tx, resultSql(B1, LEAD1.id, c.testId));
      return { seenAfterReassign, changeAfterReassign, officeOnCancelled, teacherOnCancelled };
    });
    expect(r).toEqual({
      seenAfterReassign: 0,
      changeAfterReassign: 0,
      officeOnCancelled: "23514/assessment_placement_test_cancelled",
      teacherOnCancelled: "42501/-",
    });
  });

  it("HR, the accountant and a teacher who leads nothing cannot enter a placement result", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const t = await lead1Test(tx, T2.id);
      const out: Record<string, string> = {};
      for (const role of ["hr", "accountant", "teacher"] as const) {
        await as(tx, ctx(role));
        out[role] = await attempt(tx, resultSql(B1, LEAD1.id, t.testId));
      }
      return out;
    });
    expect(r).toEqual({ hr: "42501/-", accountant: "42501/-", teacher: "42501/-" });
  });
});

describe("the booking of a placement test", () => {
  it("keeps its purpose, moves and changes teacher freely, and is not cancelled under a result", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const t = await lead1Test(tx, T1.id);
      const purpose = await attempt(tx, sql`update room_booking set purpose = 'meeting' where id = ${t.bookingId}`);
      const move = await attempt(
        tx,
        sql`update room_booking set starts_at = ${later(5).starts}::timestamptz, ends_at = ${later(5).ends}::timestamptz, teacher_id = ${T2.id} where id = ${t.bookingId}`,
      );
      const resultId = await addResult(tx, B1, LEAD1.id, t.testId);
      const cancelWithResult = await attempt(tx, sql`update room_booking set status = 'cancelled' where id = ${t.bookingId}`);
      await tx.execute(sql`delete from assessment where id = ${resultId}`);
      const cancel = await attempt(tx, sql`update room_booking set status = 'cancelled' where id = ${t.bookingId}`);
      const free = await book(tx, B1, ROOM1.id, null, later(8), "meeting");
      const otherPurpose = await attempt(tx, sql`update room_booking set purpose = 'event' where id = ${free}`);
      return { purpose, move, cancelWithResult, cancel, otherPurpose };
    });
    expect(r).toEqual({
      purpose: "23514/room_booking_placement_purpose",
      move: "ok",
      cancelWithResult: "23514/room_booking_placement_result",
      cancel: "ok",
      otherPurpose: "ok",
    });
  });
});

describe("cancelRoomBooking under a result", () => {
  it("refuses with placement_tests.has_result (a plain refusal, not a thrown database error)", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const t = await lead1Test(tx, T1.id);
      await addResult(tx, B1, LEAD1.id, t.testId);
      return cancelRoomBooking({ tx }, ctx("owner") as Parameters<typeof cancelRoomBooking>[1], { id: t.bookingId, version: 1 });
    });
    expect(r).toMatchObject({ ok: false, error: { code: "placement_tests.has_result" } });
  });
});

describe("a result and a cancel of the same test at once (advisory lock per test)", () => {
  // Two connections, committed: the booking and test are written first (as the owner) and removed
  // afterwards as the database owner. One transaction writes and stays open; the other starts and
  // waits on the test's advisory lock (seen in pg_locks); the first commits; the second fails with
  // 23514. Without the lock both committed (a result on a cancelled test).
  const pgCode = (e: unknown) => {
    const c = (e as { cause?: { code?: string; constraint_name?: string } }).cause ?? (e as { code?: string; constraint_name?: string });
    return `${c.code ?? "?"}/${c.constraint_name ?? "-"}`;
  };
  async function race(firstWrite: "result" | "cancel", at: { starts: string; ends: string }) {
    const pool = createDb(process.env.DATABASE_URL!, { max: 3 });
    const s = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    let fixture: { bookingId: string; testId: string } | null = null;
    try {
      fixture = await withTenant(ctx("owner"), (tx) => lead1Test(tx, T1.id, at), pool.db);
      const f = fixture;
      const insertResult = (tx: Tx) => tx.execute(resultSql(B1, LEAD1.id, f.testId));
      const cancel = (tx: Tx) => tx.execute(sql`update room_booking set status = 'cancelled' where id = ${f.bookingId}`);
      const [first, second] = firstWrite === "result" ? [insertResult, cancel] : [cancel, insertResult];
      // The teacher of the booking enters the result; the owner cancels.
      const firstCtx = firstWrite === "result" ? ctx("teacher") : ctx("owner");
      const secondCtx = firstWrite === "result" ? ctx("owner") : ctx("teacher");

      let release!: () => void;
      const held = new Promise<void>((r) => (release = r));
      let firstDone!: () => void;
      const firstWritten = new Promise<void>((r) => (firstDone = r));
      const firstTx = withTenant(
        firstCtx,
        async (tx) => {
          await first(tx);
          firstDone();
          await held; // stays open until the second is waiting
        },
        pool.db,
      ).then(
        () => "ok",
        (e) => pgCode(e),
      );
      await firstWritten;

      let secondPid = 0;
      const secondTx = withTenant(
        secondCtx,
        async (tx) => {
          secondPid = (await one<{ pid: number }>(tx, sql`select pg_backend_pid() as pid`)).pid;
          await second(tx);
        },
        pool.db,
      ).then(
        () => "ok",
        (e) => pgCode(e),
      );
      // Wait until the second transaction blocks on the advisory lock, then commit the first.
      let waiting = false;
      for (let i = 0; i < 200 && !waiting; i++) {
        await new Promise((r) => setTimeout(r, 25));
        if (!secondPid) continue;
        const [w] = await s<{ n: number }[]>`
          select count(*)::int as n from pg_locks where pid = ${secondPid} and locktype = 'advisory' and not granted`;
        waiting = w.n > 0;
      }
      release();
      const out = { waiting, first: await firstTx, second: await secondTx };
      const state = await withTenant(
        ctx("owner"),
        (tx) =>
          one<{ status: string; results: number }>(
            tx,
            sql`select b.status, (select count(*)::int from assessment a where a.placement_test_id = ${f.testId}) as results
                  from room_booking b where b.id = ${f.bookingId}`,
          ),
        pool.db,
      );
      return { ...out, state };
    } finally {
      if (fixture) {
        const f = fixture;
        await s.begin(async (tx) => {
          // teacher_busy_slot too: the booking's busy slot is removed by a trigger that runs under row-level security,
          // which sees nothing without a tenant context here, so it would stay behind and count in other suites.
          const tables = ["assessment", "placement_test", "room_booking", "teacher_busy_slot"];
          for (const t of tables) await tx.unsafe(`alter table ${t} no force row level security`);
          await tx`delete from assessment where placement_test_id = ${f.testId}`;
          await tx`delete from placement_test where id = ${f.testId}`;
          await tx`delete from room_booking where id = ${f.bookingId}`;
          await tx`delete from teacher_busy_slot where source_type = 'room_booking' and source_id = ${f.bookingId}`;
          for (const t of tables) await tx.unsafe(`alter table ${t} force row level security`);
        });
      }
      await s.end({ timeout: 5 });
      await pool.close();
    }
  }

  it("result first: the cancel waits for it, then fails with 23514 room_booking_placement_result", async () => {
    const r = await race("result", later(20));
    expect(r).toEqual({ waiting: true, first: "ok", second: "23514/room_booking_placement_result", state: { status: "booked", results: 1 } });
  });

  it("cancel first: the teacher's result waits for it, then fails with 23514 assessment_placement_test_cancelled", async () => {
    const r = await race("cancel", later(22));
    expect(r).toEqual({ waiting: true, first: "ok", second: "23514/assessment_placement_test_cancelled", state: { status: "cancelled", results: 0 } });
  });
});

describe("app_teacher_placement_tests", () => {
  it("lists the signed-in teacher's own tests with the lead's code and name; refuses other roles; limits the window", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const mine = await lead1Test(tx, T1.id);
      await lead1Test(tx, T2.id, later(1));
      const cancelled = await lead1Test(tx, T1.id, later(2));
      await tx.execute(sql`update room_booking set status = 'cancelled' where id = ${cancelled.bookingId}`);
      const call = (from: string, to: string) =>
        sql`select placement_test_id::text as id, status, student_id::text as student, student_code as code, full_name as name, assessment_id::text as result
              from app_teacher_placement_tests(${from}::timestamptz, ${to}::timestamptz)`;
      const out: Record<string, unknown> = {};
      for (const role of ["owner", "sales", "hr", "accountant"] as const) {
        await as(tx, ctx(role));
        out[role] = await attempt(tx, call(around(-5), around(20)));
      }
      await as(tx, ctx("teacher"));
      await addResult(tx, B1, LEAD1.id, mine.testId);
      out.list = await rows(tx, call(around(-5), around(20)));
      out.tooLong = await attempt(tx, call(around(-37), around(53)));
      out.reversed = await rows(tx, call(around(20), around(-5)));
      return { out, mine: mine.testId, cancelled: cancelled.testId };
    });
    for (const role of ["owner", "sales", "hr", "accountant"]) expect(r.out[role], role).toBe("42501/placement_test_teacher_only");
    expect(r.out.tooLong).toBe("54000/placement_test_range");
    expect(r.out.reversed).toEqual([]);
    const list = r.out.list as { id: string; status: string; student: string; code: string; name: string; result: string | null }[];
    expect(list.map((x) => [x.id, x.status, x.student, x.code, x.name])).toEqual([
      [r.mine, "booked", LEAD1.id, LEAD1.studentCode, LEAD1.fullName],
      [r.cancelled, "cancelled", LEAD1.id, LEAD1.studentCode, LEAD1.fullName],
    ]);
    expect(list[0].result).not.toBeNull();
    expect(list[1].result).toBeNull();
  });
});

describe("audit actions", () => {
  it("accepts the four placement_test.* actions with their metadata", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const testId = randomUUID();
      const base = { entityType: "placement_test" as const, entityId: testId, branchId: B1 };
      await writeAudit(tx, {
        ...base,
        action: "placement_test.booked",
        metadata: { studentId: LEAD1.id, roomBookingId: randomUUID(), roomId: ROOM1.id, teacherId: T1.id, startsAt: SUN.starts.replace("Z", ".000Z"), endsAt: SUN.ends.replace("Z", ".000Z"), fromStage: "enquiry", stageMoved: true },
      });
      await writeAudit(tx, { ...base, action: "placement_test.cancelled", metadata: { studentId: LEAD1.id, roomBookingId: randomUUID(), startsAt: SUN.starts } });
      await writeAudit(tx, {
        ...base,
        action: "placement_test.result_saved",
        metadata: { studentId: LEAD1.id, assessmentId: randomUUID(), created: true, fields: ["score", "level"] },
      });
      await writeAudit(tx, { ...base, action: "placement_test.result_removed", metadata: { studentId: LEAD1.id, assessmentId: randomUUID() } });
      return rows<{ action: string; keys: string[] }>(
        tx,
        sql`select action, array(select jsonb_object_keys(data) order by 1) as keys from audit_log where entity_id = ${testId} order by action`,
      );
    });
    expect(r.map((x) => x.action)).toEqual([
      "placement_test.booked",
      "placement_test.cancelled",
      "placement_test.result_removed",
      "placement_test.result_saved",
    ]);
    expect(r.find((x) => x.action === "placement_test.result_saved")!.keys).toEqual(["assessmentId", "created", "fields", "studentId"]);
  });
});

// ===== Rollback ====================================================================================

describe("rollback of 0147 (drizzle/down/0147_placement_tests.sql)", () => {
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
  type State = { table: boolean; column: boolean; fns: number; triggers: number; action: boolean; older: boolean; insertCheck: string };
  const state = async (tx: postgres.TransactionSql): Promise<State> =>
    (
      await tx<State[]>`
        select to_regclass('public.placement_test') is not null as table,
               exists (select 1 from information_schema.columns where table_name = 'assessment' and column_name = 'placement_test_id') as column,
               (select count(*)::int from pg_proc where proname in ('app_teacher_placement_writer', 'app_teacher_placement_tests',
                  'placement_test_stamp', 'placement_test_check', 'assessment_placement_test', 'room_booking_placement_test')) as fns,
               (select count(*)::int from pg_trigger where tgname in ('placement_test_stamp', 'placement_test_check',
                  'assessment_placement_test', 'room_booking_placement_test')) as triggers,
               (select pg_get_constraintdef(oid) like '%''placement_test.booked''%' from pg_constraint where conname = 'audit_log_action_check') as action,
               (select pg_get_constraintdef(oid) like '%''message.discarded''%' from pg_constraint where conname = 'audit_log_action_check') as older,
               (select with_check from pg_policies where tablename = 'assessment' and policyname = 'assessment_insert') as "insertCheck"`
    )[0];
  const asOwnerUser = (tx: postgres.TransactionSql) => tx`
    select set_config('app.tenant_id', ${A.id}, true), set_config('app.actor_type', 'user', true),
           set_config('app.user_id', ${user("owner").id}, true), set_config('app.role', 'owner', true),
           set_config('app.branch_ids', ${A.branches.map((b) => b.id).join(",")}, true)`;

  it("refuses while a placement test exists (the seed has one per branch; one more here)", async () => {
    const err = await ownerRolledBack(async (tx) => {
      await asOwnerUser(tx);
      const [b] = await tx<{ id: string }[]>`
        insert into room_booking (tenant_id, branch_id, room_id, starts_at, ends_at, purpose, people_count)
        values (${A.id}, ${B1}, ${ROOM1.id}, ${SUN.starts}::timestamptz, ${SUN.ends}::timestamptz, 'placement_test', 1) returning id`;
      await tx`insert into placement_test (tenant_id, branch_id, student_id, room_booking_id) values (${A.id}, ${B1}, ${LEAD1.id}, ${b.id})`;
      await tx.unsafe(DOWN_0147);
      return "ran";
    });
    expect((err as Error).message).toMatch(/placement tests exist; remove them .* before rolling back 0147/);
  });

  it("refuses while a placement_test.* audit entry exists", async () => {
    const err = await ownerRolledBack(async (tx) => {
      // Without tests (the seed has one per branch), so only the audit entry stops it.
      await tx`alter table placement_test no force row level security`;
      await tx`delete from placement_test`;
      await tx`alter table placement_test force row level security`;
      await tx`alter table audit_log no force row level security`;
      await tx`insert into audit_log (tenant_id, branch_id, actor_type, action, entity_type, entity_id)
               values (${A.id}, ${B1}, 'system', 'placement_test.booked', 'placement_test', ${randomUUID()})`;
      await tx`alter table audit_log force row level security`;
      await tx.unsafe(DOWN_0147);
      return "ran";
    });
    expect((err as Error).message).toMatch(/audit_log has placement_test entries/);
  });

  it("restores 0146's state (0143's action list, 0063/0116's assessment policies, no table or column) and the up file re-applies it", async () => {
    const out = await ownerRolledBack(async (tx) => {
      const before = await state(tx);
      // 0148 (#148, idx 115) is newer (and runs 0149, #149, idx 116, 0151, #147, idx 117, 0152, #181, idx 118, 0153, #171, idx 119, and 0154, #175, idx 120, first): rolled back first, as db:rollback would, and re-applied last.
      await dropAuditRowsOutside(tx, [ROLLBACK_0148, DOWN_0147]);
      await tx.unsafe(ROLLBACK_0148);
      await tx.unsafe(CLEAR_0147);
      await tx.unsafe(DOWN_0147);
      const down = await state(tx);
      await tx.unsafe(UP_0147);
      await tx.unsafe(REAPPLY_0148);
      return { before, down, up: await state(tx) };
    });
    if (out instanceof Error) throw out;
    expect(out.before).toMatchObject({ table: true, column: true, fns: 6, triggers: 4, action: true, older: true });
    expect(out.before.insertCheck).toContain("app_teacher_placement_writer");
    expect(out.down).toEqual({
      table: false,
      column: false,
      fns: 0,
      triggers: 0,
      action: false,
      older: true,
      insertCheck: "app_can_write_assessment(kind, class_id, student_id)",
    });
    expect(out.up).toEqual(out.before);
  });

  it("is chained after 0148 (newer): ROLLBACK_0146 runs it first and REAPPLY_0146 re-applies it last", async () => {
    expect(ROLLBACK_0147).toBe(`${ROLLBACK_0148}\n${CLEAR_0147}\n${DOWN_0147}`);
    expect(REAPPLY_0147).toBe(`${UP_0147}\n${REAPPLY_0148}`);
    expect(ROLLBACK_0146).toBe(`${ROLLBACK_0147}\n${DOWN_0146}`);
    expect(REAPPLY_0146).toBe(`${UP_0146}\n${REAPPLY_0147}`);
    const out = await ownerRolledBack(async (tx) => {
      await dropAuditRowsOutside(tx, [ROLLBACK_0146]);
      await tx.unsafe(ROLLBACK_0146);
      const down = await state(tx);
      await tx.unsafe(REAPPLY_0146);
      return { down, up: await state(tx) };
    });
    if (out instanceof Error) throw out;
    expect(out.down).toMatchObject({ table: false, action: false });
    expect(out.up).toMatchObject({ table: true, action: true, fns: 6, triggers: 4 });
  });
});
