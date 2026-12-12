// Sales dashboard trend, service level (issue #324): getSalesTrend as the APP role against the seed (tenant A, and
// tenant B for isolation); helpers as in sales-dashboard-service.test.ts (#164). Covered: six months in one read, the
// last month equals the dashboard to the đồng, months without a target stay null, sales read only their own rows and
// targets (no other person, no branch target), branch managers and accountants only their branches, HR and teachers
// are refused before any query, another center never appears. Every case rolls back.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { addMonths, monthOfDate } from "@/features/commission/form";
import { getCommissionSummary } from "@/features/commission/service";
import { getSalesDashboard } from "@/features/sales-dashboard/service";
import { monthlyFigures } from "@/features/sales-dashboard/trend";
import { getSalesTrend } from "@/features/sales-dashboard/trend-service";
import type { SalesDashboard } from "@/features/sales-dashboard/types";
import { todayIn } from "@/lib/format/date";
import { ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

type Ctx = PermissionContext & { branchIds: string[] };
const [A, TB] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const user = (role: StaffRole) => A.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole, branchIds?: string[]): Ctx => ({
  tenantId: A.id,
  userId: user(role).id,
  role,
  branchIds: branchIds ?? (role === "owner" ? [B1, B2] : user(role).branchIds),
});
const sysCtx = (t: { id: string }, branchIds: string[]): RequestContext => ({ actorType: "system", tenantId: t.id, userId: null, role: null, branchIds });
const SALES = user("sales").id;
const OWNER = ctx("owner");
const ZONE = "Asia/Ho_Chi_Minh";
const THIS = monthOfDate(todayIn(ZONE));
const PREV = addMonths(THIS, -1);
/** Other fake salespeople (rolled back with each case). */
const S2 = "00000000-0000-4000-8000-0000000f1640"; // branch 2, next to SALES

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
async function rows<T = Record<string, unknown>>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
const as = (tx: Tx, c: RequestContext) => setRequestContext(tx, c);
async function refused(fn: () => Promise<unknown>): Promise<unknown> {
  try {
    await fn();
  } catch (e) {
    return e;
  }
  return null;
}
const data = <T>(r: { ok: boolean; data?: T; error?: unknown }): T => {
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return r.data as T;
};
const dash = async (tx: Tx, c: Ctx, input: Record<string, unknown> = {}) => data(await getSalesDashboard({ tx }, c, { month: THIS, ...input }));
const branchOf = (d: SalesDashboard, id: string) => d.branches.find((b) => b.branchId === id)!;

async function extraSales(tx: Tx, id: string, branchId: string, name: string): Promise<void> {
  await tx.execute(sql`insert into app_user (id, tenant_id, email, full_name, role, status)
                       values (${id}, ${A.id}, ${`${id.slice(-4)}.dashboard@mau-a.example`}, ${name}, 'sales', 'active')`);
  await tx.execute(sql`insert into user_branch (tenant_id, user_id, branch_id) values (${A.id}, ${id}, ${branchId})`);
}

/** As the owner: a manual enrolment at `branchId`, credited to `salesperson`; a new student unless `studentId` is given (then a renewal). */
async function newEnrolment(
  tx: Tx,
  T: typeof A,
  branchId: string,
  salesperson: string | null,
  o: { studentId?: string; start?: string; agreed?: number } = {},
): Promise<{ id: string; studentId: string }> {
  let studentId = o.studentId;
  if (!studentId) {
    const [s] = await rows<{ id: string }>(
      tx,
      sql`insert into student (tenant_id, branch_id, student_code, full_name)
          values (${T.id}, ${branchId}, ${`SD-${crypto.randomUUID().slice(0, 8)}`}, 'Học Viên Tổng Quan (Mẫu)') returning id`,
    );
    studentId = s.id;
  }
  const course = T.records.courses.find((c) => c.branchIds.includes(branchId))!;
  const [e] = await rows<{ id: string }>(
    tx,
    sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased, salesperson_user_id)
        values (${T.id}, ${branchId}, ${studentId}, ${course.id}, ${o.start ?? "2026-01-05"}, ${course.sessionCount}, ${salesperson}) returning id`,
  );
  await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
                       select ${T.id}, ${branchId}, ${e.id}, 1, f.fee_vnd, ${o.agreed ?? 20_000_000}
                         from enrolment x left join course_fee f on f.tenant_id = x.tenant_id and f.course_id = x.course_id and f.branch_id = x.branch_id
                        where x.id = ${e.id}`);
  return { id: e.id, studentId };
}
async function pay(tx: Tx, enrolmentId: string, amount: number, paidAt?: string): Promise<string> {
  const [p] = await rows<{ payment_id: string }>(
    tx,
    sql`select payment_id from app_record_payment(${enrolmentId}::uuid, ${amount}::bigint, 'cash',
          ${paidAt ?? new Date(Date.now() - 60_000).toISOString()}::timestamptz, 'Ghi bù (mẫu)'::text, true, ${crypto.randomUUID()}::uuid)`,
  );
  return p.payment_id;
}
const inPrev = (day = 15) => `${PREV}-${String(day).padStart(2, "0")}T05:00:00Z`;
async function accrue(tx: Tx, T: typeof A, back: RequestContext, branchIds = [B1, B2]): Promise<void> {
  await as(tx, sysCtx(T, branchIds));
  await tx.execute(sql`select * from app_commission_accrue_pending(200::integer)`);
  await as(tx, back);
}
async function setTarget(tx: Tx, branchId: string, userId: string | null, revenue: number | null, enrolments: number | null, month = THIS) {
  await as(tx, OWNER);
  // The seed already holds targets for some months: replace them inside this rolled-back case.
  await tx.execute(sql`delete from sales_target where tenant_id = ${A.id} and branch_id = ${branchId} and month = ${`${month}-01`}::date and sales_user_id is not distinct from ${userId}::uuid`);
  await tx.execute(sql`insert into sales_target (tenant_id, branch_id, month, sales_user_id, revenue_target_vnd, enrolment_target)
                       values (${A.id}, ${branchId}, ${`${month}-01`}, ${userId}, ${revenue}, ${enrolments})`);
}

const trend = async (tx: Tx, c: Ctx, input: Record<string, unknown> = {}) => data(await getSalesTrend({ tx }, c, { month: THIS, ...input }));
const M3 = addMonths(THIS, -3);
const inM3 = `${M3}-15T05:00:00Z`;

async function fixture(tx: Tx) {
  await extraSales(tx, S2, B2, "Tư vấn Đối Thủ (Mẫu)");
  const mine = await newEnrolment(tx, A, B2, SALES);
  await pay(tx, mine.id, 1_111_000, inM3);
  await pay(tx, mine.id, 222_000);
  const renewal = await newEnrolment(tx, A, B2, SALES, { studentId: mine.studentId });
  await pay(tx, renewal.id, 333_000);
  const theirs = await newEnrolment(tx, A, B2, S2);
  await pay(tx, theirs.id, 7_654_321, inPrev());
  await pay(tx, theirs.id, 4_000_000);
  const other = await newEnrolment(tx, A, B1, null);
  await pay(tx, other.id, 999_000);
  await accrue(tx, A, OWNER);
  await setTarget(tx, B2, SALES, 5_000_000, 4, THIS);
  await setTarget(tx, B2, S2, 91_234_567, 4321, THIS);
  await setTarget(tx, B2, null, 123_456_789, null, PREV);
  await setTarget(tx, B2, SALES, 777_000, 2, M3);
}

describe("getSalesTrend: one read of six months (#324)", () => {
  it("covers the six months ending at the chosen one, and the last month equals the dashboard to the đồng", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      await fixture(tx);
      return { t: await trend(tx, OWNER), d: await dash(tx, OWNER), prev: await dash(tx, OWNER, { month: PREV }), early: await trend(tx, OWNER, { month: "2025-03" }) };
    });
    expect(r.t.months).toHaveLength(6);
    expect(r.t.months[5]).toBe(THIS);
    expect(r.t.months[0]).toBe(addMonths(THIS, -5));
    expect(r.early.months).toEqual(["2024-10", "2024-11", "2024-12", "2025-01", "2025-02", "2025-03"]);
    for (const bid of [B1, B2]) {
      const m = monthlyFigures(r.t, { branchId: bid, salesUserId: null }, r.d.enrolmentCounts);
      const b = branchOf(r.d, bid);
      expect(m[5]).toMatchObject({
        month: THIS,
        revenueVnd: b.total!.revenueVnd,
        revenueTargetVnd: b.total!.revenueTargetVnd,
        enrolments: b.total!.enrolments,
        enrolmentTarget: b.total!.enrolmentTarget,
        newEnrolments: b.total!.byKind.new.enrolments,
        renewalEnrolments: b.total!.byKind.renewal.enrolments,
      });
      const p = branchOf(r.prev, bid).total!;
      expect(m[4]).toMatchObject({ month: PREV, revenueVnd: p.revenueVnd, revenueTargetVnd: p.revenueTargetVnd, enrolments: p.enrolments });
      for (const person of b.people) {
        const pm = monthlyFigures(r.t, { branchId: bid, salesUserId: person.salesUserId }, r.d.enrolmentCounts)[5];
        expect(pm, person.salesName).toMatchObject({
          revenueVnd: person.revenueVnd,
          revenueTargetVnd: person.revenueTargetVnd,
          enrolments: person.enrolments,
          enrolmentTarget: person.enrolmentTarget,
        });
      }
    }
    // Month by month: the older payment lands in its own month, the target of a month with none stays null.
    const m = monthlyFigures(r.t, { branchId: B2, salesUserId: null }, "new_and_renewal");
    const at = (month: string) => m.find((x) => x.month === month)!;
    expect(at(M3).revenueVnd).toBeGreaterThanOrEqual(1_111_000);
    expect(at(M3).revenueTargetVnd).toBe(777_000);
    expect(at(PREV).revenueTargetVnd).toBe(123_456_789); // the branch's own figure
    expect(at(addMonths(THIS, -2)).revenueTargetVnd).toBeNull();
    expect(at(addMonths(THIS, -2)).enrolmentTarget).toBeNull();
  });

  it("branch manager and accountant read only their branches", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      await fixture(tx);
      const bm = ctx("branch_manager");
      const acc = ctx("accountant", [B1]);
      return { bm: await trend(tx, bm), acc: await trend(tx, acc), bmCtx: bm, accCtx: acc };
    });
    for (const [t, c] of [
      [r.bm, r.bmCtx],
      [r.acc, r.accCtx],
    ] as const) {
      const allowed = new Set(c.branchIds);
      for (const x of [...t.rows, ...t.targets]) expect(allowed.has(x.branchId)).toBe(true);
    }
  });

  it("sales get only their own rows and targets: no other person, no branch target, no other branch", async () => {
    const c = ctx("sales");
    const r = await inRollback(OWNER, async (tx) => {
      await as(tx, c);
      const before = await trend(tx, c);
      await as(tx, OWNER);
      await fixture(tx);
      await as(tx, c);
      return { after: await trend(tx, c), before };
    });
    const text = JSON.stringify(r.after);
    for (const secret of ["7654321", "4000000", "91234567", "4321", "123456789", S2, "999000"]) expect(text, secret).not.toContain(secret);
    expect(r.after.rows.length).toBeGreaterThan(0);
    for (const x of r.after.rows) expect(x.salesUserId).toBe(SALES);
    for (const x of r.after.targets) expect(x.salesUserId).toBe(SALES);
    expect(r.after.targets.some((x) => x.revenueTargetVnd === 777_000)).toBe(true);
    const mine = monthlyFigures(r.after, { branchId: B2, salesUserId: SALES }, "new_and_renewal");
    const was = monthlyFigures(r.before, { branchId: B2, salesUserId: SALES }, "new_and_renewal");
    expect(mine[5].revenueVnd - was[5].revenueVnd).toBe(222_000 + 333_000);
    expect(mine[5].revenueTargetVnd).toBe(5_000_000);
  });

  it("reads `span` months in one go (the period and the one before it, #388) and carries the commission of each month, narrowed to the caller for sales", async () => {
    const c = ctx("sales");
    const r = await inRollback(OWNER, async (tx) => {
      await fixture(tx);
      const summary = data(await getCommissionSummary({ tx }, OWNER, { month: THIS }));
      const owner = await trend(tx, OWNER, { span: 12 });
      await as(tx, c);
      const own = await trend(tx, c, { span: 12 });
      const ownSummary = data(await getCommissionSummary({ tx }, c, { month: THIS }));
      return { summary, owner, own, ownSummary };
    });
    expect(r.owner.months).toHaveLength(12);
    expect(r.owner.months[11]).toBe(THIS);
    const sum = (t: typeof r.owner) => t.rows.filter((x) => x.month === THIS).reduce((a, x) => a + x.commissionVnd, 0);
    // The month's commission equals the commission summary's amount (same lines, same month).
    expect(sum(r.owner)).toBe(r.summary.totals.amountVnd);
    expect(sum(r.own)).toBe(r.ownSummary.totals.amountVnd);
    expect(r.own.rows.length).toBeGreaterThan(0);
    for (const x of r.own.rows) expect(x.salesUserId).toBe(SALES);
  });

  it("sales asking for another person or another branch is refused (own, branch); HR and teachers are refused before any query", async () => {
    const c = ctx("sales");
    const other = ctx("branch_manager").branchIds.find((b) => !c.branchIds.includes(b));
    const r = await inRollback(OWNER, async (tx) => {
      await as(tx, c);
      const own = await refused(() => getSalesTrend({ tx }, c, { month: THIS, salesUserId: S2 }));
      const branch = other ? await refused(() => getSalesTrend({ tx }, c, { month: THIS, branchId: other })) : null;
      const upper = await getSalesTrend({ tx }, c, { month: THIS, salesUserId: SALES.toUpperCase() });
      const hr = await refused(() => getSalesTrend({ tx }, ctx("hr"), { month: THIS }));
      const teacher = await refused(() => getSalesTrend({ tx }, ctx("teacher"), { month: THIS }));
      return { own, branch, upper, hr, teacher };
    });
    expect(r.own).toBeInstanceOf(ForbiddenError);
    expect((r.own as ForbiddenError).reason).toBe("own");
    if (other) expect((r.branch as ForbiddenError).reason).toBe("branch");
    expect(r.upper.ok).toBe(true);
    expect(r.hr).toBeInstanceOf(ForbiddenError);
    expect(r.teacher).toBeInstanceOf(ForbiddenError);
  });

  it("a bad month is an error result, unknown fields are rejected, another center's data never appears", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      const bad = await getSalesTrend({ tx }, OWNER, { month: "zzz" });
      const extra = await getSalesTrend({ tx }, OWNER, { month: THIS, nope: 1 } as never);
      const t = await trend(tx, OWNER);
      return { bad, extra, t };
    });
    expect(r.bad.ok).toBe(false);
    expect(r.extra.ok).toBe(false);
    const own = new Set([B1, B2]);
    for (const x of [...r.t.rows, ...r.t.targets]) expect(own.has(x.branchId)).toBe(true);
    // The other center's owner sees only their branches.
    const tbOwner = TB.users.find((u) => u.role === "owner")!;
    const tbCtx: Ctx = { tenantId: TB.id, userId: tbOwner.id, role: "owner", branchIds: TB.branches.map((b) => b.id) };
    const theirs = await inRollback(tbCtx, async (tx) => trend(tx, tbCtx));
    for (const x of [...theirs.rows, ...theirs.targets]) expect(own.has(x.branchId)).toBe(false);
  });
});
