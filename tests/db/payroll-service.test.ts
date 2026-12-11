// Payroll period and pay statement services (issue #142): listPayrollPeriods, createPayrollPeriod,
// setPayrollPeriodStatus, deletePayrollPeriod, calculatePayrollPeriod, listPayStatements and getPayStatement against the
// seeded database as the APP role. Every test runs in a transaction that is rolled back. The calculation itself (rates,
// rounding, guards, locks) is in pay-build.test.ts; here: who may do what (403 before anything is looked up), HR limited
// to one branch, the audit entries and their metadata, the version checks, the error mapping and the screens' data.
// Seed (makePay): an approved period 2020-01 and an open one 2020-02 with statements; November 2026 has taught
// sessions: branch 1 teacher 1 x8 (one covered as a substitute) and teacher 2 x7, branch 2 teacher 1 x4 and teacher 3 x2
// (teacher 3 has no rate for those: unpriced).
import { sql, type SQL } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { calculatePayrollPeriod, createPayrollPeriod, deletePayrollPeriod, getPayStatement, listPayrollPeriods, listPayStatements, mapPayrollError, setPayrollPeriodStatus } from "@/features/payroll/service";
import { proposePeriod } from "@/features/payroll/form";
import { ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
type Ctx = PermissionContext & { branchIds: string[] };
const user = (role: StaffRole) => A.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole, branchIds?: string[]): Ctx => ({
  tenantId: A.id,
  userId: user(role).id,
  role,
  branchIds: branchIds ?? (role === "owner" ? A.branches.map((b) => b.id) : user(role).branchIds),
});
const OWNER_B: Ctx = { tenantId: B.id, userId: B.users.find((u) => u.role === "owner")!.id, role: "owner", branchIds: B.branches.map((b) => b.id) };
const [T1, T2, T3] = A.records.schedule.teachers.map((t) => t.id);
const [PERIOD_APPROVED, PERIOD_OPEN] = A.records.pay.periods.map((p) => p.id);
const TZ = "Asia/Ho_Chi_Minh";

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function inRollback<T>(c: Ctx, fn: (tx: Tx) => Promise<T>): Promise<T> {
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
const as = (tx: Tx, c: Ctx) => setRequestContext(tx, c);
async function rows<T>(tx: Tx, q: SQL): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
async function refused(fn: () => Promise<unknown>): Promise<unknown> {
  try {
    await fn();
  } catch (e) {
    return e;
  }
  return null;
}
const isForbidden = (e: unknown) => e instanceof ForbiddenError;
const okData = <T,>(r: { ok: boolean; data?: T; error?: unknown }): T => {
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return r.data as T;
};
const errCode = (r: { ok: boolean; error?: { code: string } }) => {
  expect(r.ok).toBe(false);
  return r.error!.code;
};
const audits = (tx: Tx, action: string) =>
  rows<{ branch_id: string | null; entity_id: string; metadata: Record<string, unknown> }>(tx, sql`select branch_id, entity_id, data as metadata from audit_log where action = ${action} order by id`);

const HR = ctx("hr");
const OWNER = ctx("owner");
const NOV = { startsOn: "2026-11-01", endsOn: "2026-11-30" };
async function november(tx: Tx, c: Ctx = HR): Promise<string> {
  return okData(await createPayrollPeriod({ tx }, c, NOV)).periodId;
}

describe("who may use the payroll services (AC6)", () => {
  it("sales and teachers are refused (403) by every service; a branch manager may read but not write", async () => {
    for (const role of ["sales", "teacher"] as const) {
      const c = ctx(role);
      const r = await inRollback(c, async (tx) => ({
        list: await refused(() => listPayrollPeriods({ tx }, c)),
        create: await refused(() => createPayrollPeriod({ tx }, c, NOV)),
        status: await refused(() => setPayrollPeriodStatus({ tx }, c, { periodId: PERIOD_OPEN, version: 1, status: "in_review" })),
        del: await refused(() => deletePayrollPeriod({ tx }, c, { periodId: PERIOD_OPEN, version: 1 })),
        calc: await refused(() => calculatePayrollPeriod({ tx }, c, { periodId: PERIOD_OPEN })),
        statements: await refused(() => listPayStatements({ tx }, c, { periodId: PERIOD_OPEN })),
        one: await refused(() => getPayStatement({ tx }, c, { periodId: PERIOD_OPEN, teacherId: T1 })),
      }));
      for (const [name, e] of Object.entries(r)) expect(isForbidden(e), `${role} ${name}`).toBe(true);
    }
    const bm = ctx("branch_manager");
    const r = await inRollback(bm, async (tx) => ({
      list: await listPayrollPeriods({ tx }, bm),
      statements: await listPayStatements({ tx }, bm, { periodId: PERIOD_OPEN }),
      create: await refused(() => createPayrollPeriod({ tx }, bm, NOV)),
      status: await refused(() => setPayrollPeriodStatus({ tx }, bm, { periodId: PERIOD_OPEN, version: 1, status: "in_review" })),
      del: await refused(() => deletePayrollPeriod({ tx }, bm, { periodId: PERIOD_OPEN, version: 1 })),
      calc: await refused(() => calculatePayrollPeriod({ tx }, bm, { periodId: PERIOD_OPEN })),
    }));
    expect(okData(r.list).canEdit).toBe(false);
    expect(okData(r.statements).canCalculate).toBe(false);
    for (const k of ["create", "status", "del", "calc"] as const) expect(isForbidden(r[k]), k).toBe(true);
  });

  it("a write role with no branch is refused", async () => {
    const c = ctx("hr", []);
    const e = await inRollback(c, async (tx) => refused(() => createPayrollPeriod({ tx }, c, NOV)));
    expect(isForbidden(e)).toBe(true);
  });
});

describe("periods", () => {
  it("lists newest first with the caller's readable counts, and proposes the next calendar month (row 13)", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      const owner = okData(await listPayrollPeriods({ tx }, OWNER));
      await as(tx, ctx("branch_manager"));
      const bm = okData(await listPayrollPeriods({ tx }, ctx("branch_manager")));
      return { owner, bm };
    });
    expect(r.owner.periods.map((p) => [p.startsOn, p.status])).toEqual([
      ["2020-02-01", "open"],
      ["2020-01-01", "approved"],
    ]);
    expect(r.owner.proposed).toEqual({ startsOn: "2020-03-01", endsOn: "2020-03-31" });
    const [open, approved] = r.owner.periods;
    expect([open.draftCount, open.approvedCount, approved.draftCount, approved.approvedCount]).toEqual([2, 0, 0, 4]);
    expect(r.owner.periods.every((p) => !p.canDelete)).toBe(true);
    expect(r.owner.canEdit).toBe(true);
    // The branch manager counts only branch 1's parts.
    const [bOpen, bApproved] = r.bm.periods;
    expect([bOpen.draftCount, bApproved.approvedCount]).toEqual([1, 2]);
    expect(r.bm.canEdit).toBe(false);
    expect(proposePeriod("2026-11-30", "2026-12-09")).toEqual({ startsOn: "2026-12-01", endsOn: "2026-12-31" });
  });

  it("filters by month of the period's first day (issue #331), keeps counts per caller and the proposal of the whole list", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      const jan = okData(await listPayrollPeriods({ tx }, OWNER, { month: "2020-01" }));
      const feb = okData(await listPayrollPeriods({ tx }, OWNER, { month: "2020-02" }));
      const none = okData(await listPayrollPeriods({ tx }, OWNER, { month: "2021-06" }));
      const all = okData(await listPayrollPeriods({ tx }, OWNER, { month: null }));
      await as(tx, ctx("branch_manager"));
      const bm = okData(await listPayrollPeriods({ tx }, ctx("branch_manager"), { month: "2020-01" }));
      const bad = await listPayrollPeriods({ tx }, OWNER, { month: "2020-1; drop table payroll_period" }).then(
        () => "returned",
        (e: unknown) => (e instanceof Error ? e.message : "other"),
      );
      return { jan, feb, none, all, bm, bad };
    });
    expect(r.jan.periods.map((p) => p.startsOn)).toEqual(["2020-01-01"]);
    expect(r.feb.periods.map((p) => p.startsOn)).toEqual(["2020-02-01"]);
    expect(r.none.periods).toEqual([]);
    expect(r.all.periods).toHaveLength(2);
    // The proposed next period never depends on the filter.
    expect(r.none.proposed).toEqual(r.all.proposed);
    expect(r.jan.proposed).toEqual({ startsOn: "2020-03-01", endsOn: "2020-03-31" });
    // A branch manager keeps seeing only their branch's counts inside the filter.
    expect(r.bm.periods.map((p) => p.approvedCount)).toEqual([2]);
    expect(r.bad).toContain("month must be YYYY-MM");
  });

  it("opens a period, audits it, and refuses an overlap and bad dates", async () => {
    const r = await inRollback(HR, async (tx) => {
      const made = await createPayrollPeriod({ tx, request: { requestId: "req-1" } }, HR, NOV);
      const overlap = await createPayrollPeriod({ tx }, HR, { startsOn: "2026-11-30", endsOn: "2026-12-15" });
      const reversed = await createPayrollPeriod({ tx }, HR, { startsOn: "2026-12-10", endsOn: "2026-12-01" });
      const tooLong = await createPayrollPeriod({ tx }, HR, { startsOn: "2027-01-01", endsOn: "2028-01-02" });
      const garbage = await createPayrollPeriod({ tx }, HR, { startsOn: "2027-02-30", endsOn: "2027-03-01" });
      const extra = await createPayrollPeriod({ tx }, HR, { ...NOV, status: "approved" });
      const list = okData(await listPayrollPeriods({ tx }, HR));
      return { made, overlap, reversed, tooLong, garbage, extra, list, audit: await audits(tx, "payroll_period.created") };
    });
    const id = okData(r.made).periodId;
    expect(r.list.periods[0]).toMatchObject({ id, startsOn: "2026-11-01", endsOn: "2026-11-30", status: "open", canDelete: true });
    expect(r.list.proposed).toEqual({ startsOn: "2026-12-01", endsOn: "2026-12-31" });
    expect(r.audit).toEqual([{ branch_id: null, entity_id: id, metadata: { startsOn: "2026-11-01", endsOn: "2026-11-30" } }]);
    expect(errCode(r.overlap)).toBe("payroll.period_overlap");
    expect(errCode(r.reversed)).toBe("payroll.period_dates_invalid");
    expect(errCode(r.tooLong)).toBe("payroll.period_dates_invalid");
    expect(errCode(r.garbage)).toBe("validation.invalid");
    expect(errCode(r.extra)).toBe("validation.invalid");
  });

  it("moves a period open <-> in_review with a version check and an audit entry; an approved period is locked", async () => {
    const r = await inRollback(HR, async (tx) => {
      const id = await november(tx);
      const review = await setPayrollPeriodStatus({ tx }, HR, { periodId: id, version: 1, status: "in_review" });
      const stale = await setPayrollPeriodStatus({ tx }, HR, { periodId: id, version: 1, status: "open" });
      const back = await setPayrollPeriodStatus({ tx }, HR, { periodId: id, version: 2, status: "open" });
      const same = await setPayrollPeriodStatus({ tx }, HR, { periodId: id, version: 3, status: "open" });
      const approvedPeriod = await setPayrollPeriodStatus({ tx }, HR, { periodId: PERIOD_APPROVED, version: 1, status: "open" });
      const missing = await setPayrollPeriodStatus({ tx }, HR, { periodId: "00000000-0000-4000-8000-0000000000ff", version: 1, status: "open" });
      const badStatus = await setPayrollPeriodStatus({ tx }, HR, { periodId: id, version: 3, status: "locked" });
      return { id, review, stale, back, same, approvedPeriod, missing, badStatus, audit: await audits(tx, "payroll_period.status_changed") };
    });
    expect(okData(r.review)).toMatchObject({ version: 2, status: "in_review" });
    expect(errCode(r.stale)).toBe("conflict.stale");
    expect(okData(r.back)).toMatchObject({ version: 3, status: "open" });
    expect(okData(r.same)).toMatchObject({ version: 3, status: "open" });
    expect(errCode(r.approvedPeriod)).toBe("payroll.period_locked");
    expect(errCode(r.missing)).toBe("payroll.period_not_found");
    expect(errCode(r.badStatus)).toBe("validation.invalid");
    expect(r.audit.map((a) => a.metadata)).toEqual([
      { startsOn: "2026-11-01", endsOn: "2026-11-30", previousStatus: "open", status: "in_review" },
      { startsOn: "2026-11-01", endsOn: "2026-11-30", previousStatus: "in_review", status: "open" },
    ]);
  });

  it("deletes an open period without statements (audited); refuses stale, one with statements, an approved one and another center's", async () => {
    const r = await inRollback(HR, async (tx) => {
      const id = await november(tx);
      const stale = await deletePayrollPeriod({ tx }, HR, { periodId: id, version: 9 });
      const inUse = await deletePayrollPeriod({ tx }, HR, { periodId: PERIOD_OPEN, version: 1 });
      const approved = await deletePayrollPeriod({ tx }, HR, { periodId: PERIOD_APPROVED, version: 1 });
      const review = await setPayrollPeriodStatus({ tx }, HR, { periodId: id, version: 1, status: "in_review" });
      const notOpen = await deletePayrollPeriod({ tx }, HR, { periodId: id, version: 2 });
      await setPayrollPeriodStatus({ tx }, HR, { periodId: id, version: 2, status: "open" });
      const done = await deletePayrollPeriod({ tx }, HR, { periodId: id, version: 3 });
      const after = okData(await listPayrollPeriods({ tx }, HR));
      const again = await deletePayrollPeriod({ tx }, HR, { periodId: id, version: 3 });
      return { id, stale, inUse, approved, review, notOpen, done, after, again, audit: await audits(tx, "payroll_period.deleted") };
    });
    expect(errCode(r.stale)).toBe("conflict.stale");
    expect(errCode(r.inUse)).toBe("payroll.period_in_use");
    expect(errCode(r.approved)).toBe("payroll.period_locked");
    expect(errCode(r.notOpen)).toBe("payroll.period_locked");
    expect(okData(r.done)).toEqual({ periodId: r.id });
    expect(r.after.periods.some((p) => p.id === r.id)).toBe(false);
    expect(errCode(r.again)).toBe("payroll.period_not_found");
    expect(r.audit).toEqual([{ branch_id: null, entity_id: r.id, metadata: { startsOn: "2026-11-01", endsOn: "2026-11-30" } }]);
    const other = await inRollback(OWNER_B, (tx) => deletePayrollPeriod({ tx }, OWNER_B, { periodId: PERIOD_OPEN, version: 1 }));
    expect(errCode(other)).toBe("payroll.period_not_found");
  });
});

describe("calculatePayrollPeriod (AC1, AC3, AC4)", () => {
  it("builds every teacher's drafts, one audit entry per statement with the allowlisted metadata", async () => {
    const r = await inRollback(HR, async (tx) => {
      const id = await november(tx);
      const calc = okData(await calculatePayrollPeriod({ tx, request: { requestId: "req-2" } }, HR, { periodId: id }));
      return { id, calc, built: await audits(tx, "pay_statement.built"), rebuilt: await audits(tx, "pay_statement.rebuilt") };
    });
    const { calc } = r;
    expect(calc).toMatchObject({ scope: "period", created: 4, rebuilt: 0, discarded: 0, approved: 0, unpaidTaughtCount: 0, unpricedLineCount: 2 });
    expect(calc.parts.map((p) => [p.teacherId, p.branchId, p.taughtLineCount, p.totalVnd, p.outcome])).toEqual(
      expect.arrayContaining([
        [T1, B1, 8, 2_000_000, "created"],
        [T1, B2, 4, 1_000_000, "created"],
        [T2, B1, 7, 7 * 270_000, "created"],
        [T3, B2, 2, 0, "created"],
      ]),
    );
    expect(calc.parts.find((p) => p.teacherId === T3)).toMatchObject({ unpricedLineCount: 2, branchName: expect.any(String), teacherName: expect.any(String) });
    expect(r.rebuilt).toEqual([]);
    expect(r.built).toHaveLength(4);
    const t3 = r.built.find((a) => a.metadata.teacherId === T3)!;
    expect(t3.branch_id).toBe(B2);
    expect(t3.entity_id).toBe(calc.parts.find((p) => p.teacherId === T3)!.statementId);
    expect(t3.metadata).toEqual({ periodId: r.id, teacherId: T3, scope: "period", taughtLineCount: 2, unpricedLineCount: 2, adjustmentLineCount: 0, unpaidTaughtCount: 0, totalVnd: 0, version: 1 });
  });

  it("recalculation rebuilds drafts (rebuilt, scope teacher), keeps adjustments, discards an empty draft, leaves approved alone", async () => {
    const r = await inRollback(HR, async (tx) => {
      const id = await november(tx);
      const first = okData(await calculatePayrollPeriod({ tx }, HR, { periodId: id }));
      const t1b1 = first.parts.find((p) => p.teacherId === T1 && p.branchId === B1)!;
      const t2b1 = first.parts.find((p) => p.teacherId === T2 && p.branchId === B1)!;
      const t3b2 = first.parts.find((p) => p.teacherId === T3)!;
      await tx.execute(
        sql`insert into pay_statement_line (tenant_id, branch_id, statement_id, teacher_id, kind, amount_vnd, note)
            values (${A.id}, ${B1}, ${t1b1.statementId}, ${T1}, 'adjustment', 50000, 'Thưởng (mẫu)')`,
      );
      await tx.execute(sql`update pay_statement set status = 'approved', version = version + 1 where id = ${t2b1.statementId}`);
      // Teacher 3's two sessions are cancelled: nothing is left to pay, the draft goes.
      await as(tx, OWNER);
      await tx.execute(sql`update class_session set status = 'cancelled' where status = 'taught' and coalesce(substitute_teacher_id, teacher_id) = ${T3} and (starts_at at time zone ${TZ})::date between '2026-11-01' and '2026-11-30'`);
      await as(tx, HR);
      const delete_ = await audits(tx, "pay_statement.discarded");
      const second = okData(await calculatePayrollPeriod({ tx }, HR, { periodId: id }));
      const one = okData(await calculatePayrollPeriod({ tx }, HR, { periodId: id, teacherId: T1 }));
      return { id, t1b1, t2b1, t3b2, delete_, second, one, rebuilt: await audits(tx, "pay_statement.rebuilt"), discarded: await audits(tx, "pay_statement.discarded"), built: await audits(tx, "pay_statement.built") };
    });
    expect(r.delete_).toEqual([]);
    expect(r.second).toMatchObject({ created: 0, rebuilt: 2, discarded: 1, approved: 1 });
    expect(r.second.parts.find((p) => p.teacherId === T1 && p.branchId === B1)).toMatchObject({ outcome: "rebuilt", taughtLineCount: 8, adjustmentLineCount: 1, totalVnd: 2_050_000, version: 2 });
    expect(r.second.parts.find((p) => p.teacherId === T2)).toMatchObject({ outcome: "approved", totalVnd: 7 * 270_000 });
    // Audit: no entry for the approved part (nothing happened to it); one discarded entry; rebuilt per rebuilt draft.
    expect(r.discarded).toEqual([{ branch_id: B2, entity_id: r.t3b2.statementId, metadata: { periodId: r.id, teacherId: T3, reason: "empty", lineCount: 0, totalVnd: 0 } }]);
    expect(r.rebuilt.every((a) => a.metadata.teacherId !== T2)).toBe(true);
    expect(r.built).toHaveLength(4);
    // The one-teacher run after the full one: teacher 1's two drafts are rebuilt again, scope "teacher".
    expect(r.one).toMatchObject({ scope: "teacher", rebuilt: 2, approved: 0 });
    const last = r.rebuilt.filter((a) => a.metadata.scope === "teacher");
    expect(last).toHaveLength(2);
    expect(last.find((a) => a.branch_id === B1)!.metadata).toMatchObject({ taughtLineCount: 8, adjustmentLineCount: 1, totalVnd: 2_050_000, version: 3 });
  });

  it("an HR user who holds one branch calculates that branch's parts only", async () => {
    const hr1 = ctx("hr", [B1]);
    const r = await inRollback(hr1, async (tx) => {
      const id = await november(tx, hr1);
      const calc = okData(await calculatePayrollPeriod({ tx }, hr1, { periodId: id }));
      await as(tx, OWNER);
      const all = okData(await listPayStatements({ tx }, OWNER, { periodId: id }));
      return { calc, all, built: await audits(tx, "pay_statement.built") };
    });
    expect(r.calc.parts.every((p) => p.branchId === B1)).toBe(true);
    expect(r.calc.parts.map((p) => p.teacherId).sort()).toEqual([T1, T2].sort());
    expect(r.all.teachers.flatMap((t) => t.parts.map((p) => p.branchId))).toEqual([B1, B1]);
    expect(r.built.every((a) => a.branch_id === B1)).toBe(true);
  });

  it("refuses an approved period, an unknown period, an unknown teacher and another center's period", async () => {
    const r = await inRollback(HR, async (tx) => ({
      approved: await calculatePayrollPeriod({ tx }, HR, { periodId: PERIOD_APPROVED }),
      missing: await calculatePayrollPeriod({ tx }, HR, { periodId: "00000000-0000-4000-8000-0000000000ff" }),
      noTeacher: await calculatePayrollPeriod({ tx }, HR, { periodId: PERIOD_OPEN, teacherId: "00000000-0000-4000-8000-0000000000fe" }),
      badInput: await calculatePayrollPeriod({ tx }, HR, { periodId: "nope" }),
      audit: await audits(tx, "pay_statement.rebuilt"),
    }));
    expect(errCode(r.approved)).toBe("payroll.period_locked");
    expect(errCode(r.missing)).toBe("payroll.period_not_found");
    expect(errCode(r.noTeacher)).toBe("not_found");
    expect(errCode(r.badInput)).toBe("validation.invalid");
    expect(r.audit).toEqual([]);
    const other = await inRollback(OWNER_B, (tx) => calculatePayrollPeriod({ tx }, OWNER_B, { periodId: PERIOD_OPEN }));
    expect(errCode(other)).toBe("payroll.period_not_found");
  });

  it("the audit entries are readable by the pay roles of the branch only", async () => {
    const r = await inRollback(HR, async (tx) => {
      const id = await november(tx);
      await calculatePayrollPeriod({ tx }, HR, { periodId: id });
      const seen: Record<string, number> = {};
      for (const role of ["owner", "branch_manager", "accountant", "hr", "sales", "teacher"] as const) {
        await as(tx, ctx(role));
        seen[role] = (await rows<{ n: number }>(tx, sql`select count(*)::int as n from audit_log where action like 'pay_statement.%' or action like 'payroll_period.%'`))[0].n;
      }
      return seen;
    });
    expect(r.owner).toBeGreaterThanOrEqual(5);
    expect(r.branch_manager).toBeGreaterThanOrEqual(1);
    expect(r.branch_manager).toBeLessThan(r.owner);
    expect(r.sales).toBe(0);
    expect(r.teacher).toBe(0);
  });
});

describe("listPayStatements and getPayStatement (AC5, AC6)", () => {
  async function built(tx: Tx) {
    const id = await november(tx);
    okData(await calculatePayrollPeriod({ tx }, HR, { periodId: id }));
    await as(tx, OWNER);
    return id;
  }

  it("groups parts per teacher; the teacher's total is the sum of the parts; unpriced counts are flagged", async () => {
    const r = await inRollback(HR, async (tx) => {
      const id = await built(tx);
      return okData(await listPayStatements({ tx }, OWNER, { periodId: id }));
    });
    expect(r.teachers).toHaveLength(3);
    const t1 = r.teachers.find((t) => t.teacherId === T1)!;
    expect(t1.parts.map((p) => [p.branchId, p.totalVnd]).sort()).toEqual([[B1, 2_000_000], [B2, 1_000_000]].sort());
    expect(t1.totalVnd).toBe(3_000_000);
    expect(t1.taughtLineCount).toBe(12);
    for (const t of r.teachers) expect(t.totalVnd).toBe(t.parts.reduce((n, p) => n + p.totalVnd, 0));
    expect(r.teachers.find((t) => t.teacherId === T3)).toMatchObject({ unpricedLineCount: 2, totalVnd: 0 });
    expect(r.unpricedLineCount).toBe(2);
    expect(r.grandTotalVnd).toBe(3_000_000 + 7 * 270_000);
    expect(r.limitedToOwnBranches).toBe(false);
    expect(r.canCalculate).toBe(true);
  });

  it("a branch manager sees only their branch's parts and figures, and is told the list is limited (AC6)", async () => {
    const bm = ctx("branch_manager");
    const r = await inRollback(HR, async (tx) => {
      const id = await built(tx);
      await as(tx, bm);
      return {
        list: okData(await listPayStatements({ tx }, bm, { periodId: id })),
        t1: okData(await getPayStatement({ tx }, bm, { periodId: id, teacherId: T1 })),
        t3: await getPayStatement({ tx }, bm, { periodId: id, teacherId: T3 }),
        otherBranch: await refused(() => listPayStatements({ tx }, bm, { periodId: id, branchId: B2 })),
      };
    });
    expect(r.list.limitedToOwnBranches).toBe(true);
    expect(r.list.canCalculate).toBe(false);
    expect(r.list.teachers.map((t) => t.teacherId).sort()).toEqual([T1, T2].sort());
    expect(r.list.teachers.find((t) => t.teacherId === T1)!.totalVnd).toBe(2_000_000);
    expect(r.list.teachers.every((t) => t.parts.every((p) => p.branchId === B1))).toBe(true);
    expect(r.t1.parts.map((p) => p.branchId)).toEqual([B1]);
    expect(r.t1.totalVnd).toBe(2_000_000);
    expect(r.t1.limitedToOwnBranches).toBe(true);
    expect(errCode(r.t3)).toBe("pay_statement.not_found");
    expect(isForbidden(r.otherBranch)).toBe(true);
  });

  it("a statement's lines: session day, time and class by start, substitutes marked, unpriced flagged, adjustments last", async () => {
    const r = await inRollback(HR, async (tx) => {
      const id = await built(tx);
      const [st] = await rows<{ id: string }>(tx, sql`select id from pay_statement where period_id = ${id} and teacher_id = ${T1} and branch_id = ${B1}`);
      await tx.execute(
        sql`insert into pay_statement_line (tenant_id, branch_id, statement_id, teacher_id, kind, amount_vnd, note)
            values (${A.id}, ${B1}, ${st.id}, ${T1}, 'adjustment', -20000, 'Khấu trừ (mẫu)')`,
      );
      return { id, t1: okData(await getPayStatement({ tx }, OWNER, { periodId: id, teacherId: T1 })), t3: okData(await getPayStatement({ tx }, OWNER, { periodId: id, teacherId: T3 })), none: await getPayStatement({ tx }, OWNER, { periodId: PERIOD_OPEN, teacherId: T2 }) };
    });
    expect(r.t1.timeZone).toBe(TZ);
    const b1 = r.t1.parts.find((p) => p.branchId === B1)!;
    expect(b1.lines).toHaveLength(9);
    const sessions = b1.lines.filter((l) => l.kind === "session");
    expect(sessions.every((l) => l.sessionDay && /^2026-11-\d\d$/.test(l.sessionDay) && /^\d\d:\d\d$/.test(l.startTime!) && l.className && l.amountVnd === 250_000 && !l.unpriced)).toBe(true);
    expect([...sessions].sort((a, b) => `${a.sessionDay}${a.startTime}`.localeCompare(`${b.sessionDay}${b.startTime}`)).map((l) => l.id)).toEqual(sessions.map((l) => l.id));
    expect(sessions.filter((l) => l.substitute)).toHaveLength(1);
    expect(b1.lines.at(-1)).toMatchObject({ kind: "adjustment", amountVnd: -20_000, note: "Khấu trừ (mẫu)", sessionDay: null, unpriced: false });
    expect(b1.totalVnd).toBe(1_980_000);
    expect(r.t1.totalVnd).toBe(1_980_000 + 1_000_000);
    expect(r.t3.parts[0].lines.every((l) => l.unpriced && l.amountVnd === null && l.rateVnd === null)).toBe(true);
    expect(r.t3.unpricedLineCount).toBe(2);
    // The seeded open period has no part for teacher 2: a teacher with no part in a period is not found.
    expect(errCode(r.none)).toBe("pay_statement.not_found");
  });

  it("another center's period and teacher are not found", async () => {
    const r = await inRollback(OWNER_B, async (tx) => ({
      list: await listPayStatements({ tx }, OWNER_B, { periodId: PERIOD_OPEN }),
      one: await getPayStatement({ tx }, OWNER_B, { periodId: PERIOD_OPEN, teacherId: T1 }),
    }));
    expect(errCode(r.list)).toBe("payroll.period_not_found");
    expect(errCode(r.one)).toBe("payroll.period_not_found");
  });
});

describe("mapPayrollError", () => {
  const refuse = () => new ForbiddenError({ ctx: ctx("hr"), action: "write", resource: "teacher_pay", branchId: null, reason: "role" });
  const code = (e: unknown) => {
    const r = mapPayrollError(e, refuse);
    return r && !r.ok ? r.error.code : null;
  };
  it("maps the database's refusals", () => {
    expect(code({ code: "23P01", constraint_name: "payroll_period_overlap" })).toBe("payroll.period_overlap");
    expect(code({ cause: { code: "23505", constraint_name: "payroll_period_tenant_starts_key" } })).toBe("payroll.period_overlap");
    expect(code({ code: "23514", constraint_name: "payroll_period_dates_check" })).toBe("payroll.period_dates_invalid");
    expect(code({ code: "23514", constraint_name: "payroll_period_locked" })).toBe("payroll.period_locked");
    expect(code({ code: "P0002", constraint_name: "pay_statement_build_period_not_found" })).toBe("payroll.period_not_found");
    expect(code({ code: "55000", constraint_name: "pay_statement_period_locked" })).toBe("payroll.period_locked");
    expect(code({ code: "23503", constraint_name: "pay_statement_period_fk" })).toBe("payroll.period_in_use");
    expect(code({ code: "22004" })).toBe("validation.invalid");
    expect(() => mapPayrollError({ code: "42501", constraint_name: "pay_statement_build_role" }, refuse)).toThrow(ForbiddenError);
    expect(mapPayrollError(new Error("boom"), refuse)).toBeNull();
  });
});
