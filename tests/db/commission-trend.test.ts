// Commission overview trend, service level (issue #325): getCommissionTrend as the APP role against the seed (tenant A,
// and tenant B for isolation). Covered: six months in one read, the last month equals getCommissionSummary to the dong,
// lines split into approved / draft / unfiled by their statement, statement totals equal the statements list, sales read
// only their own rows (no person column, no colleague, no draft statement), accountants and branch managers only their
// branches, HR and teachers are refused before any query, a bad month is answered. Every case rolls back.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { approveCommissionStatement, buildCommissionStatements, listCommissionStatements } from "@/features/commission-statements/service";
import { addMonths, monthOfDate } from "@/features/commission/form";
import { getCommissionSummary, listCommissionLines } from "@/features/commission/service";
import { branchFigures, monthlyFigures, ownMonthlyFigures, personFigures, trendMonths } from "@/features/commission/trend";
import { getCommissionTrend } from "@/features/commission/trend-service";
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
const SYSTEM: RequestContext = { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] };
const SALES = user("sales").id;
const OWNER = ctx("owner");
const THIS = monthOfDate(todayIn("Asia/Ho_Chi_Minh"));
const PREV = addMonths(THIS, -1);
const M3 = addMonths(THIS, -3);
/** Another fake salesperson at branch 2 (rolled back with each case). */
const S2 = "00000000-0000-4000-8000-0000000f1650";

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
const trend = async (tx: Tx, c: Ctx, input: Record<string, unknown> = {}) => data(await getCommissionTrend({ tx }, c, { month: THIS, ...input }));

async function newEnrolment(tx: Tx, branchId: string, salesperson: string): Promise<string> {
  const [s] = await rows<{ id: string }>(
    tx,
    sql`insert into student (tenant_id, branch_id, student_code, full_name)
        values (${A.id}, ${branchId}, ${`CT-${crypto.randomUUID().slice(0, 8)}`}, 'Học Viên Xu Hướng Hoa Hồng (Mẫu)') returning id`,
  );
  const course = A.records.courses.find((c) => c.branchIds.includes(branchId))!;
  const [e] = await rows<{ id: string }>(
    tx,
    sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased, salesperson_user_id)
        values (${A.id}, ${branchId}, ${s.id}, ${course.id}, '2026-01-05', ${course.sessionCount}, ${salesperson}) returning id`,
  );
  await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
                       select ${A.id}, ${branchId}, ${e.id}, 1, f.fee_vnd, 20000000
                         from enrolment x left join course_fee f on f.tenant_id = x.tenant_id and f.course_id = x.course_id and f.branch_id = x.branch_id
                        where x.id = ${e.id}`);
  return e.id;
}
async function pay(tx: Tx, enrolmentId: string, amount: number, paidAt?: string): Promise<void> {
  await tx.execute(
    sql`select payment_id from app_record_payment(${enrolmentId}::uuid, ${amount}::bigint, 'cash',
          ${paidAt ?? new Date(Date.now() - 60_000).toISOString()}::timestamptz, 'Ghi bù (mẫu)'::text, true, ${crypto.randomUUID()}::uuid)`,
  );
}
async function accrue(tx: Tx): Promise<void> {
  await as(tx, SYSTEM);
  await tx.execute(sql`select * from app_commission_accrue_pending(200::integer)`);
  await as(tx, OWNER);
}
async function extraSales(tx: Tx): Promise<void> {
  await tx.execute(sql`insert into app_user (id, tenant_id, email, full_name, role, status)
                       values (${S2}, ${A.id}, 'xu.huong.hai@mau-a.example', 'Tư Vấn Xu Hướng (Mẫu)', 'sales', 'active')`);
  await tx.execute(sql`insert into user_branch (tenant_id, user_id, branch_id) values (${A.id}, ${S2}, ${B2})`);
}
const inMonth = (m: string, day = 15) => `${m}-${String(day).padStart(2, "0")}T05:00:00Z`;

/**
 * Branch 2: SALES earns in PREV (built and approved), S2 earns in PREV (built, left as a draft) and both earn this month
 (unfiled); with `old`, SALES has a line three months ago too (unfiled). Branch 1: someone else's line this month (unfiled).
 */
async function fixture(tx: Tx, o: { old?: boolean } = {}): Promise<void> {
  await tx.execute(sql`delete from commission_statement where status = 'draft'`);
  await extraSales(tx);
  const mine = await newEnrolment(tx, B2, SALES);
  if (o.old) await pay(tx, mine, 3_333_000, inMonth(M3));
  await pay(tx, mine, 1_111_000, inMonth(PREV));
  await pay(tx, mine, 555_000);
  const theirs = await newEnrolment(tx, B2, S2);
  await pay(tx, theirs, 7_654_321, inMonth(PREV));
  await pay(tx, theirs, 4_444_000);
  const other = await newEnrolment(tx, B1, SALES);
  await pay(tx, other, 999_000);
  await accrue(tx);
}

describe("getCommissionTrend: one read of six months (#325)", () => {
  it("covers the six months ending at the chosen one; the last month equals the summary to the dong, by person too", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      await fixture(tx, { old: true });
      return { t: await trend(tx, OWNER), s: data(await getCommissionSummary({ tx }, OWNER, { month: THIS })), p: data(await getCommissionSummary({ tx }, OWNER, { month: PREV })), early: await trend(tx, OWNER, { month: "2025-03" }) };
    });
    expect(r.t.months).toEqual(trendMonths(THIS));
    expect(r.early.months).toEqual(["2024-10", "2024-11", "2024-12", "2025-01", "2025-02", "2025-03"]);
    const f = monthlyFigures(r.t);
    expect(f[5]).toMatchObject({ month: THIS, totalVnd: r.s.totals.amountVnd, baseVnd: r.s.totals.baseVnd, lineCount: r.s.rows.reduce((n, x) => n + x.lineCount, 0) });
    expect(f[4]).toMatchObject({ month: PREV, totalVnd: r.p.totals.amountVnd, baseVnd: r.p.totals.baseVnd });
    for (const row of r.s.rows) {
      expect(personFigures(r.t, THIS, row.branchId, row.salesUserId).totalVnd, row.salesName).toBe(row.amountVnd);
    }
    // Per branch too, and the parts of every month add up to its total.
    expect(branchFigures(r.t, THIS, [B1, B2]).reduce((n, b) => n + b.totalVnd, 0)).toBe(r.s.totals.amountVnd);
    for (const m of f) expect(m.approvedVnd + m.draftVnd + m.unfiledVnd, m.month).toBe(m.totalVnd);
    // The older payment lands in its own month.
    expect(f.find((x) => x.month === M3)!.totalVnd).toBeGreaterThan(0);
  });

  it("splits lines by their statement: approved, draft and not yet on a statement; statement totals equal the statements list", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      await fixture(tx);
      const built = data(await buildCommissionStatements({ tx }, OWNER, { month: PREV, branchId: B2 }));
      const mineStatement = built.statements.find((s) => s.salesUserId === SALES)!;
      data(await approveCommissionStatement({ tx }, OWNER, { statementId: mineStatement.statementId, version: mineStatement.version }));
      return { t: await trend(tx, OWNER), list: data(await listCommissionStatements({ tx }, OWNER, { month: PREV })) };
    });
    const prev = monthlyFigures(r.t)[4];
    expect(prev.approvedVnd).toBeGreaterThan(0);
    expect(prev.draftVnd).toBeGreaterThan(0);
    expect(prev.unfiledVnd).toBe(0);
    expect(personFigures(r.t, PREV, B2, SALES)).toMatchObject({ draftVnd: 0, unfiledVnd: 0 });
    expect(personFigures(r.t, PREV, B2, S2)).toMatchObject({ approvedVnd: 0, unfiledVnd: 0 });
    expect(personFigures(r.t, PREV, B2, S2).draftVnd).toBeGreaterThan(0);
    // This month's lines are on no statement; so is the older month's (no earlier month was built here).
    expect(monthlyFigures(r.t)[5]).toMatchObject({ approvedVnd: 0, draftVnd: 0 });
    expect(monthlyFigures(r.t)[5].unfiledVnd).toBeGreaterThan(0);
    // Statement totals (lines plus tier bonus) equal the statements list of the month, by status.
    const sum = (s: "approved" | "draft") => r.list.statements.filter((x) => x.status === s).reduce((n, x) => n + x.totalVnd, 0);
    expect(prev.statementApprovedVnd).toBe(sum("approved"));
    expect(prev.statementDraftVnd).toBe(sum("draft"));
    expect(prev.statementApprovedCount).toBe(r.list.statements.filter((x) => x.status === "approved").length);
  });

  it("a month with nothing returns zeros, a bad month is answered, bad input is refused", async () => {
    const r = await inRollback(OWNER, async (tx) => ({
      empty: await trend(tx, OWNER, { month: "2019-06" }),
      bad: await getCommissionTrend({ tx }, OWNER, { month: "2026-13" }),
      junk: await getCommissionTrend({ tx }, OWNER, { month: THIS, nope: 1 }),
    }));
    expect(r.empty.lines).toEqual([]);
    expect(r.empty.statements).toEqual([]);
    expect(monthlyFigures(r.empty).every((f) => f.totalVnd === 0)).toBe(true);
    expect(r.bad).toMatchObject({ ok: false, error: { code: "commission.month_invalid" } });
    expect(r.junk).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
  });
});

describe("sales read only their own rows, never a draft statement (#325)", () => {
  it("has no person column, no colleague's amount, and no draft statement; the last month equals their own summary", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      await fixture(tx);
      const built = data(await buildCommissionStatements({ tx }, OWNER, { month: PREV, branchId: B2 }));
      const draftOnly = await trend(tx, ctx("sales"));
      const draftOnlyPrev = ownMonthlyFigures(draftOnly)[4];
      const mineStatement = built.statements.find((s) => s.salesUserId === SALES)!;
      data(await approveCommissionStatement({ tx }, OWNER, { statementId: mineStatement.statementId, version: mineStatement.version }));
      return {
        draftOnly,
        draftOnlyPrev,
        afterApprove: await trend(tx, ctx("sales")),
        summary: data(await getCommissionSummary({ tx }, ctx("sales"), { month: THIS })),
        ownerTrend: await trend(tx, OWNER),
      };
    });
    // Rows carry no person and no status: nothing to tell a colleague apart, nothing to tell a draft apart.
    for (const l of [...r.draftOnly.lines, ...r.afterApprove.lines]) expect(l).toMatchObject({ salesUserId: null, stage: "own" });
    expect(JSON.stringify(r.afterApprove)).not.toContain(S2);
    // While the statement is a draft nobody sees it as sales: no statement row; once approved, exactly their own.
    expect(r.draftOnly.statements).toEqual([]);
    expect(r.draftOnlyPrev.approvedStatementVnd).toBe(0);
    expect(r.afterApprove.statements).toHaveLength(1);
    expect(r.afterApprove.statements[0]).toMatchObject({ month: PREV, branchId: B2, status: "approved", statementCount: 1 });
    // Their own lines only: the owner's trend of the same month is bigger (the colleague's lines are in it).
    const own = ownMonthlyFigures(r.afterApprove);
    expect(own[5]).toMatchObject({ runningVnd: r.summary.totals.amountVnd, baseVnd: r.summary.totals.baseVnd, lineCount: r.summary.rows.reduce((n, x) => n + x.lineCount, 0) });
    expect(monthlyFigures(r.ownerTrend)[5].totalVnd).toBeGreaterThan(own[5].runningVnd);
    expect(monthlyFigures(r.ownerTrend)[4].totalVnd).toBeGreaterThan(own[4].runningVnd);
    expect(own[4].approvedStatementVnd).toBeGreaterThan(0);
  });

  it("refuses another branch and a salesperson's request for a branch they do not hold", async () => {
    const e = await inRollback(OWNER, (tx) => refused(() => getCommissionTrend({ tx }, ctx("sales"), { month: THIS, branchId: B1 })));
    expect(e).toBeInstanceOf(ForbiddenError);
  });
});

describe("a period of several months: `span` (#389)", () => {
  it("summary and lines cover the span ending with the month; the trend reads up to 24 months in one read; more is refused", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      await fixture(tx, { old: true });
      const sum = async (month: string) => data(await getCommissionSummary({ tx }, OWNER, { month })).totals.amountVnd;
      return {
        span4: data(await getCommissionSummary({ tx }, OWNER, { month: THIS, span: 4 })).totals.amountVnd,
        months: [await sum(M3), await sum(addMonths(THIS, -2)), await sum(PREV), await sum(THIS)],
        span2: data(await getCommissionSummary({ tx }, OWNER, { month: THIS, span: 2 })).totals.amountVnd,
        lines4: data(await listCommissionLines({ tx }, OWNER, { month: THIS, span: 4, salesUserId: SALES })).lines,
        lines1: data(await listCommissionLines({ tx }, OWNER, { month: THIS, salesUserId: SALES })).lines,
        long: await trend(tx, OWNER, { span: 24 }),
        tooLong: await getCommissionTrend({ tx }, OWNER, { month: THIS, span: 25 }),
        zero: await getCommissionSummary({ tx }, OWNER, { month: THIS, span: 0 }),
        sales: await trend(tx, ctx("sales"), { span: 12 }),
        salesSummary: data(await getCommissionSummary({ tx }, ctx("sales"), { month: THIS, span: 12 })),
      };
    });
    expect(r.span4).toBe(r.months.reduce((n, x) => n + x, 0));
    expect(r.span2).toBe(r.months[2] + r.months[3]);
    expect(r.lines4.length).toBeGreaterThan(r.lines1.length);
    expect(r.long.months).toHaveLength(24);
    expect(r.long.months[23]).toBe(THIS);
    expect(r.tooLong).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
    expect(r.zero).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
    // A longer period still carries nothing of a colleague for a salesperson.
    expect(JSON.stringify(r.sales)).not.toContain(S2);
    expect(JSON.stringify(r.salesSummary)).not.toContain(S2);
    expect(r.salesSummary.rows.every((x) => x.salesUserId === SALES)).toBe(true);
  });
});

describe("branches (#325)", () => {
  it("an accountant of branch 1 only reads branch 1, and is refused branch 2", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      await fixture(tx);
      const acc = ctx("accountant", [B1]);
      return {
        t: await trend(tx, acc),
        all: await trend(tx, OWNER),
        refused: await refused(() => getCommissionTrend({ tx }, acc, { month: THIS, branchId: B2 })),
      };
    });
    expect(r.t.lines.every((l) => l.branchId === B1)).toBe(true);
    expect(r.t.statements.every((s) => s.branchId === B1)).toBe(true);
    expect(r.t.lines.length).toBeGreaterThan(0);
    expect(r.all.lines.some((l) => l.branchId === B2)).toBe(true);
    expect(monthlyFigures(r.t)[5].totalVnd).toBe(monthlyFigures(r.all, [B1])[5].totalVnd);
    expect(r.refused).toBeInstanceOf(ForbiddenError);
  });

  it("a branch manager reads their own branches only, and is refused another", async () => {
    const bm = ctx("branch_manager");
    const r = await inRollback(OWNER, async (tx) => {
      await fixture(tx);
      return { t: await trend(tx, bm), refused: await refused(() => getCommissionTrend({ tx }, bm, { month: THIS, branchId: B2 })) };
    });
    expect(bm.branchIds).toEqual([B1]);
    expect(r.t.lines.length).toBeGreaterThan(0);
    expect(r.t.lines.every((l) => bm.branchIds.includes(l.branchId))).toBe(true);
    expect(r.refused).toBeInstanceOf(ForbiddenError);
  });

  it("the owner can narrow to one branch", async () => {
    const t = await inRollback(OWNER, async (tx) => {
      await fixture(tx);
      return trend(tx, OWNER, { branchId: B2 });
    });
    expect(t.lines.every((l) => l.branchId === B2)).toBe(true);
  });
});

describe("refusals and isolation (#325)", () => {
  it.each(["hr", "teacher"] as const)("%s is refused before anything is looked up, whatever the input", async (role) => {
    const c = ctx(role);
    for (const input of [{ month: THIS }, { month: "garbage" }, { branchId: "not-a-uuid" }, null]) {
      const e = await inRollback(c, (tx) => refused(() => getCommissionTrend({ tx }, c, input)));
      expect(e, JSON.stringify(input)).toBeInstanceOf(ForbiddenError);
    }
  });

  it("another center's commission never appears, and a center's owner reads only their own", async () => {
    const ownerB: Ctx = { tenantId: TB.id, userId: TB.users.find((u) => u.role === "owner")!.id, role: "owner", branchIds: TB.branches.map((b) => b.id) };
    const r = await inRollback(OWNER, async (tx) => {
      await fixture(tx);
      await as(tx, ownerB);
      return trend(tx, ownerB);
    });
    expect(r.lines.every((l) => ![B1, B2].includes(l.branchId))).toBe(true);
    expect(r.statements.every((s) => ![B1, B2].includes(s.branchId))).toBe(true);
    expect(JSON.stringify(r)).not.toContain(SALES);
  });
});
