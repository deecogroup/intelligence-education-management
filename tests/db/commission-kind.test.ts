// New or renewal for commission (defaults row 140) when a student has two enrolments with the same
// start date, saved in one transaction (issue #290, drizzle/0080_commission_kind_tiebreak.sql).
// Before 0080 the random enrolment id decided which one was "earlier", so the enrolment paid first
// could be stamped renewal. Now: start date, then created_at, then when the first payment was
// recorded (none yet: last), then id. The students report's "returning" kind (row 181) uses the
// same order.
//
// Runs as the OWNER role (iem_owner) with the request context set, because the test moves one
// payment's created_at back an hour (payment_guard sets it to now(), and one transaction has one
// now()); row security is lifted on payment for that update only. Every case rolls back.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { listStudentReportItems } from "@/features/student-reports/service";
import type { StaffContext } from "@/lib/auth/session";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { REAPPLY_0080, ROLLBACK_0080 } from "./rollback-0080";

const [A] = SEED_TENANTS;
const B2 = A.branches[1].id;
const user = (role: StaffRole) => A.users.find((u) => u.role === role)!.id;
const OWNER: StaffContext = { actorType: "user", tenantId: A.id, userId: user("owner"), role: "owner", branchIds: A.branches.map((b) => b.id) };
const SYSTEM: RequestContext = { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: A.branches.map((b) => b.id) };
const SALES = user("sales");
const COURSE = A.records.courses.find((c) => c.branchIds.includes(B2))!;

let owner: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  owner = createDb(process.env.DATABASE_OWNER_URL!, { max: 1 });
});
afterAll(async () => {
  await owner?.close();
});

class Rollback extends Error {}
async function inRollback<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  let out: T | undefined;
  await withTenant(
    OWNER,
    async (tx) => {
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

/** A new student at branch 2 with two enrolments starting today, saved in this transaction (one created_at). */
async function twins(tx: Tx): Promise<{ studentId: string; ids: [string, string] }> {
  const [s] = await rows<{ id: string }>(
    tx,
    sql`insert into student (tenant_id, branch_id, student_code, full_name)
        values (${A.id}, ${B2}, ${`TB-${crypto.randomUUID().slice(0, 8)}`}, 'Học Viên Song Song (Mẫu)') returning id`,
  );
  const ids: string[] = [];
  for (let i = 0; i < 2; i++) {
    const [e] = await rows<{ id: string }>(
      tx,
      sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased, salesperson_user_id)
          values (${A.id}, ${B2}, ${s.id}, ${COURSE.id}, current_date, ${COURSE.sessionCount}, ${SALES}) returning id`,
    );
    ids.push(e.id);
  }
  return { studentId: s.id, ids: ids as [string, string] };
}

/** As the owner: a payment on the enrolment; with `hourAgo`, its created_at is moved an hour back (recorded earlier). */
async function pay(tx: Tx, enrolmentId: string, hourAgo = false): Promise<string> {
  await setRequestContext(tx, OWNER);
  const [p] = await rows<{ payment_id: string }>(
    tx,
    sql`select payment_id from app_record_payment(${enrolmentId}::uuid, 1000000::bigint, 'cash',
          ${new Date(Date.now() - 7200_000).toISOString()}::timestamptz, null::text, true, ${crypto.randomUUID()}::uuid)`,
  );
  if (hourAgo) {
    await tx.execute(sql.raw(`ALTER TABLE payment NO FORCE ROW LEVEL SECURITY; ALTER TABLE payment DISABLE TRIGGER payment_guard`));
    await tx.execute(sql`update payment set created_at = now() - interval '1 hour' where id = ${p.payment_id}::uuid`);
    await tx.execute(sql.raw(`ALTER TABLE payment ENABLE TRIGGER payment_guard; ALTER TABLE payment FORCE ROW LEVEL SECURITY`));
  }
  return p.payment_id;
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
/** The students report's kind of each of the student's enrolments this month (new / returning). */
async function reportKinds(tx: Tx, studentId: string): Promise<Record<string, string>> {
  await setRequestContext(tx, OWNER);
  const month = (await rows<{ m: string }>(tx, sql`select to_char(current_date, 'YYYY-MM') as m`))[0].m;
  const out: Record<string, string> = {};
  for (const kind of ["new", "renewal", "returning"] as const) {
    const { items } = await listStudentReportItems(tx, OWNER, { branchIds: [B2], from: month, to: month, kind });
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
      await tx.execute(sql`update enrolment set status = 'cancelled' where id = ${b}::uuid`);
      const cancelled = { a: await kindOf(tx, a) };
      return { earlierStart, cancelled };
    });
    expect(r.earlierStart).toEqual({ a: "new", b: "renewal" });
    expect(r.cancelled).toEqual({ a: "new" });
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

describe("rollback of 0080 (drizzle/down/0080_commission_kind_tiebreak.sql)", () => {
  const src = (tx: Tx) => rows<{ s: string }>(tx, sql`select prosrc as s from pg_proc where proname = 'app_commission_enrolment_kind'`);

  it("restores 0055's function (ordered by id after created_at, payments ignored); the up file restores 0080's", async () => {
    const r = await inRollback(async (tx) => {
      const [before] = await src(tx);
      const { ids } = await twins(tx);
      const sorted = [...ids].sort();
      await pay(tx, sorted[1], true); // the higher id is paid first
      await tx.execute(sql.raw(ROLLBACK_0080));
      const [down] = await src(tx);
      const old = { lower: await kindOf(tx, sorted[0]), higher: await kindOf(tx, sorted[1]) };
      await tx.execute(sql.raw(REAPPLY_0080));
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
