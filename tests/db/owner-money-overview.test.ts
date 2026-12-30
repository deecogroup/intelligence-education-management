// Owner business performance, money section (issue #156), end to end as the APP role with fake data. Every case
// runs in a rolled-back transaction; nothing is committed.
// * Same figures as the reports (AC2): for each of the 13 months the overview's earned, received-not-earned and
//   outstanding equal getEarnedTuition(month) totals and byBranch; collected and refunds equal getCashReport
//   ({ from: m, to: m }) rows to the dong; overdue equals getEarnedOutstandingReport's overdue.
// * getCashMonths(range).rows equal getCashReport(range).rows.
// * getDiscountMonths: a superseded revision is not counted, a cancelled enrolment is, a line saved at 23:30 local
//   on the last day of a month counts in that month, the other center's lines never appear.
// * Who: owner both branches; branch manager and accountant their branch (ForbiddenError for the other);
//   HR, sales and teachers ForbiddenError before any query, and 42501 from the database when called directly.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { getCashMonths, getCashReport } from "@/features/finance-reports/cash-service";
import { getEarnedOutstandingReport } from "@/features/finance-reports/service";
import { buildMoneyOverview } from "@/features/owner-overview/money-model";
import { moneyMonths } from "@/features/owner-overview/money-params";
import { getOverviewEarned, getOverviewFlows } from "@/features/owner-overview/money-service";
import { createPromotion } from "@/features/promotions/service";
import type { StaffContext } from "@/lib/auth/session";
import { todayIn } from "@/lib/format/date";
import { ForbiddenError } from "@/lib/permissions/map";
import { getDiscountMonths, getEarnedTuition } from "@/modules/records";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const user = (role: StaffRole, t = A) => t.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole, t = A): StaffContext => ({
  actorType: "user",
  tenantId: t.id,
  userId: user(role, t).id,
  role,
  branchIds: role === "owner" ? t.branches.map((b) => b.id) : user(role, t).branchIds,
});
const STARTERS = A.records.courses.find((c) => c.billingUnit === "sessions" && c.branchIds.includes(B1) && c.branchIds.includes(B2))!;
const TODAY = todayIn("Asia/Ho_Chi_Minh");
const MONTH = TODAY.slice(0, 7);
const MONTHS = moneyMonths(MONTH);
const FROM = MONTHS[0];
const MID = MONTHS[6]; // a month well inside the window, whatever today is

let app: { db: Db; close: () => Promise<void> };
let owner: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 4 });
  owner = createDb(process.env.DATABASE_OWNER_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
  await owner?.close();
});

class Rollback extends Error {}
async function inRollback<T>(c: StaffContext, fn: (tx: Tx) => Promise<T>, db?: Db): Promise<T> {
  let out: T | undefined;
  await withTenant(
    c,
    async (tx) => {
      out = await fn(tx);
      throw new Rollback();
    },
    db ?? app.db,
  ).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
  return out as T;
}
const rows = async <T>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];

let seq = 0;
async function enrol(tx: Tx, branchId: string, withPrice = true) {
  const code = `OV-${++seq}-${Date.now().toString(36)}`;
  const [s] = await rows<{ id: string }>(tx, sql`insert into student (tenant_id, branch_id, student_code, full_name) values (${A.id}, ${branchId}, ${code}, ${`Học Viên Tổng Quan ${code} (Mẫu)`}) returning id`);
  const [e] = await rows<{ id: string }>(tx, sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased) values (${A.id}, ${branchId}, ${s.id}, ${STARTERS.id}, '2026-01-05'::date, 10) returning id`);
  if (withPrice)
    await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, list_price_vnd, agreed_price_vnd, created_by)
                       values (${A.id}, ${branchId}, ${e.id}, (select f.fee_vnd from course_fee f where f.course_id = ${STARTERS.id} and f.branch_id = ${branchId}), 20000000, ${user("owner").id})`);
  return e.id;
}
const pay = (tx: Tx, enrolmentId: string, amount: number, at: string) =>
  tx.execute(sql`select * from app_record_payment(${enrolmentId}::uuid, ${amount}::bigint, 'cash', ${at}::timestamptz, 'Nhập bù phiếu thu cũ (mẫu)', false, ${randomUUID()}::uuid)`);
const setSetting = (tx: Tx, key: string, value: unknown) =>
  tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, ${key}, ${JSON.stringify(value)}::jsonb) on conflict (tenant_id, key) do update set value = excluded.value`);

/** Both branches: payments in the oldest and the newest months of the range, an approved refund, and discount lines. */
async function fixture(tx: Tx) {
  const e1 = await enrol(tx, B1);
  const e2 = await enrol(tx, B2);
  await pay(tx, e1, 3_000_001, `${FROM}-20T09:00:00+07:00`);
  await pay(tx, e1, 2_000_002, `${MID}-10T09:00:00+07:00`);
  await pay(tx, e2, 4_000_004, `${MID}-12T09:00:00+07:00`);
  // The 2nd of this month, or now while that is still ahead: the database refuses a future payment.
  await pay(tx, e2, 1_000_005, new Date(Math.min(Date.parse(`${MONTH}-02T09:00:00+07:00`), Date.now())).toISOString());
  await setSetting(tx, "refunds.approval_required", false);
  await tx.execute(sql`select * from app_request_refund(${e1}::uuid, 700001::bigint, 0::bigint, null::integer, false, ${MID + "-20"}::date, 'Gia đình đổi lịch (mẫu)', 'cash', ${MID + "-21T10:00:00+07:00"}::timestamptz, ${randomUUID()}::uuid)`);
  return { e1, e2 };
}

async function promotion(tx: Tx) {
  const saved = await createPromotion({ tx }, ctx("owner"), {
    status: "active",
    body: { name: "Ưu đãi tổng quan (mẫu)", kind: "standard", discountType: "percent", percentBp: 1000, amountVnd: null, allCourses: true, courseIds: [], allBranches: false, branchIds: [B1, B2], validFrom: TODAY, validTo: null, combinable: true, usageLimit: null },
  });
  if (!saved.ok) throw new Error(JSON.stringify(saved));
  return saved.data.promotionId;
}
/**
 * Discount lines get their date from the database (enrolment_discount_stamp: created_at = now()), so the month edges
 * can only be tested with the stamp switched off. That needs the table owner, in a transaction that is rolled back;
 * the figures are still read by the app's own functions under the context's row security.
 */
const inOwnerRollback = <T,>(c: StaffContext, fn: (tx: Tx) => Promise<T>) =>
  inRollback(
    c,
    async (tx) => {
      await tx.execute(sql`alter table enrolment_discount disable trigger enrolment_discount_stamp`);
      return fn(tx);
    },
    owner.db,
  );
async function discountLine(tx: Tx, branchId: string, promotionId: string, amount: number, createdAt: string, opts: { cancelled?: boolean; supersede?: boolean } = {}) {
  const e = await enrol(tx, branchId, false);
  // Revision 1 carries the discount: agreed price = list price - the lines.
  await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd) values (${A.id}, ${branchId}, ${e}, 1, (select f.fee_vnd from course_fee f where f.course_id = ${STARTERS.id} and f.branch_id = ${branchId}), (select f.fee_vnd from course_fee f where f.course_id = ${STARTERS.id} and f.branch_id = ${branchId}) - ${amount}::bigint)`);
  await tx.execute(sql`insert into enrolment_discount (tenant_id, branch_id, enrolment_id, price_revision, promotion_id, amount_vnd, created_at) values (${A.id}, ${branchId}, ${e}, 1, ${promotionId}, ${amount}, ${createdAt}::timestamptz)`);
  if (opts.supersede) await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd) values (${A.id}, ${branchId}, ${e}, 2, (select f.fee_vnd from course_fee f where f.course_id = ${STARTERS.id} and f.branch_id = ${branchId}), (select f.fee_vnd from course_fee f where f.course_id = ${STARTERS.id} and f.branch_id = ${branchId}))`);
  if (opts.cancelled) await tx.execute(sql`update enrolment set status = 'cancelled' where id = ${e}`);
  return e;
}

const OWNER = ctx("owner");
const read = async (tx: Tx, c: StaffContext, branchIds: string[], month = MONTH) => {
  const [earned, flows] = await Promise.all([getOverviewEarned(tx, c, { branchIds, month }), getOverviewFlows(tx, c, { branchIds, month })]);
  return { earned, flows };
};

describe("the overview equals the reports it links to (AC2)", () => {
  it("each of the 13 months: earned, received-not-earned, outstanding equal getEarnedTuition; collected and refunds equal getCashReport", async () => {
    await inRollback(OWNER, async (tx) => {
      await fixture(tx);
      const { earned, flows } = await read(tx, OWNER, [B1, B2]);
      const o = buildMoneyOverview({ month: MONTH, currentMonth: MONTH, branches: [{ id: B1, name: "1" }, { id: B2, name: "2" }], earned, flows });
      expect(o.months.map((m) => m.month)).toEqual(MONTHS);
      let nonZero = 0;
      for (const m of o.months) {
        const single = await getEarnedTuition(tx, OWNER, { branchIds: [B1, B2], month: m.month });
        expect(m.total.earnedVnd, m.month).toBe(single.totals.earnedInPeriodVnd);
        expect(m.total.receivedNotEarnedVnd, m.month).toBe(single.totals.receivedNotEarnedVnd);
        expect(m.total.outstandingVnd, m.month).toBe(single.totals.earnedNotPaidVnd);
        for (const b of [B1, B2]) {
          expect(m.byBranch[b].earnedVnd, `${m.month} ${b}`).toBe(single.byBranch[b]?.earnedInPeriodVnd ?? 0);
          expect(m.byBranch[b].receivedNotEarnedVnd).toBe(single.byBranch[b]?.receivedNotEarnedVnd ?? 0);
          expect(m.byBranch[b].outstandingVnd).toBe(single.byBranch[b]?.earnedNotPaidVnd ?? 0);
        }
        const cash = await getCashReport(tx, OWNER, { branchIds: [B1, B2], from: m.month, to: m.month });
        const rowOf = (b: string | null) => cash.rows.find((r) => r.branchId === b)!;
        expect(m.total.collectedVnd, m.month).toBe(rowOf(null).collectedVnd);
        expect(m.total.refundVnd, m.month).toBe(rowOf(null).refundVnd);
        for (const b of [B1, B2]) {
          expect(m.byBranch[b].collectedVnd).toBe(rowOf(b).collectedVnd);
          expect(m.byBranch[b].refundVnd).toBe(rowOf(b).refundVnd);
        }
        if (m.total.collectedVnd > 0 || m.total.earnedVnd > 0) nonZero++;
      }
      // Not vacuous: the oldest and the newest months of the range carry the fixture's payments.
      expect(o.months[0].total.collectedVnd).toBeGreaterThanOrEqual(3_000_001);
      expect(o.months[12].total.collectedVnd).toBeGreaterThanOrEqual(1_000_005);
      expect(nonZero).toBeGreaterThan(2);
      expect(o.months.find((m) => m.month === MID)!.total.refundVnd).toBeGreaterThanOrEqual(700_001);
    });
  });

  it("overdue equals the earned report's overdue, total and per age", async () => {
    await inRollback(OWNER, async (tx) => {
      const { earned, flows } = await read(tx, OWNER, [B1, B2]);
      const o = buildMoneyOverview({ month: MONTH, currentMonth: MONTH, branches: [{ id: B1, name: "1" }, { id: B2, name: "2" }], earned, flows });
      const report = await getEarnedOutstandingReport(tx, OWNER, { branchIds: [B1, B2], month: MONTH });
      expect(o.overdue.total).toEqual(report.overdue);
      const sum = [B1, B2].reduce((n, b) => n + o.overdue.byBranch[b].total.amountVnd, 0);
      expect(sum).toBe(report.overdue.total.amountVnd);
    });
  });

  it("an earlier chosen month reads the same figures as the report for that month", async () => {
    await inRollback(OWNER, async (tx) => {
      const { earned } = await read(tx, OWNER, [B1, B2], "2026-03");
      expect(earned).toHaveLength(13);
      expect(earned.at(-1)!.month).toBe("2026-03");
      const single = await getEarnedTuition(tx, OWNER, { branchIds: [B1, B2], month: "2026-03" });
      expect(earned.at(-1)!.totals).toEqual(single.totals);
    });
  });
});

describe("getCashMonths", () => {
  it("rows equal getCashReport's rows for the same range, and the total too", async () => {
    await inRollback(OWNER, async (tx) => {
      await fixture(tx);
      const q = { branchIds: [B1, B2], from: FROM, to: MONTH };
      const months = await getCashMonths(tx, OWNER, q);
      const report = await getCashReport(tx, OWNER, q);
      expect(months.rows).toEqual(report.rows);
      expect(months.total).toEqual(report.total);
      expect(months.rows.some((r) => r.collectedVnd > 0)).toBe(true);
      // One branch: no combined row.
      const one = await getCashMonths(tx, OWNER, { ...q, branchIds: [B1] });
      expect(one.rows.every((r) => r.branchId === B1)).toBe(true);
      expect(one.rows).toEqual((await getCashReport(tx, OWNER, { ...q, branchIds: [B1] })).rows);
    });
  });
});

describe("getDiscountMonths", () => {
  it("counts the current revision's lines in the tenant-local month of their date, a cancelled enrolment included", async () => {
    await inOwnerRollback(OWNER, async (tx) => {
      const before = await getDiscountMonths(tx, OWNER, { branchIds: [B1, B2], from: "2026-01", to: "2026-03" });
      const at = (r: typeof before, month: string, b: string) => r.cells.find((c) => c.month === month && c.branchId === b)?.discountVnd ?? 0;
      const promo = await promotion(tx);
      await discountLine(tx, B1, promo, 100_001, "2026-01-31T23:30:00+07:00"); // 16:30 UTC: January in both calendars
      await discountLine(tx, B1, promo, 200_002, "2026-02-01T00:30:00+07:00"); // 17:30 UTC on 31 Jan: February in the tenant's calendar
      await discountLine(tx, B2, promo, 300_003, "2026-02-10T09:00:00+07:00", { cancelled: true });
      await discountLine(tx, B2, promo, 400_004, "2026-02-11T09:00:00+07:00", { supersede: true }); // revision 2 replaced it: not counted
      const after = await getDiscountMonths(tx, OWNER, { branchIds: [B1, B2], from: "2026-01", to: "2026-03" });
      expect(at(after, "2026-01", B1) - at(before, "2026-01", B1)).toBe(100_001);
      expect(at(after, "2026-02", B1) - at(before, "2026-02", B1)).toBe(200_002);
      expect(at(after, "2026-02", B2) - at(before, "2026-02", B2)).toBe(300_003);
      expect(at(after, "2026-03", B1)).toBe(at(before, "2026-03", B1));
      // A narrower range leaves the other months out; one branch leaves the other out.
      const feb = await getDiscountMonths(tx, OWNER, { branchIds: [B1], from: "2026-02", to: "2026-02" });
      expect(feb.cells.every((c) => c.month === "2026-02" && c.branchId === B1)).toBe(true);
      // The overview model reads the same cells.
      const flowsOnly = await getOverviewFlows(tx, OWNER, { branchIds: [B1, B2], month: "2026-03" });
      expect(flowsOnly.discounts.cells.find((c) => c.month === "2026-02" && c.branchId === B1)!.discountVnd).toBe(at(after, "2026-02", B1));
    });
  });

  it("is a boundary-exact half-open range in the tenant's calendar and rejects a bad range", async () => {
    await inOwnerRollback(OWNER, async (tx) => {
      const promo = await promotion(tx);
      await discountLine(tx, B1, promo, 7_001, "2026-04-30T23:59:59+07:00");
      await discountLine(tx, B1, promo, 7_002, "2026-05-01T00:00:00+07:00");
      const r = await getDiscountMonths(tx, OWNER, { branchIds: [B1], from: "2026-04", to: "2026-04" });
      expect(r.cells.map((c) => c.discountVnd)).toContain(7_001);
      expect(r.cells.map((c) => c.discountVnd)).not.toContain(7_002);
      await expect(getDiscountMonths(tx, OWNER, { branchIds: [B1], from: "2026-05", to: "2026-04" })).rejects.toBeInstanceOf(RangeError);
      expect((await getDiscountMonths(tx, OWNER, { branchIds: [], from: "2026-04", to: "2026-04" })).cells).toEqual([]);
    });
  });

  it("never shows the other center's lines", async () => {
    await inOwnerRollback(OWNER, async (tx) => {
      const promo = await promotion(tx);
      await discountLine(tx, B1, promo, 9_009, "2026-02-03T09:00:00+07:00");
      expect((await getDiscountMonths(tx, OWNER, { branchIds: [B1], from: "2026-02", to: "2026-02" })).cells.some((c) => c.discountVnd >= 9_009)).toBe(true);
      // Center B's owner naming center A's branches is refused, and even with the permission check skipped
      // (a widened context) row security returns nothing.
      const b = ctx("owner", B);
      await setRequestContext(tx, b);
      await expect(getDiscountMonths(tx, b, { branchIds: [B1, B2], from: "2026-01", to: "2026-03" })).rejects.toBeInstanceOf(ForbiddenError);
      const widened = { ...b, branchIds: [B1, B2] };
      expect((await getDiscountMonths(tx, widened, { branchIds: [B1, B2], from: "2026-01", to: "2026-03" })).cells).toEqual([]);
    });
    await inRollback(ctx("owner", B), async (tx) => {
      const b = ctx("owner", B);
      const bIds = B.branches.map((x) => x.id);
      expect((await getCashMonths(tx, { ...b, branchIds: [B1, B2] }, { branchIds: [B1, B2], from: "2026-01", to: "2026-03" })).total.collectedVnd).toBe(0);
      expect((await getDiscountMonths(tx, b, { branchIds: bIds, from: "2026-01", to: "2026-03" })).cells.every((c) => bIds.includes(c.branchId))).toBe(true);
    });
  });
});

describe("who may read the overview", () => {
  it("owner reads both branches", async () => {
    await inRollback(OWNER, async (tx) => {
      const { earned, flows } = await read(tx, OWNER, [B1, B2]);
      expect(earned).toHaveLength(13);
      expect(flows.cash.rows.some((r) => r.branchId === B2)).toBe(true);
    });
  });

  it("a branch manager and an accountant get only their branch and a ForbiddenError for the other", async () => {
    for (const role of ["branch_manager", "accountant"] as const) {
      const c = ctx(role);
      const mine = c.branchIds[0];
      const other = [B1, B2].find((b) => !c.branchIds.includes(b));
      await inRollback(c, async (tx) => {
        const { earned, flows } = await read(tx, c, [mine]);
        expect(flows.cash.rows.every((r) => r.branchId === mine)).toBe(true);
        expect(flows.discounts.cells.every((x) => x.branchId === mine)).toBe(true);
        expect(flows.overdue.every((f) => f.branchId === mine)).toBe(true);
        for (const e of earned) expect(Object.keys(e.byBranch).every((b) => b === mine)).toBe(true);
        // The seed's accountant holds both branches, so only the branch manager has "another" branch to be refused.
        if (other) {
          await expect(getOverviewEarned(tx, c, { branchIds: [other], month: MONTH })).rejects.toBeInstanceOf(ForbiddenError);
          await expect(getOverviewFlows(tx, c, { branchIds: [other], month: MONTH })).rejects.toBeInstanceOf(ForbiddenError);
          await expect(getOverviewFlows(tx, c, { branchIds: [mine, other], month: MONTH })).rejects.toBeInstanceOf(ForbiddenError);
        }
        expect(role === "branch_manager" ? other : "x").toBeTruthy();
      });
    }
  });

  it("HR, sales and teachers are refused before any query, even with no branches", async () => {
    for (const role of ["hr", "sales", "teacher"] as const) {
      const c = ctx(role);
      for (const branchIds of [c.branchIds, []])
        await inRollback(c, async (tx) => {
          await expect(getOverviewEarned(tx, c, { branchIds, month: MONTH })).rejects.toBeInstanceOf(ForbiddenError);
          await expect(getOverviewFlows(tx, c, { branchIds, month: MONTH })).rejects.toBeInstanceOf(ForbiddenError);
          await expect(getDiscountMonths(tx, c, { branchIds, from: FROM, to: MONTH })).rejects.toBeInstanceOf(ForbiddenError);
          await expect(getCashMonths(tx, c, { branchIds, from: FROM, to: MONTH })).rejects.toBeInstanceOf(ForbiddenError);
        });
    }
  });

  it("the database refuses the earned months to those roles too (42501), when called directly", async () => {
    for (const role of ["hr", "sales", "teacher"] as const) {
      const c = ctx(role);
      await inRollback(c, async (tx) => {
        let code: string | undefined;
        try {
          await tx.execute(sql`select * from app_earned_tuition_inputs_months(array[${B1}]::uuid[], '2026-01-01'::date, '2026-02-01'::date)`);
        } catch (e) {
          code = (e as { cause?: { code?: string } }).cause?.code ?? (e as { code?: string }).code;
        }
        expect(code, role).toBe("42501");
      });
    }
  });
});
