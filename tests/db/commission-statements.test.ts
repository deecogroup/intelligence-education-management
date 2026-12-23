// Monthly commission statements (issue #153, drizzle/0072_commission_statements.sql; defaults rows
// 9, 34, 145, 166, 177-180): app_commission_build_statements (build and rebuild, totals, tier
// bonus, late lines carried to the next month, refusals), the stale-tier check on approval, the
// lock after approval, and who reads or writes statements, attacked as the APP role (iem_app).
// Runs against the seed (scripts/db/seed-data.mts): tenant A, the branch manager works at branch 1,
// sales at branch 2, accountant, HR and teacher at both; a 5 % rule at both branches and a fixed
// 100 000 per new enrolment at branch 2, no tier rules; no statements are seeded (an empty seeded
// draft would block building the next month), and each case still clears drafts first. Every case
// rolls back.
import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { dropAuditRowsOutside } from "./audit-rollback";
import { DOWN_0070, REAPPLY_0070, ROLLBACK_0070 } from "./rollback-0070";
import { CLEAR_0072, DOWN_0072, REAPPLY_0072, ROLLBACK_0072, UP_0072 } from "./rollback-0072";
import { DOWN_0075, REAPPLY_0075, ROLLBACK_0075 } from "./rollback-0075";
import { DOWN_0077 } from "./rollback-0077";

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const user = (role: StaffRole) => A.users.find((u) => u.role === role)!.id;
const ctx = (role: StaffRole, branchIds?: string[]): RequestContext => ({
  tenantId: A.id,
  userId: user(role),
  role,
  branchIds: branchIds ?? (role === "owner" ? [B1, B2] : A.users.find((u) => u.role === role)!.branchIds),
});
const SYSTEM: RequestContext = { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] };
const SALES = user("sales");
const OWNER = user("owner");
/** Another person credited as a salesperson on a statement (the foreign key only needs a user of the center). */
const OTHER = user("branch_manager");
/** The seed's second sales user, who holds the seeded approved statements (#283 item 2); they are left out of what a test counts. */
const SEEDED_STATEMENTS_USER = A.users.filter((u) => u.role === "sales")[1].id;
const TZ = "Asia/Ho_Chi_Minh";

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 4 });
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
type PgFailure = { code?: string; constraint?: string; detail?: string; message: string };
async function fails(tx: Tx, q: ReturnType<typeof sql>): Promise<PgFailure> {
  try {
    await tx.transaction(async (sp) => {
      await sp.execute(q);
    });
  } catch (e) {
    type E = { message: string; code?: string; constraint_name?: string; detail?: string };
    const err = e as E & { cause?: E };
    const c = err.cause ?? err;
    return { code: c.code, constraint: c.constraint_name, detail: c.detail, message: c.message };
  }
  throw new Error("expected the statement to fail");
}
const as = (tx: Tx, c: RequestContext) => setRequestContext(tx, c);

/** First day of the tenant's current month and of the month before, as `YYYY-MM-DD`. */
async function months(tx: Tx): Promise<{ M: string; P: string; N: string }> {
  const [r] = await rows<{ m: string; p: string; n: string }>(
    tx,
    sql`select to_char(date_trunc('month', now() at time zone ${TZ}), 'YYYY-MM-DD') as m,
               to_char(date_trunc('month', now() at time zone ${TZ}) - interval '1 month', 'YYYY-MM-DD') as p,
               to_char(date_trunc('month', now() at time zone ${TZ}) + interval '1 month', 'YYYY-MM-DD') as n`,
  );
  return { M: r.m, P: r.p, N: r.n };
}
/** As the owner: discard every draft (any seeded draft would block a later month's build). */
const clearDrafts = (tx: Tx) => tx.execute(sql`delete from commission_statement where status = 'draft'`);

/** As the owner: a new student's enrolment at `branchId` credited to `salesperson`, priced at 10 000 000. */
async function newEnrolment(tx: Tx, branchId: string, salesperson: string): Promise<string> {
  const [s] = await rows<{ id: string }>(
    tx,
    sql`insert into student (tenant_id, branch_id, student_code, full_name)
        values (${A.id}, ${branchId}, ${`HH-${crypto.randomUUID().slice(0, 8)}`}, 'Học Viên Hoa Cúc (Mẫu)') returning id`,
  );
  const course = A.records.courses.find((c) => c.branchIds.includes(branchId))!;
  const [e] = await rows<{ id: string }>(
    tx,
    sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased, salesperson_user_id)
        values (${A.id}, ${branchId}, ${s.id}, ${course.id}, current_date, ${course.sessionCount}, ${salesperson}) returning id`,
  );
  await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
                       select ${A.id}, ${branchId}, ${e.id}, 1, f.fee_vnd, 10000000
                         from enrolment en left join course_fee f
                           on f.tenant_id = en.tenant_id and f.course_id = en.course_id and f.branch_id = en.branch_id
                        where en.id = ${e.id}`);
  return e.id;
}
/** As the owner: a payment of `amount` (paid an hour ago, or at `paidAt` with a note), then the accrual job as the system actor. */
async function pay(tx: Tx, enrolmentId: string, amount: number, paidAt?: string): Promise<string> {
  const [p] = await rows<{ payment_id: string }>(
    tx,
    sql`select payment_id from app_record_payment(${enrolmentId}::uuid, ${amount}::bigint, 'cash',
          ${paidAt ?? new Date(Date.now() - 3600_000).toISOString()}::timestamptz, ${paidAt ? "Thu muộn (mẫu)" : null}::text, true,
          ${crypto.randomUUID()}::uuid)`,
  );
  return p.payment_id;
}
async function accrue(tx: Tx, back: RequestContext): Promise<void> {
  await as(tx, SYSTEM);
  await tx.execute(sql`select * from app_commission_accrue_pending(100)`);
  await as(tx, back);
}

type Built = {
  statement_id: string;
  sales_user_id: string;
  created: boolean;
  added_line_count: number;
  line_count: number;
  revenue_vnd: number;
  lines_total_vnd: number;
  tier_rule_id: string | null;
  tier_bonus_vnd: number;
  total_vnd: number;
  version: number;
};
async function build(tx: Tx, branchId: string, month: string): Promise<Built[]> {
  const r = await rows<Record<string, unknown>>(tx, sql`select * from app_commission_build_statements(${branchId}::uuid, ${month}::date)`);
  return r.map((x) => ({
    ...(x as unknown as Built),
    revenue_vnd: Number(x.revenue_vnd),
    lines_total_vnd: Number(x.lines_total_vnd),
    tier_bonus_vnd: Number(x.tier_bonus_vnd),
    total_vnd: Number(x.total_vnd),
  }));
}
const buildCall = (branchId: string, month: string) => sql`select * from app_commission_build_statements(${branchId}::uuid, ${month}::date)`;
/** Unfiled lines of the sales user at a branch earned before `next`: what a build of that month must file. */
async function unfiled(tx: Tx, branchId: string, next: string): Promise<{ n: number; base: number; amount: number }> {
  const [r] = await rows<{ n: number; base: string; amount: string }>(
    tx,
    sql`select count(*)::int as n, coalesce(sum(base_vnd), 0)::text as base, coalesce(sum(amount_vnd), 0)::text as amount
          from commission_line
         where branch_id = ${branchId} and sales_user_id = ${SALES} and statement_id is null and earned_on < ${next}::date`,
  );
  return { n: r.n, base: Number(r.base), amount: Number(r.amount) };
}
/** Round half up of a positive amount × basis points (app_commission_percent_vnd). */
const percentOf = (amount: number, bp: number) => Math.floor((amount * bp + 5000) / 10000);
async function tierRule(tx: Tx, branchId: string, month: string, threshold: number, v: { amount?: number; bp?: number }): Promise<string> {
  const [r] = await rows<{ id: string }>(
    tx,
    sql`insert into commission_rule (tenant_id, branch_id, kind, threshold_vnd, amount_vnd, percent_bp, from_month)
        values (${A.id}, ${branchId}, 'tier_bonus', ${threshold}, ${v.amount ?? null}, ${v.bp ?? null}, ${month}::date) returning id`,
  );
  return r.id;
}
const approve = (id: string) => sql`update commission_statement set status = 'approved', version = version + 1 where id = ${id} returning status, approved_by`;

// ===== AC1: building ==============================================================================

describe("app_commission_build_statements (AC1)", () => {
  it("files each salesperson's unfiled lines on one draft per branch, with the tier bonus and the total", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await clearDrafts(tx);
      const { M, N } = await months(tx);
      const fixed = await tierRule(tx, B2, M, 1, { amount: 300000 });
      const pct = await tierRule(tx, B2, M, 2_500_000, { bp: 100 });
      const e = await newEnrolment(tx, B2, SALES);
      await pay(tx, e, 2_000_000);
      await accrue(tx, ctx("accountant"));
      const want1 = await unfiled(tx, B2, N);
      const first = (await build(tx, B2, M)).filter((x) => x.sales_user_id === SALES);
      const [stored] = await rows<{ tier_rule_id: string | null; tier_bonus_vnd: string; version: number; status: string; created_by: string; period_month: string }>(
        tx,
        sql`select tier_rule_id, tier_bonus_vnd::text, version, status, created_by, period_month::text from commission_statement where id = ${first[0].statement_id}`,
      );
      const late = await rows<{ n: number }>(
        tx,
        sql`select count(*)::int as n from commission_line where statement_id = ${first[0].statement_id} and earned_on >= ${N}::date`,
      );
      // A rebuild after one more payment: the same draft, one line more, the tier worked out again.
      await as(tx, ctx("owner"));
      await pay(tx, e, 1_000_000);
      await accrue(tx, ctx("accountant"));
      const second = (await build(tx, B2, M)).filter((x) => x.sales_user_id === SALES);
      const again = (await build(tx, B2, M)).filter((x) => x.sales_user_id === SALES);
      return { fixed, pct, want1, first, stored, late: late[0].n, second, again };
    });
    expect(r.first).toHaveLength(1);
    const f = r.first[0];
    expect(f).toMatchObject({ created: true, added_line_count: r.want1.n, line_count: r.want1.n, revenue_vnd: r.want1.base, lines_total_vnd: r.want1.amount });
    expect(r.want1.n).toBeGreaterThanOrEqual(1);
    // One tier only: the highest threshold the revenue reaches; a percent tier pays on the whole revenue (row 145).
    const tier = (revenue: number) => (revenue >= 2_500_000 ? { id: r.pct, bonus: percentOf(revenue, 100) } : { id: r.fixed, bonus: 300000 });
    expect(f.tier_rule_id).toBe(tier(f.revenue_vnd).id);
    expect(f.tier_bonus_vnd).toBe(tier(f.revenue_vnd).bonus);
    expect(f.total_vnd).toBe(f.lines_total_vnd + f.tier_bonus_vnd);
    expect(r.stored).toEqual({
      tier_rule_id: f.tier_rule_id,
      tier_bonus_vnd: String(f.tier_bonus_vnd),
      version: f.version,
      status: "draft",
      created_by: user("accountant"), // the build ran as the accountant
      period_month: expect.any(String),
    });
    expect(f.version).toBe(2); // inserted at 1, bumped by the build
    expect(r.late).toBe(0);
    const s = r.second[0];
    expect(s).toMatchObject({ statement_id: f.statement_id, created: false, added_line_count: 1, line_count: f.line_count + 1, version: 3 });
    // 1 000 000 at 5 % (the fixed amount was earned on the first payment).
    expect(s.revenue_vnd).toBe(f.revenue_vnd + 1_000_000);
    expect(s.lines_total_vnd).toBe(f.lines_total_vnd + 50_000);
    expect(s.tier_rule_id).toBe(tier(s.revenue_vnd).id);
    expect(s.tier_bonus_vnd).toBe(tier(s.revenue_vnd).bonus);
    expect(s.total_vnd).toBe(s.lines_total_vnd + s.tier_bonus_vnd);
    // Nothing new: the rebuild files nothing, keeps the totals and still bumps the version.
    expect(r.again[0]).toMatchObject({ ...s, added_line_count: 0, version: 4 });
  });

  it("no tier reached: no rule and a bonus of 0; a negative month total stays negative", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await clearDrafts(tx);
      const { M } = await months(tx);
      await tierRule(tx, B2, M, 900_000_000, { amount: 1_000_000 });
      const e = await newEnrolment(tx, B2, SALES);
      const p = await pay(tx, e, 1_000_000);
      await accrue(tx, ctx("owner"));
      // Filed on the first build; the void comes later and is the only line of the rebuild.
      const first = (await build(tx, B2, M)).find((x) => x.sales_user_id === SALES)!;
      await as(tx, ctx("owner"));
      await tx.execute(sql`select * from app_void_payment(${p}::uuid, 'Nhập sai (mẫu)')`);
      await accrue(tx, ctx("owner"));
      const second = (await build(tx, B2, M)).find((x) => x.sales_user_id === SALES)!;
      return { first, second };
    });
    expect(r.first).toMatchObject({ tier_rule_id: null, tier_bonus_vnd: 0 });
    expect(r.second.added_line_count).toBe(1);
    expect(r.second.lines_total_vnd).toBe(r.first.lines_total_vnd - 150_000); // 5 % of 1 000 000 + the fixed 100 000 taken back
    expect(r.second.total_vnd).toBe(r.second.lines_total_vnd);
  });

  it("an approved month keeps its lines; lines of that month accrued later join the next month's statement (row 166)", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await clearDrafts(tx);
      const { M, P } = await months(tx);
      // The last day of the previous month, noon in the tenant's time zone.
      const [{ at }] = await rows<{ at: string }>(
        tx,
        sql`select (((date_trunc('month', now() at time zone ${TZ}) - interval '12 hours')) at time zone ${TZ})::text as at`,
      );
      const e = await newEnrolment(tx, B2, SALES);
      await pay(tx, e, 1_000_000, at);
      await accrue(tx, ctx("owner"));
      const prev = (await build(tx, B2, P)).find((x) => x.sales_user_id === SALES)!;
      const approved = await rows(tx, approve(prev.statement_id));
      await pay(tx, e, 2_000_000, at); // recorded after the approval, dated in the approved month
      await accrue(tx, ctx("owner"));
      const [lateLine] = await rows<{ id: string; earned_on: string; statement_id: string | null }>(
        tx,
        sql`select l.id, l.earned_on::text, l.statement_id from commission_line l join payment p on p.id = l.payment_id
             where l.enrolment_id = ${e} and p.amount_vnd = 2000000`,
      );
      const rebuiltPrev = await build(tx, B2, P);
      const [stillUnfiled] = await rows<{ statement_id: string | null }>(tx, sql`select statement_id from commission_line where id = ${lateLine.id}`);
      const cur = (await build(tx, B2, M)).find((x) => x.sales_user_id === SALES)!;
      const [filed] = await rows<{ statement_id: string }>(tx, sql`select statement_id from commission_line where id = ${lateLine.id}`);
      const [prevAfter] = await rows<{ n: number; status: string }>(
        tx,
        sql`select (select count(*)::int from commission_line where statement_id = s.id) as n, s.status from commission_statement s where s.id = ${prev.statement_id}`,
      );
      return { P, prev, approved, lateLine, rebuiltPrev, stillUnfiled, cur, filed, prevAfter };
    });
    expect(r.approved).toEqual([{ status: "approved", approved_by: OWNER }]);
    expect(r.lateLine.earned_on.slice(0, 7)).toBe(r.P.slice(0, 7)); // earned in the approved month
    expect(r.lateLine.statement_id).toBeNull();
    expect(r.rebuiltPrev.filter((x) => x.sales_user_id === SALES)).toEqual([]); // the approved statement is not rebuilt
    expect(r.stillUnfiled.statement_id).toBeNull();
    expect(r.filed.statement_id).toBe(r.cur.statement_id);
    expect(r.prevAfter).toEqual({ n: r.prev.line_count, status: "approved" });
  });

  it("refuses a month that has not started, a missing month, and a month after an open draft of the branch", async () => {
    const r = await inRollback(ctx("accountant"), async (tx) => {
      await clearDrafts(tx);
      const { M, P, N } = await months(tx);
      const future = await fails(tx, buildCall(B2, N));
      const missing = await fails(tx, sql`select * from app_commission_build_statements(${B2}::uuid, null::date)`);
      await tx.execute(sql`insert into commission_statement (tenant_id, branch_id, sales_user_id, period_month) values (${A.id}, ${B2}, ${OTHER}, ${P}::date)`);
      const earlier = await fails(tx, buildCall(B2, M));
      const otherBranch = await build(tx, B1, M); // the open draft is at branch 2 only
      const midMonth = await build(tx, B2, P); // the open month itself may be rebuilt; any day of the month means the month
      return { future, missing, earlier, otherBranchOk: Array.isArray(otherBranch), midMonthOk: Array.isArray(midMonth) };
    });
    expect(r.future).toMatchObject({ code: "22023", constraint: "commission_statement_month_future" });
    expect(r.missing).toMatchObject({ code: "22004" });
    expect(r.earlier).toMatchObject({ code: "55000", constraint: "commission_statement_earlier_draft" });
    expect(r.otherBranchOk).toBe(true);
    expect(r.midMonthOk).toBe(true);
  });

  it("refuses a month while an earlier month has commission on no statement of its salesperson (skipped month, row 178)", async () => {
    const r = await inRollback(ctx("accountant"), async (tx) => {
      await as(tx, ctx("owner"));
      await clearDrafts(tx);
      const { M, P } = await months(tx);
      // Two months back, then last month: the sales user's lines at branch 2, never built.
      const [{ p2 }] = await rows<{ p2: string }>(tx, sql`select to_char(${P}::date - interval '1 month', 'YYYY-MM-DD') as p2`);
      const e = await newEnrolment(tx, B2, SALES);
      await pay(tx, e, 1_000_000, `${p2.slice(0, 8)}15T05:00:00Z`);
      await pay(tx, e, 2_000_000, `${P.slice(0, 8)}15T05:00:00Z`);
      // Another salesperson's approved statement of last month does not count for the sales user.
      const [o] = await rows<{ id: string }>(
        tx,
        sql`insert into commission_statement (tenant_id, branch_id, sales_user_id, period_month) values (${A.id}, ${B2}, ${OTHER}, ${P}::date) returning id`,
      );
      await tx.execute(approve(o.id));
      await accrue(tx, ctx("accountant"));
      const current = await fails(tx, buildCall(B2, M));
      const previous = await fails(tx, buildCall(B2, P)); // two months back is still skipped
      const otherBranch = await build(tx, B1, M); // branch 1 has no such line
      // Oldest first: build and approve two months back, then last month; then this month builds.
      const first = (await build(tx, B2, p2)).find((x) => x.sales_user_id === SALES)!;
      await as(tx, ctx("owner"));
      await tx.execute(approve(first.statement_id));
      await as(tx, ctx("accountant"));
      const stillDraft = await build(tx, B2, P);
      const second = stillDraft.find((x) => x.sales_user_id === SALES)!;
      const blockedByDraft = await fails(tx, buildCall(B2, M));
      await as(tx, ctx("owner"));
      await tx.execute(approve(second.statement_id));
      await as(tx, ctx("accountant"));
      const cur = await build(tx, B2, M);
      const [onCurrent] = await rows<{ n: number }>(
        tx,
        sql`select count(*)::int as n from commission_line l join commission_statement s on s.id = l.statement_id
             where s.period_month = ${M}::date and l.earned_on < ${M}::date and l.enrolment_id = ${e}`,
      );
      return { p2, current, previous, otherBranchOk: Array.isArray(otherBranch), first, second, blockedByDraft, curOk: Array.isArray(cur), onCurrent: onCurrent.n };
    });
    expect(r.current).toMatchObject({ code: "55000", constraint: "commission_statement_earlier_month_unbuilt", detail: r.p2 });
    expect(r.previous).toMatchObject({ code: "55000", constraint: "commission_statement_earlier_month_unbuilt", detail: r.p2 });
    expect(r.otherBranchOk).toBe(true);
    // Each month's statement holds that month's line only: last month's revenue is not on two months back.
    expect(r.first).toMatchObject({ created: true, added_line_count: 1, revenue_vnd: 1_000_000 });
    expect(r.second).toMatchObject({ created: true, added_line_count: 1, revenue_vnd: 2_000_000 });
    expect(r.blockedByDraft).toMatchObject({ code: "55000", constraint: "commission_statement_earlier_draft" });
    expect(r.curOk).toBe(true);
    expect(r.onCurrent).toBe(0); // nothing of the earlier months landed on this month's statement
  });

  it("only a signed-in owner or accountant holding the branch builds (42501 commission_statement_build_role)", async () => {
    const cases: [string, RequestContext, string][] = [
      ["branch_manager", ctx("branch_manager"), B1],
      ["sales", ctx("sales"), B2],
      ["hr", ctx("hr"), B2],
      ["teacher", ctx("teacher"), B2],
      ["system", SYSTEM, B2],
      ["accountant without the branch", ctx("accountant", [B1]), B2],
      ["owner without the branch", ctx("owner", [B1]), B2],
    ];
    for (const [label, c, branchId] of cases) {
      const r = await inRollback(c, async (tx) => fails(tx, buildCall(branchId, "2026-11-01")));
      expect(r, label).toMatchObject({ code: "42501", constraint: "commission_statement_build_role" });
    }
  });
});

// ===== AC2: approval and the lock =================================================================

describe("approval (AC2)", () => {
  it("refuses a stale tier bonus (a line filed or a rule changed since the build); a rebuild then approves", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await clearDrafts(tx);
      const { M } = await months(tx);
      await tierRule(tx, B2, M, 1, { bp: 100 });
      const e = await newEnrolment(tx, B2, SALES);
      await pay(tx, e, 2_000_000);
      await accrue(tx, ctx("owner"));
      const s = (await build(tx, B2, M)).find((x) => x.sales_user_id === SALES)!;
      // A line filed by hand on the draft (allowed: the draft is open) changes the revenue.
      await pay(tx, e, 1_000_000);
      await accrue(tx, ctx("accountant"));
      await tx.execute(sql`update commission_line set statement_id = ${s.statement_id}
                            where branch_id = ${B2} and sales_user_id = ${SALES} and statement_id is null`);
      await as(tx, ctx("owner"));
      const lineFiled = await fails(tx, approve(s.statement_id));
      const s2 = (await build(tx, B2, M)).find((x) => x.sales_user_id === SALES)!;
      // A new tier set from the same month replaces the bonus.
      await tierRule(tx, B2, M, 2, { amount: 123_456 });
      const ruleChanged = await fails(tx, approve(s2.statement_id));
      const s3 = (await build(tx, B2, M)).find((x) => x.sales_user_id === SALES)!;
      const ok = await rows<{ status: string; approved_by: string }>(tx, approve(s3.statement_id));
      return { lineFiled, ruleChanged, s3, ok };
    });
    expect(r.lineFiled).toMatchObject({ code: "23514", constraint: "commission_statement_tier_stale" });
    expect(r.ruleChanged).toMatchObject({ code: "23514", constraint: "commission_statement_tier_stale" });
    expect(r.s3.tier_bonus_vnd).toBe(123_456);
    expect(r.ok).toEqual([{ status: "approved", approved_by: OWNER }]);
  });

  it("an approved statement and its lines never change, for anyone", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await clearDrafts(tx);
      const { M } = await months(tx);
      const e = await newEnrolment(tx, B2, SALES);
      await pay(tx, e, 1_000_000);
      await accrue(tx, ctx("owner"));
      const s = (await build(tx, B2, M)).find((x) => x.sales_user_id === SALES)!;
      await tx.execute(approve(s.statement_id));
      const [line] = await rows<{ id: string }>(tx, sql`select id from commission_line where statement_id = ${s.statement_id} limit 1`);
      const ownerUnapproves = await fails(tx, sql`update commission_statement set status = 'draft' where id = ${s.statement_id}`);
      const ownerBonus = await fails(tx, sql`update commission_statement set tier_bonus_vnd = 0, tier_rule_id = null where id = ${s.statement_id}`);
      const ownerDeletes = await rows(tx, sql`delete from commission_statement where id = ${s.statement_id} returning 1`);
      await as(tx, ctx("accountant"));
      const accountantVersion = await fails(tx, sql`update commission_statement set version = version + 1 where id = ${s.statement_id}`);
      const lineLeaves = await fails(tx, sql`update commission_line set statement_id = null where id = ${line.id}`);
      // A new line cannot join the approved statement either.
      await as(tx, ctx("owner"));
      await pay(tx, e, 500_000);
      await accrue(tx, ctx("accountant"));
      const lineJoins = await fails(
        tx,
        sql`update commission_line set statement_id = ${s.statement_id} where branch_id = ${B2} and sales_user_id = ${SALES} and statement_id is null`,
      );
      const accountantDeletes = await rows(tx, sql`delete from commission_statement where id = ${s.statement_id} returning 1`);
      return { ownerUnapproves, ownerBonus, ownerDeletes, accountantVersion, lineLeaves, lineJoins, accountantDeletes };
    });
    for (const k of ["ownerUnapproves", "ownerBonus", "accountantVersion"] as const) {
      expect(r[k], k).toMatchObject({ code: "23514", constraint: "commission_statement_locked" });
    }
    expect(r.lineLeaves).toMatchObject({ code: "23514", constraint: "commission_line_statement_locked" });
    expect(r.lineJoins).toMatchObject({ code: "23514", constraint: "commission_line_statement_locked" });
    expect(r.ownerDeletes).toEqual([]);
    expect(r.accountantDeletes).toEqual([]);
  });
});

// ===== Approval against a line moving, on two connections ========================================

describe("approval and a line moving at the same time (commission_line_guard FOR SHARE)", () => {
  /** Runs `fn` in its own transaction; resolves `started` once `fn` returned, then waits for `release` and rolls back. */
  function held(c: RequestContext, fn: (tx: Tx) => Promise<unknown>) {
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const ran = new Promise<void>((r) => (started = r));
    let settled = false;
    let failure: unknown = null;
    const done = withTenant(
      c,
      async (tx) => {
        try {
          await fn(tx);
        } finally {
          settled = true;
          started();
        }
        await gate;
        throw new Rollback();
      },
      app.db,
    ).catch((e) => {
      if (!(e instanceof Rollback)) failure = e;
      settled = true;
      started();
    });
    return { ran, release: () => release(), done, isSettled: () => settled, failure: () => failure };
  }
  /** Waits until a backend of the app role waits on a lock while running `pattern` (pg_stat_activity). */
  async function waitsOnLock(pattern: string): Promise<boolean> {
    for (let i = 0; i < 50; i++) {
      const r = (await app.db.execute(
        sql`select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and query ilike ${pattern}`,
      )) as unknown as { n: number }[];
      if (r[0].n > 0) return true;
      await new Promise((res) => setTimeout(res, 100));
    }
    return false;
  }

  it("a move waits for an approval in progress, and an approval waits for a move in progress", async () => {
    // Committed setup (the other connection must see it): this month's draft of the sales user at branch 2
    // with the seed's line; discarded at the end, which releases the line again.
    const { M } = await inRollback(ctx("owner"), months);
    const [draft] = await withTenant(ctx("accountant"), (tx) => build(tx, B2, M), app.db).then((b) => b.filter((x) => x.sales_user_id === SALES));
    expect(draft, "the seed has a line of the sales user at branch 2 this month").toBeDefined();
    try {
      // 1. The approval goes first and holds its row lock; the line leaving the draft waits for it.
      const approval = held(ctx("owner"), (tx) => tx.execute(approve(draft.statement_id)));
      await approval.ran;
      expect(approval.failure()).toBeNull();
      const move = held(ctx("accountant"), (tx) =>
        tx.execute(sql`update commission_line set statement_id = null where statement_id = ${draft.statement_id}`),
      );
      const moveWaited = await waitsOnLock("update commission_line%");
      const moveSettledBefore = move.isSettled();
      approval.release(); // rolled back: the statement stays a draft, so the move then goes through
      await approval.done;
      await move.ran;
      move.release();
      await move.done;
      expect(moveWaited).toBe(true);
      expect(moveSettledBefore).toBe(false);
      expect(move.failure()).toBeNull();

      // 2. The move goes first and holds its share lock; the approval waits for it.
      const move2 = held(ctx("accountant"), (tx) =>
        tx.execute(sql`update commission_line set statement_id = null where statement_id = ${draft.statement_id}`),
      );
      await move2.ran;
      expect(move2.failure()).toBeNull();
      const approval2 = held(ctx("owner"), (tx) => tx.execute(approve(draft.statement_id)));
      const approvalWaited = await waitsOnLock("update commission_statement%");
      const approvalSettledBefore = approval2.isSettled();
      move2.release();
      await move2.done;
      await approval2.ran;
      approval2.release();
      await approval2.done;
      expect(approvalWaited).toBe(true);
      expect(approvalSettledBefore).toBe(false);
      expect(approval2.failure()).toBeNull();
    } finally {
      await withTenant(ctx("accountant"), (tx) => tx.execute(sql`delete from commission_statement where id = ${draft.statement_id} and status = 'draft'`), app.db);
    }
  });
});

// ===== AC2-AC4: who reads and writes statements (attacks as iem_app) ==============================

describe("statement access (AC2-AC4)", () => {
  /** As the owner: statements of the sales user at both branches this month (B2 approved), another
   * salesperson's approved statement at B2, and a draft of the sales user at B2 for last month. */
  async function setup(tx: Tx) {
    await clearDrafts(tx);
    const { M, P } = await months(tx);
    for (const b of [B1, B2]) await pay(tx, await newEnrolment(tx, b, SALES), 1_000_000);
    await accrue(tx, ctx("owner"));
    const own1 = (await build(tx, B1, M)).find((x) => x.sales_user_id === SALES)!;
    const own2 = (await build(tx, B2, M)).find((x) => x.sales_user_id === SALES)!;
    await tx.execute(approve(own2.statement_id));
    const [other] = await rows<{ id: string }>(
      tx,
      sql`insert into commission_statement (tenant_id, branch_id, sales_user_id, period_month) values (${A.id}, ${B2}, ${OTHER}, ${M}::date) returning id`,
    );
    await tx.execute(approve(other.id));
    const [ownDraft] = await rows<{ id: string }>(
      tx,
      sql`insert into commission_statement (tenant_id, branch_id, sales_user_id, period_month) values (${A.id}, ${B2}, ${SALES}, ${P}::date) returning id`,
    );
    return { M, own1: own1.statement_id, own2: own2.statement_id, other: other.id, ownDraft: ownDraft.id };
  }
  // The seed's approved statements (credited to the second salesperson, one per branch) are not part of these cases.
  const visible = async (tx: Tx) =>
    (await rows<{ id: string }>(tx, sql`select id from commission_statement where sales_user_id <> ${SEEDED_STATEMENTS_USER} order by id`)).map((x) => x.id);

  it("sales read only their own approved statements and can change none", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const s = await setup(tx);
      await as(tx, ctx("sales"));
      const seen = await visible(tx);
      const byId = async (id: string) => (await rows(tx, sql`select 1 from commission_statement where id = ${id}`)).length;
      const others = await byId(s.other);
      const ownDraft = await byId(s.ownDraft);
      const updated = await rows(tx, sql`update commission_statement set tier_bonus_vnd = 0 returning 1`);
      const deleted = await rows(tx, sql`delete from commission_statement returning 1`);
      const inserted = await fails(
        tx,
        sql`insert into commission_statement (tenant_id, branch_id, sales_user_id, period_month) values (${A.id}, ${B2}, ${SALES}, '2026-01-01')`,
      );
      const builds = await fails(tx, buildCall(B2, s.M));
      const ownLines = await rows<{ n: number }>(tx, sql`select count(*)::int as n from commission_line where statement_id = ${s.own2}`);
      return { s, seen, others, ownDraft, updated, deleted, inserted, builds, ownLines: ownLines[0].n };
    });
    expect(r.seen).toEqual([r.s.own2]);
    expect(r.others).toBe(0);
    expect(r.ownDraft).toBe(0);
    expect(r.updated).toEqual([]);
    expect(r.deleted).toEqual([]);
    expect(r.inserted).toMatchObject({ code: "42501" });
    expect(r.builds).toMatchObject({ code: "42501", constraint: "commission_statement_build_role" });
    expect(r.ownLines).toBeGreaterThanOrEqual(1); // the lines of their approved statement
  });

  it("a branch manager reads the statements of their branches only (drafts included) and changes none", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const s = await setup(tx);
      await as(tx, ctx("branch_manager")); // branch 1 only
      const seen = await visible(tx);
      const otherBranch = await rows(tx, sql`select 1 from commission_statement where branch_id = ${B2}`);
      const updated = await rows(tx, sql`update commission_statement set tier_bonus_vnd = 0 returning 1`);
      const approves = await rows(tx, sql`update commission_statement set status = 'approved' where id = ${s.own1} returning 1`);
      const deleted = await rows(tx, sql`delete from commission_statement returning 1`);
      const lines = await rows(tx, sql`select 1 from commission_line where branch_id = ${B2}`);
      return { s, seen, otherBranch, updated, approves, deleted, lines };
    });
    expect(r.seen).toEqual([r.s.own1]);
    expect(r.otherBranch).toEqual([]);
    expect(r.updated).toEqual([]);
    expect(r.approves).toEqual([]);
    expect(r.deleted).toEqual([]);
    expect(r.lines).toEqual([]);
  });

  it("the accountant reads and builds in their branches but cannot approve; HR and teachers see nothing", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const s = await setup(tx);
      await as(tx, ctx("accountant"));
      const accountantSees = (await visible(tx)).length;
      const accountantApproves = await fails(tx, sql`update commission_statement set status = 'approved' where id = ${s.own1}`);
      await as(tx, ctx("accountant", [B1]));
      const accountantB1 = await visible(tx);
      const out: Record<string, number> = {};
      for (const role of ["hr", "teacher"] as const) {
        await as(tx, ctx(role));
        out[role] = (await visible(tx)).length;
        out[`${role}Lines`] = (await rows(tx, sql`select 1 from commission_line`)).length;
      }
      return { s, accountantSees, accountantApproves, accountantB1, out };
    });
    expect(r.accountantSees).toBe(4);
    expect(r.accountantApproves).toMatchObject({ code: "42501", constraint: "commission_statement_approve_role" });
    expect(r.accountantB1).toEqual([r.s.own1]);
    expect(r.out).toEqual({ hr: 0, hrLines: 0, teacher: 0, teacherLines: 0 });
  });

  it("statement audit actions are in the commission family", async () => {
    const r = await inRollback(ctx("owner"), (tx) =>
      rows<{ a: string; c: string | null }>(
        tx,
        sql`select a, app_audit_action_category(a) as c
              from unnest(array['commission_statement.built', 'commission_statement.discarded',
                                'commission_statement.approved', 'commission_statement.exported']) a`,
      ),
    );
    expect(r.map((x) => x.c)).toEqual(["commission", "commission", "commission", "commission"]);
  });
});

// ===== Rollback ====================================================================================

describe("rollback of 0072 (drizzle/down/0072_commission_statements.sql)", () => {
  const DIR = path.resolve(import.meta.dirname, "../../drizzle");
  const src0055 = readFileSync(path.join(DIR, "0055_commission_referrals.sql"), "utf8");
  const guard0055 = /CREATE FUNCTION commission_statement_guard\(\) RETURNS trigger[\s\S]*?AS \$\$([\s\S]*?)\$\$;/.exec(src0055)![1];
  const lineGuard0055 = /CREATE FUNCTION commission_line_guard\(\) RETURNS trigger[\s\S]*?AS \$\$([\s\S]*?)\$\$;/.exec(src0055)![1];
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
      await tx<{ fn: number; idx: number; cat: string | null; finCat: string | null; guard: string; lineGuard: string; actions: string }[]>`
        select (select count(*)::int from pg_proc where proname = 'app_commission_build_statements') as fn,
               (select count(*)::int from pg_indexes where indexname in ('commission_line_tenant_unfiled_idx',
                  'commission_statement_tenant_branch_month_idx', 'commission_statement_tenant_draft_month_idx')) as idx,
               app_audit_action_category('commission_statement.approved') as cat,
               app_audit_action_category('finance_report.exported') as "finCat",
               (select prosrc from pg_proc where proname = 'commission_statement_guard') as guard,
               (select prosrc from pg_proc where proname = 'commission_line_guard') as "lineGuard",
               (select pg_get_constraintdef(oid) from pg_constraint where conname = 'audit_log_action_check') as actions`
    )[0];

  it("refuses while a commission_statement audit entry exists", async () => {
    const err = await ownerRolledBack(async (tx) => {
      await tx.unsafe(`ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY`);
      await tx`insert into audit_log (tenant_id, branch_id, actor_type, action, entity_type, entity_id)
               values (${A.id}, ${B2}, 'system', 'commission_statement.approved', 'commission_statement', ${crypto.randomUUID()})`;
      await tx.unsafe(ROLLBACK_0075); // newest first: 0077 (#169), then 0075 (#150), restoring 0072's list and function
      await tx.unsafe(DOWN_0072); // the down script alone (ROLLBACK_0072 clears the entries first)
      return "ran";
    });
    expect((err as Error).message).toMatch(/remove them by hand before rolling back 0072/);
  });

  it("restores 0055's two guards and 0070's category and action list verbatim, drops the function and indexes; the up file restores them", async () => {
    const out = await ownerRolledBack(async (tx) => {
      await dropAuditRowsOutside(tx, [DOWN_0077, DOWN_0075, DOWN_0072]);
      await tx.unsafe(ROLLBACK_0075); // newest first: 0077 (students report, #169), then 0075 (sales targets, #150), restoring 0072's list and function
      await tx.unsafe(CLEAR_0072);
      const before = await state(tx);
      await tx.unsafe(DOWN_0072);
      const down = await state(tx);
      await tx.unsafe(`ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY`); // reach the CHECK, not the tenant policy
      const refused = await tx
        .savepoint((sp) => sp`insert into audit_log (tenant_id, actor_type, action, entity_type, entity_id)
                              values (${A.id}, 'system', 'commission_statement.built', 'commission_statement', 'x')`)
        .then(() => "inserted")
        .catch((e: { constraint_name?: string }) => e.constraint_name);
      await tx.unsafe(`ALTER TABLE audit_log FORCE ROW LEVEL SECURITY`);
      await tx.unsafe(UP_0072);
      const up = await state(tx);
      await tx.unsafe(REAPPLY_0075); // 0075, then 0077
      return { before, down, refused, up };
    });
    if (out instanceof Error) throw out;
    expect(out.before).toMatchObject({ fn: 1, idx: 3, cat: "commission", finCat: "tuition" });
    expect(out.before.guard).toMatch(/commission_statement_tier_stale/);
    expect(out.before.lineGuard).toMatch(/FOR SHARE/);
    expect(out.before.actions).toContain("'commission_statement.exported'");
    expect(out.before.actions).not.toContain("student_report"); // 0072's list: 0077 and 0075 rolled back
    expect(out.before.actions).not.toContain("sales_target");
    expect(out.down).toMatchObject({ fn: 0, idx: 0, cat: null, finCat: "tuition" });
    expect(out.down.guard).toBe(guard0055);
    expect(out.down.lineGuard).toBe(lineGuard0055);
    expect(out.down.actions).not.toContain("commission_statement.");
    expect(out.down.actions).toContain("'lead.assigned'");
    expect(out.down.actions).toContain("'finance_report.exported'"); // 0070's list
    expect(out.refused).toBe("audit_log_action_check");
    expect(out.up).toEqual(out.before);
  });

  it("ROLLBACK_0072 (0077 and 0075 first) clears the statement entries first; ROLLBACK_0070 rolls 0072 back before 0070 and REAPPLY_0070 re-applies it last", async () => {
    const out = await ownerRolledBack(async (tx) => {
      const insertEntry = async () => {
        await tx.unsafe(`ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY`);
        await tx`insert into audit_log (tenant_id, branch_id, actor_type, action, entity_type, entity_id)
                 values (${A.id}, ${B2}, 'system', 'commission_statement.built', 'commission_statement', ${crypto.randomUUID()})`;
        await tx.unsafe(`ALTER TABLE audit_log FORCE ROW LEVEL SECURITY`);
      };
      await tx.unsafe(CLEAR_0072);
      await tx.unsafe(`ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY`);
      await tx`delete from audit_log where action = 'finance_report.exported'`;
      await tx.unsafe(`ALTER TABLE audit_log FORCE ROW LEVEL SECURITY`);
      await dropAuditRowsOutside(tx, [DOWN_0077, DOWN_0075, DOWN_0072, DOWN_0070]);
      const before = await state(tx);
      await insertEntry();
      await tx.unsafe(ROLLBACK_0072); // newest first: 0077 (#169), 0075 (#150), 0073 (#257), then 0072
      const at0070 = await state(tx);
      await tx.unsafe(REAPPLY_0072); // 0072, 0073, 0075, then 0077
      await insertEntry();
      await tx.unsafe(ROLLBACK_0070); // newest first: 0077, 0075, 0073, 0072, then 0070
      const at0068 = await state(tx);
      await tx.unsafe(REAPPLY_0070); // 0070, 0072, 0073, 0075, then 0077
      return { before, at0070, at0068, up: await state(tx) };
    });
    if (out instanceof Error) throw out;
    expect(out.at0070).toMatchObject({ fn: 0, idx: 0, cat: null, finCat: "tuition" });
    expect(out.at0070.actions).toContain("'finance_report.exported'");
    expect(out.at0068).toMatchObject({ fn: 0, idx: 0, cat: null, finCat: null });
    expect(out.at0068.actions).not.toContain("finance_report.exported");
    expect(out.at0068.actions).toContain("'renewal.contacted'");
    expect(out.up).toEqual(out.before);
  });
});
