// Pay and commission report (issue #170, drizzle/0099_pay_commission_report.sql; defaults row 34):
// app_pay_report_months and app_commission_report_months give approved and provisional (draft, and
// for commission not yet on a statement) amounts per month per branch, read as the caller, so row
// security limits the branches; the database refuses the roles the issue denies (sales and
// teachers both sections, HR the commission section), which row security alone would let read
// their own rows; the map's pay_report / commission_report agree with them for every role; the two
// export actions are restricted as `pay` and `commission`; the rollback. Runs as the APP role
// (iem_app) against the seed (pay: 2020-01 approved parts, 2020-02 drafts, one adjustment line each;
// commission: one approved empty statement per branch in 2020-01, and the seeded payments' lines
// in the current month). Every case rolls back.
// Per person (#414, drizzle/0157_pay_commission_report_people.sql; defaults rows 400, 401):
// app_pay_report_people and app_commission_report_people give the same amounts per teacher /
// salesperson and month, approved, draft and unfiled kept apart, with the same role refusals and
// branch scoping, narrowed for the readers other than the owner by the role-list settings
// pay.report_people_roles / commission.report_people_roles; the two view actions are restricted
// as `pay` and `commission`; the rollback of 0157.
import { sql, type SQL } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import { STAFF_ROLES, type StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { AUDIT_RESTRICTED_ACTIONS } from "@/lib/audit/actions";
import { can } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { actionsRestoredBy } from "./audit-rollback";
import { REAPPLY_0097, ROLLBACK_0097, UP_0097 } from "./rollback-0097";
import { ACTIONS_0099, CLEAR_0099, DOWN_0099, REAPPLY_0099, ROLLBACK_0099, UP_0099 } from "./rollback-0099";
import { REAPPLY_0103, ROLLBACK_0103 } from "./rollback-0103";
import { UP_0151 } from "./rollback-0151";
import { UP_0154 } from "./rollback-0154";
import { REAPPLY_0156, ROLLBACK_0156 } from "./rollback-0156";
import { ACTIONS_0157, DOWN_0157, REAPPLY_0157, ROLLBACK_0157, UP_0157 } from "./rollback-0157";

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
const P = A.records.pay;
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
async function rows<T = Record<string, unknown>>(tx: Tx, q: SQL): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
type PgFailure = { code?: string; constraint?: string; message: string };
async function fails(tx: Tx, q: SQL): Promise<PgFailure> {
  try {
    await tx.transaction(async (sp) => {
      await sp.execute(q);
    });
  } catch (e) {
    type E = { message: string; code?: string; constraint_name?: string };
    const err = e as E & { cause?: E };
    const c = err.cause ?? err;
    return { code: c.code, constraint: c.constraint_name, message: c.message };
  }
  throw new Error("expected the statement to fail");
}
const as = (tx: Tx, c: RequestContext) => setRequestContext(tx, c);
const ids = (branchIds: string[] | null) => (branchIds === null ? sql`null::uuid[]` : sql.raw(`ARRAY[${branchIds.map((b) => `'${b}'`).join(", ")}]::uuid[]`));

type PayRow = {
  branch_id: string;
  month: string;
  approved_vnd: number;
  approved_statement_count: number;
  approved_teacher_count: number;
  approved_line_count: number;
  draft_vnd: number;
  draft_statement_count: number;
  draft_teacher_count: number;
  draft_line_count: number;
  unpriced_line_count: number;
};
const payCall = (branchIds: string[] | null, from: string, to: string) =>
  sql`select branch_id, to_char(month, 'YYYY-MM') as month, approved_vnd::float8 as approved_vnd, approved_statement_count,
             approved_teacher_count, approved_line_count, draft_vnd::float8 as draft_vnd, draft_statement_count,
             draft_teacher_count, draft_line_count, unpriced_line_count
        from app_pay_report_months(${ids(branchIds)}, ${from}::date, ${to}::date)`;
const payReport = (tx: Tx, branchIds: string[] | null, from = "2020-01-01", to = "2020-02-01") => rows<PayRow>(tx, payCall(branchIds, from, to));

type CommissionRow = {
  branch_id: string;
  month: string;
  approved_vnd: number;
  approved_statement_count: number;
  approved_sales_count: number;
  approved_line_count: number;
  draft_vnd: number;
  draft_statement_count: number;
  draft_sales_count: number;
  draft_line_count: number;
  unfiled_vnd: number;
  unfiled_line_count: number;
};
const commissionCall = (branchIds: string[] | null, from: string, to: string) =>
  sql`select branch_id, to_char(month, 'YYYY-MM') as month, approved_vnd::float8 as approved_vnd, approved_statement_count,
             approved_sales_count, approved_line_count, draft_vnd::float8 as draft_vnd, draft_statement_count, draft_sales_count,
             draft_line_count, unfiled_vnd::float8 as unfiled_vnd, unfiled_line_count
        from app_commission_report_months(${ids(branchIds)}, ${from}::date, ${to}::date)`;
const commissionReport = (tx: Tx, branchIds: string[] | null, from = "2020-01-01", to = "2020-01-01") =>
  rows<CommissionRow>(tx, commissionCall(branchIds, from, to));

/** The seed's pay figures per branch and month, from the seed data itself (one adjustment line per part). */
function expectedPay(branchIds: string[]): PayRow[] {
  const out: PayRow[] = [];
  for (const b of [...branchIds].sort()) {
    for (const period of P.periods) {
      const parts = P.statements.filter((s) => s.branchId === b && s.periodId === period.id);
      if (parts.length === 0) continue;
      const sum = (approved: boolean) =>
        P.lines.filter((l) => parts.some((s) => s.id === l.statementId && s.approve === approved)).reduce((a, l) => a + l.amountVnd, 0);
      const of = (approved: boolean) => parts.filter((s) => s.approve === approved);
      out.push({
        branch_id: b,
        month: period.startsOn.slice(0, 7),
        approved_vnd: sum(true),
        approved_statement_count: of(true).length,
        approved_teacher_count: new Set(of(true).map((s) => s.teacherId)).size,
        approved_line_count: of(true).length,
        draft_vnd: sum(false),
        draft_statement_count: of(false).length,
        draft_teacher_count: new Set(of(false).map((s) => s.teacherId)).size,
        draft_line_count: of(false).length,
        unpriced_line_count: 0,
      });
    }
  }
  return out;
}

// ===== Who reads which section ========================================================================

describe("who reads the pay and the commission section (#170 AC2, AC3; defaults row 34)", () => {
  it("the database refuses exactly the roles the map refuses, for both sections and every role", async () => {
    /** "ok", or the refusal's SQLSTATE and constraint. */
    const outcome = (c: RequestContext, q: SQL) =>
      inRollback(c, async (tx) => {
        try {
          await tx.transaction(async (sp) => {
            await sp.execute(q);
          });
          return "ok";
        } catch (e) {
          const err = e as { cause?: { constraint_name?: string; code?: string } };
          return `${err.cause?.code}:${err.cause?.constraint_name}`;
        }
      });
    for (const role of STAFF_ROLES) {
      const c = ctx(role);
      const perm = { tenantId: A.id, userId: user(role), role, branchIds: [...c.branchIds] };
      expect(await outcome(c, payCall(null, "2020-01-01", "2020-02-01")), role).toBe(can(perm, "read", "pay_report") ? "ok" : "42501:pay_report_role");
      expect(await outcome(c, commissionCall(null, "2020-01-01", "2020-01-01")), role).toBe(
        can(perm, "read", "commission_report") ? "ok" : "42501:commission_report_role",
      );
    }
    const perm = (role: StaffRole) => ({ tenantId: A.id, userId: user(role), role, branchIds: [B1, B2] });
    expect(STAFF_ROLES.filter((r) => can(perm(r), "read", "pay_report"))).toEqual(["owner", "branch_manager", "accountant", "hr"]);
    expect(STAFF_ROLES.filter((r) => can(perm(r), "read", "commission_report"))).toEqual(["owner", "branch_manager", "accountant"]);
  });

  it("refuses jobs and a context without a role", async () => {
    const r = await inRollback(SYSTEM, async (tx) => ({
      pay: await fails(tx, payCall(null, "2020-01-01", "2020-02-01")),
      commission: await fails(tx, commissionCall(null, "2020-01-01", "2020-01-01")),
    }));
    expect(r.pay).toMatchObject({ code: "42501", constraint: "pay_report_role" });
    expect(r.commission).toMatchObject({ code: "42501", constraint: "commission_report_role" });
  });

  it("a teacher, who reads their own approved pay lines, and a salesperson, who reads their own commission, still get nothing", async () => {
    const r = await inRollback(ctx("teacher"), async (tx) => {
      const own = await rows<{ n: number }>(tx, sql`select count(*)::int as n from pay_statement_line`);
      const refused = await fails(tx, payCall(null, "2020-01-01", "2020-02-01"));
      await as(tx, ctx("sales"));
      const salesPay = await fails(tx, payCall(null, "2020-01-01", "2020-02-01"));
      const salesCommission = await fails(tx, commissionCall(null, "2020-01-01", "2020-01-01"));
      return { own: own[0].n, refused, salesPay, salesCommission };
    });
    expect(r.own).toBeGreaterThan(0); // row security alone would let the teacher add up their own pay
    expect(r.refused).toMatchObject({ code: "42501", constraint: "pay_report_role" });
    expect(r.salesPay).toMatchObject({ code: "42501", constraint: "pay_report_role" });
    expect(r.salesCommission).toMatchObject({ code: "42501", constraint: "commission_report_role" });
  });
});

// ===== Teacher pay =====================================================================================

describe("app_pay_report_months (#170 AC1, AC2)", () => {
  it("gives the owner approved and draft (provisional) pay per month per branch, months by the period's first day", async () => {
    const r = await inRollback(ctx("owner"), (tx) => payReport(tx, null));
    expect(r).toEqual(expectedPay([B1, B2]));
    // The seed: 2020-01 is approved, 2020-02 still draft.
    expect(r.filter((x) => x.month === "2020-01").every((x) => x.draft_statement_count === 0 && x.approved_statement_count > 0)).toBe(true);
    expect(r.filter((x) => x.month === "2020-02").every((x) => x.approved_statement_count === 0 && x.draft_statement_count > 0)).toBe(true);
  });

  it("HR and accountants read their branches' pay, drafts included", async () => {
    for (const role of ["hr", "accountant"] as const) {
      expect(await inRollback(ctx(role), (tx) => payReport(tx, null)), role).toEqual(expectedPay([B1, B2]));
      expect(await inRollback(ctx(role, [B2]), (tx) => payReport(tx, null)), `${role} at B2`).toEqual(expectedPay([B2]));
    }
  });

  it("a branch manager reads only their branches, drafts included; naming another branch returns nothing", async () => {
    const r = await inRollback(ctx("branch_manager"), async (tx) => ({ all: await payReport(tx, null), other: await payReport(tx, [B2]) }));
    expect(ctx("branch_manager").branchIds).toEqual([B1]);
    expect(r.all).toEqual(expectedPay([B1]));
    expect(r.all.some((x) => x.draft_statement_count > 0)).toBe(true);
    expect(r.other).toEqual([]);
  });

  it("filters by branch and by month range", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => ({
      b2: await payReport(tx, [B2]),
      feb: await payReport(tx, null, "2020-02-01", "2020-02-01"),
      none: await payReport(tx, null, "2021-01-01", "2021-12-01"),
    }));
    expect(r.b2).toEqual(expectedPay([B2]));
    expect(r.feb).toEqual(expectedPay([B1, B2]).filter((x) => x.month === "2020-02"));
    expect(r.none).toEqual([]);
  });

  it("adds a new draft line to the provisional amount; a deduction can take it below zero (defaults row 239)", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      // A deduction larger than the part's line turns the B1 draft part of 2020-02 negative (defaults row 239).
      const draft = P.statements.find((s) => s.branchId === B1 && !s.approve)!;
      await tx.execute(sql`insert into pay_statement_line (tenant_id, branch_id, statement_id, teacher_id, kind, amount_vnd, note)
                           values (${A.id}, ${B1}, ${draft.id}, ${draft.teacherId}, 'adjustment', -1000000, 'Trừ (mẫu)')`);
      return payReport(tx, [B1], "2020-02-01", "2020-02-01");
    });
    const base = expectedPay([B1]).find((x) => x.month === "2020-02")!;
    expect(r).toEqual([{ ...base, draft_vnd: base.draft_vnd - 1_000_000, draft_line_count: base.draft_line_count + 1 }]);
  });

  it("refuses a malformed month range or branch list (22023 pay_report_filter)", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => ({
      midMonth: await fails(tx, payCall(null, "2020-01-15", "2020-02-01")),
      reversed: await fails(tx, payCall(null, "2020-02-01", "2020-01-01")),
      tooLong: await fails(tx, payCall(null, "2020-01-01", "2030-01-01")),
      nullDate: await fails(tx, sql`select * from app_pay_report_months(null, null, '2020-01-01')`),
      nullBranch: await fails(tx, sql`select * from app_pay_report_months(array[null]::uuid[], '2020-01-01', '2020-01-01')`),
      longest: (await rows(tx, payCall(null, "2020-01-01", "2029-12-01"))).length,
    }));
    for (const k of ["midMonth", "reversed", "tooLong", "nullDate", "nullBranch"] as const) {
      expect(r[k], k).toMatchObject({ code: "22023", constraint: "pay_report_filter" });
    }
    expect(r.longest).toBe(expectedPay([B1, B2]).length);
  });
});

// ===== Commission ======================================================================================

/** First day of the tenant's current month, `YYYY-MM-DD`. */
async function currentMonth(tx: Tx): Promise<string> {
  const [r] = await rows<{ m: string }>(tx, sql`select to_char(date_trunc('month', now() at time zone ${TZ}), 'YYYY-MM-DD') as m`);
  return r.m;
}
/** As the owner: the month's unfiled lines and statements of a branch, summed directly (the reference). */
async function directCommission(tx: Tx, branchId: string, month: string) {
  const [r] = await rows<{ unfiled: string; unfiled_n: number; draft: string; draft_n: number; approved: string; approved_n: number }>(
    tx,
    sql`select (select coalesce(sum(amount_vnd), 0)::text from commission_line where branch_id = ${branchId} and statement_id is null
                  and earned_on >= ${month}::date and earned_on < (${month}::date + interval '1 month')) as unfiled,
               (select count(*)::int from commission_line where branch_id = ${branchId} and statement_id is null
                  and earned_on >= ${month}::date and earned_on < (${month}::date + interval '1 month')) as unfiled_n,
               (select coalesce(sum(s.tier_bonus_vnd + coalesce((select sum(l.amount_vnd) from commission_line l where l.statement_id = s.id), 0)), 0)::text
                  from commission_statement s where s.branch_id = ${branchId} and s.period_month = ${month}::date and s.status = 'draft') as draft,
               (select count(*)::int from commission_statement s where s.branch_id = ${branchId} and s.period_month = ${month}::date and s.status = 'draft') as draft_n,
               (select coalesce(sum(s.tier_bonus_vnd + coalesce((select sum(l.amount_vnd) from commission_line l where l.statement_id = s.id), 0)), 0)::text
                  from commission_statement s where s.branch_id = ${branchId} and s.period_month = ${month}::date and s.status = 'approved') as approved,
               (select count(*)::int from commission_statement s where s.branch_id = ${branchId} and s.period_month = ${month}::date and s.status = 'approved') as approved_n`,
  );
  return {
    unfiled: Number(r.unfiled),
    unfiledN: r.unfiled_n,
    draft: Number(r.draft),
    draftN: r.draft_n,
    approved: Number(r.approved),
    approvedN: r.approved_n,
  };
}
/** As the owner: a new student's enrolment at `branchId` credited to the sales user, paid `amount` at `paidAt`, then accrued.
 *  By default paid at the transaction's now(), so it is in currentMonth(); a backdated payment needs the note. */
async function paidEnrolment(tx: Tx, branchId: string, amount: number, paidAt?: Date): Promise<void> {
  const [s] = await rows<{ id: string }>(
    tx,
    sql`insert into student (tenant_id, branch_id, student_code, full_name)
        values (${A.id}, ${branchId}, ${`BC-${crypto.randomUUID().slice(0, 8)}`}, 'Học Viên Báo Cáo (Mẫu)') returning id`,
  );
  const course = A.records.courses.find((c) => c.branchIds.includes(branchId))!;
  const [e] = await rows<{ id: string }>(
    tx,
    sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased, salesperson_user_id)
        values (${A.id}, ${branchId}, ${s.id}, ${course.id}, current_date, ${course.sessionCount}, ${SALES}) returning id`,
  );
  await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
                       select ${A.id}, ${branchId}, ${e.id}, 1, f.fee_vnd, 10000000
                         from enrolment en left join course_fee f
                           on f.tenant_id = en.tenant_id and f.course_id = en.course_id and f.branch_id = en.branch_id
                        where en.id = ${e.id}`);
  await tx.execute(
    sql`select payment_id from app_record_payment(${e.id}::uuid, ${amount}::bigint, 'cash', coalesce(${paidAt?.toISOString() ?? null}::timestamptz, now()),
          'Thu bù (mẫu)', true, ${crypto.randomUUID()}::uuid)`,
  );
  await as(tx, SYSTEM);
  await tx.execute(sql`select * from app_commission_accrue_pending(100)`);
  await as(tx, ctx("owner"));
}

describe("app_commission_report_months (#170 AC1, AC2; defaults row 34)", () => {
  it("counts the seeded approved statements per branch in their month (empty statements, zero amount)", async () => {
    const r = await inRollback(ctx("owner"), (tx) => commissionReport(tx, null));
    expect(r).toEqual(
      [B1, B2].sort().map((b) => ({
        branch_id: b,
        month: "2020-01",
        approved_vnd: 0,
        approved_statement_count: 1,
        approved_sales_count: 1,
        approved_line_count: 0,
        draft_vnd: 0,
        draft_statement_count: 0,
        draft_sales_count: 0,
        draft_line_count: 0,
        unfiled_vnd: 0,
        unfiled_line_count: 0,
      })),
    );
  });

  it("shows a month's commission as not yet filed, then draft after the build, then approved; never counted twice", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const M = await currentMonth(tx);
      await tx.execute(sql`delete from commission_statement where status = 'draft'`);
      await paidEnrolment(tx, B2, 2_000_000);
      const read = async () => (await commissionReport(tx, [B2], M, M))[0];
      const ref0 = await directCommission(tx, B2, M);
      const unfiled = await read();
      await tx.execute(sql`select * from app_commission_build_statements(${B2}::uuid, ${M}::date)`);
      const ref1 = await directCommission(tx, B2, M);
      const draft = await read();
      await tx.execute(sql`update commission_statement set status = 'approved', version = version + 1
                            where branch_id = ${B2} and period_month = ${M}::date and status = 'draft'`);
      const ref2 = await directCommission(tx, B2, M);
      const approved = await read();
      return { ref0, unfiled, ref1, draft, ref2, approved };
    });
    expect(r.ref0.unfiledN).toBeGreaterThan(0);
    expect(r.unfiled).toMatchObject({ approved_vnd: 0, draft_vnd: 0, unfiled_vnd: r.ref0.unfiled, unfiled_line_count: r.ref0.unfiledN });
    // The build files every unfiled line of the month: the provisional amount moves, it is not added.
    expect(r.ref1.unfiledN).toBe(0);
    expect(r.draft).toMatchObject({ approved_vnd: 0, draft_vnd: r.ref1.draft, draft_statement_count: r.ref1.draftN, unfiled_vnd: 0, unfiled_line_count: 0 });
    expect(r.draft.draft_line_count).toBe(r.ref0.unfiledN);
    expect(r.draft.draft_sales_count).toBeGreaterThan(0);
    expect(r.approved).toMatchObject({ approved_vnd: r.ref2.approved, approved_statement_count: r.ref2.approvedN, draft_vnd: 0, draft_statement_count: 0, unfiled_vnd: 0 });
    expect(r.approved.approved_vnd).toBe(r.draft.draft_vnd);
  });

  it("a line earned in month M but filed on month M+1's statement counts only in M+1, never as unfiled in M", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const next = await currentMonth(tx); // M+1: the current month (a future month has no statement yet)
      const [p] = await rows<{ m: string; paid: string }>(
        tx,
        sql`select to_char(${next}::date - interval '1 month', 'YYYY-MM-DD') as m, to_char(${next}::date - interval '1 day' + interval '12 hours', 'YYYY-MM-DD"T"HH24:MI:SS"+07:00"') as paid`,
      );
      const M = p.m;
      const paidInM = new Date(p.paid);
      await tx.execute(sql`delete from commission_statement where status = 'draft'`);
      // M gets its statement, approved. A payment of M that is accrued late (after the approval) cannot join it, so the
      // build of M+1 files it on M+1's statement (the line's month is not after the statement's).
      await paidEnrolment(tx, B2, 2_000_000, paidInM);
      await tx.execute(sql`select * from app_commission_build_statements(${B2}::uuid, ${M}::date)`);
      await tx.execute(sql`update commission_statement set status = 'approved', version = version + 1
                            where branch_id = ${B2} and period_month = ${M}::date and status = 'draft'`);
      await paidEnrolment(tx, B2, 3_000_000, paidInM);
      const month = async (m: string) => (await commissionReport(tx, [B2], M, next)).find((x) => x.month === m.slice(0, 7));
      const before = { m: await month(M), next: await month(next) };
      const refBeforeM = await directCommission(tx, B2, M);
      await tx.execute(sql`select * from app_commission_build_statements(${B2}::uuid, ${next}::date)`);
      const after = { m: await month(M), next: await month(next) };
      return { M, before, refBeforeM, after, refM: await directCommission(tx, B2, M), refNext: await directCommission(tx, B2, next) };
    });
    // Before the build the late line is unfiled in M, next to M's approved amount.
    expect(r.refBeforeM.unfiledN).toBeGreaterThan(0);
    expect(r.before.m).toMatchObject({ unfiled_vnd: r.refBeforeM.unfiled, unfiled_line_count: r.refBeforeM.unfiledN, approved_vnd: r.refBeforeM.approved });
    expect(r.refBeforeM.approvedN).toBeGreaterThan(0);
    // Filed on M+1's statement: M keeps only its approved amount, M+1 holds the late line as draft.
    expect(r.refM.unfiledN).toBe(0);
    expect(r.after.m).toMatchObject({ unfiled_vnd: 0, unfiled_line_count: 0, draft_vnd: 0, draft_line_count: 0, approved_vnd: r.refBeforeM.approved });
    expect(r.after.next).toMatchObject({ draft_vnd: r.refNext.draft, draft_statement_count: r.refNext.draftN, unfiled_vnd: 0, unfiled_line_count: 0 });
    expect(r.after.next!.draft_line_count).toBeGreaterThanOrEqual(r.refBeforeM.unfiledN); // plus the current month's own seeded lines
    // Never twice: the late amount was unfiled in M before, and is in M+1's draft only now.
    expect(r.after.next!.draft_vnd).toBeGreaterThanOrEqual(r.refBeforeM.unfiled);
  });

  it("an accountant reads only their assigned branches (defaults row 34), a branch manager theirs", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const owner = await commissionReport(tx, null);
      await as(tx, ctx("accountant", [B1]));
      const accountant = await commissionReport(tx, null);
      const accountantOther = await commissionReport(tx, [B2]);
      await as(tx, ctx("branch_manager"));
      const manager = await commissionReport(tx, null);
      return { owner, accountant, accountantOther, manager };
    });
    const b1 = r.owner.filter((x) => x.branch_id === B1);
    expect(b1).toHaveLength(1);
    expect(r.accountant).toEqual(b1);
    expect(r.accountantOther).toEqual([]);
    expect(r.manager).toEqual(b1);
  });

  it("refuses a malformed month range or branch list (22023 commission_report_filter)", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => ({
      midMonth: await fails(tx, commissionCall(null, "2020-01-01", "2020-02-02")),
      reversed: await fails(tx, commissionCall(null, "2020-02-01", "2020-01-01")),
      tooLong: await fails(tx, commissionCall(null, "2020-01-01", "2030-01-01")),
      nullBranch: await fails(tx, sql`select * from app_commission_report_months(array[null]::uuid[], '2020-01-01', '2020-01-01')`),
    }));
    for (const [k, v] of Object.entries(r)) expect(v, k).toMatchObject({ code: "22023", constraint: "commission_report_filter" });
  });
});

// ===== Audit ==========================================================================================

describe("pay_report.exported and commission_report.exported are restricted as their section", () => {
  it("are `pay` and `commission` in the database and in AUDIT_RESTRICTED_ACTIONS", async () => {
    const cats = await inRollback(ctx("owner"), (tx) =>
      rows<{ action: string; cat: string }>(
        tx,
        sql`select a as action, app_audit_action_category(a) as cat from unnest(array['pay_report.exported', 'commission_report.exported']) a order by a collate "C"`,
      ),
    );
    expect(cats).toEqual([
      { action: "commission_report.exported", cat: "commission" },
      { action: "pay_report.exported", cat: "pay" },
    ]);
    expect(AUDIT_RESTRICTED_ACTIONS["pay_report.exported"]).toBe("pay");
    expect(AUDIT_RESTRICTED_ACTIONS["commission_report.exported"]).toBe("commission");
  });

  it("HR reads the pay export entries of its branches but never the commission ones; sales, teachers and jobs neither", async () => {
    const MARK = `t170-${crypto.randomUUID()}`;
    const seen = async (viewer: RequestContext) =>
      inRollback(ctx("owner"), async (tx) => {
        for (const [action, branch] of [
          ["pay_report.exported", B1],
          ["pay_report.exported", B2],
          ["commission_report.exported", B1],
          ["commission_report.exported", B2],
        ] as const) {
          await tx.execute(sql`insert into audit_log (tenant_id, branch_id, actor_type, actor_user_id, action, entity_type, entity_id, data)
            values (${A.id}, ${branch}, 'user', ${user("owner")}, ${action}, 'branch', ${MARK}, '{"month": "2020-01", "rows": 1}'::jsonb)`);
        }
        await setRequestContext(tx, viewer);
        const [c] = await rows<{ pay: number; commission: number }>(
          tx,
          sql`select count(*) filter (where action = 'pay_report.exported')::int as pay,
                     count(*) filter (where action = 'commission_report.exported')::int as commission
                from audit_log where entity_id = ${MARK}`,
        );
        return c;
      });
    for (const role of ["owner", "accountant"] as const) expect(await seen(ctx(role)), role).toEqual({ pay: 2, commission: 2 });
    expect(await seen(ctx("hr"))).toEqual({ pay: 2, commission: 0 });
    expect(await seen(ctx("hr", [B2]))).toEqual({ pay: 1, commission: 0 });
    expect(await seen(ctx("branch_manager"))).toEqual({ pay: 1, commission: 1 });
    for (const role of ["sales", "teacher"] as const) expect(await seen(ctx(role)), role).toEqual({ pay: 0, commission: 0 });
    expect(await seen(SYSTEM)).toEqual({ pay: 0, commission: 0 });
  });
});

// ===== Rollback =======================================================================================

describe("rollback of 0099 (drizzle/down/0099_pay_commission_report.sql)", () => {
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
      await tx<{ fns: number; pay: string | null; commission: string | null; exported: string | null; actions: string }[]>`
        select (select count(*)::int from pg_proc where proname in ('app_pay_report_months', 'app_commission_report_months')) as fns,
               app_audit_action_category('pay_report.exported') as pay,
               app_audit_action_category('commission_report.exported') as commission,
               app_audit_action_category('pay_statement.exported') as exported,
               (select pg_get_constraintdef(oid) from pg_constraint where conname = 'audit_log_action_check') as actions`
    )[0];
  const insertEntry = (tx: postgres.TransactionSql) =>
    tx`insert into audit_log (tenant_id, branch_id, actor_type, action, entity_type, entity_id)
       values (${A.id}, ${B1}, 'system', 'pay_report.exported', 'branch', ${B1})`;

  it("refuses while a report export audit entry exists", async () => {
    const err = await ownerRolledBack(async (tx) => {
      await tx.unsafe(`ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY`);
      await insertEntry(tx);
      await tx.unsafe(DOWN_0099);
      return "ran";
    });
    expect((err as Error).message).toMatch(/audit_log has pay or commission report export entries; remove them by hand before rolling back 0099/);
  });

  it("drops both functions and restores 0097's list and category; the up file restores them; ROLLBACK_0097 rolls 0099 back first", async () => {
    const out = await ownerRolledBack(async (tx) => {
      await tx.unsafe(`ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY`);
      await insertEntry(tx);
      await tx.unsafe(`ALTER TABLE audit_log FORCE ROW LEVEL SECURITY`);
      const before = await state(tx);
      // 0103 and 0104 (#101, an audit action list) are newer: rolled back first, re-applied last.
      await tx.unsafe(ROLLBACK_0103);
      await tx.unsafe(CLEAR_0099);
      await tx.unsafe(DOWN_0099);
      const down = await state(tx);
      await tx.unsafe(UP_0099);
      await tx.unsafe(REAPPLY_0103);
      const up = await state(tx);
      await tx.unsafe(ROLLBACK_0099);
      const again = await state(tx);
      await tx.unsafe(REAPPLY_0099);
      await tx.unsafe(ROLLBACK_0097);
      const at0096 = await state(tx);
      await tx.unsafe(REAPPLY_0097);
      return { before, down, up, again, at0096, last: await state(tx) };
    });
    if (out instanceof Error) throw out;
    expect(out.before).toMatchObject({ fns: 2, pay: "pay", commission: "commission", exported: "pay" });
    expect(out.down).toMatchObject({ fns: 0, pay: null, commission: null, exported: "pay" });
    expect(out.down.actions).not.toContain("pay_report.exported");
    expect(out.down.actions).toContain("'pay_statement.exported'");
    expect(out.up).toEqual(out.before);
    expect(out.again).toEqual(out.down);
    expect(out.at0096).toMatchObject({ fns: 0, pay: null, commission: null, exported: null });
    expect(out.last).toEqual(out.before);
  });

  it("restores 0097's audit action list verbatim and adds exactly the two report exports on top of it; chained newest first", () => {
    const listOf = (text: string) => /ADD CONSTRAINT "audit_log_action_check" CHECK \("audit_log"\."action" in \([^;]*\)\);/.exec(text)?.[0];
    expect(listOf(DOWN_0099)).toBeDefined();
    expect(listOf(DOWN_0099)).toBe(listOf(UP_0097));
    const up = actionsRestoredBy(UP_0099);
    const before = actionsRestoredBy(DOWN_0099);
    expect(up.filter((a) => !before.includes(a))).toEqual([...ACTIONS_0099]);
    expect(before.filter((a) => !up.includes(a))).toEqual([]);
    expect(ROLLBACK_0097.startsWith(`${ROLLBACK_0099}\n`)).toBe(true);
    expect(REAPPLY_0097.endsWith(`\n${REAPPLY_0099}`)).toBe(true);
  });
});

// ===== Per person (#414, drizzle/0157_pay_commission_report_people.sql; defaults rows 400, 401) =========

type PayPersonRow = {
  teacher_id: string;
  teacher_name: string | null;
  month: string;
  approved_vnd: number;
  approved_statement_count: number;
  approved_line_count: number;
  draft_vnd: number;
  draft_statement_count: number;
  draft_line_count: number;
  unpriced_line_count: number;
};
const payPeopleCall = (branchIds: string[] | null, from: string, to: string) =>
  sql`select teacher_id, teacher_name, to_char(month, 'YYYY-MM') as month, approved_vnd::float8 as approved_vnd, approved_statement_count,
             approved_line_count, draft_vnd::float8 as draft_vnd, draft_statement_count, draft_line_count, unpriced_line_count
        from app_pay_report_people(${ids(branchIds)}, ${from}::date, ${to}::date)`;
const payPeople = (tx: Tx, branchIds: string[] | null, from = "2020-01-01", to = "2020-02-01") => rows<PayPersonRow>(tx, payPeopleCall(branchIds, from, to));

type CommissionPersonRow = {
  sales_user_id: string;
  sales_name: string | null;
  month: string;
  approved_vnd: number;
  approved_statement_count: number;
  approved_line_count: number;
  draft_vnd: number;
  draft_statement_count: number;
  draft_line_count: number;
  unfiled_vnd: number;
  unfiled_line_count: number;
};
const commissionPeopleCall = (branchIds: string[] | null, from: string, to: string) =>
  sql`select sales_user_id, sales_name, to_char(month, 'YYYY-MM') as month, approved_vnd::float8 as approved_vnd, approved_statement_count,
             approved_line_count, draft_vnd::float8 as draft_vnd, draft_statement_count, draft_line_count,
             unfiled_vnd::float8 as unfiled_vnd, unfiled_line_count
        from app_commission_report_people(${ids(branchIds)}, ${from}::date, ${to}::date)`;
const commissionPeople = (tx: Tx, branchIds: string[] | null, from = "2020-01-01", to = "2020-01-01") =>
  rows<CommissionPersonRow>(tx, commissionPeopleCall(branchIds, from, to));

/** Stores a tenant setting as the owner (0015: only the owner writes tenant_setting), inside the caller's rolled-back transaction. */
const putSetting = (tx: Tx, key: string, value: unknown) =>
  tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, ${key}, ${JSON.stringify(value)}::jsonb)
                 on conflict (tenant_id, key) do update set value = excluded.value`);

/** The seed's pay per teacher and month at `branchIds`, from the seed data itself (one adjustment line per part). */
function expectedPayPeople(branchIds: string[], names: Map<string, string>): PayPersonRow[] {
  const out: PayPersonRow[] = [];
  const teachers = [...new Set(P.statements.filter((s) => branchIds.includes(s.branchId)).map((s) => s.teacherId))].sort();
  for (const t of teachers) {
    for (const period of P.periods) {
      const parts = P.statements.filter((s) => s.teacherId === t && s.periodId === period.id && branchIds.includes(s.branchId));
      if (parts.length === 0) continue;
      const of = (approved: boolean) => parts.filter((s) => s.approve === approved);
      const sum = (approved: boolean) => P.lines.filter((l) => of(approved).some((s) => s.id === l.statementId)).reduce((a, l) => a + l.amountVnd, 0);
      out.push({
        teacher_id: t,
        teacher_name: names.get(t) ?? null,
        month: period.startsOn.slice(0, 7),
        approved_vnd: sum(true),
        approved_statement_count: of(true).length,
        approved_line_count: of(true).length,
        draft_vnd: sum(false),
        draft_statement_count: of(false).length,
        draft_line_count: of(false).length,
        unpriced_line_count: 0,
      });
    }
  }
  return out;
}
async function teacherNames(tx: Tx): Promise<Map<string, string>> {
  const r = await rows<{ id: string; name: string }>(tx, sql`select id, coalesce(display_name, full_name) as name from teacher`);
  return new Map(r.map((x) => [x.id, x.name]));
}

describe("who reads the per-person breakdown (#414; defaults rows 34, 400)", () => {
  /** "ok", or the refusal's SQLSTATE and constraint. */
  const outcome = (c: RequestContext, q: SQL, setup?: (tx: Tx) => Promise<void>) =>
    inRollback(ctx("owner"), async (tx) => {
      await setup?.(tx);
      await as(tx, c);
      try {
        await tx.transaction(async (sp) => {
          await sp.execute(q);
        });
        return "ok";
      } catch (e) {
        const err = e as { cause?: { constraint_name?: string; code?: string } };
        return `${err.cause?.code}:${err.cause?.constraint_name}`;
      }
    });
  const pay = payPeopleCall(null, "2020-01-01", "2020-02-01");
  const commission = commissionPeopleCall(null, "2020-01-01", "2020-01-01");

  it("by default the same roles as the sections, for all six roles: pay owner, branch manager, accountant, HR; commission never HR", async () => {
    const got: Record<string, { pay: string; commission: string }> = {};
    for (const role of STAFF_ROLES) got[role] = { pay: await outcome(ctx(role), pay), commission: await outcome(ctx(role), commission) };
    expect(got).toEqual({
      owner: { pay: "ok", commission: "ok" },
      branch_manager: { pay: "ok", commission: "ok" },
      accountant: { pay: "ok", commission: "ok" },
      hr: { pay: "ok", commission: "42501:commission_report_role" },
      sales: { pay: "42501:pay_report_role", commission: "42501:commission_report_role" },
      teacher: { pay: "42501:pay_report_role", commission: "42501:commission_report_role" },
    });
    // Agreement with the map: the breakdown is never wider than its section.
    for (const role of STAFF_ROLES) {
      const perm = { tenantId: A.id, userId: user(role), role, branchIds: [...ctx(role).branchIds] };
      expect(got[role].pay === "ok", role).toBe(can(perm, "read", "pay_report"));
      expect(got[role].commission === "ok", role).toBe(can(perm, "read", "commission_report"));
    }
  });

  it("refuses jobs and a context without a role", async () => {
    const r = await inRollback(SYSTEM, async (tx) => ({ pay: await fails(tx, pay), commission: await fails(tx, commission) }));
    expect(r.pay).toMatchObject({ code: "42501", constraint: "pay_report_role" });
    expect(r.commission).toMatchObject({ code: "42501", constraint: "commission_report_role" });
  });

  it("a teacher and a salesperson, who read their own lines, never reach anyone's per-person figures", async () => {
    const r = await inRollback(ctx("teacher"), async (tx) => {
      const own = await rows<{ n: number }>(tx, sql`select count(*)::int as n from pay_statement_line`);
      const teacherPay = await fails(tx, pay);
      const teacherCommission = await fails(tx, commission);
      await as(tx, ctx("sales"));
      const ownCommission = await rows<{ n: number }>(tx, sql`select count(*)::int as n from commission_line`);
      return { own: own[0].n, ownCommission: ownCommission[0].n, teacherPay, teacherCommission, salesPay: await fails(tx, pay), salesCommission: await fails(tx, commission) };
    });
    expect(r.own).toBeGreaterThan(0);
    expect(r.ownCommission).toBeGreaterThan(0);
    expect(r.teacherPay).toMatchObject({ code: "42501", constraint: "pay_report_role" });
    expect(r.teacherCommission).toMatchObject({ code: "42501", constraint: "commission_report_role" });
    expect(r.salesPay).toMatchObject({ code: "42501", constraint: "pay_report_role" });
    expect(r.salesCommission).toMatchObject({ code: "42501", constraint: "commission_report_role" });
  });

  it("the settings narrow the readers other than the owner; the month sections stay open; an invalid value reads as the default", async () => {
    const payMonths = payCall(null, "2020-01-01", "2020-02-01");
    const comMonths = commissionCall(null, "2020-01-01", "2020-01-01");
    const onlyAccountant = async (tx: Tx) => {
      await putSetting(tx, "pay.report_people_roles", ["accountant"]);
      await putSetting(tx, "commission.report_people_roles", []);
    };
    const narrowed: Record<string, string[]> = {};
    for (const role of ["owner", "branch_manager", "accountant", "hr"] as const) {
      narrowed[role] = [
        await outcome(ctx(role), pay, onlyAccountant),
        await outcome(ctx(role), commission, onlyAccountant),
        await outcome(ctx(role), payMonths, onlyAccountant),
        await outcome(ctx(role), comMonths, onlyAccountant),
      ];
    }
    expect(narrowed).toEqual({
      owner: ["ok", "ok", "ok", "ok"],
      branch_manager: ["42501:pay_report_people_role", "42501:commission_report_people_role", "ok", "ok"],
      accountant: ["ok", "42501:commission_report_people_role", "ok", "ok"],
      hr: ["42501:pay_report_people_role", "42501:commission_report_role", "ok", "42501:commission_report_role"],
    });
    // A stored value the registry would refuse (a role that is not an option, a duplicate, not a list) reads as the default.
    for (const bad of [["hr", "sales"], ["accountant", "accountant"], "hr", { hr: true }]) {
      const setup = async (tx: Tx) => {
        await putSetting(tx, "pay.report_people_roles", bad);
        await putSetting(tx, "commission.report_people_roles", bad);
      };
      expect(await outcome(ctx("hr"), pay, setup), JSON.stringify(bad)).toBe("ok");
      expect(await outcome(ctx("branch_manager"), commission, setup), JSON.stringify(bad)).toBe("ok");
    }
  });
});

describe("app_pay_report_people (#414)", () => {
  it("gives the owner each teacher's approved and draft pay per month, the parts at several branches added up, with the teacher's name", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => ({ people: await payPeople(tx, null), names: await teacherNames(tx), months: await payReport(tx, null) }));
    expect(r.people).toEqual(expectedPayPeople([B1, B2], r.names));
    expect(r.people.every((p) => typeof p.teacher_name === "string" && p.teacher_name.length > 0)).toBe(true);
    // Approved and draft stay apart, and per month the people add up to the branch figures.
    for (const month of ["2020-01", "2020-02"]) {
      const people = r.people.filter((p) => p.month === month);
      const branches = r.months.filter((m) => m.month === month);
      const total = (xs: { approved_vnd: number; draft_vnd: number }[]) => ({
        approved: xs.reduce((a, x) => a + x.approved_vnd, 0),
        draft: xs.reduce((a, x) => a + x.draft_vnd, 0),
      });
      expect(total(people), month).toEqual(total(branches));
    }
    // A teacher with parts at both branches in 2020-01 is one row.
    const twoBranches = P.statements.filter((s) => s.periodId === P.periods[0].id).map((s) => s.teacherId).find((t, i, all) => all.indexOf(t) !== i)!;
    expect(r.people.filter((p) => p.teacher_id === twoBranches && p.month === "2020-01")).toHaveLength(1);
    expect(r.people.find((p) => p.teacher_id === twoBranches && p.month === "2020-01")!.approved_statement_count).toBe(2);
  });

  it("a branch manager, an accountant and HR read only their branches' parts", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const names = await teacherNames(tx);
      await as(tx, ctx("branch_manager"));
      const manager = await payPeople(tx, null);
      const managerOther = await payPeople(tx, [B2]);
      await as(tx, ctx("hr", [B2]));
      const hr = await payPeople(tx, null);
      await as(tx, ctx("accountant", [B1]));
      const accountant = await payPeople(tx, null);
      return { names, manager, managerOther, hr, accountant };
    });
    expect(ctx("branch_manager").branchIds).toEqual([B1]);
    expect(r.manager).toEqual(expectedPayPeople([B1], r.names));
    expect(r.manager.some((p) => p.draft_statement_count > 0)).toBe(true);
    expect(r.managerOther).toEqual([]);
    expect(r.hr).toEqual(expectedPayPeople([B2], r.names));
    expect(r.accountant).toEqual(expectedPayPeople([B1], r.names));
  });

  it("filters by branch and month; a new draft deduction moves only the provisional amount; unpriced lines are counted apart", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const draft = P.statements.find((s) => s.branchId === B1 && !s.approve)!;
      const before = (await payPeople(tx, [B1], "2020-02-01", "2020-02-01")).find((p) => p.teacher_id === draft.teacherId)!;
      await tx.execute(sql`insert into pay_statement_line (tenant_id, branch_id, statement_id, teacher_id, kind, amount_vnd, note)
                           values (${A.id}, ${B1}, ${draft.id}, ${draft.teacherId}, 'adjustment', -1000000, 'Trừ (mẫu)')`);
      const after = (await payPeople(tx, [B1], "2020-02-01", "2020-02-01")).find((p) => p.teacher_id === draft.teacherId)!;
      return { before, after, jan: await payPeople(tx, null, "2020-01-01", "2020-01-01"), none: await payPeople(tx, null, "2021-01-01", "2021-12-01") };
    });
    expect(r.after).toEqual({ ...r.before, draft_vnd: r.before.draft_vnd - 1_000_000, draft_line_count: r.before.draft_line_count + 1 });
    expect(r.after.approved_vnd).toBe(r.before.approved_vnd);
    expect(r.jan.every((p) => p.month === "2020-01" && p.draft_statement_count === 0)).toBe(true);
    expect(r.none).toEqual([]);
  });

  it("refuses a malformed month range or branch list (22023 pay_report_filter)", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => ({
      midMonth: await fails(tx, payPeopleCall(null, "2020-01-15", "2020-02-01")),
      reversed: await fails(tx, payPeopleCall(null, "2020-02-01", "2020-01-01")),
      tooLong: await fails(tx, payPeopleCall(null, "2020-01-01", "2030-01-01")),
      nullBranch: await fails(tx, sql`select * from app_pay_report_people(array[null]::uuid[], '2020-01-01', '2020-01-01')`),
    }));
    for (const [k, v] of Object.entries(r)) expect(v, k).toMatchObject({ code: "22023", constraint: "pay_report_filter" });
  });
});

describe("app_commission_report_people (#414; defaults rows 34, 240)", () => {
  it("gives the seeded approved statements per salesperson, with the salesperson's name", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => ({
      people: await commissionPeople(tx, null),
      months: await commissionReport(tx, null),
      names: await rows<{ id: string; full_name: string }>(tx, sql`select id, full_name from app_user`),
    }));
    expect(r.people.length).toBeGreaterThan(0);
    for (const p of r.people) expect(p.sales_name).toBe(r.names.find((u) => u.id === p.sales_user_id)!.full_name);
    const sum = (xs: { approved_statement_count: number; approved_vnd: number }[]) => [xs.reduce((a, x) => a + x.approved_statement_count, 0), xs.reduce((a, x) => a + x.approved_vnd, 0)];
    expect(sum(r.people)).toEqual(sum(r.months));
  });

  it("keeps not yet filed, draft and approved apart per salesperson as the month moves through them; never counted twice", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const M = await currentMonth(tx);
      await tx.execute(sql`delete from commission_statement where status = 'draft'`);
      await paidEnrolment(tx, B2, 2_000_000);
      const read = async () => {
        const people = await commissionPeople(tx, [B2], M, M);
        const months = (await commissionReport(tx, [B2], M, M))[0];
        return { me: people.find((p) => p.sales_user_id === SALES)!, people, months };
      };
      const unfiled = await read();
      await tx.execute(sql`select * from app_commission_build_statements(${B2}::uuid, ${M}::date)`);
      const draft = await read();
      await tx.execute(sql`update commission_statement set status = 'approved', version = version + 1
                            where branch_id = ${B2} and period_month = ${M}::date and status = 'draft'`);
      const approved = await read();
      return { unfiled, draft, approved };
    });
    const total = (xs: CommissionPersonRow[]) => ({
      approved: xs.reduce((a, x) => a + x.approved_vnd, 0),
      draft: xs.reduce((a, x) => a + x.draft_vnd, 0),
      unfiled: xs.reduce((a, x) => a + x.unfiled_vnd, 0),
    });
    for (const [k, step] of Object.entries(r)) {
      expect(total(step.people), k).toEqual({ approved: step.months.approved_vnd, draft: step.months.draft_vnd, unfiled: step.months.unfiled_vnd });
    }
    expect(r.unfiled.me.unfiled_line_count).toBeGreaterThan(0);
    expect(r.unfiled.me).toMatchObject({ approved_vnd: 0, draft_vnd: 0 });
    expect(r.draft.me).toMatchObject({ approved_vnd: 0, unfiled_vnd: 0, unfiled_line_count: 0, draft_vnd: r.unfiled.me.unfiled_vnd });
    expect(r.approved.me).toMatchObject({ draft_vnd: 0, unfiled_vnd: 0, approved_vnd: r.unfiled.me.unfiled_vnd });
  });

  it("an accountant and a branch manager read only their branches; naming another branch returns nothing", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const b1 = await commissionPeople(tx, [B1]);
      await as(tx, ctx("accountant", [B1]));
      const accountant = await commissionPeople(tx, null);
      const accountantOther = await commissionPeople(tx, [B2]);
      await as(tx, ctx("branch_manager"));
      return { b1, accountant, accountantOther, manager: await commissionPeople(tx, null) };
    });
    expect(r.b1.length).toBeGreaterThan(0);
    expect(r.accountant).toEqual(r.b1);
    expect(r.accountantOther).toEqual([]);
    expect(r.manager).toEqual(r.b1);
  });

  it("refuses a malformed month range or branch list (22023 commission_report_filter)", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => ({
      midMonth: await fails(tx, commissionPeopleCall(null, "2020-01-01", "2020-02-02")),
      reversed: await fails(tx, commissionPeopleCall(null, "2020-02-01", "2020-01-01")),
      tooLong: await fails(tx, commissionPeopleCall(null, "2020-01-01", "2030-01-01")),
      nullBranch: await fails(tx, sql`select * from app_commission_report_people(array[null]::uuid[], '2020-01-01', '2020-01-01')`),
    }));
    for (const [k, v] of Object.entries(r)) expect(v, k).toMatchObject({ code: "22023", constraint: "commission_report_filter" });
  });
});

describe("pay_report.people_viewed and commission_report.people_viewed are restricted as their section (#414; defaults row 401)", () => {
  it("are `pay` and `commission` in the database and in AUDIT_RESTRICTED_ACTIONS", async () => {
    const cats = await inRollback(ctx("owner"), (tx) =>
      rows<{ action: string; cat: string }>(
        tx,
        sql`select a as action, app_audit_action_category(a) as cat from unnest(array['pay_report.people_viewed', 'commission_report.people_viewed']) a order by a collate "C"`,
      ),
    );
    expect(cats).toEqual([
      { action: "commission_report.people_viewed", cat: "commission" },
      { action: "pay_report.people_viewed", cat: "pay" },
    ]);
    expect(AUDIT_RESTRICTED_ACTIONS["pay_report.people_viewed"]).toBe("pay");
    expect(AUDIT_RESTRICTED_ACTIONS["commission_report.people_viewed"]).toBe("commission");
  });

  it("HR reads the pay view entries of its branches but never the commission ones; sales, teachers and jobs neither", async () => {
    const MARK = `t414-${crypto.randomUUID()}`;
    const seen = async (viewer: RequestContext) =>
      inRollback(ctx("owner"), async (tx) => {
        for (const [action, branch] of [
          ["pay_report.people_viewed", B1],
          ["pay_report.people_viewed", B2],
          ["commission_report.people_viewed", B1],
          ["commission_report.people_viewed", B2],
        ] as const) {
          await tx.execute(sql`insert into audit_log (tenant_id, branch_id, actor_type, actor_user_id, action, entity_type, entity_id, data)
            values (${A.id}, ${branch}, 'user', ${user("owner")}, ${action}, 'branch', ${MARK}, '{"month": "2020-01", "toMonth": "2020-02", "rows": 3, "branchCount": 2}'::jsonb)`);
        }
        await setRequestContext(tx, viewer);
        const [c] = await rows<{ pay: number; commission: number }>(
          tx,
          sql`select count(*) filter (where action = 'pay_report.people_viewed')::int as pay,
                     count(*) filter (where action = 'commission_report.people_viewed')::int as commission
                from audit_log where entity_id = ${MARK}`,
        );
        return c;
      });
    for (const role of ["owner", "accountant"] as const) expect(await seen(ctx(role)), role).toEqual({ pay: 2, commission: 2 });
    expect(await seen(ctx("hr"))).toEqual({ pay: 2, commission: 0 });
    expect(await seen(ctx("hr", [B2]))).toEqual({ pay: 1, commission: 0 });
    expect(await seen(ctx("branch_manager"))).toEqual({ pay: 1, commission: 1 });
    for (const role of ["sales", "teacher"] as const) expect(await seen(ctx(role)), role).toEqual({ pay: 0, commission: 0 });
    expect(await seen(SYSTEM)).toEqual({ pay: 0, commission: 0 });
  });
});

describe("rollback of 0157 (drizzle/down/0157_pay_commission_report_people.sql)", () => {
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
      await tx<{ fns: number; pay: string | null; commission: string | null; exported: string | null; actions: string }[]>`
        select (select count(*)::int from pg_proc where proname in ('app_pay_report_people', 'app_commission_report_people',
                  'app_pay_report_people_roles', 'app_commission_report_people_roles')) as fns,
               app_audit_action_category('pay_report.people_viewed') as pay,
               app_audit_action_category('commission_report.people_viewed') as commission,
               app_audit_action_category('pay_report.exported') as exported,
               (select pg_get_constraintdef(oid) from pg_constraint where conname = 'audit_log_action_check') as actions`
    )[0];

  it("refuses while a per-person view audit entry exists", async () => {
    const err = await ownerRolledBack(async (tx) => {
      await tx.unsafe(`ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY`);
      await tx`insert into audit_log (tenant_id, branch_id, actor_type, action, entity_type, entity_id)
               values (${A.id}, ${B1}, 'system', 'commission_report.people_viewed', 'branch', ${B1})`;
      await tx.unsafe(DOWN_0157);
      return "ran";
    });
    expect((err as Error).message).toMatch(/audit_log has pay or commission per-person view entries; remove them by hand before rolling back 0157/);
  });

  it("drops the four functions and restores 0151's category and 0154's list; the up file restores them; ROLLBACK_0156 rolls 0157 back first", async () => {
    const out = await ownerRolledBack(async (tx) => {
      const before = await state(tx);
      await tx.unsafe(ROLLBACK_0157);
      const down = await state(tx);
      await tx.unsafe(REAPPLY_0157);
      const up = await state(tx);
      await tx.unsafe(ROLLBACK_0156);
      const at0155 = await state(tx);
      await tx.unsafe(REAPPLY_0156);
      return { before, down, up, at0155, last: await state(tx) };
    });
    if (out instanceof Error) throw out;
    expect(out.before).toMatchObject({ fns: 4, pay: "pay", commission: "commission", exported: "pay" });
    expect(out.down).toMatchObject({ fns: 0, pay: null, commission: null, exported: "pay" });
    expect(out.down.actions).not.toContain("people_viewed");
    expect(out.up).toEqual(out.before);
    expect(out.at0155).toEqual(out.down);
    expect(out.last).toEqual(out.before);
  });

  it("restores 0154's audit action list verbatim and 0151's category; adds exactly the two view actions; chained newest first", () => {
    const listOf = (text: string) => /ADD CONSTRAINT "audit_log_action_check" CHECK \("audit_log"\."action" in \([^;]*\)\);/.exec(text)?.[0];
    expect(listOf(DOWN_0157)).toBeDefined();
    expect(listOf(DOWN_0157)).toBe(listOf(UP_0154));
    const up = actionsRestoredBy(UP_0157);
    const before = actionsRestoredBy(DOWN_0157);
    expect(up.filter((a) => !before.includes(a))).toEqual([...ACTIONS_0157]);
    expect(before.filter((a) => !up.includes(a))).toEqual([]);
    const categoryOf = (text: string) => /CREATE OR REPLACE FUNCTION app_audit_action_category[\s\S]*?END \$\$;/.exec(text)?.[0];
    expect(categoryOf(DOWN_0157)).toBe(categoryOf(UP_0151));
    expect(ROLLBACK_0156.startsWith(`${ROLLBACK_0157}\n`)).toBe(true);
    expect(REAPPLY_0156.endsWith(`\n${REAPPLY_0157}`)).toBe(true);
  });
});
