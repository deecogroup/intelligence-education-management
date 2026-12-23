// New or renewal for commission (defaults row 140) when a student has two enrolments with the same
// start date, saved in one transaction (issue #290, drizzle/0083_commission_kind_tiebreak.sql).
// Before 0083 the random enrolment id decided which one was "earlier", so the enrolment paid first
// could be stamped renewal. Now: start date, then created_at, then when the first desk payment was
// recorded (imported payments left out: an import undo deletes them; none yet: last), then id. The
// students report's "returning" kind (row 181) uses the same order.
//
// Runs as the OWNER role (iem_owner) with the request context set, because some payments must be
// recorded earlier than others in one transaction (payment_guard sets created_at to now(), and one
// transaction has one now()). Each case first replaces payment_guard, inside its own transaction,
// with a copy that takes created_at from the transaction-local setting `iem_test.payment_created_at`
// when it is set. CREATE OR REPLACE FUNCTION takes no lock on payment and other sessions never see
// the copy (the transaction rolls back), so row security, triggers and table settings stay as they
// are and the suite stays parallel-safe. Every case rolls back.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { listStudentReportItems } from "@/features/student-reports/service";
import type { StaffContext } from "@/lib/auth/session";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { REAPPLY_0083, ROLLBACK_0083 } from "./rollback-0083";
import { endEnrolment } from "./end-enrolment";

const [A] = SEED_TENANTS;
const B2 = A.branches[1].id;
const user = (role: StaffRole) => A.users.find((u) => u.role === role)!.id;
const OWNER: StaffContext = { actorType: "user", tenantId: A.id, userId: user("owner"), role: "owner", branchIds: A.branches.map((b) => b.id) };
const SYSTEM: RequestContext = { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: A.branches.map((b) => b.id) };
const B1 = A.branches[0].id;
const SALES = user("sales");
const COURSE = A.records.courses.find((c) => c.branchIds.includes(B1) && c.branchIds.includes(B2))!;
const staff = (role: StaffRole): StaffContext => {
  const u = A.users.find((x) => x.role === role)!;
  return { actorType: "user", tenantId: A.id, userId: u.id, role, branchIds: u.branchIds };
};

let owner: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  owner = createDb(process.env.DATABASE_OWNER_URL!, { max: 1 });
});
afterAll(async () => {
  await owner?.close();
});

/** payment_guard as migrated (0048), except that an INSERT takes created_at from `iem_test.payment_created_at` when set. */
async function guardWithClock(tx: Tx): Promise<void> {
  const [{ def }] = await rows<{ def: string }>(tx, sql`select pg_get_functiondef('public.payment_guard()'::regprocedure) as def`);
  const line = "NEW.created_at := now();";
  if (def.split(line).length !== 2) throw new Error("payment_guard changed: update guardWithClock");
  await tx.execute(
    sql.raw(def.replace(line, "NEW.created_at := coalesce(nullif(current_setting('iem_test.payment_created_at', true), '')::timestamptz, now());")),
  );
}

class Rollback extends Error {}
async function inRollback<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  let out: T | undefined;
  await withTenant(
    OWNER,
    async (tx) => {
      await guardWithClock(tx);
      out = await fn(tx);
      throw new Rollback();
    },
    owner.db,
  ).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
  return out as T;
}
const rows = async <T>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];

/** A new student at the branch (default 2) with two enrolments starting today, saved in this transaction (one created_at). */
async function twins(tx: Tx, branchId = B2): Promise<{ studentId: string; ids: [string, string] }> {
  const salesperson = branchId === B2 ? SALES : null;
  const [s] = await rows<{ id: string }>(
    tx,
    sql`insert into student (tenant_id, branch_id, student_code, full_name)
        values (${A.id}, ${branchId}, ${`TB-${crypto.randomUUID().slice(0, 8)}`}, 'Học Viên Song Song (Mẫu)') returning id`,
  );
  const ids: string[] = [];
  for (let i = 0; i < 2; i++) {
    const [e] = await rows<{ id: string }>(
      tx,
      sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased, salesperson_user_id)
          values (${A.id}, ${branchId}, ${s.id}, ${COURSE.id}, current_date, ${COURSE.sessionCount}, ${salesperson}::uuid) returning id`,
    );
    ids.push(e.id);
  }
  return { studentId: s.id, ids: ids as [string, string] };
}

/** The next payment inserted in this transaction is recorded `hoursAgo` hours before now() (0: at now()). */
const clock = (tx: Tx, hoursAgo: number) =>
  tx.execute(
    sql`select set_config('iem_test.payment_created_at', ${hoursAgo ? sql`(now() - make_interval(hours => ${hoursAgo}::int))::text` : sql`''`}, true)`,
  );

/** As the owner: a desk payment on the enrolment; with `hourAgo`, recorded an hour before now() (earlier). */
async function pay(tx: Tx, enrolmentId: string, hourAgo = false): Promise<string> {
  await setRequestContext(tx, OWNER);
  await clock(tx, hourAgo ? 1 : 0);
  const [p] = await rows<{ payment_id: string }>(
    tx,
    sql`select payment_id from app_record_payment(${enrolmentId}::uuid, 1000000::bigint, 'cash',
          ${new Date(Date.now() - 7200_000).toISOString()}::timestamptz, null::text, true, ${crypto.randomUUID()}::uuid)`,
  );
  await clock(tx, 0);
  return p.payment_id;
}

/** As the owner: a payment-history import (0048) of one payment on the enrolment at branch 2, recorded two hours before now(). */
async function importPayment(tx: Tx, enrolmentId: string): Promise<string> {
  await setRequestContext(tx, OWNER);
  const [job] = await rows<{ id: string }>(
    tx,
    sql`insert into import_job (tenant_id, branch_id, created_by, kind, file_key, file_name, headers, total_rows, status)
        values (${A.id}, ${B2}, ${OWNER.userId}, 'payments', 'imports/payments.xlsx', 'payments.xlsx', '{a}', 1, 'validated') returning id`,
  );
  const [row] = await rows<{ id: string }>(
    tx,
    sql`insert into import_row (tenant_id, branch_id, import_job_id, row_number, data, status, action)
        values (${A.id}, ${B2}, ${job.id}, 2, '{"amount": "1.000.000"}'::jsonb, 'valid', 'create') returning id`,
  );
  await tx.execute(sql`update import_job set status = 'committed' where id = ${job.id}::uuid`);
  await clock(tx, 2);
  await tx.execute(
    sql`select * from app_import_payment(${row.id}::uuid, ${enrolmentId}::uuid, 1000000::bigint, 'cash',
          ${new Date(Date.now() - 400 * 24 * 3600_000).toISOString()}::timestamptz, null::text, null::text)`,
  );
  await clock(tx, 0);
  return job.id;
}

/** As the owner: undo the payment import (the job 'undone', then app_import_undo_payments deletes its payments). */
async function undoImport(tx: Tx, jobId: string): Promise<number> {
  await setRequestContext(tx, OWNER);
  await tx.execute(sql`update import_job set status = 'undone' where id = ${jobId}::uuid and status = 'committed'`);
  return (await rows<{ n: number }>(tx, sql`select app_import_undo_payments(${jobId}::uuid) as n`))[0].n;
}

/** As the system job: accrue what is pending. */
async function accrue(tx: Tx): Promise<void> {
  await setRequestContext(tx, SYSTEM);
  await tx.execute(sql`select * from app_commission_accrue_pending(100::integer)`);
}

const kindOf = async (tx: Tx, enrolmentId: string) => {
  await setRequestContext(tx, SYSTEM);
  return (await rows<{ k: string }>(tx, sql`select app_commission_enrolment_kind(${enrolmentId}::uuid) as k`))[0].k;
};
const lineKinds = async (tx: Tx, enrolmentId: string) => {
  await setRequestContext(tx, SYSTEM);
  return (await rows<{ kind: string; enrolment_kind: string }>(tx, sql`select kind, enrolment_kind from commission_line where enrolment_id = ${enrolmentId}::uuid order by created_at, kind`)).map(
    (l) => [l.kind, l.enrolment_kind],
  );
};
/** The students report's kind of each of the student's enrolments this month (new / returning), read as `who` (default the owner). */
async function reportKinds(tx: Tx, studentId: string, branchId = B2, who: StaffContext = OWNER): Promise<Record<string, string>> {
  await setRequestContext(tx, who);
  const month = (await rows<{ m: string }>(tx, sql`select to_char(current_date, 'YYYY-MM') as m`))[0].m;
  const out: Record<string, string> = {};
  for (const kind of ["new", "renewal", "returning"] as const) {
    const { items } = await listStudentReportItems(tx, who, { branchIds: [branchId], from: month, to: month, kind });
    for (const it of items) if ("enrolmentId" in it && it.studentId === studentId) out[it.enrolmentId] = kind;
  }
  return out;
}

describe("new or renewal: two enrolments with the same start date, saved together (#290)", () => {
  // Paid in both orders: the one paid first is new, the other renewal, whatever the ids.
  for (const order of ["first saved paid first", "second saved paid first"] as const) {
    it(`${order}: the payment recorded first makes its enrolment new, the other renewal; job, helper and report agree`, async () => {
      const r = await inRollback(async (tx) => {
        const { studentId, ids } = await twins(tx);
        const [paidFirst, paidSecond] = order === "first saved paid first" ? ids : [ids[1], ids[0]];
        await pay(tx, paidFirst, true);
        await accrue(tx); // the other enrolment has no payment yet
        const early = { first: await kindOf(tx, paidFirst), second: await kindOf(tx, paidSecond) };
        await pay(tx, paidSecond);
        await accrue(tx);
        return {
          early,
          first: await lineKinds(tx, paidFirst),
          second: await lineKinds(tx, paidSecond),
          helper: { first: await kindOf(tx, paidFirst), second: await kindOf(tx, paidSecond) },
          report: await reportKinds(tx, studentId),
          paidFirst,
          paidSecond,
        };
      });
      expect(r.first).toEqual([["payment", "new"]]);
      expect(r.second).toEqual([["payment", "renewal"]]);
      // Stable: what the helper says before the second payment is what it says after.
      expect(r.early).toEqual({ first: "new", second: "renewal" });
      expect(r.helper).toEqual({ first: "new", second: "renewal" });
      expect(r.report).toEqual({ [r.paidFirst]: "new", [r.paidSecond]: "returning" });
    });
  }

  it("the order does not change once set: a void of the first payment or a later payment keeps the kinds", async () => {
    const r = await inRollback(async (tx) => {
      const { ids } = await twins(tx);
      const [a, b] = ids;
      const pa = await pay(tx, b, true); // the second saved is paid first
      await accrue(tx);
      await setRequestContext(tx, OWNER);
      await tx.execute(sql`select app_void_payment(${pa}::uuid, 'Nhập nhầm (mẫu)')`);
      await pay(tx, a);
      await pay(tx, b);
      await accrue(tx);
      return { a: await lineKinds(tx, a), b: await lineKinds(tx, b) };
    });
    expect(r.a).toEqual([["payment", "renewal"]]);
    expect(r.b).toEqual([
      ["payment", "new"],
      ["payment", "new"],
      ["payment_void", "new"],
    ]);
  });

  it("an earlier start date or an earlier save still comes first; a cancelled sibling does not count", async () => {
    const r = await inRollback(async (tx) => {
      const { ids } = await twins(tx);
      const [a, b] = ids;
      await pay(tx, b, true);
      // a starts a day earlier: a is the earlier enrolment whatever was paid first.
      await tx.execute(sql`update enrolment set start_date = start_date - 1 where id = ${a}::uuid`);
      const earlierStart = { a: await kindOf(tx, a), b: await kindOf(tx, b) };
      await setRequestContext(tx, OWNER);
      await tx.execute(sql`update enrolment set start_date = start_date + 1 where id = ${a}::uuid`);
      await tx.execute(endEnrolment(b, "cancelled"));
      const cancelled = { a: await kindOf(tx, a) };
      return { earlierStart, cancelled };
    });
    expect(r.earlierStart).toEqual({ a: "new", b: "renewal" });
    expect(r.cancelled).toEqual({ a: "new" });
  });

  it("an imported payment does not count: import on one, desk payment on the other, undo, desk payment on the first (#290 review)", async () => {
    // With imported payments in the order, E1 (imported first) ranks first, so E2's line is
    // renewal; the undo deletes the import, E2 ranks first and E1's line is renewal too.
    const r = await inRollback(async (tx) => {
      const { studentId, ids } = await twins(tx);
      const [e1, e2] = ids;
      const job = await importPayment(tx, e1); // recorded two hours ago
      const imported = await rows<{ n: number }>(tx, sql`select count(*)::int as n from payment where enrolment_id = ${e1}::uuid and import_job_id is not null`);
      await pay(tx, e2, true); // at the desk, an hour ago
      await accrue(tx);
      const afterE2 = { e1: await kindOf(tx, e1), e2: await kindOf(tx, e2) };
      const undone = await undoImport(tx, job);
      const afterUndo = { e1: await kindOf(tx, e1), e2: await kindOf(tx, e2) };
      await pay(tx, e1); // at the desk, now
      await accrue(tx);
      return {
        imported: imported[0].n,
        undone,
        afterE2,
        afterUndo,
        e1: await lineKinds(tx, e1),
        e2: await lineKinds(tx, e2),
        report: await reportKinds(tx, studentId),
        e1Id: e1,
        e2Id: e2,
      };
    });
    expect(r.imported).toBe(1);
    expect(r.undone).toBe(1);
    expect(r.afterE2).toEqual({ e1: "renewal", e2: "new" });
    expect(r.afterUndo).toEqual(r.afterE2);
    expect(r.e1).toEqual([["payment", "renewal"]]);
    expect(r.e2).toEqual([["payment", "new"]]);
    expect(r.report).toEqual({ [r.e2Id]: "new", [r.e1Id]: "returning" });
  });

  it.each([
    ["sales", B2],
    ["branch_manager", B1],
  ] as const)("the report gives the same kinds read as %s of the branch as read as the owner", async (role, branchId) => {
    const r = await inRollback(async (tx) => {
      const { studentId, ids } = await twins(tx, branchId);
      await pay(tx, ids[1], true); // the second saved is paid first
      await pay(tx, ids[0]);
      return {
        owner: await reportKinds(tx, studentId, branchId),
        staff: await reportKinds(tx, studentId, branchId, staff(role)),
        ids,
      };
    });
    expect(r.owner).toEqual({ [r.ids[1]]: "new", [r.ids[0]]: "returning" });
    expect(r.staff).toEqual(r.owner);
  });

  it("neither paid yet: one new and one renewal, by id (deterministic)", async () => {
    const r = await inRollback(async (tx) => {
      const { ids } = await twins(tx);
      const sorted = [...ids].sort();
      return { lower: await kindOf(tx, sorted[0]), higher: await kindOf(tx, sorted[1]) };
    });
    expect(r).toEqual({ lower: "new", higher: "renewal" });
  });
});

describe("rollback of 0083 (drizzle/down/0083_commission_kind_tiebreak.sql)", () => {
  const src = (tx: Tx) => rows<{ s: string }>(tx, sql`select prosrc as s from pg_proc where proname = 'app_commission_enrolment_kind'`);

  it("restores 0055's function (ordered by id after created_at, payments ignored); the up file restores 0083's", async () => {
    const r = await inRollback(async (tx) => {
      const [before] = await src(tx);
      const { ids } = await twins(tx);
      const sorted = [...ids].sort();
      await pay(tx, sorted[1], true); // the higher id is paid first
      // ROLLBACK_0083 runs ROLLBACK_0084 (#111) first, whose ALTER TABLE enrolment is refused while
      // the inserts above still have deferred trigger events pending: fire them now.
      await tx.execute(sql`set constraints all immediate`);
      await tx.execute(sql.raw(ROLLBACK_0083));
      const [down] = await src(tx);
      const old = { lower: await kindOf(tx, sorted[0]), higher: await kindOf(tx, sorted[1]) };
      await tx.execute(sql.raw(REAPPLY_0083));
      const [up] = await src(tx);
      const now = { lower: await kindOf(tx, sorted[0]), higher: await kindOf(tx, sorted[1]) };
      return { before: before.s, down: down.s, up: up.s, old, now };
    });
    expect(r.down).not.toBe(r.before);
    expect(r.down).not.toMatch(/payment/);
    expect(r.down).toMatch(/\(o\.start_date, o\.created_at, o\.id\) < \(e\.start_date, e\.created_at, e\.id\)/);
    expect(r.up).toBe(r.before);
    // The bug of #290: 0055's rule ignores who paid first.
    expect(r.old).toEqual({ lower: "new", higher: "renewal" });
    expect(r.now).toEqual({ lower: "renewal", higher: "new" });
  });
});
