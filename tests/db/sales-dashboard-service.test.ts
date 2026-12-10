// Sales dashboard, service level (issue #164): getSalesDashboard as the APP role against the seed (tenant A,
// and tenant B for isolation). The accrual job runs as the system actor (app_commission_accrue_pending).
// Covered: what counts as an enrolment (row 189), revenue by kind, the pipeline and the conversion cohort
// (row 190), and the visibility attacks of the contract: sales get only their own figures and no
// other person's amount anywhere in the result, branch managers and accountants only their branches, HR and
// teachers are refused before any query, another center never appears. Every case rolls back.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { addMonths, monthOfDate } from "@/features/commission/form";
import { getSalesDashboard } from "@/features/sales-dashboard/service";
import type { PersonFigures, SalesDashboard } from "@/features/sales-dashboard/types";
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
const S1 = "00000000-0000-4000-8000-0000000f1641"; // branch 1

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
const data = <T,>(r: { ok: boolean; data?: T; error?: unknown }): T => {
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return r.data as T;
};
const dash = async (tx: Tx, c: Ctx, input: Record<string, unknown> = {}) => data(await getSalesDashboard({ tx }, c, { month: THIS, ...input }));
const branchOf = (d: SalesDashboard, id: string) => d.branches.find((b) => b.branchId === id)!;
const personOf = (d: SalesDashboard, branchId: string, userId: string): PersonFigures | undefined => branchOf(d, branchId)?.people.find((p) => p.salesUserId === userId);

async function extraSales(tx: Tx, id: string, branchId: string, name: string): Promise<void> {
  await tx.execute(sql`insert into app_user (id, tenant_id, email, full_name, role, status)
                       values (${id}, ${A.id}, ${`${id.slice(-4)}.dashboard@mau-a.example`}, ${name}, 'sales', 'active')`);
  await tx.execute(sql`insert into user_branch (tenant_id, user_id, branch_id) values (${A.id}, ${id}, ${branchId})`);
}

/** As the owner: a manual enrolment at `branchId`, credited to `salesperson`; a new student unless `studentId` is given (then a renewal). */
async function newEnrolment(tx: Tx, T: typeof A, branchId: string, salesperson: string | null, o: { studentId?: string; start?: string; agreed?: number } = {}): Promise<{ id: string; studentId: string }> {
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
async function refundSome(tx: Tx, enrolmentId: string, amount: number): Promise<void> {
  const [refund] = await rows<{ refund_id: string; status: string }>(
    tx,
    sql`select refund_id, status from app_request_refund(${enrolmentId}::uuid, ${amount}::bigint, 0::bigint, null::integer, false,
          (now() at time zone ${ZONE})::date, 'Hoàn một phần (mẫu)', 'cash', now(), ${crypto.randomUUID()}::uuid)`,
  );
  if (refund.status !== "approved") {
    await setSetting(tx, "refunds.allow_self_approval", true);
    await tx.execute(sql`select * from app_decide_refund(${refund.refund_id}::uuid, true, 'cash', now(), null::text)`);
  }
}
async function setSetting(tx: Tx, key: string, value: unknown, back: RequestContext = OWNER) {
  await as(tx, OWNER);
  await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, ${key}, ${JSON.stringify(value)}::jsonb)
                       on conflict (tenant_id, key) do update set value = excluded.value`);
  await as(tx, back);
}
async function sourceId(tx: Tx, T: typeof A, key: string): Promise<string> {
  const [s] = await rows<{ id: string }>(tx, sql`select id from lead_source where tenant_id = ${T.id} and system_key = ${key}`);
  return s.id;
}
let leadNo = 0;
async function addLead(tx: Tx, T: typeof A, branchId: string, stage: string, assigned: string | null, source = "facebook"): Promise<string> {
  const [s] = await rows<{ id: string }>(
    tx,
    sql`insert into student (tenant_id, branch_id, student_code, full_name, status)
        values (${T.id}, ${branchId}, ${`SL-${++leadNo}-${crypto.randomUUID().slice(0, 6)}`}, 'Học Viên Tiềm Năng (Mẫu)', 'lead') returning id`,
  );
  await tx.execute(
    sql`insert into lead (tenant_id, student_id, branch_id, stage, assigned_user_id, lead_source_id)
        values (${T.id}, ${s.id}, ${branchId}, 'enquiry', ${assigned}, ${await sourceId(tx, T, source)})`,
  );
  // Later stages are reached the way the app reaches them (app_lead_move); "enrolled" needs an active enrolment.
  if (stage === "enrolled") await newEnrolment(tx, T, branchId, null, { studentId: s.id });
  const [now] = await rows<{ stage: string }>(tx, sql`select stage from lead where tenant_id = ${T.id} and student_id = ${s.id}`);
  if (now.stage !== stage) {
    await tx.execute(sql`select app_lead_move(${s.id}::uuid, ${stage}, ${stage === "lost" ? "price" : null}::text, null::text)`);
  }
  return s.id;
}
async function setTarget(tx: Tx, branchId: string, userId: string | null, revenue: number | null, enrolments: number | null, month = THIS) {
  await as(tx, OWNER);
  await tx.execute(sql`insert into sales_target (tenant_id, branch_id, month, sales_user_id, revenue_target_vnd, enrolment_target)
                       values (${A.id}, ${branchId}, ${`${month}-01`}, ${userId}, ${revenue}, ${enrolments})`);
}

describe("enrolments counted (row 189) and revenue by kind (row 140)", () => {
  it("counts an enrolment in the month of its first non-voided payment; a later payment, a refund or an unpaid enrolment change nothing", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      const before = await dash(tx, OWNER);
      const beforePrev = await dash(tx, OWNER, { month: PREV });
      const e1 = await newEnrolment(tx, A, B2, SALES); // first payment last month, a second one this month
      await pay(tx, e1.id, 1_000_000, inPrev());
      await pay(tx, e1.id, 1_000_000);
      const e2 = await newEnrolment(tx, A, B2, SALES); // first payment this month
      await pay(tx, e2.id, 1_000_000);
      await newEnrolment(tx, A, B2, SALES); // never paid
      const e4 = await newEnrolment(tx, A, B2, SALES); // the first payment (last month) is voided, so the next one counts
      const p1 = await pay(tx, e4.id, 500_000, inPrev(10));
      await tx.execute(sql`select * from app_void_payment(${p1}::uuid, 'Nhập sai (mẫu)')`);
      await pay(tx, e4.id, 500_000);
      const e5 = await newEnrolment(tx, A, B2, SALES); // refunded afterwards: still counted
      await pay(tx, e5.id, 2_000_000);
      await refundSome(tx, e5.id, 300_000);
      await accrue(tx, A, OWNER);
      return { before, beforePrev, now: await dash(tx, OWNER), prev: await dash(tx, OWNER, { month: PREV }) };
    });
    const n = (d: SalesDashboard) => personOf(d, B2, SALES)?.enrolments ?? 0;
    expect(n(r.now) - n(r.before)).toBe(3); // e2, e4, e5
    expect(n(r.prev) - n(r.beforePrev)).toBe(1); // e1 only: e4's voided payment does not count
  });

  it("the new-vs-renewal split counts both kinds always; the setting decides what counts toward the target; revenue by kind sums to the revenue figure", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      const before = personOf(await dash(tx, OWNER), B2, SALES)?.enrolments ?? 0;
      const first = await newEnrolment(tx, A, B2, SALES, { start: "2026-01-05" });
      await pay(tx, first.id, 1_000_000);
      const again = await newEnrolment(tx, A, B2, SALES, { studentId: first.studentId, start: "2026-06-05" }); // a second enrolment of the student: a renewal
      await pay(tx, again.id, 1_500_000);
      await refundSome(tx, again.id, 100_000);
      await accrue(tx, A, OWNER);
      const both = await dash(tx, OWNER);
      await setSetting(tx, "sales.enrolment_target_counts", "new_only");
      const onlyNew = await dash(tx, OWNER);
      return { before, both, onlyNew };
    });
    const p = personOf(r.both, B2, SALES)!;
    expect(r.both.enrolmentCounts).toBe("new_and_renewal");
    expect(p.enrolments - r.before).toBe(2);
    expect(p.byKind.renewal.enrolments).toBeGreaterThanOrEqual(1);
    expect(p.byKind.new.revenueVnd + p.byKind.renewal.revenueVnd).toBe(p.revenueVnd);
    const q = personOf(r.onlyNew, B2, SALES)!;
    expect(r.onlyNew.enrolmentCounts).toBe("new_only");
    expect(q.enrolments).toBe(q.byKind.new.enrolments);
    expect(q.byKind).toEqual(p.byKind);
    // The branch figure is the sum of the people.
    const b = branchOf(r.both, B2);
    expect(b.total!.enrolments).toBe(b.people.reduce((a, x) => a + x.enrolments, 0));
    expect(b.total!.revenueVnd).toBe(b.people.reduce((a, x) => a + x.revenueVnd, 0));
  });
});

describe("pipeline and conversion (row 190)", () => {
  it("open stages count now whatever the month; enrolled and lost only in the month they were reached; an unused stage shows only with leads", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      const before = await dash(tx, OWNER);
      await addLead(tx, A, B2, "enquiry", SALES);
      await addLead(tx, A, B2, "enquiry", SALES);
      await addLead(tx, A, B2, "enrolled", SALES);
      await addLead(tx, A, B2, "lost", SALES);
      await addLead(tx, A, B2, "enquiry", null);
      const now = await dash(tx, OWNER);
      const prev = await dash(tx, OWNER, { month: PREV });
      await setSetting(tx, "leads.trial_stages", false);
      await addLead(tx, A, B2, "trial", SALES);
      const noTrial = await dash(tx, OWNER);
      return { before, now, prev, noTrial };
    });
    const count = (d: SalesDashboard, stage: string, p: "person" | "total" | "unassigned") => {
      const b = branchOf(d, B2);
      const list = p === "person" ? personOf(d, B2, SALES)?.pipeline : p === "total" ? b.total!.pipeline : b.total!.unassignedPipeline;
      return list?.find((s) => s.stage === stage)?.count ?? 0;
    };
    expect(count(r.now, "enquiry", "person") - count(r.before, "enquiry", "person")).toBe(2);
    expect(count(r.now, "enrolled", "person") - count(r.before, "enrolled", "person")).toBe(1);
    expect(count(r.now, "lost", "person") - count(r.before, "lost", "person")).toBe(1);
    expect(count(r.now, "enquiry", "unassigned") - count(r.before, "enquiry", "unassigned")).toBe(1);
    expect(count(r.now, "enquiry", "total") - count(r.before, "enquiry", "total")).toBe(3);
    // Last month: open leads are still counted (now), the ones closed this month are not.
    expect(count(r.prev, "enquiry", "person")).toBe(count(r.now, "enquiry", "person"));
    expect(count(r.prev, "enrolled", "person")).toBe(0);
    expect(count(r.prev, "lost", "person")).toBe(0);
    // The center stopped using the trial stages: the stage with a lead still shows (marked), the empty one does not.
    const stages = personOf(r.noTrial, B2, SALES)!.pipeline;
    expect(stages.find((s) => s.stage === "trial")).toMatchObject({ enabled: false, count: 1 });
    expect(stages.some((s) => s.stage === "trial_done")).toBe(false);
  });

  it("conversion by source covers the leads created in the month; the unassigned ones appear only in the manager's totals", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      await addLead(tx, A, B2, "enrolled", SALES, "facebook");
      await addLead(tx, A, B2, "lost", SALES, "facebook");
      await addLead(tx, A, B2, "enquiry", SALES, "walk_in");
      await addLead(tx, A, B2, "enquiry", null, "zalo");
      return { now: await dash(tx, OWNER), prev: await dash(tx, OWNER, { month: PREV }) };
    });
    const mine = personOf(r.now, B2, SALES)!.conversion;
    const fb = mine.find((c) => c.systemKey === "facebook")!;
    expect(fb.leads).toBeGreaterThanOrEqual(2);
    expect(fb.enrolled).toBeGreaterThanOrEqual(1);
    expect(fb.lost).toBeGreaterThanOrEqual(1);
    expect(mine.find((c) => c.systemKey === "zalo")).toBeUndefined();
    expect(branchOf(r.now, B2).total!.unassignedConversion.find((c) => c.systemKey === "zalo")?.leads).toBeGreaterThanOrEqual(1);
    expect(branchOf(r.now, B2).total!.conversion.find((c) => c.systemKey === "zalo")).toBeDefined();
    // Leads created now are not in last month's cohort.
    expect(personOf(r.prev, B2, SALES)?.conversion ?? []).toEqual([]);
  });
});

describe("visibility attacks of the contract", () => {
  const B_AMOUNT = 7_654_321;
  const B_TARGET = 91_234_567;
  async function fixture(tx: Tx) {
    await extraSales(tx, S2, B2, "Tư vấn Đối Thủ (Mẫu)");
    const mine = await newEnrolment(tx, A, B2, SALES);
    await pay(tx, mine.id, 1_111_000);
    const theirs = await newEnrolment(tx, A, B2, S2);
    await pay(tx, theirs.id, B_AMOUNT);
    await accrue(tx, A, OWNER);
    await setTarget(tx, B2, S2, B_TARGET, 4321);
    await addLead(tx, A, B2, "enquiry", S2, "website");
    await addLead(tx, A, B2, "enquiry", SALES, "facebook");
    await addLead(tx, A, B2, "enquiry", null, "zalo");
  }

  it("sales A sees only A: no other person's figures or amounts anywhere, a leaderboard of names and ranks, no branch total", async () => {
    const c = ctx("sales");
    const r = await inRollback(OWNER, async (tx) => {
      await fixture(tx);
      await as(tx, c);
      const mine = await dash(tx, c);
      const rawLines = await rows<{ sales_user_id: string }>(tx, sql`select sales_user_id from commission_line`);
      return { mine, rawLines };
    });
    const text = JSON.stringify(r.mine);
    for (const secret of [String(B_AMOUNT), String(B_TARGET), "4321", "Đối Thủ"]) {
      if (secret === "Đối Thủ") continue; // the name is allowed on the leaderboard, checked below
      expect(text, secret).not.toContain(secret);
    }
    expect(text).not.toContain("unassigned");
    const b = branchOf(r.mine, B2);
    expect(r.mine.branches.map((x) => x.branchId)).toEqual([B2]);
    expect(b.total).toBeNull();
    expect(b.people.map((p) => p.salesUserId)).toEqual([SALES]);
    expect(b.people[0].revenueVnd).toBeGreaterThanOrEqual(1_111_000);
    expect(b.people[0].pipeline.find((s) => s.stage === "enquiry")?.count).toBeGreaterThanOrEqual(1);
    // The leaderboard: both names and ranks, never an amount.
    const names = b.leaderboard.map((e) => e.salesName);
    expect(names).toContain("Tư vấn Đối Thủ (Mẫu)");
    expect(b.leaderboard.length).toBeGreaterThanOrEqual(2);
    for (const e of b.leaderboard) expect(e.revenueVnd).toBeNull();
    expect(b.leaderboard.filter((e) => e.isMe).map((e) => e.salesUserId)).toEqual([SALES]);
    // No other user's id in the sales entry: null on every row but their own, and nowhere in the leaderboard JSON.
    for (const e of b.leaderboard) expect(e.salesUserId).toBe(e.isMe ? SALES : null);
    expect(b.leaderboard.length).toBeGreaterThan(b.leaderboard.filter((e) => e.isMe).length);
    expect(JSON.stringify(b.leaderboard)).not.toContain(S2);
    expect(b.leaderboard.find((e) => e.salesUserId === SALES)!.rank).toBeGreaterThan(b.leaderboard.find((e) => e.salesName.includes("Đối Thủ"))!.rank);
    expect(b.people[0].rank).toBe(b.leaderboard.find((e) => e.isMe)!.rank);
    // Defence in depth: raw SQL as sales returns only their own lines.
    expect(r.rawLines.length).toBeGreaterThan(0);
    for (const l of r.rawLines) expect(l.sales_user_id).toBe(SALES);
  });

  it("sales A asking for B is refused with reason own; a branch that is not theirs with reason branch; an upper-case own id is fine", async () => {
    const c = ctx("sales");
    const r = await inRollback(OWNER, async (tx) => {
      await fixture(tx);
      await as(tx, c);
      return {
        other: await refused(() => getSalesDashboard({ tx }, c, { month: THIS, salesUserId: S2 })),
        branch: await refused(() => getSalesDashboard({ tx }, c, { month: THIS, branchId: B1 })),
        self: await getSalesDashboard({ tx }, c, { month: THIS, salesUserId: SALES.toUpperCase() }),
      };
    });
    expect(r.other).toBeInstanceOf(ForbiddenError);
    expect(r.other).toMatchObject({ reason: "own" });
    expect(r.branch).toBeInstanceOf(ForbiddenError);
    expect(r.branch).toMatchObject({ reason: "branch" });
    expect(r.self.ok).toBe(true);
  });

  it("a branch manager sees the people of their branch with amounts and nothing of the other branch; the other branch and its people are refused", async () => {
    const bm = ctx("branch_manager");
    expect(bm.branchIds).toEqual([B1]);
    const r = await inRollback(OWNER, async (tx) => {
      await fixture(tx);
      await extraSales(tx, S1, B1, "Tư vấn Chi Nhánh Một (Mẫu)");
      const e = await newEnrolment(tx, A, B1, S1);
      await pay(tx, e.id, 3_210_000);
      await accrue(tx, A, OWNER);
      await as(tx, bm);
      return {
        d: await dash(tx, bm),
        otherBranch: await refused(() => getSalesDashboard({ tx }, bm, { month: THIS, branchId: B2 })),
        otherPerson: await getSalesDashboard({ tx }, bm, { month: THIS, salesUserId: S2 }),
        samePerson: await getSalesDashboard({ tx }, bm, { month: THIS, salesUserId: S1 }),
      };
    });
    expect(r.d.branches.map((b) => b.branchId)).toEqual([B1]);
    expect(personOf(r.d, B1, S1)).toMatchObject({ revenueVnd: 3_210_000, enrolments: 1 });
    expect(branchOf(r.d, B1).total).not.toBeNull();
    const text = JSON.stringify(r.d);
    // (SALES has a seeded commission line at branch 1, so the manager may see that person there.)
    for (const secret of [String(B_AMOUNT), String(B_TARGET), "Đối Thủ", S2]) expect(text, secret).not.toContain(secret);
    expect(r.otherBranch).toBeInstanceOf(ForbiddenError);
    expect(r.otherBranch).toMatchObject({ reason: "branch" });
    expect(r.otherPerson).toMatchObject({ ok: false, error: { code: "sales_dashboard.sales_user_invalid" } });
    expect(r.samePerson.ok).toBe(true);
  });

  it("an accountant reads only the branches they are assigned to (row 34); the owner reads all", async () => {
    const acc = ctx("accountant", [B1]);
    const r = await inRollback(OWNER, async (tx) => {
      await fixture(tx);
      const owner = await dash(tx, OWNER);
      await as(tx, acc);
      return { owner, d: await dash(tx, acc), other: await refused(() => getSalesDashboard({ tx }, acc, { month: THIS, branchId: B2 })) };
    });
    expect(r.d.branches.map((b) => b.branchId)).toEqual([B1]);
    expect(JSON.stringify(r.d)).not.toContain(String(B_AMOUNT));
    expect(r.other).toBeInstanceOf(ForbiddenError);
    expect(new Set(r.owner.branches.map((b) => b.branchId))).toEqual(new Set([B1, B2]));
    expect(personOf(r.owner, B2, S2)).toMatchObject({ revenueVnd: B_AMOUNT, revenueTargetVnd: B_TARGET, enrolmentTarget: 4321 });
    const lb = branchOf(r.owner, B2).leaderboard;
    expect(lb.find((e) => e.salesUserId === S2)!.revenueVnd).toBe(B_AMOUNT);
  });

  it("HR and teachers are refused before any query runs, whatever the input", async () => {
    const broken = new Proxy({}, { get: () => { throw new Error("a query ran for a refused role"); } }) as unknown as Tx;
    for (const role of ["hr", "teacher"] as const) {
      for (const input of [{}, { month: "nope" }, { branchId: B1 }, { salesUserId: "x" }, null]) {
        const e = await refused(() => getSalesDashboard({ tx: broken }, ctx(role), input as never));
        expect(e, `${role} ${JSON.stringify(input)}`).toBeInstanceOf(ForbiddenError);
        expect(e).toMatchObject({ reason: "role" });
      }
    }
  });

  it("another center's lines, leads and targets never appear", async () => {
    const tbOwner = TB.users.find((u) => u.role === "owner")!;
    const tbCtx: Ctx = { tenantId: TB.id, userId: tbOwner.id, role: "owner", branchIds: TB.branches.map((b) => b.id) };
    const tbSales = TB.users.find((u) => u.role === "sales")!;
    const tbBranch = tbSales.branchIds[0];
    const r = await inRollback(tbCtx, async (tx) => {
      const e = await newEnrolment(tx, TB, tbBranch, tbSales.id);
      await pay(tx, e.id, 5_432_100);
      await accrue(tx, TB, tbCtx, tbCtx.branchIds);
      await addLead(tx, TB, tbBranch, "enquiry", tbSales.id);
      const theirs = await getSalesDashboard({ tx }, tbCtx, { month: THIS });
      // Same transaction, now as tenant A's owner: the other center's rows are invisible.
      await as(tx, OWNER);
      return { theirs, mine: await dash(tx, OWNER) };
    });
    // The other center's own view has its salesperson, its pipeline lead and only its branches.
    const theirs = data(r.theirs);
    expect(theirs.branches.map((b) => b.branchId).sort()).toEqual(TB.branches.map((b) => b.id).sort());
    expect(personOf(theirs, tbBranch, tbSales.id)?.pipeline.find((p) => p.stage === "enquiry")?.count).toBeGreaterThanOrEqual(1);
    const text = JSON.stringify(r.mine);
    expect(text).not.toContain(tbSales.id);
    expect(text).not.toContain(TB.id);
    for (const b of r.mine.branches) expect([B1, B2]).toContain(b.branchId);
  });
});

describe("month boundary in the center's time zone and ids of another center (visibility attacks of the contract)", () => {
  const lastDay = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate();
  it("a payment just after local midnight belongs to the local month, not the UTC one; just before midnight stays in the month", async () => {
    const before = addMonths(PREV, -1);
    const r = await inRollback(OWNER, async (tx) => {
      await extraSales(tx, S2, B2, "Tư vấn Ranh Giới (Mẫu)");
      // (A lead's created_at is stamped by the database, so the lead cohort boundary is covered in the e2e spec and by monthUtcBounds' unit test.)
      // Payments, one enrolment each (first payment month decides): 17:30Z on the day before is 00:30 local on day 1.
      const e1 = await newEnrolment(tx, A, B2, S2);
      await pay(tx, e1.id, 1_000_000, `${PREV}-01 00:30:00+07`);
      const e2 = await newEnrolment(tx, A, B2, S2);
      await pay(tx, e2.id, 2_000_000, `${PREV}-${lastDay(PREV)} 23:30:00+07`);
      const e3 = await newEnrolment(tx, A, B2, S2);
      await pay(tx, e3.id, 4_000_000, `${before}-${lastDay(before)} 23:30:00+07`);
      await accrue(tx, A, OWNER);
      return { prev: await dash(tx, OWNER, { month: PREV }), before: await dash(tx, OWNER, { month: before }), cur: await dash(tx, OWNER, { month: THIS }) };
    });
    expect(personOf(r.prev, B2, S2)).toMatchObject({ revenueVnd: 3_000_000, enrolments: 2 });
    expect(personOf(r.before, B2, S2)).toMatchObject({ revenueVnd: 4_000_000, enrolments: 1 });
    expect(personOf(r.cur, B2, S2)?.revenueVnd ?? 0).toBe(0);
  });

  it("ids of another center find nothing: its branch is refused or empty, its salesperson is invalid, and the reverse", async () => {
    const tbOwner = TB.users.find((u) => u.role === "owner")!;
    const tbCtx: Ctx = { tenantId: TB.id, userId: tbOwner.id, role: "owner", branchIds: TB.branches.map((b) => b.id) };
    const tbSales = TB.users.find((u) => u.role === "sales")!;
    const tbBranch = TB.branches[0].id;
    const bm = ctx("branch_manager");
    const r = await inRollback(OWNER, async (tx) => {
      await extraSales(tx, S2, B2, "Tư vấn Đối Thủ (Mẫu)");
      await as(tx, bm);
      const bmBranch = await refused(() => getSalesDashboard({ tx }, bm, { month: THIS, branchId: tbBranch }));
      const bmPerson = await getSalesDashboard({ tx }, bm, { month: THIS, salesUserId: tbSales.id });
      const ownerBranch = await getSalesDashboard({ tx }, OWNER, { month: THIS, branchId: tbBranch }).catch((e) => e);
      const ownerPerson = await getSalesDashboard({ tx }, OWNER, { month: THIS, salesUserId: tbSales.id });
      // Tenant B's owner holding tenant A's ids.
      await as(tx, tbCtx);
      const tbBranchA = await getSalesDashboard({ tx }, tbCtx, { month: THIS, branchId: B2 }).catch((e) => e);
      const tbPersonA = await getSalesDashboard({ tx }, tbCtx, { month: THIS, salesUserId: SALES });
      return { bmBranch, bmPerson, ownerBranch, ownerPerson, tbBranchA, tbPersonA };
    });
    expect(r.bmBranch).toBeInstanceOf(ForbiddenError);
    expect(r.bmPerson).toMatchObject({ ok: false, error: { code: "sales_dashboard.sales_user_invalid" } });
    expect(r.ownerPerson).toMatchObject({ ok: false, error: { code: "sales_dashboard.sales_user_invalid" } });
    expect(r.tbPersonA).toMatchObject({ ok: false, error: { code: "sales_dashboard.sales_user_invalid" } });
    // A refusal, or an empty result: never a row of the other center.
    for (const [res, other] of [[r.ownerBranch, TB.id], [r.tbBranchA, A.id]] as const) {
      if (res instanceof Error) continue;
      const text = JSON.stringify(res);
      expect(text).not.toContain(other);
      expect(text).not.toContain("Đối Thủ");
      const d = (res as { ok: boolean; data?: SalesDashboard }).data;
      for (const b of d?.branches ?? []) expect(b.people.length + b.leaderboard.length).toBe(0);
    }
  });
});

describe("input", () => {
  it("rejects a bad month and unknown fields; the current month is the default; the setting defaults to new and renewal", async () => {
    const r = await inRollback(OWNER, async (tx) => ({
      bad: await getSalesDashboard({ tx }, OWNER, { month: "2026-13" }),
      invalid: await getSalesDashboard({ tx }, OWNER, { salesUserId: "not-a-uuid" }),
      unknown: await getSalesDashboard({ tx }, OWNER, { extra: 1 } as never),
      def: await getSalesDashboard({ tx }, OWNER, {}),
    }));
    expect(r.bad).toMatchObject({ ok: false, error: { code: "sales_dashboard.month_invalid" } });
    expect(r.invalid).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
    expect(r.unknown).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
    const d = data(r.def);
    expect(d.month).toBe(THIS);
    expect(d.enrolmentCounts).toBe("new_and_renewal");
  });
});
